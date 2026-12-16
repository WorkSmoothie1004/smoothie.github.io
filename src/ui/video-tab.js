// 영상 스튜디오 탭: 샷 하나를 만든다 (이미지→영상 / 시작·끝 프레임 / 텍스트→영상)
import { el, bus, toast } from '../lib/util.js';
import { CAMERA_PRESETS, MAX_CAMERA_STACK, TIMINGS } from '../video/camera.js';
import { FX_PRESETS } from '../video/fx.js';
import { cloneShot, newShot } from '../video/timeline.js';
import { state, touchDraft, touchShots, touchOutput, ASPECTS, RESOLUTIONS, FPS_OPTIONS } from '../state.js';
import { thumbUrlById } from '../lib/assets.js';
import { pickImage } from './cards.js';
import { stage } from './stage.js';
import { generateImage, translationNote } from './image-tab.js';

const TEXT_SIZE_FOR_ASPECT = { '16:9': '16:9', '9:16': '9:16', '1:1': '1:1', '4:5': '3:4', '21:9': '16:9' };

/** 출력 설정(화면비·해상도·FPS) 컨트롤. 여러 탭에서 같은 상태를 공유한다. */
export function outputControls() {
  const mk = (label, options, get, set) => {
    const sel = el('select', { 'aria-label': label, onchange: () => { set(sel.value); touchOutput(); } }, options.map(([v, n]) => el('option', { value: v }, n)));
    sel.value = get();
    bus.on('output:changed', () => (sel.value = get()));
    return el('label', { class: 'mini-field' }, el('span', {}, label), sel);
  };
  return el(
    'div',
    { class: 'row output-controls' },
    mk('화면비', ASPECTS.map((a) => [a.id, a.name]), () => state.output.aspect, (v) => (state.output.aspect = v)),
    mk('해상도', RESOLUTIONS.map((r) => [r, `${r}p`]), () => String(state.output.res), (v) => (state.output.res = Number(v))),
    mk('FPS', FPS_OPTIONS.map((f) => [f, `${f}`]), () => String(state.output.fps), (v) => (state.output.fps = Number(v)))
  );
}

