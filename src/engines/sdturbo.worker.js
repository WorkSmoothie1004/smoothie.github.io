// 로컬 이미지 생성 워커: SD-Turbo(1스텝 확산 모델)를 WebGPU로 브라우저 안에서 직접 실행한다.
// 서버·API 키·비용이 전혀 없다. 모델(약 2.4GB)은 처음 한 번만 내려받아 브라우저 캐시에 저장된다.
// 파이프라인은 Microsoft onnxruntime-web SD-Turbo 예제와 같은 구조: CLIP 텍스트 인코더 → UNet(1스텝) → VAE 디코더.

const ORT_URL = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort.webgpu.bundle.min.mjs';
const TRANSFORMERS_URL = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js';
const MODEL_BASE = 'https://huggingface.co/schmuell/sd-turbo-ort-web/resolve/main';
const CACHE_NAME = 'smoothie-models-v1';

const MODELS = {
  text_encoder: { url: 'text_encoder/model.onnx', bytes: 1.7e9, opt: { freeDimensionOverrides: { batch_size: 1 } } },
  unet: { url: 'unet/model.onnx', bytes: 6.4e8, opt: { freeDimensionOverrides: { batch_size: 1, num_channels: 4, height: 64, width: 64, sequence_length: 77 } } },
  vae_decoder: { url: 'vae_decoder/model.onnx', bytes: 9.5e7, opt: { freeDimensionOverrides: { batch_size: 1, num_channels_latent: 4, height_latent: 64, width_latent: 64 } } },
};
const TOTAL_BYTES = Object.values(MODELS).reduce((a, m) => a + m.bytes, 0);

let ort = null;
let tokenizer = null;
const sessions = {};
let loaded = false;
let loading = null;

const post = (msg, transfer) => self.postMessage(msg, transfer || []);

async function fetchCached(url, onChunk) {
  let cache = null;
  try {
    cache = await caches.open(CACHE_NAME);
    const hit = await cache.match(url);
    if (hit) {
      const buf = await hit.arrayBuffer();
      onChunk(buf.byteLength);
      return buf;
    }
  } catch {
    cache = null; // 캐시를 못 쓰는 환경이면 그냥 내려받는다
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`모델 내려받기 실패 (${res.status})`);
  const reader = res.body.getReader();
  const expected = Number(res.headers.get('content-length')) || 0;
  let buf = expected ? new Uint8Array(expected) : null; // 크기를 알면 미리 잡아 메모리 사용을 절반으로 줄인다
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (buf && size + value.byteLength <= buf.byteLength) buf.set(value, size);
    else {
      if (buf) { chunks.push(buf.subarray(0, size)); buf = null; }
      chunks.push(value);
    }
    size += value.byteLength;
    onChunk(value.byteLength);
  }
  if (!buf) {
    buf = new Uint8Array(size);
    let off = 0;
    for (const c of chunks) { buf.set(c, off); off += c.byteLength; }
  } else if (size < buf.byteLength) {
    buf = buf.slice(0, size);
  }
  if (cache) {
    cache.put(url, new Response(buf, { headers: { 'content-type': 'application/octet-stream' } })).catch(() => {});
  }
  return buf.buffer;
}

