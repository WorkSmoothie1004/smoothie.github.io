// 내 PC 연결: 내 컴퓨터에서 돌고 있는 ComfyUI(무료 공개 프로그램)에 붙어 그림·영상을 만든다.
// 이 사이트는 ComfyUI가 열어 둔 주소(기본 http://127.0.0.1:8188)에 요청만 보낸다. 그림·프롬프트는 내 PC 밖으로 나가지 않는다.
//
// 2026-12 실제 ComfyUI 0.49.0 과 Chromium 158 로 확인한 것:
//  - ComfyUI는 다른 사이트에서 온 요청을 기본으로 막는다(403). `--enable-cors-header <이 사이트 주소>` 로 켜야 한다.
//  - 공개 https 사이트에서 127.0.0.1 로 보내는 요청은 Chrome이 「로컬 네트워크 액세스」 허용을 물어본다. 허용하면 fetch·WebSocket 모두 통한다.
//  - 결과 파일은 GET /history/{id} 의 outputs 에 { filename, subfolder, type } 으로 오고 GET /view 로 내려받는다.
import { sleep, uid, bus } from '../lib/util.js';

const KEY = 'smoothie:comfy:v1';
export const DEFAULT_URL = 'http://127.0.0.1:8188';
const NODE_CLASSES = ['CheckpointLoaderSimple', 'UNETLoader', 'UnetLoaderGGUF', 'CLIPLoader', 'VAELoader', 'Wan22ImageToVideoLatent', 'CreateVideo', 'SaveVideo', 'RepeatImageBatch', 'ReferenceLatent', 'Flux2Scheduler', 'EmptyFlux2LatentImage',
  'LoraLoaderModelOnly', 'RandomNoise', 'CFGGuider', 'KSamplerSelect', 'ManualSigmas', 'SamplerCustomAdvanced', 'PreviewAny'];
const VIDEO_EXT = /\.(mp4|webm|mov|mkv|m4v)$/i;
const IMAGE_EXT = /\.(png|jpe?g|webp|gif)$/i;

export class ComfyError extends Error {
  /** kind: 'offline' | 'cors' | 'permission' | 'address' | 'invalid' | 'failed' */
  constructor(kind, message) {
    super(message);
    this.name = 'ComfyError';
    this.kind = kind;
  }
}

// ── 설정 (주소·마지막으로 고른 값). 비밀 값은 없다.
export function loadComfySettings() {
  try {
    return JSON.parse(localStorage.getItem(KEY) || '{}') || {};
  } catch {
    return {};
  }
}
export function saveComfySettings(patch) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...loadComfySettings(), ...patch }));
  } catch {
    /* 저장 공간 부족 등은 무시 */
  }
}

/** 사용자가 적은 주소를 'http://호스트:포트' 꼴로 다듬는다. 못 읽으면 null. */
export function normalizeUrl(text) {
  let s = String(text ?? '').trim();
  if (!s) return DEFAULT_URL;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = 'http://' + s;
  try {
    const u = new URL(s);
    return /^https?:$/.test(u.protocol) ? u.origin : null;
  } catch {
    return null;
  }
}
export const getComfyUrl = () => normalizeUrl(loadComfySettings().url) || DEFAULT_URL;

/** 주소가 가리키는 곳: 'loopback'(이 PC) | 'local'(같은 집·사무실 네트워크) | 'public' */
export function addressKind(base) {
  let host;
  try {
    host = new URL(base).hostname.replace(/^\[|\]$/g, '');
  } catch {
    return 'public';
  }
  if (host === 'localhost' || host.endsWith('.localhost') || /^127\./.test(host) || host === '::1') return 'loopback';
  if (/^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || /^169\.254\./.test(host) || host.endsWith('.local')) return 'local';
  return 'public';
}

/** ComfyUI를 켤 때 붙여야 하는 옵션. 이 사이트 주소만 허용하도록 한다('*' 로 전부 여는 것보다 안전하다). */
export function launchCommand(origin = location.origin) {
  return `python main.py --enable-cors-header ${origin}`;
}

