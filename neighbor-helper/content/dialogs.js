// 페이지(MAIN) 영역에서 실행됩니다.
// 도우미가 직접 연 탭에서만, 네이버가 띄우는 알림창(alert/confirm)의 문구를 받아 적고
// 자동으로 닫아 줍니다. 그 외의 탭에서는 아무 일도 하지 않습니다.
(() => {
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

  const original = { alert: window.alert, confirm: window.confirm };
  const report = (kind, text) => {
    window.postMessage({ __nbh: 'dialog', kind, text: String(text == null ? '' : text) }, location.origin);
  };
  window.alert = (text) => {
    report('alert', text);
  };
  window.confirm = (text) => {
    report('confirm', text);
    return true;
  };
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.__nbh !== 'release') return;
    window.alert = original.alert;
    window.confirm = original.confirm;
  });
})();
