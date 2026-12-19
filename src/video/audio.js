// 소리: 씬빌더의 영상 클립에 든 소리와, 올린 소리 파일(음악·목소리)을 한데 섞는다.
// 미리 듣기와 내보내기가 같은 계획(buildPlan)을 쓰므로, 들은 그대로 파일에 들어간다.
import { getAsset } from '../lib/db.js';
import { layout, anchorOf } from './timeline.js';
import { bus } from '../lib/util.js';

/** 섞을 때 쓰는 표본 속도(Hz). 올린 소리는 읽을 때 이 속도로 맞춰진다. */
export const AUDIO_RATE = 48000;
/** 올릴 수 있는 소리 파일의 최대 길이(초). 풀어 놓은 소리를 통째로 메모리에 두기 때문에 한도를 둔다. */
export const AUDIO_MAX_SECONDS = 600;
/** 영상이 먼저 끝나 잘리는 소리를 서서히 줄이는 길이(초) */
const TAIL_FADE = 1;
/** 딱 소리가 나지 않게 조각의 처음과 끝에 넣는 아주 짧은 줄임(초) */
const DECLICK = 0.005;
/** 미리 듣기를 걸 때 두는 여유(초). 이만큼 뒤부터 소리가 난다. */
const LEAD = 0.04;

const decoded = new Map(); // asset id → Promise<AudioBuffer|null>
let decodeCtx;

/** 소리 파일이나 영상 파일에서 소리를 풀어낸다. 소리가 없거나 브라우저가 읽지 못하면 null. */
export async function decodeAudio(blob) {
  if (typeof OfflineAudioContext === 'undefined') return null;
  decodeCtx ||= new OfflineAudioContext(2, 1, AUDIO_RATE);
  try {
    return await decodeCtx.decodeAudioData(await blob.arrayBuffer());
  } catch {
    return null;
  }
}

/** 갤러리 항목(소리 파일·영상)의 소리. 한 번 풀면 기억해 둔다. */
export function audioOf(id) {
  if (!id) return Promise.resolve(null);
  if (!decoded.has(id)) decoded.set(id, getAsset(id).then((a) => (a ? decodeAudio(a.blob) : null)).catch(() => null));
  return decoded.get(id);
}

/** 방금 올리면서 이미 풀어 본 소리를 기억해 둔다(두 번 풀지 않게) */
export function rememberAudio(id, buffer) {
  decoded.set(id, Promise.resolve(buffer));
}

bus.on('asset:removed', (id) => decoded.delete(id));

/**
 * 타임라인에서 날 소리의 목록. 한 줄이 한 조각이다.
 * 영상 클립의 소리는 그 샷이 나오는 동안만, 전환 구간에서는 앞 샷과 겹쳐 서서히 바뀐다.
 * 얹은 소리(음악·목소리)는 정한 시각부터 나고, 영상이 끝나면 함께 끝난다.
 * @param {object[]} shots
 * @param {Array<{asset:string,start:number,volume:number,loop:boolean,shot?:string|null}>} [tracks]
 * @returns {Promise<{total:number, segments:Array<{buffer:AudioBuffer,when:number,offset:number,duration:number,gain:number,fadeIn:number,fadeOut:number,loop:boolean,from:'clip'|'track'}>}>}
 */