/** Chrome의 「로컬 네트워크 액세스」 허용 상태: 'granted' | 'prompt' | 'denied' | 'unknown'(이 기능이 없는 브라우저) */
export async function localAccessState(base = getComfyUrl()) {
  const names = addressKind(base) === 'local' ? ['local-network', 'local-network-access'] : ['loopback-network', 'local-network-access'];
  for (const name of names) {
    try {
      return (await navigator.permissions.query({ name })).state;
    } catch {
      /* 이름을 모르는 브라우저 → 다음 이름 */
    }
  }
  return 'unknown';
}

// https 사이트에서 같은 네트워크의 http 주소(192.168.x.x 등)로 보낼 때는 Chrome에 "내부 주소로 가는 요청"이라고 알려야 한다.
// 이 PC(127.0.0.1)는 알리지 않아도 통하는 것을 확인했다. 같은 네트워크의 다른 PC는 확인하지 못했다.
function requestInit(base, init = {}) {
  if (addressKind(base) === 'local' && typeof Request !== 'undefined' && 'targetAddressSpace' in Request.prototype) {
    return { ...init, targetAddressSpace: 'local' };
  }
  return init;
}

async function request(base, path, init = {}, timeoutMs = 0) {
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  init.signal?.addEventListener('abort', onAbort, { once: true });
  if (init.signal?.aborted) ctrl.abort();
  let timedOut = false;
  const timer = timeoutMs ? setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs) : null;
  const opts = { cache: 'no-store', ...init, signal: ctrl.signal };
  try {
    try {
      return await fetch(base + path, requestInit(base, opts));
    } catch (e) {
      // 'local' 값을 모르는 옛 Chrome은 Request 를 만들 때 TypeError 를 낸다 → 옵션 없이 한 번 더
      if (e instanceof TypeError && 'targetAddressSpace' in requestInit(base, {}) && !ctrl.signal.aborted) return await fetch(base + path, opts);
      throw e;
    }
  } catch (e) {
    if (init.signal?.aborted) throw new DOMException('취소했습니다', 'AbortError');
    if (timedOut) throw new ComfyError('offline', '내 PC가 응답하지 않습니다. 주소가 맞는지 확인해 주세요.');
    throw e;
  } finally {
    clearTimeout(timer);
    init.signal?.removeEventListener('abort', onAbort);
  }
}

/** 연결이 안 될 때 까닭을 가려낸다. fetch 는 까닭을 알려 주지 않으므로(전부 TypeError) 다른 방법으로 한 번 더 두드려 본다. */
async function diagnose(base, signal) {
  if (location.protocol === 'https:' && addressKind(base) === 'public' && base.startsWith('http:')) {
    return new ComfyError('address', '이 주소는 브라우저가 막습니다. 내 PC에서 돌리는 ComfyUI 주소(보통 http://127.0.0.1:8188)를 넣어 주세요.');
  }
  const denied = () => new ComfyError('permission', '브라우저가 내 PC 연결을 막았습니다. 주소창 왼쪽의 사이트 설정에서 「로컬 네트워크 액세스」를 허용으로 바꾼 뒤 다시 눌러 주세요.');
  if ((await localAccessState(base)) === 'denied') return denied();
  try {
    // 응답 내용은 못 읽어도(opaque) 닿기만 하면 성공한다 → ComfyUI는 켜져 있는데 이 사이트를 막고 있다는 뜻
    await request(base, '/system_stats', { mode: 'no-cors', signal }, 8000);
    return new ComfyError('cors', 'ComfyUI는 켜져 있지만 이 사이트의 연결을 막고 있습니다. 아래 안내의 실행 명령(--enable-cors-header)으로 ComfyUI를 다시 켜 주세요.');
  } catch (e) {
    if (e.name === 'AbortError') return e;
    const state = await localAccessState(base);
    if (state === 'denied') return denied();
    // 허용 창을 그냥 닫으면 상태는 '물어봄'으로 남고 요청만 실패한다
    if (state === 'prompt' && addressKind(location.origin) === 'public') {
      return new ComfyError('permission', '내 PC에 닿지 못했습니다. 브라우저가 내 PC(로컬 네트워크) 연결을 허용할지 물으면 「허용」을 눌러 주세요. 창이 뜨지 않았다면 ComfyUI가 켜져 있는지 확인해 주세요.');
    }
    return new ComfyError('offline', '내 PC에서 ComfyUI를 찾지 못했습니다. ComfyUI가 켜져 있는지, 주소가 맞는지 확인해 주세요.');
  }
}

