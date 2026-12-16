// 샷(Shot) 모델과 타임라인 계산. 시간 T(초)를 받아 렌더러가 그릴 프레임 설명을 만든다.
import { evalCamera, remapTime, computeSafeZoom, Ease } from './camera.js';
import { combineFx, FX_KEYS } from './fx.js';
import { uid, clamp } from '../lib/util.js';

export const TRANSITIONS = [
  { id: 'cut', name: '컷', code: 0 },
  { id: 'fade', name: '크로스페이드', code: 0 },
  { id: 'black', name: '검은 화면', code: 1 },
  { id: 'white', name: '흰 섬광', code: 2 },
  { id: 'wipe', name: '와이프', code: 3 },
  { id: 'slide', name: '휩 슬라이드', code: 4 },
  { id: 'zoom', name: '줌 블러', code: 0 },
];
const TRANS_BY_ID = Object.fromEntries(TRANSITIONS.map((t) => [t.id, t]));

export function newShot(partial = {}) {
  return {
    id: uid('shot'),
    mode: 'single', // 'single' | 'morph'(시작·끝 프레임)
    srcA: null,
    srcB: null,
    cameras: ['dolly-in'],
    intensity: 1,
    timing: 'normal',
    loop: false,
    depthStrength: 0.5,
    duration: 4,
    fx: [],
    fxAmount: 1,
    transition: 'cut',
    transDur: 0.6,
    ...partial,
  };
}

export const cloneShot = (s) => ({ ...s, id: uid('shot'), cameras: [...s.cameras], fx: [...s.fx] });

function overlapOf(prev, shot) {
  if (!prev || shot.transition === 'cut') return 0;
  return clamp(shot.transDur, 0.1, Math.min(prev.duration, shot.duration) * 0.5);
}

/** 샷들의 시작·끝 시간을 계산한다. 전환은 앞뒤 샷이 겹치는 구간으로 표현된다. */
export function layout(shots) {
  const items = [];
  let cursor = 0;
  shots.forEach((shot, i) => {
    const ov = overlapOf(shots[i - 1], shot);
    const start = Math.max(0, cursor - ov);
    items.push({ shot, start, end: start + shot.duration, overlap: ov });
    cursor = start + shot.duration;
  });
  return { items, total: cursor };
}

const safeCache = new Map();
function safeZoomFor(shot, imgAspect, outAspect) {
  const key = [shot.cameras.join('+'), shot.intensity, shot.timing, shot.loop, shot.duration, imgAspect.toFixed(4), outAspect.toFixed(4)].join('|');
  if (!safeCache.has(key)) {
    if (safeCache.size > 200) safeCache.clear();
    const camAt = (t) => evalCamera(shot.cameras, remapTime(t, shot.timing, shot.loop), shot.intensity, { time: t * shot.duration, dur: shot.duration });
    safeCache.set(key, computeSafeZoom(camAt, imgAspect, outAspect));
  }
  return safeCache.get(key);
}

/**
 * 샷 하나의 로컬 시간(초)에서의 장면 설명.
 * @param getSource (assetId) => {aspect, focus} | undefined
 */
export function evalShot(shot, localTime, getSource, outAspect) {
  const raw = clamp(localTime / shot.duration, 0, 1);
  const t = remapTime(raw, shot.timing, shot.loop);
  const cam = evalCamera(shot.cameras, t, shot.intensity, { time: localTime, dur: shot.duration });
  const a = getSource(shot.srcA);
  const b = shot.mode === 'morph' ? getSource(shot.srcB) : null;
  const layers = [];
  if (a) layers.push({ src: shot.srcA, mix: 1 });
  if (b) layers.push({ src: shot.srcB, mix: a ? Ease.io(raw) : 1 });
  const ref = a || b;
  const safeZoom = ref ? safeZoomFor(shot, ref.aspect, outAspect) : 1;
  const focusPlane = ref ? ref.focus : 0.5;
  return {
    layers,
    cam,
    strength: shot.depthStrength * 0.9,
    safeZoom,
    post: { dof: cam.dof, focus: cam.focus ?? focusPlane, mblurX: cam.mblurX, mblurY: cam.mblurY, zblur: cam.zblur },
    fx: combineFx(shot.fx, shot.fxAmount),
  };
}

const mixNum = (a, b, m) => a + (b - a) * m;

/** 타임라인 시간 T에서의 프레임 설명 (렌더러 render()에 그대로 전달) */
export function frameAt(shots, T, getSource, outAspect) {
  const { items, total } = layout(shots);
  if (!items.length) return null;
  const time = clamp(T, 0, Math.max(0, total - 1e-4));
  // 현재 시간에 걸친 마지막 샷을 찾는다.
  let i = items.length - 1;
  while (i > 0 && items[i].start > time) i--;
  const cur = items[i];
  const prev = i > 0 ? items[i - 1] : null;
  const inTransition = prev && cur.overlap > 0 && time < cur.start + cur.overlap;

  if (!inTransition) {
    const s = evalShot(cur.shot, time - cur.start, getSource, outAspect);
    return { a: s, fx: s.fx, post: s.post, time, shotIndex: i };
  }
  // 전환 구간: prev → cur
  const sa = evalShot(prev.shot, time - prev.start, getSource, outAspect);
  const sb = evalShot(cur.shot, time - cur.start, getSource, outAspect);
  const rawMix = clamp((time - cur.start) / cur.overlap, 0, 1);
  const type = cur.shot.transition;
  const mix = type === 'black' || type === 'white' ? rawMix : type === 'slide' ? Ease.expoIO(rawMix) : Ease.io(rawMix);
  const fx = {};
  for (const k of FX_KEYS) fx[k] = mixNum(sa.fx[k], sb.fx[k], mix);
  const post = {
    dof: mixNum(sa.post.dof, sb.post.dof, mix),
    focus: mixNum(sa.post.focus, sb.post.focus, mix),
    mblurX: mixNum(sa.post.mblurX, sb.post.mblurX, mix),
    mblurY: mixNum(sa.post.mblurY, sb.post.mblurY, mix),
    zblur: mixNum(sa.post.zblur, sb.post.zblur, mix),
  };
  const peak = Math.sin(Math.PI * rawMix);
  if (type === 'zoom') post.zblur += 0.35 * peak;
  if (type === 'slide') post.mblurX += 0.06 * peak;
  return { a: sa, b: sb, mix, trans: (TRANS_BY_ID[type] || TRANSITIONS[1]).code, fx, post, time, shotIndex: i };
}

/** 샷이 참조하는 모든 이미지 asset id */
export function assetIdsOf(shots) {
  const ids = new Set();
  for (const s of shots) {
    if (s.srcA) ids.add(s.srcA);
    if (s.mode === 'morph' && s.srcB) ids.add(s.srcB);
  }
  return [...ids];
}
