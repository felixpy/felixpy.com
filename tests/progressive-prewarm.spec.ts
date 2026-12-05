import { expect, test } from '@playwright/test';
import {
  BoxGeometry,
  DataTexture,
  Group,
  LoadingManager,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  PointLight,
  Scene,
  type Object3D,
  type Texture,
  type WebGLRenderer,
} from 'three';
import { rearLoading } from '../src/scene/rear-loading';
import {
  applyZoneGate,
  createProgressivePrewarmScheduler,
  releaseZoneGate,
  roomWarmup,
  withZoneGateTemporarilyReleased,
  type PrewarmBoostTarget,
} from '../src/scene/room-warmup';

function createReadyTexture() {
  const texture = new DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  texture.needsUpdate = true;
  return texture;
}

test('compileVisible compiles only initial P0 frustum meshes and uploads only P0 textures', async () => {
  const scene = new Scene();
  const camera = new PerspectiveCamera(50, 1, 0.1, 100);
  camera.updateMatrixWorld(true);
  const geometry = new BoxGeometry(0.2, 0.2, 0.2);

  const deskTex = createReadyTexture();
  const rearTex = createReadyTexture();
  const hiddenTex = createReadyTexture();
  const offscreenTex = createReadyTexture();

  const deskGroup = new Group();
  deskGroup.userData.studioZone = 'desk';
  const deskMesh = new Mesh(geometry, new MeshBasicMaterial({ map: deskTex }));
  deskMesh.position.set(0, 0, -3);
  deskGroup.add(deskMesh);

  const hiddenCloseUp = new Mesh(geometry, new MeshBasicMaterial({ map: hiddenTex }));
  hiddenCloseUp.position.set(0, 0, -3);
  hiddenCloseUp.visible = false;
  hiddenCloseUp.userData.studioWarmable = true;
  deskGroup.add(hiddenCloseUp);

  const offscreenMesh = new Mesh(
    geometry,
    new MeshBasicMaterial({ map: offscreenTex, alphaTest: 0.2 }),
  );
  offscreenMesh.position.set(0, 0, 5);
  deskGroup.add(offscreenMesh);

  const rearGroup = new Group();
  rearGroup.userData.studioZone = 'south-rear';
  const rearMesh = new Mesh(geometry, new MeshBasicMaterial({ map: rearTex }));
  rearMesh.position.set(0, 0, -3);
  rearGroup.add(rearMesh);

  scene.add(deskGroup, rearGroup);

  const compiledIds: number[] = [];
  const uploaded: Texture[] = [];
  const renderer = {
    extensions: { has: (name: string) => name === 'KHR_parallel_shader_compile' },
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    compileAsync(batch: Object3D) {
      compiledIds.push(...batch.children.map((child) => child.id));
      return Promise.resolve(batch);
    },
    initTexture(texture: Texture) {
      uploaded.push(texture);
    },
  } as unknown as WebGLRenderer;

  const originalRaf = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = (cb) => {
    queueMicrotask(() => cb(performance.now()));
    return 0;
  };
  const warmup = roomWarmup(renderer, scene, camera);
  try {
    const progress: number[] = [];
    await warmup.compileVisible(null, (ratio) => progress.push(ratio), {
      excludeZones: new Set(['east-workshop', 'south-rear']),
    });
    expect(compiledIds).toEqual([deskMesh.id]);
    expect(progress.at(-1)).toBe(1);

    const uploadRes = warmup.uploadFrontBudget(10, 10);
    expect(uploadRes.done).toBe(true);
    expect(uploaded).toEqual([deskTex]);

    // With includeNonExcludedVisible, P0 periphery meshes (outside strict static frustum)
    // are also compiled so gentle desk pans incur 0 shader compiles, while rear zones and
    // hidden close-up meshes stay excluded.
    await warmup.compileVisible(null, undefined, {
      excludeZones: new Set(['east-workshop', 'south-rear']),
      includeNonExcludedVisible: true,
    });
    expect(compiledIds).toEqual([deskMesh.id, offscreenMesh.id]);
    const peripheryUpload = warmup.uploadFrontBudget(10, 10);
    expect(peripheryUpload.done).toBe(true);
    expect(uploaded).toEqual([deskTex, offscreenTex]);
  } finally {
    warmup.dispose();
    if (originalRaf) globalThis.requestAnimationFrame = originalRaf;
    else Reflect.deleteProperty(globalThis, 'requestAnimationFrame');
    for (const m of [deskMesh, hiddenCloseUp, offscreenMesh, rearMesh]) {
      (m.material as MeshBasicMaterial).dispose();
    }
    for (const t of [deskTex, rearTex, hiddenTex, offscreenTex]) t.dispose();
    geometry.dispose();
  }
});