/** ComfyUI 목록 입력은 버전에 따라 [[값…], {…}] 또는 ['COMBO', { options: [값…] }] 두 가지로 온다. */
export function comboOptions(spec) {
  if (!Array.isArray(spec)) return [];
  if (Array.isArray(spec[0])) return spec[0];
  return Array.isArray(spec[1]?.options) ? spec[1].options : [];
}

/**
 * ComfyUI에 연결해 보고, 쓸 수 있는 것들을 알아 온다.
 * @returns {Promise<{url:string, version:string, device:string, vramGB:number, nodes:Record<string,object>, lists:{checkpoints:string[],unets:string[],ggufs:string[],clips:string[],clipTypes:string[],vaes:string[],loras:string[]}}>}
 */
export async function connectComfy({ url = getComfyUrl(), signal, onStatus } = {}) {
  const base = normalizeUrl(url);
  if (!base) throw new ComfyError('address', '주소를 읽지 못했습니다. 예) http://127.0.0.1:8188');
  const state = await localAccessState(base);
  const asking = state === 'prompt' && addressKind(location.origin) === 'public';
  if (asking) onStatus?.('브라우저가 내 PC에 연결해도 되는지 물으면 「허용」을 눌러 주세요…');
  let stats;
  try {
    // 허용 창이 떠 있는 동안은 요청이 끝나지 않으므로 넉넉히 기다린다
    const res = await request(base, '/system_stats', { signal }, asking ? 120000 : 8000);
    if (!res.ok) throw new ComfyError('failed', `ComfyUI가 오류를 돌려줬습니다 (${res.status}).`);
    stats = await res.json();
  } catch (e) {
    if (e.name === 'AbortError' || (e instanceof ComfyError && e.kind !== 'offline')) throw e;
    throw await diagnose(base, signal);
  }
  if (!stats?.system) throw new ComfyError('failed', '이 주소에서 응답은 왔지만 ComfyUI가 아닌 것 같습니다.');
  onStatus?.('쓸 수 있는 모델을 확인하는 중…');
  const nodes = {};
  await Promise.all(
    NODE_CLASSES.map(async (cls) => {
      try {
        const res = await request(base, `/object_info/${cls}`, { signal }, 15000);
        const body = res.ok ? await res.json() : {};
        if (body[cls]) nodes[cls] = body[cls];
      } catch (e) {
        if (e.name === 'AbortError') throw e;
      }
    })
  );
  const list = (cls, input) => comboOptions(nodes[cls]?.input?.required?.[input]).filter((v) => typeof v === 'string');
  const dev = stats.devices?.[0] || {};
  return {
    url: base,
    version: stats.system.comfyui_version || '',
    device: String(dev.name || '').replace(/^cuda:\d+\s*/, '').replace(/\s*:\s*\w+$/, '') || dev.type || '',
    deviceType: dev.type || '',
    // ComfyUI 를 켤 때 붙인 옵션(진짜 /system_stats 의 system.argv). 모르면 null
    argv: Array.isArray(stats.system.argv) ? stats.system.argv.map(String) : null,
    vramGB: dev.vram_total ? dev.vram_total / 2 ** 30 : 0,
    nodes,
    lists: {
      checkpoints: list('CheckpointLoaderSimple', 'ckpt_name'),
      unets: list('UNETLoader', 'unet_name'),
      ggufs: list('UnetLoaderGGUF', 'unet_name'),
      clips: list('CLIPLoader', 'clip_name'),
      clipTypes: list('CLIPLoader', 'type'),
      vaes: list('VAELoader', 'vae_name').filter((v) => v !== 'pixel_space'),
      loras: list('LoraLoaderModelOnly', 'lora_name'),
    },
  };
}

