import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import * as T from 'three';
import { createStudioLoadingManager, defaultStudioLoadingManager } from './asset-loading';
import { configureAssetWorkers, warmAssetWorkers } from './asset-worker-client';
import { hasParts, loadParts } from './blender-library';
import { preloadZoneArchives } from './display-model';
import { initStudioKtx2 } from './ktx2-loader';
import type { Environment } from '../app/environment';
import { ceilingLightLevel, type HomeLightId } from '../app/home-lights';
import type { StudioPlatformProfile } from '../app/studio-platform';
import PhoneHome from '../app/ui/PhoneHome';
import { local } from '../app/locale';
import {
  arcball,
  benchEye,
  computeScreenDistance,
  eye,
  frameGearWall,
  gearEye,
  resolveEffectiveFov,
  roomFov,
  viewFov,
  windowEye,
} from './camera';
import {
  createStudioInputController,
  isGrabCursorMode,
  type StudioInputController,
} from './input-controller';
import { display } from './hardware';
import { phoneDisplay } from './development-phone';
import { Finish, type FirstPicture, type ZoneGateHandlers } from './Finish';
import {
  applyZoneGate,
  createProgressivePrewarmScheduler,
  releaseZoneGate,
  withZoneGateTemporarilyReleased,
  type PrewarmBoostTarget,
  type PrewarmZoneSweep,
  type ProgressivePrewarmScheduler,
} from './room-warmup';
import { roomFirstFrame } from './room-first-frame';
import { warmRoomEffect } from './room-effect-material';
import { warmRiverFerry } from './river-ferry';
import { Minimap } from './Minimap';
import { prelinkPreviewReflection, studioReflections } from './reflections';
import { roomLookFilter } from './room-looks';
import { roomVisibility } from './room-visibility';
import { roomDetail } from './room-detail';
import {
  batchRoomStaticGeometry,
  batchStaticSubtree,
  createHeroLru,
  createHoverPicker,
  type HeroLru,
  type HoverPicker,
  type RoomDetailMatcher,
  type StaticBatchOptions,
  type StudioZone,
} from './engine';
import { surfaceFinish } from './surface-finish';
import { screenProjection } from './screen-projection';
import { buildStudio, buildStudioSteps, type StudioModel } from './studio';
import {
  opensStudioView,
  atWindow,
  canLookAround,
  canPick,
  isStation,
  isWallView,
  type AppID,
  type InspectionLink,
  type Mode,
  type Station,
  type StudioControls,
  type Target,
} from './interaction';
import {
  frameHardware,
  frameWallSurface,
  initialOrbit,
  localBounds,
  savedPose,
  towerOrbit,
  towerRadius,
  type Pose,
  type WallFocus,
} from './view-framing';
import { waterfrontFarClip } from './window-depth';
import { createStudioReview } from './review/studio-review';

export type { Mode } from './interaction';

const drawerEyeOffset = new T.Vector3(0, 0.54, 0.27);
const drawerPitch = -Math.atan2(drawerEyeOffset.y, drawerEyeOffset.z);
const drawerFov = 46;
const returnDuration = 430;
const DYNAMIC_BATCH_TARGET_TYPES = new Set(['door', 'drawer', 'cabinet', 'key', 'remote']);
const DYNAMIC_BATCH_TARGET_IDS = new Set(['filament-printer']);
const PRESERVED_BATCH_MESH_NAMES = new Set([
  'screenbar-halo-2 • lens',
  'Louis Poulsen AJ Floor · polished stainless steel · lining',
  'LG OLED active pixels and clock',
]);
const UNLOADED_BATCH_LOD_MIN_VERTICES = 300;

function nextAnimationFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function createRoomBatchOptions(
  model: StudioModel,
  detail?: RoomDetailMatcher | null,
  extraSkipSubtrees?: Iterable<T.Object3D>,
): StaticBatchOptions {
  const targetRoots = new Set<T.Object3D>(model.byObject.keys());
  const skipSubtrees = new Set<T.Object3D>();
  const movableRoots = new Set<T.Object3D>();
  for (const target of model.targets) {
    if (
      DYNAMIC_BATCH_TARGET_TYPES.has(target.type) ||
      DYNAMIC_BATCH_TARGET_IDS.has(target.id) ||
      ('onInspect' in target &&
        target.onInspect !== undefined &&
        target.object.userData.studioBatchStaticShell !== true)
    ) {
      skipSubtrees.add(target.object);
      movableRoots.add(target.object);
    } else if (target.type === 'inspect') {
      movableRoots.add(target.object);
    }
  }
  if (extraSkipSubtrees) {
    for (const node of extraSkipSubtrees) skipSubtrees.add(node);
  }
  const canDualIndexLod = Boolean(
    detail && detail.isLoaded() && detail.getLodPair && detail.registerLodPair,
  );
  const skipGeometry =
    detail && !canDualIndexLod
      ? (geometry: T.BufferGeometry) =>
          detail.isLoaded()
            ? detail.hasLodGeometry(geometry)
            : (geometry.attributes.position?.count ?? 0) >= UNLOADED_BATCH_LOD_MIN_VERTICES
      : undefined;
  return {
    skipSubtrees,
    targetRoots,
    movableRoots,
    skipGeometry,
    preserveNames: PRESERVED_BATCH_MESH_NAMES,
    freezeStaticMatrices: true,
    mergeSolidMaterials: true,
    lodDetail: canDualIndexLod ? (detail ?? undefined) : undefined,
  };
}

type Props = {
  platform: StudioPlatformProfile;
  paused?: boolean;
  onContextLost?: () => void;
  onComputerReady?: () => void;
  initialLowScale: number;
  computerLocked: boolean;
  roomVisible: boolean;
  environment: Environment;
  mode: Mode;
  onMode: (mode: Mode, app?: AppID, link?: InspectionLink) => void;
  onPress: (target: Target) => string | void;
  onToggleHomeLight: (id: HomeLightId) => void;
  onHint: (text: string) => void;
  onHover: (text: string, point?: { x: number; y: number }) => void;
  onReady: () => void;
  onProgress: (ratio: number, status?: string) => void;
  musicLevels: () => { bass: number; mid: number; beat: number };
  musicPlaying: boolean;
  screen: RefObject<HTMLDivElement | null>;
  inspectionAnchor: RefObject<HTMLAnchorElement | null>;
  objectCaption: RefObject<HTMLDivElement | null>;
  controls: RefObject<StudioControls | null>;
};

type Inspection = {
  target: Target;
  home: Pose;
  putDownFrom?: Pose;
  rotation: T.Quaternion;
  initial: T.Quaternion;
  distance: number;
  bounds: T.Box3;
  boundsRevision: number;
};

type PreparedReflection = {
  renderer: T.WebGLRenderer;
  generator: T.PMREMGenerator;
};

type RigProps = Props & {
  mapMarker: RefObject<SVGGElement | null>;
  firstPicture: RefObject<FirstPicture>;
  detailRevision: RefObject<number>;
  interacting: RefObject<boolean>;
  earlyPrewarmReady: RefObject<boolean>;
  assetsReady: RefObject<boolean>;
  forceAllZones: RefObject<boolean>;
  forcedZonesRef: RefObject<StudioZone[]>;
  prewarmScheduler: RefObject<ProgressivePrewarmScheduler | null>;
  zoneGateHandlers: RefObject<ZoneGateHandlers | null>;
  pendingBgTextures: RefObject<T.Texture[]>;
  pendingScanSubtrees: RefObject<T.Object3D[]>;
  preparedReflection: RefObject<PreparedReflection | null>;
  phonePanel: RefObject<HTMLDivElement | null>;
  setPhoneHeld: (held: boolean) => void;
  nativeLow: boolean;
  cssGrade: boolean;
};

type Assembly = {
  model: StudioModel;
  assets: { loaded: number; total: number };
  frontReady: () => Promise<void>;
};

function assemblyLoading() {
  const assets = { loaded: 0, total: 0 };
  const manager = createStudioLoadingManager();
  let pending: Promise<void> | undefined;
  manager.onStart = manager.onProgress = (_, loaded, total) =>
    Object.assign(assets, { loaded, total });
  function frontReady() {
    if (assets.loaded === assets.total) return Promise.resolve();
    pending ??= new Promise<void>((resolve) => {
      manager.onLoad = () => {
        pending = undefined;
        resolve();
      };
    });
    return pending;
  }
  return { assets, manager, frontReady };
}