export async function buildPlan(shots, tracks = []) {
  const { items, total } = layout(shots);
  const segments = [];
  await Promise.all([
    ...items.map(async (it, i) => {
      const s = it.shot;
      const gain = s.volume ?? 1;
      if (s.kind !== 'clip' || !(gain > 0)) return;
      const buffer = await audioOf(s.srcA);
      const offset = s.clipStart || 0;
      if (!buffer || buffer.duration - offset <= 0.01) return;
      segments.push({
        buffer, when: it.start, offset, duration: Math.min(s.duration, buffer.duration - offset), gain,
        fadeIn: it.overlap || DECLICK, fadeOut: items[i + 1]?.overlap || DECLICK, loop: false, from: 'clip',
      });
    }),
    ...tracks.map(async (t) => {
      const gain = t.volume ?? 1;
      const base = anchorOf(t, items); // 샷에 묶인 소리는 그 샷이 시작하는 때부터 센다
      if (base == null) return;
      const when = Math.max(0, base + (Number(t.start) || 0));
      if (!(gain > 0) || when >= total - 0.01) return;
      const buffer = await audioOf(t.asset);
      if (!buffer) return;
      const room = total - when;
      const cut = t.loop || buffer.duration > room + 0.01; // 영상이 먼저 끝나 소리가 잘린다
      const duration = t.loop ? room : Math.min(buffer.duration, room);
      segments.push({ buffer, when, offset: 0, duration, gain, fadeIn: DECLICK, fadeOut: cut ? Math.min(TAIL_FADE, duration / 2) : DECLICK, loop: !!t.loop, from: 'track' });
    }),
  ]);
  segments.sort((a, b) => a.when - b.when);
  return { total, segments };
}

/** 조각의 크기(볼륨) 변화: 처음에 올리고 끝에서 내린다. [조각 안의 시각, 크기] */
function envelope(s) {
  const k = Math.min(1, s.duration / (s.fadeIn + s.fadeOut));
  return [[0, 0], [s.fadeIn * k, s.gain], [s.duration - s.fadeOut * k, s.gain], [s.duration, 0]];
}

function levelAt(env, t) {
  for (let i = 1; i < env.length; i++) {
    const [t0, v0] = env[i - 1];
    const [t1, v1] = env[i];
    if (t <= t1) return t1 > t0 ? v0 + ((v1 - v0) * (t - t0)) / (t1 - t0) : v1;
  }
  return 0;
}

/**
 * 계획대로 소리를 건다. 타임라인의 from(초)부터를 ctx 시각 at 에 맞춰 시작한다.
 * @returns {AudioBufferSourceNode[]} 멈출 때 쓸 노드들
 */
export function schedule(ctx, plan, dest, from = 0, at = ctx.currentTime) {
  const nodes = [];
  for (const s of plan.segments) {
    const skip = Math.max(0, from - s.when); // 이미 지나간 만큼
    if (skip >= s.duration - 0.002) continue;
    const toCtx = (local) => at + (s.when + local - from);
    const src = ctx.createBufferSource();
    src.buffer = s.buffer;
    const gain = ctx.createGain();
    const env = envelope(s);
    gain.gain.setValueAtTime(levelAt(env, skip), toCtx(skip));
    for (const [t, v] of env) if (t > skip) gain.gain.linearRampToValueAtTime(v, toCtx(t));
    src.connect(gain).connect(dest);
    if (s.loop) {
      src.loop = true;
      src.start(toCtx(skip), (s.offset + skip) % s.buffer.duration);
      src.stop(toCtx(s.duration));
    } else src.start(toCtx(skip), s.offset + skip, s.duration - skip);
    nodes.push(src);
  }
  return nodes;
}

/** 내보내기용: 타임라인 전체의 소리를 한 덩어리(스테레오)로 섞는다. 날 소리가 없으면 null. */
export async function renderMix(shots, tracks) {
  const plan = await buildPlan(shots, tracks);
  if (!plan.segments.length || !(plan.total > 0)) return null;
  const ctx = new OfflineAudioContext(2, Math.ceil(plan.total * AUDIO_RATE), AUDIO_RATE);
  schedule(ctx, plan, ctx.destination, 0, 0);
  const mix = await ctx.startRendering();
  // 여러 소리가 겹쳐 한계를 넘으면 찢어지는 소리가 난다. 넘었을 때만 전체를 그만큼 줄인다.
  const channels = Array.from({ length: mix.numberOfChannels }, (_, c) => mix.getChannelData(c));
  let peak = 0;
  for (const d of channels) for (let i = 0; i < d.length; i++) { const v = d[i] < 0 ? -d[i] : d[i]; if (v > peak) peak = v; }
  if (peak > 0.98) for (const d of channels) for (let i = 0; i < d.length; i++) d[i] *= 0.98 / peak;
  return mix;
}