/** 이미지를 ComfyUI의 input 폴더에 올리고, 워크플로에 적을 파일 이름을 돌려준다. */
export async function uploadImage(base, blob, filename, { signal } = {}) {
  const fd = new FormData();
  fd.append('image', blob, filename);
  fd.append('overwrite', 'true');
  let res;
  try {
    res = await request(base, '/upload/image', { method: 'POST', body: fd, signal });
  } catch (e) {
    if (e.name === 'AbortError' || e instanceof ComfyError) throw e;
    throw new ComfyError('offline', '시작 이미지를 내 PC로 보내지 못했습니다. ComfyUI가 켜져 있는지 확인해 주세요.');
  }
  if (!res.ok) throw new ComfyError('failed', `시작 이미지를 올리지 못했습니다 (${res.status}).`);
  const body = await res.json();
  return body.subfolder ? `${body.subfolder}/${body.name}` : body.name;
}

const NODE_LABELS = [
  [/Loader/i, '모델을 불러오는 중… (처음에는 오래 걸립니다)'],
  [/TextEncode/i, '프롬프트를 읽는 중…'],
  [/Sampler/i, '장면을 그리는 중…'],
  [/VAEDecode/i, '그린 것을 화면으로 바꾸는 중…'],
  [/VAEEncode|ImageToVideo|Latent/i, '시작 이미지를 읽는 중…'],
  [/Save|CreateVideo|Combine/i, '파일로 저장하는 중…'],
];
const labelFor = (classType) => NODE_LABELS.find(([re]) => re.test(classType || ''))?.[1] || '처리하는 중…';

/** ComfyUI가 돌려준 검증 오류(400)를 사람이 읽을 말로 바꾼다. */
function describeInvalid(body) {
  const first = Object.values(body?.node_errors || {})[0];
  const err = first?.errors?.[0];
  if (err?.type === 'value_not_in_list') {
    const input = err.extra_info?.input_name || '';
    const value = err.extra_info?.received_value;
    if (/name$/.test(input)) return `모델 파일을 찾지 못했습니다: ${value}. ComfyUI의 models 폴더에 넣은 뒤 「연결 확인」을 다시 눌러 주세요.`;
    if (input === 'image') return '시작 이미지가 ComfyUI에 올라가지 않았습니다. 다시 시도해 주세요.';
    return `ComfyUI가 값을 받아들이지 않았습니다 (${first.class_type} · ${input}: ${value}).`;
  }
  if (body?.error?.type === 'missing_node_type' || /does not exist|not found/i.test(body?.error?.message || '')) {
    return `ComfyUI에 필요한 노드가 없습니다: ${body.error.message}. ComfyUI를 최신으로 업데이트하거나 빠진 확장(custom node)을 설치해 주세요.`;
  }
  const detail = err ? `${first.class_type}: ${err.message}${err.details ? ` (${err.details})` : ''}` : body?.error?.message || '알 수 없는 오류';
  return `ComfyUI가 작업을 받지 않았습니다 — ${detail}`;
}

