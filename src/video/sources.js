// 소스 관리자: 갤러리의 이미지를 렌더러 텍스처로 올리고, 깊이 맵을 준비한다.
// 깊이는 먼저 간이 깊이로 바로 보여 주고, AI 깊이가 계산되면 교체한다.
import { getAsset, getDepth, putDepth } from '../lib/db.js';
import { blobToBitmap, bus } from '../lib/util.js';
import { estimateDepthAI, heuristicDepth } from '../engines/depth.js';

const MAX_TEXTURE_SIDE = 1920;
const DEPTH_INPUT_SIDE = 770;

export class SourceManager {
  constructor(renderer) {
    this.renderer = renderer;
    this.loading = new Map();
    this.depthSource = new Map(); // id → 'ai' | 'heuristic'
    this.upgrades = new Map(); // id → 진행 중인 AI 깊이 계산
    this.useAI = true;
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
