// 내레이션: 글 → 목소리 (메인 스레드 쪽). 실제 계산은 tts.worker.js 가 한다.

import { detectLang, chunkText, isBlankText, pcmToWav, TTS_MAX_CHARS } from './tts-text.js';

export { TTS_LANGS, TTS_MAX_CHARS, detectLang } from './tts-text.js';

/** 내려받는 목소리 모델의 크기(안내용) */
export const TTS_MODEL_MB = 400;
export const TTS_LICENSE_URL = 'https://huggingface.co/supertone-oss-archive/supertonic-3/blob/main/LICENSE';

/** 목소리 10가지. 설명은 모델 만든 곳의 소개 글을 옮긴 것이다(직접 들어 보고 쓴 것이 아니다). */
export const TTS_VOICES = [
  { id: 'F1', label: '여자 1 · 차분하고 조금 낮은' },
  { id: 'F2', label: '여자 2 · 밝고 발랄한' },
  { id: 'F3', label: '여자 3 · 또렷한 아나운서' },
  { id: 'F4', label: '여자 4 · 또박또박 자신 있는' },
  { id: 'F5', label: '여자 5 · 다정하고 부드러운' },
  { id: 'M1', label: '남자 1 · 활기찬' },
  { id: 'M2', label: '남자 2 · 낮고 묵직한' },
  { id: 'M3', label: '남자 3 · 믿음직한 발표자' },
  { id: 'M4', label: '남자 4 · 부드럽고 앳된' },
  { id: 'M5', label: '남자 5 · 따뜻한 이야기꾼' },
];

export const TTS_SPEEDS = [
  { id: 0.9, label: '느리게' },
  { id: 1.05, label: '보통' },
  { id: 1.25, label: '빠르게' },
];

const STEPS = 8; // 소리를 다듬는 횟수 (공식 예시의 기본값)

let worker = null;
let seq = 0;
const jobs = new Map();

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./tts.worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => {
    const m = e.data;
    const job = jobs.get(m.id);
    if (!job) return;
    if (m.type === 'cached') {
      jobs.delete(m.id);
      job.resolve(m.cached);
    } else if (m.type === 'download') {
      const mb = (n) => Math.round(n / 1e6);
      job.onStatus?.(`목소리 모델을 내려받는 중… ${mb(m.loaded)} / ${mb(m.total)}MB (처음 한 번만)`, (m.loaded / m.total) * 0.5);
    } else if (m.type === 'loading') job.onStatus?.('목소리 모델을 준비하는 중…');
    else if (m.type === 'progress') {
      const part = m.chunks > 1 ? ` (${m.chunks}조각 중 ${m.chunk}번째)` : '';
      job.onStatus?.(`목소리를 만드는 중… ${Math.round((m.done / m.total) * 100)}%${part}`, m.done / m.total);
    } else if (m.type === 'result') {
      jobs.delete(m.id);
      job.resolve(m);
    } else if (m.type === 'error') {
      jobs.delete(m.id);
      job.reject(Object.assign(new Error(m.name === 'AbortError' ? '취소했습니다' : `목소리를 만들지 못했습니다: ${m.message}`), { name: m.name }));
    }
  };
  worker.onerror = (e) => {
    for (const j of jobs.values()) j.reject(new Error(`목소리를 만들지 못했습니다: ${e.message || '워커 오류'}`));
    jobs.clear();
    worker = null;
  };
  return worker;
}

/** 목소리 모델을 이미 받아 두었는지. 알 수 없으면 false(= 받아야 한다고 본다). */
export function ttsModelCached() {
  try {
    const w = getWorker();
    const id = ++seq;
    return new Promise((resolve) => {
      jobs.set(id, { resolve, reject: () => resolve(false) });
      w.postMessage({ type: 'cached', id });
    });
  } catch {
    return Promise.resolve(false);
  }
}

/** 이 글로 목소리를 만들 수 없으면 그 까닭을, 만들 수 있으면 ''를 돌려준다. (모델을 내려받기 전에 먼저 본다) */
export function narrationProblem(text) {
  const clean = String(text || '').trim();
  if (!clean || isBlankText(clean)) return '읽어 줄 글을 적어 주세요';
  if (clean.length > TTS_MAX_CHARS) return `글이 너무 깁니다 (${clean.length}자). ${TTS_MAX_CHARS}자까지 한 번에 만들 수 있어요 — 나눠서 만들어 주세요.`;
  return '';
}

/**
 * 글을 읽은 목소리를 만든다. 진행 상황은 onStatus(문구, 0~1)로 알린다.
 * @returns {Promise<{blob: Blob, seconds: number, sampleRate: number, lang: string, voice: string, seed: number, chunks: number}>}
 */
export async function narrate({ text, voice = 'F1', speed = 1.05, lang = 'auto', seed, signal, onStatus } = {}) {
  const clean = String(text || '').trim();
  const problem = narrationProblem(clean);
  if (problem) throw new Error(problem);
  if (!TTS_VOICES.some((v) => v.id === voice)) throw new Error(`모르는 목소리입니다: ${voice}`);
  const useLang = lang === 'auto' ? detectLang(clean) : lang;
  if (!chunkText(clean, useLang).length) throw new Error('읽어 줄 글을 적어 주세요');
  if (signal?.aborted) throw Object.assign(new Error('취소했습니다'), { name: 'AbortError' });
  const useSeed = Number.isFinite(seed) ? seed >>> 0 : Math.floor(Math.random() * 4294967296);
  const w = getWorker();
  const id = ++seq;
  const res = await new Promise((resolve, reject) => {
    const onAbort = () => w.postMessage({ type: 'cancel', id });
    signal?.addEventListener('abort', onAbort, { once: true });
    const finish = (fn) => (v) => { signal?.removeEventListener('abort', onAbort); fn(v); };
    jobs.set(id, { resolve: finish(resolve), reject: finish(reject), onStatus });
    w.postMessage({ type: 'synth', id, text: clean, lang: useLang, voice, speed, steps: STEPS, seed: useSeed });
  });
  return {
    blob: pcmToWav(res.pcm, res.sampleRate),
    seconds: res.pcm.length / res.sampleRate,
    sampleRate: res.sampleRate,
    lang: useLang,
    voice,
    seed: useSeed,
    chunks: res.chunks,
  };
}
