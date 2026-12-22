// 교차 출처 격리 켜기 — 목소리·AI 확대·깊이를 여러 스레드로 돌리려면 필요하다(자세한 것은 coi-sw.js).
// 서버가 머리글을 주면(npm start, 윈도우 설치판의 serve.py) 이미 격리돼 있어 아무것도 하지 않는다.
// GitHub Pages에서는 처음 한 번 서비스 워커를 설치하고 페이지를 한 번 새로 고친다.
// 못 쓰는 브라우저이거나 무엇이든 잘못되면 새로 고치지 않고 그냥 스레드 하나로 돈다 — 앱이 뜨는 것을 절대 막지 않는다.
// 같은 창에서 두 번 이상 저절로 새로 고치지 않는다.
const RELOADED = 'smoothie:coi-reloaded';

const within = (promise, ms) => Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(null), ms))]);

/** 'isolated' | 'reloading' | 'unsupported' | 'failed' */
export async function ensureIsolation({ wait = 4000 } = {}) {
  try {
    if (self.crossOriginIsolated) {
      sessionStorage.removeItem(RELOADED);
      return 'isolated';
    }
    const sw = navigator.serviceWorker;
    if (!sw || !self.isSecureContext) return 'unsupported';
    const reg = await within(sw.register(new URL('../../coi-sw.js', import.meta.url)), wait);
    if (!reg || typeof reg !== 'object') return 'failed';
    // 서비스 워커를 거쳐 열렸는데도 격리되지 않았다 → 이 브라우저는 credentialless 격리를 모른다
    if (sw.controller) return 'unsupported';
    if (sessionStorage.getItem(RELOADED)) return 'failed';
    const ready = await within(new Promise((resolve) => {
      if (reg.active) return resolve(true); // 설치돼 있지만 이 페이지를 맡지 않았다(강력 새로 고침 등)
      sw.addEventListener('controllerchange', () => resolve(true), { once: true });
    }), wait);
    if (!ready) return 'failed';
    sessionStorage.setItem(RELOADED, '1');
    location.reload();
    return 'reloading';
  } catch {
    return 'failed';
  }
}
