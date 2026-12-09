import * as T from 'three';
import { loadStudioTexture } from './ktx2-loader';
import { panoramaOrigin, riverLevel } from './window-depth';
import type { SailingRoute } from '../content/window-scenes';
import type { WindowAtmosphere } from './window-time';

export type FerryWarmup = { warm: (ferry: T.Group) => Promise<void>; signal: AbortSignal };

export interface VesselTextures {
  day: T.Texture;
  night: T.Texture;
  normal: T.Texture;
  aspect: number;
  lengthMeters: number;
}

export async function warmRiverFerry(
  gl: T.WebGLRenderer,
  ferry: T.Group,
  camera: T.Camera,
  scene: T.Scene,
  highQuality: () => boolean,
  signal: AbortSignal,
) {
  if (signal.aborted || !gl.extensions.has('KHR_parallel_shader_compile')) return;
  const context = gl.getContext();
  const floatColor = gl.extensions.has('EXT_color_buffer_float');
  if (context.isContextLost()) return;
  performance.mark('studio-ferry-warm-start');
  while (!signal.aborted && !context.isContextLost()) {
    const hdr = floatColor && highQuality();
    const environment = scene.environment;
    const target = hdr ? new T.WebGLRenderTarget(1, 1, { type: T.HalfFloatType }) : null;
    const previous = gl.getRenderTarget();
    const face = gl.getActiveCubeFace();
    const mip = gl.getActiveMipmapLevel();
    let linking: Promise<T.Object3D>;
    try {
      gl.setRenderTarget(target);
      linking = gl.compileAsync(ferry, camera, scene);
      context.flush();
    } finally {
      gl.setRenderTarget(previous, face, mip);
      target?.dispose();
    }
    await linking;
    if (signal.aborted || context.isContextLost()) return;
    if (hdr === (floatColor && highQuality()) && environment === scene.environment) {
      performance.mark('studio-ferry-warm-end');
      return;
    }
  }
}

/**
 * Photo-realistic city-specific river vessel shaded with the exact same
 * Nano Banana 3 3D surface normal relighting, Dawn/Day/Dusk/Night sun,
 * aerial perspective haze, and waterline contact occlusion as the skyline.
 */
