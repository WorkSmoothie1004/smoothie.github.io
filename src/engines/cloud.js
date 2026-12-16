// 무료 클라우드 이미지 엔진 (Pollinations 공개 엔드포인트, 키·가입 불필요).
// 익명 사용은 "같은 네트워크에서 45초에 1장" 제한이 있다(2026-12 확인). 제한에 걸리면 402 + Retry-After 가 오므로
// 그만큼 기다렸다가 다시 시도한다. 공용 와이파이처럼 여러 사람이 같은 네트워크를 쓰면 더 오래 걸릴 수 있다.
import { sleep } from '../lib/util.js';

const ENDPOINT = 'https://image.pollinations.ai/prompt/';
const MAX_WAIT_MS = 4 * 60 * 1000; // 한 장당 최대 대기

export const cloudEngine = {
  id: 'cloud',
  name: '무료 클라우드',
  note: '설치·다운로드 없이 바로 사용. 프롬프트가 외부 무료 서버(Pollinations)로 전송되며, 무료 이용은 45초에 1장으로 제한되고 그림 오른쪽 아래에 서버 로고가 들어갑니다.',

  /**
   * @param {{prompt:string,width:number,height:number,seed:number,signal?:AbortSignal,onStatus?:(s:string)=>void}} o
   * @returns {Promise<Blob>}
   */
  async generate({ prompt, width, height, seed, signal, onStatus }) {
    const url = `${ENDPOINT}${encodeURIComponent(prompt)}?width=${width}&height=${height}&seed=${seed}&nologo=true`;
    let lastErr;
    const started = Date.now();
    for (let attempt = 1; Date.now() - started < MAX_WAIT_MS; attempt++) {
      if (signal?.aborted) throw new DOMException('취소했습니다', 'AbortError');
      let res;
      try {
        onStatus?.(attempt === 1 ? '무료 서버에 요청하는 중…' : '무료 서버에 다시 요청하는 중…');
        res = await fetch(url, { signal, cache: 'no-store' });
      } catch (e) {
        if (e.name === 'AbortError') throw e;
        lastErr = new Error('무료 서버에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.');
        await sleep(Math.min(10000, 2000 * attempt));
        continue;
      }
      if (res.ok && (res.headers.get('content-type') || '').startsWith('image/')) return res.blob();
      // 402/429: 익명 이용 제한(45초에 1장). 5xx: 서버 혼잡.
      if ([402, 429, 500, 502, 503, 504].includes(res.status)) {
        const wait = Math.min(60, Math.max(3, (Number(res.headers.get('retry-after')) || 8) + 1));
        lastErr = new Error('무료 서버 이용 제한에 계속 걸립니다. 잠시 후 다시 시도하거나 「브라우저 안」·「내 PC」 엔진을 사용해 주세요.');
        for (let s = Math.ceil(wait); s > 0; s--) {
          if (signal?.aborted) throw new DOMException('취소했습니다', 'AbortError');
          onStatus?.(`무료 서버 순서를 기다리는 중… ${s}초 (무료는 45초에 1장)`);
          await sleep(1000);
        }
        continue;
      }
      throw new Error(`무료 서버 오류 (${res.status}). 프롬프트를 바꾸거나 「브라우저 안」·「내 PC」 엔진을 사용해 보세요.`);
    }
    throw lastErr || new Error('이미지를 만들지 못했습니다');
  },
};
