// 내레이션 워커: 글을 목소리로 바꾼다. Supertonic 3(공개 음성 합성 모델, ONNX)을 브라우저 안에서 ONNX Runtime Web(WASM, CPU)으로 돌린다.
// 글은 어디로도 보내지 않는다. 모델 파일(약 400MB)은 Hugging Face에서 처음 한 번 내려받아 Cache Storage에 넣어 둔다.
// 모델 라이선스는 OpenRAIL-M(쓰임 제한 있음) — 화면에서 알린다. 추론 순서는 공식 예시(web/helper.js, MIT)를 따랐다.

import { prepareText, chunkText } from './tts-text.js';

const ORT_URL = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort.webgpu.bundle.min.mjs';
// 원래 저장소(supertone-inc)는 개발이 끝나 보관 처리됐고, 모델은 보관용 저장소에 있다. 판(revision)을 고정해서 받는다.
const REPO = 'https://huggingface.co/supertone-oss-archive/supertonic-3/resolve/aafc6e32416a594460b32413efc49d7fe4ce6d46';
const MODELS = [
  { key: 'dp', path: 'onnx/duration_predictor.onnx', size: 3700147 },
  { key: 'enc', path: 'onnx/text_encoder.onnx', size: 36416150 },
  { key: 'est', path: 'onnx/vector_estimator.onnx', size: 256534781 },
  { key: 'voc', path: 'onnx/vocoder.onnx', size: 101424195 },
];
const TOTAL_BYTES = MODELS.reduce((a, m) => a + m.size, 0);
const CACHE_NAME = 'smoothie-tts-v1';
const GAP = 0.3; // 조각 사이 쉬는 시간(초)
const QUIET = 0.01; // 이보다 작은 소리는 조용한 것으로 본다 (-40dB)
const EDGE = 0.04; // 앞뒤 조용한 부분을 잘라 낼 때 남겨 두는 여유(초)
const PAD = 0.7; // 모델이 말 앞뒤에 두는 조용한 부분(초). 빠르기를 바꿔도 이만큼은 줄이지 않는다
const SHORT_EXTRA = 0.45; // 예상 길이 2초 안쪽의 짧은 글에 더 주는 시간(초). 4초부터는 0

let ort = null;
let sessions = null;
let cfg = null;
let indexer = null;
let loading = null;
const styles = new Map();
const cancelled = new Set();

const post = (msg, transfer) => self.postMessage(msg, transfer || []);
const aborted = () => Object.assign(new Error('취소했습니다'), { name: 'AbortError' });
const offline = () => new Error('인터넷에서 목소리 모델을 받아 오지 못했습니다. 연결을 확인하고 다시 눌러 주세요.');

async function openCache() {
  try { return await caches.open(CACHE_NAME); } catch { return null; } // 캐시를 못 쓰는 환경이면 그냥 내려받는다
}

/** 받아 둔 것이 있으면 그것을 쓰고, 없으면 내려받아 넣어 둔다. onChunk(바이트 수)로 진행을 알린다. */
async function fetchCached(url, onChunk, expectedSize = 0) {
  const cache = await openCache();
  const hit = cache ? await cache.match(url).catch(() => null) : null;
  if (hit) {
    const buf = await hit.arrayBuffer();
    onChunk?.(buf.byteLength);
    return new Uint8Array(buf);
  }
  const res = await fetch(url).catch(() => { throw offline(); });
  if (!res.ok) throw new Error(`목소리 모델을 내려받지 못했습니다 (${res.status})`);
  const expected = Number(res.headers.get('content-length')) || expectedSize;
  const reader = res.body.getReader();
  let buf = expected ? new Uint8Array(expected) : null; // 크기를 알면 미리 잡아 메모리 사용을 절반으로 줄인다
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read().catch(() => { throw offline(); });
      if (done) break;
      if (buf && size + value.byteLength <= buf.byteLength) buf.set(value, size);
      else {
        if (buf) { chunks.push(buf.subarray(0, size)); buf = null; }
        chunks.push(value);
      }
      size += value.byteLength;
      onChunk?.(value.byteLength); // 취소했으면 여기서 멈춘다
    }
  } catch (err) {
    reader.cancel().catch(() => {}); // 남은 내려받기를 끊는다
    throw err;
  }
  if (!buf) {
    buf = new Uint8Array(size);
    let off = 0;
    for (const c of chunks) { buf.set(c, off); off += c.byteLength; }
  } else if (size < buf.byteLength) buf = buf.slice(0, size);
  if (expectedSize && size !== expectedSize) throw new Error('목소리 모델 파일이 다 내려오지 않았습니다. 다시 눌러 주세요.');
  if (cache) cache.put(url, new Response(buf, { headers: { 'content-type': 'application/octet-stream' } })).catch(() => {});
  return buf;
}

