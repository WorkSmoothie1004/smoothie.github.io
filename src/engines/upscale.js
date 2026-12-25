// AI 확대 (메인 스레드 쪽). 실제 계산은 upscale.worker.js 가 한다.

export const UPSCALE_MAX_SIDE = 4096; // 결과의 긴 변 한계 (메모리와 GPU 텍스처 크기 때문)

/** 이 크기의 이미지에 쓸 수 있는 배율 목록 (2배, 4배). 이미 크면 빈 배열. */
export function upscaleFactors(width, height) {
  const long = Math.max(width, height);
  return [2, 4].filter((f) => long * f <= UPSCALE_MAX_SIDE);
}

let worker = null;
let seq = 0;
const jobs = new Map();

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./upscale.worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => {
    const m = e.data;
    const job = jobs.get(m.id);
    if (!job) return;
    if (m.type === 'loading') job.onStatus?.('확대 AI를 준비하는 중…');
    else if (m.type === 'progress') {
      const pct = m.total ? Math.round((m.done / m.total) * 100) : 0;
      job.onStatus?.(`AI로 확대하는 중… ${pct}% (${m.backend === 'webgpu' ? 'GPU' : 'CPU로 처리 중이라 조금 걸려요'})`, m.done / Math.max(1, m.total));
    } else if (m.type === 'result') {
      jobs.delete(m.id);
      job.resolve({ blob: m.blob, width: m.width, height: m.height, backend: m.backend });
    } else if (m.type === 'error') {
      jobs.delete(m.id);
      job.reject(Object.assign(new Error(m.name === 'AbortError' ? '취소했습니다' : `AI 확대에 실패했습니다: ${m.message}`), { name: m.name }));
    }
  };
  worker.onerror = (e) => {
    for (const j of jobs.values()) j.reject(new Error(`AI 확대에 실패했습니다: ${e.message || '워커 오류'}`));
    jobs.clear();
    worker = null;
  };
  return worker;
}

/**
 * 이미지를 factor(2 또는 4)배로 키운다. 진행 상황은 onStatus(문구, 0~1) 로 알린다.
 * @returns {Promise<{blob: Blob, width: number, height: number, backend: 'webgpu'|'wasm'}>}
 */
export async function upscaleImage(blob, { factor = 2, signal, onStatus } = {}) {
  const bitmap = await createImageBitmap(blob);
  if (!upscaleFactors(bitmap.width, bitmap.height).includes(factor)) {
    bitmap.close();
    throw new Error(`이 이미지는 ${factor}배로 키우기에는 너무 큽니다 (결과가 ${UPSCALE_MAX_SIDE}px를 넘음)`);
  }
  if (signal?.aborted) {
    bitmap.close();
    throw Object.assign(new Error('취소했습니다'), { name: 'AbortError' });
  }
  const w = getWorker();
  const id = ++seq;
  return new Promise((resolve, reject) => {
    const onAbort = () => w.postMessage({ type: 'cancel', id });
    signal?.addEventListener('abort', onAbort, { once: true });
    const finish = (fn) => (v) => { signal?.removeEventListener('abort', onAbort); fn(v); };
    jobs.set(id, { resolve: finish(resolve), reject: finish(reject), onStatus });
    // __smoothieForceGpu: 소프트웨어 GPU에서도 GPU 경로를 타게 한다 (점검용)
    w.postMessage({ id, bitmap, factor, forceGpu: !!globalThis.__smoothieForceGpu }, [bitmap]);
  });
}