test('progressive scheduler enforces strict P0 -> P1 -> P2 order and respects mobile window gating', async () => {
  const p1Gate = Promise.withResolvers<void>();
  const p2Gate = Promise.withResolvers<void>();
  const events: string[] = [];
  let p2PreloadAll: boolean | undefined;

  const scheduler = createProgressivePrewarmScheduler({
    preloadAllWindowCities: false,
    startP1: () => {
      events.push('p1-start');
      return p1Gate.promise;
    },
    startP2: ({ preloadAllWindowCities }) => {
      p2PreloadAll = preloadAllWindowCities;
      events.push('p2-start');
      return p2Gate.promise;
    },
  });

  expect(scheduler.state().phase).toBe('p0');
  expect(events).toEqual([]);

  scheduler.markP0Complete();
  expect(scheduler.state().phase).toBe('p1');
  expect(events).toEqual(['p1-start']);

  p1Gate.resolve();
  await expect.poll(() => scheduler.state().p2Started).toBe(true);
  expect(events).toEqual(['p1-start', 'p2-start']);
  expect(p2PreloadAll).toBe(false);
  expect(scheduler.state().phase).toBe('p2');
  expect(scheduler.checkComplete(true)).toBe(false);

  p2Gate.resolve();
  await expect.poll(() => scheduler.state().p2Done).toBe(true);
  expect(scheduler.checkComplete(true)).toBe(true);
  expect(scheduler.state().phase).toBe('complete');
});

test('interaction-yielding pauses background tasks during drag, paused state, and 160ms cooldown', () => {
  let clock = 1000;
  const ran: string[] = [];
  const scheduler = createProgressivePrewarmScheduler({
    interactionCooldownMs: 160,
    preloadAllWindowCities: true,
    startP1: () => Promise.resolve(),
    startP2: () => Promise.resolve(),
    now: () => clock,
  });

  scheduler.enqueueIdleTask(() => ran.push('task-1'), { priority: 10, zone: 'east-workshop' });
  scheduler.enqueueIdleTask(() => ran.push('task-2'), { priority: 10, zone: 'east-workshop' });
  scheduler.markZoneReadyForSweep('east-workshop');

  // Paused (e.g. mobile profile overlay open) blocks everything.
  expect(scheduler.canRunBackgroundWork(false, true)).toBe(false);
  expect(scheduler.runIdleSlice(false, true)).toBe(0);
  expect(scheduler.nextZoneSweep(false, true, true)).toBeNull();

  // Active interaction blocks everything.
  expect(scheduler.canRunBackgroundWork(true, false)).toBe(false);
  expect(scheduler.runIdleSlice(true, false)).toBe(0);
  expect(scheduler.nextZoneSweep(true, false, true)).toBeNull();

  // Release at t=1000ms starts 160ms cooldown.
  expect(scheduler.canRunBackgroundWork(false, false)).toBe(false);
  clock = 1159;
  expect(scheduler.canRunBackgroundWork(false, false)).toBe(false);
  expect(scheduler.runIdleSlice(false, false)).toBe(0);

  // At t=1160ms cooldown expires and one localized idle task runs per slice.
  clock = 1160;
  expect(scheduler.canRunBackgroundWork(false, false)).toBe(true);
  expect(scheduler.runIdleSlice(false, false, { maxTasks: 1 })).toBe(1);
  expect(ran).toEqual(['task-1']);
  // Sweeps wait until pending idle tasks drain.
  expect(scheduler.nextZoneSweep(false, false, true)).toBeNull();

  expect(scheduler.runIdleSlice(false, false, { maxTasks: 1 })).toBe(1);
  expect(ran).toEqual(['task-1', 'task-2']);
  // Sweeps also wait for GPU shaders/textures to be idle.
  expect(scheduler.nextZoneSweep(false, false, false)).toBeNull();
  expect(scheduler.nextZoneSweep(false, false, true)).toBe('east-workshop');
  // Each zone sweeps at most once.
  expect(scheduler.nextZoneSweep(false, false, true)).toBeNull();
});