function describeFailure(entry) {
  const msg = (entry?.status?.messages || []).find((m) => m[0] === 'execution_error')?.[1];
  if ((entry?.status?.messages || []).some((m) => m[0] === 'execution_interrupted')) return 'ComfyUI에서 작업이 중단됐습니다.';
  const text = String(msg?.exception_message || '').trim();
  if (/out of memory|OOM|Allocation on device/i.test(text + (msg?.exception_type || ''))) {
    return '그래픽 카드 메모리가 모자랍니다. 크기를 「가볍게」로, 길이를 짧게 줄여서 다시 해 보세요.';
  }
  if (/deserializ|header too|safetensor|PytorchStreamReader|invalid load key/i.test(text)) {
    return `모델 파일이 깨졌거나 덜 받아졌습니다 (${msg?.node_type || ''}). 파일을 다시 내려받아 주세요.`;
  }
  return `ComfyUI에서 오류가 났습니다${msg?.node_type ? ` (${msg.node_type})` : ''}: ${text.slice(0, 200) || '자세한 내용은 ComfyUI 창을 확인해 주세요'}`;
}

/** 결과 목록에서 내려받을 파일을 고른다. 저장된 파일(output)이 있으면 미리보기(temp)는 뺀다. */
export function collectOutputs(outputs) {
  const files = [];
  for (const out of Object.values(outputs || {})) {
    for (const key of ['images', 'gifs', 'videos', 'video']) {
      for (const f of Array.isArray(out?.[key]) ? out[key] : []) {
        if (!f?.filename) continue;
        const kind = VIDEO_EXT.test(f.filename) ? 'video' : IMAGE_EXT.test(f.filename) ? 'image' : null;
        if (kind) files.push({ filename: f.filename, subfolder: f.subfolder || '', type: f.type || 'output', kind });
      }
    }
  }
  const saved = files.filter((f) => f.type === 'output');
  return saved.length ? saved : files;
}

/**
 * 워크플로(API 형식)를 실행하고 결과 파일을 받아 온다.
 * 진행 상황은 웹소켓으로 받고, 웹소켓이 안 되면 1초마다 물어보는 것만으로도 끝까지 간다.
 * @returns {Promise<Array<{blob:Blob, kind:'image'|'video', filename:string}>>}
 */
