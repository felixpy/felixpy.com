import * as T from 'three';
import type { Environment } from '../app/environment';
import { ceilingLightLevel } from '../app/home-lights';
import { lightingVolume } from './lighting-volume';

const width = 32,
  height = 24,
  depth = 32;
const slice = width * height;
const count = width * height * depth;
const channels = 7;
const fields = 6;
const volumeBytes = count * 8;
const denoisePasses = 3;
const decode = Float32Array.from({ length: 256 }, (_, i) => (i / 255) ** 2);

function volume(data: Uint8Array<ArrayBuffer>, w: number, h: number, d: number) {
  const texture = new T.Data3DTexture(data, w, h, d);
  texture.format = T.RGBAFormat;
  texture.minFilter = texture.magFilter = T.LinearFilter;
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  return texture;
}

function buildOpenMask(basis: Uint8Array) {
  const open = new Uint8Array(count);
  const stride = channels * fields;
  for (let z = 1; z < depth - 1; z++) {
    for (let y = 1; y < height - 1; y++) {
      const row = z * slice + y * width;
      for (let x = 1; x < width - 1; x++) {
        const i = row + x;
        let energy = 0;
        for (let j = 0, o = i * stride; j < channels; j++, o += fields) {
          energy += decode[basis[o]] + decode[basis[o + 1]] + decode[basis[o + 2]];
        }
        if (energy > 0.01) open[i] = 1;
      }
    }
  }
  return open;
}

function blurAxis(
  src: Float32Array,
  dst: Float32Array,
  open: Uint8Array,
  step: number,
  axis: 'x' | 'y' | 'z',
) {
  const limit = axis === 'x' ? width - 1 : axis === 'y' ? height - 1 : depth - 1;
  for (let z = 0; z < depth; z++) {
    for (let y = 0; y < height; y++) {
      const row = z * slice + y * width;
      for (let x = 0; x < width; x++) {
        const i = row + x;
        const base = i * fields;
        if (!open[i]) {
          for (let f = 0; f < fields; f++) dst[base + f] = src[base + f];
          continue;
        }
        const coord = axis === 'x' ? x : axis === 'y' ? y : z;
        const hasPrev = coord > 0 && open[i - step] === 1;
        const hasNext = coord < limit && open[i + step] === 1;
        const inv = 1 / (2 + (hasPrev ? 1 : 0) + (hasNext ? 1 : 0));
        const prev = (i - step) * fields;
        const next = (i + step) * fields;
        for (let f = 0; f < fields; f++) {
          let sum = 2 * src[base + f];
          if (hasPrev) sum += src[prev + f];
          if (hasNext) sum += src[next + f];
          dst[base + f] = sum * inv;
        }
      }
    }
  }
}

function padExteriorShell(buf: Float32Array, open: Uint8Array) {
  const filled = new Uint8Array(open);
  const copy = (dstIndex: number, srcIndex: number) => {
    if (!filled[srcIndex]) return;
    const dst = dstIndex * fields;
    const src = srcIndex * fields;
    for (let f = 0; f < fields; f++) buf[dst + f] = buf[src + f];
    filled[dstIndex] = 1;
  };
  for (let z = 1; z < depth - 1; z++) {
    for (let y = 1; y < height - 1; y++) {
      const row = z * slice + y * width;
      copy(row, row + 1);
      copy(row + width - 1, row + width - 2);
    }
  }
  for (let z = 1; z < depth - 1; z++) {
    const zBase = z * slice;
    for (let x = 0; x < width; x++) {
      copy(zBase + x, zBase + width + x);
      copy(zBase + (height - 1) * width + x, zBase + (height - 2) * width + x);
    }
  }
  for (let y = 0; y < height; y++) {
    const yBase = y * width;
    for (let x = 0; x < width; x++) {
      copy(yBase + x, slice + yBase + x);
      copy((depth - 1) * slice + yBase + x, (depth - 2) * slice + yBase + x);
    }
  }
}

function mixSources(
  basis: Uint8Array,
  open: Uint8Array,
  weights: number[],
  packed: Uint8Array,
  scratchA: Float32Array,
  scratchB: Float32Array,
) {
  for (let i = 0, offset = 0; i < count; i++) {
    let r = 0,
      g = 0,
      b = 0,
      x = 0,
      y = 0,
      z = 0;
    for (let j = 0; j < channels; j++, offset += fields) {
      if (weights[j] <= 0) continue;
      const red = weights[j] * decode[basis[offset]];
      const green = weights[j] * decode[basis[offset + 1]];
      const blue = weights[j] * decode[basis[offset + 2]];
      r += red;
      g += green;
      b += blue;
      const luma = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
      x += (basis[offset + 3] - 128) * luma;
      y += (basis[offset + 4] - 128) * luma;
      z += (basis[offset + 5] - 128) * luma;
    }
    const base = i * fields;
    scratchA[base] = r;
    scratchA[base + 1] = g;
    scratchA[base + 2] = b;
    scratchA[base + 3] = x;
    scratchA[base + 4] = y;
    scratchA[base + 5] = z;
  }

  let src = scratchA;
  let dst = scratchB;
  for (let pass = 0; pass < denoisePasses; pass++) {
    blurAxis(src, dst, open, 1, 'x');
    [src, dst] = [dst, src];
    blurAxis(src, dst, open, width, 'y');
    [src, dst] = [dst, src];
    blurAxis(src, dst, open, slice, 'z');
    [src, dst] = [dst, src];
  }
  padExteriorShell(src, open);

  for (let i = 0; i < count; i++) {
    const base = i * fields;
    const r = src[base],
      g = src[base + 1],
      b = src[base + 2],
      x = src[base + 3],
      y = src[base + 4],
      z = src[base + 5];
    const k = i * 4,
      normal = k + count * 4;
    packed[k] = Math.min(255, Math.round(255 * Math.sqrt(Math.max(0, r))));
    packed[k + 1] = Math.min(255, Math.round(255 * Math.sqrt(Math.max(0, g))));
    packed[k + 2] = Math.min(255, Math.round(255 * Math.sqrt(Math.max(0, b))));
    packed[k + 3] = 255;
    const luma = Math.max(0.00001, 0.2126 * r + 0.7152 * g + 0.0722 * b);
    packed[normal] = Math.min(255, Math.max(0, Math.round(128 + x / luma)));
    packed[normal + 1] = Math.min(255, Math.max(0, Math.round(128 + y / luma)));
    packed[normal + 2] = Math.min(255, Math.max(0, Math.round(128 + z / luma)));
    packed[normal + 3] = 255;
  }
}

