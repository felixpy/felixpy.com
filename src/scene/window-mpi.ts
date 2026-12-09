import * as T from 'three';
import { paneOptics, rainUniforms, type buildRainGlass } from './rain-glass';
import { roomEffectMaterial } from './room-effect-material';
import { panoramaOrigin, riverLevel } from './window-depth';

/**
 * Multi-Plane Image (MPI) + Real-Time 3D Physical Sky/Clouds + 3D River Water shader.
 *
 * Renders in a single fragment pass (1 draw call) with <= 12 WebGL2 samplers:
 *   Layer 0: Physical Rayleigh/Mie atmospheric sky + dual-layer wind-advected volumetric clouds
 *   Layer 1: Distant skyline (R = 1650m) with strong aerial perspective haze
 *   Layer 2: Midground supertalls (R = 880m, occlusion-inpainted via Nano Banana 3) + 3D normal relighting
 *   Layer 3: Foreground waterfront (R = 440m) + 3D normal relighting + glass sun specular
 *   Layer 4: Horizontal 3D river plane with wave normals, live reflections of clouds + all 3 skyline
 *            layers + photo-realistic vessel, GGX sun glitter path, bow wave foam, and stern wake.
 */
export function windowMpiMaterial(
  glass?: ReturnType<typeof buildRainGlass>,
  animateWater = true,
  reuseAcrossTargets = false,
) {
  const uniforms = {
    // MPI City Textures (tight vertical crops remapped via *Bounds = vec2(vMin, vMax))
    fgDay: { value: null as T.Texture | null },
    fgNight: { value: null as T.Texture | null },
    fgNormal: { value: null as T.Texture | null },
    midDay: { value: null as T.Texture | null },
    midNight: { value: null as T.Texture | null },
    midNormal: { value: null as T.Texture | null },
    farDay: { value: null as T.Texture | null },
    farNight: { value: null as T.Texture | null },
    waterSlopes: { value: null as T.Texture | null },
    vesselDay: { value: null as T.Texture | null },
    vesselNight: { value: null as T.Texture | null },

    // Projection & layer calibration
    calibration: { value: new T.Vector4(0.423, 0.22, 0.406, 0.9135) },
    fgBounds: { value: new T.Vector2(0.08, 0.91) },
    midBounds: { value: new T.Vector2(0.09, 0.73) },
    farBounds: { value: new T.Vector2(0.1, 0.25) },
    layerDepths: { value: new T.Vector3(440, 880, 1650) }, // x=fg, y=mid, z=far
    waterlineV: { value: 0.102 },
    parallaxScale: { value: 3.8 },
    cityFade: { value: 1 },

    // Physical atmosphere & 4-phase time-of-day uniforms
    sunDir: { value: new T.Vector3(-0.7, 0.45, 0.35).normalize() },
    sunColor: { value: new T.Color('#fff5e4') },
    sunIntensity: { value: 1.45 },
    skyZenith: { value: new T.Color('#2b6cb5') },
    skyHorizon: { value: new T.Color('#b9d9ee') },
    sunGlow: { value: new T.Color('#fff4df') },
    hazeColor: { value: new T.Color('#bcd1e0') },
    skyAmbient: { value: new T.Color('#9fc0dd') },
    groundBounce: { value: new T.Color('#78848c') },
    cloudLit: { value: new T.Color('#ffffff') },
    cloudShadow: { value: new T.Color('#8ea5bd') },
    nightMix: { value: 0 },
    daylightFactor: { value: 1 },
    cloudCover: { value: 0.42 },
    mist: { value: 0 },
    windStrength: { value: 0.5 },
    grade: { value: new T.Color('#ffffff') },

    // Animation, river & vessel state
    riverTime: { value: 0 },
    cloudTime: { value: 0 },
    waterLevel: { value: riverLevel },
    flow: { value: new T.Vector3(-0.12, -0.92, 0.88) },
    ferryTrack: { value: new T.Vector4(100000, 100000, 0, -1) },
    vesselDims: { value: new T.Vector2(38, 10.2) }, // length, height in meters

    captureOrigin: { value: panoramaOrigin },
    windowProjection: { value: new T.Matrix4() },
    ...(glass?.uniforms ?? {
      ...rainUniforms(),
      glassOrigin: { value: new T.Vector3() },
      glassSize: { value: new T.Vector2() },
    }),
  };

  const options: T.ShaderMaterialParameters = {
    uniforms,
    side: T.DoubleSide,
    toneMapped: false,
    vertexShader: `
      varying vec3 shellPoint;
      void main() {
        shellPoint = (modelMatrix * vec4(position, 1.0)).xyz;
        gl_Position = projectionMatrix * viewMatrix * vec4(shellPoint, 1.0);
      }
    `,
    fragmentShader: `
      varying vec3 shellPoint;
      uniform sampler2D fgDay, fgNight, fgNormal;
      uniform sampler2D midDay, midNight, midNormal;
      uniform sampler2D farDay, farNight;
      ${paneOptics}
      uniform vec4 calibration;
      uniform vec2 fgBounds, midBounds, farBounds, vesselDims;
      uniform vec3 layerDepths, flow;
      uniform float waterlineV, parallaxScale, cityFade;
      uniform vec3 sunDir, sunColor, skyZenith, skyHorizon, sunGlow, hazeColor;
      uniform vec3 skyAmbient, groundBounce, cloudLit, cloudShadow, grade;
      uniform float sunIntensity, nightMix, daylightFactor, cloudCover, mist;
      uniform float windStrength, rainAmount, waterLevel, cloudTime;
      #ifdef STUDIO_ANIMATED_WATER
      uniform sampler2D waterSlopes, vesselDay, vesselNight;
      uniform float riverTime;
      uniform vec4 ferryTrack;
      #endif
      uniform vec3 captureOrigin, glassOrigin;
      uniform mat4 windowProjection;

      // ---------- Fast smooth value noise & FBM for real-time volumetric clouds ----------
      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      float noise2D(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        float a = hash21(i);
        float b = hash21(i + vec2(1.0, 0.0));
        float c = hash21(i + vec2(0.0, 1.0));
        float d = hash21(i + vec2(1.0, 1.0));
        return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
      }

      float fbmClouds(vec2 p) {
        float v = 0.0;
        float amp = 0.52;
        mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
        for (int i = 0; i < 4; i++) {
          v += amp * noise2D(p);
          p = rot * p * 2.04 + vec2(17.1, 31.7);
          amp *= 0.5;
        }
        return v;
      }

      // ---------- Layer 0: Physical Rayleigh/Mie Sky + Dual-Layer Animated Clouds ----------
      vec3 evalSkyAndClouds(vec3 ray, bool cheap) {
        float up = max(ray.y, 0.0);
        vec3 sky = mix(skyHorizon, skyZenith, pow(up, 0.54));

        // Sun-side horizon atmospheric scatter band (strongest at Dawn / Dusk)
        vec2 rayH = normalize(vec2(ray.x, ray.z) + vec2(1e-5));
        vec2 sunH = normalize(vec2(sunDir.x, sunDir.z) + vec2(1e-5));
        float azAlign = max(dot(rayH, sunH), 0.0);
        float horizonBand = exp(-up * 8.5) * (0.35 + 0.65 * pow(azAlign, 2.2));
        sky = mix(sky, sunGlow, clamp(horizonBand * (0.55 + 0.35 * (1.0 - daylightFactor * 0.4)) * (1.0 - nightMix * 0.72), 0.0, 0.88));

        // Solar Mie aureole + crisp realistic 0.5-deg solar disc (suppressed under heavy cloud / night)
        float sunCos = max(dot(ray, sunDir), 0.0);
        float clearFactor = clamp(1.0 - mist * 1.45, 0.0, 1.0) * (1.0 - nightMix * 0.92);
        sky += sunGlow * pow(sunCos, 7.0) * 0.30 * clearFactor;
        sky += sunColor * pow(sunCos, 85.0) * 0.68 * clearFactor;
        sky += sunColor * smoothstep(0.99974, 0.99994, sunCos) * 2.2 * clearFactor;

        // Subtle urban horizon glow & crisp high-altitude stars in deep night only
        if (nightMix > 0.05) {
          float cityBounce = exp(-up * 10.5) * (0.28 + 0.2 * mist);
          sky += vec3(0.095, 0.115, 0.165) * cityBounce * nightMix;
          float deepNight = smoothstep(0.76, 0.96, nightMix);
          if (!cheap && deepNight > 0.01 && up > 0.14 && mist < 0.32) {
            vec2 starAngles = vec2(atan(ray.z, -ray.x), asin(clamp(ray.y, -1.0, 1.0)));
            vec2 starGrid = starAngles * 220.0;
            vec2 starCell = floor(starGrid);
            vec2 starFrac = fract(starGrid) - 0.5;
            float starRand = hash21(starCell);
            float pin = smoothstep(0.26, 0.04, length(starFrac));
            float star = smoothstep(0.992, 0.9995, starRand) * pin * smoothstep(0.14, 0.38, up);
            float twinkle = 0.72 + 0.28 * sin(cloudTime * 2.0 + starRand * 62.8);
            sky += vec3(0.78, 0.86, 1.0) * star * twinkle * deepNight * (1.0 - mist * 2.8) * 0.75;
          }
        }

        // Curved sky-dome projection for dual-layer moving clouds
        float domeY = max(ray.y, 0.008) + 0.155;
        vec2 skyUV = ray.xz / domeY;
        vec2 windDir = normalize(vec2(0.28, -0.96));
        float drift = cloudTime * (0.011 + 0.014 * windStrength);

        // Layer A: High wispy cirrus
        vec2 cirrusUV = skyUV * vec2(0.85, 1.45) + windDir * (drift * 0.36);
        float cirrusNoise = noise2D(cirrusUV * 1.8) * 0.65 + noise2D(cirrusUV * 4.1 + 9.2) * 0.35;
        float cirrus = smoothstep(0.58 - cloudCover * 0.18, 0.86, cirrusNoise) * 0.42;

        // Layer B: Mid-altitude volumetric cumulus with directional Beer-Lambert self-shadowing
        vec2 cumUV = skyUV * 1.15 + windDir * drift;
        float rawCloud = cheap ? noise2D(cumUV * 1.45) : fbmClouds(cumUV * 1.35);
        float threshold = mix(0.62, 0.24, cloudCover);
        float density = smoothstep(threshold, threshold + 0.30, rawCloud);

        float sunTransmit = 0.65;
        if (!cheap && density > 0.01) {
          vec2 towardSun = sunDir.xz / (max(sunDir.y, 0.14) + 0.35);
          float sampleTowardSun = fbmClouds((cumUV + towardSun * 0.13) * 1.35);
          float occ = smoothstep(threshold, threshold + 0.30, sampleTowardSun);
          sunTransmit = exp(-occ * 1.85);
        }

        // Forward Mie silver-lining / Dawn-Dusk golden rim on cloud edges
        float rimGlow = pow(sunCos, 5.0) * (1.0 - density * 0.55) * (1.0 - nightMix * 0.85);
        vec3 cloudBase = mix(cloudShadow, cloudLit, clamp(sunTransmit * 0.82 + 0.16, 0.0, 1.0));
        cloudBase += sunColor * rimGlow * (0.48 + 0.35 * (1.0 - daylightFactor));
        // Subtle warm city underglow on low clouds at night
        cloudBase += vec3(0.11, 0.085, 0.075) * (1.0 - sunTransmit * 0.5) * nightMix * 0.65;

        float horizonFade = smoothstep(0.015, 0.13, up);
        float totalCloud = clamp(max(density * 0.92, cirrus * (1.0 - density * 0.5)) * horizonFade, 0.0, 0.96);
        sky = mix(sky, cloudBase, totalCloud);

        // Soft crisp horizon atmospheric scatter (subtle, airy, never milky smog)
        sky = mix(sky, hazeColor, exp(-up * 18.0) * (0.18 + 0.22 * mist));
        return sky;
      }

      // ---------- MPI Projection & Nano Banana 3 Normal Relighting ----------
      vec2 projectLayerUV(vec3 ray, vec3 offset, float depth) {
        float dist = (depth + offset.x) / max(0.035, -ray.x);
        vec3 hit = offset + ray * dist;
        return calibration.xy + vec2(-hit.z, hit.y) * calibration.zw / depth;
      }

      vec3 decodeNB3Normal(vec3 rgb) {
        vec3 v = rgb * 2.0 - 1.0;
        return normalize(vec3(-v.x, v.y, v.z));
      }

      vec3 relightFacade(
        vec3 albedo,
        vec3 nightCol,
        vec3 normalRgb,
        vec3 ray,
        float hazeStrength
      ) {
        vec3 N = decodeNB3Normal(normalRgb);
        // Transform world sunDir & view direction into skyline camera-space basis:
        // +x = right (-Z world), +y = up (+Y world), +z = toward studio (+X world)
        vec3 sunCam = normalize(vec3(-sunDir.z, sunDir.y, sunDir.x));
        vec3 viewCam = normalize(vec3(ray.z, -ray.y, -ray.x));

        float ndl = max(dot(N, sunCam), 0.0);
        float wrapNdl = clamp((dot(N, sunCam) + 0.25) / 1.25, 0.0, 1.0);
        vec3 hemi = mix(groundBounce, skyAmbient, N.y * 0.5 + 0.5);

        // Properly calibrated linear-space architectural exposure:
        // clean sky-lit shadow fill + crisp directional Dawn/Day/Dusk sunlight (never crushed muddy dark!)
        vec3 ambientFill = hemi * (1.02 + 0.34 * daylightFactor) + vec3(0.04) * daylightFactor;
        vec3 direct = sunColor * sunIntensity * (0.85 * ndl + 0.15 * wrapNdl) * 0.88;
        vec3 litDay = albedo * (ambientFill + direct);

        // Specular curtain-wall glint (crisp glass highlights catching sun & sky)
        vec3 H = normalize(sunCam + viewCam);
        float spec = pow(max(dot(N, H), 0.0), 42.0);
        float coolTint = clamp((albedo.b - albedo.r) * 3.0 + 0.38, 0.18, 1.0);
        litDay += sunColor * sunIntensity * spec * coolTint * 0.52 * (1.0 - mist * 0.55);

        // Smooth blend from crisp sunlit/twilight facades into 1:1 pixel-aligned 4K night illumination
        vec3 lit = mix(litDay, nightCol * (1.06 + 0.14 * (1.0 - mist)), smoothstep(0.08, 0.96, nightMix));
        // During golden-hour dusk, lift warm lit windows cleanly on top of sunlit towers
        float duskLift = smoothstep(0.14, 0.54, nightMix) * (1.0 - smoothstep(0.66, 0.98, nightMix));
        float windowLuma = max(nightCol.r, max(nightCol.g, nightCol.b));
        lit += nightCol * smoothstep(0.26, 0.72, windowLuma) * duskLift * 0.50;

        // Clean, restrained aerial perspective: foreground stays crystal clear, distant layers gently recede
        float clearHazeScale = mix(0.65, 0.42, daylightFactor);
        float fogMix = clamp(
          hazeStrength * clearHazeScale * (1.0 - nightMix * 0.62) + mist * (0.045 + hazeStrength * 0.32),
          0.0,
          0.34
        );
        return mix(lit, hazeColor, fogMix);
      }

      vec4 sampleLayer(
        sampler2D dayTex,
        sampler2D nightTex,
        sampler2D normTex,
        vec2 bounds,
        vec2 normBounds,
        vec3 ray,
        vec3 pOffset,
        float depth,
        float hazeStrength,
        bool useNormal
      ) {
        vec2 uv = projectLayerUV(ray, pOffset, depth);
        if (uv.x <= 0.001 || uv.x >= 0.999 || uv.y < bounds.x || uv.y > bounds.y) {
          return vec4(0.0);
        }
        vec2 cropUV = vec2(uv.x, (uv.y - bounds.x) / max(bounds.y - bounds.x, 1e-4));
        vec4 daySample = texture2D(dayTex, cropUV);
        if (daySample.a <= 0.01) return vec4(0.0);
        vec3 nightSample = texture2D(nightTex, cropUV).rgb;

        vec3 color;
        if (useNormal) {
          vec2 normUV = vec2(uv.x, clamp((uv.y - normBounds.x) / max(normBounds.y - normBounds.x, 1e-4), 0.0, 1.0));
          vec3 normSample = texture2D(normTex, normUV).rgb;
          color = relightFacade(daySample.rgb, nightSample, normSample, ray, hazeStrength);
        } else {
          vec3 ambientFar = mix(groundBounce, skyAmbient, 0.68) * (1.08 + 0.32 * daylightFactor);
          vec3 litDay = daySample.rgb * (ambientFar + sunColor * sunIntensity * 0.42);
          color = mix(litDay, nightSample * 1.02, smoothstep(0.08, 0.96, nightMix));
          float fogMix = clamp(
            hazeStrength * (0.62 + 0.38 * (1.0 - nightMix * 0.6)) + mist * 0.22,
            0.0,
            0.44
          );
          color = mix(color, hazeColor, fogMix);
        }
        return vec4(color, daySample.a);
      }

      // Composite Sky + Clouds + 3 Parallax Building Layers back-to-front
      vec4 evalSkyAndSkyline(vec3 ray, vec3 offset, bool isReflection) {
        vec3 sky = evalSkyAndClouds(ray, isReflection);
        vec3 pOffset = vec3(offset.x * 1.4, offset.y * 2.0, offset.z * parallaxScale);

        vec3 color = sky;
        float hitDepth = 2600.0;

        // Layer 1: Far distant skyline (unified 3D normal relighting via midNormal for seamless lighting!)
        vec4 farL = sampleLayer(
          farDay, farNight, midNormal, farBounds, midBounds, ray, pOffset, layerDepths.z, 0.11, !isReflection
        );
        if (farL.a > 0.01) {
          color = mix(color, farL.rgb, farL.a);
          if (farL.a > 0.5) hitDepth = layerDepths.z;
        }

        // Layer 2: Midground supertalls (inpainted behind foreground, crisp clarity)
        vec4 midL = sampleLayer(
          midDay, midNight, midNormal, midBounds, midBounds, ray, pOffset, layerDepths.y, 0.075, !isReflection
        );
        if (midL.a > 0.01) {
          color = mix(color, midL.rgb, midL.a);
          if (midL.a > 0.5) hitDepth = layerDepths.y;
        }

        // Layer 3: Foreground waterfront (razor-sharp near clarity)
        vec4 fgL = sampleLayer(
          fgDay, fgNight, fgNormal, fgBounds, fgBounds, ray, pOffset, layerDepths.x, 0.02, !isReflection
        );
        if (fgL.a > 0.01) {
          color = mix(color, fgL.rgb, fgL.a);
          if (fgL.a > 0.5) hitDepth = layerDepths.x;
        }

        return vec4(color, hitDepth);
      }

      // ---------- Layer 4: True 3D Horizontal River Water Plane with Live Reflections ----------
      #ifdef STUDIO_ANIMATED_WATER
      vec3 evalRiverWater(vec3 ray, vec3 offset, float distanceToWater) {
        vec2 surface = cameraPosition.xz + ray.xz * distanceToWater;
        vec2 p = (surface - flow.xy * riverTime) / (36.0 * flow.z);

        // Tri-frequency irrational-ratio wave slope normals (prevents visible far-distance tiling grid!)
        vec3 swell = texture2D(waterSlopes, p * 0.371 + vec2(-0.005, 0.007) * riverTime).rgb - 0.5;
        vec3 longWave = texture2D(waterSlopes, p + vec2(0.012, -0.008) * riverTime).rgb - 0.5;
        mat2 crossDir = mat2(0.819, -0.574, 0.574, 0.819);
        vec3 shortWave = texture2D(waterSlopes, crossDir * p * 2.68 - vec2(0.025, 0.011) * riverTime).rgb - 0.5;
        float shortFade = 1.0 - smoothstep(160.0, 620.0, distanceToWater);
        float longFade = 1.0 - smoothstep(260.0, 1100.0, distanceToWater) * 0.75;
        vec2 slope2D = swell.rg * 0.42 + longWave.rg * (0.72 * longFade) + 0.44 * shortFade * (crossDir * shortWave.rg);
        float chop = shortWave.g * 2.0 * shortFade;

        float distFade = clamp(1.0 - smoothstep(140.0, 900.0, distanceToWater) * 0.72, 0.22, 1.0);
        float waveAmp = (0.056 + 0.058 * windStrength) * distFade;
        vec3 N = normalize(vec3(slope2D.x * waveAmp, 1.0, slope2D.y * waveAmp * 1.25));

        // Live reflected ray: reflects moving clouds AND all 3 skyline layers!
        vec3 reflRay = reflect(ray, N);
        reflRay.y = abs(reflRay.y) + 0.004;
        vec3 reflection = evalSkyAndSkyline(reflRay, offset, true).rgb;

        // Live reflected photo-realistic cruise vessel on the water surface
        vec2 relative = surface - ferryTrack.xy;
        vec2 forward = ferryTrack.zw;
        vec2 beam = vec2(-forward.y, forward.x);
        float along = dot(relative, forward);
        float side = dot(relative, beam);
        float facing = dot(cameraPosition.xz - ferryTrack.xy, beam) >= 0.0 ? 1.0 : -1.0;
        beam *= facing;
        side *= facing;
        float halfLen = vesselDims.x * 0.5;

        if (side > 1.0 && side < 95.0 && abs(along) < halfLen * 1.4) {
          vec3 vNormal = normalize(vec3(slope2D.x * 0.065, 1.0, slope2D.y * 0.065));
          vec3 vRefl = reflect(ray, vNormal);
          float denom = min(-0.08, dot(vRefl.xz, beam));
          float hit = (1.6 - side) / denom;
          vec2 mirror = vec2(
            (along + hit * dot(vRefl.xz, forward) + halfLen) / vesselDims.x,
            (hit * vRefl.y + 0.4) / vesselDims.y
          );
          if (hit > 0.0 && all(greaterThan(mirror, vec2(0.0))) && all(lessThan(mirror, vec2(1.0)))) {
            // mirror.x = 1 always corresponds to +forward (vessel bow) in both sailing directions
            vec2 sampleV = mirror;
            vec4 vDay = texture2D(vesselDay, sampleV);
            vec4 vNight = texture2D(vesselNight, sampleV);
            vec3 vLitDay = vDay.rgb * (skyAmbient * 0.65 + sunColor * sunIntensity * 0.55);
            vec3 vCol = mix(vLitDay, vNight.rgb * 1.25, smoothstep(0.1, 0.9, nightMix));
            float reflStrength = vDay.a * exp(-side * 0.022);
            reflection = mix(reflection, vCol, clamp(reflStrength * 0.88, 0.0, 0.92));
          }
        }

        // Physical Fresnel blending between deep river water absorption and live reflection
        float ndv = clamp(dot(N, -ray), 0.0, 1.0);
        float fresnel = 0.04 + 0.96 * pow(1.0 - ndv, 4.6);
        vec3 deepWater = mix(
          vec3(0.055, 0.115, 0.145) * (0.45 + 0.65 * daylightFactor) + skyAmbient * 0.10,
          vec3(0.022, 0.038, 0.062),
          nightMix
        );
        vec3 color = mix(deepWater, reflection * (0.86 + 0.14 * nightMix), clamp(fresnel * 1.08, 0.14, 0.92));

        // Real-time GGX dual-lobe sun glitter path (Dawn & Dusk molten gold shimmer across the river!)
        vec3 H = normalize(sunDir - ray);
        float ndh = max(dot(N, H), 0.0);
        float sparkle = pow(ndh, 240.0) * 1.85 + pow(ndh, 28.0) * 0.22;
        float clearSun = (1.0 - mist * 0.88) * (1.0 - nightMix * 0.92);
        color += sunColor * sunIntensity * sparkle * clearSun * (0.75 + 0.55 * (1.0 - daylightFactor));

        // Vessel bow wave foam + stern Kelvin V-wake + propeller wash + waterline contact occlusion
        float astern = -along - halfLen * 0.88;
        float across = abs(side);
        float envelope = smoothstep(-1.0, 2.5, astern) * (1.0 - smoothstep(16.0, 82.0, astern));
        float crest = 2.4 + astern * 0.24;
        float wake = exp(-pow((across - crest) / max(0.85, 0.68 + astern * 0.052), 2.0));
        float wavelet = sin(astern * 0.68 + 1.15 * across - riverTime * 1.35 + 3.8 * longWave.b);
        color *= 1.0 + envelope * wake * wavelet * (0.11 + 0.08 * chop);

        float propwash = exp(-across * across / (4.2 + 0.16 * max(0.0, astern))) * exp(-max(0.0, astern) * 0.078);
        float bubbles = smoothstep(-0.2, 0.5, chop + 0.25 * wavelet);
        float sternFoam = envelope * (propwash * (0.14 + 0.42 * bubbles) + wake * bubbles * 0.06);

        // Bow wave breaking white foam right at the vessel bow
        float bowAlong = along - halfLen * 0.82;
        float bowV = abs(across - max(0.0, -bowAlong) * 0.34);
        float bowFoam = exp(-pow(bowAlong / 4.2, 2.0)) * exp(-pow(bowV / 1.45, 2.0)) * (0.45 + 0.55 * max(0.0, chop + 0.35));

        vec3 foamColor = mix(mix(vec3(0.72, 0.80, 0.84), sunColor * 0.85, 0.22), vec3(0.11, 0.14, 0.17), nightMix);
        color = mix(color, foamColor, clamp(sternFoam + bowFoam * 0.58, 0.0, 0.68));

        // Subtle hull contact occlusion dark strip right beside the waterline
        float hullShadow = smoothstep(halfLen * 1.05, halfLen * 0.72, abs(along)) * exp(-across * 0.42);
        color *= 1.0 - hullShadow * 0.38;

        // Light, clean atmospheric perspective across the river distance (melts smoothly into horizon)
        float riverFog = clamp(
          smoothstep(220.0, 950.0, distanceToWater) * (0.10 + 0.18 * mist) +
          smoothstep(950.0, 4200.0, distanceToWater) * 0.88,
          0.0,
          0.95
        );
        return mix(color, hazeColor, riverFog);
      }
      #endif

      // ---------- Rain-Glass Optical Refraction ----------
      vec3 glassLens(vec3 ray) {
        if (rainAmount <= 0.012 || ray.x >= 0.0) return vec3(0.0);
        float distance = (glassOrigin.x - cameraPosition.x) / ray.x;
        if (distance <= 0.0) return vec3(0.0);
        vec3 hit = cameraPosition + ray * distance;
        vec2 uv = vec2(glassOrigin.z - hit.z, hit.y - glassOrigin.y) / glassSize;
        if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return vec3(0.0);
        return wetSurface(uv);
      }

      void main() {
        vec3 ray = normalize(shellPoint - cameraPosition);
        vec3 offset = cameraPosition - captureOrigin;
        vec3 lens = glassLens(ray);
        vec3 viewRay = ray;
        if (lens.z > 0.012) {
          vec3 internalRay = refract(ray, vec3(1.0, 0.0, 0.0), 1.0 / 1.333);
          vec3 inwardNormal = normalize(vec3(1.0, -lens.y, lens.x));
          vec3 outgoing = refract(internalRay, inwardNormal, 1.333);
          if (dot(outgoing, outgoing) > 0.5 && outgoing.x < -0.09) {
            viewRay = normalize(mix(ray, outgoing, rainAmount * lens.z));
          }
        }

        // Evaluate Sky + Animated Clouds + 3-Layer Parallax MPI Skyline
        vec4 skyline = evalSkyAndSkyline(viewRay, offset, false);
        vec3 color = skyline.rgb;
        float finalDist = skyline.a;

        // Intersect true 3D horizontal river water plane below horizon
        if (viewRay.y < -0.002) {
          float waterDist = (waterLevel - cameraPosition.y) / viewRay.y;
          float waterDepthX = -offset.x - viewRay.x * waterDist;
          // Check where the water plane meets the foreground embankment shoreline
          vec3 pOffset = vec3(offset.x * 1.4, offset.y * 2.0, offset.z * parallaxScale);
          vec2 shoreUV = projectLayerUV(viewRay, pOffset, layerDepths.x);
          float inRiver = 1.0 - smoothstep(waterlineV - 0.004, waterlineV + 0.003, shoreUV.y);
          // Wherever no building occludes below the geometric horizon, render open river stretching to the horizon
          float openWater =
            smoothstep(-0.002, -0.012, viewRay.y) *
            smoothstep(1800.0, 2200.0, finalDist);
          float riverMask = max(inRiver, openWater);
          if (waterDist > 0.0 && waterDepthX > 0.0 && riverMask > 0.002) {
            #ifdef STUDIO_ANIMATED_WATER
            vec3 waterColor = evalRiverWater(viewRay, offset, waterDist);
            #else
            vec3 refl = reflect(viewRay, vec3(0.0, 1.0, 0.0));
            vec3 waterColor = mix(vec3(0.06, 0.11, 0.15) * (0.4 + 0.6 * daylightFactor), evalSkyAndClouds(refl, true), 0.55);
            #endif
            color = mix(color, waterColor, riverMask);
            if (riverMask > 0.5) finalDist = min(finalDist, waterDist);
          }
        }

        // Write accurate fragment depth so the 3D sailing river vessel occludes properly behind/in front of water
        vec3 worldPoint = cameraPosition + ray * finalDist;
        vec4 clip = windowProjection * viewMatrix * vec4(worldPoint, 1.0);
        gl_FragDepth = 0.5 * (clip.z / clip.w) + 0.5;

        float luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
        color = mix(color, vec3(luma), mist * 0.10) * grade * cityFade;
        // Soft photographic highlight roll-off to preserve crisp blacks and luminous sky clarity
        color = color / (1.0 + color * 0.12) * 1.12;
        gl_FragColor = vec4(color, 1.0);
        #include <colorspace_fragment>
      }
    `,
  };

  function buildMaterial(animated: boolean) {
    return roomEffectMaterial(
      { ...options, defines: animated ? { STUDIO_ANIMATED_WATER: 1 } : {} },
      `attribute vec3 position;
      uniform mat4 modelMatrix, viewMatrix, projectionMatrix;`,
      `uniform vec3 cameraPosition;
      uniform mat4 viewMatrix;`,
      reuseAcrossTargets,
    );
  }

  const material = buildMaterial(animateWater);
  const setup = material.onBeforeRender;
  material.onBeforeRender = (...args) => {
    setup.apply(material, args);
    const [, , camera] = args;
    uniforms.windowProjection.value = camera.projectionMatrix;
  };

  return {
    material,
    uniforms,
    createMaterial(animated: boolean) {
      const variant = buildMaterial(animated);
      variant.uniforms = material.uniforms;
      variant.onBeforeRender = material.onBeforeRender;
      return variant;
    },
  };
}
