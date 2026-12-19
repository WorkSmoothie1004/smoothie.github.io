// WebGL2 셰이더 소스

/** 장면 패스: 깊이 맵으로 격자 메쉬를 밀어내 2.5D 입체를 만든다. */
export const SCENE_VS = `#version 300 es
layout(location=0) in vec2 aUV;
uniform sampler2D uDepth;
uniform mat4 uViewProj;
uniform float uAspect;   // 이미지 가로/세로
uniform float uCamDist;  // 기본 카메라 거리
uniform float uStrength; // 깊이감
uniform float uPlane;    // 화면 평면에 고정될 깊이값(수렴면)
out vec2 vUV;
out float vDepth;
void main() {
  float d = textureLod(uDepth, aUV, 0.0).r;
  vUV = aUV;
  vDepth = d;
  // 기본 카메라에서 볼 때 원본과 똑같이 보이도록, 시선 방향으로만 밀고 당긴다.
  vec3 c0 = vec3(0.0, 0.0, uCamDist);
  vec3 p = vec3((aUV.x * 2.0 - 1.0) * uAspect, 1.0 - aUV.y * 2.0, 0.0);
  float s = 1.0 / max(0.25, 1.0 + uStrength * (d - uPlane));
  gl_Position = uViewProj * vec4(c0 + (p - c0) * s, 1.0);
}`;

export const SCENE_FS = `#version 300 es
precision highp float;
in vec2 vUV;
in float vDepth;
uniform sampler2D uColor;
uniform vec2 uTexSize;
out vec4 outColor;
void main() {
  // 깊이 경계에서 메쉬가 늘어난 곳(한쪽 방향으로만 크게 확대된 곳)을 찾아 부드럽게 뭉갠다.
  // 그대로 두면 텍셀 한 줄이 길게 끌려 '줄무늬'로 보인다.
  vec2 dx = dFdx(vUV), dy = dFdy(vUV);
  float a = dot(dx, dx), b = dot(dy, dy), c = dot(dx, dy);
  float disc = sqrt(max((a - b) * (a - b) + 4.0 * c * c, 0.0));
  float lmax = 0.5 * (a + b + disc);
  float lmin = max(0.5 * (a + b - disc), 1e-12);
  float ratio = sqrt(lmax / lmin);
  float stretch = clamp((ratio - 2.0) / 5.0, 0.0, 1.0);
  vec3 col = texture(uColor, vUV).rgb;
  if (stretch > 0.0) {
    float baseLod = max(0.5 * log2(max(lmax * uTexSize.x * uTexSize.y, 1e-8)), 0.0);
    col = mix(col, textureLod(uColor, vUV, baseLod + log2(ratio)).rgb, stretch);
  }
  outColor = vec4(col, vDepth); // 알파 채널에 깊이를 실어 후처리에서 사용
}`;

export const QUAD_VS = `#version 300 es
layout(location=0) in vec2 aPos;
out vec2 vUV;
void main() {
  vUV = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

/** 후처리 패스: 장면 전환 + 심도/모션 블러 + 모든 VFX */
export const POST_FS = `#version 300 es
precision highp float;
in vec2 vUV;
out vec4 outColor;
uniform sampler2D uA;
uniform sampler2D uB;
uniform bool uHasB;
uniform float uMix;
uniform int uTrans; // 0 크로스페이드, 1 검은 화면, 2 흰 섬광, 3 와이프, 4 슬라이드
uniform vec2 uRes;
uniform float uTime;
uniform float uDof, uFocus, uZBlur;
uniform vec2 uMBlur;
uniform float uGrain, uVignette, uChroma, uBloom, uSat, uContrast, uTemp, uTealOrange, uBw, uSepia;
uniform float uScan, uVhs, uGlitch, uLetterbox, uFade, uPixel, uLeak, uFlicker, uFog, uSnow, uRain, uDust;
uniform float uShowDepth;

const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), f.x), mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), f.x), f.y);
}

