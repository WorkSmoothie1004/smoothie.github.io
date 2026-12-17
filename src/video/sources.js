// 소스 관리자: 갤러리의 이미지를 렌더러 텍스처로 올리고, 깊이 맵을 준비한다.
// 깊이는 먼저 간이 깊이로 바로 보여 주고, AI 깊이가 계산되면 교체한다.
// 영상 클립은 <video> 를 하나씩 들고 있다가, 필요한 시각의 장면을 텍스처로 다시 올린다(깊이는 평평하게).
import { getAsset, getDepth, putDepth } from '../lib/db.js';
import { blobToBitmap, bus, frameShown } from '../lib/util.js';
import { estimateDepthAI, heuristicDepth } from '../engines/depth.js';
import { videoLayersOf } from './timeline.js';

const MAX_TEXTURE_SIDE = 1920;
const DEPTH_INPUT_SIDE = 770;
// 영상 클립용 평평한 깊이 (입체 효과 없음)
const FLAT_DEPTH = { width: 2, height: 2, data: new Uint8Array(4).fill(128), focus: 0.5, source: 'clip' };
// 미리보기에서 영상이 타임라인과 이만큼(초) 넘게 어긋나면 다시 맞춘다
const PREVIEW_DRIFT = 0.25;
const SEEK_TIMEOUT = 8000;
// 찾아간 시각의 장면이 올라왔다는 알림을 이만큼(ms)까지 기다린다 (알림이 없으면 그대로 그린다)
const FRAME_TIMEOUT = 500;

const waitEvent = (target, ev, timeoutMs) =>
  new Promise((resolve, reject) => {
    const done = (fn, v) => { clearTimeout(timer); target.removeEventListener(ev, onOk); target.removeEventListener('error', onErr); fn(v); };
    const onOk = () => done(resolve);
    const onErr = () => done(reject, new Error('이 브라우저가 영상을 읽지 못했습니다'));
    const timer = setTimeout(() => done(reject, new Error('영상 장면을 불러오는 데 너무 오래 걸립니다')), timeoutMs);
    target.addEventListener(ev, onOk);
    target.addEventListener('error', onErr);
  });

export class SourceManager {
  constructor(renderer) {
    this.renderer = renderer;
    this.loading = new Map();
    this.depthSource = new Map(); // id → 'ai' | 'heuristic'
    this.upgrades = new Map(); // id → 진행 중인 AI 깊이 계산
    this.videos = new Map(); // id → { el, url, duration, shown(텍스처에 올라가 있는 시각), want(찾아가는 중인 시각) }
    this.useAI = true;
  }

  isClip(id) {
    return this.videos.has(id);
  }

  /** timeline 이 쓰는 조회 함수 */
  get = (id) => (id ? this.renderer.getSource(id) : undefined);

  depthKind(id) {
    return this.depthSource.get(id) || null;
  }

  /** 여러 asset 을 한꺼번에 준비 */
  ensureAll(ids) {
    return Promise.all(ids.filter(Boolean).map((id) => this.ensure(id)));
  }

  ensure(id) {
    if (this.renderer.hasSource(id)) return Promise.resolve();
    if (this.loading.has(id)) return this.loading.get(id);
    const p = this._load(id).finally(() => this.loading.delete(id));
    this.loading.set(id, p);
    return p;
  }

  async _load(id) {
    const asset = await getAsset(id);
    if (!asset) throw new Error('이미지를 찾을 수 없습니다 (갤러리에서 삭제되었을 수 있어요)');
    if (asset.kind === 'video') return this._loadVideo(id, asset);
    const bmp = await blobToBitmap(asset.blob, MAX_TEXTURE_SIDE);
    let depth = await getDepth(id).catch(() => null);
    const hadSaved = !!depth;
    if (!depth) depth = heuristicDepth(bmp.width / bmp.height);
    this.renderer.setSource(id, bmp, depth);
    this.depthSource.set(id, depth.source || 'heuristic');
    bus.emit('source:ready', id);
    if ((!hadSaved || depth.source !== 'ai') && this.useAI) {
      // AI 깊이는 기다리지 않고 뒤에서 계산
      const up = this._upgradeDepth(id, asset.blob)
        .catch((e) => console.warn('[depth] AI 깊이 실패:', e.message))
        .finally(() => this.upgrades.delete(id));
      this.upgrades.set(id, up);
    }
    bmp.close();
  }

  async _loadVideo(id, asset) {
    const url = URL.createObjectURL(asset.blob);
    const v = document.createElement('video');
    v.muted = true;
    v.playsInline = true;
    v.preload = 'auto';
    try {
      const loaded = waitEvent(v, 'loadeddata', 20000);
      v.src = url;
      await loaded;
      if (!Number.isFinite(v.duration)) {
        // 실시간 녹화(WebM)는 길이가 안 적혀 있다. 맨 끝으로 가 보면 길이가 잡힌다.
        const s = waitEvent(v, 'seeked', SEEK_TIMEOUT);
        v.currentTime = 1e7;
        await s;
        const back = waitEvent(v, 'seeked', SEEK_TIMEOUT);
        v.currentTime = 0;
        await back;
      }
    } catch (e) {
      URL.revokeObjectURL(url);
      throw e;
    }
    this.renderer.setSource(id, v, FLAT_DEPTH);
    this.videos.set(id, { el: v, url, duration: Number.isFinite(v.duration) ? v.duration : 0, shown: v.currentTime, want: null, exact: null });
    this.depthSource.set(id, 'clip');
    bus.emit('source:ready', id);
  }

