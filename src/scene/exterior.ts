import * as T from 'three';
import { defaultStudioLoadingManager } from './asset-loading';
import { loadStudioTexture } from './ktx2-loader';
import type { Environment } from '../app/environment';
import { group, mesh } from './geometry';
import type { buildRainGlass } from './rain-glass';
import { bankSlope, panoramaMeshName, panoramaPoint } from './window-depth';
import { windowMpiMaterial } from './window-mpi';
import { createAtmosphereState, updateAtmosphere } from './window-time';
import { windowCities, type RiverExposure, type WindowCity } from '../content/window-scenes';
import mpiBoundsRaw from '../content/window-mpi-bounds.json' with { type: 'json' };
import { riverFerry, type FerryWarmup } from './river-ferry';
import { roomExteriorScissor } from './room-exterior-scissor';

interface CityMpiBounds {
  fg: [number, number];
  mid: [number, number];
  far: [number, number];
  waterV: number;
  vesselAspect: number;
}

const CITY_SLUG: Record<WindowCity, 'shanghai' | 'new-york'> = {
  上海: 'shanghai',
  纽约: 'new-york',
};

const CITY_DEPTHS: Record<'shanghai' | 'new-york', [number, number, number]> = {
  shanghai: [440, 880, 1650],
  'new-york': [520, 960, 1450],
};

const CITY_VESSEL_LENGTH: Record<'shanghai' | 'new-york', number> = {
  shanghai: 68,
  'new-york': 48,
};

const FALLBACK_BOUNDS: Record<'shanghai' | 'new-york', CityMpiBounds> = {
  shanghai: {
    fg: [0.088, 0.906],
    mid: [0.092, 0.727],
    far: [0.102, 0.243],
    waterV: 0.102,
    vesselAspect: 3.88,
  },
  'new-york': {
    fg: [0.135, 0.75],
    mid: [0.135, 0.85],
    far: [0.135, 0.85],
    waterV: 0.141,
    vesselAspect: 3.5,
  },
};

function boundsFor(slug: 'shanghai' | 'new-york'): CityMpiBounds {
  const table = mpiBoundsRaw as Partial<Record<'shanghai' | 'new-york', CityMpiBounds>>;
  return table[slug] ?? FALLBACK_BOUNDS[slug];
}

export function panoramaGeometry() {
  const columns = 64,
    rows = 28;
  const positions: number[] = [],
    indices: number[] = [];
  const vertex = new T.Vector3();
  for (let row = 0; row <= rows; row++) {
    for (let column = 0; column <= columns; column++) {
      panoramaPoint(column / columns, row / rows, 53, vertex);
      positions.push(vertex.x, vertex.y, vertex.z);
      if (row && column) {
        const index = row * (columns + 1) + column,
          prior = index - columns - 1;
        indices.push(prior - 1, index - 1, prior, index - 1, index, prior);
      }
    }
  }
  return new T.BufferGeometry()
    .setAttribute('position', new T.Float32BufferAttribute(positions, 3))
    .setIndex(indices);
}

interface MpiCityPack {
  city: WindowCity;
  slug: 'shanghai' | 'new-york';
  scene: RiverExposure;
  bounds: CityMpiBounds;
  fgDay: T.Texture;
  fgNight: T.Texture;
  fgNormal: T.Texture;
  midDay: T.Texture;
  midNight: T.Texture;
  midNormal: T.Texture;
  farDay: T.Texture;
  farNight: T.Texture;
  calibration: T.Vector4;
  depths: T.Vector3;
  waterlineV: number;
  flow: T.Vector3;
  ready: Promise<void>;
}

