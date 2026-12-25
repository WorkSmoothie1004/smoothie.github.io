// 자막: 영상 위에 그리는 글자. 미리보기와 내보내기가 같은 그림(drawCaption)을 쓴다 — 한쪽만 고치지 않는다.
// DOM 에 기대지 않는 계산(자리 잡기·줄 나누기·SRT)은 여기 모아 점검에서 바로 부른다.
import { anchorOf } from './timeline.js';

/** 글자 크기: 화면의 짧은 변에 대한 비율 */
export const CAPTION_SIZES = [
  { id: 's', name: '작게', k: 0.044 },
  { id: 'm', name: '보통', k: 0.058 },
  { id: 'l', name: '크게', k: 0.076 },
];
export const CAPTION_POSITIONS = [
  { id: 'bottom', name: '아래' },
  { id: 'middle', name: '가운데' },
  { id: 'top', name: '위' },
];
export const CAPTION_LOOKS = [
  { id: 'outline', name: '테두리 글자' },
  { id: 'box', name: '검은 상자' },
  { id: 'pop', name: '노란 글자' },
];
/** 자막이 나타나고 사라지는 데 걸리는 시간(초) */
export const CAPTION_FADE = 0.12;
/** 새 자막의 기본 길이(초) */
export const CAPTION_DEFAULT = 2.5;
/** 한 화면에 보이는 줄 수의 한도. 넘는 글은 잘린다(자막을 나눠 쓰라고 화면에서 알린다) */
export const CAPTION_MAX_LINES = 4;
// 자막 글꼴: 사이트에 함께 싣는 Pretendard ExtraBold(SIL OFL 1.1, vendor/fonts). PC에 깔린 글꼴과 상관없이 같은 모양·같은 줄 나눔으로 찍힌다.
// 못 읽으면(파일이 빠졌거나 막혔으면) 뒤의 PC 글꼴로 그린다.
export const CAPTION_FONT_NAME = 'Smoothie Caption';
export const CAPTION_FONT_URL = new URL('../../vendor/fonts/Pretendard-ExtraBold.woff2', import.meta.url).href;
const FONT = `"${CAPTION_FONT_NAME}", "Pretendard", "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans KR", "Noto Sans CJK KR", system-ui, sans-serif`;
let fontJob = null;
let fontReady = false;
/** 함께 실은 글꼴을 쓸 수 있게 됐는가 (그리는 쪽이 캐시를 가를 때 쓴다) */
export const captionFontReady = () => fontReady;
/** 자막 글꼴을 읽어 온다. 여러 번 불러도 한 번만 읽고, 실패해도 던지지 않는다 → 됐는지(true/false)를 돌려준다 */
export function loadCaptionFont() {
  if (!fontJob) {
    fontJob = (async () => {
      try {
        const face = new FontFace(CAPTION_FONT_NAME, `url("${CAPTION_FONT_URL}")`, { weight: '800' });
        await face.load();
        document.fonts.add(face);
        fontReady = true;
      } catch {
        fontReady = false;
      }
      return fontReady;
    })();
  }
  return fontJob;
}

/**
 * 자막들이 타임라인의 언제 나오는지 계산한다(샷에 묶인 자막은 그 샷의 시작을 더한다). 묶인 샷이 없는 자막은 뺀다.
 * @param {Array<{text:string,start:number,end:number,shot?:string|null}>} captions
 * @param {Array<{shot:object,start:number}>} items layout(shots).items
 * @returns {Array<{cap:object,start:number,end:number}>} 시작 순
 */
export function placeCaptions(captions, items) {
  const out = [];
  for (const cap of captions) {
    const base = anchorOf(cap, items);
    if (base == null) continue;
    const start = Math.max(0, base + (Number(cap.start) || 0));
    const end = Math.max(start, base + (Number(cap.end) || 0));
    out.push({ cap, start, end });
  }
  return out.sort((a, b) => a.start - b.start);
}

/** 시각 t 에 보일 자막. 겹치면 나중에 시작한 것. @returns {{cap:object,text:string,alpha:number}|null} */
export function captionAt(placed, t) {
  let hit = null;
  for (const p of placed) {
    if (p.start > t) break;
    if (t < p.end && p.cap.text.trim()) hit = p;
  }
  if (!hit) return null;
  const alpha = Math.min(1, (t - hit.start) / CAPTION_FADE + 0.15, (hit.end - t) / CAPTION_FADE);
  return { cap: hit.cap, text: hit.cap.text, alpha: Math.max(0, alpha) };
}

