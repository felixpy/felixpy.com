import * as T from 'three';
import type { Environment, TimeOfDay } from '../app/environment';

export interface WindowAtmosphere {
  /** Unit direction toward the sun in studio world space (-X = out window, +Y = up, -Z = right along skyline) */
  sunDir: T.Vector3;
  /** Direct sunlight color for exterior facades, clouds, water glitter, and interior windowLight */
  sunColor: T.Color;
  /** Exterior direct sunlight strength */
  sunIntensity: number;
  /** Sky zenith color */
  skyZenith: T.Color;
  /** Sky horizon color */
  skyHorizon: T.Color;
  /** Sun-side horizon scatter glow */
  sunGlow: T.Color;
  /** Atmospheric aerial perspective haze color */
  hazeColor: T.Color;
  /** Ambient hemisphere sky color for shadow-facing building facades */
  skyAmbient: T.Color;
  /** Ground / river bounce fill color for downward-facing normals */
  groundBounce: T.Color;
  /** 0 = daytime albedo only, 1 = full night illuminated city windows */
  nightMix: number;
  /** 0 = dark night water, 1 = sunlit water */
  daylightFactor: number;
  /** Indoor directional sun position for windowLight shadow frustum & Venetian blind projection */
  indoorSunPosition: T.Vector3;
  /** Indoor directional sun target */
  indoorSunTarget: T.Vector3;
  /** Indoor directional light intensity when clear */
  indoorSunIntensity: number;
  /** Indoor window aperture fill color */
  apertureColor: T.Color;
  /** Indoor window aperture base intensity (before blind occlusion) */
  apertureIntensity: number;
  /** Indoor hemisphere light base intensity */
  hemisphereIntensity: number;
  /** Sky clear / glass backdrop tint */
  glassBackdrop: T.Color;
  /** Cloud lit tint */
  cloudLit: T.Color;
  /** Cloud shadow tint */
  cloudShadow: T.Color;
}

interface AtmosphereDef {
  sunAzimuthDeg: number; // 0 = straight out window (-X), positive = right (-Z), negative = left (+Z)
  sunElevationDeg: number;
  sunColor: string;
  sunIntensity: number;
  skyZenith: string;
  skyHorizon: string;
  sunGlow: string;
  hazeColor: string;
  skyAmbient: string;
  groundBounce: string;
  nightMix: number;
  daylightFactor: number;
  indoorSunPos: [number, number, number];
  indoorSunTarget: [number, number, number];
  indoorSunIntensity: number;
  apertureColor: string;
  apertureIntensity: number;
  hemisphereIntensity: number;
  glassBackdrop: string;
  cloudLit: string;
  cloudShadow: string;
}