export async function runWorkflow(base, workflow, { signal, onStatus, lostCheckEvery = 15 } = {}) {
  const clientId = uid('smoothie');
  let ws = null;
  try {
    ws = new WebSocket(`${base.replace(/^http/i, 'ws')}/ws?clientId=${encodeURIComponent(clientId)}`);
    ws.onerror = () => {};
  } catch {
    ws = null;
  }
  let promptId = null;
  let queued = true;
  let early = []; // 작업 번호를 받기 전에 먼저 도착한 소식 (빠른 작업은 응답보다 소식이 먼저 온다)
  const onNews = (msg) => {
    const d = msg.data || {};
    if (d.prompt_id && d.prompt_id !== promptId) return; // 남의 작업 소식
    if (msg.type === 'executing' && d.node != null) {
      queued = false;
      onStatus?.(labelFor(workflow[d.node]?.class_type), null);
    } else if (msg.type === 'progress' && d.max > 0) {
      queued = false;
      onStatus?.(`${labelFor(workflow[d.node]?.class_type).replace(/…$/, '')} ${d.value}/${d.max}`, d.value / d.max);
    }
  };
  if (ws) {
    ws.onmessage = (ev) => {
      if (typeof ev.data !== 'string') return; // 미리보기 그림(바이너리)은 쓰지 않는다
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (promptId) onNews(msg);
      else if (early.length < 50) early.push(msg);
    };
  }
  const post = (path, body) => request(base, path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, 15000);
  // 내가 보낸 작업만 멈춘다: 대기 중이면 줄에서 빼고, 지금 돌고 있는 것이 내 작업일 때만 중단을 건다.
  // (옛 ComfyUI는 중단 요청에 적은 작업 번호를 보지 않고 돌고 있는 것을 무조건 멈추므로, 먼저 확인한다)
  const cancelPrompt = async (id) => {
    try {
      await post('/queue', { delete: [id] });
      const q = await (await request(base, '/queue', {}, 8000)).json();
      if ((q.queue_running || []).some((item) => item?.[1] === id)) await post('/interrupt', { prompt_id: id });
    } catch {
      /* ComfyUI가 꺼졌으면 멈출 것도 없다 */
    }
  };
  const readHistory = async (id) => {
    const h = await request(base, `/history/${id}`, { signal }, 20000);
    if (!h.ok) throw new Error(`history ${h.status}`);
    return (await h.json())[id] || null;
  };
  // 작업이 아직 줄에 있는지(돌고 있거나 기다리는 중). 물어보지 못했으면 있다고 본다.
  const stillQueued = async (id) => {
    try {
      const q = await (await request(base, '/queue', { signal }, 8000)).json();
      return [...(q.queue_running || []), ...(q.queue_pending || [])].some((item) => item?.[1] === id);
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      return true;
    }
  };
  try {
    onStatus?.('내 PC에 작업을 보내는 중…', null);
    // 진행 소식의 앞부분을 놓치지 않게, 웹소켓이 열릴 때까지 잠깐만 기다렸다가 보낸다. 안 열려도 그대로 보낸다(물어보기만으로 끝까지 간다).
    if (ws && ws.readyState === WebSocket.CONNECTING) {
      await new Promise((resolve) => {
        const done = () => { clearTimeout(t); resolve(); };
        const t = setTimeout(done, 1500);
        for (const ev of ['open', 'error', 'close']) ws.addEventListener(ev, done, { once: true });
      });
    }
    if (signal?.aborted) throw new DOMException('취소했습니다', 'AbortError');
    let res;
    try {
      res = await request(base, '/prompt', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: workflow, client_id: clientId }), signal }, 30000);
    } catch (e) {
      if (e.name === 'AbortError' || e instanceof ComfyError) throw e;
      throw new ComfyError('offline', '내 PC의 ComfyUI에 닿지 않습니다. 켜져 있는지 확인하고 「연결 확인」을 다시 눌러 주세요.');
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.prompt_id) throw new ComfyError('invalid', describeInvalid(body));
    promptId = body.prompt_id;
    onStatus?.('내 PC에서 순서를 기다리는 중…', null);
    early.forEach(onNews);
    early = [];

    let entry = null;
    let misses = 0;
    let polls = 0;
    while (!entry) {
      if (signal?.aborted) throw new DOMException('취소했습니다', 'AbortError');
      await sleep(1000);
      try {
        entry = await readHistory(promptId);
        misses = 0;
      } catch (e) {
        if (e.name === 'AbortError') throw e;
        // 무거운 작업 중에는 ComfyUI가 잠깐 대답을 못 할 수 있다. 계속 안 되면 꺼진 것으로 본다.
        if (++misses >= 30) throw new ComfyError('offline', '작업 도중 내 PC의 ComfyUI와 연결이 끊겼습니다.');
        continue;
      }
      // ComfyUI가 도중에 꺼졌다 다시 켜지면 작업이 줄에서도 기록에서도 사라진다. 끝없이 기다리지 않게 가끔 확인한다.
      if (!entry && ++polls % lostCheckEvery === 0 && !(await stillQueued(promptId))) {
        entry = await readHistory(promptId).catch((e) => { if (e.name === 'AbortError') throw e; return null; }); // 그 사이에 막 끝났을 수도 있다
        if (!entry) throw new ComfyError('failed', '내 PC에서 작업이 사라졌습니다. ComfyUI가 도중에 꺼졌다 다시 켜진 것 같습니다. ComfyUI 창을 확인하고 다시 만들어 주세요.');
      }
      if (!entry && queued && !ws) onStatus?.('내 PC에서 만드는 중…', null);
    }
    if (entry.status?.status_str === 'error' || entry.status?.completed === false) throw new ComfyError('failed', describeFailure(entry));

    const files = collectOutputs(entry.outputs);
    if (!files.length) throw new ComfyError('failed', '작업은 끝났지만 결과 파일이 없습니다. 워크플로에 저장 노드(Save Video·Save Image)가 있는지 확인해 주세요.');
    onStatus?.('결과를 가져오는 중…', null);
    const results = [];
    for (const f of files) {
      const q = new URLSearchParams({ filename: f.filename, subfolder: f.subfolder, type: f.type });
      const v = await request(base, `/view?${q}`, { signal });
      if (!v.ok) throw new ComfyError('failed', `결과 파일을 가져오지 못했습니다 (${v.status}).`);
      results.push({ blob: await v.blob(), kind: f.kind, filename: f.filename });
    }
    return results;
  } catch (e) {
    if (e.name === 'AbortError' && promptId) cancelPrompt(promptId);
    throw e;
  } finally {
    try { ws?.close(); } catch { /* 이미 닫힘 */ }
  }
}