async function load() {
  if (!('gpu' in navigator)) throw new Error('이 브라우저는 WebGPU를 지원하지 않습니다');
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) throw new Error('사용 가능한 GPU를 찾지 못했습니다');
  // 이 모델은 반정밀도(fp16) 가중치라 GPU가 shader-f16 을 지원해야 한다. 2.4GB를 받기 전에 먼저 확인한다.
  if (!adapter.features.has('shader-f16')) {
    throw new Error('이 기기의 GPU는 이 모델에 필요한 기능(shader-f16)을 지원하지 않습니다. 무료 클라우드 엔진을 사용해 주세요.');
  }

  post({ type: 'status', message: '실행 엔진을 불러오는 중…' });
  ort = await import(ORT_URL);
  const tf = await import(TRANSFORMERS_URL);
  tf.env.allowLocalModels = false;
  tokenizer = await tf.AutoTokenizer.from_pretrained('Xenova/clip-vit-base-patch16');
  tokenizer.pad_token_id = 0;

  const baseOpt = {
    executionProviders: ['webgpu'],
    enableMemPattern: false,
    enableCpuMemArena: false,
    extra: {
      session: {
        disable_prepacking: '1',
        use_device_allocator_for_initializers: '1',
        use_ort_model_bytes_directly: '1',
        use_ort_model_bytes_for_initializers: '1',
      },
    },
  };
  let got = 0;
  for (const [name, m] of Object.entries(MODELS)) {
    const buf = await fetchCached(`${MODEL_BASE}/${m.url}`, (n) => {
      got += n;
      post({ type: 'progress', loaded: got, total: TOTAL_BYTES, message: `모델 내려받는 중 (${name})` });
    });
    post({ type: 'status', message: `모델 준비 중 (${name})… 잠시 멈춘 것처럼 보일 수 있어요` });
    const opt = { ...baseOpt, ...m.opt };
    if (name === 'text_encoder') opt.preferredOutputLocation = { last_hidden_state: 'gpu-buffer' };
    sessions[name] = await ort.InferenceSession.create(buf, opt);
  }
  loaded = true;
}

function mulberry32(seed) {
  let t = seed >>> 0;
  return function () {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function randnLatents(size, sigma, seed) {
  const rand = mulberry32(seed);
  const data = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    const u = Math.max(rand(), 1e-7);
    const v = rand();
    data[i] = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v) * sigma;
  }
  return data;
}

async function generate({ prompt, seed }) {
  const sigma = 14.6146;
  const vaeScale = 0.18215;
  const shape = [1, 4, 64, 64];

  const { input_ids } = await tokenizer(prompt, { padding: true, max_length: 77, truncation: true, return_tensor: false });
  const ids = Int32Array.from(input_ids.flat ? input_ids.flat() : input_ids);
  const enc = await sessions.text_encoder.run({ input_ids: new ort.Tensor('int32', ids, [1, ids.length]) });
  const hidden = enc.last_hidden_state;

  const latent = randnLatents(4 * 64 * 64, sigma, seed);
  const scaled = new Float32Array(latent.length);
  const div = Math.sqrt(sigma * sigma + 1);
  for (let i = 0; i < latent.length; i++) scaled[i] = latent[i] / div;

  const unetOut = await sessions.unet.run({
    sample: new ort.Tensor('float32', scaled, shape),
    timestep: new ort.Tensor('int64', [999n], [1]),
    encoder_hidden_states: hidden,
  });
  hidden.dispose?.();
  const eps = unetOut.out_sample.data;

  // 오일러 1스텝: sigma → 0
  const next = new Float32Array(latent.length);
  for (let i = 0; i < latent.length; i++) next[i] = (latent[i] - sigma * eps[i]) / vaeScale;

  const vae = await sessions.vae_decoder.run({ latent_sample: new ort.Tensor('float32', next, shape) });
  const t = vae.sample;
  const [, , h, w] = t.dims;
  const d = t.data;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = (d[i] / 2 + 0.5) * 255;
    rgba[i * 4 + 1] = (d[w * h + i] / 2 + 0.5) * 255;
    rgba[i * 4 + 2] = (d[2 * w * h + i] / 2 + 0.5) * 255;
    rgba[i * 4 + 3] = 255;
  }
  const cv = new OffscreenCanvas(w, h);
  cv.getContext('2d').putImageData(new ImageData(rgba, w, h), 0, 0);
  return cv.convertToBlob({ type: 'image/png' });
}

let chain = Promise.resolve();
self.onmessage = (e) => {
  chain = chain.then(async () => {
    const { id, type } = e.data;
    try {
      if (!loaded) {
        loading ||= load();
        await loading;
        post({ type: 'ready' });
      }
      if (type === 'load') return post({ type: 'done', id });
      post({ type: 'status', message: '이미지를 그리는 중…' });
      const blob = await generate(e.data);
      post({ type: 'done', id, blob });
    } catch (err) {
      loading = null;
      post({ type: 'error', id, message: String(err?.message || err) });
    }
  });
};