const PRESETS: Record<TimeOfDay, AtmosphereDef> = {
  dawn: {
    sunAzimuthDeg: -26,
    sunElevationDeg: 11.5,
    sunColor: '#ffcb9a',
    sunIntensity: 1.7,
    skyZenith: '#1a3b73',
    skyHorizon: '#f8b992',
    sunGlow: '#ffd8a8',
    hazeColor: '#d9b5a6',
    skyAmbient: '#8db4e0',
    groundBounce: '#6c6266',
    nightMix: 0.22,
    daylightFactor: 0.68,
    indoorSunPos: [-3.9, 2.02, 2.15],
    indoorSunTarget: [0.55, 0.92, -0.45],
    indoorSunIntensity: 3.6,
    apertureColor: '#dfccc9',
    apertureIntensity: 3.2,
    hemisphereIntensity: 0.16,
    glassBackdrop: '#899bb4',
    cloudLit: '#ffe0c2',
    cloudShadow: '#5e769e',
  },
  day: {
    sunAzimuthDeg: -22,
    sunElevationDeg: 44,
    sunColor: '#fff9ef',
    sunIntensity: 1.85,
    skyZenith: '#165cc4',
    skyHorizon: '#a4d8fc',
    sunGlow: '#fff7e6',
    hazeColor: '#b8dcf7',
    skyAmbient: '#a0cbf0',
    groundBounce: '#7c8d9c',
    nightMix: 0.0,
    daylightFactor: 1.0,
    indoorSunPos: [-3.4, 2.93, 1.86],
    indoorSunTarget: [0.4, 1.08, -0.33],
    indoorSunIntensity: 6.1,
    apertureColor: '#d8e8f2',
    apertureIntensity: 5.6,
    hemisphereIntensity: 0.25,
    glassBackdrop: '#a5bfce',
    cloudLit: '#ffffff',
    cloudShadow: '#93b2d4',
  },
  dusk: {
    sunAzimuthDeg: 28,
    sunElevationDeg: 8.5,
    sunColor: '#ff9044',
    sunIntensity: 1.95,
    skyZenith: '#152759',
    skyHorizon: '#f57e42',
    sunGlow: '#ffb45c',
    hazeColor: '#c77c64',
    skyAmbient: '#667eb5',
    groundBounce: '#5c4743',
    nightMix: 0.48,
    daylightFactor: 0.48,
    indoorSunPos: [-4.1, 1.88, -1.65],
    indoorSunTarget: [0.55, 0.96, 1.1],
    indoorSunIntensity: 4.1,
    apertureColor: '#eba97f',
    apertureIntensity: 2.6,
    hemisphereIntensity: 0.13,
    glassBackdrop: '#6d5e72',
    cloudLit: '#ffb570',
    cloudShadow: '#424c78',
  },
  night: {
    sunAzimuthDeg: 18,
    sunElevationDeg: 24,
    sunColor: '#88b3eb',
    sunIntensity: 0.18,
    skyZenith: '#050d1c',
    skyHorizon: '#162b4d',
    sunGlow: '#243e69',
    hazeColor: '#13243d',
    skyAmbient: '#2d4770',
    groundBounce: '#182436',
    nightMix: 1.0,
    daylightFactor: 0.0,
    indoorSunPos: [-3.4, 2.93, 1.86],
    indoorSunTarget: [0.4, 1.08, -0.33],
    indoorSunIntensity: 0.0,
    apertureColor: '#88b7e9',
    apertureIntensity: 0.55,
    hemisphereIntensity: 0.045,
    glassBackdrop: '#132947',
    cloudLit: '#3d567a',
    cloudShadow: '#0f1a2e',
  },
};

function directionFromAngles(azimuthDeg: number, elevationDeg: number, out: T.Vector3) {
  const az = T.MathUtils.degToRad(azimuthDeg);
  const el = T.MathUtils.degToRad(elevationDeg);
  const cosEl = Math.cos(el);
  // Out window is -X, right along skyline is -Z, up is +Y
  return out.set(-Math.cos(az) * cosEl, Math.sin(el), -Math.sin(az) * cosEl).normalize();
}

export function createAtmosphereState(): WindowAtmosphere {
  return {
    sunDir: new T.Vector3(-0.7, 0.5, 0.3).normalize(),
    sunColor: new T.Color('#ffffff'),
    sunIntensity: 1,
    skyZenith: new T.Color('#2b6cb5'),
    skyHorizon: new T.Color('#b9d9ee'),
    sunGlow: new T.Color('#fff4df'),
    hazeColor: new T.Color('#bcd1e0'),
    skyAmbient: new T.Color('#9fc0dd'),
    groundBounce: new T.Color('#78848c'),
    nightMix: 0,
    daylightFactor: 1,
    indoorSunPosition: new T.Vector3(-3.4, 2.93, 1.86),
    indoorSunTarget: new T.Vector3(0.4, 1.08, -0.33),
    indoorSunIntensity: 6.1,
    apertureColor: new T.Color('#d5e4eb'),
    apertureIntensity: 5.6,
    hemisphereIntensity: 0.25,
    glassBackdrop: new T.Color('#a5bfce'),
    cloudLit: new T.Color('#ffffff'),
    cloudShadow: new T.Color('#8ea5bd'),
  };
}

const scratchDir = new T.Vector3();
const scratchColor = new T.Color();
const overcastColor = new T.Color();

export function resolveTimeOfDay(env: Pick<Environment, 'timeOfDay' | 'night'>): TimeOfDay {
  return env.timeOfDay ?? (env.night ? 'night' : 'day');
}

