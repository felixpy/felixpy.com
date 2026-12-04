import type { Environment } from './environment';
import { releaseSpectralSurface } from '../spectral/spectral-surface';

export type GraphicsTier = 'ultra' | 'high' | 'balanced';

export interface GraphicsProfile {
  tier: GraphicsTier;
  appleSilicon: boolean;
  integrated: boolean;
  software: boolean;
  allowOffscreenGtao: boolean;
  minScale: number;
  maxDpr: number;
}

const SOFTWARE_RE = /swiftshader|llvmpipe|microsoft basic render/i;
const DESKTOP_APPLE_RE = /\bapple\s*(?:gpu|m\d)/i;
const DISCRETE_RE = /\b(?:rtx|gtx|radeon rx|arc\s*a\d|quadro|radeon pro)/i;
const DESKTOP_INTEGRATED_RE =
  /\b(?:uhd|hd) graphics|iris(?:\(r\))? (?:xe|plus)|adreno[^\d]*[345]\d\d|mali-[gt][345]\d|radeon\(tm\)\s*graphics|vega\s*\d/i;
const MOBILE_HIGH_RE =
  /\b(?:apple\s*(?:gpu|a\d+|m\d+)|adreno[^\d]*(?:[789]\d\d|\d{4})|immortalis|mali-g7[1-9]\d|mali-g[89]\d\d|mali-g1(?:-[a-z]+)?|xclipse\s*9\d\d|maleoon\s*9\d\d)\b/i;
const MOBILE_LOW_RE =
  /\b(?:adreno[^\d]*[3456]\d\d|mali-[gt][3456]\d|mali-g7[0-8]\b|mali-t\d+|powervr|sgx|rogue|img\s*b\w*|xclipse\s*[1-8]\d\d)/i;

export function detectGraphicsProfile(
  context: WebGLRenderingContext | WebGL2RenderingContext,
  mobile = false,
): GraphicsProfile {
  const info = context.getExtension('WEBGL_debug_renderer_info');
  const renderer = info ? String(context.getParameter(info.UNMASKED_RENDERER_WEBGL)) : '';
  const software = SOFTWARE_RE.test(renderer);
  const discrete = DISCRETE_RE.test(renderer);
  const limited = Number(context.getParameter(context.MAX_TEXTURE_SIZE)) < 8192;

  if (mobile) {
    const mobileHigh = MOBILE_HIGH_RE.test(renderer) || discrete;
    const integrated =
      !mobileHigh && (MOBILE_LOW_RE.test(renderer) || DESKTOP_INTEGRATED_RE.test(renderer));
    const tier: GraphicsTier = software || limited || !mobileHigh ? 'balanced' : 'high';
    return {
      tier,
      appleSilicon: false,
      integrated,
      software,
      allowOffscreenGtao: false,
      minScale: software ? 0.5 : 1,
      maxDpr: tier === 'high' ? 2 : 1.5,
    };
  }

  const appleSilicon = DESKTOP_APPLE_RE.test(renderer);
  const integrated = DESKTOP_INTEGRATED_RE.test(renderer);
  const low = software || integrated || limited;
  const tier: GraphicsTier = low ? 'balanced' : discrete && !appleSilicon ? 'ultra' : 'high';
  return {
    tier,
    appleSilicon,
    integrated,
    software,
    allowOffscreenGtao: tier === 'ultra' && !appleSilicon,
    minScale: software ? 0.5 : 1,
    maxDpr: tier === 'ultra' ? 2 : tier === 'high' ? 1.5 : 1,
  };
}

export function graphicsDevice(mobile = false): {
  available: boolean;
  quality: Environment['quality'];
  tier: GraphicsTier;
  initialLowScale: number;
} {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext('webgl2', {
      powerPreference: 'high-performance',
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
    });
    if (!context) return { available: false, quality: 'low', tier: 'balanced', initialLowScale: 1 };
    const profile = detectGraphicsProfile(context, mobile);
    releaseSpectralSurface(canvas, context);
    return {
      available: true,
      quality: mobile || profile.tier === 'balanced' ? 'low' : 'high',
      tier: profile.tier,
      initialLowScale: profile.minScale,
    };
  } catch {
    return { available: false, quality: 'low', tier: 'balanced', initialLowScale: 1 };
  }
}
