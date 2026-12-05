import { readFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import {
  MAX_ASSET_WORKERS,
  configureAssetWorkers,
  createWorkerMeshoptDecoder,
  getAssetWorkerStats,
  inflateBuffer,
  isAssetWorkerAvailable,
  resetAssetWorkerConfig,
  resolveDefaultAssetWorkerLimit,
  unpackBpkBuffer,
} from '../src/scene/asset-worker-client';
import { unpackParts } from '../src/scene/blender-parts';
import { packedBuffer, packedParts } from '../src/scene/packed-buffer';
import { decodePmrem, decodePmremAsync } from '../src/scene/pmrem-decode';

test('non-worker fallback handles gzip, BPK1, PMR2, and Meshopt cleanly in Node', async () => {
  expect(typeof Worker).toBe('undefined');
  expect(resolveDefaultAssetWorkerLimit()).toBe(0);
  expect(isAssetWorkerAvailable()).toBe(false);
  expect(configureAssetWorkers({ maxWorkers: 8 })).toBe(0);
  resetAssetWorkerConfig();

  // Gzip inflate fallback parity
  const payload = Uint8Array.from({ length: 256 }, (_, i) => (i * 37) & 0xff);
  const gz = gzipSync(payload);
  const gzBuf = gz.buffer.slice(gz.byteOffset, gz.byteOffset + gz.byteLength);
  expect(new Uint8Array(await inflateBuffer(gzBuf))).toEqual(payload);
  expect(new Uint8Array(await packedBuffer(new Response(new Uint8Array(gz))))).toEqual(payload);

  // BPK1 unpack fallback parity
  const bpkFile = readFileSync('public/media/models/sill-botanicals.mesh.gz');
  const bpkRaw = bpkFile.buffer.slice(bpkFile.byteOffset, bpkFile.byteOffset + bpkFile.byteLength);
  const unpackedViaClient = await unpackBpkBuffer(bpkRaw);
  const unpackedViaResponse = await packedParts(new Response(new Uint8Array(bpkFile)));
  const expectedParts = unpackParts(
    gunzipSync(bpkFile).buffer.slice(
      gunzipSync(bpkFile).byteOffset,
      gunzipSync(bpkFile).byteOffset + gunzipSync(bpkFile).byteLength,
    ),
  );
  expect([...unpackedViaClient.keys()].sort()).toEqual([...expectedParts.keys()].sort());
  expect([...unpackedViaResponse.keys()].sort()).toEqual([...expectedParts.keys()].sort());
  for (const [name, expected] of expectedParts) {
    expect(Buffer.from(unpackedViaClient.get(name)!).equals(Buffer.from(expected)), name).toBe(
      true,
    );
    expect(Buffer.from(unpackedViaResponse.get(name)!).equals(Buffer.from(expected)), name).toBe(
      true,
    );
  }

  // PMR2 decode fallback parity (both raw PMR2 and gzipped .pmrem.gz)
  const pmremGz = readFileSync('public/media/lighting/desk-night.pmrem.gz');
  const pmremRaw = gunzipSync(pmremGz);
  const pmremRawBuf = pmremRaw.buffer.slice(
    pmremRaw.byteOffset,
    pmremRaw.byteOffset + pmremRaw.byteLength,
  );
  const pmremGzBuf = pmremGz.buffer.slice(
    pmremGz.byteOffset,
    pmremGz.byteOffset + pmremGz.byteLength,
  );
  const syncCube = decodePmrem(pmremRawBuf);
  const asyncCubeFromRaw = await decodePmremAsync(pmremRawBuf);
  const asyncCubeFromGz = await decodePmremAsync(pmremGzBuf);
  const readMip0 = (cube: typeof syncCube) =>
    (cube.image[0] as unknown as { mipmaps: Array<{ data: Uint16Array }> }).mipmaps[0].data;
  expect(readMip0(asyncCubeFromRaw)).toEqual(readMip0(syncCube));
  expect(readMip0(asyncCubeFromGz)).toEqual(readMip0(syncCube));
  syncCube.dispose();
  asyncCubeFromRaw.dispose();
  asyncCubeFromGz.dispose();

  // Meshopt adapter readiness in fallback mode
  const meshopt = createWorkerMeshoptDecoder();
  expect(meshopt.supported).toBe(true);
  await expect(meshopt.ready).resolves.toBeUndefined();
  expect(getAssetWorkerStats().fallbackJobs).toBeGreaterThan(0);
});

test('browser Asset Worker decodes gzip, BPK2, PMR2, and Meshopt GLBs with bit-exact parity and mobile cap', async ({
  page,
}) => {
  await page.goto('/robots.txt');
  const result = await page.evaluate(async (maxCap) => {
    const clientMod = '/src/scene/asset-worker-client.ts';
    const packedMod = '/src/scene/packed-buffer.ts';
    const pmremMod = '/src/scene/pmrem-decode.ts';
    const displayMod = '/src/scene/display-model.ts';
    const threeMod = '/node_modules/three/build/three.module.js';

    const client = (await import(clientMod)) as typeof import('../src/scene/asset-worker-client');
    const packed = (await import(packedMod)) as typeof import('../src/scene/packed-buffer');
    const pmrem = (await import(pmremMod)) as typeof import('../src/scene/pmrem-decode');
    const display = (await import(displayMod)) as typeof import('../src/scene/display-model');
    const T = (await import(threeMod)) as typeof import('three');

    // 1. Mobile & desktop worker pool limits
    const mobileLimit = client.resolveDefaultAssetWorkerLimit({
      search: '?studio-platform=mobile',
    });
    const clampedLimit = client.configureAssetWorkers({ maxWorkers: 12 });
    client.resetAssetWorkerConfig();

    // 2. BPK2 worker vs main-thread fallback byte-for-byte parity
    const bpkResponseWorker = await fetch('/media/models/workshop-tools.bpk');
    const workerParts = await packed.packedParts(bpkResponseWorker);
    const statsAfterBpk = client.getAssetWorkerStats();

    client.configureAssetWorkers({ disabled: true });
    const bpkResponseFallback = await fetch('/media/models/workshop-tools.bpk');
    const fallbackParts = await packed.packedParts(bpkResponseFallback);
    client.resetAssetWorkerConfig();

    let bpkMismatches = 0;
    const workerNames = [...workerParts.keys()].sort();
    const fallbackNames = [...fallbackParts.keys()].sort();
    for (const name of workerNames) {
      const a = new Uint8Array(workerParts.get(name)!);
      const b = new Uint8Array(fallbackParts.get(name)!);
      if (a.byteLength !== b.byteLength) {
        bpkMismatches++;
        continue;
      }
      for (let i = 0; i < a.byteLength; i++) {
        if (a[i] !== b[i]) {
          bpkMismatches++;
          break;
        }
      }
    }

    // 3. PMR2 worker pre-decode + decodePmremAsync vs main-thread decodePmrem bit-exact parity
    const pmremRespWorker = await fetch('/media/lighting/desk-night.pmrem.gz');
    const pmremInflatedWorker = await packed.packedBuffer(pmremRespWorker);
    const cubePredecoded = pmrem.decodePmrem(pmremInflatedWorker);

    const pmremRespAsync = await fetch('/media/lighting/desk-night.pmrem.gz');
    const pmremGzBytes = await pmremRespAsync.arrayBuffer();
    const cubeAsyncWorker = await pmrem.decodePmremAsync(pmremGzBytes);

    client.configureAssetWorkers({ disabled: true });
    const pmremRespFallback = await fetch('/media/lighting/desk-night.pmrem.gz');
    const pmremInflatedFallback = await packed.packedBuffer(pmremRespFallback);
    const cubeFallback = pmrem.decodePmrem(pmremInflatedFallback);
    client.resetAssetWorkerConfig();

    type CubeFace = { mipmaps: Array<{ data: Uint16Array; width: number; height: number }> };
    const diffCube = (a: T.CompressedCubeTexture, b: T.CompressedCubeTexture) => {
      let diffs = 0;
      const facesA = a.image as unknown as CubeFace[];
      const facesB = b.image as unknown as CubeFace[];
      for (let f = 0; f < 6; f++) {
        for (let m = 0; m < facesA[f].mipmaps.length; m++) {
          const da = facesA[f].mipmaps[m].data;
          const db = facesB[f].mipmaps[m].data;
          if (da.length !== db.length) {
            diffs++;
            continue;
          }
          for (let i = 0; i < da.length; i++) {
            if (da[i] !== db[i]) {
              diffs++;
              break;
            }
          }
        }
      }
      return diffs;
    };

    const pmremPredecodeDiffs = diffCube(cubePredecoded, cubeFallback);
    const pmremAsyncDiffs = diffCube(cubeAsyncWorker, cubeFallback);
    cubePredecoded.dispose();
    cubeAsyncWorker.dispose();
    cubeFallback.dispose();

    // 4. Meshopt GLB (zone archive + standalone) worker vs fallback parity
    const inspectModel = async (path: string) => {
      const root = new T.Group();
      await display.loadDisplayModel(root, path, new T.LoadingManager());
      let meshes = 0;
      let vertices = 0;
      const names: string[] = [];
      root.traverse((obj) => {
        if (obj.name) names.push(obj.name);
        if ((obj as T.Mesh).isMesh) {
          meshes++;
          vertices += (obj as T.Mesh).geometry.attributes.position.count;
        }
      });
      return { meshes, vertices, names: names.sort() };
    };

    const beforeGlbCompleted = client.getAssetWorkerStats().completedJobs;
    display.resetZoneBundleCache();
    const zoneWorker = await inspectModel('/media/models/window-cradle.glb');
    const standaloneWorker = await inspectModel('/media/models/mac-studio-m5-ultra.glb');
    const afterGlbStats = client.getAssetWorkerStats();

    client.configureAssetWorkers({ disabled: true });
    display.resetZoneBundleCache();
    const zoneFallback = await inspectModel('/media/models/window-cradle.glb');
    const standaloneFallback = await inspectModel('/media/models/mac-studio-m5-ultra.glb');
    client.resetAssetWorkerConfig();

    // 5. Corrupt gzip rejects cleanly without killing the worker pool
    let corruptRejected = false;
    try {
      await packed.packedBuffer(new Response(Uint8Array.of(0x1f, 0x8b, 0x08)));
    } catch {
      corruptRejected = true;
    }
    const postErrorResp = await fetch('/media/lighting/desk-day.pmrem.gz');
    const postErrorBuf = await packed.packedBuffer(postErrorResp);
    const postErrorHeader = new TextDecoder().decode(new Uint8Array(postErrorBuf, 0, 4));
    const finalStats = client.getAssetWorkerStats();
    client.terminateAssetWorkers();

    return {
      maxCap,
      mobileLimit,
      clampedLimit,
      bpkCountMatch: workerNames.length > 0 && workerNames.join(',') === fallbackNames.join(','),
      bpkMismatches,
      workerActiveAfterBpk: statsAfterBpk.activeWorkers,
      workerCompletedAfterBpk: statsAfterBpk.completedJobs,
      pmremPredecodeDiffs,
      pmremAsyncDiffs,
      zoneParity: JSON.stringify(zoneWorker) === JSON.stringify(zoneFallback),
      zoneMeshes: zoneWorker.meshes,
      standaloneParity: JSON.stringify(standaloneWorker) === JSON.stringify(standaloneFallback),
      standaloneMeshes: standaloneWorker.meshes,
      glbWorkerJobsDelta: afterGlbStats.completedJobs - beforeGlbCompleted,
      activeWorkersWithinCap: finalStats.activeWorkers >= 1 && finalStats.activeWorkers <= maxCap,
      corruptRejected,
      postErrorHeader,
    };
  }, MAX_ASSET_WORKERS);

  expect(result.mobileLimit).toBe(1);
  expect(result.clampedLimit).toBe(MAX_ASSET_WORKERS);
  expect(result.bpkCountMatch).toBe(true);
  expect(result.bpkMismatches).toBe(0);
  expect(result.workerActiveAfterBpk).toBeGreaterThanOrEqual(1);
  expect(result.workerCompletedAfterBpk).toBeGreaterThan(0);
  expect(result.pmremPredecodeDiffs).toBe(0);
  expect(result.pmremAsyncDiffs).toBe(0);
  expect(result.zoneParity).toBe(true);
  expect(result.zoneMeshes).toBeGreaterThan(0);
  expect(result.standaloneParity).toBe(true);
  expect(result.standaloneMeshes).toBeGreaterThan(0);
  expect(result.glbWorkerJobsDelta).toBeGreaterThan(2);
  expect(result.activeWorkersWithinCap).toBe(true);
  expect(result.corruptRejected).toBe(true);
  expect(result.postErrorHeader).toBe('PMR2');
});
