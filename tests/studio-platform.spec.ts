import { expect, test } from '@playwright/test';
import type * as T from 'three';
import { detectGraphicsProfile } from '../src/app/graphics-device';
import { resolveStudioFormFactor, resolveStudioPlatformProfile } from '../src/app/studio-platform';
import { disposeStudioKtx2, getStudioKtx2Loader, initStudioKtx2 } from '../src/scene/ktx2-loader';

function mockWebglContext(renderer: string, maxTextureSize = 16384): WebGL2RenderingContext {
  const UNMASKED_RENDERER_WEBGL = 0x9246;
  const MAX_TEXTURE_SIZE = 0x0d33;
  return {
    MAX_TEXTURE_SIZE,
    getExtension(name: string) {
      return name === 'WEBGL_debug_renderer_info' ? { UNMASKED_RENDERER_WEBGL } : null;
    },
    getParameter(pname: number) {
      if (pname === UNMASKED_RENDERER_WEBGL) return renderer;
      if (pname === MAX_TEXTURE_SIZE) return maxTextureSize;
      return 0;
    },
  } as unknown as WebGL2RenderingContext;
}

function mockNavigator(overrides: {
  userAgent: string;
  maxTouchPoints?: number;
  hardwareConcurrency?: number;
  userAgentData?: { mobile?: boolean; platform?: string };
}): Navigator {
  return {
    userAgent: overrides.userAgent,
    maxTouchPoints: overrides.maxTouchPoints ?? 0,
    hardwareConcurrency: overrides.hardwareConcurrency ?? 8,
    userAgentData: overrides.userAgentData,
  } as unknown as Navigator;
}

const DESKTOP_NAV = mockNavigator({
  userAgent:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36',
  maxTouchPoints: 0,
  hardwareConcurrency: 16,
  userAgentData: { mobile: false, platform: 'Windows' },
});

const IPHONE_NAV = mockNavigator({
  userAgent:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Mobile/15E148 Safari/604.1',
  maxTouchPoints: 5,
  hardwareConcurrency: 6,
});

const IPAD_NAV = mockNavigator({
  userAgent:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Safari/605.1.15',
  maxTouchPoints: 5,
  hardwareConcurrency: 8,
});

const ANDROID_NAV = mockNavigator({
  userAgent:
    'Mozilla/5.0 (Linux; Android 15; Pixel 9 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Mobile Safari/537.36',
  maxTouchPoints: 5,
  hardwareConcurrency: 8,
  userAgentData: { mobile: true, platform: 'Android' },
});

test('detectGraphicsProfile preserves desktop GPU tiers without regressions', () => {
  const rtx = detectGraphicsProfile(
    mockWebglContext('ANGLE (NVIDIA, NVIDIA GeForce RTX 4090 Direct3D11 vs_5_0 ps_5_0, D3D11)'),
  );
  expect(rtx).toMatchObject({
    tier: 'ultra',
    appleSilicon: false,
    integrated: false,
    software: false,
    allowOffscreenGtao: true,
    minScale: 1,
    maxDpr: 2,
  });

  const m3 = detectGraphicsProfile(
    mockWebglContext('ANGLE (Apple, ANGLE Metal Renderer: Apple M3 Pro, Unspecified Version)'),
  );
  expect(m3).toMatchObject({
    tier: 'high',
    appleSilicon: true,
    integrated: false,
    software: false,
    allowOffscreenGtao: false,
    minScale: 1,
    maxDpr: 1.5,
  });

  const macSafariApple = detectGraphicsProfile(mockWebglContext('Apple GPU'), false);
  expect(macSafariApple).toMatchObject({
    tier: 'high',
    appleSilicon: true,
    allowOffscreenGtao: false,
    maxDpr: 1.5,
  });

  const uhd770 = detectGraphicsProfile(
    mockWebglContext('ANGLE (Intel, Intel(R) UHD Graphics 770 Direct3D11 vs_5_0 ps_5_0, D3D11)'),
  );
  expect(uhd770).toMatchObject({
    tier: 'balanced',
    appleSilicon: false,
    integrated: true,
    software: false,
    allowOffscreenGtao: false,
    minScale: 1,
    maxDpr: 1,
  });

  const swiftshader = detectGraphicsProfile(
    mockWebglContext('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader)'),
  );
  expect(swiftshader).toMatchObject({
    tier: 'balanced',
    software: true,
    minScale: 0.5,
    maxDpr: 1,
  });
});