export function updateAtmosphere(
  state: WindowAtmosphere,
  env: Pick<Environment, 'timeOfDay' | 'night' | 'weather' | 'season'>,
  ease: number,
) {
  const phase = resolveTimeOfDay(env);
  const def = PRESETS[phase];
  const weatherMute =
    env.weather === '晴' ? 0 : env.weather === '阴' ? 0.34 : env.weather === '雪' ? 0.38 : 0.46;

  directionFromAngles(def.sunAzimuthDeg, def.sunElevationDeg, scratchDir);
  state.sunDir.lerp(scratchDir, ease).normalize();

  scratchColor.set(def.sunColor);
  if (weatherMute > 0) {
    overcastColor.set(phase === 'night' ? '#6c88b0' : '#dceafa');
    scratchColor.lerp(overcastColor, weatherMute * 0.55);
  }
  state.sunColor.lerp(scratchColor, ease);

  // Keep subtle directional sky-break key light even in overcast/snow/rain so buildings never go flat
  const targetSunIntensity = def.sunIntensity * (1 - weatherMute * 0.48);
  state.sunIntensity = T.MathUtils.lerp(state.sunIntensity, targetSunIntensity, ease);

  const mutePalette = (hex: string, cloudyHex: string, factor: number) => {
    scratchColor.set(hex);
    if (weatherMute > 0) {
      overcastColor.set(cloudyHex);
      scratchColor.lerp(overcastColor, weatherMute * factor);
    }
    if (env.season === '冬' && phase !== 'night') {
      overcastColor.set('#bcd2ea');
      scratchColor.lerp(overcastColor, 0.06);
    }
    return scratchColor;
  };

  // Crisp, clean silver-azure overcast tones instead of muddy smog grey
  const cloudySky = phase === 'night' ? '#102038' : phase === 'dusk' ? '#565c7a' : '#7ea2c9';
  const cloudyHorizon = phase === 'night' ? '#1b304d' : phase === 'dusk' ? '#9c7d78' : '#c6dbf0';

  state.skyZenith.lerp(mutePalette(def.skyZenith, cloudySky, 0.72), ease);
  state.skyHorizon.lerp(mutePalette(def.skyHorizon, cloudyHorizon, 0.65), ease);
  state.sunGlow.lerp(mutePalette(def.sunGlow, cloudyHorizon, 0.68), ease);
  state.hazeColor.lerp(mutePalette(def.hazeColor, cloudyHorizon, 0.62), ease);
  state.skyAmbient.lerp(mutePalette(def.skyAmbient, cloudyHorizon, 0.45), ease);
  state.groundBounce.lerp(scratchColor.set(def.groundBounce), ease);
  state.cloudLit.lerp(mutePalette(def.cloudLit, '#eaf3fc', 0.52), ease);
  state.cloudShadow.lerp(mutePalette(def.cloudShadow, cloudySky, 0.55), ease);

  state.nightMix = T.MathUtils.lerp(state.nightMix, def.nightMix, ease);
  state.daylightFactor = T.MathUtils.lerp(state.daylightFactor, def.daylightFactor, ease);

  state.indoorSunPosition.lerp(scratchDir.set(...def.indoorSunPos), ease);
  state.indoorSunTarget.lerp(scratchDir.set(...def.indoorSunTarget), ease);
  state.indoorSunIntensity = T.MathUtils.lerp(
    state.indoorSunIntensity,
    env.weather === '晴' ? def.indoorSunIntensity : 0,
    ease,
  );
  state.apertureColor.lerp(mutePalette(def.apertureColor, cloudyHorizon, 0.5), ease);
  const apertureWeatherScale =
    phase === 'night' ? 1 : env.weather === '晴' ? 1 : env.weather === '雨' ? 0.64 : 0.84;
  state.apertureIntensity = T.MathUtils.lerp(
    state.apertureIntensity,
    def.apertureIntensity * apertureWeatherScale,
    ease,
  );
  state.hemisphereIntensity = T.MathUtils.lerp(
    state.hemisphereIntensity,
    def.hemisphereIntensity,
    ease,
  );
  state.glassBackdrop.lerp(mutePalette(def.glassBackdrop, cloudySky, 0.65), ease);
}