function unpackRadiance(raw: Uint8Array) {
  if (new DataView(raw.buffer, raw.byteOffset).getUint32(0) !== 0x52474933) return;
  const stride = channels * 6;
  const basis = new Uint8Array(count * stride);
  let offset = 4;
  for (let coefficient = 0; coefficient < stride; coefficient++) {
    for (let i = 0, previous = 0; i < count; i++, offset++) {
      previous = (raw[offset] + (i % width === 0 ? 0 : previous)) & 255;
      basis[i * stride + coefficient] = previous;
    }
  }
  return basis;
}

export function roomIrradiance(signal: AbortSignal) {
  const field = { value: volume(new Uint8Array([0, 0, 0, 255, 128, 128, 128, 255]), 1, 1, 2) };
  const strength = { value: 0 };
  let basis: Uint8Array | undefined,
    open: Uint8Array | undefined,
    scratchA: Float32Array | undefined,
    scratchB: Float32Array | undefined,
    load: Promise<void> | undefined;
  let current: Uint8Array<ArrayBuffer> | undefined, target: Uint8Array<ArrayBuffer> | undefined;
  let weights: number[] = [];
  let previous: Environment | undefined,
    transition = 1,
    elapsed = 0;

  const select = (env: Environment) => {
    const coverage = env.blinds ? [0.24, 0.54, 1][env.angle] : 0;
    const sun = env.weather === '晴';
    const phase = env.timeOfDay ?? (env.night ? 'night' : 'day');
    const sky =
      phase === 'night'
        ? 0.1
        : phase === 'dusk'
          ? sun
            ? 0.72
            : 0.65
          : phase === 'dawn'
            ? sun
              ? 0.95
              : 0.9
            : sun
              ? 1.65
              : env.weather === '雨'
                ? 1.65
                : env.weather === '雪'
                  ? 2.55
                  : 2.2;
    const sunWeight =
      phase === 'night' || !sun ? 0 : phase === 'dusk' ? 1.12 : phase === 'dawn' ? 1.02 : 1.73;
    const next = [
      sky * (1 - 0.79 * coverage),
      sunWeight * (1 - 0.95 * coverage),
      1.3 * ceilingLightLevel(env),
      env.lamp ? 2.22 : 0,
      env.benchLamp ? 0.82 : 0,
      env.toolBoardLamp ? 0.82 : 0,
      (env.wallLamp ?? env.night) ? 1 : 0,
    ];
    if (
      basis &&
      open &&
      scratchA &&
      scratchB &&
      current &&
      target &&
      next.some((value, i) => weights[i] !== value)
    ) {
      mixSources(basis, open, next, target, scratchA, scratchB);
      transition = env.reducedMotion ? 1 : 0;
      elapsed = 0;
      if (transition === 1) {
        current.set(target);
        field.value.needsUpdate = true;
      }
    }
    weights = next;
  };
  const ensure = () => {
    load ??= (async () => {
      const raw = await lightingVolume(
        '/media/lighting/room-irradiance.gz',
        count * channels * 6 + 4,
        signal,
      );
      const decoded = raw && unpackRadiance(raw);
      if (!decoded) {
        load = undefined;
        return;
      }
      basis = decoded;
      open = buildOpenMask(basis);
      scratchA = new Float32Array(count * fields);
      scratchB = new Float32Array(count * fields);
      current = new Uint8Array(volumeBytes);
      target = new Uint8Array(volumeBytes);
      mixSources(basis, open, weights, current, scratchA, scratchB);
      target.set(current);
      field.value.dispose();
      field.value = volume(current, width, height, depth * 2);
    })().catch(() => {
      load = undefined;
    });
  };
  return {
    field,
    strength,
    get ready() {
      return load ?? Promise.resolve();
    },
    update(env: Environment, delta: number) {
      if (previous !== env) {
        previous = env;
        if (env.quality === 'high') {
          select(env);
          ensure();
        }
      }
      const gain = basis && env.quality === 'high' ? 1 : 0;
      strength.value =
        env.reducedMotion || Math.abs(strength.value - gain) < 0.001
          ? gain
          : T.MathUtils.damp(strength.value, gain, 8, delta);
      if (gain === 0 || !current || !target || transition >= 1) return;
      elapsed += delta;
      if (elapsed < 0.07) return;
      const step = Math.min(1 - transition, elapsed / 0.44);
      const fraction = step / (1 - transition);
      transition += step;
      elapsed = 0;
      if (transition >= 0.999) {
        current.set(target);
        transition = 1;
      } else
        for (let i = 0; i < volumeBytes; i++)
          current[i] += Math.round((target[i] - current[i]) * fraction);
      field.value.needsUpdate = true;
    },
    dispose() {
      scratchA = scratchB = open = basis = undefined;
      field.value.dispose();
    },
  };
}