test('detectGraphicsProfile classifies mobile Apple, Adreno, Mali, PowerVR, Xclipse, and Maleoon GPUs accurately', () => {
  // iOS/iPadOS Apple GPU must NOT be treated as desktop Apple Silicon; mobile high uses 2.0 DPR cap.
  const iosApple = detectGraphicsProfile(mockWebglContext('Apple GPU'), true);
  expect(iosApple).toMatchObject({
    tier: 'high',
    appleSilicon: false,
    integrated: false,
    software: false,
    allowOffscreenGtao: false,
    minScale: 1,
    maxDpr: 2,
  });

  const ipadM4 = detectGraphicsProfile(mockWebglContext('Apple M4 GPU'), true);
  expect(ipadM4).toMatchObject({ tier: 'high', appleSilicon: false, maxDpr: 2 });

  // Modern flagship mobile GPUs -> high tier (2.0 DPR cap)
  for (const gpu of [
    'Adreno (TM) 740',
    'ANGLE (Qualcomm, Adreno (TM) 750, OpenGL ES 3.2)',
    'Adreno (TM) 830',
    'Immortalis-G720 MC12',
    'Mali-G715-Immortalis MC11',
    'ARM Mali-G710 MC10',
    'ARM Mali-G1-Ultra',
    'Mali-G1-Premium MC12',
    'Samsung Xclipse 940',
    'Maleoon 910',
    'ANGLE (Huawei, Maleoon 920, OpenGL ES 3.2)',
  ]) {
    const profile = detectGraphicsProfile(mockWebglContext(gpu), true);
    expect(profile.tier, gpu).toBe('high');
    expect(profile.maxDpr, gpu).toBe(2);
    expect(profile.allowOffscreenGtao, gpu).toBe(false);
    expect(profile.appleSilicon, gpu).toBe(false);
  }

  // Midrange / older / masked / software mobile GPUs -> balanced tier (1.5 DPR cap)
  for (const gpu of [
    'Adreno (TM) 650',
    'Adreno (TM) 619',
    'Adreno (TM) 512',
    'Mali-G78 MP24',
    'Mali-G68 MC4',
    'Mali-G57 MC2',
    'Mali-G10',
    'Mali-T880',
    'PowerVR Rogue GE8320',
    'PowerVR B-Series BXM-8-256',
    'Samsung Xclipse 530',
    'Maleoon 500',
    '',
  ]) {
    const profile = detectGraphicsProfile(mockWebglContext(gpu), true);
    expect(profile.tier, gpu || '<masked>').toBe('balanced');
    expect(profile.maxDpr, gpu || '<masked>').toBe(1.5);
    expect(profile.allowOffscreenGtao, gpu || '<masked>').toBe(false);
  }

  // Texture-size-limited mobile GPU downgrades even if renderer name looks high-end
  const limitedMobile = detectGraphicsProfile(mockWebglContext('Apple GPU', 4096), true);
  expect(limitedMobile.tier).toBe('balanced');
  expect(limitedMobile.maxDpr).toBe(1.5);

  const mobileSwiftShader = detectGraphicsProfile(
    mockWebglContext('Google SwiftShader', 16384),
    true,
  );
  expect(mobileSwiftShader).toMatchObject({
    tier: 'balanced',
    software: true,
    minScale: 0.5,
    maxDpr: 1.5,
  });
});

test('resolveStudioFormFactor supports navigator detection and ?studio-platform URL overrides', () => {
  expect(resolveStudioFormFactor({ navigator: DESKTOP_NAV, search: '' })).toBe('desktop');
  expect(resolveStudioFormFactor({ navigator: IPHONE_NAV, search: '' })).toBe('mobile');
  expect(resolveStudioFormFactor({ navigator: IPAD_NAV, search: '' })).toBe('mobile');
  expect(resolveStudioFormFactor({ navigator: ANDROID_NAV, search: '' })).toBe('mobile');

  expect(
    resolveStudioFormFactor({ navigator: DESKTOP_NAV, search: '?studio-platform=mobile' }),
  ).toBe('mobile');
  expect(
    resolveStudioFormFactor({ navigator: IPHONE_NAV, search: '?studio-platform=desktop' }),
  ).toBe('desktop');
  expect(
    resolveStudioFormFactor({ navigator: DESKTOP_NAV, search: '?studio-platform=invalid' }),
  ).toBe('desktop');
});