const fetchJson = async (path) => JSON.parse(new TextDecoder().decode(await fetchCached(`${REPO}/${path}`)));

async function load(id) {
  let got = 0;
  let last = 0;
  const onChunk = (n) => {
    if (cancelled.has(id)) throw aborted();
    got += n;
    const now = Date.now();
    if (now - last > 200 || got >= TOTAL_BYTES) { last = now; post({ type: 'download', id, loaded: Math.min(got, TOTAL_BYTES), total: TOTAL_BYTES }); }
  };
  ort ||= await import(ORT_URL).catch(() => { throw offline(); });
  [cfg, indexer] = await Promise.all([fetchJson('onnx/tts.json'), fetchJson('onnx/unicode_indexer.json')]);
  const made = {};
  for (const m of MODELS) {
    const bytes = await fetchCached(`${REPO}/${m.path}`, onChunk, m.size);
    if (cancelled.has(id)) throw aborted();
    if (got >= TOTAL_BYTES) post({ type: 'loading', id });
    made[m.key] = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
  }
  sessions = made;
}

async function loadStyle(voice) {
  if (styles.has(voice)) return styles.get(voice);
  const j = await fetchJson(`voice_styles/${voice}.json`);
  const tensor = (s) => new ort.Tensor('float32', Float32Array.from(s.data.flat(Infinity)), s.dims);
  const style = { ttl: tensor(j.style_ttl), dp: tensor(j.style_dp) };
  styles.set(voice, style);
  return style;
}

/** 씨앗 값으로 같은 난수를 다시 만들 수 있게 한다 (같은 글·목소리·씨앗이면 같은 소리) */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 조각 하나를 소리로. 돌려주는 것은 그 조각의 PCM(Float32Array, 모델의 샘플레이트) */
async function synthChunk(text, lang, style, steps, speed, rand, onStep) {
  const prepared = prepareText(text, lang);
  const n = prepared.length;
  const ids = new BigInt64Array(n);
  for (let i = 0; i < n; i++) {
    const cp = prepared.codePointAt(i);
    ids[i] = BigInt(cp < indexer.length ? indexer[cp] : -1);
  }
  const textIds = new ort.Tensor('int64', ids, [1, n]);
  const textMask = new ort.Tensor('float32', new Float32Array(n).fill(1), [1, 1, n]);

  const dp = await sessions.dp.run({ text_ids: textIds, style_dp: style.dp, text_mask: textMask });
  // 모델이 예상한 길이에는 말 앞뒤의 조용한 부분(PAD)이 들어 있다. 전체를 빠르기로 나누면 짧은 글은 말할 시간이 모자라
  // 뒷말이 빠진다("네, 좋아요."가 "네"로 끝난다 — 음성 인식으로 확인). 말하는 부분만 빠르기로 나누고, 짧은 글에는 여유를 더 준다.
  const raw = Number(dp.duration.data[0]);
  const seconds = Math.max(0, raw - PAD) / speed + PAD + SHORT_EXTRA * Math.min(1, Math.max(0, (4 - raw) / 2));
  const enc = await sessions.enc.run({ text_ids: textIds, style_ttl: style.ttl, text_mask: textMask });

  const sr = cfg.ae.sample_rate;
  const chunk = cfg.ae.base_chunk_size * cfg.ttl.chunk_compress_factor;
  const wavLen = Math.floor(seconds * sr);
  const len = Math.max(1, Math.floor((wavLen + chunk - 1) / chunk));
  const dim = cfg.ttl.latent_dim * cfg.ttl.chunk_compress_factor;
  let xt = new Float32Array(dim * len);
  for (let i = 0; i < xt.length; i++) {
    const u1 = Math.max(0.0001, rand());
    xt[i] = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * rand());
  }
  const latentMask = new ort.Tensor('float32', new Float32Array(len).fill(1), [1, 1, len]);
  const totalStep = new ort.Tensor('float32', new Float32Array([steps]), [1]);
  for (let s = 0; s < steps; s++) {
    onStep(s);
    const out = await sessions.est.run({
      noisy_latent: new ort.Tensor('float32', xt, [1, dim, len]),
      text_emb: enc.text_emb,
      style_ttl: style.ttl,
      latent_mask: latentMask,
      text_mask: textMask,
      current_step: new ort.Tensor('float32', new Float32Array([s]), [1]),
      total_step: totalStep,
    });
    xt = Float32Array.from(out.denoised_latent.data);
  }
  const voc = await sessions.voc.run({ latent: new ort.Tensor('float32', xt, [1, dim, len]) });
  const wav = voc.wav_tts.data;
  return trimQuiet(wav.subarray(0, Math.min(wav.length, wavLen)), sr); // 모델이 예상한 길이 뒤는 덧붙은 꼬리라 잘라 낸다
}