test('early turn and remote boost reprioritize tasks, sweeps, and trigger P2 early', () => {
  const p1Gate = Promise.withResolvers<void>();
  const boosts: PrewarmBoostTarget[] = [];
  let p2Calls = 0;

  const scheduler = createProgressivePrewarmScheduler({
    interactionCooldownMs: 0,
    preloadAllWindowCities: true,
    startP1: () => p1Gate.promise,
    startP2: () => {
      p2Calls++;
      return Promise.resolve();
    },
    onBoost: (target) => boosts.push(target),
  });

  scheduler.markP0Complete();
  const order: string[] = [];
  scheduler.enqueueIdleTask(() => order.push('east'), { priority: 20, zone: 'east-workshop' });
  scheduler.enqueueIdleTask(() => order.push('south'), { priority: 10, zone: 'south-rear' });
  scheduler.markZoneReadyForSweep('east-workshop');
  scheduler.markZoneReadyForSweep('south-rear');

  // User turns toward south-rear early: south task & sweep jump ahead of east.
  scheduler.boost('gear');
  expect(scheduler.runIdleSlice(false, false, { maxTasks: 1 })).toBe(1);
  expect(order).toEqual(['south']);
  expect(scheduler.runIdleSlice(false, false, { maxTasks: 1 })).toBe(1);
  expect(order).toEqual(['south', 'east']);
  expect(scheduler.nextZoneSweep(false, false, true)).toBe('south-rear');

  // User opens window/remote before P1 finishes: P2 triggers immediately without duplicating.
  expect(p2Calls).toBe(0);
  scheduler.boost('window');
  expect(p2Calls).toBe(1);
  scheduler.boost('window');
  expect(p2Calls).toBe(1);
  expect(boosts).toEqual(['gear', 'window', 'window']);
  p1Gate.resolve();
});

