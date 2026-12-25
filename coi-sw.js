// 교차 출처 격리(cross-origin isolation)용 서비스 워커.
// 격리된 페이지에서만 SharedArrayBuffer를 쓸 수 있고, 그래야 ONNX Runtime(목소리·AI 확대·깊이·번역)이 여러 스레드로 돈다.
// GitHub Pages는 응답 머리글(헤더)을 고칠 수 없어서, 이 사이트의 파일에만 COOP·COEP 머리글을 붙여 준다.
// 다른 사이트로 가는 요청(모델 내려받기, 무료 이미지 서버, 내 PC의 ComfyUI)은 건드리지 않는다 — 브라우저가 그대로 보낸다.
// COEP는 credentialless: 다른 사이트의 파일을 쿠키 없이 받는 한 막지 않는다. 생각은 coi-serviceworker(MIT, Guido Zuidhof)에서 빌렸다.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (new URL(req.url).origin !== self.location.origin) return; // 다른 사이트: 손대지 않는다
  if (req.cache === 'only-if-cached' && req.mode !== 'same-origin') return;
  event.respondWith(fetch(req).then((res) => {
    if (res.status === 0) return res; // 넘겨주기(redirect)처럼 열어 볼 수 없는 응답은 그대로
    const headers = new Headers(res.headers);
    headers.set('Cross-Origin-Opener-Policy', 'same-origin');
    headers.set('Cross-Origin-Embedder-Policy', 'credentialless');
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  }));
});