export function initVideoTab(root) {
  const d = () => state.draft;
  const ui = { mode: d().mode === 'morph' ? 'frames' : 'image', busy: false };

  // ── 모드
  const modes = [
    { id: 'image', name: '🖼 이미지 → 영상', hint: '이미지 한 장에 카메라 움직임을 입혀 영상으로 만듭니다.' },
    { id: 'frames', name: '🎞 시작·끝 프레임', hint: '시작 이미지에서 끝 이미지로 자연스럽게 넘어가는 영상을 만듭니다.' },
    { id: 'text', name: '✍ 텍스트 → 영상', hint: '프롬프트로 장면을 먼저 그린 뒤, 그 장면을 움직이는 영상으로 만듭니다.' },
  ];
  const modeHint = el('p', { class: 'hint' });
  const modeRow = el('div', { class: 'seg', role: 'tablist' }, modes.map((m) => el('button', { role: 'tab', dataset: { id: m.id }, onclick: () => setMode(m.id) }, m.name)));

  // ── 소스 슬롯
  const slot = (key, label) => {
    const img = el('img', { alt: label, hidden: true });
    const ph = el('span', { class: 'slot-ph' }, '＋', el('small', {}, label));
    const btn = el('button', {
      class: 'slot', dataset: { slot: key }, title: `${label} 선택`,
      onclick: async () => {
        const id = await pickImage(`${label} 선택`);
        if (!id) return;
        d()[key] = id;
        touchDraft();
        stage.seek(0);
        stage.play();
      },
    }, img, ph);
    btn.sync = async () => {
      const url = d()[key] ? await thumbUrlById(d()[key]) : null;
      if (d()[key] && !url) d()[key] = null; // 갤러리에서 지워진 이미지
      img.hidden = !url;
      ph.hidden = !!url;
      if (url) img.src = url;
    };
    return btn;
  };
  const slotA = slot('srcA', '시작 이미지');
  const slotB = slot('srcB', '끝 이미지');
  const arrow = el('span', { class: 'slot-arrow' }, '→');
  const slots = el('div', { class: 'slots' }, slotA, arrow, slotB);

  // ── 텍스트 → 영상
  const tPrompt = el('textarea', { rows: 3, id: 'vid-prompt', placeholder: '예) 해 뜰 무렵 안개 낀 산골짜기, 따뜻한 불빛이 새어 나오는 작은 오두막', maxLength: 800 });
  const tStatus = el('p', { class: 'status-line', 'aria-live': 'polite' });
  const tTranslated = el('p', { class: 'hint translated', id: 'vid-translated', hidden: true });
  const tBtn = el('button', { class: 'btn btn-primary btn-wide', id: 'vid-text-go', onclick: runText }, '✨ 장면 그리고 영상 만들기');
  const textBox = el('div', { class: 'text-box' }, el('label', { class: 'field-label', for: 'vid-prompt' }, '장면 프롬프트'), tPrompt, tBtn, tStatus, tTranslated);

  async function runText() {
    const text = tPrompt.value.trim();
    if (!text) { toast('프롬프트를 입력해 주세요', 'warn'); return; }
    if (ui.busy) return;
    ui.busy = true;
    tBtn.disabled = true;
    tTranslated.hidden = true;
    try {
      const asset = await generateImage({
        prompt: text, styleId: 'cinematic', sizeId: TEXT_SIZE_FOR_ASPECT[state.output.aspect] || '16:9',
        onStatus: (s) => (tStatus.textContent = s),
        onTranslated: (tr) => {
          tTranslated.textContent = translationNote(tr);
          tTranslated.classList.toggle('warn', tr.via === 'failed');
          tTranslated.hidden = false;
        },
      });
      d().srcA = asset.id;
      touchDraft();
      tStatus.textContent = '장면 완성! 아래에서 카메라 움직임을 골라 보세요.';
      stage.seek(0);
      stage.play();
    } catch (e) {
      tStatus.textContent = '';
      toast(e.message, 'error', 7000);
    } finally {
      ui.busy = false;
      tBtn.disabled = false;
    }
  }

  // ── 카메라 프리셋
  const camCount = el('span', { class: 'count' });
  const camGroups = el('div', { class: 'preset-groups' });
  const groups = [...new Set(CAMERA_PRESETS.map((p) => p.group))];
  for (const g of groups) {
    camGroups.append(
      el('div', { class: 'preset-group-title' }, g),
      el('div', { class: 'presets' }, CAMERA_PRESETS.filter((p) => p.group === g).map((p) =>
        el('button', { class: 'preset', dataset: { cam: p.id }, title: p.desc, onclick: () => toggleCam(p.id) }, el('span', { class: 'preset-icon' }, p.icon), el('span', { class: 'preset-name' }, p.name), el('span', { class: 'badge' }))
      ))
    );
  }
  function toggleCam(id) {
    const list = d().cameras;
    const i = list.indexOf(id);
    if (i >= 0) list.splice(i, 1);
    else if (list.length >= MAX_CAMERA_STACK) return toast(`카메라 무브는 최대 ${MAX_CAMERA_STACK}개까지 겹칠 수 있어요`, 'warn');
    else list.push(id);
    touchDraft();
    stage.seek(0);
    stage.play();
  }

  // ── VFX
  const fxRow = el('div', { class: 'presets' }, FX_PRESETS.map((f) =>
    el('button', { class: 'preset', dataset: { fx: f.id }, title: f.desc, onclick: () => toggleFx(f.id) }, el('span', { class: 'preset-icon' }, f.icon), el('span', { class: 'preset-name' }, f.name))
  ));
  function toggleFx(id) {
    const list = d().fx;
    const i = list.indexOf(id);
    if (i >= 0) list.splice(i, 1);
    else list.push(id);
    touchDraft();
  }

  // ── 슬라이더
  const slider = (label, key, min, max, step, fmt = (v) => v) => {
    const out = el('output', {});
    const input = el('input', {
      type: 'range', min, max, step, 'aria-label': label, dataset: { key },
      oninput: () => { d()[key] = Number(input.value); out.textContent = fmt(d()[key]); touchDraft(); },
    });
    const wrap = el('label', { class: 'slider' }, el('span', {}, label), input, out);
    wrap.sync = () => { input.value = d()[key]; out.textContent = fmt(d()[key]); };
    return wrap;
  };
  const sIntensity = slider('움직임 강도', 'intensity', 0.2, 2, 0.05, (v) => `${Math.round(v * 100)}%`);
  const sDepth = slider('깊이감', 'depthStrength', 0, 1, 0.02, (v) => `${Math.round(v * 100)}%`);
  const sDuration = slider('길이', 'duration', 1, 12, 0.5, (v) => `${v.toFixed(1)}초`);
  const sFx = slider('효과 세기', 'fxAmount', 0.2, 1.5, 0.05, (v) => `${Math.round(v * 100)}%`);
  const timing = el('select', { id: 'vid-timing', 'aria-label': '속도 곡선', onchange: () => { d().timing = timing.value; touchDraft(); stage.seek(0); stage.play(); } }, TIMINGS.map((t) => el('option', { value: t.id }, t.name)));
  const loop = el('input', { type: 'checkbox', id: 'vid-loop', onchange: () => { d().loop = loop.checked; touchDraft(); stage.seek(0); stage.play(); } });

  // ── 액션
  const addBtn = el('button', { class: 'btn btn-accent', id: 'vid-add', onclick: addToScene });
  const exportBtn = el('button', { class: 'btn btn-primary', id: 'vid-export', onclick: () => stage.exportVideo() }, '⬇ 영상 내보내기');
  const snapBtn = el('button', {
    class: 'btn', id: 'vid-snap', title: '현재 프레임을 이미지로 저장',
    onclick: async () => {
      if (!d().srcA) return toast('먼저 이미지를 선택해 주세요', 'warn');
      await stage.snapshotToGallery();
      toast('현재 프레임을 갤러리에 저장했습니다', 'ok');
    },
  }, '📷 프레임 저장');
  const resetBtn = el('button', {
    class: 'btn', title: '새 샷으로 초기화',
    onclick: () => { state.draft = newShot(); state.editingId = null; touchDraft(); sync(); },
  }, '↺ 새 샷');

  function addToScene() {
    if (!d().srcA) return toast('먼저 이미지를 선택해 주세요', 'warn');
    if (d().mode === 'morph' && !d().srcB) return toast('끝 이미지도 선택해 주세요', 'warn');
    if (state.editingId) {
      const i = state.shots.findIndex((s) => s.id === state.editingId);
      if (i >= 0) state.shots[i] = { ...cloneShot(d()), id: state.editingId, transition: state.shots[i].transition, transDur: state.shots[i].transDur };
      state.editingId = null;
      toast('샷을 업데이트했습니다', 'ok');
    } else {
      state.shots.push(cloneShot(d()));
      toast(`씬빌더에 추가했습니다 (총 ${state.shots.length}샷)`, 'ok');
    }
    touchShots();
    sync();
  }

  function setMode(id) {
    ui.mode = id;
    d().mode = id === 'frames' ? 'morph' : 'single';
    touchDraft();
    sync();
  }

  const stageHost = el('div', { class: 'stage-host', id: 'video-stage-host' });

  root.append(
    el(
      'aside',
      { class: 'panel' },
      el('h2', {}, '영상 스튜디오'),
      modeRow,
      modeHint,
      textBox,
      el('div', { class: 'field-label' }, '소스 이미지'),
      slots,
      el('div', { class: 'field-label' }, '카메라 무브 ', camCount),
      camGroups,
      sIntensity,
      sDepth,
      sDuration,
      el('div', { class: 'row' },
        el('label', { class: 'mini-field grow' }, el('span', {}, '속도 곡선'), timing),
        el('label', { class: 'check' }, loop, el('span', {}, '왕복 루프'))
      ),
      el('div', { class: 'field-label' }, '시각 효과 (VFX)'),
      fxRow,
      sFx
    ),
    el(
      'section',
      { class: 'content' },
      stageHost,
      el('div', { class: 'action-bar' }, outputControls(), el('div', { class: 'row actions' }, resetBtn, snapBtn, addBtn, exportBtn)),
      el('p', { class: 'hint center' }, '모든 영상은 내 브라우저 안에서 직접 렌더링됩니다 — 영상을 서버로 보내지 않고, 결제도 없습니다')
    )
  );

  function sync() {
    const s = d();
    if (s.mode === 'morph') ui.mode = 'frames';
    else if (ui.mode === 'frames') ui.mode = 'image';
    for (const b of modeRow.children) {
      const on = b.dataset.id === ui.mode;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', String(on));
    }
    modeHint.textContent = modes.find((m) => m.id === ui.mode).hint;
    textBox.hidden = ui.mode !== 'text';
    slotB.hidden = arrow.hidden = ui.mode !== 'frames';
    slotA.sync();
    slotB.sync();
    for (const b of camGroups.querySelectorAll('.preset')) {
      const i = s.cameras.indexOf(b.dataset.cam);
      b.classList.toggle('on', i >= 0);
      b.setAttribute('aria-pressed', String(i >= 0));
      b.querySelector('.badge').textContent = i >= 0 && s.cameras.length > 1 ? i + 1 : '';
    }
    camCount.textContent = `${s.cameras.length}/${MAX_CAMERA_STACK}`;
    for (const b of fxRow.children) {
      const on = s.fx.includes(b.dataset.fx);
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    }
    sIntensity.sync(); sDepth.sync(); sDuration.sync(); sFx.sync();
    timing.value = s.timing;
    loop.checked = s.loop;
    addBtn.textContent = state.editingId ? '✔ 샷 업데이트' : '➕ 씬빌더에 추가';
  }
  bus.on('draft:changed', sync);
  bus.on('assets:changed', () => { slotA.sync(); slotB.sync(); });
  sync();

  return { stageHost, sync };
}
