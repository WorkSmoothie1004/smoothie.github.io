// 로컬 WebGPU 이미지 엔진 (SD-Turbo). 실제 연산은 sdturbo.worker.js 에서 한다.
import { hasWebGPU } from '../lib/util.js';

let worker = null;
let seq = 0;
const pending = new Map();
let statusCb = null;

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./sdturbo.worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => {
    const m = e.data;
    if (m.type === 'progress') {
      const pct = Math.min(99, Math.round((m.loaded / m.total) * 100));
      statusCb?.(`${m.message}… ${pct}% (처음 한 번만)`);
    } else if (m.type === 'status') statusCb?.(m.message);
    else if (m.type === 'ready') localEngine.loaded = true;
    else if (m.type === 'done') {
      pending.get(m.id)?.resolve(m.blob);
      pending.delete(m.id);
    } else if (m.type === 'error') {
      pending.get(m.id)?.reject(new Error(m.message));
      pending.delete(m.id);
    }
  };
  worker.onerror = (e) => {
    for (const p of pending.values()) p.reject(new Error(e.message || '로컬 엔진 워커 오류'));
    pending.clear();
    worker = null;
    localEngine.loaded = false;
  };
  return worker;
}

function call(msg) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    getWorker().postMessage({ ...msg, id });
  });
}

export const localEngine = {
  id: 'local',
  name: '브라우저 안에서 직접 생성 (WebGPU)',
  note: '서버 없이 내 컴퓨터의 GPU로 직접 그립니다. 처음 한 번 약 2.4GB 모델을 내려받으며, 데스크톱 Chrome/Edge와 그래픽 메모리 4GB 이상을 권장합니다. 512×512로 생성됩니다.',
  loaded: false,
  supported: hasWebGPU,

  /** 이 기기에서 로컬 엔진을 쓸 수 있는지 미리 확인 (모델을 받기 전에) */
  async check() {
    if (!hasWebGPU()) return { ok: false, reason: '이 브라우저는 WebGPU를 지원하지 않습니다 (데스크톱 Chrome·Edge 권장).' };
    try {
      const adapter = await navigator.gpu.requestAdapter();
      if (!adapter) return { ok: false, reason: '사용 가능한 GPU를 찾지 못했습니다.' };
      if (!adapter.features.has('shader-f16')) return { ok: false, reason: '이 기기의 GPU는 필요한 기능(shader-f16)을 지원하지 않습니다.' };
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: 'GPU 확인 실패: ' + e.message };
    }
  },
  size: 512,

  /** @returns {Promise<Blob>} 512×512 PNG */
  async generate({ prompt, seed, signal, onStatus }) {
    if (!hasWebGPU()) throw new Error('이 브라우저는 WebGPU를 지원하지 않습니다. 무료 클라우드 엔진을 사용해 주세요.');
    if (signal?.aborted) throw new DOMException('취소했습니다', 'AbortError');
    statusCb = onStatus || null;
    return call({ type: 'generate', prompt, seed });
  },
};
