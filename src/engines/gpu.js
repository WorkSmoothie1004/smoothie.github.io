// GPU 고르기 (워커에서도 쓴다).

/**
 * 쓸 만한 GPU(WebGPU 어댑터)를 돌려준다. 없으면 null.
 * CPU로 GPU를 흉내 내는 소프트웨어 어댑터(SwiftShader 등)는 WASM보다 훨씬 느리므로 없는 것으로 친다.
 * allowSoftware 를 주면 소프트웨어 어댑터도 돌려준다 (GPU 경로를 점검할 때만 쓴다).
 */
export async function pickGpuAdapter({ allowSoftware = false } = {}) {
  if (!('gpu' in navigator)) return null;
  try {
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return null;
    const info = adapter.info || {};
    const software = adapter.isFallbackAdapter || info.isFallbackAdapter || /swiftshader|llvmpipe|software/i.test(`${info.architecture || ''} ${info.description || ''} ${info.device || ''}`);
    return software && !allowSoftware ? null : adapter;
  } catch {
    return null;
  }
}