test('stepIdle micro-batches <=2 shaders while idle, pauses during interaction, and trickles <=2 textures', async () => {
  const scene = new Scene();
  const camera = new PerspectiveCamera(50, 1, 0.1, 100);
  const geometry = new BoxGeometry(0.2, 0.2, 0.2);

  const subtree = new Group();
  const meshes = [0, 1, 2].map((index) => {
    const mat = new MeshBasicMaterial({
      color: 0xffffff - index * 0x111111,
      alphaTest: (index + 1) * 0.1,
    });
    // Distinct shader keys via customProgramCacheKey so all 3 need separate compiles.
    mat.customProgramCacheKey = () => `idle-test-${index}`;
    const m = new Mesh(geometry, mat);
    m.visible = false;
    m.userData.studioZoneCulled = true;
    subtree.add(m);
    return m;
  });
  scene.add(subtree);

  const textures = [0, 1, 2].map(() => createReadyTexture());
  const batches: number[][] = [];
  const linkResolvers: ((value: Object3D) => void)[] = [];
  const uploaded: Texture[] = [];
  const renderer = {
    extensions: { has: (name: string) => name === 'KHR_parallel_shader_compile' },
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    compileAsync(batch: Object3D) {
      batches.push(batch.children.map((c) => c.id));
      return new Promise<Object3D>((resolve) => linkResolvers.push(resolve));
    },
    initTexture(texture: Texture) {
      uploaded.push(texture);
    },
  } as unknown as WebGLRenderer;

  const warmup = roomWarmup(renderer, scene, camera);
  try {
    warmup.scanSubtree(subtree);
    for (const tex of textures) warmup.enqueueTexture(tex);

    // Paused (interacting): zero compiles and zero uploads.
    const pausedRes = warmup.stepIdle(null, { paused: true });
    expect(pausedRes.compiled).toBe(0);
    expect(pausedRes.uploaded).toBe(0);
    expect(batches).toHaveLength(0);

    // First idle tick submits at most 2 shaders asynchronously and overlaps texture upload.
    const first = warmup.stepIdle(null, { paused: false, maxTextures: 1, textureBudgetMs: 10 });
    expect(first.compiled).toBe(2);
    expect(first.linking).toBe(true);
    expect(first.uploaded).toBe(1);
    expect(batches).toEqual([[meshes[0].id, meshes[1].id]]);
    // Culled visibility is restored immediately after submission.
    expect(meshes[0].visible).toBe(false);

    // While linking is in flight, next idle tick does not stack more compiles but still uploads textures concurrently.
    const inflight = warmup.stepIdle(null, { paused: false, maxTextures: 1, textureBudgetMs: 10 });
    expect(inflight.compiled).toBe(0);
    expect(inflight.uploaded).toBe(1);
    expect(inflight.linking).toBe(true);
    expect(inflight.gpuReadyForZone).toBe(false);

    linkResolvers.shift()!(subtree);
    await Promise.resolve();
    await Promise.resolve();

    // Second idle tick compiles the 3rd shader and uploads the 3rd texture concurrently.
    const second = warmup.stepIdle(null, { paused: false, maxTextures: 2, textureBudgetMs: 10 });
    expect(second.compiled).toBe(1);
    expect(second.uploaded).toBe(1);
    expect(batches).toHaveLength(2);
    linkResolvers.shift()!(subtree);
    await Promise.resolve();
    await Promise.resolve();

    // Once all async links finish and textures are uploaded, both gpuReadyForZone and idleDone are true.
    const doneTick = warmup.stepIdle(null, { paused: false, maxTextures: 2, textureBudgetMs: 10 });
    expect(doneTick.uploaded).toBe(0);
    expect(doneTick.gpuReadyForZone).toBe(true);
    expect(doneTick.idleDone).toBe(true);
    expect(uploaded).toEqual(textures);
  } finally {
    warmup.dispose();
    for (const resolve of linkResolvers) resolve(subtree);
    for (const m of meshes) (m.material as MeshBasicMaterial).dispose();
    for (const t of textures) t.dispose();
    geometry.dispose();
  }
});

test('rearLoading resolves areaReady per zone before full rearReady completes', async () => {
  const rear = rearLoading(new LoadingManager(), true);
  const benchGate = Promise.withResolvers<void>();
  const gearGate = Promise.withResolvers<void>();
  rear.defer('bench')(() => benchGate.promise);
  rear.defer('gear')(() => gearGate.promise);

  let benchResolved = false;
  let gearResolved = false;
  let allResolved = false;
  void rear.areaReady('bench').then(() => (benchResolved = true));
  void rear.areaReady('gear').then(() => (gearResolved = true));
  const ready = rear.prepare().then(() => (allResolved = true));

  benchGate.resolve();
  await expect.poll(() => benchResolved).toBe(true);
  expect(gearResolved).toBe(false);
  expect(allResolved).toBe(false);

  gearGate.resolve();
  await ready;
  expect(gearResolved).toBe(true);
  expect(allResolved).toBe(true);
});

