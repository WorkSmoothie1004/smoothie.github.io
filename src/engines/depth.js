// 깊이 추정 엔진 (메인 스레드 쪽). AI 깊이는 워커에서 계산하고, 실패하면 간이 깊이로 대체한다.
// 깊이 값 규칙: 0 = 먼 곳, 255 = 가까운 곳.
import { bus } from '../lib/util.js';

let worker = null;
let seq = 0;
const pending = new Map();
export const depthStatus = { state: 'idle', backend: null, message: '' };

function setStatus(patch) {
  Object.assign(depthStatus, patch);
  bus.emit('depth:status', { ...depthStatus });
}

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./depth.worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => {
    const m = e.data;
    if (m.type === 'progress') {
      const pct = m.total ? Math.round((m.loaded / m.total) * 100) : 0;
      setStatus({ state: 'loading', message: `깊이 AI 모델 내려받는 중… ${pct}%` });
    } else if (m.type === 'ready') {
      setStatus({ state: 'ready', backend: m.backend, message: `깊이 AI 준비됨 (${m.backend === 'webgpu' ? 'GPU' : 'CPU'})` });
    } else if (m.type === 'result') {
      pending.get(m.id)?.resolve(m);
      pending.delete(m.id);
    } else if (m.type === 'error') {
      pending.get(m.id)?.reject(new Error(m.message));
      pending.delete(m.id);
      setStatus({ state: 'error', message: '깊이 AI를 쓸 수 없어 간이 깊이로 대체합니다' });
    }
  };
  worker.onerror = (e) => {
    for (const p of pending.values()) p.reject(new Error(e.message || '깊이 워커 오류'));
    pending.clear();
    worker = null;
    setStatus({ state: 'error', message: '깊이 AI를 쓸 수 없어 간이 깊이로 대체합니다' });
  };
  return worker;
}

/** AI 깊이 추정. bitmap 은 워커로 넘어가며(소유권 이전) 닫힌다. */
export function estimateDepthAI(bitmap) {
  const w = getWorker();
  if (depthStatus.state === 'idle' || depthStatus.state === 'error') setStatus({ state: 'loading', message: '깊이 AI 준비 중…' });
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    w.postMessage({ id, bitmap }, [bitmap]);
  }).then((m) => refineDepth({ width: m.width, height: m.height, data: m.data, source: 'ai' }));
}

/** 모델 없이 쓰는 간이 깊이: 아래쪽·가운데가 가깝다고 가정 */
export function heuristicDepth(aspect = 16 / 9) {
  const height = 144;
  const width = Math.max(16, Math.round(height * aspect));
  const data = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const v = y / (height - 1);
    for (let x = 0; x < width; x++) {
      const u = x / (width - 1);
      const ground = 0.12 + 0.58 * Math.pow(v, 1.3);
      const center = 0.3 * Math.exp(-(((u - 0.5) * (u - 0.5)) / 0.07 + ((v - 0.55) * (v - 0.55)) / 0.1));
      data[y * width + x] = Math.round(255 * Math.min(1, ground + center));
    }
  }
  return { width, height, data, source: 'heuristic', focus: 0.62 };
}

/**
 * 깊이 맵 다듬기:
 *  1) 1~99 백분위로 대비를 펴고
 *  2) 가까운 물체를 조금 부풀려(팽창) 물체 가장자리가 찢어져 보이지 않게 하고
 *  3) 살짝 흐려 메쉬가 부드럽게 휘도록 한다.
 * 그리고 화면 가운데의 평균 깊이를 초점면(focus)으로 저장한다.
 */
export function refineDepth({ width, height, data, source }) {
  const n = width * height;
  const hist = new Uint32Array(256);
  for (let i = 0; i < n; i++) hist[data[i]]++;
  let lo = 0, hi = 255, acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= n * 0.01) { lo = v; break; } }
  acc = 0;
  for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc >= n * 0.01) { hi = v; break; } }
  const scale = hi > lo ? 255 / (hi - lo) : 1;
  let a = new Uint8Array(n);
  for (let i = 0; i < n; i++) a[i] = Math.max(0, Math.min(255, Math.round((data[i] - lo) * scale)));

  // 팽창 반경은 AI 깊이의 흐릿한 경계 폭보다 커야, 늘어나는 구간이 전부 '배경' 픽셀 위에 놓인다.
  const r = Math.max(2, Math.round(width * 0.012));
  const b = Math.max(1, Math.round(r / 3));
  a = maxFilter(a, width, height, r);
  a = boxBlur(a, width, height, b);
  a = boxBlur(a, width, height, b);

  // 초점면: 가운데 40% 영역의 평균
  let sum = 0, cnt = 0;
  for (let y = Math.floor(height * 0.3); y < height * 0.7; y++)
    for (let x = Math.floor(width * 0.3); x < width * 0.7; x++) { sum += a[y * width + x]; cnt++; }
  const focus = cnt ? sum / cnt / 255 : 0.5;
  return { width, height, data: a, source, focus: Math.min(0.9, Math.max(0.1, focus)) };
}

function maxFilter(src, w, h, r) {
  const tmp = new Uint8Array(src.length);
  const out = new Uint8Array(src.length);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let m = 0;
      for (let k = Math.max(0, x - r); k <= Math.min(w - 1, x + r); k++) m = Math.max(m, src[y * w + k]);
      tmp[y * w + x] = m;
    }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let m = 0;
      for (let k = Math.max(0, y - r); k <= Math.min(h - 1, y + r); k++) m = Math.max(m, tmp[k * w + x]);
      out[y * w + x] = m;
    }
  return out;
}

function boxBlur(src, w, h, r) {
  const tmp = new Float32Array(src.length);
  const out = new Uint8Array(src.length);
  const win = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    let s = 0;
    for (let k = -r; k <= r; k++) s += src[y * w + Math.min(w - 1, Math.max(0, k))];
    for (let x = 0; x < w; x++) {
      tmp[y * w + x] = s / win;
      s += src[y * w + Math.min(w - 1, x + r + 1)] - src[y * w + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let k = -r; k <= r; k++) s += tmp[Math.min(h - 1, Math.max(0, k)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = Math.round(s / win);
      s += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}
