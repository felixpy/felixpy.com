import { graphicsDevice, type GraphicsTier } from './graphics-device';
import { isMobileDevice } from './mobile-device';

export type StudioFormFactor = 'desktop' | 'mobile';

export interface StudioPlatformProfile {
  formFactor: StudioFormFactor;
  rendering: {
    tier: GraphicsTier;
    defaultQuality: 'high' | 'low';
    maxDpr: number;
    antialias: boolean;
    shadows: boolean;
    cssFilterGrade: boolean;
    ktx2WorkerLimit: number;
    heroLruCapacity: number;
    preloadAllWindowCities: boolean;
    idleFpsCap: number | null;
  };
  interaction: {
    computerSurface: 'desktop-os' | 'mobile-profile';
    phoneHomeMode: 'projected' | 'sheet';
    showKeyboardHints: boolean;
    enableHoverPick: boolean;
    enablePinchZoom: boolean;
    adaptivePortraitFov: boolean;
  };
}

function defaultDesktopKtx2WorkerLimit(nav?: Pick<Navigator, 'hardwareConcurrency'>): number {
  const cores = nav?.hardwareConcurrency || 2;
  return Math.min(8, Math.max(2, cores - 2));
}

export function resolveStudioFormFactor(options?: {
  navigator?: Navigator;
  search?: string;
}): StudioFormFactor {
  const rawSearch = options?.search ?? (typeof location !== 'undefined' ? location.search : '');
  const override = new URLSearchParams(rawSearch).get('studio-platform');
  if (override === 'mobile' || override === 'desktop') return override;
  const nav = options?.navigator ?? (typeof navigator !== 'undefined' ? navigator : undefined);
  return nav && isMobileDevice(nav) ? 'mobile' : 'desktop';
}

export function resolveStudioPlatformProfile(options?: {
  navigator?: Navigator;
  search?: string;
  graphics?: ReturnType<typeof graphicsDevice>;
}): StudioPlatformProfile {
  const nav = options?.navigator ?? (typeof navigator !== 'undefined' ? navigator : undefined);
  const formFactor = resolveStudioFormFactor({ navigator: nav, search: options?.search });
  const mobile = formFactor === 'mobile';
  const graphics = options?.graphics ?? graphicsDevice(mobile);

  if (mobile) {
    const tier: GraphicsTier = graphics.tier === 'balanced' ? 'balanced' : 'high';
    const highMobile = tier === 'high';
    return {
      formFactor: 'mobile',
      rendering: {
        tier,
        defaultQuality: 'low',
        maxDpr: highMobile ? 2 : 1.5,
        antialias: highMobile,
        shadows: false,
        cssFilterGrade: false,
        ktx2WorkerLimit: 2,
        heroLruCapacity: 1,
        preloadAllWindowCities: false,
        idleFpsCap: 30,
      },
      interaction: {
        computerSurface: 'mobile-profile',
        phoneHomeMode: 'sheet',
        showKeyboardHints: false,
        enableHoverPick: false,
        enablePinchZoom: true,
        adaptivePortraitFov: true,
      },
    };
  }

  const tier = graphics.tier;
  return {
    formFactor: 'desktop',
    rendering: {
      tier,
      defaultQuality: tier === 'balanced' ? 'low' : 'high',
      maxDpr: tier === 'balanced' ? 1 : 1.5,
      antialias: true,
      shadows: true,
      cssFilterGrade: true,
      ktx2WorkerLimit: defaultDesktopKtx2WorkerLimit(nav),
      heroLruCapacity: 5,
      preloadAllWindowCities: true,
      idleFpsCap: null,
    },
    interaction: {
      computerSurface: 'desktop-os',
      phoneHomeMode: 'projected',
      showKeyboardHints: true,
      enableHoverPick: true,
      enablePinchZoom: false,
      adaptivePortraitFov: false,
    },
  };
}