// ── 이번에 열어 둔 연결 (탭끼리 함께 쓴다)
let current = null;
export const comfyInfo = () => current;

/** 다시 연결해서 정보를 새로 읽는다. 바뀌면 'comfy:changed' 로 알린다. */
export async function refreshComfy(opts = {}) {
  try {
    current = await connectComfy(opts);
  } catch (e) {
    current = null;
    bus.emit('comfy:changed', null);
    throw e;
  }
  bus.emit('comfy:changed', current);
  return current;
}

/** 이미 연결돼 있으면 그대로 쓰고, 아니면 연결한다. */
export async function ensureComfy(opts = {}) {
  const want = normalizeUrl(opts.url ?? loadComfySettings().url) || DEFAULT_URL;
  if (current && current.url === want) return current;
  return refreshComfy({ ...opts, url: want });
}

// ── 미리 읽어 두기 (첫 작업 빠르게)
// ComfyUI를 켠 뒤 첫 작업은 모델 파일을 디스크에서 읽느라 몇 분 더 걸린다. 연결한 뒤 사용자가 프롬프트를 쓰는 동안
// 진짜 작업과 같은 「모델 읽기」 노드만 돌리는 작업(comfy-workflows.js 의 wanWarmup·kleinWarmup)을 하나 보내 미리 읽혀 둔다.
// 그 작업에 쓰는 PreviewAny 노드가 없는 옛 ComfyUI에는 보내지 않는다.
// 같은 모델 묶음(key)은 한 페이지에서 한 번만 읽힌다(실패하면 한 번 더). 탭을 오갈 때마다 몇 분짜리 읽기를
// 되풀이하지 않으려는 것이다 — 그래서 영상 모델을 읽은 뒤 그림 모델을 읽으면(16GB PC에서는 둘을 함께
// 캐시에 두지 못한다) 영상 모델은 다음 영상 작업이 다시 읽는다.
// ComfyUI가 이미 다른 작업을 하고 있으면 보내지 않는다(그 작업이 모델을 읽는다). 끄려면 설정 warmup: false.
let warm = { key: null, kind: null, state: 'idle', promptId: null, started: 0, seconds: null, error: null };
let pendingWarm = null;
let warmStarting = false; // 줄 확인·그림 올리기를 기다리는 동안 두 번 보내지 않게
const warmTries = new Map(); // key → 보낸 횟수
const warmDone = new Set(); // 이 페이지에서 다 읽힌 key
export const warmState = () => ({ ...warm });
const setWarm = (patch) => {
  warm = { ...warm, ...patch };
  bus.emit('comfy:warm', warmState());
};

/** 미리 읽기를 켜 두었는지 (기본 켬) */
export const warmupOn = () => loadComfySettings().warmup !== false;

/**
 * @param {string} kind 'wan'(영상) · 'klein'(캐릭터 그림) — 화면에 보여 줄 이름을 가리는 데 쓴다
 * @param {string} key 모델 묶음을 가리는 글(파일 이름들). 같은 key 는 다시 보내지 않는다
 * @param {(base:string)=>Promise<object>|object} makeWorkflow 보낼 작업
 * @returns {Promise<boolean>} 보냈으면 true
 */
