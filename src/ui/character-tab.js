// 캐릭터 탭: 캐릭터(이름·생김새·기준 그림)를 만들어 두는 곳.
// 여기서 만든 캐릭터는 이미지·AI 영상 탭의 프롬프트에서 @이름 으로 불러 쓴다.
import { el, bus, toast, randomSeed } from '../lib/util.js';
import { thumbUrlById } from '../lib/assets.js';
import { listCharacters, getCharacter, saveCharacter, removeCharacter, nameProblem, romanize, voiceOf, DEFAULT_SPEED, NAME_MAX, MAX_CAST } from '../lib/characters.js';
import { narrate, ttsModelCached, TTS_VOICES, TTS_SPEEDS, TTS_MODEL_MB } from '../engines/tts.js';
import { translatePrompt, hasKorean } from '../engines/translate.js';
import { comfyInfo } from '../engines/comfy.js';
import { kleinFilesFor, findKleinModels } from '../engines/comfy-workflows.js';
import { state } from '../state.js';
import { pickImage, openLightbox, getAsset } from './cards.js';
import { generateImage, translationNote } from './image-tab.js';

// 기준 그림은 캐릭터 한 명이 온몸으로, 깨끗한 배경에 서 있어야 다른 장면에 옮겨 그리기 좋다
const SHEET = 'full body character design, standing, facing the viewer, neutral pose, centered, plain light background, soft even lighting';

