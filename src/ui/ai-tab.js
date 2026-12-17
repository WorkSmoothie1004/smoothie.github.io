// AI 영상 탭: 내 PC에서 돌고 있는 ComfyUI에 연결해, 그림 속 인물이 진짜로 움직이는 영상을 만든다.
import { el, bus, toast, randomSeed, videoFrame, coverResize, canvasToBlob, makeThumb } from '../lib/util.js';
import { listAssets, getAsset, addVideoAsset, addImageAsset, thumbUrlById } from '../lib/assets.js';
import {
  DEFAULT_URL, normalizeUrl, launchCommand, loadComfySettings, saveComfySettings, addressKind,
  refreshComfy, ensureComfy, comfyInfo, runWorkflow, uploadImage, localAccessState,
} from '../engines/comfy.js';
import { WAN_FILES, VIDEO_SIZES, VIDEO_LENGTHS, VIDEO_FPS, findWanModels, findKleinModels, wanImageToVideo, testVideo, parseWorkflow, fillWorkflow } from '../engines/comfy-workflows.js';
import { findMentions, castPrompt } from '../lib/characters.js';
import { translatePrompt, hasKorean } from '../engines/translate.js';
import { state } from '../state.js';
import { assetCard, pickImage } from './cards.js';
import { translationNote, generateImage, castChips } from './image-tab.js';