export function buildExterior(
  root: T.Group,
  loader: T.TextureLoader,
  glass: ReturnType<typeof buildRainGlass>,
  initial: Environment,
  warmWaterfront?: (material: T.ShaderMaterial) => void,
  deferWaterMotion = false,
  windowOnlyWater = false,
) {
  const keepStaticMaterial = deferWaterMotion && windowOnlyWater;
  const world = group(root, 'Outdoor volume');
  world.add(glass.highlights);

  const hiResLoader = new T.TextureLoader(defaultStudioLoadingManager);
  let activeRenderer: T.WebGLRenderer | undefined;

  function initReadyTexture(texture: T.Texture) {
    if (!activeRenderer) return;
    const typed = texture as T.Texture & { isCompressedTexture?: boolean };
    if (typed.isCompressedTexture) {
      if (Array.isArray(texture.mipmaps) && texture.mipmaps.length > 0) {
        activeRenderer.initTexture(texture);
      }
      return;
    }
    if (texture.image) activeRenderer.initTexture(texture);
  }

  function loadTracked(
    targetLoader: T.TextureLoader,
    url: string,
    srgb: boolean,
    anisotropy: number,
  ): { texture: T.Texture; ready: Promise<void> } {
    let done!: () => void;
    const ready = new Promise<void>((resolve) => {
      done = resolve;
    });
    const texture = loadStudioTexture(targetLoader, url, {
      srgb,
      anisotropy,
      onLoad: (loaded) => {
        initReadyTexture(loaded);
        done();
      },
      onError: () => done(),
    });
    return { texture, ready };
  }

  const cityPacks = new Map<WindowCity, MpiCityPack>();

  function loadCityPack(city: WindowCity, packLoader = loader): MpiCityPack {
    const existing = cityPacks.get(city);
    if (existing) return existing;

    const slug = CITY_SLUG[city];
    const scene = windowCities[city].overcast as RiverExposure;
    const bounds = boundsFor(slug);
    const prefix = `/media/panoramas/mpi/${slug}`;

    const fgDay = loadTracked(packLoader, `${prefix}-fg-day.webp`, true, 16);
    const fgNight = loadTracked(packLoader, `${prefix}-fg-night.webp`, true, 16);
    const fgNormal = loadTracked(packLoader, `${prefix}-fg-normal.webp`, false, 8);
    const midDay = loadTracked(packLoader, `${prefix}-mid-day.webp`, true, 16);
    const midNight = loadTracked(packLoader, `${prefix}-mid-night.webp`, true, 16);
    const midNormal = loadTracked(packLoader, `${prefix}-mid-normal.webp`, false, 8);
    const farDay = loadTracked(packLoader, `${prefix}-far-day.webp`, true, 16);
    const farNight = loadTracked(packLoader, `${prefix}-far-night.webp`, true, 16);

    const fy = scene.focal * scene.aspect;
    const bank = scene.shoreline[4];
    const pack: MpiCityPack = {
      city,
      slug,
      scene,
      bounds,
      fgDay: fgDay.texture,
      fgNight: fgNight.texture,
      fgNormal: fgNormal.texture,
      midDay: midDay.texture,
      midNight: midNight.texture,
      midNormal: midNormal.texture,
      farDay: farDay.texture,
      farNight: farNight.texture,
      calibration: new T.Vector4(scene.center, bank + bankSlope * fy, scene.focal, fy),
      depths: new T.Vector3(...CITY_DEPTHS[slug]),
      waterlineV: bank,
      flow: new T.Vector3(...scene.flow, scene.waveScale),
      ready: Promise.all([
        fgDay.ready,
        fgNight.ready,
        fgNormal.ready,
        midDay.ready,
        midNight.ready,
        midNormal.ready,
        farDay.ready,
        farNight.ready,
      ]).then(() => {}),
    };
    cityPacks.set(city, pack);
    return pack;
  }

  function preloadExposures(renderer?: T.WebGLRenderer, _hiRes = false): Promise<void> {
    if (renderer) activeRenderer = renderer;
    const tasks: Promise<void>[] = [];
    for (const city of Object.keys(windowCities) as WindowCity[]) {
      const pack = loadCityPack(city, hiResLoader);
      tasks.push(pack.ready);
      for (const tex of [
        pack.fgDay,
        pack.fgNight,
        pack.fgNormal,
        pack.midDay,
        pack.midNight,
        pack.midNormal,
        pack.farDay,
        pack.farNight,
      ]) {
        initReadyTexture(tex);
      }
    }
    return Promise.allSettled(tasks).then(() => {});
  }

  const { material, uniforms, createMaterial } = windowMpiMaterial(
    glass,
    !deferWaterMotion,
    deferWaterMotion,
  );
  warmWaterfront?.(material);

  const motionLoader = deferWaterMotion ? new T.TextureLoader(defaultStudioLoadingManager) : loader;
  let ferry: ReturnType<typeof riverFerry> | undefined;
  let waterReady: Promise<boolean> | undefined;

  function waterResources() {
    waterReady ??= new Promise<boolean>((resolve) => {
      const slopes = loadStudioTexture(motionLoader, '/media/panoramas/river-slopes.webp', {
        srgb: false,
        wrap: T.RepeatWrapping,
        anisotropy: 8,
        onLoad: () => resolve(true),
        onError: () => resolve(false),
      });
      uniforms.waterSlopes.value = slopes;
    });
    return waterReady;
  }

  function vesselResources() {
    if (ferry) return;
    const warmup = motionRequest?.ferry ? () => motionRequest?.ferry : undefined;
    ferry = riverFerry(world, motionLoader, warmup);
  }

  const plate = mesh(world, panoramaGeometry(), material);
  plate.name = panoramaMeshName;
  plate.castShadow = plate.receiveShadow = false;

  const query = typeof location === 'undefined' ? undefined : new URLSearchParams(location.search);
  if (query?.get('studio-window-clip') !== 'off' && !query?.has('review')) {
    const project = roomExteriorScissor();
    const identity = new T.Matrix4();
    const size = new T.Vector2();
    const viewport = new T.Vector4();
    const clip = new T.Vector4();
    const previous = new T.Vector4();
    let clipped: T.WebGLRenderer | undefined;
    const restore = (renderer: T.WebGLRenderer) => {
      if (renderer !== clipped) return;
      renderer.setScissor(previous);
      renderer.setScissorTest(false);
      clipped = undefined;
    };
    plate.onBeforeRender = (renderer, scene, camera) => {
      restore(renderer);
      if (
        scene.overrideMaterial ||
        renderer.getRenderTarget() ||
        renderer.getScissorTest() ||
        renderer.xr.isPresenting ||
        !root.matrixWorld.equals(identity)
      )
        return;
      renderer.getSize(size);
      renderer.getViewport(viewport);
      if (viewport.x !== 0 || viewport.y !== 0 || viewport.z !== size.x || viewport.w !== size.y)
        return;
      if (!project(camera, size.x, size.y, clip) || (clip.z === size.x && clip.w === size.y))
        return;
      renderer.getScissor(previous);
      clipped = renderer;
      renderer.setScissor(clip);
      renderer.setScissorTest(true);
    };
    plate.onAfterRender = restore;
  }

  const atmosphere = createAtmosphereState();
  updateAtmosphere(atmosphere, initial, 1);

  const grade = new T.Color('#ffffff');
  let activePack = loadCityPack(initial.city);
  let targetPack = activePack;
  let cityFade = 1;
  let cloudTime = 0;
  let riverTime = 0;

  type MotionRequest = {
    warm: (material: T.ShaderMaterial) => Promise<boolean>;
    signal: AbortSignal;
    ferry?: FerryWarmup;
  };
  let movingMaterial = deferWaterMotion ? undefined : material;
  let motionRequest: MotionRequest | undefined;
  let attemptedMotion: MotionRequest | undefined;

  function prepareWaterMotion(
    warm: MotionRequest['warm'],
    signal: AbortSignal,
    warmFerry?: FerryWarmup['warm'],
  ) {
    if ((!movingMaterial || warmFerry) && !signal.aborted)
      motionRequest = { warm, signal, ferry: warmFerry ? { warm: warmFerry, signal } : undefined };
  }

  function startWaterMotion() {
    const request = motionRequest;
    if (!request || request.signal.aborted || attemptedMotion === request) return;
    attemptedMotion = request;
    const moving = createMaterial(true);
    performance.mark('studio-water-motion-start');
    void waterResources()
      .then((loaded) => (loaded && !request.signal.aborted ? request.warm(moving) : false))
      .catch(() => false)
      .then((ready) => {
        if (!ready || motionRequest !== request || request.signal.aborted) {
          moving.dispose();
          return;
        }
        movingMaterial = moving;
        if (!keepStaticMaterial) {
          plate.material = moving;
          material.dispose();
        }
        performance.mark('studio-water-motion-ready');
      });
  }

  if (movingMaterial) {
    void waterResources();
    vesselResources();
  }

  function packTexturesReady(pack: MpiCityPack) {
    return Boolean(
      pack.fgDay.image &&
      pack.fgNight.image &&
      pack.fgNormal.image &&
      pack.midDay.image &&
      pack.midNight.image &&
      pack.midNormal.image &&
      pack.farDay.image &&
      pack.farNight.image,
    );
  }

  return {
    world,
    prepareWaterMotion: deferWaterMotion ? prepareWaterMotion : undefined,
    preloadExposures,
    update(env: Environment, delta: number, closeWindow = false) {
      const windowOnly = keepStaticMaterial && env.quality === 'low';
      const visibleMotion =
        windowOnly && (!closeWindow || env.reducedMotion) ? undefined : movingMaterial;
      if (keepStaticMaterial) plate.material = visibleMotion ?? material;
      if (!env.reducedMotion) cloudTime += delta;
      if (!env.reducedMotion && visibleMotion) riverTime += delta;

      const desired = loadCityPack(env.city);
      if (desired !== targetPack) {
        targetPack = desired;
      }

      if (activePack !== targetPack) {
        if (env.reducedMotion && packTexturesReady(targetPack)) {
          activePack = targetPack;
          cityFade = 1;
        } else {
          cityFade = Math.max(0.12, cityFade - delta * 4.2);
          if (cityFade <= 0.14 && packTexturesReady(targetPack)) {
            activePack = targetPack;
          }
        }
      } else {
        cityFade = Math.min(1, cityFade + (env.reducedMotion ? 1 : delta * 4.2));
      }

      plate.visible = packTexturesReady(activePack);

      // Bind active MPI city layers
      uniforms.fgDay.value = activePack.fgDay;
      uniforms.fgNight.value = activePack.fgNight;
      uniforms.fgNormal.value = activePack.fgNormal;
      uniforms.midDay.value = activePack.midDay;
      uniforms.midNight.value = activePack.midNight;
      uniforms.midNormal.value = activePack.midNormal;
      uniforms.farDay.value = activePack.farDay;
      uniforms.farNight.value = activePack.farNight;

      uniforms.calibration.value.copy(activePack.calibration);
      uniforms.fgBounds.value.set(...activePack.bounds.fg);
      uniforms.midBounds.value.set(...activePack.bounds.mid);
      uniforms.farBounds.value.set(...activePack.bounds.far);
      uniforms.layerDepths.value.copy(activePack.depths);
      uniforms.waterlineV.value = activePack.waterlineV;
      uniforms.flow.value.copy(activePack.flow);
      uniforms.cityFade.value = cityFade;

      // Update 4-phase physical atmosphere & clouds
      const ease = env.reducedMotion ? 1 : 1 - Math.exp(-delta * 3.0);
      updateAtmosphere(atmosphere, env, ease);

      uniforms.sunDir.value.copy(atmosphere.sunDir);
      uniforms.sunColor.value.copy(atmosphere.sunColor);
      uniforms.sunIntensity.value = atmosphere.sunIntensity;
      uniforms.skyZenith.value.copy(atmosphere.skyZenith);
      uniforms.skyHorizon.value.copy(atmosphere.skyHorizon);
      uniforms.sunGlow.value.copy(atmosphere.sunGlow);
      uniforms.hazeColor.value.copy(atmosphere.hazeColor);
      uniforms.skyAmbient.value.copy(atmosphere.skyAmbient);
      uniforms.groundBounce.value.copy(atmosphere.groundBounce);
      uniforms.cloudLit.value.copy(atmosphere.cloudLit);
      uniforms.cloudShadow.value.copy(atmosphere.cloudShadow);
      uniforms.nightMix.value = atmosphere.nightMix;
      uniforms.daylightFactor.value = atmosphere.daylightFactor;

      const targetClouds =
        env.weather === '晴'
          ? 0.38
          : env.weather === '阴'
            ? 0.78
            : env.weather === '雪'
              ? 0.86
              : 0.9;
      uniforms.cloudCover.value = T.MathUtils.lerp(uniforms.cloudCover.value, targetClouds, ease);
      uniforms.mist.value = T.MathUtils.lerp(
        uniforms.mist.value,
        env.weather === '晴' ? 0 : env.weather === '阴' ? 0.12 : env.weather === '雪' ? 0.16 : 0.22,
        ease,
      );
      uniforms.windStrength.value = T.MathUtils.lerp(
        uniforms.windStrength.value,
        env.weather === '雨' ? 1.0 : env.weather === '阴' ? 0.65 : 0.45,
        ease,
      );

      uniforms.cloudTime.value = cloudTime;
      uniforms.riverTime.value = riverTime;

      grade.set(
        env.weather === '雨'
          ? '#e8f1fa'
          : env.weather === '雪'
            ? '#f0f6fc'
            : env.weather === '阴'
              ? '#f2f6fa'
              : '#ffffff',
      );
      if (env.season === '冬') grade.multiplyScalar(0.99);
      uniforms.grade.value.lerp(grade, ease);

      if (movingMaterial) {
        void waterResources();
        vesselResources();
      } else if (!env.reducedMotion) {
        startWaterMotion();
      }

      if (ferry) {
        const vesselLength = CITY_VESSEL_LENGTH[activePack.slug];
        const vesselAspect = activePack.bounds.vesselAspect;
        const vesselTextures = ferry.getTextures(activePack.slug, vesselAspect, vesselLength);
        uniforms.vesselDay.value = vesselTextures.day;
        uniforms.vesselNight.value = vesselTextures.night;
        uniforms.vesselDims.value.set(vesselLength, vesselLength / Math.max(vesselAspect, 1));
        uniforms.ferryTrack.value.copy(
          ferry.update(
            activePack.slug,
            vesselAspect,
            vesselLength,
            visibleMotion ? activePack.scene.route : undefined,
            riverTime,
            atmosphere,
            uniforms.mist.value,
            uniforms.grade.value,
            cityFade > 0.7 ? 1 : 0,
          ),
        );
      }
    },
  };
}
