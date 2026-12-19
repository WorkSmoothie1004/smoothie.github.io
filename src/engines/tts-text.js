// 내레이션(글 → 목소리)에 넣을 글을 다듬는 곳. 워커와 화면이 함께 쓴다(DOM을 쓰지 않는다).
//
// 다듬는 규칙과 조각 나누는 방법은 Supertonic 공식 예시(web/helper.js)를 따랐다.
// 그 예시 코드는 MIT 라이선스다:
//   Copyright (c) 2025 Supertone Inc.
//   Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
//   associated documentation files (the "Software"), to deal in the Software without restriction, including
//   without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
//   copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the
//   following conditions: The above copyright notice and this permission notice shall be included in all
//   copies or substantial portions of the Software.
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT
//   LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO
//   EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
//   IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR
//   THE USE OR OTHER DEALINGS IN THE SOFTWARE.

/** 화면에서 고를 수 있는 말(언어). 모델은 31개 말을 안다고 하지만, 만든 목소리를 음성 인식으로 되받아 적어 본 것만 내놓는다. */
export const TTS_LANGS = [
  { id: 'auto', label: '자동' },
  { id: 'ko', label: '한국어' },
  { id: 'en', label: '영어' },
  { id: 'ja', label: '일본어' },
];

/** 한 번에 받는 글의 길이 한계 (글자 수) */
export const TTS_MAX_CHARS = 1500;

const HANGUL = /[\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF]/g;
const KANA = /[\u3040-\u30FF]/g;
const LATIN = /[A-Za-z]/g;
const count = (text, re) => (text.match(re) || []).length;

/** 글에 가장 많이 쓰인 글자로 말을 가린다. 한글이 조금이라도 있으면 한국어(영어 낱말이 섞인 한국어 글이 흔하다). */
export function detectLang(text) {
  const s = String(text || '');
  if (count(s, HANGUL) > 0) return 'ko';
  if (count(s, KANA) > 0) return 'ja';
  if (count(s, LATIN) > 0) return 'en';
  return 'ko';
}

const EMOJI = /[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F700}-\u{1F77F}\u{1F780}-\u{1F7FF}\u{1F800}-\u{1F8FF}\u{1F900}-\u{1F9FF}\u{1FA00}-\u{1FA6F}\u{1FA70}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{1F1E6}-\u{1F1FF}]+/gu;
const SWAPS = [
  ['–', '-'], ['‑', '-'], ['—', '-'], ['_', ' '],
  ['\u201C', '"'], ['\u201D', '"'], ['\u2018', "'"], ['\u2019', "'"], ['´', "'"], ['`', "'"],
  ['[', ' '], [']', ' '], ['|', ' '], ['/', ' '], ['#', ' '], ['→', ' '], ['←', ' '],
];
const ENDS_OK = /[.!?;:,'"')\]}…。」』】〉》›»]$/;

/**
 * 조각 하나를 모델에 넣을 모양으로 다듬는다: 자모로 풀기(NFKD), 이모지·기호 정리, 끝에 마침표, 말 표시(<ko>…</ko>).
 * 캐릭터를 부르는 `@이름`은 이름만 읽게 한다(공식 예시는 @ 를 " at "으로 바꾸지만 한국어 글에서는 어색하다).
 */
export function prepareText(text, lang) {
  let s = String(text || '').replace(/@(?=[\p{L}\p{N}])/gu, '').normalize('NFKD').replace(EMOJI, '');
  for (const [a, b] of SWAPS) s = s.replaceAll(a, b);
  s = s.replace(/[♥☆♡©\\]/g, '');
  s = s.replaceAll('@', ' at ').replaceAll('e.g.,', 'for example, ').replaceAll('i.e.,', 'that is, ');
  s = s.replace(/ ([,.!?;:'])/g, '$1');
  s = s.replace(/"{2,}/g, '"').replace(/'{2,}/g, "'");
  s = s.replace(/\s+/g, ' ').trim();
  if (!s) return '';
  if (!ENDS_OK.test(s)) s += '.';
  return `<${lang}>${s}</${lang}>`;
}

/** 읽을 글자가 하나도 없으면(기호·이모지뿐) true */
export function isBlankText(text) {
  return !/[\p{L}\p{N}]/u.test(String(text || ''));
}

/**
 * 긴 글을 모델이 한 번에 읽을 수 있는 조각으로 나눈다. 문단(빈 줄) → 문장(. ! ? 뒤) → 그래도 길면 쉼표·띄어쓰기에서 자른다.
 * 한국어·일본어는 한 조각 120자, 나머지는 300자.
 */
export function chunkText(text, lang) {
  const max = lang === 'ko' || lang === 'ja' ? 120 : 300;
  const out = [];
  const push = (s) => { const t = s.trim(); if (t && !isBlankText(t)) out.push(t); };
  for (const para of String(text || '').trim().split(/\n\s*\n+/)) {
    const sentences = para.replace(/\s*\n\s*/g, ' ').trim().split(/(?<=[.!?。！？…])\s+/);
    let cur = '';
    for (let s of sentences) {
      while (s.length > max) {
        // 문장 하나가 너무 길면 쉼표나 띄어쓰기에서 끊는다
        const head = s.slice(0, max);
        const cut = Math.max(head.lastIndexOf(', '), head.lastIndexOf('、'), head.lastIndexOf(' '));
        const at = cut > max * 0.4 ? cut + 1 : max;
        if (cur) { push(cur); cur = ''; }
        push(s.slice(0, at));
        s = s.slice(at).trim();
      }
      if (!s) continue;
      if (cur && cur.length + s.length + 1 > max) { push(cur); cur = s; }
      else cur = cur ? `${cur} ${s}` : s;
    }
    push(cur);
  }
  return out;
}

/** 16비트 모노 WAV 파일로 만든다 (-1~1 을 벗어난 값은 자른다) */
export function pcmToWav(pcm, sampleRate) {
  const n = pcm.length;
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const str = (off, s) => { for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVEfmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const x = Math.max(-1, Math.min(1, pcm[i]));
    v.setInt16(44 + i * 2, Math.round(x * 32767), true);
  }
  return new Blob([buf], { type: 'audio/wav' });
}