/** 앞뒤의 조용한 부분을 잘라 낸다. 모델은 말 앞뒤로 0.5초 남짓 쉬는데, 그대로 두면 타임라인에 얹은 자리보다 늦게 말이 나온다. */
function trimQuiet(wav, sr) {
  let a = 0;
  let b = wav.length - 1;
  while (a < b && Math.abs(wav[a]) < QUIET) a++;
  while (b > a && Math.abs(wav[b]) < QUIET) b--;
  if (b - a < sr * 0.05) return wav; // 통째로 조용하면 그대로 둔다
  const pad = Math.floor(EDGE * sr);
  return wav.subarray(Math.max(0, a - pad), Math.min(wav.length, b + 1 + pad));
}

async function synth({ id, text, lang, voice, speed, steps, seed }) {
  const style = await loadStyle(voice);
  const chunks = chunkText(text, lang);
  if (!chunks.length) throw new Error('읽을 글이 없습니다');
  const rand = rng(seed);
  const sr = cfg.ae.sample_rate;
  const gap = Math.floor(GAP * sr);
  const parts = [];
  let total = 0;
  for (let c = 0; c < chunks.length; c++) {
    const wav = await synthChunk(chunks[c], lang, style, steps, speed, rand, (s) => {
      if (cancelled.has(id)) throw aborted();
      post({ type: 'progress', id, done: c * steps + s, total: chunks.length * steps, chunk: c + 1, chunks: chunks.length });
    });
    if (cancelled.has(id)) throw aborted();
    parts.push(wav);
    total += wav.length + (c ? gap : 0);
  }
  const pcm = new Float32Array(total);
  let off = 0;
  parts.forEach((p, i) => { if (i) off += gap; pcm.set(p, off); off += p.length; });
  return { pcm, sampleRate: sr, chunks: chunks.length };
}

async function handle(job) {
  try {
    if (cancelled.has(job.id)) throw aborted();
    if (!sessions) {
      loading ||= load(job.id);
      await loading;
    }
    const res = await synth(job);
    post({ type: 'result', id: job.id, ...res }, [res.pcm.buffer]);
  } catch (err) {
    if (!sessions) loading = null;
    post({ type: 'error', id: job.id, name: err?.name || 'Error', message: String(err?.message || err) });
  } finally {
    cancelled.delete(job.id);
  }
}

/** 모델 파일을 이미 받아 두었는지 (받기 전에 크기를 알리고 물어보려고) */
async function isCached() {
  const cache = await openCache();
  if (!cache) return false;
  for (const m of MODELS) if (!(await cache.match(`${REPO}/${m.path}`).catch(() => null))) return false;
  return true;
}

// 한 번에 하나씩 처리. 취소 요청은 줄을 서지 않고 바로 반영한다.
let chain = Promise.resolve();
self.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'cancel') cancelled.add(m.id);
  else if (m.type === 'cached') isCached().then((cached) => post({ type: 'cached', id: m.id, cached: cached || !!sessions }));
  else chain = chain.then(() => handle(m));
};
