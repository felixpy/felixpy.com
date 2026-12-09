import {
  applyDaylightLighting,
  initialEnvironment,
  isRoomLook,
  isTimeOfDay,
  type Environment,
  type TimeOfDay,
} from './environment';
import { savedPreferences } from './home-lights';
import { localConditions } from './window-conditions';

const storageKey = 'felix-studio-v1';
const reviewMode = new URLSearchParams(location.search).get('review');
export const deterministicReview =
  import.meta.env.DEV && reviewMode !== null && reviewMode !== 'live-weather';
const windowReview = deterministicReview && reviewMode === 'window';

export function loadEnvironment(suggested: Environment['quality']): Environment {
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  try {
    const stored = JSON.parse(
      window.localStorage.getItem(storageKey) ?? '{}',
    ) as Partial<Environment>;
    const automaticQuality = stored.automaticQuality ?? !stored.quality;
    const storedPhase: TimeOfDay =
      isTimeOfDay(stored.timeOfDay) &&
      (typeof stored.night !== 'boolean' || (stored.timeOfDay === 'night') === stored.night)
        ? stored.timeOfDay
        : typeof stored.night === 'boolean'
          ? stored.night
            ? 'night'
            : 'day'
          : initialEnvironment.timeOfDay;
    const base = {
      ...initialEnvironment,
      reducedMotion,
      ...stored,
      timeOfDay: storedPhase,
      night: storedPhase === 'night',
      roomLook: isRoomLook(stored.roomLook) ? stored.roomLook : initialEnvironment.roomLook,
      automaticQuality,
      quality: automaticQuality ? suggested : (stored.quality ?? suggested),
    };
    if (windowReview) {
      const reviewParams = new URLSearchParams(location.search);
      const timeParam = reviewParams.get('time');
      const reviewPhase: TimeOfDay = isTimeOfDay(timeParam)
        ? timeParam
        : timeParam === 'day'
          ? 'day'
          : 'night';
      const cityParam = reviewParams.get('city');
      const weatherParam = reviewParams.get('weather');
      return applyDaylightLighting(
        {
          ...base,
          city: cityParam === '纽约' || cityParam === 'new-york' ? '纽约' : '上海',
          weather:
            weatherParam === '雨' || weatherParam === '阴' || weatherParam === '雪'
              ? weatherParam
              : '晴',
          blinds: reviewParams.get('blinds') === '1',
        },
        reviewPhase,
      );
    }
    return applyDaylightLighting(
      deterministicReview ? base : { ...base, ...localConditions(base.city), weather: '晴' },
    );
  } catch {
    return applyDaylightLighting({
      ...initialEnvironment,
      quality: suggested,
      ...localConditions(initialEnvironment.city),
      weather: '晴',
      reducedMotion,
    });
  }
}

export function saveEnvironment(environment: Environment) {
  if (windowReview) return;
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(savedPreferences(environment)));
  } catch {
    return;
  }
}