export function riverFerry(
  parent: T.Group,
  loader: T.TextureLoader,
  warmup?: () => FerryWarmup | undefined,
) {
  const ferry = new T.Group();
  ferry.name = 'Passing river ferry';
  let ready = !warmup;
  ferry.visible = false;
  let attempted: FerryWarmup | undefined;
  parent.add(ferry);

  const uniforms = {
    dayTex: { value: null as T.Texture | null },
    nightTex: { value: null as T.Texture | null },
    normalTex: { value: null as T.Texture | null },
    sunDir: { value: new T.Vector3(-0.7, 0.45, 0.35).normalize() },
    sunColor: { value: new T.Color('#fff5e4') },
    sunIntensity: { value: 1.45 },
    skyAmbient: { value: new T.Color('#9fc0dd') },
    groundBounce: { value: new T.Color('#78848c') },
    hazeColor: { value: new T.Color('#bcd1e0') },
    nightMix: { value: 0 },
    daylightFactor: { value: 1 },
    mist: { value: 0 },
    grade: { value: new T.Color('#ffffff') },
    facingSign: { value: 1 },
  };

  const vesselMaterial = new T.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: true,
    depthTest: true,
    side: T.DoubleSide,
    toneMapped: false,
    vertexShader: `
      varying vec2 vUv;
      varying float vDist;
      void main() {
        vUv = uv;
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vDist = distance(worldPos.xyz, cameraPosition);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: `
      varying vec2 vUv;
      varying float vDist;
      uniform sampler2D dayTex, nightTex, normalTex;
      uniform vec3 sunDir, sunColor, skyAmbient, groundBounce, hazeColor, grade;
      uniform float sunIntensity, nightMix, daylightFactor, mist, facingSign;

      void main() {
        // PlaneGeometry +X (vUv.x = 1) is rotated onto +tangent, so bow always leads forward
        vec2 sampleUv = vUv;
        vec4 dayS = texture2D(dayTex, sampleUv);
        if (dayS.a < 0.08) discard;
        vec3 nightS = texture2D(nightTex, sampleUv).rgb;
        vec3 nRgb = texture2D(normalTex, sampleUv).rgb * 2.0 - 1.0;
        vec3 N = normalize(vec3(-nRgb.x * facingSign, nRgb.y, nRgb.z));

        // Transform world sunDir into vessel-facing skyline camera basis
        vec3 sunCam = normalize(vec3(-sunDir.z, sunDir.y, sunDir.x));
        float ndl = max(dot(N, sunCam), 0.0);
        float wrapNdl = clamp((dot(N, sunCam) + 0.32) / 1.32, 0.0, 1.0);
        vec3 hemi = mix(groundBounce, skyAmbient, N.y * 0.5 + 0.5);

        vec3 litDay = dayS.rgb * (hemi * (0.98 + 0.34 * daylightFactor) + sunColor * sunIntensity * (0.80 * ndl + 0.20 * wrapNdl) * 0.78);
        vec3 color = mix(litDay, nightS * 1.12, smoothstep(0.1, 0.94, nightMix));

        // Warm cabin windows glow gently already during golden-hour dusk
        float duskLift = smoothstep(0.18, 0.58, nightMix) * (1.0 - smoothstep(0.68, 0.98, nightMix));
        float lampLuma = max(nightS.r, max(nightS.g, nightS.b));
        color += nightS * smoothstep(0.32, 0.72, lampLuma) * duskLift * 0.48;

        // Waterline contact darkening along lowest 8% of hull so ship sits solidly in water
        float waterlineAo = mix(0.62, 1.0, smoothstep(0.0, 0.11, vUv.y));
        color *= waterlineAo;

        // Light, clean aerial perspective haze matching the 300m river distance
        float distHaze = clamp(smoothstep(180.0, 680.0, vDist) * (0.06 + 0.18 * mist) + mist * 0.06, 0.0, 0.26);
        color = mix(color, hazeColor, distHaze) * grade;

        gl_FragColor = vec4(color, dayS.a);
        #include <colorspace_fragment>
      }
    `,
  });

  // Base unit plane (X = ship length along local forward, Y = ship height above waterline)
  const hullGeometry = new T.PlaneGeometry(1, 1);
  hullGeometry.translate(0, 0.47, 0);
  const hullMesh = new T.Mesh(hullGeometry, vesselMaterial);
  hullMesh.name = 'Photo-realistic river vessel';
  hullMesh.castShadow = hullMesh.receiveShadow = false;
  ferry.add(hullMesh);

  const cityVessels = new Map<string, VesselTextures>();
  function ensureVessel(citySlug: string, aspect: number, lengthMeters: number): VesselTextures {
    let entry = cityVessels.get(citySlug);
    if (!entry) {
      entry = {
        day: loadStudioTexture(loader, `/media/panoramas/mpi/${citySlug}-vessel-day.webp`, {
          srgb: true,
          anisotropy: 8,
        }),
        night: loadStudioTexture(loader, `/media/panoramas/mpi/${citySlug}-vessel-night.webp`, {
          srgb: true,
          anisotropy: 8,
        }),
        normal: loadStudioTexture(loader, `/media/panoramas/mpi/${citySlug}-vessel-normal.webp`, {
          srgb: false,
          anisotropy: 4,
        }),
        aspect,
        lengthMeters,
      };
      cityVessels.set(citySlug, entry);
    }
    return entry;
  }

  const curves = new Map<SailingRoute, T.CatmullRomCurve3>();
  const point = new T.Vector3();
  const tangent = new T.Vector3();
  const track = new T.Vector4();

  return {
    getTextures: ensureVessel,
    update(
      citySlug: string,
      aspect: number,
      lengthMeters: number,
      route: SailingRoute | undefined,
      time: number,
      atmosphere: WindowAtmosphere,
      mist: number,
      grade: T.Color,
      visibility: number,
    ) {
      if (!ready) {
        const request = warmup?.();
        if (request && request !== attempted && !request.signal.aborted) {
          attempted = request;
          const finish = () => {
            if (warmup?.() === request && !request.signal.aborted) ready = true;
          };
          void Promise.resolve()
            .then(() => (request.signal.aborted ? undefined : request.warm(ferry)))
            .then(finish, finish);
        }
      }

      const vessel = ensureVessel(citySlug, aspect, lengthMeters);
      const texturesLoaded = Boolean(vessel.day.image && vessel.night.image && vessel.normal.image);
      ferry.visible = Boolean(ready && route && visibility > 0 && texturesLoaded);
      if (!route || !ferry.visible) return track.set(100000, 100000, 0, -1);

      uniforms.dayTex.value = vessel.day;
      uniforms.nightTex.value = vessel.night;
      uniforms.normalTex.value = vessel.normal;
      uniforms.sunDir.value.copy(atmosphere.sunDir);
      uniforms.sunColor.value.copy(atmosphere.sunColor);
      uniforms.sunIntensity.value = atmosphere.sunIntensity;
      uniforms.skyAmbient.value.copy(atmosphere.skyAmbient);
      uniforms.groundBounce.value.copy(atmosphere.groundBounce);
      uniforms.hazeColor.value.copy(atmosphere.hazeColor);
      uniforms.nightMix.value = atmosphere.nightMix;
      uniforms.daylightFactor.value = atmosphere.daylightFactor;
      uniforms.mist.value = mist;
      uniforms.grade.value.copy(grade);

      const heightMeters = lengthMeters / Math.max(aspect, 1);
      hullMesh.scale.set(lengthMeters, heightMeters, 1);

      let curve = curves.get(route);
      if (!curve) {
        curve = new T.CatmullRomCurve3(route.points.map(([x, z]) => new T.Vector3(x, 0, z)));
        curves.set(route, curve);
      }
      const u = (route.start + (time * route.speed) / curve.getLength()) % 1;
      curve.getPointAt(u, point);
      curve.getTangentAt(u, tangent);

      ferry.position.set(
        panoramaOrigin.x + point.x,
        riverLevel - 0.12 + 0.045 * Math.sin(time * 0.72),
        panoramaOrigin.z + point.z,
      );
      // Align hull plane along river sailing tangent + gentle wave pitch & roll
      ferry.rotation.y = -Math.atan2(tangent.z, tangent.x);
      ferry.rotation.z = 0.005 * Math.sin(time * 0.56);
      ferry.rotation.x = 0.004 * Math.sin(time * 0.81);
      // Determine whether bow (+tangent) points right (-Z) or left (+Z) from studio window
      uniforms.facingSign.value = tangent.z <= 0 ? 1 : -1;

      return track.set(ferry.position.x, ferry.position.z, tangent.x, tangent.z);
    },
  };
}
