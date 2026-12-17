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

/**
 * 영상이 t(초) 시각의 장면을 그릴 수 있게 올릴 때까지 기다린다. 찾아가기(currentTime 을 바꾸기) "전에" 불러 두고, 'seeked' 뒤에 기다린다.
 * 'loadeddata'·'seeked' 가 왔어도 그려지는 장면이 아직 옛 것일 때가 있어서다 — 바쁜 PC에서 드물게, 이어 만들기의 이음 장면이
 * 영상의 첫 장면으로 찍힌 적이 있다. 알림(requestVideoFrameCallback)을 주지 않는 브라우저이거나 제때 오지 않으면 그대로 넘어간다.
 * 같은 시각으로 다시 찾아가면 브라우저가 장면을 새로 올리지 않아 알림도 오지 않는다(끝까지 기다렸다 넘어간다).
 */
export function frameShown(video, t, timeoutMs = 1000) {
  return new Promise((resolve) => {
    if (typeof video.requestVideoFrameCallback !== 'function') { resolve(); return; }
    let done = false;
    const finish = () => { done = true; clearTimeout(timer); resolve(); };
    const timer = setTimeout(finish, timeoutMs);
    const check = (_now, meta) => {
      if (done) return;
      if (Math.abs(meta.mediaTime - t) <= 0.25) finish();
      else video.requestVideoFrameCallback(check);
    };
    video.requestVideoFrameCallback(check);
  });
}

/**
 * 영상 Blob에서 한 장면을 캔버스로 꺼낸다. at: 'first'(첫 장면) | 'last'(마지막 장면)
 * @returns {Promise<{canvas:HTMLCanvasElement,width:number,height:number,duration:number}>}
 */
export async function videoFrame(blob, at = 'first') {
  const url = URL.createObjectURL(blob);
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.preload = 'auto';
  const once = (ev) => new Promise((resolve, reject) => {
    v.addEventListener(ev, resolve, { once: true });
    v.addEventListener('error', () => reject(new Error('이 브라우저가 영상을 읽지 못했습니다')), { once: true });
  });
  try {
    let shown = frameShown(v, 0);
    const loaded = once('loadeddata');
    v.src = url;
    await loaded;
    if (!Number.isFinite(v.duration)) {
      // 실시간 녹화(WebM)는 길이가 안 적혀 있다. 맨 끝으로 가 보면 길이가 잡힌다.
      const s = once('seeked');
      v.currentTime = 1e7;
      await s;
    }
    const duration = Number.isFinite(v.duration) ? v.duration : 0;
    const target = at === 'last' ? Math.max(0, duration - 0.02) : 0;
    if (Math.abs(v.currentTime - target) > 0.001) {
      shown = frameShown(v, target);
      const s = once('seeked');
      v.currentTime = target;
      await s;
    }
    await shown;
    const canvas = document.createElement('canvas');
    canvas.width = v.videoWidth;
    canvas.height = v.videoHeight;
    if (!canvas.width || !canvas.height) throw new Error('이 브라우저가 영상을 읽지 못했습니다');
    canvas.getContext('2d').drawImage(v, 0, 0);
    return { canvas, width: canvas.width, height: canvas.height, duration };
  } finally {
    v.removeAttribute('src');
    v.load();
    URL.revokeObjectURL(url);
  }
}

/** 이미지를 목표 크기에 꽉 차게(가운데 기준으로 잘라) 맞춘 PNG Blob */
export async function coverResize(blob, width, height) {
  const bmp = await createImageBitmap(blob);
  const s = Math.max(width / bmp.width, height / bmp.height);
  const w = bmp.width * s;
  const h = bmp.height * s;
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, (width - w) / 2, (height - h) / 2, w, h);
  bmp.close();
  return canvasToBlob(c, 'image/png');
}

/** 파일 내용으로 만든 짧은 이름표(16진수 16자). 같은 그림은 늘 같은 값이 나온다. */
export async function blobHash(blob) {
  try {
    const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
    return [...new Uint8Array(digest).slice(0, 8)].map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return `${blob.size.toString(16)}${Math.random().toString(16).slice(2, 10)}`; // 보안 연결이 아니면 해시 기능이 없다
  }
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
