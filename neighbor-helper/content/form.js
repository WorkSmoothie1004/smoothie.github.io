// 네이버 모바일 블로그의 이웃추가 화면에서 실행됩니다.
// 도우미가 직접 연 탭에서만 동작하며, 사람이 누르던 순서 그대로
// (서로이웃/이웃 선택 → 인사말 입력 → 확인) 한 번씩만 눌러 줍니다.
// 화면을 찾고 누르는 실제 내용은 lib.js 에 있습니다.
(() => {
  const L = NBH_LIB;
  const MARK = '__nbh';
  let token = null;
  try {
    const m = location.hash.match(/nbh=([\w-]+)/);
    if (m) {
      sessionStorage.setItem(MARK, m[1]);
      history.replaceState(history.state, '', location.pathname + location.search);
    }
    token = sessionStorage.getItem(MARK);
  } catch (e) {
    return;
  }
  if (!token || window.top !== window) return;

  const send = (msg) => chrome.runtime.sendMessage(Object.assign({ token }, msg)).catch(() => null);

  // 이 탭을 사람이 이어서 쓸 수 있게, 알림창을 원래대로 돌려놓습니다.
  const release = () => {
    try {
      sessionStorage.removeItem(MARK);
    } catch (e) {}
    window.postMessage({ __nbh: 'release' }, location.origin);
  };

  const domReady = () =>
    new Promise((resolve) => {
      if (document.readyState !== 'loading') resolve();
      else document.addEventListener('DOMContentLoaded', () => resolve(), { once: true });
    });

  const run = async () => {
    const job = await send({ type: 'hello', href: location.href });
    if (!job || !job.active) {
      release();
      return;
    }
    await domReady();

    // 확인을 누른 뒤 새 페이지로 넘어온 경우
    if (job.stage !== 'opened') {
      await send({ type: 'result', result: await L.afterSubmit(0) });
      return;
    }

    const prep = await L.prepare(job.settings, 0);
    if (!prep.ready) {
      if (['login', 'captcha'].includes(prep.result.status)) release();
      await send({ type: 'result', result: prep.result });
      return;
    }
    if (job.settings.dryRun) {
      release();
      await send({ type: 'result', result: L.dryResult(prep) });
      return;
    }

    // 확인 누르기 — 한 번만
    const ack = await send({ type: 'stage', stage: 'submitting', kind: prep.kind });
    if (!ack || !ack.ok) return;
    await send({ type: 'result', result: await L.submitAndWatch(prep) });
  };

  run().catch((err) => {
    send({ type: 'result', result: { status: 'error', detail: '오류: ' + String(err && err.message ? err.message : err).slice(0, 100) } });
  });
})();
