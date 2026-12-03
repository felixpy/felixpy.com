import { extname } from 'node:path';
import { brotliCompressSync, constants as zlibConstants, gunzipSync } from 'node:zlib';

const BROTLI_EXTS = new Set(['.gz', '.bpk', '.wasm', '.js', '.css', '.json', '.svg']);
const GZIP_WRAPPED_EXTS = new Set(['.gz', '.bpk']);

export function isBrotliEligible(key) {
  return BROTLI_EXTS.has(extname(key).toLowerCase());
}

export function isGzipBytes(bytes) {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

/**
 * Prepare a pre-compressed Brotli-11 payload for an asset when it beats the on-disk size.
 * For pre-gzipped assets (`.gz`, `.bpk`), gunzips first so the browser's native
 * `Content-Encoding: br` network decoder returns the raw uncompressed binary directly.
 */
export function prepareBrotliPayload(key, diskBytes, fallbackContentType, quality = 11) {
  if (!isBrotliEligible(key)) return null;
  const ext = extname(key).toLowerCase();
  const raw =
    GZIP_WRAPPED_EXTS.has(ext) && isGzipBytes(diskBytes) ? gunzipSync(diskBytes) : diskBytes;
  const compressed = brotliCompressSync(raw, {
    params: {
      [zlibConstants.BROTLI_PARAM_QUALITY]: quality,
      [zlibConstants.BROTLI_PARAM_SIZE_HINT]: raw.byteLength,
    },
  });
  if (compressed.byteLength >= diskBytes.byteLength) return null;
  const contentType = GZIP_WRAPPED_EXTS.has(ext) ? 'application/octet-stream' : fallbackContentType;
  return {
    body: compressed,
    raw,
    contentType,
    contentEncoding: 'br',
  };
}