function CameraRig(
  props: RigProps &
    Assembly & {
      earlyRear: boolean;
      fullPrewarm: boolean;
      progressivePrewarm: boolean;
      firstFrame: ReturnType<typeof roomFirstFrame>;
    },
) {
  const { camera: baseCamera, gl, scene } = useThree();
  const camera = baseCamera as T.PerspectiveCamera;
  const { model, assets } = props;
  const live = useRef(props);
  live.current = props;
  const loading = useRef({ reported: -1, complete: false });
  const [shaded, setShaded] = useState(false);
  const roomMaterials = useRef<ReturnType<typeof roomVisibility> | null>(null);
  const finishNormals = useRef<((subtree?: T.Object3D) => void) | null>(null);
  const roomMeshes = useRef<ReturnType<typeof roomDetail> | null>(null);
  const reflections = useRef<ReturnType<typeof studioReflections> | null>(null);
  const hoverPickerRef = useRef<HoverPicker | null>(null);
  const heroLruRef = useRef<HeroLru | null>(null);
  const forcedZonesRef = props.forcedZonesRef;
  const forcedObjectsRef = useRef<(T.Object3D | null | undefined)[]>([]);
  const gatedZonesRef = useRef<Set<StudioZone>>(new Set());
  const bgTextureProxyRef = useRef<T.WebGLRenderer | null>(null);
  const authoringMode = useRef(
    import.meta.env.DEV && new URLSearchParams(location.search).get('review') === 'authoring',
  );
  const disableRoomLod = useRef(new URLSearchParams(location.search).get('studio-lod') === 'off');
  const disableRoomBatch = useRef(
    new URLSearchParams(location.search).get('studio-batch') === 'off',
  );
  const workbenchWarmup = useRef(
    new URLSearchParams(location.search).get('studio-warmup') === 'workbench',
  );
  const looks = useRef({
    room: { yaw: eye.yaw, pitch: eye.pitch },
    bench: { yaw: benchEye.yaw, pitch: benchEye.pitch },
    gear: { yaw: 0, pitch: 0 },
  });
  function turnView(area: Station | 'gear', yaw: number, pitch: number) {
    const look = looks.current[area];
    look.yaw += yaw;
    look.pitch += pitch;
    if (area === 'gear') {
      look.yaw = T.MathUtils.clamp(look.yaw, -0.38, 0.38);
      look.pitch = T.MathUtils.clamp(look.pitch, -0.48, 0.84);
    } else look.pitch = T.MathUtils.clamp(look.pitch, -1.19, 1.13);
    if (area === 'room' && props.progressivePrewarm) {
      const wrapped = Math.atan2(Math.sin(look.yaw), Math.cos(look.yaw));
      if (wrapped < -0.55 && wrapped > -2.35) {
        props.prewarmScheduler.current?.boost('bench');
      } else if (Math.abs(wrapped) >= 2.15) {
        props.prewarmScheduler.current?.boost('gear');
      }
    }
  }
  const zoom = useRef({ room: roomFov, bench: viewFov });
  const station = useRef<Station>('room');
  const inputRef = useRef<StudioInputController | null>(null);
  const windowView = useRef({ yaw: windowEye.yaw, pitch: windowEye.pitch, fov: roomFov });
  const windowFocus = useRef(false);
  const windowTravel = useRef<{
    position: T.Vector3;
    yaw: number;
    pitch: number;
    start: number;
    duration: number;
  } | null>(null);
  const caseView = useRef({
    ...initialOrbit(towerOrbit),
    hardwareId: 'case',
    center: new T.Vector3(),
    object: undefined as T.Object3D | undefined,
    target: undefined as Extract<Target, { type: 'case' }> | undefined,
  });
  const returningFromTower = useRef(false);
  const wallFocus = useRef<WallFocus | null>(null);
  const drawerFocus = useRef<{ object: T.Object3D; center: T.Vector3 } | null>(null);
  const cabinetFocus = useRef(false);
  const mode = useRef<Mode>('room');
  const returnViews = useRef(new Map<Mode, Pose & { fov: number }>());
  const focused = useRef(false);
  const computerReadyFired = useRef(false);
  const lastAspect = useRef(0);
  const inspection = useRef<Inspection | null>(null);
  function enclosingMode(): Mode {
    if (cabinetFocus.current) return 'case';
    if (drawerFocus.current) return 'drawer';
    if (windowFocus.current) return 'window';
    return wallFocus.current?.type ?? station.current;
  }
  const inspectDrag = useRef({
    ball: new T.Vector3(),
    orientation: new T.Quaternion(),
  });
  const hover = useRef<Target | undefined>(undefined);
  const lastWheelAt = useRef(0);
  const animationStart = useRef(0);
  const computerStart = useRef({
    position: new T.Vector3(),
    quaternion: new T.Quaternion(),
    fov: viewFov,
  });
  const shadowWarmup = useRef(3);
  const scratch = useRef({
    position: new T.Vector3(),
    orientation: new T.Quaternion(),
    local: new T.Vector3(),
    rotation: new T.Quaternion(),
    parent: new T.Quaternion(),
    euler: new T.Euler(0, 0, 0, 'YXZ'),
    screenCorners: Array.from({ length: 4 }, () => new T.Vector3()),
  });

  function placeHeldItem(moving: Inspection, ease: number, isRemote: boolean) {
    const { object } = moving.target;
    const parent = object.parent!;
    const cached = scratch.current;
    const item = moving.target.type === 'inspect' ? moving.target : undefined;
    const width = item?.size ?? 0.13;
    const distance = isRemote
      ? 0.34
      : (item?.viewDistance ?? Math.max(0.26, width * 2.75)) * moving.distance;
    cached.local.set(
      isRemote ? distance * camera.aspect * 0.29 : 0,
      isRemote ? -0.074 : width * 0.075,
      -distance,
    );
    camera.localToWorld(cached.local);
    parent.worldToLocal(cached.local);
    parent.getWorldQuaternion(cached.parent).invert();
    cached.rotation.copy(cached.parent).multiply(camera.quaternion).multiply(moving.rotation);
    if (
      object.position.distanceToSquared(cached.local) > 1e-8 ||
      object.quaternion.angleTo(cached.rotation) > 0.001
    )
      shadowWarmup.current = 1;
    object.position.lerp(cached.local, ease);
    object.quaternion.slerp(cached.rotation, ease);
  }

  const openSequence = useRef(0);
  const inspectedTarget = useRef<Extract<Target, { type: 'inspect' | 'case' }> | undefined>(
    undefined,
  );

  function setMode(next: Mode, app?: AppID, link?: InspectionLink) {
    openSequence.current++;
    const from = mode.current;
    const panel = live.current.screen.current;
    returningFromTower.current =
      next === 'returning' && from === 'case' && caseView.current.hardwareId === 'case';
    if (from === 'computer' && next !== 'computer' && panel) {
      panel.dataset.visible = 'false';
      panel.dataset.interactive = 'false';
      if (document.activeElement instanceof HTMLElement && panel.contains(document.activeElement))
        document.activeElement.blur();
    }
    computerReadyFired.current = false;
    if (
      next !== 'returning' &&
      !isStation(next) &&
      ((isStation(from) && from === station.current) ||
        ((next === 'inspect' || next === 'remote') &&
          (isWallView(from) || from === 'case' || from === 'drawer' || from === 'window')))
    ) {
      returnViews.current.set(from, { ...savedPose(camera), fov: camera.fov });
    }
    inputRef.current?.clearTurning();
    hover.current = undefined;
    hoverPickerRef.current?.cancelHover();
    mode.current = next;
    if (!inputRef.current?.isDragging()) {
      gl.domElement.style.cursor = isGrabCursorMode(next) ? 'grab' : '';
    }
    const held = inspection.current?.target;
    const selected =
      next === 'inspect' && held?.type === 'inspect'
        ? held
        : next === 'case'
          ? caseView.current.target
          : undefined;
    if (selected !== inspectedTarget.current) {
      inspectedTarget.current?.onInspect?.(false, live.current.environment.reducedMotion);
      selected?.onInspect?.(true, live.current.environment.reducedMotion);
      inspectedTarget.current = selected;
      shadowWarmup.current = 2;
    }
    const heroLru = heroLruRef.current;
    if (heroLru) {
      const heroId =
        next === 'inspect'
          ? held?.id
          : next === 'case'
            ? caseView.current.hardwareId
            : next === 'map'
              ? 'travel-map'
              : undefined;
      if (heroId) {
        heroLru.touch({ id: heroId, evict: () => model.evictHero(heroId) });
        heroLru.pin(heroId);
      } else {
        heroLru.pin(undefined);
      }
    }
    live.current.setPhoneHeld(
      next === 'inspect' && inspection.current?.target.id === 'development-phone',
    );
    animationStart.current = performance.now();
    live.current.onMode(next, app, link);
  }
  function restoreHeldItem() {
    const moving = inspection.current;
    if (!moving) return;
    moving.target.object.position.copy(moving.home.position);
    moving.target.object.quaternion.copy(moving.home.quaternion);
    moving.target.object.updateMatrixWorld(true);
    inspection.current = null;
    shadowWarmup.current = 2;
  }

  function finishReturn() {
    const destination = enclosingMode();
    if (live.current.environment.reducedMotion) {
      const adaptivePortrait = live.current.platform.interaction.adaptivePortraitFov;
      const view = returnViews.current.get(destination);
      if (view) {
        camera.position.copy(view.position);
        camera.quaternion.copy(view.quaternion);
        camera.fov = isStation(destination)
          ? resolveEffectiveFov(zoom.current[destination], camera.aspect, adaptivePortrait)
          : view.fov;
      } else if (destination === 'room') {
        camera.position.set(eye.x, eye.y, eye.defaultZ);
        camera.rotation.set(looks.current.room.pitch, looks.current.room.yaw, 0, 'YXZ');
        camera.fov = resolveEffectiveFov(zoom.current.room, camera.aspect, adaptivePortrait);
      }
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld(true);
      shadowWarmup.current = 2;
    }
    returnViews.current.delete(destination);
    setMode(destination);
  }

  useEffect(() => {
    const element = gl.domElement;
    const renderer = gl as T.WebGLRenderer;
    const prepared = live.current.preparedReflection.current;
    live.current.preparedReflection.current = null;
    if (prepared && prepared.renderer !== renderer) prepared.generator.dispose();
    const reflectionMap = studioReflections(
      renderer,
      scene,
      prepared?.renderer === renderer ? prepared.generator : undefined,
    );
    const visibility = roomVisibility(model.pickRoots, live.current.environment, model.slats);
    const surfaceAbort = new AbortController();
    roomMeshes.current = roomDetail(model.interior, surfaceAbort.signal);
    const surfacePromise =
      import.meta.env.DEV && new URLSearchParams(location.search).get('review') === 'authoring'
        ? Promise.resolve()
        : surfaceFinish(model.interior, surfaceAbort.signal)
            .then((apply) => {
              if (!surfaceAbort.signal.aborted) {
                finishNormals.current = apply;
                apply();
              }
            })
            .catch(() => {});
    roomMaterials.current = visibility;
    reflections.current = reflectionMap;
    const reflectionSelectPromise =
      props.fullPrewarm || props.progressivePrewarm
        ? reflectionMap.select(live.current.environment.night, live.current.environment.quality, {
            skipPreview: true,
          })
        : Promise.resolve();
    const reflectionPromise = props.fullPrewarm
      ? Promise.all([
          reflectionSelectPromise,
          reflectionMap.preload(live.current.environment.quality),
        ]).then(() => {})
      : reflectionSelectPromise;
    if (props.fullPrewarm) {
      void reflectionSelectPromise.then(() => {
        if (surfaceAbort.signal.aborted || props.assetsReady.current) return;
        visibility.prepareMaterials();
        props.earlyPrewarmReady.current = true;
      });
    } else if (props.progressivePrewarm) {
      void reflectionSelectPromise.then(() => {
        if (surfaceAbort.signal.aborted || props.assetsReady.current) return;
        for (const root of [...model.zoneRoots.desk, ...model.zoneRoots.north]) {
          visibility.prepareMaterials(root);
        }
        props.earlyPrewarmReady.current = true;
      });
    }
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.needsUpdate = true;
    renderer.shadowMap.type = T.PCFShadowMap;

    camera.position.set(eye.x, eye.y, eye.defaultZ);
    camera.rotation.set(looks.current.room.pitch, looks.current.room.yaw, 0, 'YXZ');
    camera.updateMatrixWorld(true);
    let hoverPreloadTimer: number | undefined;
    const clearHoverPreload = () => {
      if (hoverPreloadTimer !== undefined) {
        window.clearTimeout(hoverPreloadTimer);
        hoverPreloadTimer = undefined;
      }
    };
    const heroLru = createHeroLru(live.current.platform.rendering.heroLruCapacity);
    heroLruRef.current = heroLru;
    const hoverPicker = createHoverPicker({
      element,
      camera,
      pickRoots: model.pickRoots,
      targets: model.targets,
      byObject: model.byObject,
      canReach: model.canReach,
      getState: () => ({
        mode: mode.current,
        hardwareId: caseView.current.hardwareId,
        held: inspection.current?.target.object,
        skipHover:
          !live.current.platform.interaction.enableHoverPick ||
          !canPick(mode.current) ||
          (mode.current !== 'map' && (inputRef.current?.isPointerActive() ?? false)) ||
          (inputRef.current?.turning.size ?? 0) > 0 ||
          windowTravel.current !== null,
      }),
      onHoverResult(target, point) {
        if (mode.current === 'map') {
          if (target !== hover.current) {
            hover.current = target;
            if (target)
              live.current.onHint(
                local(live.current.environment.locale, target.english, target.label),
              );
            element.style.cursor = target ? 'pointer' : '';
          }
          return;
        }
        if (!canPick(mode.current) || inputRef.current?.isPointerActive()) return;
        if (target || target !== hover.current) {
          hover.current = target;
          clearHoverPreload();
          if (target && !authoringMode.current) {
            const preloadId = target.id;
            hoverPreloadTimer = window.setTimeout(() => {
              hoverPreloadTimer = undefined;
              if (!surfaceAbort.signal.aborted && hover.current?.id === preloadId) {
                model.preloadHero(preloadId);
              }
            }, 60);
          }
          const locale = live.current.environment.locale;
          const text =
            target?.type === 'drawer' &&
            mode.current === 'drawer' &&
            target.object === drawerFocus.current?.object
              ? local(locale, 'Close drawer', '关闭抽屉')
              : target
                ? local(locale, target.english, target.label)
                : '';
          if (mode.current === 'remote') live.current.onHint(text);
          else live.current.onHover(text, point);
        }
        element.style.cursor = target ? 'pointer' : isGrabCursorMode(mode.current) ? 'grab' : '';
      },
      defer: (work) => {
        const run = () => {
          if (!surfaceAbort.signal.aborted) work();
        };
        if (typeof window.requestIdleCallback === 'function')
          window.requestIdleCallback(run, { timeout: 1500 });
        else window.setTimeout(run, 0);
      },
    });
    hoverPickerRef.current = hoverPicker;
    const pick = hoverPicker.pickAt;
    let rearDone = false;
    let userEngaged = false;
    let deskHeroPreloadStarted = false;
    let deskHeroTimer: number | undefined;
    const deskHeroQueue = ['keyboard', 'mac-studio'] as const;
    let deskHeroIndex = 0;
    const scheduleNextDeskHero = () => {
      if (
        surfaceAbort.signal.aborted ||
        authoringMode.current ||
        deskHeroIndex >= deskHeroQueue.length
      )
        return;
      deskHeroTimer = window.setTimeout(() => {
        deskHeroTimer = undefined;
        if (surfaceAbort.signal.aborted) return;
        if (props.interacting.current) {
          scheduleNextDeskHero();
          return;
        }
        const run = () => {
          if (surfaceAbort.signal.aborted) return;
          if (props.interacting.current) {
            scheduleNextDeskHero();
            return;
          }
          model.preloadHero(deskHeroQueue[deskHeroIndex++]);
          scheduleNextDeskHero();
        };
        if (typeof window.requestIdleCallback === 'function')
          window.requestIdleCallback(run, { timeout: 1500 });
        else run();
      }, 650);
    };
    const maybeStartDeskHeroPreload = () => {
      if (
        deskHeroPreloadStarted ||
        !rearDone ||
        !userEngaged ||
        authoringMode.current ||
        live.current.environment.quality !== 'high'
      )
        return;
      deskHeroPreloadStarted = true;
      scheduleNextDeskHero();
    };
    const gatedZones = new Set<StudioZone>(
      props.progressivePrewarm ? ['east-workshop', 'south-rear'] : [],
    );
    gatedZonesRef.current = gatedZones;
    const gatedHidden = new Map<StudioZone, Set<T.Object3D>>([
      ['east-workshop', new Set()],
      ['south-rear', new Set()],
    ]);
    const reapplyGatedZones = () => {
      for (const z of gatedZones) {
        if (z !== 'east-workshop' && z !== 'south-rear') continue;
        const hidden = gatedHidden.get(z);
        if (hidden) applyZoneGate(model.getDeferredPropRoots(z), hidden);
      }
    };
    if (props.progressivePrewarm) {
      reapplyGatedZones();
      props.zoneGateHandlers.current = {
        unlock(zone: PrewarmZoneSweep) {
          if (zone === 'west-window' || !gatedZones.has(zone)) return;
          gatedZones.delete(zone);
          const hidden = gatedHidden.get(zone);
          if (hidden) releaseZoneGate(hidden);
        },
        reapplyRemaining: reapplyGatedZones,
        onZoneWarmed(zone: PrewarmZoneSweep) {
          if (surfaceAbort.signal.aborted || zone === 'west-window') return;
          shadowWarmup.current = Math.max(shadowWarmup.current, 1);
        },
      };
    }

    const prepareAndBatchSubtree = (subtree: T.Object3D, gatedZone?: StudioZone) => {
      if (surfaceAbort.signal.aborted) return;
      withZoneGateTemporarilyReleased(subtree, () => {
        visibility.prepareMaterials(subtree);
        finishNormals.current?.(subtree);
        if (!disableRoomLod.current) roomMeshes.current?.refresh();
        if (!authoringMode.current && !disableRoomBatch.current && subtree.children.length > 0) {
          const batchOptions = createRoomBatchOptions(model, roomMeshes.current);
          batchStaticSubtree(subtree, batchOptions);
          visibility.prepareMaterials(subtree);
        }
      });
      if (gatedZone && gatedZones.has(gatedZone)) {
        const hidden = gatedHidden.get(gatedZone);
        if (hidden) applyZoneGate([subtree], hidden);
      }
      props.pendingScanSubtrees.current.push(subtree);
    };

    const bgTextureProxy = {
      initTexture(texture: T.Texture) {
        if (!surfaceAbort.signal.aborted) props.pendingBgTextures.current.push(texture);
      },
    } as unknown as T.WebGLRenderer;
    bgTextureProxyRef.current = bgTextureProxy;

    if (props.progressivePrewarm) {
      live.current.onProgress(0.22, 'Loading desk geometry & textures...');
      const lodPromise =
        !authoringMode.current && !disableRoomLod.current
          ? (roomMeshes.current?.preload() ?? Promise.resolve())
          : Promise.resolve();
      if (!authoringMode.current && !disableRoomLod.current) roomMeshes.current?.select(true);

      const enqueueZoneIdlePrep = (
        zone: PrewarmZoneSweep,
        subtrees: readonly T.Object3D[],
        priority: number,
      ) => {
        const scheduler = props.prewarmScheduler.current;
        if (!scheduler || surfaceAbort.signal.aborted) return;
        const unique = [...new Set(subtrees)];
        const studioZone = zone === 'west-window' ? undefined : zone;
        const groups: T.Object3D[][] = [];
        const leaves: T.Object3D[] = [];
        for (let i = 0; i < unique.length; i++) {
          const subtree = unique[i];
          if (subtree.children.length === 0) leaves.push(subtree);
          else groups.push([subtree]);
        }
        if (leaves.length > 0) groups.push(leaves);
        for (let i = 0; i < groups.length; i++) {
          const batch = groups[i];
          const isLast = i === groups.length - 1;
          scheduler.enqueueIdleTask(
            () => {
              if (surfaceAbort.signal.aborted) return;
              for (let j = 0; j < batch.length; j++) {
                prepareAndBatchSubtree(batch[j], studioZone);
              }
              if (isLast) {
                model.zoneCuller.refreshBounds();
                reapplyGatedZones();
                hoverPicker.invalidate();
                props.detailRevision.current++;
                scheduler.markZoneReadyForSweep(zone);
              }
            },
            { priority, zone },
          );
        }
        if (groups.length === 0) {
          scheduler.markZoneReadyForSweep(zone);
        }
      };

      const scheduler = createProgressivePrewarmScheduler({
        interactionCooldownMs: 80,
        preloadAllWindowCities: live.current.platform.rendering.preloadAllWindowCities,
        p1Zones: ['east-workshop', 'south-rear'],
        onBoost(target: PrewarmBoostTarget) {
          if (surfaceAbort.signal.aborted) return;
          if (target === 'bench') {
            preloadZoneArchives(defaultStudioLoadingManager, ['east-workshop']);
            void loadParts('workshop').catch(() => {});
            void model.prepareRear('bench');
          } else if (target === 'gear' || target === 'cabinet') {
            preloadZoneArchives(defaultStudioLoadingManager, ['south-rear']);
            void model.prepareRear(target);
          } else if (target === 'window') {
            void reflectionMap.preload(live.current.environment.quality);
            if (live.current.platform.rendering.preloadAllWindowCities) {
              void model.preloadWindowScenes(bgTextureProxy, true);
            }
          }
        },
        startP1(boostArea) {
          if (surfaceAbort.signal.aborted) return Promise.resolve();
          const rearZones =
            boostArea === 'gear' || boostArea === 'cabinet'
              ? (['south-rear', 'east-workshop'] as const)
              : (['east-workshop', 'south-rear'] as const);
          preloadZoneArchives(defaultStudioLoadingManager, rearZones);
          void loadParts('workshop').catch(() => {});
          const rearPromise = model.prepareRear(boostArea);
          scheduler.enqueueIdleTask(
            () => {
              if (surfaceAbort.signal.aborted) return;
              void model.preloadFixtureReflections();
            },
            { priority: 18 },
          );

          // West window is already mounted in P0; scan it & mark sweep (still-gated P1 props stay hidden).
          scheduler.enqueueIdleTask(
            () => {
              if (surfaceAbort.signal.aborted) return;
              const windowRoot = model.pickRoots[1];
              if (windowRoot) props.pendingScanSubtrees.current.push(windowRoot);
              for (const root of model.zoneRoots.north) {
                props.pendingScanSubtrees.current.push(root);
              }
              scheduler.markZoneReadyForSweep('west-window');
            },
            { priority: 25, zone: 'west-window' },
          );

          const benchPrepared = model.rearAreaReady('bench').then(() => {
            if (surfaceAbort.signal.aborted) return;
            enqueueZoneIdlePrep('east-workshop', model.getDeferredPropRoots('east-workshop'), 20);
          });

          const southPrepared = Promise.all([
            model.rearAreaReady('gear'),
            model.rearAreaReady('cabinet'),
            model.rearAreaReady('desk'),
          ]).then(() => {
            if (surfaceAbort.signal.aborted) return;
            enqueueZoneIdlePrep('south-rear', model.getDeferredPropRoots('south-rear'), 15);
          });

          return Promise.allSettled([rearPromise, benchPrepared, southPrepared]).then(() => {
            if (surfaceAbort.signal.aborted) return;
            rearDone = true;
            performance.mark('studio-room-rear-ready');
            maybeStartDeskHeroPreload();
          });
        },
        startP2({ preloadAllWindowCities }) {
          if (surfaceAbort.signal.aborted) return Promise.resolve();
          const tasks: Promise<unknown>[] = [
            new Promise<void>((resolve) => {
              scheduler.enqueueIdleTask(
                () => {
                  if (surfaceAbort.signal.aborted) {
                    resolve();
                    return;
                  }
                  void reflectionMap.preload(live.current.environment.quality).finally(resolve);
                },
                { priority: 10 },
              );
            }),
          ];
          if (preloadAllWindowCities) {
            tasks.push(model.preloadWindowScenes(bgTextureProxy, true));
          }
          return Promise.allSettled(tasks).then(() => {});
        },
      });
      props.prewarmScheduler.current = scheduler;

      void Promise.allSettled([
        props.frontReady(),
        surfacePromise,
        reflectionSelectPromise,
        lodPromise,
      ]).then(async () => {
        if (surfaceAbort.signal.aborted) return;
        live.current.onProgress(0.5, 'Preparing desk materials...');
        performance.mark('studio-room-material-prep-start');
        const deferredPropSet = new Set<T.Object3D>([
          ...model.getDeferredPropRoots('east-workshop'),
          ...model.getDeferredPropRoots('south-rear'),
        ]);
        const p0TopChildren = model.interior.children.filter(
          (child) => !deferredPropSet.has(child),
        );
        let sliceDeadline = performance.now() + 12;
        for (const child of p0TopChildren) {
          if (surfaceAbort.signal.aborted) return;
          visibility.prepareMaterials(child);
          finishNormals.current?.(child);
          if (performance.now() >= sliceDeadline) {
            await nextAnimationFrame();
            sliceDeadline = performance.now() + 12;
          }
        }
        if (surfaceAbort.signal.aborted) return;
        const windowRoot = model.pickRoots[1];
        if (windowRoot) visibility.prepareMaterials(windowRoot);
        if (!disableRoomLod.current) roomMeshes.current?.refresh();
        if (!authoringMode.current && !disableRoomBatch.current) {
          await nextAnimationFrame();
          if (surfaceAbort.signal.aborted) return;
          model.zoneCuller.update(camera, { forceAll: true });
          reapplyGatedZones();
          const p0BatchOptions = createRoomBatchOptions(model, roomMeshes.current, deferredPropSet);
          batchStaticSubtree(model.interior, p0BatchOptions);
          visibility.prepareMaterials(model.interior);
        }
        if (surfaceAbort.signal.aborted) return;
        model.zoneCuller.refreshBounds();
        model.zoneCuller.update(camera, { forceAll: false });
        reapplyGatedZones();
        hoverPicker.invalidate();
        performance.mark('studio-room-material-prep-end');
        props.detailRevision.current++;
        shadowWarmup.current = 2;
        props.assetsReady.current = true;
      });
    } else if (props.fullPrewarm) {
      live.current.onProgress(0.15, 'Loading room geometry & textures...');
      const lodPromise =
        !authoringMode.current && !disableRoomLod.current
          ? (roomMeshes.current?.preload() ?? Promise.resolve())
          : Promise.resolve();
      if (!authoringMode.current && !disableRoomLod.current) roomMeshes.current?.select(true);
      const rearPromise = model.prepareRear();
      const fixturePromise = model.preloadFixtureReflections();
      const windowScenesPromise = live.current.platform.rendering.preloadAllWindowCities
        ? model.preloadWindowScenes(renderer, false)
        : Promise.resolve();
      void Promise.allSettled([
        props.frontReady(),
        rearPromise,
        fixturePromise,
        windowScenesPromise,
        surfacePromise,
        reflectionPromise,
        lodPromise,
      ]).then(() => {
        if (surfaceAbort.signal.aborted) return;
        rearDone = true;
        performance.mark('studio-room-material-prep-start');
        visibility.prepareMaterials();
        finishNormals.current?.();
        if (!disableRoomLod.current) roomMeshes.current?.refresh();
        if (!disableRoomBatch.current) {
          batchRoomStaticGeometry(model, roomMeshes.current ?? undefined);
          visibility.prepareMaterials();
        }
        model.zoneCuller.refreshBounds();
        reapplyGatedZones();
        hoverPicker.invalidate();
        performance.mark('studio-room-material-prep-end');
        performance.mark('studio-room-rear-ready');
        props.detailRevision.current++;
        shadowWarmup.current = 2;
        props.assetsReady.current = true;
        maybeStartDeskHeroPreload();
      });
    } else {
      void model.rearReady.then(() => {
        if (surfaceAbort.signal.aborted) return;
        rearDone = true;
        visibility.prepareMaterials();
        finishNormals.current?.();
        if (!disableRoomLod.current) roomMeshes.current?.refresh();
        if (!disableRoomBatch.current) {
          batchRoomStaticGeometry(model, roomMeshes.current ?? undefined);
          visibility.prepareMaterials();
        }
        model.zoneCuller.refreshBounds();
        reapplyGatedZones();
        hoverPicker.invalidate();
        props.detailRevision.current++;
        shadowWarmup.current = 2;
        performance.mark('studio-room-rear-ready');
        const warmReflections = () => {
          if (!surfaceAbort.signal.aborted) void model.preloadFixtureReflections();
        };
        if (typeof window.requestIdleCallback === 'function')
          window.requestIdleCallback(warmReflections, { timeout: 1200 });
        else window.setTimeout(warmReflections, 64);
        maybeStartDeskHeroPreload();
      });
    }

    function walkTo(x: number, y: number, z: number) {
      const position = camera.position.clone();
      const distance = Math.hypot(x - position.x, y - position.y, z - position.z);
      windowTravel.current = {
        position,
        yaw: camera.rotation.y,
        pitch: camera.rotation.x,
        start: performance.now(),
        duration: Math.max(480, distance * 950),
      };
    }
    function applyReducedInspection() {
      if (live.current.environment.reducedMotion && inspection.current?.target.type === 'inspect') {
        placeHeldItem(inspection.current, 1, false);
        inspection.current.target.object.updateMatrixWorld(true);
      }
    }
    function returnToView() {
      if (!live.current.environment.reducedMotion) {
        const held = inspection.current;
        if (held) held.putDownFrom = savedPose(held.target.object);
        setMode('returning');
        return;
      }
      restoreHeldItem();
      finishReturn();
    }
    function leaveFocusedView(target: Target) {
      restoreHeldItem();
      if (drawerFocus.current) model.setDrawer(-1, live.current.environment.reducedMotion);
      drawerFocus.current = null;
      cabinetFocus.current = false;
      wallFocus.current = null;
      windowFocus.current = false;
      windowTravel.current = null;
      station.current = 'room';
      returnViews.current.clear();
      const aim =
        target.type === 'case'
          ? new T.Vector3(...(target.orbit ?? towerOrbit).center)
          : localBounds(target.object).getCenter(new T.Vector3());
      target.object.localToWorld(aim);
      const x = aim.x - eye.x;
      const z = aim.z - eye.defaultZ;
      looks.current.room = {
        yaw: Math.atan2(-x, -z),
        pitch: Math.atan2(aim.y - eye.y, Math.hypot(x, z)),
      };
    }
    function moveToStation(next: Station) {
      station.current = next;
      if (next === 'bench') {
        shadowWarmup.current = Math.max(shadowWarmup.current, 2);
        props.prewarmScheduler.current?.boost('bench');
        void model.prepareRear('bench');
        looks.current.bench = { yaw: benchEye.yaw, pitch: benchEye.pitch };
        void model
          .prepareWorkshop()
          .then(() => {
            if (!surfaceAbort.signal.aborted) {
              for (const root of model.zoneRoots['east-workshop']) {
                prepareAndBatchSubtree(root, 'east-workshop');
              }
              model.zoneCuller.refreshBounds();
              reapplyGatedZones();
              hoverPicker.invalidate();
              shadowWarmup.current = Math.max(shadowWarmup.current, 2);
              props.detailRevision.current++;
            }
          })
          .catch(() => {});
      }
      hover.current = undefined;
      inputRef.current?.clearPointer();
      live.current.onHint('');
      setMode(next);
    }
    function open(target: Target | undefined, prepared = false) {
      const sequence = ++openSequence.current;
      if (!target) return;
      if (
        !canPick(mode.current) ||
        !model.canReach(target, mode.current, caseView.current.hardwareId)
      )
        return;
      if (mode.current === 'remote' && target.type === 'key') {
        model.pushButton(target.index);
        const status = live.current.onPress(target);
        if (status) live.current.onHint(status);
        return;
      }
      if (mode.current === 'map' && target.type === 'map-pin') {
        live.current.onHint(local(live.current.environment.locale, target.english, target.label));
        return;
      }
      if (
        target.type === 'drawer' &&
        mode.current === 'drawer' &&
        target.object === drawerFocus.current?.object
      ) {
        closeDrawer();
        return;
      }
      const preparing = !prepared && target.prepare?.();
      if (preparing) {
        const proceed = () => {
          if (sequence === openSequence.current && !surfaceAbort.signal.aborted) open(target, true);
        };
        void preparing.then(proceed, proceed);
        return;
      }
      if (opensStudioView(target) && mode.current !== 'room') leaveFocusedView(target);
      if (target.type === 'window' || target.type === 'remote') {
        props.prewarmScheduler.current?.boost('window');
        if (live.current.platform.rendering.preloadAllWindowCities) {
          void model.preloadWindowScenes(
            props.progressivePrewarm && bgTextureProxyRef.current
              ? bgTextureProxyRef.current
              : renderer,
            true,
          );
        }
        void reflectionMap.preload(live.current.environment.quality);
        if (!atWindow(mode.current)) {
          windowView.current = {
            yaw: windowEye.yaw,
            pitch: windowEye.pitch,
            fov: live.current.platform.interaction.adaptivePortraitFov
              ? isStation(mode.current)
                ? zoom.current[mode.current]
                : roomFov
              : camera.fov,
          };
          walkTo(windowEye.x, windowEye.y, windowEye.z);
        }
        if (target.type === 'window') {
          windowFocus.current = true;
          setMode('window');
          live.current.onHint('');
          return;
        }
      }
      if (target.type === 'drawer') {
        drawerFocus.current = {
          object: target.object,
          center: model.drawerCenter(target.index),
        };
        const immediate = live.current.environment.reducedMotion;
        model.setDrawer(target.index, immediate);
        setMode('drawer');
        if (immediate) {
          camera.position.copy(drawerFocus.current.center).add(drawerEyeOffset);
          camera.rotation.set(drawerPitch, 0, 0, 'YXZ');
          camera.fov = drawerFov;
          camera.updateProjectionMatrix();
          camera.updateMatrixWorld(true);
        }
        shadowWarmup.current = 2;
        live.current.onHint('');
        return;
      }
      hover.current = undefined;
      if (target.type === 'cabinet') {
        model.slideCabinet(target.index);
        live.current.onHint('');
        return;
      }
      if (target.type === 'door') {
        model.toggleDoor();
        live.current.onHint('');
        return;
      }
      if (target.type === 'workbench') {
        moveToStation('bench');
        return;
      }
      if (target.type === 'computer') {
        focused.current = false;
        computerStart.current.position.copy(camera.position);
        computerStart.current.quaternion.copy(camera.quaternion);
        computerStart.current.fov = camera.fov;
        setMode('computer', target.app);
        live.current.onHint('');
        return;
      }
      if (target.type === 'gear') {
        props.prewarmScheduler.current?.boost('gear');
        void model.prepareRear('gear');
      } else if (target.id === 'collection-cabinet') {
        props.prewarmScheduler.current?.boost('cabinet');
        void model.prepareRear('cabinet');
      } else if (target.id === 'filament-printer') {
        props.prewarmScheduler.current?.boost('bench');
        void model.prepareRear('bench');
      }
      if (isWallView(target.type)) {
        const bounds = localBounds(target.object);
        const center = target.object.localToWorld(bounds.getCenter(new T.Vector3()));
        if (target.type === 'gear') looks.current.gear = { yaw: 0, pitch: 0 };
        wallFocus.current = {
          type: target.type,
          object: target.object,
          bounds,
          center,
          fov: target.type === 'gear' ? gearEye.fov : viewFov,
          panY: 0,
        };
        setMode(target.type);
        if (live.current.environment.reducedMotion) {
          const adaptivePortrait = live.current.platform.interaction.adaptivePortraitFov;
          const wallEffectiveFov = resolveEffectiveFov(
            wallFocus.current.fov,
            camera.aspect,
            adaptivePortrait,
          );
          if (target.type === 'gear') {
            frameGearWall(target.object, camera.aspect, camera.position, wallEffectiveFov);
            camera.rotation.set(gearEye.pitch, gearEye.yaw, 0, 'YXZ');
          } else {
            const wallBaseFov = resolveEffectiveFov(viewFov, camera.aspect, adaptivePortrait);
            const pitch = frameWallSurface(
              wallFocus.current,
              camera.aspect,
              camera.position,
              wallBaseFov,
              wallEffectiveFov,
            );
            camera.rotation.set(pitch, 0, 0, 'YXZ');
          }
          camera.fov = wallEffectiveFov;
          camera.updateProjectionMatrix();
          camera.updateMatrixWorld(true);
        }
        live.current.onHint(
          target.type === 'bookshelf'
            ? local(live.current.environment.locale, target.english, target.label)
            : '',
        );
        return;
      }
      if (target.type === 'case') {
        cabinetFocus.current = target.id === 'collection-cabinet';
        const orbit = target.orbit ?? towerOrbit;
        caseView.current = {
          ...initialOrbit(orbit),
          hardwareId: target.id,
          center: target.object.localToWorld(new T.Vector3(...orbit.center)),
          object: target.object,
          target,
        };
        setMode('case');
        if (live.current.environment.reducedMotion) {
          camera.fov = resolveEffectiveFov(
            frameHardware(caseView.current, camera.position, camera.rotation),
            camera.aspect,
            live.current.platform.interaction.adaptivePortraitFov,
          );
          camera.updateProjectionMatrix();
          camera.updateMatrixWorld(true);
        }
        const locale = live.current.environment.locale;
        live.current.onHint(
          target.caption?.[locale] ?? local(locale, target.english, target.label),
        );
        return;
      }
      if (target.type === 'inspect' || target.type === 'remote') {
        const object = target.object;
        const initial = new T.Quaternion().setFromEuler(
          new T.Euler(...(target.type === 'inspect' ? (target.pose ?? [0, 0, 0]) : [1.47, 0, 0])),
        );
        inspection.current = {
          target,
          home: savedPose(object),
          initial,
          rotation: initial.clone(),
          distance: 1,
          bounds: localBounds(object),
          boundsRevision: props.detailRevision.current,
        };
        shadowWarmup.current = 2;
        setMode(target.type, undefined, target.type === 'inspect' ? target.link : undefined);
        applyReducedInspection();
        const locale = live.current.environment.locale;
        const text =
          target.type === 'inspect'
            ? target.caption?.[locale]
            : local(
                locale,
                'Press the physical buttons to adjust the window',
                '按下实体键调节窗景',
              );
        live.current.onHint(text ?? local(locale, target.english, target.label));
      } else live.current.onPress(target);
    }

    function closeDrawer() {
      model.setDrawer(-1, live.current.environment.reducedMotion);
      drawerFocus.current = null;
      inputRef.current?.clearPointer();
      returnToView();
      live.current.onHint('');
    }

    function exit() {
      openSequence.current++;
      const current = mode.current;
      if (current === 'room' || current === 'returning') return false;
      if (current === 'bench') {
        moveToStation('room');
      } else if (current === 'drawer') {
        closeDrawer();
      } else {
        if (isWallView(current)) wallFocus.current = null;
        if (current === 'case') cabinetFocus.current = false;
        if (current === 'window') windowFocus.current = false;
        if (atWindow(current) && !windowFocus.current) {
          windowTravel.current = null;
          if (!live.current.environment.reducedMotion) {
            if (station.current === 'bench') walkTo(benchEye.x, benchEye.y, benchEye.z);
            else walkTo(eye.x, eye.y, eye.defaultZ);
          }
        }
        inputRef.current?.clearPointer();
        returnToView();
        live.current.onHint('');
      }
      return true;
    }

    const computer = model.targets.find((target) => target.id === 'computer');
    live.current.controls.current = {
      open: () => open(computer),
      exit,
    };

    const inputController = createStudioInputController({
      element,
      enableHoverPick: live.current.platform.interaction.enableHoverPick,
      enablePinchZoom: live.current.platform.interaction.enablePinchZoom,
      callbacks: {
        getMode: () => mode.current,
        isRoomVisible: () => live.current.roomVisible,
        pick,
        scheduleHover: (x, y) => hoverPicker.scheduleHover(x, y),
        cancelHover: () => hoverPicker.cancelHover(),
        clearHover: (modeAware = false) => {
          hover.current = undefined;
          if (!modeAware || canPick(mode.current)) live.current.onHover('');
        },
        onEngaged: () => {
          if (!userEngaged) {
            userEngaged = true;
            maybeStartDeskHeroPreload();
          }
        },
        onPrioritizeInput: () => live.current.firstFrame.prioritizeInput(),
        onCancelInputPriority: () => live.current.firstFrame.cancelInputPriority(),
        onOpenSequenceBump: () => {
          openSequence.current++;
        },
        onPreloadTarget: (target) => {
          if (!authoringMode.current) model.preloadHero(target.id);
        },
        onPrepareRear: () => {
          if (props.progressivePrewarm) {
            const wrapped = Math.atan2(
              Math.sin(looks.current.room.yaw),
              Math.cos(looks.current.room.yaw),
            );
            if (wrapped < -0.55 && wrapped > -2.35) props.prewarmScheduler.current?.boost('bench');
            else if (Math.abs(wrapped) >= 2.15) props.prewarmScheduler.current?.boost('gear');
            else void model.prepareRear();
          } else {
            void model.prepareRear();
          }
        },
        onOpen: (target) => open(target),
        onExit: exit,
        onResetView: () => {
          if (mode.current === 'inspect' && inspection.current) {
            inspection.current.rotation.copy(inspection.current.initial);
            applyReducedInspection();
          }
          if (mode.current === 'case') {
            Object.assign(caseView.current, initialOrbit(caseView.current.orbit));
          }
        },
        onFirstTurn: (eventTime) => {
          performance.mark('studio-input-accepted', { detail: { eventTime } });
        },
        onLookAround: (area, dx, dy) => {
          turnView(area, -dx * 0.0035, -dy * 0.0028);
        },
        onBookshelfPan: (dy, clientHeight) => {
          const wall = wallFocus.current;
          if (!wall || clientHeight <= 0) return;
          const distance = camera.position.z - wall.center.z;
          const effectiveFov = resolveEffectiveFov(
            wall.fov,
            camera.aspect,
            live.current.platform.interaction.adaptivePortraitFov,
          );
          const visibleHeight = 2 * distance * Math.tan(T.MathUtils.degToRad(effectiveFov / 2));
          wall.panY += (dy * visibleHeight) / clientHeight;
        },
        onInspectStart: (x, y, rect) => {
          inspectDrag.current.ball.copy(
            arcball(x, y, rect, Math.min(rect.width, rect.height) * 0.28),
          );
          if (inspection.current) {
            inspectDrag.current.orientation.copy(inspection.current.rotation);
          } else {
            inspectDrag.current.orientation.identity();
          }
        },
        onInspectDrag: (x, y, rect) => {
          if (!inspection.current) return;
          const next = arcball(x, y, rect, Math.min(rect.width, rect.height) * 0.28);
          inspection.current.rotation
            .setFromUnitVectors(inspectDrag.current.ball, next)
            .multiply(inspectDrag.current.orientation);
          applyReducedInspection();
        },
        onCaseOrbit: (dx, dy) => {
          const look = caseView.current;
          look.azimuth = T.MathUtils.clamp(
            look.azimuth + dx * 0.003,
            look.orbit.azimuth[1],
            look.orbit.azimuth[2],
          );
          look.elevation = T.MathUtils.clamp(
            look.elevation + dy * 0.002,
            look.orbit.elevation[1],
            look.orbit.elevation[2],
          );
        },
        onWindowPan: (dx, dy, clientHeight) => {
          const look = windowView.current;
          const gain = 1.4 / Math.max(1, clientHeight);
          look.yaw = T.MathUtils.clamp(
            look.yaw - dx * gain,
            windowEye.yaw - 0.46,
            windowEye.yaw + 0.46,
          );
          look.pitch = T.MathUtils.clamp(
            look.pitch - dy * gain,
            windowEye.pitch - 0.29,
            windowEye.pitch + 0.28,
          );
        },
        onZoom: (delta) => {
          lastWheelAt.current = performance.now();
          if (mode.current === 'inspect' && inspection.current) {
            inspection.current.distance = T.MathUtils.clamp(
              inspection.current.distance + delta * 0.001,
              0.82,
              1.5,
            );
            applyReducedInspection();
          }
          if (mode.current === 'case') {
            const look = caseView.current;
            look.distance = T.MathUtils.clamp(
              look.distance + delta * 0.0009,
              look.orbit.distance[1],
              look.orbit.distance[2],
            );
          }
          const current = mode.current;
          if (isStation(current)) {
            zoom.current[current] = T.MathUtils.clamp(zoom.current[current] + delta * 0.03, 32, 64);
          }
          const wall = wallFocus.current;
          if (wall && isWallView(current)) {
            wall.fov = T.MathUtils.clamp(
              wall.fov + delta * 0.03,
              wall.type === 'bookshelf' ? 13 : 28,
              64,
            );
          }
        },
      },
    });
    inputRef.current = inputController;
    if (import.meta.env.DEV && new URLSearchParams(window.location.search).has('review')) {
      window.__studioReview = createStudioReview({
        model,
        camera,
        renderer,
        scene,
        lightingReady: () => visibility.ready,
        open,
      });
    }
    return () => {
      if (import.meta.env.DEV) delete window.__studioReview;
      props.prewarmScheduler.current?.dispose();
      props.prewarmScheduler.current = null;
      props.zoneGateHandlers.current = null;
      for (const hidden of gatedHidden.values()) releaseZoneGate(hidden);
      gatedZones.clear();
      bgTextureProxyRef.current = null;
      props.pendingBgTextures.current.length = 0;
      props.pendingScanSubtrees.current.length = 0;
      live.current.controls.current = null;
      inputController.dispose();
      inputRef.current = null;
      reflectionMap.dispose();
      clearHoverPreload();
      if (deskHeroTimer !== undefined) window.clearTimeout(deskHeroTimer);
      hoverPicker.dispose();
      hoverPickerRef.current = null;
      heroLru.clear();
      heroLruRef.current = null;
      model.zoneCuller.restoreAll();
      surfaceAbort.abort();
      roomMeshes.current?.select(false);
      roomMeshes.current = null;
      finishNormals.current = null;
      visibility.dispose();
      reflections.current = null;
    };
  }, [camera, gl, model, scene]);

  useEffect(() => model.disposeAtlasDetail, [model]);

  useEffect(() => {
    const inspect = model.setAtlasInspection;
    if (!inspect || !props.roomVisible || props.mode !== 'map') return;
    inspect(true, gl);
    return () => inspect(false);
  }, [gl, model, props.mode, props.roomVisible]);

  useEffect(() => {
    const preload = model.preloadAtlasDetail;
    if (!preload || !props.roomVisible || !shaded) return;
    let cancelled = false;
    let cancelIdle = () => {};
    void model.rearReady.then(() => {
      if (cancelled) return;
      const run = () => {
        if (!cancelled) preload(gl);
      };
      if (props.progressivePrewarm && props.prewarmScheduler.current) {
        props.prewarmScheduler.current.enqueueIdleTask(run, { priority: 2 });
        return;
      }
      if (typeof window.requestIdleCallback === 'function') {
        const idle = window.requestIdleCallback(run, { timeout: 600 });
        cancelIdle = () => window.cancelIdleCallback(idle);
      } else {
        const timer = window.setTimeout(run, 120);
        cancelIdle = () => window.clearTimeout(timer);
      }
    });
    return () => {
      cancelled = true;
      cancelIdle();
    };
  }, [gl, model, props.prewarmScheduler, props.progressivePrewarm, props.roomVisible, shaded]);

  useEffect(() => {
    if (!props.roomVisible || !shaded) return;
    if (props.progressivePrewarm && props.prewarmScheduler.current) {
      let cancelled = false;
      let disposeBacks: (() => void) | undefined;
      props.prewarmScheduler.current.enqueueIdleTask(
        () => {
          if (!cancelled) disposeBacks = model.prepareBookBacks();
        },
        { priority: 4 },
      );
      return () => {
        cancelled = true;
        disposeBacks?.();
      };
    }
    return model.prepareBookBacks();
  }, [model, props.prewarmScheduler, props.progressivePrewarm, props.roomVisible, shaded]);

  useEffect(() => {
    if (!props.progressivePrewarm || !props.roomVisible || !shaded) return;
    let cancelled = false;
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        if (!cancelled) props.prewarmScheduler.current?.markP0Complete();
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, [props.prewarmScheduler, props.progressivePrewarm, props.roomVisible, shaded]);

  useEffect(() => {
    if (
      props.fullPrewarm ||
      props.progressivePrewarm ||
      !props.roomVisible ||
      (!props.earlyRear && !shaded)
    )
      return;
    if (typeof window.requestIdleCallback === 'function') {
      const idle = window.requestIdleCallback(() => void model.prepareRear(), { timeout: 240 });
      return () => window.cancelIdleCallback(idle);
    }
    const timer = window.setTimeout(() => void model.prepareRear(), 32);
    return () => window.clearTimeout(timer);
  }, [
    model,
    props.earlyRear,
    props.fullPrewarm,
    props.progressivePrewarm,
    props.roomVisible,
    shaded,
  ]);

  useEffect(() => {
    const prepare = model.prepareWaterMotion;
    if (!prepare || !props.roomVisible || !shaded) return;
    const controller = new AbortController();
    const { signal } = controller;
    const warmFerry = new URLSearchParams(location.search).get('studio-ferry') === 'warm';
    let cancel = () => {};
    void model.rearReady.then(() => {
      if (signal.aborted) return;
      const enable = () =>
        prepare(
          (material) => warmRoomEffect(gl, material, signal),
          signal,
          warmFerry
            ? (ferry) =>
                warmRiverFerry(
                  gl,
                  ferry,
                  camera,
                  scene,
                  () => live.current.environment.quality === 'high',
                  signal,
                )
            : undefined,
        );
      if (props.progressivePrewarm && props.prewarmScheduler.current) {
        props.prewarmScheduler.current.enqueueIdleTask(enable, { priority: 1 });
        return;
      }
      if (typeof window.requestIdleCallback === 'function') {
        const idle = window.requestIdleCallback(enable, { timeout: 1500 });
        cancel = () => window.cancelIdleCallback(idle);
      } else {
        const timer = window.setTimeout(enable, 32);
        cancel = () => window.clearTimeout(timer);
      }
    });
    return () => {
      controller.abort();
      cancel();
    };
  }, [
    camera,
    gl,
    model,
    props.prewarmScheduler,
    props.progressivePrewarm,
    props.roomVisible,
    scene,
    shaded,
  ]);

  useEffect(() => {
    if (props.roomVisible || props.fullPrewarm || props.progressivePrewarm)
      void reflections.current?.select(props.environment.night, props.environment.quality, {
        skipPreview: (props.fullPrewarm || props.progressivePrewarm) && !props.roomVisible,
      });
  }, [
    props.environment.night,
    props.environment.quality,
    props.fullPrewarm,
    props.progressivePrewarm,
    props.roomVisible,
  ]);

  const { blinds, angle, reducedMotion } = props.environment;
  useLayoutEffect(() => {
    if (reducedMotion) model.setBlinds(blinds, angle);
    shadowWarmup.current = 1;
  }, [model, blinds, angle, reducedMotion]);

  useEffect(() => {
    if (props.progressivePrewarm || !props.roomVisible || !shaded) return;
    let cancelled = false;
    const warmHiResWindow = () => {
      if (cancelled) return;
      if (live.current.platform.rendering.preloadAllWindowCities) {
        void model.preloadWindowScenes(gl as T.WebGLRenderer, true);
      }
      void reflections.current?.preload(live.current.environment.quality);
    };
    if (typeof window.requestIdleCallback === 'function') {
      const idle = window.requestIdleCallback(warmHiResWindow, { timeout: 2500 });
      return () => {
        cancelled = true;
        window.cancelIdleCallback(idle);
      };
    }
    const timer = window.setTimeout(warmHiResWindow, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [gl, model, props.roomVisible, shaded]);

  useEffect(() => {
    shadowWarmup.current = 1;
  }, [props.environment.quality, props.environment.night, props.environment.weather]);

  useFrame(({ clock, size }, elapsed) => {
    if (live.current.paused) return;
    const delta = Math.min(elapsed, 0.05);
    const { environment: env, screen } = live.current;
    const load = loading.current;
    if (!load.complete) {
      if (props.progressivePrewarm) {
        if (!props.assetsReady.current) {
          const total = Math.max(1, assets.total);
          const stageProgress = 0.22 + 0.28 * Math.min(1, assets.loaded / total);
          if (stageProgress > load.reported) {
            load.reported = stageProgress;
            live.current.onProgress(stageProgress, 'Loading desk geometry & textures...');
          }
        }
        if (props.firstPicture.current === 'drawn') {
          load.complete = true;
          setShaded(true);
          if (
            import.meta.env.DEV &&
            new URLSearchParams(location.search).get('review') === 'window'
          ) {
            window.__studioReview?.activate('window');
          }
        }
      } else if (props.fullPrewarm) {
        if (!props.assetsReady.current) {
          const loaded = assets.loaded + model.rearAssets.loaded;
          const total = Math.max(1, assets.total + model.rearAssets.total);
          const stageProgress = 0.15 + 0.35 * Math.min(1, loaded / total);
          if (stageProgress > load.reported) {
            load.reported = stageProgress;
            live.current.onProgress(stageProgress, 'Loading room geometry & textures...');
          }
        }
        if (props.firstPicture.current === 'drawn') {
          load.complete = true;
          setShaded(true);
          if (
            import.meta.env.DEV &&
            new URLSearchParams(location.search).get('review') === 'window'
          ) {
            window.__studioReview?.activate('window');
          }
        }
      } else if (assets.total) {
        const ratio = assets.loaded / assets.total;
        if (ratio === 1 && props.roomVisible && props.firstPicture.current === 'interactive') {
          performance.mark('studio-room-material-prep-start');
          roomMaterials.current?.prepareMaterials();
          finishNormals.current?.();
          performance.mark('studio-room-material-prep-end');
          props.firstPicture.current = 'preparing';
        }
        if (ratio !== load.reported) {
          load.reported = ratio;
          live.current.onProgress(ratio);
        }
        if (ratio === 1 && props.firstPicture.current === 'drawn') {
          load.complete = true;
          setShaded(true);
          if (
            import.meta.env.DEV &&
            new URLSearchParams(location.search).get('review') === 'window'
          ) {
            window.__studioReview?.activate('window');
          }
        }
      }
    }
    const current = mode.current;
    props.interacting.current =
      (inputRef.current?.isDragging() ?? false) ||
      (inputRef.current?.turning.size ?? 0) > 0 ||
      performance.now() - lastWheelAt.current < 160;
    if (model.mountedDetails.length) {
      const immediateDetails: T.Object3D[] = [];
      const gatedDetails: T.Object3D[] = [];
      for (const subtree of model.mountedDetails) {
        const deferredZone = props.progressivePrewarm
          ? model.deferredPropZoneOf(subtree)
          : undefined;
        if (deferredZone && gatedZonesRef.current.has(deferredZone)) {
          gatedDetails.push(subtree);
        } else {
          immediateDetails.push(subtree);
        }
      }
      if (gatedDetails.length) {
        props.zoneGateHandlers.current?.reapplyRemaining();
      }
      model.mountedDetails.length = 0;
      if (immediateDetails.length) {
        let visibleArrival = false;
        const shouldDeferHidden = props.progressivePrewarm && props.interacting.current;
        if (shouldDeferHidden) {
          for (const subtree of immediateDetails) {
            let ancestor: T.Object3D | null = subtree;
            while (ancestor?.visible) ancestor = ancestor.parent;
            if (ancestor === null) {
              visibleArrival = true;
              break;
            }
          }
        }
        if (shouldDeferHidden && !visibleArrival) {
          model.mountedDetails.push(...immediateDetails);
        } else {
          visibleArrival = false;
          for (const subtree of immediateDetails) {
            roomMaterials.current?.prepareMaterials(subtree);
            finishNormals.current?.(subtree);
            let ancestor: T.Object3D | null = subtree;
            while (ancestor?.visible) ancestor = ancestor.parent;
            if (ancestor === null) visibleArrival = true;
          }
          roomMeshes.current?.refresh();
          model.zoneCuller.refreshBounds();
          props.zoneGateHandlers.current?.reapplyRemaining();
          hoverPickerRef.current?.invalidate();
          props.detailRevision.current++;
          if (visibleArrival) {
            shadowWarmup.current = 2;
          }
        }
      }
    }
    const authoring = authoringMode.current;
    const roomLodActive =
      !authoring &&
      !disableRoomLod.current &&
      (load.complete || props.fullPrewarm || props.progressivePrewarm) &&
      (isStation(current) || atWindow(current) || current === 'computer' || current === 'case');
    if (roomLodActive) {
      const detail =
        inspection.current?.target.object ??
        (current === 'case' ? caseView.current.object : undefined);
      roomMeshes.current?.select(true, detail);
    } else {
      roomMeshes.current?.select(false);
    }
    const cached = scratch.current;
    const ease = env.reducedMotion ? 1 : 1 - Math.exp(-delta * 10.5);
    const windowOcclusion = env.blinds ? (env.angle + 1) / 3 : 0;
    roomMaterials.current?.update(env, delta);
    const phase = env.timeOfDay ?? (env.night ? 'night' : 'day');
    const targetExposure =
      phase === 'night' ? 1.02 : phase === 'dusk' ? 1.04 : phase === 'dawn' ? 1.06 : 1.09;
    gl.toneMappingExposure = T.MathUtils.lerp(gl.toneMappingExposure, targetExposure, ease);
    const reflectionLevel =
      phase === 'night'
        ? (0.13 + 0.35 * ceilingLightLevel(env)) * (1 - windowOcclusion * 0.14)
        : phase === 'dusk'
          ? (env.weather === '晴' ? 0.44 : 0.36) * (1 - windowOcclusion * 0.52)
          : phase === 'dawn'
            ? (env.weather === '晴' ? 0.56 : 0.46) * (1 - windowOcclusion * 0.58)
            : (env.weather === '晴' ? 0.79 : 0.64) * (1 - windowOcclusion * 0.65);
    scene.environmentIntensity = T.MathUtils.lerp(
      scene.environmentIntensity,
      reflectionLevel,
      ease,
    );
    const aspect = size.height > 0 ? size.width / size.height : 1;
    const adaptivePortrait = live.current.platform.interaction.adaptivePortraitFov;
    const computerFov = resolveEffectiveFov(viewFov, aspect, adaptivePortrait);
    const computerFovRad = T.MathUtils.degToRad(computerFov);
    const atBench = station.current === 'bench';
    const look = looks.current[station.current];
    const keys = inputRef.current?.turning;
    if (canLookAround(current) && keys && keys.size) {
      const yawDelta = Number(keys.has('ArrowLeft')) - Number(keys.has('ArrowRight'));
      const pitchDelta = Number(keys.has('ArrowUp')) - Number(keys.has('ArrowDown'));
      turnView(current, yawDelta * delta * 1.65, pitchDelta * delta * 1.3);
    }
    let { yaw, pitch } = look;
    if (atBench) cached.position.set(benchEye.x, benchEye.y, benchEye.z);
    else cached.position.set(eye.x, eye.y, eye.defaultZ);
    const screenDistance = computeScreenDistance(aspect, computerFov);
    const approach = env.reducedMotion
      ? 1
      : T.MathUtils.clamp((performance.now() - animationStart.current) / 835, 0, 1);
    const lean = T.MathUtils.smootherstep(approach, 0, 1);
    if (current === 'computer') {
      cached.position.set(
        display.x,
        display.y - 0.005,
        display.z + screenDistance + display.surface,
      );
      yaw = 0;
      pitch = 0;
    }
    let hardwareFov = viewFov;
    if (current === 'case' || cabinetFocus.current) {
      hardwareFov = frameHardware(caseView.current, cached.position, cached.euler);
      yaw = cached.euler.y;
      pitch = cached.euler.x;
    }
    const wall = wallFocus.current;
    if (wall?.type === 'gear') {
      const gearEffectiveFov = resolveEffectiveFov(wall.fov, aspect, adaptivePortrait);
      frameGearWall(wall.object, aspect, cached.position, gearEffectiveFov);
      yaw = gearEye.yaw + looks.current.gear.yaw;
      pitch = gearEye.pitch + looks.current.gear.pitch;
    } else if (wall) {
      const wallBaseFov = resolveEffectiveFov(viewFov, aspect, adaptivePortrait);
      const wallEffectiveFov = resolveEffectiveFov(wall.fov, aspect, adaptivePortrait);
      pitch = frameWallSurface(wall, aspect, cached.position, wallBaseFov, wallEffectiveFov);
      yaw = 0;
    }
    const lookingOutside = atWindow(current) || (current === 'returning' && windowFocus.current);
    if (lookingOutside) {
      const look = windowView.current;
      yaw = look.yaw;
      pitch = look.pitch;
      const eyeOffset = 0.075;
      cached.position.set(
        windowEye.x + eyeOffset * (Math.cos(windowEye.pitch) - Math.sin(yaw) * Math.cos(pitch)),
        windowEye.y + eyeOffset * (Math.sin(pitch) - Math.sin(windowEye.pitch)),
        windowEye.z - eyeOffset * Math.cos(yaw) * Math.cos(pitch),
      );
    }
    const drawer = drawerFocus.current;
    if (drawer) {
      cached.position.copy(drawer.center).add(drawerEyeOffset);
      yaw = 0;
      pitch = drawerPitch;
    }
    const baseTargetFov =
      lookingOutside || windowTravel.current
        ? windowView.current.fov
        : drawer
          ? drawerFov
          : (wall?.fov ??
            (isStation(current) || (current === 'returning' && !cabinetFocus.current)
              ? zoom.current[station.current]
              : hardwareFov));
    const targetFov =
      current === 'computer'
        ? computerFov
        : resolveEffectiveFov(baseTargetFov, aspect, adaptivePortrait);
    const aspectChanged = lastAspect.current > 0 && Math.abs(aspect - lastAspect.current) > 0.01;
    lastAspect.current = aspect;
    const fovEase =
      env.reducedMotion ||
      (adaptivePortrait && aspectChanged && current !== 'computer' && current !== 'returning')
        ? 1
        : 1 - Math.exp(-elapsed * 10.5);
    const nextFov =
      current === 'computer'
        ? T.MathUtils.lerp(computerStart.current.fov, computerFov, lean)
        : T.MathUtils.lerp(camera.fov, targetFov, fovEase);
    if (Math.abs(camera.fov - targetFov) > 0.001) {
      camera.fov = Math.abs(nextFov - targetFov) < 0.001 ? targetFov : nextFov;
      camera.updateProjectionMatrix();
    }
    const walk = windowTravel.current;
    if (current === 'computer') {
      camera.position.lerpVectors(computerStart.current.position, cached.position, lean);
      camera.position.y += Math.sin(Math.PI * lean) * 0.032;
      camera.quaternion
        .copy(computerStart.current.quaternion)
        .slerp(cached.orientation.identity(), T.MathUtils.smootherstep(approach, 0, 0.86));
    } else if (walk) {
      const step = env.reducedMotion
        ? 1
        : T.MathUtils.clamp((performance.now() - walk.start) / walk.duration, 0, 1);
      const travel = T.MathUtils.smoothstep(step, 0, 1);
      camera.position.lerpVectors(walk.position, cached.position, travel);
      const turn = yaw - walk.yaw;
      camera.rotation.set(
        T.MathUtils.lerp(walk.pitch, pitch, travel),
        walk.yaw + Math.atan2(Math.sin(turn), Math.cos(turn)) * travel,
        0,
        'YXZ',
      );
      if (step === 1) windowTravel.current = null;
    } else if (env.reducedMotion) {
      camera.position.copy(cached.position);
      camera.rotation.set(pitch, Math.atan2(Math.sin(yaw), Math.cos(yaw)), 0, 'YXZ');
    } else {
      if (
        (current === 'case' && caseView.current.hardwareId === 'case') ||
        (current === 'returning' && returningFromTower.current)
      ) {
        const center = caseView.current.center;
        const from = camera.position;
        const to = cached.position;
        const fromAngle = Math.atan2(center.x - from.x, from.z - center.z);
        const toAngle = Math.atan2(center.x - to.x, to.z - center.z);
        const angle = T.MathUtils.lerp(fromAngle, toAngle, ease);
        const range = T.MathUtils.lerp(
          Math.hypot(from.x - center.x, from.z - center.z),
          Math.hypot(to.x - center.x, to.z - center.z),
          ease,
        );
        const radius = towerRadius(range, angle, center.x);
        camera.position.set(
          center.x - radius * Math.sin(angle),
          T.MathUtils.lerp(from.y, to.y, ease),
          center.z + radius * Math.cos(angle),
        );
      } else {
        camera.position.lerp(cached.position, ease);
      }
      const aimPitch = T.MathUtils.lerp(camera.rotation.x, pitch, ease);
      const turn = yaw - camera.rotation.y;
      const aimYaw = camera.rotation.y + Math.atan2(Math.sin(turn), Math.cos(turn)) * ease;
      camera.rotation.set(aimPitch, Math.atan2(Math.sin(aimYaw), Math.cos(aimYaw)), 0, 'YXZ');
    }
    camera.updateMatrixWorld(true);
    const inspectionFill = model.inspectionFill;
    const marker = live.current.mapMarker.current;
    if (marker) {
      const forward = camera.getWorldDirection(cached.local);
      const heading = T.MathUtils.radToDeg(Math.atan2(forward.x, -forward.z));
      const transform = `translate(${camera.position.x.toFixed(3)} ${camera.position.z.toFixed(3)}) rotate(${heading.toFixed(1)})`;
      if (marker.getAttribute('transform') !== transform)
        marker.setAttribute('transform', transform);
    }
    const fill =
      current === 'remote'
        ? env.night
          ? 0.035
          : 0.14
        : current === 'inspect'
          ? 0.16
          : current === 'drawer'
            ? 0.1
            : 0;
    inspectionFill.intensity = T.MathUtils.lerp(inspectionFill.intensity, fill, ease);
    if (inspectionFill.intensity > 0.001) {
      if (current === 'remote') cached.local.set(0.34 * aspect * 0.29 - 0.08, 0.03, -0.07);
      else cached.local.set(-0.18, 0.19, -0.1);
      inspectionFill.position.copy(cached.local.applyMatrix4(camera.matrixWorld));
    }

    const moving = inspection.current;
    if (moving) {
      const object = moving.target.object;
      if (current === 'returning') {
        const start = moving.putDownFrom ?? moving.home;
        const progress = T.MathUtils.smootherstep(
          performance.now() - animationStart.current,
          0,
          returnDuration,
        );
        if (progress === 1) restoreHeldItem();
        else {
          object.position.lerpVectors(start.position, moving.home.position, progress);
          object.quaternion.slerpQuaternions(start.quaternion, moving.home.quaternion, progress);
        }
      } else placeHeldItem(moving, ease, current === 'remote');
    }
    const link =
      current === 'inspect' && moving?.target.type === 'inspect' ? moving.target.link : undefined;
    const anchor = live.current.inspectionAnchor.current;
    const phonePanel = live.current.phonePanel.current;
    const caption = live.current.objectCaption.current;
    if (caption && moving && (current === 'inspect' || current === 'remote')) {
      const { object } = moving.target;
      if (moving.boundsRevision !== props.detailRevision.current) {
        moving.bounds = localBounds(object);
        moving.boundsRevision = props.detailRevision.current;
      }
      object.updateWorldMatrix(true, false);
      const { min, max } = moving.bounds;
      let left = Infinity,
        right = -Infinity,
        bottom = -Infinity;
      if (!moving.bounds.isEmpty()) {
        for (let i = 0; i < 8; i++) {
          const p = cached.local
            .set(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z)
            .applyMatrix4(object.matrixWorld)
            .project(camera);
          if (p.z < -1 || p.z > 1) continue;
          left = Math.min(left, p.x);
          right = Math.max(right, p.x);
          bottom = Math.max(bottom, ((1 - p.y) * size.height) / 2);
        }
      }
      if (Number.isFinite(bottom)) {
        const center = Math.round(((1 + (left + right) / 2) * size.width) / 2) + 'px';
        const edge = Math.round(bottom) + 'px';
        if (caption.style.getPropertyValue('--item-center') !== center)
          caption.style.setProperty('--item-center', center);
        if (caption.style.getPropertyValue('--item-bottom') !== edge)
          caption.style.setProperty('--item-bottom', edge);
      }
    }
    const heldPhone = current === 'inspect' && moving?.target.id === 'development-phone';
    const projectPhone =
      heldPhone && live.current.platform.interaction.phoneHomeMode === 'projected';
    const projected = projectPhone ? phonePanel : heldPhone ? null : anchor;
    const region = projectPhone
      ? {
          left: -phoneDisplay.width / 2,
          right: phoneDisplay.width / 2,
          top: phoneDisplay.height / 2,
          bottom: -phoneDisplay.height / 2,
          z: phoneDisplay.depth,
        }
      : heldPhone
        ? undefined
        : link?.region;
    if (projected && region && moving) {
      const object = moving.target.object;
      const { left, right, top, bottom, z } = region;
      object.updateWorldMatrix(true, false);
      object.getWorldPosition(cached.position);
      cached.position.sub(camera.position);
      const facing =
        cached.local.set(0, 0, 1).transformDirection(object.matrixWorld).dot(cached.position) <
        -0.018;
      if (facing) {
        for (const [index, corner] of cached.screenCorners.entries()) {
          corner
            .set(index % 2 === 0 ? left : right, index < 2 ? top : bottom, z)
            .applyMatrix4(object.matrixWorld)
            .project(camera);
          corner.set(
            ((1 + corner.x) * size.width) / 2,
            ((1 - corner.y) * size.height) / 2,
            corner.z,
          );
        }
        const matrix = screenProjection(
          cached.screenCorners,
          projectPhone ? phoneDisplay.viewportWidth : 250,
          projectPhone ? phoneDisplay.viewportHeight : 54,
        );
        projected.style.transform = matrix;
        projected.style.visibility = matrix ? 'visible' : 'hidden';
        if (projectPhone && phonePanel) {
          const firstAppearance = !phonePanel.dataset.visible && matrix;
          phonePanel.dataset.visible = String(Boolean(matrix));
          phonePanel.inert = !matrix;
          if (firstAppearance) phonePanel.focus({ preventScroll: true });
        }
      } else {
        projected.style.visibility = 'hidden';
        if (projectPhone && phonePanel) {
          phonePanel.dataset.visible = 'false';
          phonePanel.inert = true;
        }
      }
    }
    if (current === 'computer') {
      if (live.current.platform.interaction.computerSurface === 'mobile-profile') {
        if (approach >= 0.9 && !computerReadyFired.current) {
          computerReadyFired.current = true;
          live.current.onComputerReady?.();
        }
      } else if (screen.current && approach >= 0.53) {
        const panel = screen.current;
        const height =
          (display.height * size.height) / (screenDistance * 2 * Math.tan(computerFovRad / 2));
        const width = (height * display.width) / display.height;
        cached.screenCorners.forEach((point, index) => {
          point
            .set(
              display.x + ((index % 2) - 0.5) * display.width,
              display.y + (0.5 - Math.floor(index / 2)) * display.height,
              display.z + display.surface,
            )
            .project(camera);
          point.set(((point.x + 1) * size.width) / 2, ((1 - point.y) * size.height) / 2, point.z);
        });
        panel.style.width = width + 'px';
        panel.style.height = height + 'px';
        panel.style.transform = screenProjection(cached.screenCorners, width, height);
        panel.style.opacity = String(T.MathUtils.smoothstep(approach, 0.53, 0.98));
        panel.dataset.visible = 'true';
        if (approach >= 0.9 && !computerReadyFired.current) {
          computerReadyFired.current = true;
          live.current.onComputerReady?.();
        }
        if (approach === 1 && !focused.current) {
          panel.dataset.interactive = 'true';
          const entryButton = panel.querySelector<HTMLButtonElement>(
            live.current.computerLocked ? '[data-lock-unlock]' : '.system-menu-button',
          );
          entryButton?.focus({ preventScroll: true });
          focused.current = true;
        }
      }
    }
    if (
      current === 'returning' &&
      !inspection.current &&
      !windowTravel.current &&
      (env.reducedMotion || performance.now() - animationStart.current >= returnDuration)
    ) {
      finishReturn();
    }
    const geometryMoving = model.update(
      (props.fullPrewarm || props.progressivePrewarm) && !load.complete
        ? { ...env, reducedMotion: true }
        : env,
      delta,
      clock.elapsedTime,
      live.current.musicLevels(),
      current === 'case' ? caseView.current.hardwareId : inspection.current?.target.id,
      live.current.musicPlaying,
      current === 'bench' || (atBench && (current === 'inspect' || current === 'returning')),
      camera,
      props.nativeLow,
      lookingOutside,
    );
    const deferWarmupShadow =
      props.progressivePrewarm &&
      props.interacting.current &&
      !geometryMoving &&
      current !== 'returning';
    const needsShadowUpdate =
      (!deferWarmupShadow && shadowWarmup.current > 0) || current === 'returning' || geometryMoving;
    const forcedZones = forcedZonesRef.current;
    forcedZones.length = 0;
    if (current === 'bench' || atBench || (!load.complete && workbenchWarmup.current))
      forcedZones.push('east-workshop');
    if (current === 'gear') forcedZones.push('south-rear');
    if (current === 'bookshelf' || current === 'map' || current === 'board')
      forcedZones.push('north');
    if (current === 'drawer' || current === 'computer') forcedZones.push('desk');

    const forcedObjects = forcedObjectsRef.current;
    forcedObjects.length = 0;
    if (inspection.current) forcedObjects.push(inspection.current.target.object);
    if ((current === 'case' || cabinetFocus.current) && caseView.current.object)
      forcedObjects.push(caseView.current.object);
    if (wallFocus.current) forcedObjects.push(wallFocus.current.object);
    if (drawerFocus.current) forcedObjects.push(drawerFocus.current.object);

    model.zoneCuller.update(camera, {
      forceAll:
        authoring ||
        props.forceAllZones.current ||
        (needsShadowUpdate && (!props.progressivePrewarm || load.complete)),
      forceZones: forcedZones,
      forceObjects: forcedObjects,
    });
    if (props.progressivePrewarm) {
      props.zoneGateHandlers.current?.reapplyRemaining();
    }

    if (needsShadowUpdate) {
      shadowWarmup.current = Math.max(0, shadowWarmup.current - 1);
      model.requestShadowUpdate();
      gl.shadowMap.needsUpdate = true;
    }
  });
  return <primitive object={model.root} />;
}

function StudioRoom({
  nativeLow,
  setLowScale,
  ...props
}: RigProps & {
  setLowScale: (scale: number) => void;
}) {
  const gl = useThree((state) => state.gl);
  const [startup] = useState(() => {
    const query = new URLSearchParams(location.search);
    const progressive =
      query.get('studio-high-startup') !== 'legacy' &&
      !query.has('studio-warmup') &&
      props.environment.quality === 'high' &&
      gl.extensions.has('KHR_parallel_shader_compile') &&
      gl.extensions.has('EXT_color_buffer_float');
    const preview = query.get('studio-preview');
    const previewTextures = query.get('studio-preview-textures');
    const uploadOrder = query.get('studio-preview-upload-order');
    const firstFrame = roomFirstFrame({
      warmPreview: preview === 'warm',
      warmOled: preview === 'oled',
      stagedTextures: previewTextures === 'staged',
      inputPriorityTextures:
        previewTextures === 'input-priority' || (progressive && previewTextures === null),
      preferVisibleTextures: uploadOrder === 'in-view' || (progressive && uploadOrder === null),
      warmBuffers: query.get('studio-buffers') === 'warm',
    });
    const rearMode = query.get('studio-rear');
    const waterMotion = query.get('studio-water-motion');
    const prewarmParam = query.get('studio-prewarm');
    const legacyStartup =
      query.has('studio-warmup') ||
      query.get('studio-high-startup') === 'legacy' ||
      nativeLow ||
      query.get('studio-low-shading') === 'simple' ||
      rearMode === 'late';
    const fullPrewarm = !legacyStartup && prewarmParam === 'full';
    const progressivePrewarm = !legacyStartup && !fullPrewarm;
    const deferWaterMotion = fullPrewarm ? waterMotion === 'deferred' : waterMotion !== 'eager';
    const buildMode = query.get('studio-build');
    const waterfront = query.get('studio-waterfront');
    return {
      firstFrame,
      progressive,
      fullPrewarm,
      progressivePrewarm,
      environment: props.environment,
      earlyRear: rearMode === 'early' || rearMode === 'idle',
      sliced:
        buildMode === 'sliced' || (!fullPrewarm && buildMode !== 'sync' && buildMode !== 'eager'),
      simpleLow: query.get('studio-low-shading') === 'simple',
      options: {
        deferBookBacks: query.get('studio-startup') !== 'eager-books',
        prioritizeRear: progressivePrewarm || rearMode === 'priority' || rearMode === 'early',
        preloadInspection: query.get('studio-details') === 'preload',
        atlasDetailOnInspect: query.get('studio-atlas-detail') !== 'eager',
        mergeFirst: query.get('studio-batching') !== 'transform-first',
        deferWaterMotion,
        windowOnlyWater: nativeLow && waterMotion === 'window',
        warmWaterfront:
          !progressivePrewarm &&
          (waterfront === 'warm' || (deferWaterMotion && waterfront !== 'cold'))
            ? (material: T.ShaderMaterial) => firstFrame.warmWaterfront(gl, material)
            : undefined,
      },
    };
  });
  const { firstFrame } = startup;
  const ktx2WorkerLimit = props.platform.rendering.ktx2WorkerLimit;
  const assetWorkerLimit = props.platform.formFactor === 'mobile' ? 1 : 2;
  const onContextLostRef = useRef(props.onContextLost);
  onContextLostRef.current = props.onContextLost;

  useEffect(() => {
    const canvas = gl.domElement;
    const handleContextLost = (event: Event) => {
      event.preventDefault();
      onContextLostRef.current?.();
    };
    canvas.addEventListener('webglcontextlost', handleContextLost);
    return () => canvas.removeEventListener('webglcontextlost', handleContextLost);
  }, [gl]);

  const [assembly, setAssembly] = useState<Assembly | null>(() => {
    if (startup.sliced || !hasParts('studio')) return null;
    initStudioKtx2(gl, { workerLimit: ktx2WorkerLimit });
    if (!startup.fullPrewarm && !startup.progressivePrewarm) firstFrame.warm(gl);
    const { assets, manager, frontReady } = assemblyLoading();
    performance.mark('studio-room-build-start');
    const model = buildStudio(manager, startup.environment, startup.options);
    performance.mark('studio-room-built');
    firstFrame.windowSlats.value = model.slats;
    return { model, assets, frontReady };
  });
  const [failure, setFailure] = useState<{ error: unknown }>();
  const readiness = useRef<Promise<void> | null>(null);
  const startedSync = useRef(assembly !== null);
  const reportProgress = useRef(props.onProgress);
  reportProgress.current = props.onProgress;

  useEffect(() => {
    if (startedSync.current) return;
    configureAssetWorkers({ maxWorkers: assetWorkerLimit });
    initStudioKtx2(gl, { workerLimit: ktx2WorkerLimit });
    if (!startup.fullPrewarm && !startup.progressivePrewarm) firstFrame.warm(gl);
    let cancelled = false;
    if (startup.progressivePrewarm) {
      reportProgress.current(0.05, 'Initializing studio...');
      // Only preload P0 desk & north zone bundles while room-parts.bpk inflates.
      preloadZoneArchives(defaultStudioLoadingManager, ['desk', 'north']);
    } else if (startup.fullPrewarm) {
      reportProgress.current(0.06, 'Loading room geometry & textures...');
      // Begin downloading & decoding all 4 spatial zone archives and workshop tools
      // in parallel while room-parts.bpk finishes inflating.
      preloadZoneArchives(defaultStudioLoadingManager);
      void loadParts('workshop')
        .then(() => {
          if (!cancelled) reportProgress.current(0.1, 'Loading room geometry & textures...');
        })
        .catch(() => {});
    }
    let frame = 0;
    let complete = false;

    const buildNow = () => {
      if (cancelled) return;
      if (startup.progressivePrewarm) {
        reportProgress.current(0.08, 'Building desk scene...');
      } else if (startup.fullPrewarm) {
        reportProgress.current(0.14, 'Loading room geometry & textures...');
      }
      const { assets, manager, frontReady } = assemblyLoading();
      if (!startup.sliced) {
        try {
          performance.mark('studio-room-build-start');
          const model = buildStudio(manager, startup.environment, startup.options);
          complete = true;
          performance.mark('studio-room-built');
          firstFrame.windowSlats.value = model.slats;
          setAssembly({ model, assets, frontReady });
        } catch (error) {
          setFailure({ error });
        }
        return;
      }
      const steps = buildStudioSteps(manager, startup.environment, startup.options);
      let started = false;
      let buildStepsCompleted = 0;
      const estimatedBuildSteps = 16;

      function advance() {
        if (cancelled) return;
        try {
          if (!started) {
            started = true;
            performance.mark('studio-room-build-start');
          }
          const deadline = performance.now() + 12;
          do {
            const step = steps.next();
            buildStepsCompleted++;
            if (!step.done) continue;
            const model = step.value;
            complete = true;
            performance.mark('studio-room-built');
            firstFrame.windowSlats.value = model.slats;
            setAssembly({ model, assets, frontReady });
            return;
          } while (performance.now() < deadline);
          if (startup.progressivePrewarm) {
            const ratio = Math.min(1, buildStepsCompleted / estimatedBuildSteps);
            reportProgress.current(0.08 + ratio * 0.12, 'Building desk scene...');
          }
          frame = requestAnimationFrame(advance);
        } catch (error) {
          setFailure({ error });
        }
      }

      frame = requestAnimationFrame(advance);
    };

    if (hasParts('studio')) {
      buildNow();
    } else {
      void loadParts('studio').then(buildNow, (error) => {
        if (!cancelled) setFailure({ error });
      });
    }

    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      if (!complete) firstFrame.dispose();
    };
  }, [assetWorkerLimit, firstFrame, gl, ktx2WorkerLimit, startup]);

  useLayoutEffect(() => {
    if (!startup.options.preloadInspection || !assembly) return;
    performance.mark('studio-inspection-preload-start');
    readiness.current = Promise.allSettled([
      assembly.frontReady(),
      assembly.model.prepareRear(),
    ]).then(() => {
      performance.mark('studio-inspection-preload-end');
    });
    return () => {
      readiness.current = null;
    };
  }, [assembly, startup.options.preloadInspection]);

  function showRoom() {
    const pending = readiness.current;
    if (!pending) {
      props.onReady();
      return;
    }
    void pending.then(() => {
      if (readiness.current === pending) props.onReady();
    });
  }

  if (failure) throw failure.error;
  if (!assembly) return null;
  return (
    <>
      <CameraRig
        {...props}
        {...assembly}
        nativeLow={nativeLow}
        earlyRear={startup.earlyRear}
        fullPrewarm={startup.fullPrewarm}
        progressivePrewarm={startup.progressivePrewarm}
        firstFrame={firstFrame}
      />
      <Finish
        firstFrame={firstFrame}
        progressiveStartup={startup.progressive}
        night={props.environment.night}
        onInteractive={showRoom}
        look={props.environment.roomLook}
        roomVisible={props.roomVisible}
        firstPicture={props.firstPicture}
        detailRevision={props.detailRevision}
        interacting={props.interacting}
        cssGrade={props.cssGrade}
        fullPrewarm={startup.fullPrewarm}
        progressivePrewarm={startup.progressivePrewarm}
        earlyPrewarmReady={props.earlyPrewarmReady}
        assetsReady={props.assetsReady}
        forceAllZones={props.forceAllZones}
        forcedZonesRef={props.forcedZonesRef}
        prewarmScheduler={props.prewarmScheduler}
        zoneGateHandlers={props.zoneGateHandlers}
        pendingBgTextures={props.pendingBgTextures}
        pendingScanSubtrees={props.pendingScanSubtrees}
        zoneCuller={assembly.model.zoneCuller}
        onPrewarmProgress={props.onProgress}
        workbench={assembly.model.workbench}
        setLowScale={setLowScale}
        nativeLow={nativeLow}
        simpleLow={startup.simpleLow}
        roomMode={props.mode === 'room'}
        screen={props.screen}
        enabled={props.environment.quality === 'high'}
        paused={props.paused}
        idleFpsCap={props.platform.rendering.idleFpsCap}
        maxDpr={props.platform.rendering.maxDpr}
      />
    </>
  );
}

export default function StudioView(props: Props) {
  const mapMarker = useRef<SVGGElement>(null);
  const phonePanel = useRef<HTMLDivElement>(null);
  const preparedReflection = useRef<PreparedReflection | null>(null);
  const [phoneHeld, setPhoneHeld] = useState(false);
  const firstPicture = useRef<FirstPicture>('loading');
  const [nativeLow] = useState(
    () => new URLSearchParams(location.search).get('studio-low') === 'native',
  );
  const [gradeMode] = useState(() => {
    const query = new URLSearchParams(location.search);
    return {
      legacyOutput: query.get('studio-output') === 'legacy',
      legacyGtao: query.get('studio-gtao') === 'legacy',
    };
  });
  const cssGrade =
    !gradeMode.legacyOutput && !(gradeMode.legacyGtao && props.environment.quality === 'high');
  const cssFilterEnabled = cssGrade && props.platform.rendering.cssFilterGrade;
  const maxDpr = props.platform.rendering.maxDpr;
  const [initialFov] = useState(() => {
    const aspect =
      typeof window !== 'undefined' && window.innerHeight > 0
        ? window.innerWidth / window.innerHeight
        : 1;
    return resolveEffectiveFov(roomFov, aspect, props.platform.interaction.adaptivePortraitFov);
  });
  const detailRevision = useRef(0);
  const interacting = useRef(false);
  const earlyPrewarmReady = useRef(false);
  const assetsReady = useRef(false);
  const forceAllZones = useRef(false);
  const forcedZonesRef = useRef<StudioZone[]>([]);
  const prewarmScheduler = useRef<ProgressivePrewarmScheduler | null>(null);
  const zoneGateHandlers = useRef<ZoneGateHandlers | null>(null);
  const pendingBgTextures = useRef<T.Texture[]>([]);
  const pendingScanSubtrees = useRef<T.Object3D[]>([]);
  const [lowScale, setLowScale] = useState(() =>
    props.platform.formFactor === 'mobile'
      ? props.initialLowScale < 1
        ? props.initialLowScale
        : Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, maxDpr)
      : props.initialLowScale,
  );
  useLayoutEffect(() => {
    if (props.roomVisible) performance.mark('studio-input-ready');
  }, [props.roomVisible]);
  useEffect(
    () => () => {
      preparedReflection.current?.generator.dispose();
      preparedReflection.current = null;
    },
    [],
  );
  const canvasDpr: number | [number, number] =
    props.environment.quality === 'high'
      ? [Math.min(1, maxDpr), Math.min(1.5, maxDpr)]
      : nativeLow
        ? Math.min(window.devicePixelRatio, maxDpr)
        : Math.min(lowScale, maxDpr);
  return (
    <>
      <Canvas
        className="studio-canvas"
        style={
          cssFilterEnabled ? { filter: roomLookFilter(props.environment.roomLook) } : undefined
        }
        shadows={props.environment.quality === 'high' && props.platform.rendering.shadows}
        dpr={canvasDpr}
        camera={{
          fov: initialFov,
          near: 0.028,
          far: waterfrontFarClip,
          position: [eye.x, eye.y, eye.defaultZ],
        }}
        gl={{
          antialias:
            props.platform.formFactor === 'mobile'
              ? props.platform.rendering.antialias
              : props.environment.quality === 'high' && props.platform.rendering.antialias,
          powerPreference: 'high-performance',
          alpha: false,
        }}
        onCreated={({ gl }) => {
          configureAssetWorkers({ maxWorkers: props.platform.formFactor === 'mobile' ? 1 : 2 });
          warmAssetWorkers();
          initStudioKtx2(gl, { workerLimit: props.platform.rendering.ktx2WorkerLimit });
          gl.debug.checkShaderErrors = import.meta.env.DEV;
          gl.toneMapping = T.ACESFilmicToneMapping;
          gl.toneMappingExposure = 1.04;
          if (
            nativeLow &&
            props.environment.quality === 'low' &&
            new URLSearchParams(location.search).get('studio-pmrem-stage') === 'on-created'
          ) {
            preparedReflection.current?.generator.dispose();
            const generator = prelinkPreviewReflection(gl);
            preparedReflection.current = generator ? { renderer: gl, generator } : null;
          }
        }}
      >
        <StudioRoom
          {...props}
          mapMarker={mapMarker}
          firstPicture={firstPicture}
          detailRevision={detailRevision}
          interacting={interacting}
          earlyPrewarmReady={earlyPrewarmReady}
          assetsReady={assetsReady}
          forceAllZones={forceAllZones}
          forcedZonesRef={forcedZonesRef}
          prewarmScheduler={prewarmScheduler}
          zoneGateHandlers={zoneGateHandlers}
          pendingBgTextures={pendingBgTextures}
          pendingScanSubtrees={pendingScanSubtrees}
          preparedReflection={preparedReflection}
          phonePanel={phonePanel}
          setPhoneHeld={setPhoneHeld}
          setLowScale={setLowScale}
          nativeLow={nativeLow}
          cssGrade={cssGrade}
        />
      </Canvas>
      {phoneHeld && (
        <PhoneHome
          panelRef={phonePanel}
          environment={props.environment}
          onToggle={props.onToggleHomeLight}
          presentation={props.platform.interaction.phoneHomeMode}
          onClose={() => props.controls.current?.exit()}
        />
      )}
      {props.roomVisible && props.mode !== 'computer' && (
        <Minimap
          marker={mapMarker}
          label={local(props.environment.locale, 'Studio minimap', '工作室小地图')}
        />
      )}
    </>
  );
}