test('Zone Readiness Gate hides P1 props light-safely, allows background warmup, and unlocks cleanly', async () => {
  const scene = new Scene();
  const camera = new PerspectiveCamera(50, 1, 0.1, 100);
  camera.updateMatrixWorld(true);
  const geometry = new BoxGeometry(0.2, 0.2, 0.2);

  const rearRoot = new Group();
  rearRoot.userData.studioZone = 'south-rear';
  const fixtureGroup = new Group();
  const light = new PointLight(0xffffff, 1);
  const propMesh = new Mesh(geometry, new MeshBasicMaterial({ alphaTest: 0.3 }));
  propMesh.position.set(0, 0, -3);
  fixtureGroup.add(light, propMesh);
  const culledProp = new Mesh(geometry, new MeshBasicMaterial());
  culledProp.visible = false;
  culledProp.userData.studioZoneCulled = true;
  rearRoot.add(fixtureGroup, culledProp);
  scene.add(rearRoot);

  const hidden = new Set<Object3D>();
  applyZoneGate([rearRoot], hidden);

  // Lights and their ancestors stay visible so Three.js light counts never recompile shaders.
  expect(rearRoot.visible).toBe(true);
  expect(fixtureGroup.visible).toBe(true);
  expect(light.visible).toBe(true);
  // Prop mesh is gated hidden.
  expect(propMesh.visible).toBe(false);
  expect(propMesh.userData.studioZoneGated).toBe(true);

  // Batching helper temporarily exposes gated props, then re-hides them synchronously.
  let seenVisibleDuringBatch = false;
  withZoneGateTemporarilyReleased(rearRoot, () => {
    seenVisibleDuringBatch = propMesh.visible;
  });
  expect(seenVisibleDuringBatch).toBe(true);
  expect(propMesh.visible).toBe(false);

  // roomWarmup.scanSubtree + stepIdle can compile shaders for gated hidden props while keeping them hidden.
  const compiledIds: number[] = [];
  const renderer = {
    extensions: { has: (name: string) => name === 'KHR_parallel_shader_compile' },
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    compileAsync(batch: Object3D) {
      compiledIds.push(...batch.children.map((c) => c.id));
      return Promise.resolve(batch);
    },
  } as unknown as WebGLRenderer;

  const warmup = roomWarmup(renderer, scene, camera);
  try {
    warmup.scanSubtree(rearRoot);
    const res = warmup.stepIdle(null, { paused: false, maxCompileBatch: 2 });
    expect(res.compiled).toBeGreaterThanOrEqual(1);
    expect(compiledIds).toContain(propMesh.id);
    // Remains hidden after async compile submission until unlocked.
    expect(propMesh.visible).toBe(false);
  } finally {
    warmup.dispose();
  }

  // Unlocking reveals non-culled gated props and keeps zone-culled nodes hidden.
  releaseZoneGate(hidden);
  expect(propMesh.visible).toBe(true);
  expect(propMesh.userData.studioZoneGated).toBeUndefined();
  expect(culledProp.visible).toBe(false);

  (propMesh.material as MeshBasicMaterial).dispose();
  (culledProp.material as MeshBasicMaterial).dispose();
  geometry.dispose();
});