test('resolveStudioPlatformProfile preserves exact desktop origin/dev defaults', () => {
  const ultraDesktop = resolveStudioPlatformProfile({
    navigator: DESKTOP_NAV,
    search: '',
    graphics: { available: true, quality: 'high', tier: 'ultra', initialLowScale: 1 },
  });
  expect(ultraDesktop).toEqual({
    formFactor: 'desktop',
    rendering: {
      tier: 'ultra',
      defaultQuality: 'high',
      maxDpr: 1.5,
      antialias: true,
      shadows: true,
      cssFilterGrade: true,
      ktx2WorkerLimit: 8, // min(8, max(2, 16 - 2))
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
  });

  const lowCoreBalancedDesktop = resolveStudioPlatformProfile({
    navigator: mockNavigator({
      userAgent: DESKTOP_NAV.userAgent,
      hardwareConcurrency: 4,
    }),
    search: '',
    graphics: { available: true, quality: 'low', tier: 'balanced', initialLowScale: 1 },
  });
  expect(lowCoreBalancedDesktop.rendering).toMatchObject({
    tier: 'balanced',
    defaultQuality: 'low',
    maxDpr: 1,
    ktx2WorkerLimit: 2, // min(8, max(2, 4 - 2))
  });

  const midCoreDesktop = resolveStudioPlatformProfile({
    navigator: mockNavigator({
      userAgent: DESKTOP_NAV.userAgent,
      hardwareConcurrency: 8,
    }),
    search: '',
    graphics: { available: true, quality: 'high', tier: 'high', initialLowScale: 1 },
  });
  expect(midCoreDesktop.rendering.ktx2WorkerLimit).toBe(6); // min(8, max(2, 8 - 2))
});

test('resolveStudioPlatformProfile applies mobile two-tier sharpness, thermal/memory budgets, and touch flags', () => {
  const highMobile = resolveStudioPlatformProfile({
    navigator: IPHONE_NAV,
    search: '',
    graphics: { available: true, quality: 'low', tier: 'high', initialLowScale: 1 },
  });
  expect(highMobile).toEqual({
    formFactor: 'mobile',
    rendering: {
      tier: 'high',
      defaultQuality: 'low',
      maxDpr: 2,
      antialias: true,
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
  });

  const balancedMobile = resolveStudioPlatformProfile({
    navigator: ANDROID_NAV,
    search: '',
    graphics: { available: true, quality: 'low', tier: 'balanced', initialLowScale: 1 },
  });
  expect(balancedMobile.rendering).toMatchObject({
    tier: 'balanced',
    defaultQuality: 'low',
    maxDpr: 1.5,
    antialias: false,
    shadows: false,
    cssFilterGrade: false,
    ktx2WorkerLimit: 2,
    heroLruCapacity: 1,
    preloadAllWindowCities: false,
    idleFpsCap: 30,
  });

  // Desktop browser forced to mobile via ?studio-platform=mobile clamps ultra -> high and low quality
  const forcedMobile = resolveStudioPlatformProfile({
    navigator: DESKTOP_NAV,
    search: '?studio-platform=mobile',
    graphics: { available: true, quality: 'high', tier: 'ultra', initialLowScale: 1 },
  });
  expect(forcedMobile.formFactor).toBe('mobile');
  expect(forcedMobile.rendering).toMatchObject({
    tier: 'high',
    defaultQuality: 'low',
    maxDpr: 2,
    antialias: true,
    shadows: false,
    cssFilterGrade: false,
    idleFpsCap: 30,
  });
});

test('initStudioKtx2 honors custom workerLimit override and restores default when omitted', () => {
  const fakeRenderer = {
    extensions: {
      has: (name: string) =>
        name === 'EXT_texture_compression_bptc' || name === 'WEBGL_compressed_texture_s3tc',
      get: () => null,
    },
    capabilities: { isWebGL2: true },
  } as unknown as T.WebGLRenderer;

  try {
    disposeStudioKtx2();
    expect(initStudioKtx2(fakeRenderer, { workerLimit: 2 })).toBe(true);
    const mobileLoader = getStudioKtx2Loader() as unknown as { workerPool: { pool: number } };
    expect(mobileLoader.workerPool.pool).toBe(2);

    // Re-calling with a different workerLimit updates the loader cleanly.
    expect(initStudioKtx2(fakeRenderer, { workerLimit: 4 })).toBe(true);
    const customLoader = getStudioKtx2Loader() as unknown as { workerPool: { pool: number } };
    expect(customLoader.workerPool.pool).toBe(4);

    // Omitting workerLimit after disposal uses the hardware-derived default.
    disposeStudioKtx2();
    expect(initStudioKtx2(fakeRenderer)).toBe(true);
    const defaultLoader = getStudioKtx2Loader() as unknown as { workerPool: { pool: number } };
    const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 2 : 2;
    expect(defaultLoader.workerPool.pool).toBe(Math.min(8, Math.max(2, cores - 2)));
  } finally {
    disposeStudioKtx2();
  }
});
