precision highp float;
/** @resolution */
uniform vec2 u_resolution;
/** @time */
uniform float u_time;
/** @mouse */
uniform vec2 u_mouse;

void main() {
  vec2 uv = gl_FragCoord.xy / u_resolution;
  vec2 p = (gl_FragCoord.xy - u_resolution * vec2(0.76, 0.56)) / u_resolution.x;
  float t = u_time * 0.14;

  vec3 base = vec3(0.024, 0.043, 0.059);
  vec3 col = base;

  float ca = cos(-0.55);
  float sa = sin(-0.55);
  vec2 q = vec2(p.x * ca - p.y * sa, p.x * sa + p.y * ca);
  q.y *= 1.55;

  float r = length(q);
  float ang = atan(q.y, q.x);

  float ambient = exp(-r * 2.2) * 0.08;
  col += ambient * mix(vec3(0.24, 0.58, 0.78), vec3(0.95, 0.70, 0.46), smoothstep(-0.3, 0.4, q.x));

  for (int i = 0; i < 40; i++) {
    float f = float(i) / 39.0;
    float radius = 0.22 + f * 0.62;
    float wave = 0.022 * sin(ang * 2.0 + f * 5.0 + t) + 0.01 * cos(ang * 3.0 - f * 4.0 - t * 0.8);
    float d = abs(r - (radius + wave));
    float line = exp(-d * 310.0) + exp(-d * 65.0) * 0.045;
    float arcLight = 0.14 + 0.86 * pow(0.5 + 0.5 * cos(ang - 0.7 + f * 1.4 - t * 0.5), 4.0);
    float fadeInner = smoothstep(0.0, 0.15, f) * smoothstep(1.0, 0.78, f);
    vec3 tint = mix(vec3(0.28, 0.66, 0.85), vec3(0.97, 0.74, 0.49), smoothstep(0.22, 0.85, 0.5 + 0.5 * cos(ang - 0.5)));
    col += line * tint * arcLight * fadeInner * 0.80;
  }

  float coreGlow = exp(-abs(r - 0.34) * 18.0) * pow(0.5 + 0.5 * cos(ang - 0.65), 3.0);
  col += coreGlow * vec3(0.98, 0.82, 0.62) * 0.28;

  float mask = smoothstep(0.05, 0.45, uv.x);
  mask *= smoothstep(0.18, 0.42, uv.y) * smoothstep(0.96, 0.76, uv.y);
  col = mix(base, col, mask);

  float grain = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
  col += (grain - 0.5) * 0.015;
  gl_FragColor = vec4(col, 1.0);
}
