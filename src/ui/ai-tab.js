// AI 영상 탭: 내 PC에서 돌고 있는 ComfyUI에 연결해, 그림 속 인물이 진짜로 움직이는 영상을 만든다.
import { el, bus, toast, randomSeed, videoFrame, coverResize, canvasToBlob, makeThumb } from '../lib/util.js';
import { listAssets, getAsset, addVideoAsset, addImageAsset, thumbUrlById } from '../lib/assets.js';
import {
  DEFAULT_URL, normalizeUrl, launchCommand, loadComfySettings, saveComfySettings, addressKind,
  refreshComfy, ensureComfy, comfyInfo, runWorkflow, uploadImage, localAccessState,
  warmUp, warmState, warmupOn, warmMessage,
} from '../engines/comfy.js';
import {
  WAN_FILES, FAST_WAN_FILE, FAST_STEPS, TAE_FILE, CPU_FLAGS, VIDEO_SIZES, VIDEO_LENGTHS, VIDEO_PARTS, VIDEO_FPS, DRAFT_STEPS, draftSizeOf,
  findWanModels, findKleinModels, wanImageToVideo, wanWarmup, testVideo, parseWorkflow, fillWorkflow,
} from '../engines/comfy-workflows.js';
import { findMentions, castPrompt } from '../lib/characters.js';
import { translatePrompt, hasKorean } from '../engines/translate.js';
import { state } from '../state.js';
import { assetCard, pickImage, addClipToScene } from './cards.js';
import { translationNote, generateImage, castChips } from './image-tab.js';

const COMFY_HOME = 'https://github.com/comfyanonymous/ComfyUI';
// 윈도우 설치 도구(tools/windows)는 앱 파일과 함께 있어야 해서 저장소를 통째로 받게 한다.
const REPO_ZIP = 'https://github.com/WorkSmoothie1004/smoothie.github.io/archive/refs/heads/main.zip';

/** 영상 결과를 갤러리에 넣는다. 첫 장면을 썸네일로 쓴다. */
async function saveVideoResult(blob, filename, meta) {
  let thumb = null;
  let dims = {};
  try {
    const f = await videoFrame(blob, 'first');
    thumb = await makeThumb(f.canvas);
    dims = { width: f.width, height: f.height, duration: f.duration };
  } catch (e) {
    console.warn('[ai] 썸네일을 만들지 못했습니다', e);
  }
  const ext = (filename.match(/\.(\w+)$/)?.[1] || 'mp4').toLowerCase();
  return addVideoAsset(blob, thumb, { ...dims, ext, engine: 'comfy', ...meta });
}

/** 연결 시험에 쓰는 그림 (시작 이미지를 아직 안 골랐을 때) */
function testPattern() {
  const c = document.createElement('canvas');
  c.width = 320;
  c.height = 192;
  const ctx = c.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, 320, 192);
  g.addColorStop(0, '#ff5c8a');
  g.addColorStop(1, '#ffb347');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 320, 192);
  ctx.fillStyle = '#1a0d12';
  ctx.font = 'bold 28px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('Smoothie', 160, 106);
  return canvasToBlob(c, 'image/png');
}

