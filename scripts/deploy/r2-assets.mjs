import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, extname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { isHostedAssetPath, isImmutableAssetPath } from '../../src/app/asset-url.ts';
import { prepareBrotliPayload } from './brotli-asset.mjs';

const bucket = 'assets';
const contentTypes = {
  '.avif': 'image/avif',
  '.bpk': 'application/octet-stream',
  '.glb': 'model/gltf-binary',
  '.gz': 'application/gzip',
  '.hdr': 'application/octet-stream',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json',
  '.ktx2': 'image/ktx2',
  '.m4a': 'audio/mp4',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.ogg': 'audio/ogg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.webm': 'video/webm',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

export function contentTypeForAsset(key) {
  return contentTypes[extname(key).toLowerCase()] ?? 'application/octet-stream';
}

export function cacheControlForAsset(key) {
  return isImmutableAssetPath(key) ? 'public, max-age=31536000, immutable' : 'public, no-cache';
}

const exec = promisify(execFile);
const parallelism = 8;

function hash(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function inBatches(items, action) {
  const results = [];
  for (let start = 0; start < items.length; start += parallelism) {
    results.push(...(await Promise.all(items.slice(start, start + parallelism).map(action))));
  }
  return results;
}

export async function collectAssets(root) {
  const files = await readdir(root, { recursive: true, withFileTypes: true });
  const assets = [];
  for (const entry of files) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const key = relative(root, path).split(sep).join('/');
    if (!isHostedAssetPath(key)) continue;
    assets.push({
      path,
      key,
      contentType: contentTypeForAsset(key),
      cacheControl: cacheControlForAsset(key),
    });
  }
  return assets;
}

async function uploadAsset(asset, base, endpoint, tempDir) {
  const diskBytes = await readFile(asset.path);
  const brotli = isImmutableAssetPath(asset.key)
    ? prepareBrotliPayload(asset.key, diskBytes, asset.contentType, 11)
    : null;
  const uploadBytes = brotli ? brotli.body : diskBytes;
  const expectedDecodedBytes = brotli ? brotli.raw : diskBytes;
  const contentType = brotli ? brotli.contentType : asset.contentType;
  const contentEncoding = brotli ? brotli.contentEncoding : undefined;
  const sha256 = hash(expectedDecodedBytes);
  const wireSha256 = hash(uploadBytes);
  const aws = [
    's3api',
    '--endpoint-url',
    endpoint,
    '--region',
    'auto',
    '--output',
    'json',
    '--no-cli-pager',
  ];
  const key = decodeURIComponent(base.pathname.slice(1)) + asset.key;
  const object = ['--bucket', bucket, '--key', key];
  const current = await exec('aws', [...aws, 'head-object', ...object]).then(
    ({ stdout }) => JSON.parse(stdout),
    (error) => {
      if (/\((?:404|NotFound|NoSuchKey)\)/.test(error.stderr ?? '')) return null;
      throw error;
    },
  );
  const unchanged =
    current?.Metadata?.sha256 === sha256 &&
    (!contentEncoding || current.Metadata?.wiresha256 === wireSha256) &&
    current.ContentType === contentType &&
    current.CacheControl === asset.cacheControl &&
    current.ContentLength === uploadBytes.byteLength &&
    (current.ContentEncoding ?? undefined) === contentEncoding;

  if (!unchanged) {
    let bodyPath = asset.path;
    if (brotli) {
      bodyPath = join(tempDir, `${wireSha256.slice(0, 12)}-${basename(asset.path)}.br`);
      await writeFile(bodyPath, uploadBytes);
    }
    try {
      const putArgs = [
        ...aws,
        'put-object',
        ...object,
        '--body',
        bodyPath,
        '--content-type',
        contentType,
        '--cache-control',
        asset.cacheControl,
        '--metadata',
        contentEncoding ? `sha256=${sha256},wiresha256=${wireSha256}` : `sha256=${sha256}`,
      ];
      if (contentEncoding) putArgs.push('--content-encoding', contentEncoding);
      await exec('aws', putArgs);
    } finally {
      if (brotli) await unlink(bodyPath).catch(() => {});
    }
  }

  return {
    ...asset,
    contentType,
    contentEncoding,
    sha256,
    size: uploadBytes.byteLength,
    changed: !unchanged,
  };
}

async function requestAsset(asset, base, origin, range) {
  const key = asset.key.split('/').map(encodeURIComponent).join('/');
  const headers = {
    origin,
    'accept-encoding': asset.contentEncoding ? asset.contentEncoding : 'identity',
  };
  if (range) headers.range = range;
  const response = await fetch(new URL(key, base), {
    headers,
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  });
  const cors = response.headers.get('access-control-allow-origin');
  const mime = response.headers.get('content-type')?.split(';')[0];
  const encoding = response.headers.get('content-encoding')?.toLowerCase() ?? undefined;
  if (
    response.status !== (range ? 206 : 200) ||
    (cors !== '*' && cors !== origin) ||
    mime !== asset.contentType.split(';')[0] ||
    (asset.contentEncoding && encoding !== asset.contentEncoding)
  ) {
    await response.body?.cancel();
    throw new Error(
      `Unexpected CDN response for ${asset.key}: ${response.status}, MIME ${mime}, encoding ${encoding ?? 'none'}, CORS ${cors}`,
    );
  }
  return response;
}

async function verifyAsset(asset, base, origin) {
  const response = await requestAsset(asset, base, origin);
  if (hash(Buffer.from(await response.arrayBuffer())) !== asset.sha256) {
    throw new Error(`CDN content does not match the build: ${asset.key}`);
  }
}

async function verifyAudioRange(audio, base, origin) {
  const response = await requestAsset(audio, base, origin, 'bytes=0-1023');
  const end = Math.min(audio.size - 1, 1023);
  const bytes = await response.arrayBuffer();
  if (
    response.headers.get('content-range') !== `bytes 0-${end}/${audio.size}` ||
    bytes.byteLength !== end + 1
  ) {
    throw new Error(`Invalid audio range response: ${audio.key}`);
  }
}

async function main() {
  const [directory, option] = process.argv.slice(2);
  if (!directory || (option && option !== '--check')) {
    throw new Error('Usage: node scripts/deploy/r2-assets.mjs STATIC_DIRECTORY [--check]');
  }

  const root = resolve(directory);
  const base = new URL(process.env.VITE_ASSET_BASE_URL);
  if (base.href !== 'https://assets.felixpy.com/felix-studio/') {
    throw new Error('The release asset URL must use the felix-studio prefix');
  }
  for (const page of ['index.html', 'about.html']) {
    const html = await readFile(join(root, page), 'utf8');
    if (!html.includes(base.href)) throw new Error(`${page} was not built with the R2 asset URL`);
  }

  const assets = await collectAssets(root);
  const audioIndex = assets.findIndex((asset) => asset.contentType === 'audio/mp4');
  if (audioIndex === -1 || !assets.some((asset) => asset.contentType === 'font/woff2')) {
    throw new Error('The build output is missing the expected media or fonts');
  }

  if (option === '--check') {
    console.log(`Assets selected for R2: ${assets.length}`);
    return;
  }

  const account = process.env.R2_ACCOUNT_ID;
  const origin = process.env.SITE_ORIGIN;
  if (
    !/^[a-f0-9]{32}$/.test(account ?? '') ||
    !origin ||
    !process.env.AWS_ACCESS_KEY_ID ||
    !process.env.AWS_SECRET_ACCESS_KEY
  ) {
    throw new Error('R2 account, site origin, or upload credentials are missing');
  }

  const endpoint = `https://${account}.r2.cloudflarestorage.com`;
  const tempDir = await mkdtemp(join(tmpdir(), 'felix-r2-br-'));
  let uploaded;
  try {
    uploaded = await inBatches(assets, (asset) => uploadAsset(asset, base, endpoint, tempDir));
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
  const brCount = uploaded.filter((asset) => asset.contentEncoding === 'br').length;
  console.log(
    `R2 upload complete. Updated ${uploaded.filter(({ changed }) => changed).length} of ${assets.length} assets (${brCount} Brotli-encoded).`,
  );
  await inBatches(uploaded, (asset) => verifyAsset(asset, base, origin));
  await verifyAudioRange(uploaded[audioIndex], base, origin);
  await inBatches(assets, ({ path }) => unlink(path));
  console.log(`Verified and removed ${assets.length} R2 assets from the Vercel output.`);
}

// Note: uploads are strictly additive — previous content-hashed keys remain live on R2
// so in-flight sessions and instant deployment rollbacks always resolve their exact hashes.
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