/** 글을 폭에 맞춰 줄로 나눈다. 띄어쓰기에서 나누고, 한 낱말이 줄보다 길 때만 글자 사이에서 자른다. */
export function wrapText(measure, text, maxWidth) {
  const out = [];
  for (const para of String(text).split('\n')) {
    let line = '';
    for (let word of para.trim().split(/\s+/).filter(Boolean)) {
      const joined = line ? `${line} ${word}` : word;
      if (measure(joined) <= maxWidth) { line = joined; continue; }
      if (line) { out.push(line); line = ''; }
      let chars = Array.from(word);
      while (chars.length > 1 && measure(chars.join('')) > maxWidth) {
        let n = chars.length - 1;
        while (n > 1 && measure(chars.slice(0, n).join('')) > maxWidth) n--;
        out.push(chars.slice(0, n).join(''));
        chars = chars.slice(n);
      }
      word = chars.join('');
      line = word;
    }
    if (line) out.push(line);
  }
  return out;
}

/** 줄 수는 그대로 두고 줄 길이를 고르게 맞춘다(윗줄만 길고 아랫줄에 한 낱말만 남는 모양을 피한다). */
export function balancedLines(measure, text, maxWidth) {
  const base = wrapText(measure, text, maxWidth);
  if (base.length < 2 || String(text).includes('\n')) return base;
  let lo = maxWidth * 0.35;
  let hi = maxWidth;
  let best = base;
  for (let i = 0; i < 8; i++) {
    const mid = (lo + hi) / 2;
    const lines = wrapText(measure, text, mid);
    if (lines.length <= base.length) { best = lines; hi = mid; } else lo = mid;
  }
  return best;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/**
 * 자막 한 장을 투명한 캔버스에 그린다. 캔버스는 출력과 같은 크기여야 한다.
 * @param {CanvasRenderingContext2D} ctx
 * @param {{size?:string,pos?:string,look?:string}} [style]
 * @returns {{lines:string[], cut:boolean, top:number, bottom:number, size:number}} 그린 줄과 자리(점검·안내용). cut: 줄이 넘쳐 잘렸다
 */
export function drawCaption(ctx, width, height, text, style = {}) {
  ctx.clearRect(0, 0, width, height);
  const k = (CAPTION_SIZES.find((s) => s.id === style.size) || CAPTION_SIZES[1]).k;
  const size = Math.max(10, Math.round(Math.min(width, height) * k));
  ctx.font = `800 ${size}px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  const all = balancedLines((s) => ctx.measureText(s).width, text, width * 0.86);
  const lines = all.slice(0, CAPTION_MAX_LINES);
  const lineH = size * 1.34;
  const blockH = lineH * lines.length;
  // 세로 영상은 아래쪽을 앱 단추가 가리므로 더 띄운다
  const margin = height * (width < height ? 0.15 : 0.075);
  const top = style.pos === 'top' ? margin : style.pos === 'middle' ? (height - blockH) / 2 : height - margin - blockH;
  const cx = width / 2;
  const look = style.look || 'outline';
  if (look === 'box' && lines.length) {
    const padX = size * 0.55;
    const padY = size * 0.28;
    const w = Math.max(...lines.map((l) => ctx.measureText(l).width)) + padX * 2;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.66)';
    roundRect(ctx, cx - w / 2, top - padY, w, blockH + padY * 2, size * 0.3);
    ctx.fill();
  }
  lines.forEach((line, i) => {
    const y = top + lineH * (i + 0.5);
    if (look !== 'box') {
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.92)';
      ctx.lineWidth = size * 0.24;
      ctx.strokeText(line, cx, y);
    }
    ctx.fillStyle = look === 'pop' ? '#ffe14d' : '#ffffff';
    ctx.fillText(line, cx, y);
  });
  return { lines, cut: all.length > lines.length, top, bottom: top + blockH, size };
}

const srtTime = (sec) => {
  const ms = Math.max(0, Math.round(sec * 1000));
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
};

/** 자막 파일(SRT) 글. 유튜브 등에 따로 올릴 때 쓴다. */
export function toSrt(placed) {
  return placed
    .filter((p) => p.cap.text.trim() && p.end > p.start)
    .map((p, i) => `${i + 1}\n${srtTime(p.start)} --> ${srtTime(p.end)}\n${p.cap.text.trim()}\n`)
    .join('\n');
}