/** 갤러리 카드에 쓸 소리 모양 그림 */
export function waveformCanvas(buffer, width = 360, height = 200) {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const x = c.getContext('2d');
  x.fillStyle = '#171a22';
  x.fillRect(0, 0, width, height);
  const data = buffer.getChannelData(0);
  const bars = 72;
  const per = Math.max(1, Math.floor(data.length / bars));
  const stride = Math.max(1, Math.floor(per / 400)); // 긴 파일도 빨리 그리게 띄엄띄엄 본다
  const peaks = [];
  for (let b = 0; b < bars; b++) {
    let m = 0;
    for (let i = b * per, end = Math.min(data.length, i + per); i < end; i += stride) { const v = Math.abs(data[i]); if (v > m) m = v; }
    peaks.push(m);
  }
  const top = Math.max(0.05, ...peaks);
  x.fillStyle = '#5fe3b0';
  const w = width / bars;
  peaks.forEach((p, b) => {
    const h = Math.max(2, (p / top) * height * 0.72);
    x.fillRect(b * w + 1, (height - h) / 2, Math.max(1, w - 2), h);
  });
  return c;
}

/**
 * 미리 듣기: 스테이지의 재생에 맞춰 소리를 튼다.
 * 소리가 나는 동안에는 소리 시계(clock)가 타임라인을 이끈다 — 화면이 버벅여도 소리와 그림이 어긋나지 않는다.
 */
export class AudioPreview {
  constructor() {
    this.ctx = null;
    this.nodes = [];
    this.ref = null; // { from(타임라인 초), at(ctx 시각), wall(performance.now) } 소리를 건 기준점
    this.token = 0;
  }

  /** 지금 걸려 있는 소리 조각 수 */
  get active() {
    return this.nodes.length;
  }

  /**
   * 소리를 (다시) 건다. 소리를 푸는 데 시간이 걸릴 수 있어, 준비가 끝난 순간의 타임라인 시각을 getTime 으로 묻는다.
   * @param {() => number} getTime
   * @param {() => boolean} stillPlaying 그 사이 멈췄으면 걸지 않는다
   */
  async start(shots, tracks, getTime, stillPlaying) {
    const token = ++this.token;
    this._silence();
    if (typeof AudioContext === 'undefined') return;
    const plan = await buildPlan(shots, tracks);
    if (token !== this.token || !stillPlaying() || !plan.segments.length) return;
    this.ctx ||= new AudioContext();
    if (this.ctx.state !== 'running') await this.ctx.resume().catch(() => {});
    if (token !== this.token || !stillPlaying() || this.ctx.state !== 'running') return;
    const from = getTime() + LEAD;
    const at = this.ctx.currentTime + LEAD;
    this.nodes = schedule(this.ctx, plan, this.ctx.destination, from, at);
    this.ref = { from, at, wall: performance.now() + LEAD * 1000 };
  }

  stop() {
    this.token++;
    this._silence();
  }

  _silence() {
    for (const n of this.nodes) {
      try { n.stop(); } catch { /* 아직 시작 전이거나 이미 끝남 */ }
      n.disconnect();
    }
    this.nodes = [];
    this.ref = null;
  }

  /** 소리 시계로 본 타임라인 시각. 소리가 걸려 있지 않거나 아직 시작 전이면 null (그때는 화면 시계를 쓴다). */
  clock() {
    const r = this.ref;
    if (!r || this.ctx.state !== 'running') return null;
    const elapsed = this.ctx.currentTime - r.at;
    if (elapsed < 0) return null;
    // 소리 장치가 멈춰 시계가 서 버리면 화면도 함께 멈춘다. 그럴 때는 소리를 내려놓고 화면 시계로 돌아간다.
    if ((performance.now() - r.wall) / 1000 - elapsed > 1) { this.stop(); return null; }
    return r.from + elapsed;
  }
}
