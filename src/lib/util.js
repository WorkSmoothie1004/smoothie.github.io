// 공용 유틸리티

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/** 간단한 DOM 생성기: el('div', {class:'a', onclick: fn}, child1, 'text') */
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (k in node && k !== 'list') node[k] = v;
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

export const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const uid = (p = 'id') => `${p}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const even = (n) => Math.max(2, Math.round(n / 2) * 2);

export function randomSeed() {
  return Math.floor(Math.random() * 2 ** 31);
}

/** 시드 고정 난수 (mulberry32) */
export function mulberry32(seed) {
  let t = seed >>> 0;
  return function () {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

let toastHost;
export function toast(msg, kind = 'info', ms = 3600) {
  if (!toastHost) {
    toastHost = el('div', { class: 'toast-host', role: 'status', 'aria-live': 'polite' });
    document.body.append(toastHost);
  }
  const t = el('div', { class: `toast toast-${kind}` }, msg);
  toastHost.append(t);
  setTimeout(() => t.classList.add('out'), ms);
  setTimeout(() => t.remove(), ms + 400);
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/** Blob → ImageBitmap (세로·가로 최대 maxSide 로 축소) */
export async function blobToBitmap(blob, maxSide = 0) {
  const bmp = await createImageBitmap(blob);
  if (!maxSide || Math.max(bmp.width, bmp.height) <= maxSide) return bmp;
  const s = maxSide / Math.max(bmp.width, bmp.height);
  const w = Math.round(bmp.width * s);
  const h = Math.round(bmp.height * s);
  const out = await createImageBitmap(bmp, { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' });
  bmp.close();
  return out;
}

export function bitmapToCanvas(bmp, w = bmp.width, h = bmp.height) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  c.getContext('2d').drawImage(bmp, 0, 0, w, h);
  return c;
}

export function canvasToBlob(canvas, type = 'image/png', quality = 0.92) {
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('캔버스를 이미지로 바꾸지 못했습니다'))), type, quality)
  );
}

/** 썸네일 Blob 생성 */
export async function makeThumb(source, maxSide = 360) {
  const bmp = source instanceof Blob ? await createImageBitmap(source) : source;
  const s = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const c = bitmapToCanvas(bmp, Math.max(1, Math.round(bmp.width * s)), Math.max(1, Math.round(bmp.height * s)));
  return canvasToBlob(c, 'image/jpeg', 0.82);
}

export function fmtTime(sec) {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  return `${m}:${(s % 60).toFixed(1).padStart(4, '0')}`;
}

export function fmtBytes(n) {
  if (n > 1e9) return (n / 1e9).toFixed(2) + ' GB';
  if (n > 1e6) return (n / 1e6).toFixed(1) + ' MB';
  if (n > 1e3) return (n / 1e3).toFixed(0) + ' KB';
  return n + ' B';
}

/** 아주 작은 이벤트 허브 */
export function createEmitter() {
  const map = new Map();
  return {
    on(ev, fn) {
      if (!map.has(ev)) map.set(ev, new Set());
      map.get(ev).add(fn);
      return () => map.get(ev).delete(fn);
    },
    emit(ev, data) {
      for (const fn of map.get(ev) || []) fn(data);
    },
  };
}

export const bus = createEmitter();

export function hasWebGPU() {
  return typeof navigator !== 'undefined' && 'gpu' in navigator;
}
