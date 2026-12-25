// AI 확대 워커: Real-ESRGAN(realesr-general-x4v3)을 브라우저 안에서 실행한다 (WebGPU 우선, 안 되면 WASM).
// 모델(약 4.9MB)은 사이트에 함께 들어 있어 외부 서버에 의존하지 않는다. 이미지는 어디로도 보내지 않는다.
// 큰 이미지는 한 변 320px 이하의 조각으로 고르게 나눠 처리하고, 조각마다 가장자리 여유분(PAD)을 더 넣었다가 잘라내 이음매가 보이지 않게 한다.

import { pickGpuAdapter } from './gpu.js';

const ORT_URL = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort.webgpu.bundle.min.mjs';
const MODEL_URL = new URL('../../vendor/models/realesr-general-x4v3.onnx', import.meta.url).href;
const MAX_CORE = 320; // 조각 하나가 맡는 영역의 최대 크기
const PAD = 12; // 조각 가장자리 여유분 (이만큼 더 넣고 결과에서는 잘라낸다)
const SCALE = 4; // 모델 배율

let ort = null;
let session = null;
let backend = null;
let loading = null;
const cancelled = new Set();

const post = (msg, transfer) => self.postMessage(msg, transfer || []);

async function load({ forceWasm = false, forceGpu = false } = {}) {
  ort ||= await import(ORT_URL);
  const res = await fetch(MODEL_URL);
  if (!res.ok) throw new Error(`확대 모델을 불러오지 못했습니다 (${res.status})`);
  const model = new Uint8Array(await res.arrayBuffer());
  if (!forceWasm && (await pickGpuAdapter({ allowSoftware: forceGpu }))) {
    try {
      session = await ort.InferenceSession.create(model, { executionProviders: ['webgpu'] });
      backend = 'webgpu';
      return;
    } catch (e) {
      console.warn('[upscale] WebGPU 초기화 실패, WASM으로 전환', e);
    }
  }
  session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'] });
  backend = 'wasm';
}

/** 원본에서 (x0-PAD, y0-PAD) 부터 tw×th 를 잘라 모델 입력(CHW, 0~1)으로 만든다. 바깥은 가장자리 픽셀로 채운다. */
function tileInput(src, W, H, x0, y0, tw, th, out) {
  const plane = tw * th;
  for (let ty = 0; ty < th; ty++) {
    const sy = Math.min(H - 1, Math.max(0, y0 - PAD + ty));
    for (let tx = 0; tx < tw; tx++) {
      const sx = Math.min(W - 1, Math.max(0, x0 - PAD + tx));
      const si = (sy * W + sx) * 4;
      const di = ty * tw + tx;
      out[di] = src[si] / 255;
      out[plane + di] = src[si + 1] / 255;
      out[plane * 2 + di] = src[si + 2] / 255;
    }
  }
}

/** 모델 출력(4배, CHW)에서 여유분을 뺀 가운데 vw×vh 영역을 factor 배 크기의 RGBA 로 옮긴다. factor 2 는 2×2 평균. */
function tileOutput(y, tw, th, vw, vh, factor) {
  const OW = tw * SCALE;
  const plane = OW * th * SCALE;
  const ow = vw * factor;
  const oh = vh * factor;
  const img = new ImageData(ow, oh);
  const d = img.data;
  const step = SCALE / factor; // 4배: 1, 2배: 2
  const off = PAD * SCALE;
  const norm = 255 / (step * step);
  for (let oy = 0; oy < oh; oy++) {
    for (let ox = 0; ox < ow; ox++) {
      let r = 0, g = 0, b = 0;
      for (let dy = 0; dy < step; dy++) {
        const row = (off + oy * step + dy) * OW + off + ox * step;
        for (let dx = 0; dx < step; dx++) {
          r += y[row + dx];
          g += y[plane + row + dx];
          b += y[plane * 2 + row + dx];
        }
      }
      const di = (oy * ow + ox) * 4;
      d[di] = r * norm; // Uint8ClampedArray 가 0~255 로 자르고 반올림한다
      d[di + 1] = g * norm;
      d[di + 2] = b * norm;
      d[di + 3] = 255;
    }
  }
  return img;
}

async function runTile(input, tw, th) {
  const out = await session.run({ input: new ort.Tensor('float32', input, [1, 3, th, tw]) });
  const t = out.output;
  return t.data instanceof Float32Array ? t.data : await t.getData();
}

async function upscale({ id, bitmap, factor }) {
  const W = bitmap.width;
  const H = bitmap.height;
  const srcCv = new OffscreenCanvas(W, H);
  const sctx = srcCv.getContext('2d', { willReadFrequently: true });
  sctx.fillStyle = '#fff'; // 투명한 부분은 흰색으로
  sctx.fillRect(0, 0, W, H);
  sctx.drawImage(bitmap, 0, 0);
  const src = sctx.getImageData(0, 0, W, H).data;

  // 이미지를 같은 크기의 조각으로 고르게 나눈다 (조각 크기가 하나뿐이라 GPU 셰이더를 한 번만 준비하면 된다)
  const cols = Math.ceil(W / MAX_CORE);
  const rows = Math.ceil(H / MAX_CORE);
  const cw = Math.ceil(W / cols);
  const ch = Math.ceil(H / rows);
  const tw = cw + PAD * 2;
  const th = ch + PAD * 2;
  const total = cols * rows;
  const outCv = new OffscreenCanvas(W * factor, H * factor);
  const octx = outCv.getContext('2d');
  const input = new Float32Array(3 * tw * th);
  let done = 0;
  post({ type: 'progress', id, done, total, backend });
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (cancelled.has(id)) throw Object.assign(new Error('취소했습니다'), { name: 'AbortError' });
      const x0 = c * cw;
      const y0 = r * ch;
      tileInput(src, W, H, x0, y0, tw, th, input);
      let y;
      try {
        y = await runTile(input, tw, th);
      } catch (err) {
        if (backend !== 'webgpu') throw err;
        // 일부 GPU 드라이버에서 실행 단계가 실패할 수 있다 → WASM으로 바꿔 같은 조각부터 계속
        console.warn('[upscale] WebGPU 실행 실패, WASM으로 재시도', err);
        await load({ forceWasm: true });
        y = await runTile(input, tw, th);
      }
      octx.putImageData(tileOutput(y, tw, th, Math.min(cw, W - x0), Math.min(ch, H - y0), factor), x0 * factor, y0 * factor);
      done++;
      post({ type: 'progress', id, done, total, backend });
    }
  }
  const blob = await outCv.convertToBlob({ type: 'image/jpeg', quality: 0.95 });
  return { blob, width: outCv.width, height: outCv.height };
}

async function handle(job) {
  try {
    if (!session) {
      post({ type: 'loading', id: job.id });
      loading ||= load({ forceGpu: job.forceGpu });
      await loading;
    }
    const res = await upscale(job);
    post({ type: 'result', id: job.id, backend, ...res });
  } catch (err) {
    if (!session) loading = null;
    post({ type: 'error', id: job.id, name: err?.name || 'Error', message: String(err?.message || err) });
  } finally {
    cancelled.delete(job.id);
    job.bitmap?.close?.();
  }
}

// 한 번에 하나씩 처리. 취소 요청은 줄을 서지 않고 바로 반영한다.
let chain = Promise.resolve();
self.onmessage = (e) => {
  if (e.data.type === 'cancel') cancelled.add(e.data.id);
  else chain = chain.then(() => handle(e.data));
};