export async function warmUp(kind, key, makeWorkflow) {
  const base = current?.url;
  if (!base || !warmupOn() || !current.nodes?.PreviewAny) return false;
  if (warmDone.has(key) || (warmTries.get(key) || 0) >= 2) return false; // 같은 묶음은 한 번(실패하면 한 번 더)
  if (warm.state === 'running' || warmStarting) {
    // 하나씩만. 다른 묶음을 원하면 지금 것이 끝난 뒤 보낸다(마지막으로 원한 것 하나만 기억)
    if (warm.key !== key) pendingWarm = [kind, key, makeWorkflow];
    return false;
  }
  warmStarting = true;
  try {
    const q = await (await request(base, '/queue', {}, 8000)).json();
    if ((q.queue_running || []).length || (q.queue_pending || []).length) return false;
    const workflow = await makeWorkflow(base);
    warmTries.set(key, (warmTries.get(key) || 0) + 1);
    setWarm({ key, kind, state: 'running', promptId: null, started: Date.now(), seconds: null, error: null });
    const res = await request(base, '/prompt', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: workflow, client_id: 'smoothie-warmup-' + uid() }) }, 15000);
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.prompt_id) throw new Error(describeInvalid(body) || `ComfyUI가 미리 읽기 작업을 받지 않았습니다 (${res.status})`);
    setWarm({ promptId: body.prompt_id });
    watchWarm(base, body.prompt_id);
    return true;
  } catch (e) {
    setWarm({ key, kind, state: 'failed', error: e.message || String(e) });
    return false;
  } finally {
    warmStarting = false;
  }
}

async function watchWarm(base, id) {
  for (let i = 1; ; i++) {
    await sleep(3000);
    if (warm.promptId !== id) return; // 그새 다른 미리 읽기로 바뀜
    try {
      const entry = (await (await request(base, `/history/${id}`, {}, 15000)).json())[id];
      if (!entry) {
        // 기록에도 없고 줄에도 없으면 ComfyUI가 도중에 꺼졌다 켜진 것 — 그만 기다린다
        if (i % 5 === 0) {
          const q = await (await request(base, '/queue', {}, 8000)).json();
          if (![...(q.queue_running || []), ...(q.queue_pending || [])].some((item) => item?.[1] === id)) {
            return setWarm({ state: 'failed', error: 'ComfyUI가 도중에 다시 켜졌습니다' });
          }
        }
        continue;
      }
      const ok = entry.status?.status_str === 'success';
      if (ok) warmDone.add(warm.key);
      setWarm(ok
        ? { state: 'done', seconds: (Date.now() - warm.started) / 1000 }
        : { state: 'failed', error: describeFailure(entry) || '미리 읽기 작업이 끝나지 못했습니다' });
      const next = pendingWarm;
      pendingWarm = null;
      if (next) warmUp(...next);
      return;
    } catch {
      // ComfyUI가 꺼졌거나 잠깐 대답이 없다 — 조금 뒤 다시 묻는다. 연결이 끊긴 채면 그만둔다
      if (!current || current.url !== base) return setWarm({ state: 'failed', error: 'ComfyUI 연결이 끊겼습니다' });
    }
  }
}

/** 미리 읽기 상태를 화면에 보일 한 줄로. 보일 것이 없으면 '' */
export function warmMessage(w = warmState()) {
  const what = w.kind === 'wan' ? '영상' : '그림';
  if (w.state === 'running') return `⏳ 내 PC가 ${what} 모델을 미리 읽고 있습니다. 그동안 프롬프트를 쓰세요 — 지금 만들기를 눌러도 이 일이 끝나는 대로 이어서 만듭니다.`;
  if (w.state === 'done') return `✔ ${what} 모델을 미리 읽어 두었습니다 (${Math.round(w.seconds)}초). 첫 작업이 그만큼 빨라집니다.`;
  if (w.state === 'failed') return `${what} 모델을 미리 읽지 못했습니다 (${w.error}). 만들 때 읽으므로 만드는 데는 지장이 없습니다.`;
  return '';
}
