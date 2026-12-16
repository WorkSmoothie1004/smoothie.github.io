// 깊이 추정 워커: Depth Anything V2 Small 을 브라우저 안에서 실행한다 (WebGPU 우선, 안 되면 WASM).
// 서버로 이미지를 보내지 않으며, 모델은 처음 한 번만 내려받아 브라우저 캐시에 저장된다.

const TRANSFORMERS_URL = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js';
const MODEL_ID = 'onnx-community/depth-anything-v2-small';

let tf = null;
let pipe = null;
let backend = null;
let loading = null;

const post = (msg, transfer) => self.postMessage(msg, transfer || []);

async function createPipe(device, dtype) {
  return tf.pipeline('depth-estimation', MODEL_ID, {
    device,
    dtype,
    progress_callback: (p) => {
      if (p.status === 'progress' && p.file && /\.onnx/.test(p.file)) {
        post({ type: 'progress', loaded: p.loaded, total: p.total });
      }
    },
  });
}

async function load(forceWasm = false) {
  if (!tf) {
    tf = await import(TRANSFORMERS_URL);
    tf.env.allowLocalModels = false;
  }
  if (!forceWasm && 'gpu' in navigator) {
    try {
      const adapter = await navigator.gpu.requestAdapter();
      if (adapter) {
        pipe = await createPipe('webgpu', adapter.features.has('shader-f16') ? 'fp16' : 'fp32');
        backend = 'webgpu';
        return;
      }
    } catch (e) {
      console.warn('[depth] WebGPU 초기화 실패, WASM으로 전환', e);
    }
  }
  pipe = await createPipe('wasm', 'q8');
  backend = 'wasm';
}

async function run(bitmap) {
  const cv = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, 0);
  const { data, width, height } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
  const image = new tf.RawImage(data, width, height, 4);
  const out = await pipe(image);
  const d = out.depth; // 1채널 RawImage (원본 크기)
  return { width: d.width, height: d.height, data: new Uint8Array(d.data) };
}

async function handle({ id, bitmap }) {
  try {
    if (!pipe) {
      loading ||= load();
      await loading;
      post({ type: 'ready', backend });
    }
    let res;
    try {
      res = await run(bitmap);
    } catch (err) {
      if (backend !== 'webgpu') throw err;
      // 일부 GPU 드라이버에서 실행 단계가 실패할 수 있다 → WASM으로 한 번 더 시도
      console.warn('[depth] WebGPU 실행 실패, WASM으로 재시도', err);
      pipe = null;
      await load(true);
      post({ type: 'ready', backend });
      res = await run(bitmap);
    }
    post({ type: 'result', id, backend, ...res }, [res.data.buffer]);
  } catch (err) {
    loading = null;
    post({ type: 'error', id, message: String(err?.message || err) });
  } finally {
    bitmap?.close?.();
  }
}

// 한 번에 하나씩 처리 (같은 세션을 동시에 실행하면 오류가 난다)
let chain = Promise.resolve();
self.onmessage = (e) => {
  chain = chain.then(() => handle(e.data));
};
