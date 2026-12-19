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
    kind: 'image', // 'image'(그림에 카메라를 입힌 샷) | 'clip'(영상 클립을 그대로 트는 샷)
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
    volume: 1, // 영상 클립에 든 소리의 크기 (0 = 끔). 그림 샷에는 쓰이지 않는다
    ...partial,
  };
}

export const cloneShot = (s) => ({ ...s, id: uid('shot'), cameras: [...s.cameras], fx: [...s.fx] });

/**
 * 씬빌더에 얹는 소리(음악·목소리) 한 줄. 영상 위에 겹쳐 나고, 영상이 끝나면 함께 끝난다.
 * @param {string} asset 갤러리의 소리 id
 * start: 타임라인의 몇 초부터 날지 · volume: 크기(1 = 원래 크기) · loop: 영상이 끝날 때까지 되풀이
 */
export const newTrack = (asset, partial = {}) => ({ id: uid('trk'), asset, start: 0, volume: 0.8, loop: false, shot: null, ...partial });

/**
 * 자막 한 줄. start·end 는 초.
 * shot(샷 id)을 주면 start·end 를 그 샷이 시작하는 때부터 센다 — 샷을 옮기거나 앞 샷의 길이를 바꿔도 함께 따라간다.
 * 얹은 소리(newTrack)의 shot 도 같은 뜻이다.
 */
export const newCaption = (text, start, end, partial = {}) => ({ id: uid('cap'), text: String(text), start, end, shot: null, ...partial });

/**
 * 샷에 묶인 항목(소리·자막)이 기준으로 삼는 타임라인 시각.
 * 묶이지 않았으면 0, 묶인 샷이 씬빌더에 없으면 null(그 항목은 나오지 않는다).
 * @param {{shot?:string|null}} item
 * @param {Array<{shot:object,start:number}>} items layout(shots).items
 */
export function anchorOf(item, items) {
  if (!item.shot) return 0;
  const it = items.find((x) => x.shot.id === item.shot);
  return it ? it.start : null;
}

/** 영상 클립 샷에서 쓸 수 있는 가장 짧은 길이(초) */
export const CLIP_MIN = 0.3;

/**
 * 영상 클립을 그대로 트는 샷. 카메라와 깊이는 쓰지 않는다(영상 자체가 움직이므로).
 * @param {string} assetId 갤러리의 영상 id
 * @param {number} clipLength 영상 전체 길이(초)
 * @param {number} [clipStart] 앞에서 잘라 낼 길이(초)
 */
export function newClipShot(assetId, clipLength, clipStart = 0) {
  const start = clamp(clipStart, 0, Math.max(0, clipLength - CLIP_MIN));
  return newShot({ kind: 'clip', srcA: assetId, cameras: [], depthStrength: 0, clipLength, clipStart: start, duration: Math.max(CLIP_MIN, clipLength - start) });
}

/** 클립 샷의 길이·자르기 값을 영상 길이 안으로 맞춘다 (화면에서 값을 바꾼 뒤 부른다) */
export function fitClip(shot) {
  if (shot.kind !== 'clip') return shot;
  const len = Math.max(CLIP_MIN, Number(shot.clipLength) || 0);
  shot.clipStart = clamp(Number(shot.clipStart) || 0, 0, len - CLIP_MIN);
  shot.duration = clamp(Number(shot.duration) || len, CLIP_MIN, len - shot.clipStart);
  return shot;
}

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
  const isClip = shot.kind === 'clip';
  const b = !isClip && shot.mode === 'morph' ? getSource(shot.srcB) : null;
  const layers = [];
  // 클립 샷은 이 순간에 영상의 몇 초 지점을 보여야 하는지(videoTime)를 함께 적는다. 스테이지가 그 장면을 텍스처로 올린다.
  if (a) layers.push(isClip ? { src: shot.srcA, mix: 1, videoTime: (shot.clipStart || 0) + clamp(localTime, 0, shot.duration) } : { src: shot.srcA, mix: 1 });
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

/** 샷이 참조하는 모든 asset id (그림과 영상 클립) */
export function assetIdsOf(shots) {
  const ids = new Set();
  for (const s of shots) {
    if (s.srcA) ids.add(s.srcA);
    if (s.kind !== 'clip' && s.mode === 'morph' && s.srcB) ids.add(s.srcB);
  }
  return [...ids];
}

/** 프레임 설명 안에서 영상 클립을 쓰는 층만 모은다: [{src, videoTime}] */
export function videoLayersOf(frame) {
  if (!frame) return [];
  return [frame.a, frame.b].flatMap((s) => (s ? s.layers : [])).filter((l) => l.videoTime != null);
}