  /**
   * 내보내기용: 프레임에 나오는 모든 영상 클립을 정확한 시각으로 옮긴 뒤 텍스처에 올린다.
   * 다 끝난 뒤에 render() 를 부르면 그 장면이 그려진다.
   */
  async seekVideos(frame) {
    for (const { src, videoTime } of videoLayersOf(frame)) {
      const rec = this.videos.get(src);
      if (!rec) continue;
      const v = rec.el;
      if (!v.paused) v.pause();
      // 맨 끝 시각은 브라우저에 따라 빈 장면이 나오므로 조금 앞에서 멈춘다. 장면 경계에 딱 걸치지 않게 살짝 뒤로 민다.
      const t = Math.min(Math.max(0, videoTime + 0.001), Math.max(0, rec.duration - 0.02));
      const moved = Math.abs(v.currentTime - t) > 0.0005;
      // rec.exact: 그 시각의 장면이 올라온 것까지 확인하고 텍스처에 올린 시각. 미리보기가 영상을 건드리면 지워진다.
      if (moved || v.seeking || rec.exact !== t) {
        if (!moved && !v.seeking) {
          // 이미 그 시각에 와 있지만 장면이 올라왔는지는 확인된 적이 없다. 같은 시각으로 다시 찾아가면 브라우저가 장면을
          // 새로 올리지 않으므로, 살짝 비켰다가 돌아온다.
          const aside = waitEvent(v, 'seeked', SEEK_TIMEOUT);
          v.currentTime = t > 0.05 ? t - 0.05 : t + 0.05;
          await aside;
        }
        // 'seeked' 만 믿고 바로 올리면 바쁜 PC에서 드물게 옛 장면이 찍힌다. 새 장면이 올라왔다는 알림까지 기다린다.
        const shown = frameShown(v, t, FRAME_TIMEOUT);
        const s = waitEvent(v, 'seeked', SEEK_TIMEOUT);
        v.currentTime = t;
        await s;
        // 미리보기가 걸어 둔 찾아가기가 먼저 끝났다고 알려 온 경우를 대비해, 정말 도착했는지 한 번 더 본다
        if (v.seeking) await waitEvent(v, 'seeked', SEEK_TIMEOUT);
        await shown;
      }
      rec.want = null;
      if (this.renderer.updateSource(src, v)) {
        rec.shown = t;
        rec.exact = t;
      }
    }
  }

  /**
   * 미리보기용: 기다리지 않고 영상을 타임라인에 맞춘다. 재생 중이면 영상도 같이 틀고, 멈춰 있으면 그 시각의 장면을 찾아 둔다.
   * 장면이 나중에 준비되면 'source:ready' 를 알려 다시 그리게 한다.
   */
  syncVideos(frame, playing) {
    const active = new Set();
    for (const { src, videoTime } of videoLayersOf(frame)) {
      const rec = this.videos.get(src);
      if (!rec) continue;
      active.add(src);
      const v = rec.el;
      const t = Math.min(Math.max(0, videoTime), Math.max(0, rec.duration - 0.02));
      if (playing) {
        rec.exact = null;
        if (v.paused || Math.abs(v.currentTime - t) > PREVIEW_DRIFT) {
          v.currentTime = t;
          v.play().catch(() => {});
        }
        if (v.readyState >= 2 && this.renderer.updateSource(src, v)) rec.shown = v.currentTime;
      } else {
        if (!v.paused) v.pause();
        if (rec.want !== t && Math.abs(rec.shown - t) > 0.004) {
          rec.want = t;
          rec.exact = null;
          const shown = frameShown(v, t, FRAME_TIMEOUT);
          const onSeeked = () => {
            if (rec.want !== t) return; // 그 사이 다른 시각을 찾기 시작했다
            if (v.seeking) return void v.addEventListener('seeked', onSeeked, { once: true }); // 앞선 찾아가기가 끝난 신호였다. 이번 것을 더 기다린다
            rec.want = null;
            if (this.renderer.updateSource(src, v)) rec.shown = t;
            bus.emit('source:ready', src);
            // 방금 올린 것이 옛 장면이었을 수 있다. 새 장면이 올라왔다는 알림이 오면 한 번 더 올린다.
            shown.then(() => {
              if (rec.want !== null || v.seeking || !v.paused || Math.abs(v.currentTime - t) > 0.0005 || !this.videos.has(src)) return;
              if (this.renderer.updateSource(src, v)) rec.shown = t;
              bus.emit('source:ready', src);
            });
          };
          v.addEventListener('seeked', onSeeked, { once: true });
          v.currentTime = t;
        }
      }
    }
    // 지금 화면에 없는 클립은 멈춰 둔다
    for (const [id, rec] of this.videos) if (!active.has(id) && !rec.el.paused) rec.el.pause();
  }

  pauseVideos() {
    for (const rec of this.videos.values()) if (!rec.el.paused) rec.el.pause();
  }

  /** 진행 중인 AI 깊이 계산이 끝날 때까지(최대 timeoutMs) 기다린다 */
  settle(ids, timeoutMs = 90000) {
    const waits = ids.map((id) => this.upgrades.get(id)).filter(Boolean);
    if (!waits.length) return Promise.resolve();
    return Promise.race([Promise.allSettled(waits), new Promise((r) => setTimeout(r, timeoutMs))]);
  }

  hasPendingDepth(ids) {
    return ids.some((id) => this.upgrades.has(id));
  }

  async _upgradeDepth(id, blob) {
    const small = await blobToBitmap(blob, DEPTH_INPUT_SIDE);
    const depth = await estimateDepthAI(small);
    await putDepth({ id, ...depth }).catch(() => {});
    if (this.renderer.hasSource(id)) {
      this.renderer.setDepth(id, depth);
      this.depthSource.set(id, 'ai');
      bus.emit('depth:updated', id);
    }
  }
}