export function initAiTab(root) {
  const saved = loadComfySettings();
  const ui = {
    mode: saved.mode === 'custom' ? 'custom' : 'wan',
    size: VIDEO_SIZES.some((s) => s.id === saved.size) ? saved.size : VIDEO_SIZES[0].id,
    length: VIDEO_LENGTHS.some((l) => l.id === saved.length) ? saved.length : VIDEO_LENGTHS[0].id,
    parts: VIDEO_PARTS.some((p) => p.id === saved.parts) ? saved.parts : 1, // 길게 만들기: 이어 만들 조각 수
    draft: !!saved.draft, // 초안으로 먼저 보기
    speed: saved.speed === 'normal' ? 'normal' : 'fast', // 빠르게(FastWan 3번) · 꼼꼼하게(원래 20번)
    decode: saved.decode === 'clean' ? 'clean' : 'fast', // 영상 풀기: 빠르게(작은 VAE) · 깨끗하게(원래 VAE)
    models: null, // 마지막으로 연결했을 때 찾은 영상 모델 파일
    startId: null,
    busy: false,
    ctrl: null,
    custom: saved.customText ? parseWorkflow(saved.customText) : null,
    customName: saved.customName || '',
  };
  if (ui.custom && !ui.custom.ok) ui.custom = null;

  // ── 연결
  const connChip = el('span', { class: 'chip chip-muted', id: 'ai-conn-chip' }, '연결 안 됨');
  const urlInput = el('input', { type: 'text', id: 'ai-url', value: saved.url || DEFAULT_URL, spellcheck: false, autocomplete: 'off', 'aria-label': 'ComfyUI 주소', placeholder: DEFAULT_URL });
  const connBtn = el('button', { class: 'btn', id: 'ai-connect', onclick: () => connect() }, '연결 확인');
  const connStatus = el('p', { class: 'hint', id: 'ai-conn-status', 'aria-live': 'polite' });
  // 그래픽 카드 없이 도는 ComfyUI 가 메모리를 아끼는 옵션 없이 켜졌을 때의 안내
  const cpuFlags = el('p', { class: 'hint warn', id: 'ai-cpu-flags', hidden: true });
  // 모델 미리 읽기(첫 작업 빠르게)의 진행 — comfy.js 의 warmUp
  const warmLine = el('p', { class: 'hint', id: 'ai-warm', 'aria-live': 'polite', hidden: true });
  const paintWarm = (w = warmState()) => {
    const text = warmMessage(w);
    warmLine.hidden = !text;
    warmLine.textContent = text;
    warmLine.classList.toggle('warn', w.state === 'failed');
  };
  bus.on('comfy:warm', paintWarm);
  const modelList = el('ul', { class: 'check-list', id: 'ai-models', hidden: true });
  const testBtn = el('button', { class: 'btn btn-small', id: 'ai-test', title: '모델 파일 없이도 됩니다. 그림 한 장을 내 PC로 보내 1초짜리 영상으로 돌려받아 봅니다.', onclick: runTest }, '🔌 연결 시험 (모델 없이)');

  const cmd = el('code', { id: 'ai-command' }, launchCommand());
  const copyBtn = el('button', {
    class: 'btn btn-small', id: 'ai-copy',
    onclick: async () => {
      try {
        await navigator.clipboard.writeText(cmd.textContent);
        toast('실행 명령을 복사했습니다', 'ok');
      } catch {
        toast('복사하지 못했습니다. 글자를 직접 끌어서 복사해 주세요', 'warn');
      }
    },
  }, '복사');
  const guide = el(
    'details',
    { class: 'guide', id: 'ai-guide' },
    el('summary', {}, '처음이라면: 내 PC 준비하는 법'),
    el('p', { class: 'hint', id: 'ai-guide-win' },
      el('strong', {}, '윈도우라면 한 번에: '),
      el('a', { href: REPO_ZIP, target: '_blank', rel: 'noopener' }, '이 앱의 파일 묶음(ZIP)'),
      '을 받아 풀고 ', el('code', {}, 'tools\\windows\\install.bat'), ' 을 두 번 누르면, 그래픽 카드를 확인한 뒤 ComfyUI·모델 파일·이 앱을 내 PC에 깔고 켜는 파일까지 만들어 줍니다. 아래 순서를 손으로 하지 않아도 됩니다.'),
    el(
      'ol',
      { class: 'steps' },
      el('li', {}, el('a', { href: COMFY_HOME, target: '_blank', rel: 'noopener' }, 'ComfyUI'), '를 내 PC에 설치합니다. 무료 공개 프로그램이고, NVIDIA 그래픽 카드(메모리 8GB 이상)를 권합니다.'),
      el('li', {}, 'ComfyUI를 아래 옵션을 붙여 실행합니다. 이 사이트에서 오는 연결만 받게 하는 옵션입니다.', el('div', { class: 'code-row' }, cmd, copyBtn),
        el('span', { class: 'hint' }, '윈도우 묶음판(portable)은 run_nvidia_gpu.bat 파일을 메모장으로 열어, python 으로 시작하는 줄 끝에 --enable-cors-header 부터 뒤쪽을 붙여 넣으면 됩니다.'),
        el('span', { class: 'hint', id: 'ai-guide-cpu' }, '그래픽 카드가 없으면 끝에 ', el('code', {}, `--cpu ${CPU_FLAGS.join(' ')}`), ' 도 붙여 주세요. 메모리를 아끼는 옵션으로, 없으면 16GB PC에서 메모리가 넘쳐 아주 느려지거나 꺼질 수 있습니다.')),
      el('li', {}, '영상 모델 파일 3개(합쳐서 약 18GB)를 내려받아 ComfyUI 폴더 안의 정해진 자리에 넣습니다.',
        el('ul', { class: 'file-list' }, WAN_FILES.map((f) => el('li', {}, el('a', { href: f.url, target: '_blank', rel: 'noopener' }, f.file), ` (${f.size}) → `, el('code', {}, f.folder)))),
        el('span', { class: 'hint' }, '⚡ 빠르게 만들려면 하나 더: ', el('a', { href: FAST_WAN_FILE.url, target: '_blank', rel: 'noopener' }, FAST_WAN_FILE.file), ` (${FAST_WAN_FILE.size}) → `, el('code', {}, FAST_WAN_FILE.folder)),
        el('span', { class: 'hint', id: 'ai-guide-tae' }, '⚡ 영상으로 푸는 것까지 빠르게 하려면: ', el('a', { href: TAE_FILE.url, target: '_blank', rel: 'noopener' }, TAE_FILE.file), ` (${TAE_FILE.size}) → `, el('code', {}, TAE_FILE.folder), ' (파일 이름을 바꾸지 마세요)')),
      el('li', {}, '위의 「연결 확인」을 누릅니다. 브라우저가 내 PC(로컬 네트워크)에 연결해도 되는지 물으면 「허용」을 눌러 주세요.')
    ),
    el('p', { class: 'hint' }, '그림과 프롬프트는 내 PC의 ComfyUI로만 보내집니다. 다른 서버로 나가지 않습니다.')
  );

  function renderModels(info) {
    modelList.hidden = !info;
    if (!info) return;
    const m = findWanModels(info);
    const row = (ok, text, extra) => el('li', { class: ok ? 'ok' : 'no' }, el('span', { class: 'mark' }, ok ? '✔' : '✘'), el('span', {}, text, extra || null));
    const rows = WAN_FILES.map((f) => {
      const have = f.key === 'unet' ? m.unet || m.gguf : m[f.key];
      return have
        ? row(true, `${f.label}: ${have}`)
        : row(false, `${f.label} 없음 — `, el('span', {}, el('a', { href: f.url, target: '_blank', rel: 'noopener' }, `${f.file} (${f.size})`), ' 를 ', el('code', {}, f.folder), ' 에 넣어 주세요'));
    });
    if (m.nodesMissing.length) rows.push(row(false, `ComfyUI가 오래됐습니다. 최신으로 업데이트해 주세요 (없는 기능: ${m.nodesMissing.join(', ')})`));
    rows.push(m.fastPick
      ? row(true, `빠른 영상: ${m.fastUnet || m.fast}`)
      : el('li', { class: 'opt', id: 'ai-fast-missing' }, el('span', { class: 'mark' }, '–'), el('span', {}, '빠른 영상 파일 없음 (없어도 되지만 있으면 몇 배 빨라집니다) — ', el('a', { href: FAST_WAN_FILE.url, target: '_blank', rel: 'noopener' }, `${FAST_WAN_FILE.file} (${FAST_WAN_FILE.size})`), ' 를 ', el('code', {}, FAST_WAN_FILE.folder), ' 에 넣어 주세요')));
    if (m.fastPick && m.fastNodesMissing.length) rows.push(row(false, `빠르게 만들려면 ComfyUI를 최신으로 업데이트해 주세요 (없는 기능: ${m.fastNodesMissing.join(', ')})`));
    rows.push(m.tae
      ? row(true, `빠른 풀기: ${m.tae}`)
      : el('li', { class: 'opt', id: 'ai-tae-missing' }, el('span', { class: 'mark' }, '–'), el('span', {}, '빠른 풀기 파일 없음 (없어도 되지만 있으면 영상으로 푸는 시간이 수십 배 줄어듭니다) — ', el('a', { href: TAE_FILE.url, target: '_blank', rel: 'noopener' }, `${TAE_FILE.file} (${TAE_FILE.size})`), ' 를 이름 그대로 ', el('code', {}, TAE_FILE.folder), ' 에 넣어 주세요')));
    modelList.replaceChildren(...rows);
    ui.models = m;
    syncSpeed();
    syncDecode();
  }

  function showConn(info, error) {
    connChip.className = 'chip ' + (info ? 'chip-ok' : 'chip-muted');
    if (info) {
      const gpu = info.deviceType === 'cpu' ? 'CPU (그래픽 카드 없음)' : `${info.device}${info.vramGB ? ` · ${Math.round(info.vramGB)}GB` : ''}`;
      connChip.textContent = `연결됨 · ${gpu}`;
      ui.cpu = info.deviceType === 'cpu';
      connStatus.textContent = `ComfyUI ${info.version}${ui.cpu ? ` — 그래픽 카드 없이(CPU) 돕니다. ⚡ 빠르게와 빠른 풀기로 만드세요(개발용 서버 4코어에서 1초 영상 약 4분 20초).` : ''}`;
      connStatus.classList.toggle('warn', ui.cpu);
      const lacking = ui.cpu && info.argv ? CPU_FLAGS.filter((f) => !info.argv.includes(f)) : [];
      cpuFlags.hidden = !lacking.length;
      cpuFlags.textContent = lacking.length
        ? `⚠ ComfyUI를 ${lacking.join(' ')} 없이 켰습니다. 그래픽 카드 없이는 모델을 크게 풀어 들고 있어 메모리가 넘치고(16GB PC에서) 아주 느려지거나 꺼질 수 있습니다. 켤 때 ${CPU_FLAGS.join(' ')} 를 붙여 다시 켜 주세요(설치 도구가 만든 켜는 파일에는 붙어 있습니다).`
        : '';
    } else {
      connChip.textContent = '연결 안 됨';
      ui.cpu = false;
      cpuFlags.hidden = true;
      connStatus.textContent = error ? `⚠ ${error.message}` : '';
      connStatus.classList.toggle('warn', !!error);
      if (error && ['cors', 'offline'].includes(error.kind)) guide.open = true;
    }
    renderModels(info);
  }
  bus.on('comfy:changed', (info) => { if (info) showConn(info); });

  // 이번 영상에 쓸 빠른 영상 파일·작은 VAE. 진짜 작업과 미리 읽기가 같은 파일을 고르도록 한 곳에서 정한다
  function wanOptions(models) {
    return {
      fast: ui.speed === 'fast' && models.fastReady ? models.fastPick : null,
      tae: ui.decode === 'fast' ? models.tae : null,
    };
  }

  // 연결돼 있고 영상 모델이 다 있으면, 프롬프트를 쓰는 동안 같은 파일을 미리 읽혀 둔다(첫 작업 빠르게).
  // 연결된 뒤에만 보낸다 — 페이지를 열기만 해서는 내 PC로 아무것도 보내지 않는다.
  function warmVideo() {
    const info = comfyInfo();
    if (!info || ui.mode !== 'wan' || ui.busy) return;
    const models = findWanModels(info);
    if (!models.ready) return;
    const { fast, tae } = wanOptions(models);
    const key = ['wan', fast?.unet || models.gguf || models.unet, fast?.lora || '', models.clip, models.vae, tae || ''].join('|');
    warmUp('wan', key, () => wanWarmup({ models, fast, tae }));
  }

  async function connect({ quiet = false } = {}) {
    const url = normalizeUrl(urlInput.value);
    if (!url) { showConn(null, new Error('주소를 읽지 못했습니다. 예) http://127.0.0.1:8188')); return null; }
    urlInput.value = url;
    saveComfySettings({ url });
    connBtn.disabled = true;
    connChip.className = 'chip chip-busy';
    connChip.textContent = '확인 중…';
    try {
      const info = await refreshComfy({ url, onStatus: (s) => (connStatus.textContent = s) });
      showConn(info);
      if (!quiet) toast('내 PC의 ComfyUI에 연결했습니다', 'ok');
      warmVideo();
      return info;
    } catch (e) {
      showConn(null, e);
      return null;
    } finally {
      connBtn.disabled = false;
    }
  }

  // ── 만들 것 고르기
  const modes = [
    { id: 'wan', name: '🎬 그림 → 영상', hint: '시작 이미지 속 장면이 프롬프트대로 움직입니다 (Wan 2.2 5B 모델). 같은 캐릭터 그림을 시작 이미지로 쓰면 생김새가 그대로 이어집니다.' },
    { id: 'custom', name: '🧩 내 워크플로', hint: 'ComfyUI에서 직접 짠 작업(워크플로)을 올려 두고, 여기서 프롬프트와 시작 이미지만 바꿔 가며 돌립니다. 다른 영상·그림 모델도 쓸 수 있습니다.' },
  ];
  const modeHint = el('p', { class: 'hint' });
  const modeRow = el('div', { class: 'seg seg-2', role: 'tablist', id: 'ai-mode' }, modes.map((m) => el('button', { role: 'tab', dataset: { id: m.id }, onclick: () => { ui.mode = m.id; saveComfySettings({ mode: m.id }); sync(); warmVideo(); } }, m.name)));

  // ── 시작 이미지
  const slotImg = el('img', { alt: '시작 이미지', hidden: true });
  const slotPh = el('span', { class: 'slot-ph' }, '＋', el('small', {}, '시작 이미지'));
  const slot = el('button', {
    class: 'slot', id: 'ai-start', title: '시작 이미지 선택',
    onclick: async () => {
      const id = await pickImage('시작 이미지 선택');
      if (id) setStart(id);
    },
  }, slotImg, slotPh);
  const clearBtn = el('button', { class: 'btn btn-small', id: 'ai-start-clear', hidden: true, onclick: () => setStart(null) }, '비우기');
  const slotNote = el('p', { class: 'hint' });
  async function setStart(id) {
    ui.startId = id;
    const url = id ? await thumbUrlById(id) : null;
    if (id && !url) ui.startId = null; // 갤러리에서 지워진 이미지
    slotImg.hidden = !url;
    slotPh.hidden = !!url;
    clearBtn.hidden = !url;
    if (url) slotImg.src = url;
  }

  // ── 프롬프트
  const prompt = el('textarea', { id: 'ai-prompt', rows: 3, maxLength: 800, placeholder: '예) 소녀가 천천히 고개를 돌려 카메라를 보고 웃는다. 머리카락이 바람에 날린다' });
  const translated = el('p', { class: 'hint translated', id: 'ai-translated', hidden: true });

  // ── 크기·길이·고급
  /** 눌린 단추 표시를 값에 맞춘다 (코드에서 값을 바꿨을 때도 쓴다) */
  const markChips = (row, value) => {
    for (const b of row.children) {
      const on = b.dataset.id === String(value);
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', on);
    }
  };
  const chipRow = (id, items, get, set) => {
    const row = el('div', { class: 'chips', role: 'radiogroup', id }, items.map((it) =>
      el('button', { class: 'chip-btn', role: 'radio', dataset: { id: it.id }, title: it.title || '', onclick: () => { set(it.id); markChips(row, it.id); } }, it.name)));
    markChips(row, get());
    return row;
  };
  // 속도: 빠르게(FastWan — 3번만 그린다) · 꼼꼼하게(원래 모델 — 20번). 빠른 영상 파일이 없으면 꼼꼼하게로 만든다
  const speedHint = el('p', { class: 'hint', id: 'ai-speed-hint' });
  const speedRow = chipRow('ai-speed', [
    { id: 'fast', name: '⚡ 빠르게', title: `FastWan — ${FAST_STEPS}번만 그립니다` },
    { id: 'normal', name: '꼼꼼하게', title: '원래 모델 — 고급 설정의 그리는 횟수만큼(기본 20번)' },
  ], () => ui.speed, (v) => { ui.speed = v; saveComfySettings({ speed: v }); syncSpeed(); syncLong(); warmVideo(); });
  function syncSpeed() {
    const m = ui.models;
    // 그래픽 카드 없는 PC에서 LoRA를 덧입히면 메모리가 크게 는다(개발용 서버 13GB 한도에서 두 번 꺼짐, 12/20)
    const cpuLora = ui.speed === 'fast' && !!m?.fastReady && !!m.fastPick?.lora && ui.cpu;
    speedHint.classList.toggle('warn', (ui.speed === 'fast' && !!m && !m.fastReady) || cpuLora);
    speedHint.textContent = ui.speed === 'normal'
      ? '원래 모델로 그리는 횟수(기본 20번)만큼 그립니다. 빠르게보다 몇 배 오래 걸립니다.'
      : !m
        ? `빠른 영상 파일(FastWan, ${FAST_WAN_FILE.size})이 있으면 ${FAST_STEPS}번만 그려 몇 배 빨리 만듭니다. 연결하면 파일이 있는지 알려 드립니다.`
        : cpuLora
          ? `⚠ 그래픽 카드 없이(CPU) 도는 ComfyUI에서는 빠른 영상 LoRA를 덧입히는 동안 메모리가 크게 늘어 꺼질 수 있습니다(개발용 서버 13GB에서 두 번 꺼짐). 설치 도구를 다시 실행하면 그래픽 카드 없는 PC용으로 미리 합친 파일(5GB)을 만들어 둡니다.`
        : m.fastReady
          ? `${FAST_STEPS}번만 그려 몇 배 빨리 만듭니다(FastWan). 움직임·화질이 꼼꼼하게와 조금 다를 수 있습니다.`
          : !m.ready
            ? '영상 모델 파일이 아직 다 있지 않습니다. 위 목록에서 빠진 파일부터 넣어 주세요.'
          : !m.fastPick
            ? `빠른 영상 파일(FastWan, ${FAST_WAN_FILE.size})이 없어 지금은 꼼꼼하게로 만듭니다. 「처음이라면」 안내의 3번에서 받을 수 있습니다.`
            : '지금 ComfyUI에는 빠르게 만드는 기능이 없어 꼼꼼하게로 만듭니다. ComfyUI를 최신으로 업데이트해 주세요.';
  }
  // 영상 풀기: 그린 결과(latent)를 영상으로 바꾸는 단계. 그래픽 카드 없는 PC에서는 이것이 가장 오래 걸렸다(12/21 측정)
  const decodeHint = el('p', { class: 'hint', id: 'ai-decode-hint' });
  const decodeRow = chipRow('ai-decode', [
    { id: 'fast', name: '⚡ 빠르게', title: `작은 VAE(${TAE_FILE.file})로 풉니다` },
    { id: 'clean', name: '깨끗하게', title: '원래 VAE로 풉니다' },
  ], () => ui.decode, (v) => { ui.decode = v; saveComfySettings({ decode: v }); syncDecode(); warmVideo(); });
  function syncDecode() {
    const m = ui.models;
    decodeHint.classList.toggle('warn', ui.decode === 'fast' && !!m?.ready && !m.tae);
    decodeHint.textContent = ui.decode === 'clean'
      ? '원래 VAE로 풉니다. 가장 깨끗하지만, 그래픽 카드 없는 PC에서는 1초짜리를 푸는 데만 몇 분 걸립니다.'
      : !m
        ? `작은 VAE 파일(${TAE_FILE.size})이 있으면 영상으로 푸는 시간을 수십 배 줄입니다. 연결하면 파일이 있는지 알려 드립니다.`
        : m.tae
          ? '작은 VAE로 풀어 몇 초 만에 끝냅니다. 털·머리카락 같은 잔결이 원래 VAE보다 조금 거칠 수 있습니다. 마음에 드는 장면을 마지막으로 뽑을 때는 「깨끗하게」를 권합니다.'
          : `작은 VAE 파일(${TAE_FILE.file}, ${TAE_FILE.size})이 없어 지금은 원래 VAE로 풉니다. 「처음이라면」 안내의 3번에서 받을 수 있습니다.`;
  }
  const sizeRow = chipRow('ai-size', VIDEO_SIZES.map((s) => ({ ...s, title: `${s.width}×${s.height}` })), () => ui.size, (v) => { ui.size = v; saveComfySettings({ size: v }); syncLong(); });
  const lengthRow = chipRow('ai-length', VIDEO_LENGTHS, () => ui.length, (v) => { ui.length = Number(v); saveComfySettings({ length: ui.length }); syncLong(); });
  // 길게 만들기: 끝 장면에서 이어 만들어 한 편으로 (Flow의 연장, Higgsfield의 Extend 에 해당)
  const partsRow = chipRow('ai-parts', VIDEO_PARTS, () => ui.parts, (v) => { ui.parts = Number(v); saveComfySettings({ parts: ui.parts }); syncLong(); });
  const partsHint = el('p', { class: 'hint', id: 'ai-parts-hint' });
  // 초안으로 먼저 보기 (Flow의 360p 초안, Higgsfield의 Draft Mode 에 해당)
  const draftToggle = el('input', { type: 'checkbox', id: 'ai-draft', checked: ui.draft, onchange: () => { ui.draft = draftToggle.checked; saveComfySettings({ draft: ui.draft }); syncLong(); } });
  const draftHint = el('p', { class: 'hint', id: 'ai-draft-hint' });
  function syncLong() {
    const secs = Math.round((ui.length - 1) / VIDEO_FPS);
    const full = VIDEO_SIZES.find((x) => x.id === ui.size) || VIDEO_SIZES[0];
    const d = draftSizeOf(full);
    const same = d.width === full.width && d.height === full.height;
    const fastNow = ui.speed === 'fast' && ui.models?.fastReady;
    draftHint.textContent = ui.draft
      ? `${fastNow ? (same ? `고른 크기(${d.width}×${d.height})가 이미 작아서 초안과 본편이 같은 크기로` : `작게(${d.width}×${d.height})`) : same ? `고른 크기(${d.width}×${d.height})가 이미 작아서 그리는 횟수만 줄여(${DRAFT_STEPS}번까지)` : `작게(${d.width}×${d.height})·적은 횟수(${DRAFT_STEPS}번까지)로`} 빨리 만들어 움직임부터 봅니다. 마음에 들면 결과의 「✨ 본편 만들기」로 고른 설정대로 다시 만듭니다. 같은 프롬프트·시드·시작 그림을 쓰지만 움직임이 초안과 똑같지는 않습니다.`
      : '켜 두면 작고 빠른 초안부터 만듭니다. 프롬프트가 통하는지 먼저 보고 싶을 때 쓰세요.';
    for (const b of partsRow.children) b.disabled = ui.draft;
    partsHint.textContent = ui.draft
      ? '초안은 한 조각만 만듭니다.'
      : ui.parts > 1
        ? `앞 조각의 끝 장면에서 이어 만들어 약 ${secs * ui.parts}초로 늘리고, 씬빌더에 차례로 넣습니다. 프롬프트를 여러 줄로 쓰면 한 줄이 한 조각의 움직임이 됩니다. 이어 갈수록 화질과 생김새가 조금씩 흐트러질 수 있습니다.`
        : '더 긴 장면이 필요하면 조각 수를 늘리세요. 끝 장면에서 이어 만들어 씬빌더에 차례로 넣습니다.';
  }
  const steps = el('input', { type: 'number', id: 'ai-steps', min: 4, max: 50, value: Number(saved.steps) || 20, 'aria-label': '그리는 횟수', onchange: () => saveComfySettings({ steps: Number(steps.value) || 20 }) });
  const warmToggle = el('input', { type: 'checkbox', id: 'ai-warmup', checked: warmupOn(), onchange: () => { saveComfySettings({ warmup: warmToggle.checked }); if (warmToggle.checked) warmVideo(); } });
  const seed = el('input', { type: 'number', id: 'ai-seed', min: 0, max: 2147483647, value: randomSeed(), 'aria-label': '시드' });
  const wanBox = el(
    'div',
    { class: 'stack' },
    el('div', { class: 'field-label' }, '속도'),
    speedRow,
    speedHint,
    el('div', { class: 'field-label' }, '영상 풀기 (VAE)'),
    decodeRow,
    decodeHint,
    el('div', { class: 'field-label' }, '크기'),
    sizeRow,
    el('div', { class: 'field-label' }, `길이 (1초에 ${VIDEO_FPS}장)`),
    lengthRow,
    el('p', { class: 'hint' }, '처음에는 「가볍게」와 2초로 해 보세요. 크기와 길이를 늘릴수록 그래픽 카드 메모리와 시간이 많이 듭니다.'),
    el('label', { class: 'check check-tight' }, draftToggle, el('span', {}, '⚡ 초안으로 먼저 보기')),
    draftHint,
    el('div', { class: 'field-label' }, '길게 만들기'),
    partsRow,
    partsHint,
    el('details', { class: 'guide' }, el('summary', {}, '고급 설정'),
      el('div', { class: 'row' },
        el('label', { class: 'mini-field grow' }, el('span', {}, '그리는 횟수(steps) — 많을수록 또렷하고 느림. 「꼼꼼하게」에만 쓰입니다'), steps)),
      el('label', { class: 'check' }, warmToggle, el('span', {}, '연결하면 모델을 미리 읽어 두기 — 프롬프트를 쓰는 동안 내 PC가 모델 파일을 읽어 두어 첫 작업이 빨라집니다')))
  );

  // ── 내 워크플로
  const wfInfo = el('p', { class: 'hint', id: 'ai-wf-info' });
  const wfFile = el('input', {
    type: 'file', accept: '.json,application/json', hidden: true, id: 'ai-wf-file',
    onchange: async () => {
      const f = wfFile.files[0];
      wfFile.value = '';
      if (!f) return;
      const text = await f.text();
      const parsed = parseWorkflow(text);
      if (!parsed.ok) return toast(parsed.error, 'error', 8000);
      ui.custom = parsed;
      ui.customName = f.name;
      saveComfySettings({ customText: text, customName: f.name });
      toast('워크플로를 올렸습니다', 'ok');
      sync();
    },
  });
  const wfClear = el('button', { class: 'btn btn-small', id: 'ai-wf-clear', onclick: () => { ui.custom = null; ui.customName = ''; saveComfySettings({ customText: '', customName: '' }); sync(); } }, '지우기');
  const customBox = el(
    'div',
    { class: 'stack' },
    el('div', { class: 'row' }, el('button', { class: 'btn', id: 'ai-wf-pick', onclick: () => wfFile.click() }, '📄 워크플로 파일 고르기'), wfClear, wfFile),
    wfInfo,
    el('p', { class: 'hint' }, 'ComfyUI 메뉴의 「워크플로 → 내보내기(API)」로 저장한 .json 파일을 올리세요. 프롬프트·시작 이미지·시드 자리는 알아서 찾습니다. 직접 정하려면 파일 안의 값을 {{prompt}} {{negative}} {{image}} {{seed}} 로 바꿔 두면 됩니다.')
  );

  // ── 실행
  const goBtn = el('button', { class: 'btn btn-primary btn-wide', id: 'ai-go', onclick: () => run() }, '🎬 AI 영상 만들기');
  const cancelBtn = el('button', { class: 'btn btn-wide', id: 'ai-cancel', hidden: true, onclick: () => ui.ctrl?.abort() }, '취소');
  const bar = el('progress', { class: 'ai-progress', id: 'ai-progress', max: 1, hidden: true });
  const status = el('p', { class: 'status-line', id: 'ai-status', 'aria-live': 'polite' });
  const grid = el('div', { class: 'grid', id: 'ai-results' });

  let timer = null;
  function setBusy(on) {
    ui.busy = on;
    goBtn.hidden = on;
    cancelBtn.hidden = !on;
    testBtn.disabled = on;
    bar.hidden = !on;
    clearInterval(timer);
    if (on) bar.removeAttribute('value');
  }
  /** 진행 문구 뒤에 지난 시간을 붙여 보여 준다 (몇 분씩 걸리는 작업이라 멈춘 게 아님을 알 수 있게) */
  function progressReporter() {
    const t0 = Date.now();
    let text = '';
    const paint = () => {
      const s = Math.floor((Date.now() - t0) / 1000);
      status.textContent = `${text} · ${s >= 60 ? `${Math.floor(s / 60)}분 ` : ''}${s % 60}초 지남`;
    };
    timer = setInterval(paint, 1000);
    return (t, p) => {
      text = t;
      if (p == null) bar.removeAttribute('value');
      else bar.value = p;
      paint();
    };
  }
  function fail(e, what) {
    if (e.name === 'AbortError') {
      status.textContent = '취소했습니다.';
      return;
    }
    console.warn(`[ai] ${what}`, e);
    status.textContent = '';
    toast(e.message, 'error', 9000);
    if (['offline', 'cors', 'permission', 'address'].includes(e.kind)) showConn(null, e);
  }

  async function startImageFile(info, width, height, signal) {
    if (!ui.startId) return null;
    const asset = await getAsset(ui.startId);
    if (!asset) { await setStart(null); return null; }
    const blob = width ? await coverResize(asset.blob, width, height) : asset.blob;
    const ext = width ? 'png' : (asset.blob.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
    return uploadImage(info.url, blob, `smoothie-${asset.id}.${ext}`, { signal });
  }

  /**
   * @param {{final?:string, seed?:number}} [opts] final: 본편으로 다시 만드는 초안의 id (초안·길게 만들기 설정을 무시하고 한 조각만 만든다)
   */
  async function run(opts = {}) {
    if (ui.busy) return;
    const text = prompt.value.trim();
    const wan = ui.mode === 'wan';
    if (wan && !text) { toast('어떻게 움직일지 프롬프트를 적어 주세요', 'warn'); prompt.focus(); return; }
    if (ui.mode === 'custom' && !ui.custom) { toast('먼저 워크플로 파일을 올려 주세요', 'warn'); return; }
    if (ui.mode === 'custom' && ui.custom.plan.tokens.includes('image') && !ui.startId) { toast('이 워크플로는 시작 이미지가 필요합니다({{image}} 자리). 시작 이미지를 골라 주세요', 'warn', 6000); return; }
    const draft = wan && ui.draft && !opts.final;
    const parts = wan && !draft && !opts.final ? ui.parts : 1;
    ui.ctrl = new AbortController();
    const { signal } = ui.ctrl;
    setBusy(true);
    translated.hidden = true;
    const report = progressReporter();
    const made = []; // 이번에 만든 영상들 (길게 만들기에서 앞 조각의 끝 장면을 꺼내고, 끝나면 씬빌더에 넣는다)
    let firstStart; // 첫 조각의 시작 이미지. 길게 만들기가 끝나면 시작 이미지 칸을 이것으로 되돌린다
    try {
      report('내 PC에 연결하는 중…', null);
      const info = await ensureComfy({ url: normalizeUrl(urlInput.value) || undefined, signal, onStatus: (s) => report(s, null) });
      let models = null;
      if (wan) {
        models = findWanModels(info);
        if (!models.ready) {
          guide.open = true;
          throw new Error(models.nodesMissing.length ? 'ComfyUI가 오래돼 영상 기능이 없습니다. ComfyUI를 최신으로 업데이트해 주세요.' : `영상 모델 파일이 없습니다: ${models.missing.map((f) => f.file).join(', ')}. 「처음이라면」 안내의 3번을 따라 넣은 뒤 「연결 확인」을 눌러 주세요.`);
        }
      }
      const full = VIDEO_SIZES.find((s) => s.id === ui.size) || VIDEO_SIZES[0];
      const size = draft ? draftSizeOf(full) : full;
      const fullSteps = Math.min(50, Math.max(4, Number(steps.value) || 20));
      // 빠르게: 빠른 영상 파일이 있으면 3번만 그린다. 없으면 꼼꼼하게로 만들고 알려 준다
      const fast = wan ? wanOptions(models).fast : null;
      if (wan && ui.speed === 'fast' && !fast) {
        toast(models.fastPick ? '이 ComfyUI에는 빠르게 만드는 기능이 없어 꼼꼼하게(느림)로 만듭니다. ComfyUI를 업데이트하면 빨라집니다.' : `빠른 영상 파일(${FAST_WAN_FILE.size})이 없어 꼼꼼하게(느림)로 만듭니다. 「처음이라면」 안내의 3번에서 받을 수 있습니다.`, 'warn', 7000);
      }
      const useSteps = fast ? FAST_STEPS : draft ? Math.min(fullSteps, DRAFT_STEPS) : fullSteps;
      // 영상 풀기: 작은 VAE 파일이 있으면 그것으로 푼다. 없으면 원래 VAE로 풀고 알려 준다
      const tae = wan ? wanOptions(models).tae : null;
      if (wan && ui.decode === 'fast' && !tae) toast(`작은 VAE 파일(${TAE_FILE.size})이 없어 원래 VAE로 풉니다(느림). 「처음이라면」 안내의 3번에서 받을 수 있습니다.`, 'warn');
      const seedValue = opts.seed ?? (Number(seed.value) || randomSeed());
      const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
      const chainId = parts > 1 ? `chain_${Date.now().toString(36)}` : null;
      let videos = 0;
      let images = 0;
      for (let part = 0; part < parts; part++) {
        const say = parts > 1 ? (t, p) => report(`조각 ${part + 1}/${parts} · ${t}`, p) : report;
        // 길게 만들기에서 프롬프트가 여러 줄이면 한 줄이 한 조각이다(줄이 모자라면 마지막 줄을 되풀이)
        const partText = parts > 1 && lines.length > 1 ? lines[Math.min(part, lines.length - 1)] : text;
        const partSeed = seedValue + part;
        const mentioned = findMentions(partText);
        if (part > 0) {
          // 앞 조각의 마지막 장면에서 이어 간다
          say('앞 조각의 마지막 장면을 꺼내는 중…', null);
          const prev = made.at(-1);
          const f = await videoFrame(prev.blob, 'last');
          const joint = await addImageAsset(await canvasToBlob(f.canvas, 'image/png'), { source: 'snapshot', from: prev.id, note: '길게 만들기 이음 장면' });
          await setStart(joint.id);
        } else if (wan && mentioned.length && !ui.startId) {
          // 캐릭터가 나오는데 시작 이미지가 없으면, 기준 그림을 보고 첫 장면부터 그린다. 그래야 영상 속 생김새가 기준 그림과 같아진다.
          // 초안이어도 본편 크기로 그려 둔다(본편을 만들 때 그대로 다시 쓴다).
          if (findKleinModels(info).ready && mentioned.some((c) => c.refId)) {
            say('캐릭터 기준 그림으로 첫 장면을 그리는 중…', null);
            const frame = await generateImage({
              prompt: partText, styleId: 'none', engineId: 'comfy', width: full.width, height: full.height, seed: partSeed, signal,
              onStatus: (s) => say(`첫 장면: ${s}`, null), meta: { note: 'AI 영상 첫 장면' },
            });
            await setStart(frame.id);
          } else {
            toast('캐릭터 기준 그림을 보고 그리는 모델(FLUX.2 klein)이나 기준 그림이 없어, 생김새 설명만으로 만듭니다. 기준 그림과 다르게 나올 수 있습니다.', 'warn', 7000);
          }
        }
        if (part === 0) firstStart = ui.startId;
        let promptEn = partText;
        const showSent = (tr) => {
          translated.textContent = translationNote(tr);
          translated.classList.toggle('warn', tr.via === 'failed');
          translated.hidden = false;
        };
        if (mentioned.length) {
          // 영상 모델은 그림을 따로 받지 않으므로(시작 이미지 한 장뿐) 누가 누구인지 생김새 설명으로 알려 준다
          const built = await castPrompt(partText, { reference: false, translate: state.translate, signal, onStatus: (s) => say(s, null) });
          promptEn = built.prompt;
          showSent({ text: built.prompt, via: built.translation?.via === 'failed' ? 'failed' : 'cast' });
        } else if (partText && state.translate && hasKorean(partText)) {
          const tr = await translatePrompt(partText, { signal, onStatus: (s) => say(s, null) });
          promptEn = tr.text;
          showSent(tr);
        }
        let workflow;
        if (wan) {
          say('시작 이미지를 내 PC로 보내는 중…', null);
          const image = await startImageFile(info, size.width, size.height, signal);
          workflow = wanImageToVideo({ models, image, prompt: promptEn, width: size.width, height: size.height, length: ui.length, steps: useSteps, seed: partSeed, fast, tae });
        } else {
          const image = ui.custom.slots.image ? await startImageFile(info, 0, 0, signal) : null;
          workflow = fillWorkflow(ui.custom, { prompt: promptEn, image: image || '', seed: partSeed });
        }
        const results = await runWorkflow(info.url, workflow, { signal, onStatus: say });
        const meta = { prompt: partText || undefined, seed: partSeed, model: wan ? 'wan2.2-5b' : `custom:${ui.customName}`, startFrom: ui.startId || undefined };
        if (wan) Object.assign(meta, { frames: ui.length, steps: useSteps, speed: fast ? 'fast' : 'normal', decode: tae ? 'fast' : 'clean' });
        if (draft) meta.draft = { size: full.id, steps: fullSteps }; // 본편으로 다시 만들 때 쓸 값
        if (opts.final) meta.finalOf = opts.final;
        if (chainId) meta.chain = { id: chainId, index: part, total: parts };
        if (mentioned.length) meta.cast = mentioned.map((c) => c.name);
        if (promptEn !== partText) meta.promptEn = promptEn;
        for (const r of results) {
          if (r.kind === 'video') { made.push(await saveVideoResult(r.blob, r.filename, meta)); videos++; }
          else { await addImageAsset(r.blob, { ...meta, engine: 'comfy', source: 'generated' }); images++; }
        }
        if (parts > 1 && made.length !== part + 1) throw new Error('영상이 돌아오지 않아 이어 만들 수 없습니다.');
      }
      const count = [videos && `영상 ${videos}개`, images && `그림 ${images}장`].filter(Boolean).join(', ');
      if (parts > 1) {
        // 이음 장면이 두 번 나오지 않게, 둘째 조각부터는 첫 장면(앞 조각의 끝 장면과 같은 그림)을 잘라 내고 넣는다
        for (const [i, v] of made.entries()) await addClipToScene(v, { clipStart: i ? 1 / VIDEO_FPS : 0, quiet: true });
        const secs = made.reduce((sum, v) => sum + (v.meta.duration || 0), 0);
        status.textContent = `완료! ${made.length}조각(약 ${Math.round(secs)}초)을 갤러리에 저장하고 씬빌더에 차례로 넣었습니다. 씬빌더에서 한 편으로 내보내세요.`;
      } else {
        status.textContent = draft
          ? `초안 완료! 갤러리에 저장했습니다 (${count}). 마음에 들면 결과의 「✨ 본편 만들기」를 누르세요.`
          : `완료! 갤러리에 저장했습니다 (${count}).`;
      }
      toast(videos ? (draft ? 'AI 영상 초안을 만들었습니다' : 'AI 영상을 만들었습니다') : '내 PC에서 그림을 만들었습니다', 'ok');
      seed.value = randomSeed();
    } catch (e) {
      fail(e, '영상 생성 실패');
      if (parts > 1 && made.length) status.textContent = `${status.textContent} 끝난 조각 ${made.length}개는 갤러리에 있습니다.`.trim();
    } finally {
      // 길게 만들기는 시작 이미지 칸을 이음 장면으로 바꿔 가며 돈다. 끝나면 처음 것으로 되돌린다.
      if (parts > 1 && firstStart !== undefined && ui.startId !== firstStart) await setStart(firstStart);
      setBusy(false);
      ui.ctrl = null;
    }
  }

  async function runTest() {
    if (ui.busy) return;
    ui.ctrl = new AbortController();
    const { signal } = ui.ctrl;
    setBusy(true);
    const report = progressReporter();
    try {
      report('내 PC에 연결하는 중…', null);
      const info = await ensureComfy({ url: normalizeUrl(urlInput.value) || undefined, signal, onStatus: (s) => report(s, null) });
      const asset = ui.startId ? await getAsset(ui.startId) : null;
      const blob = asset ? await coverResize(asset.blob, 320, 192) : await testPattern();
      const image = await uploadImage(info.url, blob, 'smoothie-test.png', { signal });
      const results = await runWorkflow(info.url, testVideo({ image }), { signal, onStatus: report });
      const video = results.find((r) => r.kind === 'video');
      if (!video) throw new Error('영상이 돌아오지 않았습니다.');
      const f = await videoFrame(video.blob, 'last');
      status.textContent = `연결 시험 성공! 내 PC가 만든 ${f.width}×${f.height} · ${f.duration.toFixed(1)}초 영상을 받았습니다.`;
      toast('연결 시험에 성공했습니다. 이제 모델 파일만 있으면 됩니다.', 'ok', 5000);
    } catch (e) {
      fail(e, '연결 시험 실패');
    } finally {
      setBusy(false);
      ui.ctrl = null;
    }
  }

  // ── 다른 탭에서 넘어오기
  bus.on('ai:start', async (assetId) => {
    await setStart(assetId);
    bus.emit('tab:show', 'ai');
  });
  bus.on('ai:continue', async (assetId) => {
    try {
      const asset = await getAsset(assetId);
      if (!asset) return;
      const f = await videoFrame(asset.blob, 'last');
      const m = asset.meta || {};
      const frame = await addImageAsset(await canvasToBlob(f.canvas, 'image/png'), { source: 'snapshot', from: asset.id, prompt: m.prompt ? `이어가기: ${m.prompt}` : undefined });
      await setStart(frame.id);
      if (m.prompt && !prompt.value.trim()) prompt.value = m.prompt;
      bus.emit('tab:show', 'ai');
      toast('영상의 마지막 장면을 시작 이미지로 넣었습니다. 다음 움직임을 적어 주세요.', 'ok', 5000);
    } catch (e) {
      toast(e.message, 'error', 7000);
    }
  });

  // 초안 카드의 「본편 만들기」: 초안과 같은 프롬프트·시드·시작 그림으로, 처음 골랐던 크기로 다시 만든다
  bus.on('ai:final', async (assetId) => {
    const asset = await getAsset(assetId);
    const m = asset?.meta;
    if (!m?.draft) return;
    if (ui.busy) return toast('지금 만드는 것이 끝난 뒤에 눌러 주세요', 'warn');
    bus.emit('tab:show', 'ai');
    ui.mode = 'wan';
    prompt.value = m.prompt || '';
    if (VIDEO_SIZES.some((x) => x.id === m.draft.size)) { ui.size = m.draft.size; markChips(sizeRow, ui.size); }
    if (VIDEO_LENGTHS.some((x) => x.id === m.frames)) { ui.length = m.frames; markChips(lengthRow, ui.length); }
    steps.value = m.draft.steps;
    if (m.speed === 'fast' || m.speed === 'normal') { ui.speed = m.speed; markChips(speedRow, ui.speed); syncSpeed(); }
    if (m.decode === 'fast' || m.decode === 'clean') { ui.decode = m.decode; markChips(decodeRow, ui.decode); syncDecode(); }
    seed.value = m.seed;
    await setStart(m.startFrom && (await getAsset(m.startFrom)) ? m.startFrom : null);
    sync();
    run({ final: asset.id, seed: m.seed });
  });

  root.append(
    el(
      'aside',
      { class: 'panel' },
      el('h2', {}, 'AI 영상 (내 PC)'),
      el('div', { class: 'box' },
        el('div', { class: 'row' }, el('span', { class: 'field-label box-title' }, '내 PC 연결'), el('span', { class: 'spacer' }), connChip),
        el('div', { class: 'row tight' }, urlInput, connBtn),
        connStatus,
        cpuFlags,
        warmLine,
        modelList,
        el('div', { class: 'row' }, testBtn),
        guide),
      modeRow,
      modeHint,
      el('div', { class: 'field-label' }, '시작 이미지'),
      el('div', { class: 'slots' }, slot, clearBtn),
      slotNote,
      el('label', { class: 'field-label', for: 'ai-prompt' }, '프롬프트 (어떻게 움직일지)'),
      prompt,
      castChips(prompt, 'ai-cast'),
      translated,
      wanBox,
      customBox,
      el('div', { class: 'row' },
        el('label', { class: 'mini-field grow' }, el('span', {}, '시드 (같은 숫자면 같은 결과)'),
          el('div', { class: 'row tight' }, seed, el('button', { class: 'btn btn-small', title: '새 시드', 'aria-label': '새 시드', onclick: () => (seed.value = randomSeed()) }, '🎲')))),
      goBtn,
      cancelBtn,
      bar,
      status
    ),
    el(
      'section',
      { class: 'content' },
      el('div', { class: 'content-head' }, el('h3', {}, '내 PC로 만든 것'), el('span', { class: 'hint' }, '결과는 이 브라우저와 ComfyUI의 output/smoothie 폴더에 저장됩니다')),
      grid
    )
  );

  async function renderGrid() {
    const mine = (await listAssets()).filter((a) => a.meta?.engine === 'comfy' && (a.kind === 'video' || a.meta?.model)).slice(0, 60);
    grid.replaceChildren(...mine.map(assetCard));
    if (!mine.length) {
      grid.append(
        el('div', { class: 'empty' },
          el('div', { class: 'empty-icon' }, '🧠'),
          el('p', {}, '내 PC의 그래픽 카드로, 그림 속 인물이 진짜로 움직이는 영상을 만듭니다'),
          el('p', { class: 'hint' }, '필요한 것: PC(그래픽 카드가 있으면 훨씬 빠릅니다) · 무료 프로그램 ComfyUI · 영상 모델 파일(약 18GB)'),
          el('p', { class: 'hint' }, '왼쪽의 「처음이라면」을 따라 준비한 뒤 「연결 확인」을 눌러 보세요. 결제나 가입은 없습니다.'))
      );
    }
  }
  bus.on('assets:changed', () => { renderGrid(); if (ui.startId) setStart(ui.startId); });

  function sync() {
    for (const b of modeRow.children) {
      const on = b.dataset.id === ui.mode;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', String(on));
    }
    modeHint.textContent = modes.find((m) => m.id === ui.mode).hint;
    wanBox.hidden = ui.mode !== 'wan';
    customBox.hidden = ui.mode !== 'custom';
    goBtn.textContent = ui.mode === 'wan' ? '🎬 AI 영상 만들기' : '▶ 내 워크플로 실행';
    syncSpeed();
    syncDecode();
    syncLong();
    slotNote.textContent = ui.mode === 'wan'
      ? '비워 두면 글만으로 만듭니다. 프롬프트에 @캐릭터를 쓰면 기준 그림을 보고 첫 장면부터 그려서 시작합니다(FLUX.2 klein 필요).'
      : '워크플로에 이미지 불러오기(Load Image)가 있을 때만 쓰입니다.';
    wfClear.hidden = !ui.custom;
    if (ui.custom) {
      const s = ui.custom.slots;
      const mark = (ok, name) => `${name} ${ok ? '✔' : '—'}`;
      wfInfo.textContent = `${ui.customName} · 노드 ${ui.custom.nodeCount}개 · 바꿔 넣는 자리: ${mark(s.prompt, '프롬프트')} · ${mark(s.image, '시작 이미지')} · ${mark(s.seed, '시드')}`;
    } else {
      wfInfo.textContent = '아직 올린 워크플로가 없습니다.';
    }
  }
  sync();
  renderGrid();
  if (comfyInfo()) showConn(comfyInfo());
  // 주소가 이 PC를 가리키고 이미 허용돼 있으면 조용히 한 번 연결해 본다(허용 창을 갑자기 띄우지 않으려고 물어볼 상태면 건너뛴다)
  return {
    async autoConnect() {
      if (comfyInfo()) return warmVideo();
      if (ui.busy) return;
      if (addressKind(location.origin) === 'public' && (await localAccessState(normalizeUrl(urlInput.value) || DEFAULT_URL)) !== 'granted') return;
      const info = await connect({ quiet: true });
      if (!info) { connStatus.textContent = ''; connStatus.classList.remove('warn'); guide.open = false; }
    },
  };
}
