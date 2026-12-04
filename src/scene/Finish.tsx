import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo, useRef, type RefObject } from 'react';
import { DepthTexture, HalfFloatType, Vector4, WebGLRenderTarget, type Object3D } from 'three';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import type { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import type { RoomLook } from '../app/environment';
import { detectGraphicsProfile, type GraphicsTier } from '../app/graphics-device';
import { roomColorGrade } from './room-color-grade';
import { roomWarmup } from './room-warmup';
import { roomOcclusion } from './room-occlusion';
import { roomFirstFrame } from './room-first-frame';
import { roomDepthPrefill } from './room-depth-prefill';
import { roomSkyClear } from './room-sky-clear';

export type FirstPicture = 'loading' | 'interactive' | 'preparing' | 'drawn';

function occlusionWarmup(occlusion?: GTAOPass) {
  return occlusion
    ? [
        { material: occlusion.gtaoMaterial, target: occlusion.gtaoRenderTarget },
        { material: occlusion.pdMaterial, target: occlusion.pdRenderTarget },
      ]
    : [];
}

export function Finish({
  enabled,
  look,
  roomVisible,
  screen,
  firstPicture,
  detailRevision,
  workbench,
  setLowScale,
  nativeLow,
  simpleLow,
  roomMode,
  onInteractive,
  night,
  firstFrame,
  progressiveStartup,
  interacting,
  cssGrade = false,
  fullPrewarm = false,
  earlyPrewarmReady,
  assetsReady,
  forceAllZones,
  onPrewarmProgress,
  onPrewarmDone,
  paused = false,
  idleFpsCap = null,
  maxDpr,
}: {
  enabled: boolean;
  look: RoomLook;
  roomVisible: boolean;
  screen: RefObject<HTMLDivElement | null>;
  firstPicture: RefObject<FirstPicture>;
  detailRevision: RefObject<number>;
  workbench: { roots: readonly Object3D[]; ready: Promise<void> };
  setLowScale: (scale: number) => void;
  nativeLow: boolean;
  simpleLow: boolean;
  roomMode: boolean;
  onInteractive: () => void;
  night: boolean;
  firstFrame: ReturnType<typeof roomFirstFrame>;
  progressiveStartup: boolean;
  interacting: RefObject<boolean>;
  cssGrade?: boolean;
  fullPrewarm?: boolean;
  earlyPrewarmReady?: RefObject<boolean>;
  assetsReady?: RefObject<boolean>;
  forceAllZones?: RefObject<boolean>;
  onPrewarmProgress?: (ratio: number, status: string) => void;
  onPrewarmDone?: () => void;
  paused?: boolean;
  idleFpsCap?: number | null;
  maxDpr?: number;
}) {
  const { gl, scene, camera, size, viewport, setDpr } = useThree();
  const device = useMemo(() => detectGraphicsProfile(gl.getContext()), [gl]);
  const grade = useMemo(roomColorGrade, []);
  const prefill = useMemo(() => {
    const mode = new URLSearchParams(location.search).get('studio-depth-prefill');
    if (nativeLow && (mode === 'coarse' || mode === 'wide'))
      return roomDepthPrefill({ wide: mode === 'wide' });
  }, [nativeLow]);
  const warmupOverride = useMemo(
    () => new URLSearchParams(location.search).get('studio-warmup'),
    [],
  );
  const legacyGtao = useMemo(
    () => new URLSearchParams(location.search).get('studio-gtao') === 'legacy',
    [],
  );
  const useLegacyGtao =
    enabled &&
    legacyGtao &&
    device.allowOffscreenGtao &&
    gl.extensions.has('EXT_color_buffer_float');
  const useCssGrade = cssGrade && !useLegacyGtao;
  const previewLook: RoomLook = useCssGrade ? 'neutral' : look;
  const progressive = progressiveStartup && useLegacyGtao;
  const warmup = warmupOverride ?? (progressive ? 'isolated-catch-up' : null);
  const warmWorkbench = warmup === 'workbench';
  const pacing = warmup === 'paced' || warmup === 'adaptive' ? warmup : undefined;
  const catchUp = warmup === 'catch-up';
  const isolatedCatchUp = warmup === 'isolated-catch-up';
  const liveFront = useMemo(
    () =>
      nativeLow &&
      !enabled &&
      warmup === null &&
      new URLSearchParams(location.search).get('studio-warmup-live') === 'front',
    [enabled, nativeLow, warmup],
  );
  const keepPreviewPrograms = useMemo(
    () =>
      !useLegacyGtao && new URLSearchParams(location.search).get('studio-tea-warmup') !== 'legacy',
    [useLegacyGtao],
  );
  const activeTier = useRef<GraphicsTier>(device.tier);
  const wasInComputer = useRef(false);
  const wasInteracting = useRef(false);
  const lastLook = useRef<RoomLook>(look);
  useEffect(() => () => firstFrame.dispose(), [firstFrame]);
  useEffect(() => () => grade.dispose(), [grade]);
  useEffect(() => () => prefill?.dispose(), [prefill]);
  const pipeline = useRef<{
    beauty: WebGLRenderTarget;
    composite?: WebGLRenderTarget;
    occlusion: GTAOPass;
    drawBeauty?: ReturnType<typeof roomSkyClear>;
    output: OutputPass;
  } | null>(null);
  const lastRoomFrame = useRef(0);
  const lastIdleFrame = useRef(-1);
  const frameMarker = useRef<ReturnType<
    typeof import('./room-frame-marker').roomFrameMarker
  > | null>(null);
  const shaders = useRef<'cold' | 'pending' | 'ready'>('cold');
  const previewNext = useRef(true);
  const prewarmStage = useRef<'waiting' | 'compiling' | 'uploading' | 'sweeping' | 'done'>(
    'waiting',
  );
  const earlyWarmStarted = useRef(false);
  const earlyLastScan = useRef(0);
  const uploadsDone = useRef(false);
  const sweepStep = useRef(0);
  const savedViewport = useRef(new Vector4());
  const savedScissor = useRef(new Vector4());
  const preparation = useRef<ReturnType<typeof roomWarmup> | null>(null);
  const workbenchPreparation = useRef<ReturnType<typeof roomWarmup> | null>(null);
  const scannedRevision = useRef(-1);
  const sample = useRef({ frames: 0, slowFrames: 0, elapsed: 0, headroom: 0 });
  const interactionDrs = useRef<{ active: boolean; restDpr: number; releasedAt: number }>({
    active: false,
    restDpr: 0,
    releasedAt: 0,
  });

  useEffect(() => {
    if (new URLSearchParams(location.search).get('studio-present-witness') !== 'roi') return;
    let active = true;
    void import('./room-frame-marker').then(({ roomFrameMarker }) => {
      if (active) frameMarker.current = roomFrameMarker();
    });
    return () => {
      active = false;
      frameMarker.current?.dispose();
      frameMarker.current = null;
    };
  }, []);

  useEffect(() => {
    if (!warmWorkbench || !gl.extensions.has('KHR_parallel_shader_compile')) return;
    const pending = roomWarmup(
      gl,
      scene,
      camera,
      [],
      undefined,
      workbench.roots,
      keepPreviewPrograms,
    );
    let disposed = false;
    void workbench.ready.then(() => {
      if (!disposed) workbenchPreparation.current = pending;
    });
    return () => {
      disposed = true;
      workbenchPreparation.current = null;
      pending.dispose();
    };
  }, [camera, enabled, gl, keepPreviewPrograms, scene, warmWorkbench, workbench]);

  useEffect(() => {
    if (!catchUp && !isolatedCatchUp && !liveFront && !keepPreviewPrograms) return;
    return () => {
      preparation.current?.dispose();
      preparation.current = null;
      shaders.current = 'cold';
      previewNext.current = true;
    };
  }, [camera, catchUp, enabled, gl, grade, isolatedCatchUp, keepPreviewPrograms, liveFront, scene]);

  useEffect(() => {
    gl.domElement.dataset.graphicsTier = activeTier.current;
    const onVisibility = () => {
      if (!document.hidden) {
        sample.current.frames =
          sample.current.slowFrames =
          sample.current.elapsed =
          sample.current.headroom =
            0;
        lastRoomFrame.current = 0;
        lastIdleFrame.current = -1;
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [gl]);

  useEffect(() => {
    if (paused) return;
    sample.current.frames =
      sample.current.slowFrames =
      sample.current.elapsed =
      sample.current.headroom =
        0;
    lastRoomFrame.current = 0;
    lastIdleFrame.current = -1;
  }, [paused]);

  useEffect(() => {
    if (!useLegacyGtao) return;
    const options = new URLSearchParams(location.search);
    const fusedOutput = options.get('studio-output') !== 'legacy';
    const depth = new DepthTexture(1, 1);
    const beauty = new WebGLRenderTarget(1, 1, {
      type: HalfFloatType,
      samples: Math.min(4, gl.capabilities.maxSamples),
      depthTexture: depth,
    });
    const composite = fusedOutput
      ? undefined
      : new WebGLRenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });
    const occlusion = roomOcclusion(scene, camera, depth);
    if (fusedOutput) occlusion.output = GTAOPass.OUTPUT.Off;
    const output = grade.outputPass(
      fusedOutput ? { map: occlusion.gtaoMap, intensity: occlusion.blendIntensity } : undefined,
    );
    const drawBeauty = options.get('studio-sky') === 'clear' ? roomSkyClear(scene) : undefined;
    pipeline.current = { beauty, composite, occlusion, output, drawBeauty };
    return () => {
      pipeline.current = null;
      occlusion.dispose();
      occlusion.gtaoMaterial.dispose();
      occlusion.blendMaterial.dispose();
      output.dispose();
      beauty.dispose();
      composite?.dispose();
    };
  }, [camera, gl, grade, scene, useLegacyGtao]);

  useEffect(() => {
    const active = pipeline.current;
    if (!active) return;
    const width = Math.max(1, Math.floor(size.width * viewport.dpr));
    const height = Math.max(1, Math.floor(size.height * viewport.dpr));
    active.beauty.setSize(width, height);
    active.composite?.setSize(width, height);
    active.occlusion.setSize(Math.ceil(width / 2), Math.ceil(height / 2));
  }, [camera, enabled, gl, scene, size.width, size.height, viewport.dpr]);

  useFrame(({ clock }, delta) => {
    if (document.hidden || paused) return;
    const active = pipeline.current;
    if (fullPrewarm && firstPicture.current !== 'drawn') {
      if (prewarmStage.current === 'waiting') {
        if (!assetsReady?.current) {
          if (earlyPrewarmReady?.current) {
            if (!preparation.current) {
              const early = roomWarmup(
                gl,
                scene,
                camera,
                undefined,
                undefined,
                undefined,
                keepPreviewPrograms,
              );
              preparation.current = early;
              earlyWarmStarted.current = true;
              earlyLastScan.current = performance.now();
              performance.mark('studio-room-shader-warm-start');
              void early.compileAll(active?.beauty ?? null);
            } else {
              const nowMs = performance.now();
              if (nowMs - earlyLastScan.current >= 150) {
                earlyLastScan.current = nowMs;
                preparation.current.scan();
              }
              preparation.current.uploadAll(20);
            }
          }
          return;
        }
        prewarmStage.current = 'compiling';
        uploadsDone.current = false;
        const pending =
          preparation.current ??
          roomWarmup(gl, scene, camera, undefined, undefined, undefined, keepPreviewPrograms);
        preparation.current = pending;
        scannedRevision.current = detailRevision.current;
        if (!earlyWarmStarted.current) performance.mark('studio-room-shader-warm-start');
        onPrewarmProgress?.(0.5, 'Compiling shaders...');
        const onCompileDone = () => {
          if (preparation.current !== pending) return;
          performance.mark('studio-room-shader-warm-end');
          shaders.current = 'ready';
          if (uploadsDone.current) {
            prewarmStage.current = 'sweeping';
            sweepStep.current = 0;
            if (forceAllZones) forceAllZones.current = true;
            onPrewarmProgress?.(0.9, 'Warming up lighting & views...');
          } else {
            prewarmStage.current = 'uploading';
            onPrewarmProgress?.(0.76, 'Uploading assets to GPU...');
          }
        };
        void pending
          .compileAll(active?.beauty ?? null, (ratio) => {
            if (preparation.current === pending)
              onPrewarmProgress?.(0.5 + ratio * 0.26, 'Compiling shaders...');
          })
          .then(onCompileDone, onCompileDone);
        return;
      }
      if (prewarmStage.current === 'compiling') {
        if (!uploadsDone.current && preparation.current) {
          const result = preparation.current.uploadAll(35);
          uploadsDone.current = result.done;
        }
        return;
      }
      if (prewarmStage.current === 'uploading') {
        const result = preparation.current?.uploadAll(35) ?? { done: true, remaining: 0, total: 1 };
        const uploaded = 1 - result.remaining / result.total;
        onPrewarmProgress?.(0.76 + uploaded * 0.14, 'Uploading assets to GPU...');
        if (result.done) {
          uploadsDone.current = true;
          prewarmStage.current = 'sweeping';
          sweepStep.current = 0;
          if (forceAllZones) forceAllZones.current = true;
          onPrewarmProgress?.(0.9, 'Warming up lighting & views...');
        }
        return;
      }
      if (prewarmStage.current === 'sweeping') {
        const step = sweepStep.current;
        const sweepYaws = [-Math.PI / 2, Math.PI, Math.PI / 2];
        const renderSceneFrame = (skipGrade = false) => {
          if (!active) {
            gl.render(scene, camera);
            if (!useCssGrade && !skipGrade) {
              grade.select(look);
              grade.gradeScreen(gl);
            }
          } else {
            grade.select(look);
            const { beauty, composite, occlusion, output, drawBeauty } = active;
            const color = composite ?? beauty;
            gl.setRenderTarget(beauty);
            if (drawBeauty) drawBeauty(gl, camera);
            else gl.render(scene, camera);
            occlusion.render(gl, color, beauty, delta, false);
            output.render(gl, beauty, color, delta, false);
          }
        };
        if (step < sweepYaws.length) {
          if (step === 0) gl.shadowMap.needsUpdate = true;
          const savedX = camera.rotation.x;
          const savedY = camera.rotation.y;
          const savedZ = camera.rotation.z;
          const savedOrder = camera.rotation.order;
          const perspective = 'fov' in camera && typeof camera.fov === 'number' ? camera : null;
          const savedFov = perspective?.fov;
          const useTinySweep = !active;
          const savedScissorTest = useTinySweep ? gl.getScissorTest() : false;
          if (useTinySweep) {
            gl.getViewport(savedViewport.current);
            gl.getScissor(savedScissor.current);
          }
          try {
            if (useTinySweep) {
              const sweepSize = Math.max(1, Math.round(64 / gl.getPixelRatio()));
              gl.setViewport(0, 0, sweepSize, sweepSize);
              gl.setScissor(0, 0, sweepSize, sweepSize);
              gl.setScissorTest(true);
            }
            if (perspective) {
              perspective.fov = 100;
              perspective.updateProjectionMatrix();
            }
            camera.rotation.set(0, sweepYaws[step], 0, 'YXZ');
            camera.updateMatrixWorld(true);
            renderSceneFrame(true);
          } finally {
            camera.rotation.set(savedX, savedY, savedZ, savedOrder);
            if (perspective && savedFov !== undefined) {
              perspective.fov = savedFov;
              perspective.updateProjectionMatrix();
            }
            camera.updateMatrixWorld(true);
            if (useTinySweep) {
              gl.setViewport(savedViewport.current);
              gl.setScissor(savedScissor.current);
              gl.setScissorTest(savedScissorTest);
            }
          }
          sweepStep.current = step + 1;
          if (step === sweepYaws.length - 1 && forceAllZones) forceAllZones.current = false;
          onPrewarmProgress?.(0.92 + step * 0.03, 'Warming up lighting & views...');
          return;
        }
        performance.mark('studio-room-full-draw-start');
        renderSceneFrame(false);
        firstPicture.current = 'drawn';
        prewarmStage.current = 'done';
        if (!simpleLow) firstFrame.dispose();
        performance.mark('studio-room-shaded');
        onPrewarmProgress?.(1, 'Ready');
        onPrewarmDone?.();
        onInteractive();
        return;
      }
      return;
    }
    if (firstPicture.current === 'interactive' && !roomVisible) return;
    if (firstPicture.current === 'loading' || firstPicture.current === 'interactive') {
      if (firstFrame.preparing(gl, scene, camera)) return;
      const initial = firstPicture.current === 'loading';
      if (initial) performance.mark('studio-room-preview-start');
      firstFrame.draw(gl, scene, camera, night, previewLook);
      if (initial) {
        performance.mark('studio-room-preview-drawn');
        onInteractive();
      }
      firstPicture.current = 'interactive';
      return;
    }
    if (firstPicture.current === 'drawn' && !roomVisible) return;
    const now = clock.elapsedTime;
    const inComputer = screen.current?.dataset.interactive === 'true';
    const lookChanged = look !== lastLook.current;
    if (lookChanged) lastLook.current = look;
    if (wasInComputer.current !== inComputer) {
      wasInComputer.current = inComputer;
      if (!inComputer) lastRoomFrame.current = 0;
    }
    if (inComputer && !lookChanged && now - lastRoomFrame.current < 0.25) return;
    const isInteracting = interacting.current;
    const interactionChanged = wasInteracting.current !== isInteracting;
    if (interactionChanged) wasInteracting.current = isInteracting;
    const hasIdleCap = idleFpsCap !== null && idleFpsCap > 0;
    if (
      hasIdleCap &&
      firstPicture.current === 'drawn' &&
      !isInteracting &&
      !lookChanged &&
      lastIdleFrame.current >= 0 &&
      now - lastIdleFrame.current < 0.9 / idleFpsCap
    ) {
      return;
    }
    lastRoomFrame.current = now;
    lastIdleFrame.current = now;
    const drs = interactionDrs.current;
    const allowInteractionDrs =
      firstPicture.current === 'drawn' &&
      enabled &&
      !nativeLow &&
      !inComputer &&
      (device.appleSilicon || device.tier !== 'ultra');
    if (allowInteractionDrs) {
      if (isInteracting) {
        drs.releasedAt = 0;
        if (!drs.active && viewport.dpr > 1.2) {
          drs.restDpr = viewport.dpr;
          drs.active = true;
          setDpr(Math.min(viewport.dpr, 1.125));
        }
      } else if (drs.active) {
        const nowMs = performance.now();
        if (!drs.releasedAt) drs.releasedAt = nowMs;
        else if (nowMs - drs.releasedAt >= 160) {
          drs.active = false;
          drs.releasedAt = 0;
          setDpr(drs.restDpr);
        }
      }
    } else if (drs.active) {
      drs.active = false;
      drs.releasedAt = 0;
      if (drs.restDpr > 0) setDpr(drs.restDpr);
    }
    const desktopDrsSample =
      firstPicture.current === 'drawn' &&
      !inComputer &&
      !nativeLow &&
      !hasIdleCap &&
      !drs.active &&
      !isInteracting &&
      delta < 0.1;
    const mobileDrsSample =
      firstPicture.current === 'drawn' &&
      !inComputer &&
      !nativeLow &&
      hasIdleCap &&
      !enabled &&
      !drs.active &&
      isInteracting &&
      !interactionChanged &&
      delta < 0.1;
    if (desktopDrsSample) {
      const timing = sample.current;
      timing.elapsed += delta;
      if (delta > 1 / 42) timing.slowFrames++;
      if (!enabled) {
        if (++timing.frames >= 3 && timing.elapsed >= 0.75) {
          const average = timing.elapsed / timing.frames;
          const floorScale = device.minScale;
          const lowCeiling = Math.min(window.devicePixelRatio || 1, maxDpr ?? 1);
          if (average > 1 / 42 && timing.slowFrames * 2 >= timing.frames) {
            const next = Math.max(
              floorScale,
              Math.floor(viewport.dpr * Math.sqrt(1 / 50 / average) * 8) / 8,
            );
            if (next < viewport.dpr) setLowScale(next);
            timing.headroom = 0;
          } else if (average < 1 / 55 && viewport.dpr < lowCeiling) {
            timing.headroom += timing.elapsed;
            if (timing.headroom >= 8) {
              setLowScale(Math.min(lowCeiling, viewport.dpr + 0.125));
              timing.headroom = 0;
            }
          } else timing.headroom = 0;
          timing.frames = timing.slowFrames = timing.elapsed = 0;
        }
      } else if (++timing.frames >= 8 && timing.elapsed >= 1.2) {
        const average = timing.elapsed / timing.frames;
        const ceilingDpr = Math.min(window.devicePixelRatio || 1, device.maxDpr, maxDpr ?? 1.5);
        if (average > 1 / 38 && timing.slowFrames * 2 >= timing.frames) {
          if (activeTier.current === 'ultra') activeTier.current = 'high';
          else if (activeTier.current === 'high') activeTier.current = 'balanced';
          gl.domElement.dataset.graphicsTier = activeTier.current;
          if (viewport.dpr > 1) {
            setDpr(Math.max(1, Math.floor(viewport.dpr * 8 - 1) / 8));
          }
          timing.headroom = 0;
        } else if (average < 1 / 55 && viewport.dpr < ceilingDpr) {
          timing.headroom += timing.elapsed;
          if (timing.headroom >= 8) {
            setDpr(Math.min(ceilingDpr, viewport.dpr + 0.125));
            activeTier.current = device.tier;
            gl.domElement.dataset.graphicsTier = activeTier.current;
            timing.headroom = 0;
          }
        } else timing.headroom = 0;
        timing.frames = timing.slowFrames = timing.elapsed = 0;
      }
    } else if (mobileDrsSample) {
      const timing = sample.current;
      timing.elapsed += delta;
      if (delta > 1 / 38) timing.slowFrames++;
      if (++timing.frames >= 6 && timing.elapsed >= 0.75) {
        const average = timing.elapsed / timing.frames;
        const floorScale = device.minScale;
        const lowCeiling = Math.min(window.devicePixelRatio || 1, maxDpr ?? 1);
        if (average > 1 / 38 && timing.slowFrames * 2 >= timing.frames) {
          const step = viewport.dpr > 1.5 ? 0.25 : 0.125;
          const next = Math.max(floorScale, Math.floor((viewport.dpr - step) * 8 + 1e-6) / 8);
          if (next < viewport.dpr) setLowScale(next);
          timing.headroom = 0;
        } else if (average < 1 / 55 && viewport.dpr < lowCeiling) {
          timing.headroom += timing.elapsed;
          if (timing.headroom >= 4) {
            setLowScale(Math.min(lowCeiling, viewport.dpr + 0.125));
            timing.headroom = 0;
          }
        } else timing.headroom = 0;
        timing.frames = timing.slowFrames = timing.elapsed = 0;
      }
    } else {
      sample.current.frames =
        sample.current.slowFrames =
        sample.current.elapsed =
        sample.current.headroom =
          0;
    }
    if (simpleLow && !enabled) {
      firstFrame.draw(gl, scene, camera, night, previewLook);
      if (firstPicture.current === 'preparing') {
        firstPicture.current = 'drawn';
        performance.mark('studio-room-shaded');
      }
      return;
    }
    const drawn = firstPicture.current === 'drawn';
    if (preparation.current && drawn) {
      if (scannedRevision.current !== detailRevision.current) {
        preparation.current.scan();
        scannedRevision.current = detailRevision.current;
      }
      if (!pacing) preparation.current.step(active?.beauty ?? null, isInteracting);
    }
    if (firstPicture.current === 'preparing') {
      const parallel = gl.extensions.has('KHR_parallel_shader_compile');
      const workbenchReady =
        workbenchPreparation.current?.prepareVisible(
          active?.beauty ?? null,
          detailRevision.current,
        ) ?? true;
      if ((warmup === 'incremental' || pacing || isolatedCatchUp) && parallel) {
        if (!preparation.current) {
          preparation.current = roomWarmup(
            gl,
            scene,
            camera,
            occlusionWarmup(active?.occlusion),
            isolatedCatchUp ? 'isolated-catch-up' : pacing,
            undefined,
            keepPreviewPrograms,
            progressive,
          );
          performance.mark('studio-room-shader-warm-start');
          if (isolatedCatchUp) performance.mark('studio-room-shader-catch-up-start');
        }
        const preview = () => firstFrame.draw(gl, scene, camera, night, previewLook);
        if (isolatedCatchUp) {
          const drawPreview = previewNext.current;
          previewNext.current = !drawPreview;
          if (drawPreview) {
            preview();
            return;
          }
        }
        if (
          !preparation.current.prepareVisible(
            active?.beauty ?? null,
            detailRevision.current,
            pacing ? preview : undefined,
          )
        ) {
          if (warmup === 'incremental') preview();
          return;
        }
        performance.mark('studio-room-shader-warm-end');
      } else {
        const mapsReady = preparation.current?.uploadFront() ?? true;
        const liveReady =
          !liveFront ||
          (preparation.current?.reconcileFront(
            active?.beauty ?? null,
            detailRevision.current,
            shaders.current === 'ready',
          ) ??
            true);
        if (shaders.current === 'pending' || !mapsReady || !liveReady) {
          firstFrame.draw(gl, scene, camera, night, previewLook);
          return;
        }
        if (shaders.current !== 'ready' && parallel) {
          shaders.current = 'pending';
          const pending = roomWarmup(
            gl,
            scene,
            camera,
            catchUp ? occlusionWarmup(active?.occlusion) : undefined,
            catchUp ? 'catch-up' : undefined,
            undefined,
            keepPreviewPrograms,
          );
          preparation.current = pending;
          scannedRevision.current = catchUp ? -1 : detailRevision.current;
          performance.mark('studio-room-shader-warm-start');
          const finish = () => {
            if (preparation.current !== pending) return;
            shaders.current = 'ready';
            performance.mark(
              catchUp ? 'studio-room-shader-catch-up-start' : 'studio-room-shader-warm-end',
            );
          };
          void pending.front(active?.beauty ?? null, liveFront).then(finish, finish);
          return;
        }
        if (catchUp && preparation.current) {
          if (!preparation.current.prepareVisible(active?.beauty ?? null, detailRevision.current)) {
            firstFrame.draw(gl, scene, camera, night, previewLook);
            return;
          }
          performance.mark('studio-room-shader-warm-end');
        }
      }
      if (!workbenchReady) {
        firstFrame.draw(gl, scene, camera, night, previewLook);
        return;
      }
      shaders.current = 'ready';
    }
    const marker = frameMarker.current;
    const held = !!(active && drawn && marker?.holdRequested);
    if (firstPicture.current === 'preparing') performance.mark('studio-room-full-draw-start');
    if (!active) {
      if (prefill && !enabled && drawn && roomMode)
        prefill.render(gl, scene, camera, detailRevision.current);
      else gl.render(scene, camera);
      if (!useCssGrade) {
        if (!held) grade.select(look);
        grade.gradeScreen(gl);
      }
    } else {
      if (!held) grade.select(look);
      const { beauty, composite, occlusion, output, drawBeauty } = active;
      const color = composite ?? beauty;
      if (!held) {
        gl.setRenderTarget(beauty);
        if (drawBeauty) drawBeauty(gl, camera);
        else gl.render(scene, camera);
        occlusion.render(gl, color, beauty, delta, false);
      }
      output.render(gl, beauty, color, delta, false);
    }
    if (marker?.draw(gl, held) === 1 && !held) performance.mark('studio-present-marker-ready');
    if (drawn && pacing && !held) preparation.current?.step(active?.beauty ?? null);
    if (firstPicture.current === 'preparing') {
      firstPicture.current = 'drawn';
      if (!simpleLow) firstFrame.dispose();
      performance.mark('studio-room-shaded');
    }
  }, 1);
  return null;
}