vec4 readScene(sampler2D s, vec2 uv) {
  vec4 base = textureLod(s, uv, 0.0);
  float depth = base.a;
  float lod = uDof > 0.0 ? clamp(abs(depth - uFocus) * uDof * 7.0 - 0.3, 0.0, 5.0) : 0.0;
  vec3 col;
  float blurAmt = uZBlur + length(uMBlur) * 10.0;
  if (blurAmt > 0.002) {
    vec3 acc = vec3(0.0);
    vec2 dz = (uv - 0.5) * uZBlur;
    float j = hash12(uv * uRes + uTime);
    for (int i = 0; i < 14; i++) {
      float f = (float(i) + j) / 14.0 - 0.5;
      acc += textureLod(s, uv + (dz + uMBlur) * f * 2.0, lod).rgb;
    }
    col = acc / 14.0;
  } else if (lod > 0.05) {
    vec2 px = exp2(lod) / uRes * 0.75;
    col = textureLod(s, uv, lod).rgb * 0.36
        + (textureLod(s, uv + px * vec2(1.0, 0.6), lod).rgb + textureLod(s, uv + px * vec2(-0.6, 1.0), lod).rgb
        + textureLod(s, uv + px * vec2(-1.0, -0.6), lod).rgb + textureLod(s, uv + px * vec2(0.6, -1.0), lod).rgb) * 0.16;
  } else {
    col = base.rgb;
  }
  if (uChroma > 0.001) {
    vec2 d = (uv - 0.5) * uChroma * 0.018;
    col.r = mix(col.r, textureLod(s, uv + d, lod).r, 0.9);
    col.b = mix(col.b, textureLod(s, uv - d, lod).b, 0.9);
  }
  return vec4(col, depth);
}

float particles(vec2 uv, float t, float scale, vec2 drift, float size, float seed, float density) {
  vec2 p = uv * vec2(uRes.x / uRes.y, 1.0) * scale + drift * t + seed * 13.7;
  vec2 cell = floor(p);
  vec2 f = fract(p) - 0.5;
  float h = hash12(cell + seed);
  vec2 off = (vec2(hash12(cell * 1.7 + 3.1 + seed), hash12(cell * 2.3 + 9.2 + seed)) - 0.5) * 0.6;
  float sz = size * (0.5 + h);
  float d = length(f - off);
  return smoothstep(sz, sz * 0.25, d) * step(1.0 - density, h);
}

float rainLayer(vec2 uv, float t, float scale, float speed) {
  vec2 p = uv * vec2(uRes.x / uRes.y, 1.0);
  p.x = (p.x + p.y * 0.14) * scale;
  float cx = floor(p.x);
  float fx = fract(p.x) - 0.5;
  float h = hash12(vec2(cx, scale));
  float y = fract(p.y * (0.9 + h * 0.6) + t * speed * (0.8 + h * 0.5) + h * 7.0);
  float streak = smoothstep(0.80, 0.99, y) * smoothstep(1.0, 0.99, y);
  return streak * smoothstep(0.14, 0.0, abs(fx)) * step(0.4, h);
}

