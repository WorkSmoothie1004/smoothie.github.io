// 번역 워커: 한국어 → 영어 번역 모델(opus-mt-ko-en, 약 120MB)을 브라우저 안에서 실행한다.
// 무료 이미지 모델은 영어 프롬프트를 훨씬 잘 알아듣기 때문에, 한국어로 쓴 프롬프트를 영어로 옮겨 보낸다.
// 문장이 짧아 CPU(WASM)로도 1초 안팎이면 끝난다. 모델은 처음 한 번만 내려받아 브라우저 캐시에 저장된다.

const TRANSFORMERS_URL = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js';
const MODEL_ID = 'Xenova/opus-mt-ko-en';

let tf = null;
let pipe = null;
let loading = null;

const post = (msg) => self.postMessage(msg);

async function load() {
  tf = await import(TRANSFORMERS_URL);
  tf.env.allowLocalModels = false;
  const files = new Map(); // 파일별 받은 양 → 전체 진행률
  pipe = await tf.pipeline('translation', MODEL_ID, {
    device: 'wasm',
    dtype: 'q8',
    progress_callback: (p) => {
      if (p.status !== 'progress' || !p.file || !p.total) return;
      files.set(p.file, [p.loaded, p.total]);
      let loaded = 0;
      let total = 0;
      for (const [l, t] of files.values()) { loaded += l; total += t; }
      post({ type: 'progress', loaded, total });
    },
  });
}

async function handle({ id, texts }) {
  try {
    if (!pipe) {
      loading ||= load();
      await loading;
    }
    const out = [];
    for (const t of texts) {
      const r = await pipe(t, { max_new_tokens: 128 });
      out.push(r[0]?.translation_text || '');
    }
    post({ type: 'result', id, texts: out });
  } catch (err) {
    if (!pipe) loading = null;
    post({ type: 'error', id, message: String(err?.message || err) });
  }
}

let chain = Promise.resolve();
self.onmessage = (e) => {
  chain = chain.then(() => handle(e.data));
};