export function initCharacterTab(root) {
  const ui = { editing: null, refId: null, busy: false, ctrl: null, descAtTranslate: '', enAuto: '' };

  const name = el('input', { type: 'text', id: 'char-name', maxLength: NAME_MAX, placeholder: '예) 몽이', autocomplete: 'off' });
  const nameHint = el('p', { class: 'hint', id: 'char-name-hint' });
  const desc = el('textarea', { id: 'char-desc', rows: 3, maxLength: 400, placeholder: '예) 주황색 아기 여우, 초록 목도리, 큰 갈색 눈, 통통한 볼, 3D 애니메이션 느낌' });
  const descEn = el('textarea', { id: 'char-desc-en', rows: 3, maxLength: 600, placeholder: '비워 두면 저장하거나 그릴 때 자동으로 채워집니다. 어색하면 직접 고쳐 주세요(고친 말을 그대로 씁니다).' });
  const refImg = el('img', { alt: '기준 그림', hidden: true });
  const refEmpty = el('span', { class: 'slot-empty' }, '＋ 그림 고르기');
  const slot = el('button', { class: 'slot slot-square', id: 'char-ref', title: '갤러리에서 고르거나 내 그림 올리기', onclick: async () => { const id = await pickImage('캐릭터 기준 그림 고르기'); if (id) setRef(id); } }, refImg, refEmpty);
  const clearRef = el('button', { class: 'btn btn-small', id: 'char-ref-clear', hidden: true, onclick: () => setRef(null) }, '비우기');
  const viewRef = el('button', { class: 'btn btn-small', hidden: true, onclick: async () => { const a = ui.refId && (await getAsset(ui.refId)); if (a) openLightbox(a); } }, '크게 보기');
  const drawBtn = el('button', { class: 'btn', id: 'char-draw', onclick: draw }, '🎨 설명대로 기준 그림 그리기');
  const cancelBtn = el('button', { class: 'btn', id: 'char-cancel', hidden: true, onclick: () => ui.ctrl?.abort() }, '취소');
  const saveBtn = el('button', { class: 'btn btn-primary btn-wide', id: 'char-save', onclick: save }, '💾 캐릭터 저장');
  const newBtn = el('button', { class: 'btn btn-wide', id: 'char-new', hidden: true, onclick: () => edit(null) }, '＋ 새 캐릭터 만들기');
  const status = el('p', { class: 'status-line', id: 'char-status', 'aria-live': 'polite' });
  // 목소리: 「대본」 탭에서 이 캐릭터의 대사를 읽을 목소리
  const voice = el('select', { id: 'char-voice', 'aria-label': '목소리' }, el('option', { value: '' }, '자동 (캐릭터마다 다르게)'), TTS_VOICES.map((v) => el('option', { value: v.id }, v.label)));
  const speed = el('select', { id: 'char-speed', 'aria-label': '말 빠르기' }, TTS_SPEEDS.map((s) => el('option', { value: s.id }, s.label)));
  const voiceTest = el('button', { class: 'btn btn-small', id: 'char-voice-test', type: 'button', onclick: tryVoice }, '🔊 들어 보기');
  const voiceStatus = el('p', { class: 'hint', id: 'char-voice-status', role: 'status' });
  let voiceCtrl = null;
  let voiceAudio = null;
  const formTitle = el('h2', {}, '새 캐릭터');
  const grid = el('div', { class: 'grid char-grid', id: 'char-list' });
  const modelBox = el('div', { class: 'box', id: 'char-model' });

  async function setRef(id) {
    ui.refId = id;
    const url = id ? await thumbUrlById(id) : null;
    if (id && !url) ui.refId = null; // 갤러리에서 지워진 그림
    refImg.hidden = !url;
    refEmpty.hidden = !!url;
    if (url) refImg.src = url;
    clearRef.hidden = viewRef.hidden = !url;
  }

  function edit(id) {
    const c = id ? getCharacter(id) : null;
    ui.editing = c?.id || null;
    name.value = c?.name || '';
    desc.value = c?.desc || '';
    descEn.value = c?.descEn || '';
    ui.descAtTranslate = c?.desc || '';
    ui.enAuto = c?.descEn || '';
    voice.value = c?.voice || '';
    speed.value = String(c?.speed || DEFAULT_SPEED);
    voiceStatus.textContent = '';
    formTitle.textContent = c ? `캐릭터 고치기 — ${c.name}` : '새 캐릭터';
    newBtn.hidden = !c;
    status.textContent = '';
    setRef(c?.refId || null);
    checkName();
    if (c) name.focus();
  }

  function checkName() {
    const n = name.value.trim();
    const problem = n ? nameProblem(n, ui.editing) : null;
    nameHint.textContent = problem || (n ? `프롬프트에서 @${n} 으로 부릅니다. (영어 프롬프트에는 ${romanize(n)} 로 들어갑니다)` : '프롬프트에서 @이름 으로 부를 이름입니다. 띄어쓰기 없이 짧게.');
    nameHint.classList.toggle('warn', !!problem);
    return !problem;
  }
  name.addEventListener('input', checkName);

  /**
   * 생김새를 영어로 옮겨 칸에 채운다.
   * 영어 칸을 사용자가 직접 적었으면(자동으로 채운 말과 다르면) 그 말을 그대로 쓰고,
   * 자동으로 채운 말이면 생김새가 바뀌었을 때만 다시 옮긴다. 영어 칸을 비우면 언제든 다시 옮긴다.
   */
  async function ensureEnglish(signal) {
    const d = desc.value.trim();
    if (!d) throw new Error('생김새를 적어 주세요. 예) 주황색 아기 여우, 초록 목도리, 큰 갈색 눈');
    const cur = descEn.value.trim();
    if (cur && (cur !== ui.enAuto || d === ui.descAtTranslate)) return cur;
    let en = d;
    if (hasKorean(d)) {
      const tr = await translatePrompt(d, { signal, onStatus: (s) => (status.textContent = s) });
      if (tr.via === 'failed') toast(translationNote(tr), 'warn', 6000);
      en = tr.text;
    }
    descEn.value = en;
    ui.enAuto = en;
    ui.descAtTranslate = d;
    return en;
  }

  /** 고른 목소리로 짧은 말을 만들어 들려준다 (자동이면 이 캐릭터가 받을 목소리로) */
  async function tryVoice() {
    if (voiceCtrl) { voiceCtrl.abort(); return; }
    const who = name.value.trim();
    const use = voice.value || voiceOf(ui.editing ? getCharacter(ui.editing) : null).voice;
    voiceCtrl = new AbortController();
    voiceTest.textContent = '멈추기';
    try {
      if (!(await ttsModelCached()) && !confirm(`목소리 모델(약 ${TTS_MODEL_MB}MB)을 처음 한 번 내려받습니다. 계속할까요?`)) return;
      const res = await narrate({ text: who ? `안녕, 나는 ${who}! 만나서 반가워.` : '안녕, 만나서 반가워!', voice: use, speed: Number(speed.value), signal: voiceCtrl.signal, onStatus: (s) => { voiceStatus.textContent = s; } });
      voiceAudio?.pause();
      voiceAudio = new Audio(URL.createObjectURL(res.blob));
      voiceAudio.dataset.voice = use;
      voiceAudio.play().catch(() => {});
      voiceStatus.textContent = `${TTS_VOICES.find((v) => v.id === use)?.label || use} 목소리입니다.`;
      bus.emit('character:voice-tried', { voice: use, speed: Number(speed.value), seconds: res.seconds });
    } catch (e) {
      voiceStatus.textContent = e.name === 'AbortError' ? '' : e.message;
    } finally {
      voiceCtrl = null;
      voiceTest.textContent = '🔊 들어 보기';
    }
  }

  function setBusy(on) {
    ui.busy = on;
    drawBtn.hidden = on;
    cancelBtn.hidden = !on;
    saveBtn.disabled = on;
  }

  async function draw() {
    if (ui.busy) return;
    ui.ctrl = new AbortController();
    const { signal } = ui.ctrl;
    setBusy(true);
    try {
      const en = await ensureEnglish(signal);
      status.textContent = '기준 그림을 그리는 중…';
      const asset = await generateImage({
        prompt: `${en}, ${SHEET}`, styleId: 'none', sizeId: '1:1', seed: randomSeed(), signal,
        onStatus: (s) => (status.textContent = s),
        meta: { character: name.value.trim() || undefined, note: '캐릭터 기준 그림' },
      });
      await setRef(asset.id);
      status.textContent = '기준 그림을 넣었습니다. 마음에 들지 않으면 다시 그리거나 다른 그림을 고르세요.';
    } catch (e) {
      if (e.name === 'AbortError') status.textContent = '취소했습니다.';
      else { console.warn('[character]', e); status.textContent = ''; toast(e.message, 'error', 7000); }
    } finally {
      setBusy(false);
      ui.ctrl = null;
    }
  }

  async function save() {
    if (ui.busy) return;
    if (!checkName() || !name.value.trim()) { toast(nameProblem(name.value, ui.editing) || '이름을 적어 주세요.', 'warn'); name.focus(); return; }
    setBusy(true);
    cancelBtn.hidden = true;
    drawBtn.hidden = false;
    try {
      const en = await ensureEnglish();
      const { character } = await saveCharacter({ id: ui.editing, name: name.value, desc: desc.value, descEn: en, refId: ui.refId, voice: voice.value, speed: Number(speed.value) });
      toast(`캐릭터 「${character.name}」을(를) 저장했습니다. 프롬프트에서 @${character.name} 으로 부르세요.`, 'ok', 5000);
      edit(null);
      status.textContent = character.refId ? '' : `「${character.name}」에 기준 그림이 없어 생김새 설명만 쓰게 됩니다. 목록에서 「고치기」를 눌러 그림을 그리거나 골라 주세요.`;
    } catch (e) {
      console.warn('[character]', e);
      toast(e.message, 'error', 7000);
    } finally {
      setBusy(false);
    }
  }

  function card(c, url) {
    return el(
      'article',
      { class: 'card char-card', dataset: { id: c.id, name: c.name } },
      el('button', { class: 'card-media', title: '고치기', onclick: () => edit(c.id) }, url ? el('img', { src: url, alt: `${c.name} 기준 그림`, loading: 'lazy' }) : el('span', { class: 'char-noimg' }, '기준 그림 없음')),
      el('div', { class: 'card-body' }, el('p', { class: 'char-name' }, `@${c.name}`), el('p', { class: 'card-title', title: `${c.desc}\n${c.descEn}` }, c.desc),
        el('p', { class: 'hint char-voice', dataset: { voice: voiceOf(c).voice } }, `🔊 ${(TTS_VOICES.find((v) => v.id === voiceOf(c).voice)?.label || '').split(' · ')[0]}${voiceOf(c).auto ? ' (자동)' : ''}`)),
      el(
        'div',
        { class: 'card-actions' },
        el('button', { class: 'btn btn-small btn-accent', dataset: { act: 'use' }, title: '이미지 탭 프롬프트에 이 캐릭터를 넣습니다', onclick: () => bus.emit('image:mention', c.name) }, '🖼 그리기'),
        el('button', { class: 'btn btn-small', dataset: { act: 'edit' }, title: '이름·생김새·기준 그림 고치기', onclick: () => edit(c.id) }, '고치기'),
        el('button', {
          class: 'btn btn-small', dataset: { act: 'delete' }, title: '삭제', 'aria-label': '삭제',
          onclick: () => {
            if (!confirm(`캐릭터 「${c.name}」을(를) 지울까요? 기준 그림은 갤러리에 그대로 남습니다.`)) return;
            removeCharacter(c.id);
            if (ui.editing === c.id) edit(null);
            toast('캐릭터를 지웠습니다');
          },
        }, '🗑')
      )
    );
  }

  let drawn = 0; // 그리는 사이에 목록이 또 바뀌면 늦게 끝난 옛 결과는 버린다
  async function renderList() {
    const turn = ++drawn;
    const chars = listCharacters();
    const cards = await Promise.all(chars.map(async (c) => card(c, c.refId ? await thumbUrlById(c.refId) : null)));
    if (turn !== drawn) return;
    grid.replaceChildren(...cards);
    if (!chars.length) {
      grid.append(
        el('div', { class: 'empty' },
          el('div', { class: 'empty-icon' }, '🎭'),
          el('p', {}, '캐릭터를 만들어 두면, 어떤 장면을 그려도 같은 생김새로 나오게 할 수 있습니다'),
          el('p', { class: 'hint' }, '① 이름과 생김새를 적고 기준 그림을 정해 저장 → ② 이미지 탭에서 「@이름이 소파에 앉아 있다」처럼 부르기 → ③ 그 그림을 AI 영상의 시작 이미지로'),
          el('p', { class: 'hint' }, `한 장면에 ${MAX_CAST}명까지 함께 넣을 수 있습니다.`))
      );
    }
  }

  /** 기준 그림을 보고 그리는 모델(FLUX.2 klein)이 내 PC에 있는지 보여 준다 */
  function renderModel() {
    const info = comfyInfo();
    const m = findKleinModels(info);
    // 그래픽 카드 없는 PC에는 글 이해 모델의 작은 판을 안내한다 (연결 전에는 원래 목록)
    const files = el('ul', { class: 'file-list' }, kleinFilesFor(info?.deviceType).map((f) => {
      const have = info && m[f.key];
      return el('li', { class: have ? 'ok' : '' }, el('a', { href: f.url, target: '_blank', rel: 'noopener' }, f.file), ` (${f.size}) → `, el('code', {}, f.folder));
    }));
    let head;
    if (info && m.ready) head = el('p', { class: 'hint ok-text', id: 'char-model-state' }, '✔ 내 PC에 FLUX.2 klein 이 준비돼 있습니다. 이미지 탭에서 「내 PC」 엔진을 고르면 기준 그림을 보고 그립니다.');
    else if (info && m.nodesMissing.length) head = el('p', { class: 'hint warn', id: 'char-model-state' }, `⚠ ComfyUI가 오래돼 이 모델을 쓸 수 없습니다. 최신으로 업데이트해 주세요 (없는 기능: ${m.nodesMissing.join(', ')}).`);
    else if (info) head = el('p', { class: 'hint warn', id: 'char-model-state' }, `⚠ 내 PC에 연결됐지만 FLUX.2 klein 파일이 없습니다: ${m.missing.map((f) => f.file).join(', ')}`);
    else head = el('p', { class: 'hint', id: 'char-model-state' }, '내 PC에 아직 연결하지 않았습니다. 「AI 영상」 탭에서 「연결 확인」을 누르면 여기에 준비 상태가 보입니다.');
    modelBox.replaceChildren(
      el('div', { class: 'field-label box-title' }, '생김새를 똑같이 지키려면'),
      el('p', { class: 'hint', id: 'char-model-need' }, `기준 그림을 보고 그리는 모델이 필요합니다. 무료 공개 모델 FLUX.2 klein 4B를 내 PC의 ComfyUI에 넣어 쓰세요(${info?.deviceType === 'cpu' ? '그래픽 카드 없는 PC용 작은 판으로 합쳐서 약 8GB' : '합쳐서 약 12GB, 그래픽 카드 권장'}). 무료 클라우드 엔진은 그림을 볼 수 없어 설명만 보냅니다 — 비슷하지만 매번 조금씩 달라집니다.`),
      head,
      el('details', { class: 'guide' }, el('summary', {}, '모델 파일과 넣을 자리'), files,
        el('p', { class: 'hint' }, 'ComfyUI 설치와 연결 방법은 「AI 영상」 탭의 「처음이라면」에 있습니다.'))
    );
  }

  root.append(
    el(
      'aside',
      { class: 'panel' },
      formTitle,
      el('label', { class: 'field-label', for: 'char-name' }, '이름'),
      name,
      nameHint,
      el('label', { class: 'field-label', for: 'char-desc' }, '생김새 (한국어로 써도 됩니다)'),
      desc,
      el('p', { class: 'hint' }, '종류·색·눈·옷·늘 지니는 것(안경·리본 등)과 그림체를 적어 주세요. 장면이나 동작은 여기 말고 그릴 때 프롬프트에 씁니다.'),
      el('label', { class: 'field-label', for: 'char-desc-en' }, '영어 설명 (그림 모델에 보내는 말)'),
      descEn,
      el('div', { class: 'field-label' }, '기준 그림'),
      el('div', { class: 'slots' }, slot, el('div', { class: 'stack' }, viewRef, clearRef)),
      el('p', { class: 'hint' }, '캐릭터 한 명이 온몸으로, 깨끗한 배경에 서 있는 그림이 좋습니다. 이 그림이 앞으로 모든 장면의 기준이 됩니다.'),
      drawBtn,
      cancelBtn,
      el('p', { class: 'hint', id: 'char-engine-note' }),
      el('div', { class: 'field-label' }, '목소리 (대본을 읽힐 때)'),
      el('div', { class: 'row tight char-voice-row' }, voice, speed, voiceTest),
      voiceStatus,
      el('p', { class: 'hint' }, '「대본」 탭에서 이 캐릭터의 대사를 이 목소리로 읽습니다. 사람 목소리를 흉내 낸 것이 아니라 기계가 만든 목소리입니다.'),
      saveBtn,
      newBtn,
      status,
      modelBox
    ),
    el('section', { class: 'content' }, el('div', { class: 'content-head' }, el('h3', {}, '내 캐릭터'), el('span', { class: 'hint' }, '이 브라우저에 저장됩니다. 프롬프트에서 @이름 으로 부르세요')), grid)
  );

  const engineNote = root.querySelector('#char-engine-note');
  const ENGINE_NAMES = { cloud: '무료 클라우드', local: '브라우저 안 (WebGPU)', comfy: '내 PC (ComfyUI)' };
  const paintEngine = () => {
    engineNote.textContent = `기준 그림은 이미지 탭에서 고른 엔진(지금: ${ENGINE_NAMES[state.engine] || state.engine})으로 그립니다.${state.engine === 'cloud' ? ' 무료 클라우드 그림에는 서버 로고가 들어가니, 로고 없는 기준 그림을 원하면 「내 PC」 엔진을 쓰거나 직접 가진 그림을 올리세요.' : ''}`;
  };

  bus.on('characters:changed', renderList);
  bus.on('assets:changed', () => { renderList(); if (ui.refId) setRef(ui.refId); });
  bus.on('comfy:changed', renderModel);
  edit(null);
  renderList();
  renderModel();
  paintEngine();
  return { shown: () => { paintEngine(); renderModel(); } };
}
