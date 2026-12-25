// 시각 효과(VFX) 프리셋. 모든 효과는 후처리 셰이더의 유니폼 값 묶음이다.

export const FX_DEFAULTS = {
  grain: 0, vignette: 0, chroma: 0, bloom: 0, sat: 1, contrast: 1, temp: 0, tealOrange: 0,
  bw: 0, sepia: 0, scan: 0, vhs: 0, glitch: 0, letterbox: 0, fade: 0, pixel: 0, leak: 0,
  flicker: 0, fog: 0, snow: 0, rain: 0, dust: 0,
};

export const FX_PRESETS = [
  { id: 'cinematic', name: '시네마틱', icon: '🎬', desc: '틸·오렌지 색보정 + 레터박스', p: { tealOrange: 0.7, letterbox: 0.75, grain: 0.18, vignette: 0.35, contrast: 1.08 } },
  { id: 'film', name: '35mm 필름', icon: '🎞', desc: '필름 입자와 살짝 바랜 색', p: { grain: 0.45, fade: 0.35, temp: 0.15, vignette: 0.4, flicker: 0.12 } },
  { id: 'noir', name: '느와르', icon: '🕵', desc: '강한 대비의 흑백', p: { bw: 1, contrast: 1.35, grain: 0.35, vignette: 0.6 } },
  { id: 'vintage', name: '빈티지', icon: '📜', desc: '세피아 톤과 빛샘', p: { sepia: 0.75, fade: 0.4, grain: 0.4, leak: 0.5, vignette: 0.45 } },
  { id: 'dream', name: '드림 글로우', icon: '✨', desc: '부드럽게 번지는 빛', p: { bloom: 0.85, fade: 0.2, sat: 1.1, temp: 0.08 } },
  { id: 'neon', name: '네온 사이버', icon: '🌃', desc: '강한 채도와 색수차', p: { sat: 1.45, chroma: 0.6, bloom: 0.55, temp: -0.25, contrast: 1.12 } },
  { id: 'vhs', name: 'VHS', icon: '📼', desc: '비디오테이프 노이즈와 주사선', p: { vhs: 0.8, scan: 0.5, chroma: 0.5, sat: 0.85, grain: 0.25 } },
  { id: 'glitch', name: '글리치', icon: '👾', desc: '디지털 깨짐 효과', p: { glitch: 0.8, chroma: 0.45 } },
  { id: 'leak', name: '라이트 리크', icon: '🌅', desc: '따뜻한 빛이 스며드는 효과', p: { leak: 0.9, temp: 0.12 } },
  { id: 'fog', name: '안개', icon: '🌫', desc: '깊이에 따라 먼 곳이 뿌옇게', p: { fog: 0.75 } },
  { id: 'snow', name: '눈', icon: '❄', desc: '눈이 내리는 장면', p: { snow: 0.8, temp: -0.12 } },
  { id: 'rain', name: '비', icon: '🌧', desc: '빗줄기와 차가운 톤', p: { rain: 0.8, temp: -0.18, contrast: 1.05, sat: 0.9 } },
  { id: 'dust', name: '빛 먼지', icon: '🌟', desc: '공기 중에 떠다니는 반짝이는 입자', p: { dust: 0.8 } },
  { id: 'warm', name: '웜 톤', icon: '🔥', desc: '따뜻한 색온도', p: { temp: 0.4, sat: 1.08 } },
  { id: 'cool', name: '쿨 톤', icon: '🧊', desc: '차가운 색온도', p: { temp: -0.4, sat: 1.05 } },
  { id: 'vivid', name: '비비드', icon: '🌈', desc: '선명하고 쨍한 색', p: { sat: 1.35, contrast: 1.15 } },
  { id: 'pixel', name: '픽셀', icon: '🕹', desc: '레트로 게임 같은 모자이크', p: { pixel: 0.55 } },
  { id: 'strobe', name: '스트로브', icon: '💡', desc: '번쩍이는 조명', p: { flicker: 0.9 } },
  { id: 'letterbox', name: '레터박스', icon: '▬', desc: '영화 화면비 검은 띠', p: { letterbox: 1 } },
];

export const FX_BY_ID = Object.fromEntries(FX_PRESETS.map((f) => [f.id, f]));
const MULT = new Set(['sat', 'contrast']);
const ADD = new Set(['temp']);

/** 선택한 효과들을 하나의 파라미터 묶음으로 합친다. amount(0~1.5)로 전체 세기를 조절. */
export function combineFx(ids, amount = 1) {
  const out = { ...FX_DEFAULTS };
  for (const id of ids || []) {
    const f = FX_BY_ID[id];
    if (!f) continue;
    for (const [k, v] of Object.entries(f.p)) {
      if (MULT.has(k)) out[k] *= 1 + (v - 1) * amount;
      else if (ADD.has(k)) out[k] += v * amount;
      else out[k] = Math.max(out[k], v * amount);
    }
  }
  return out;
}

export const FX_KEYS = Object.keys(FX_DEFAULTS);