const COMFY_HOME = 'https://github.com/comfyanonymous/ComfyUI';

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
    el(
      'ol',
      { class: 'steps' },
      el('li', {}, el('a', { href: COMFY_HOME, target: '_blank', rel: 'noopener' }, 'ComfyUI'), '를 내 PC에 설치합니다. 무료 공개 프로그램이고, NVIDIA 그래픽 카드(메모리 8GB 이상)를 권합니다.'),
      el('li', {}, 'ComfyUI를 아래 옵션을 붙여 실행합니다. 이 사이트에서 오는 연결만 받게 하는 옵션입니다.', el('div', { class: 'code-row' }, cmd, copyBtn),
        el('span', { class: 'hint' }, '윈도우 묶음판(portable)은 run_nvidia_gpu.bat 파일을 메모장으로 열어, python 으로 시작하는 줄 끝에 --enable-cors-header 부터 뒤쪽을 붙여 넣으면 됩니다.')),
      el('li', {}, '영상 모델 파일 3개(합쳐서 약 18GB)를 내려받아 ComfyUI 폴더 안의 정해진 자리에 넣습니다.',
        el('ul', { class: 'file-list' }, WAN_FILES.map((f) => el('li', {}, el('a', { href: f.url, target: '_blank', rel: 'noopener' }, f.file), ` (${f.size}) → `, el('code', {}, f.folder))))),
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
    modelList.replaceChildren(...rows);
  }

  function showConn(info, error) {
    connChip.className = 'chip ' + (info ? 'chip-ok' : 'chip-muted');
    if (info) {
      const gpu = info.deviceType === 'cpu' ? 'CPU (그래픽 카드 없음)' : `${info.device}${info.vramGB ? ` · ${Math.round(info.vramGB)}GB` : ''}`;
      connChip.textContent = `연결됨 · ${gpu}`;
      connStatus.textContent = `ComfyUI ${info.version}${info.deviceType === 'cpu' ? ' — 그래픽 카드 없이는 영상 생성이 매우 느리거나 안 됩니다.' : ''}`;
      connStatus.classList.toggle('warn', info.deviceType === 'cpu');
    } else {
      connChip.textContent = '연결 안 됨';
      connStatus.textContent = error ? `⚠ ${error.message}` : '';
      connStatus.classList.toggle('warn', !!error);
      if (error && ['cors', 'offline'].includes(error.kind)) guide.open = true;
    }
    renderModels(info);
  }
  bus.on('comfy:changed', (info) => { if (info) showConn(info); });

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
  const modeRow = el('div', { class: 'seg seg-2', role: 'tablist', id: 'ai-mode' }, modes.map((m) => el('button', { role: 'tab', dataset: { id: m.id }, onclick: () => { ui.mode = m.id; saveComfySettings({ mode: m.id }); sync(); } }, m.name)));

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
  const chipRow = (id, items, get, set) =>
    el('div', { class: 'chips', role: 'radiogroup', id }, items.map((it) =>
      el('button', {
        class: 'chip-btn' + (get() === it.id ? ' on' : ''), role: 'radio', 'aria-checked': get() === it.id, dataset: { id: it.id }, title: it.title || '',
        onclick: (e) => {
          set(it.id);
          for (const b of e.currentTarget.parentNode.children) {
            const on = b.dataset.id === String(it.id);
            b.classList.toggle('on', on);
            b.setAttribute('aria-checked', on);
          }
        },
      }, it.name)));
  const sizeRow = chipRow('ai-size', VIDEO_SIZES.map((s) => ({ ...s, title: `${s.width}×${s.height}` })), () => ui.size, (v) => { ui.size = v; saveComfySettings({ size: v }); });
  const lengthRow = chipRow('ai-length', VIDEO_LENGTHS, () => ui.length, (v) => { ui.length = Number(v); saveComfySettings({ length: ui.length }); });
  const steps = el('input', { type: 'number', id: 'ai-steps', min: 4, max: 50, value: Number(saved.steps) || 20, 'aria-label': '그리는 횟수', onchange: () => saveComfySettings({ steps: Number(steps.value) || 20 }) });
  const seed = el('input', { type: 'number', id: 'ai-seed', min: 0, max: 2147483647, value: randomSeed(), 'aria-label': '시드' });
  const wanBox = el(
    'div',
    { class: 'stack' },
    el('div', { class: 'field-label' }, '크기'),
    sizeRow,
    el('div', { class: 'field-label' }, `길이 (1초에 ${VIDEO_FPS}장)`),
    lengthRow,
    el('p', { class: 'hint' }, '처음에는 「가볍게」와 2초로 해 보세요. 크기와 길이를 늘릴수록 그래픽 카드 메모리와 시간이 많이 듭니다.'),
    el('details', { class: 'guide' }, el('summary', {}, '고급 설정'),
      el('div', { class: 'row' },
        el('label', { class: 'mini-field grow' }, el('span', {}, '그리는 횟수(steps) — 많을수록 또렷하고 느림'), steps)))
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
  const goBtn = el('button', { class: 'btn btn-primary btn-wide', id: 'ai-go', onclick: run }, '🎬 AI 영상 만들기');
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

  async function run() {
    if (ui.busy) return;
    const text = prompt.value.trim();
    if (ui.mode === 'wan' && !text) { toast('어떻게 움직일지 프롬프트를 적어 주세요', 'warn'); prompt.focus(); return; }
    if (ui.mode === 'custom' && !ui.custom) { toast('먼저 워크플로 파일을 올려 주세요', 'warn'); return; }
    if (ui.mode === 'custom' && ui.custom.plan.tokens.includes('image') && !ui.startId) { toast('이 워크플로는 시작 이미지가 필요합니다({{image}} 자리). 시작 이미지를 골라 주세요', 'warn', 6000); return; }
    ui.ctrl = new AbortController();
    const { signal } = ui.ctrl;
    setBusy(true);
    translated.hidden = true;
    const report = progressReporter();
    try {
      report('내 PC에 연결하는 중…', null);
      const info = await ensureComfy({ url: normalizeUrl(urlInput.value) || undefined, signal, onStatus: (s) => report(s, null) });
      let models = null;
      if (ui.mode === 'wan') {
        models = findWanModels(info);
        if (!models.ready) {
          guide.open = true;
          throw new Error(models.nodesMissing.length ? 'ComfyUI가 오래돼 영상 기능이 없습니다. ComfyUI를 최신으로 업데이트해 주세요.' : `영상 모델 파일이 없습니다: ${models.missing.map((f) => f.file).join(', ')}. 「처음이라면」 안내의 3번을 따라 넣은 뒤 「연결 확인」을 눌러 주세요.`);
        }
      }
      const size = VIDEO_SIZES.find((s) => s.id === ui.size) || VIDEO_SIZES[0];
      const seedValue = Number(seed.value) || randomSeed();
      const mentioned = findMentions(text);
      // 캐릭터가 나오는데 시작 이미지가 없으면, 기준 그림을 보고 첫 장면부터 그린다. 그래야 영상 속 생김새가 기준 그림과 같아진다.
      if (ui.mode === 'wan' && mentioned.length && !ui.startId) {
        if (findKleinModels(info).ready && mentioned.some((c) => c.refId)) {
          report('캐릭터 기준 그림으로 첫 장면을 그리는 중…', null);
          const frame = await generateImage({
            prompt: text, styleId: 'none', engineId: 'comfy', width: size.width, height: size.height, seed: seedValue, signal,
            onStatus: (s) => report(`첫 장면: ${s}`, null), meta: { note: 'AI 영상 첫 장면' },
          });
          await setStart(frame.id);
        } else {
          toast('캐릭터 기준 그림을 보고 그리는 모델(FLUX.2 klein)이나 기준 그림이 없어, 생김새 설명만으로 만듭니다. 기준 그림과 다르게 나올 수 있습니다.', 'warn', 7000);
        }
      }
      let promptEn = text;
      const showSent = (tr) => {
        translated.textContent = translationNote(tr);
        translated.classList.toggle('warn', tr.via === 'failed');
        translated.hidden = false;
      };
      if (mentioned.length) {
        // 영상 모델은 그림을 따로 받지 않으므로(시작 이미지 한 장뿐) 누가 누구인지 생김새 설명으로 알려 준다
        const built = await castPrompt(text, { reference: false, translate: state.translate, signal, onStatus: (s) => report(s, null) });
        promptEn = built.prompt;
        showSent({ text: built.prompt, via: built.translation?.via === 'failed' ? 'failed' : 'cast' });
      } else if (text && state.translate && hasKorean(text)) {
        const tr = await translatePrompt(text, { signal, onStatus: (s) => report(s, null) });
        promptEn = tr.text;
        showSent(tr);
      }
      let workflow;
      if (ui.mode === 'wan') {
        report('시작 이미지를 내 PC로 보내는 중…', null);
        const image = await startImageFile(info, size.width, size.height, signal);
        workflow = wanImageToVideo({ models, image, prompt: promptEn, width: size.width, height: size.height, length: ui.length, steps: Math.min(50, Math.max(4, Number(steps.value) || 20)), seed: seedValue });
      } else {
        const image = ui.custom.slots.image ? await startImageFile(info, 0, 0, signal) : null;
        workflow = fillWorkflow(ui.custom, { prompt: promptEn, image: image || '', seed: seedValue });
      }
      const results = await runWorkflow(info.url, workflow, { signal, onStatus: report });
      const meta = { prompt: text || undefined, seed: seedValue, model: ui.mode === 'wan' ? 'wan2.2-5b' : `custom:${ui.customName}`, startFrom: ui.startId || undefined };
      if (mentioned.length) meta.cast = mentioned.map((c) => c.name);
      if (promptEn !== text) meta.promptEn = promptEn;
      let videos = 0;
      let images = 0;
      for (const r of results) {
        if (r.kind === 'video') { await saveVideoResult(r.blob, r.filename, meta); videos++; }
        else { await addImageAsset(r.blob, { ...meta, engine: 'comfy', source: 'generated' }); images++; }
      }
      const made = [videos && `영상 ${videos}개`, images && `그림 ${images}장`].filter(Boolean).join(', ');
      status.textContent = `완료! 갤러리에 저장했습니다 (${made}).`;
      toast(videos ? 'AI 영상을 만들었습니다' : '내 PC에서 그림을 만들었습니다', 'ok');
      seed.value = randomSeed();
    } catch (e) {
      fail(e, '영상 생성 실패');
    } finally {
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

  root.append(
    el(
      'aside',
      { class: 'panel' },
      el('h2', {}, 'AI 영상 (내 PC)'),
      el('div', { class: 'box' },
        el('div', { class: 'row' }, el('span', { class: 'field-label box-title' }, '내 PC 연결'), el('span', { class: 'spacer' }), connChip),
        el('div', { class: 'row tight' }, urlInput, connBtn),
        connStatus,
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
          el('p', { class: 'hint' }, '필요한 것: 그래픽 카드가 있는 PC · 무료 프로그램 ComfyUI · 영상 모델 파일(약 18GB)'),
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
      if (comfyInfo() || ui.busy) return;
      if (addressKind(location.origin) === 'public' && (await localAccessState(normalizeUrl(urlInput.value) || DEFAULT_URL)) !== 'granted') return;
      const info = await connect({ quiet: true });
      if (!info) { connStatus.textContent = ''; connStatus.classList.remove('warn'); guide.open = false; }
    },
  };
}