test('P0 compileVisible warms culled furniture shells while skipping gated deferred prop containers', async () => {
  const scene = new Scene();
  const camera = new PerspectiveCamera(50, 1, 0.1, 100);
  camera.position.set(0, 0, 0);
  camera.lookAt(0, 0, -5);
  camera.updateMatrixWorld(true);
  const geometry = new BoxGeometry(0.4, 0.4, 0.4);

  // Off-screen furniture container (culled by zoneCuller in initial desk view) holding both
  // a P0 shell mesh (e.g. vitrine glass cabinet / workbench frame) and a deferred P1 prop mount.
  const cabinetRoot = new Group();
  cabinetRoot.userData.studioZone = 'south-rear';
  cabinetRoot.visible = false;
  cabinetRoot.userData.studioZoneCulled = true;

  const shellTex = createReadyTexture();
  const shellMesh = new Mesh(geometry, new MeshBasicMaterial({ map: shellTex }));
  shellMesh.position.set(0, 0, 5);

  const deferredMount = new Group();
  const propTex = createReadyTexture();
  const propMesh = new Mesh(geometry, new MeshBasicMaterial({ map: propTex, alphaTest: 0.4 }));
  propMesh.position.set(0, 0, 5);
  deferredMount.add(propMesh);

  cabinetRoot.add(shellMesh, deferredMount);
  scene.add(cabinetRoot);

  // Gate ONLY the deferred prop container, NOT the furniture shell.
  const hidden = new Set<Object3D>();
  applyZoneGate([deferredMount], hidden);
  expect(shellMesh.visible).toBe(true);
  expect(shellMesh.userData.studioZoneGated).toBeUndefined();
  expect(deferredMount.visible).toBe(false);
  expect(deferredMount.userData.studioZoneGated).toBe(true);

  const compiledIds: number[] = [];
  const uploadedTextures: Texture[] = [];
  const renderer = {
    extensions: { has: (name: string) => name === 'KHR_parallel_shader_compile' },
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    compileAsync(batch: Object3D) {
      compiledIds.push(...batch.children.map((c) => c.id));
      return Promise.resolve(batch);
    },
    initTexture(tex: Texture) {
      uploadedTextures.push(tex);
    },
  } as unknown as WebGLRenderer;

  const warmup = roomWarmup(renderer, scene, camera);
  try {
    await warmup.compileVisible(null, undefined, { includeNonExcludedVisible: true });
    warmup.uploadFrontBudget(20, 10);

    // P0 furniture shell was compiled & its texture uploaded even though cabinetRoot was zone-culled.
    expect(compiledIds).toContain(shellMesh.id);
    expect(uploadedTextures).toContain(shellTex);
    // Deferred prop container was skipped in P0.
    expect(compiledIds).not.toContain(propMesh.id);
    expect(uploadedTextures).not.toContain(propTex);
    // Zone-culled container remains culled after P0 compileVisible.
    expect(cabinetRoot.visible).toBe(false);

    // Later P1 background scanSubtree + stepIdle compiles & uploads the gated prop container.
    warmup.scanSubtree(deferredMount);
    const compileStep = warmup.stepIdle(null, { paused: false, maxCompileBatch: 2 });
    expect(compileStep.compiled).toBe(1);
    expect(compiledIds).toContain(propMesh.id);
    // Still hidden until unlocked.
    expect(deferredMount.visible).toBe(false);
  } finally {
    warmup.dispose();
  }

  releaseZoneGate(hidden);
  expect(deferredMount.visible).toBe(true);
  expect(deferredMount.userData.studioZoneGated).toBeUndefined();

  shellTex.dispose();
  propTex.dispose();
  (shellMesh.material as MeshBasicMaterial).dispose();
  (propMesh.material as MeshBasicMaterial).dispose();
  geometry.dispose();
});

test('independent P1 zones unlock without waiting on other zones and gate startP2 until all P1 zones sweep', async () => {
  const order: string[] = [];
  const scheduler = createProgressivePrewarmScheduler({
    interactionCooldownMs: 80,
    preloadAllWindowCities: true,
    p1Zones: ['east-workshop', 'south-rear'],
    async startP1() {
      order.push('p1');
    },
    async startP2() {
      order.push('p2');
    },
  });

  scheduler.markP0Complete();
  await Promise.resolve();
  await Promise.resolve();

  // P1 async fetch settled, but P2 must wait until both east-workshop and south-rear unlock.
  expect(order).toEqual(['p1']);
  expect(scheduler.state().p2Started).toBe(false);

  // south-rear still has a pending idle task, while east-workshop is ready to sweep.
  scheduler.enqueueIdleTask(() => order.push('south-task'), { priority: 15, zone: 'south-rear' });
  scheduler.markZoneReadyForSweep('east-workshop');

  // east-workshop unlocks immediately without waiting for south-rear's idle task!
  expect(scheduler.nextZoneSweep(false, false, true)).toBe('east-workshop');
  expect(scheduler.state().p2Started).toBe(false);

  // Run south-rear's idle task and mark it ready.
  expect(scheduler.runIdleSlice(false, false, { maxTasks: 4, budgetMs: 5 })).toBe(1);
  scheduler.markZoneReadyForSweep('south-rear');
  expect(scheduler.nextZoneSweep(false, false, true)).toBe('south-rear');

  // Now both P1 zones are unlocked -> P2 triggers immediately!
  await Promise.resolve();
  expect(order).toEqual(['p1', 'south-task', 'p2']);
  expect(scheduler.state().p2Started).toBe(true);
});