void main() {
  vec2 uv = vUV;
  float t = uTime;

  if (uPixel > 0.001) {
    float cells = mix(300.0, 44.0, uPixel);
    vec2 g = vec2(cells * uRes.x / uRes.y, cells);
    uv = (floor(uv * g) + 0.5) / g;
  }
  if (uVhs > 0.001) {
    float line = floor(uv.y * 240.0);
    uv.x += (noise(vec2(line * 0.37, t * 9.0)) - 0.5) * 0.006 * uVhs;
    float band = smoothstep(0.03, 0.0, abs(fract(uv.y - t * 0.21) - 0.5));
    uv.x += band * 0.03 * uVhs * (noise(vec2(uv.y * 80.0, t * 30.0)) - 0.3);
  }
  float gTrig = 0.0;
  float gBlock = 0.0;
  if (uGlitch > 0.001) {
    float gt = floor(t * 12.0);
    gTrig = step(1.0 - 0.45 * uGlitch, hash12(vec2(gt, 3.1)));
    gBlock = floor(uv.y * mix(6.0, 24.0, hash12(vec2(gt, 7.7))));
    float shift = (hash12(vec2(gBlock, gt)) - 0.5) * 0.18 * uGlitch;
    gBlock = step(0.55, hash12(vec2(gBlock * 1.7, gt)));
    uv.x += gTrig * shift * gBlock;
  }

  float m = uHasB ? clamp(uMix, 0.0, 1.0) : 0.0;
  vec4 c;
  if (!uHasB) {
    c = readScene(uA, uv);
  } else if (uTrans == 4) {
    float x = uv.x + m;
    c = x < 1.0 ? readScene(uA, vec2(x, uv.y)) : readScene(uB, vec2(x - 1.0, uv.y));
  } else {
    vec4 a = readScene(uA, uv);
    vec4 b = readScene(uB, uv);
    if (uTrans == 1) {
      c = m < 0.5 ? vec4(a.rgb * (1.0 - 2.0 * m), a.a) : vec4(b.rgb * (2.0 * m - 1.0), b.a);
    } else if (uTrans == 2) {
      vec4 s = m < 0.5 ? a : b;
      c = vec4(mix(s.rgb, vec3(1.0), 1.0 - abs(2.0 * m - 1.0)), s.a);
    } else if (uTrans == 3) {
      c = mix(b, a, smoothstep(m * 1.15 - 0.15, m * 1.15, uv.x));
    } else {
      c = mix(a, b, m);
    }
  }
  vec3 col = c.rgb;
  float depth = c.a;

  if (uBloom > 0.001) {
    vec3 g = mix(textureLod(uA, uv, 3.5).rgb, textureLod(uA, uv, 5.5).rgb, 0.5);
    if (uHasB) g = mix(g, mix(textureLod(uB, uv, 3.5).rgb, textureLod(uB, uv, 5.5).rgb, 0.5), m);
    col += max(g - 0.45, 0.0) * 1.8 * uBloom + (g - col) * 0.18 * uBloom;
  }
  if (uFog > 0.001) {
    float f = (1.0 - depth) * (1.0 - depth);
    float n = noise(uv * vec2(3.0, 6.0) + vec2(t * 0.05, 0.0)) * 0.3 + 0.85;
    col = mix(col, vec3(0.78, 0.82, 0.88), clamp(f * uFog * n, 0.0, 0.92));
  }

  // 색보정
  col *= vec3(1.0 + 0.18 * uTemp, 1.0 + 0.03 * uTemp, 1.0 - 0.18 * uTemp);
  float l = dot(col, LUMA);
  if (uTealOrange > 0.001) {
    col += mix(vec3(-0.02, 0.05, 0.09), vec3(0.09, 0.03, -0.06), smoothstep(0.15, 0.75, l)) * uTealOrange;
  }
  col = mix(vec3(l), col, uSat);
  col = (col - 0.5) * uContrast + 0.5;
  col = mix(col, col * 0.86 + 0.09, uFade);
  l = dot(col, LUMA);
  col = mix(col, vec3(l), uBw);
  col = mix(col, vec3(l) * vec3(1.07, 0.92, 0.72) + vec3(0.03, 0.01, 0.0), uSepia);

  if (uLeak > 0.001) {
    vec2 q = uv - vec2(0.5 + 0.6 * sin(t * 0.35), 0.5 + 0.4 * cos(t * 0.27));
    vec2 q2 = uv - vec2(1.05 - 0.2 * sin(t * 0.2), 0.9);
    vec3 leak = vec3(1.0, 0.45, 0.12) * exp(-dot(q, q) * 2.2) * 0.55 + vec3(1.0, 0.75, 0.3) * exp(-dot(q2, q2) * 3.5) * 0.45;
    col = 1.0 - (1.0 - col) * (1.0 - leak * uLeak);
  }
  if (uDust > 0.001) {
    float d1 = particles(uv, t, 7.0, vec2(0.05, 0.12), 0.13, 1.0, 0.5) * (0.6 + 0.4 * sin(t * 2.0 + uv.x * 9.0));
    float d2 = particles(uv, t, 13.0, vec2(-0.04, 0.2), 0.10, 2.0, 0.45) * step(depth, 0.75);
    float d3 = particles(uv, t, 22.0, vec2(0.03, 0.26), 0.09, 3.0, 0.4) * step(depth, 0.5);
    col += vec3(1.0, 0.9, 0.7) * (d1 * 0.22 + d2 * 0.3 + d3 * 0.35) * uDust;
  }
  if (uSnow > 0.001) {
    float s1 = particles(uv, t, 6.0, vec2(0.25, 0.9), 0.10, 4.0, 0.55);
    float s2 = particles(uv, t, 11.0, vec2(-0.15, 1.3), 0.085, 5.0, 0.6) * step(depth, 0.8);
    float s3 = particles(uv, t, 19.0, vec2(0.1, 1.7), 0.075, 6.0, 0.6) * step(depth, 0.6);
    float s4 = particles(uv, t, 31.0, vec2(-0.05, 2.1), 0.07, 7.0, 0.6) * step(depth, 0.4);
    col = mix(col, vec3(0.97, 0.98, 1.0), clamp((s1 * 0.75 + s2 * 0.8 + s3 * 0.8 + s4 * 0.7) * uSnow, 0.0, 1.0));
  }
  if (uRain > 0.001) {
    float r = rainLayer(uv, t, 70.0, 3.2) * 0.55 + rainLayer(uv, t, 120.0, 4.4) * 0.4 * step(depth, 0.75) + rainLayer(uv, t, 190.0, 5.5) * 0.3 * step(depth, 0.5);
    col = mix(col * (1.0 - 0.12 * uRain), vec3(0.82, 0.87, 0.95), clamp(r * uRain, 0.0, 0.7));
  }

  if (uVignette > 0.001) {
    float d = length((uv - 0.5) * vec2(1.1, 1.0));
    col *= mix(1.0, smoothstep(0.85, 0.3, d), uVignette);
  }
  if (uFlicker > 0.001) {
    col *= 1.0 + (noise(vec2(t * 18.0, 1.0)) - 0.5) * 0.35 * uFlicker;
    col += uFlicker * uFlicker * 0.3 * step(0.82, hash12(vec2(floor(t * 10.0), 5.0)));
  }
  if (uScan > 0.001) {
    float lines = min(uRes.y / 3.0, 360.0);
    col *= 1.0 - uScan * 0.28 * (0.5 + 0.5 * sin(uv.y * lines * 6.2831853));
  }
  if (uVhs > 0.001) {
    col += (hash12(uv * uRes + t * 60.0) - 0.5) * 0.09 * uVhs;
    col = mix(col, vec3(dot(col, LUMA)), 0.12 * uVhs);
  }
  if (uGlitch > 0.001) {
    col = mix(col, col.gbr, gTrig * gBlock * 0.6);
  }
  if (uGrain > 0.001) {
    float n = hash12(uv * uRes + fract(t) * 91.7) - 0.5;
    col += n * 0.17 * uGrain * (1.0 - 0.5 * dot(col, LUMA));
  }
  if (uLetterbox > 0.001) {
    float bar = 0.12 * uLetterbox;
    if (vUV.y < bar || vUV.y > 1.0 - bar) col = vec3(0.0);
  }
  if (uShowDepth > 0.5) col = vec3(depth); // 깊이 맵 보기(밝을수록 가까움)
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`;

/** 덧그리기 패스: 글자(자막)를 그린 캔버스를 다 그린 장면 위에 얹는다. 텍스처는 알파를 미리 곱해 올린다. */
export const OVERLAY_FS = `#version 300 es
precision mediump float;
in vec2 vUV;
out vec4 outColor;
uniform sampler2D uTex;
uniform float uAlpha;
void main() {
  outColor = texture(uTex, vec2(vUV.x, 1.0 - vUV.y)) * uAlpha;
}`;
