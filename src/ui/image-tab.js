// 이미지 스튜디오 탭
import { el, bus, toast, randomSeed } from '../lib/util.js';
import { listAssets, addImageAsset } from '../lib/assets.js';
import { cloudEngine } from '../engines/cloud.js';
import { localEngine } from '../engines/sdturbo.js';
import { comfyEngine, pickCheckpoint } from '../engines/comfy-image.js';
import { comfyInfo, saveComfySettings, localAccessState, addressKind } from '../engines/comfy.js';
import { translatePrompt, hasKorean } from '../engines/translate.js';
import { state, saveState } from '../state.js';
import { assetCard } from './cards.js';

export const STYLES = [
  { id: 'none', name: '없음', suffix: '' },
  { id: 'cinematic', name: '시네마틱', suffix: 'cinematic film still, dramatic lighting, shallow depth of field, 35mm, highly detailed' },
  { id: 'photo', name: '실사 사진', suffix: 'photorealistic, natural light, 50mm lens, ultra detailed, sharp focus' },
  { id: 'anime', name: '애니메이션', suffix: 'anime style, vibrant colors, clean line art, studio quality illustration' },
  { id: '3d', name: '3D 렌더', suffix: '3D render, soft global illumination, stylized character, high detail' },
  { id: 'watercolor', name: '수채화', suffix: 'watercolor painting, soft washes, paper texture' },
  { id: 'oil', name: '유화', suffix: 'oil painting, visible brush strokes, classical lighting' },
  { id: 'cyberpunk', name: '사이버펑크', suffix: 'cyberpunk, neon lights, rainy night city, futuristic' },
  { id: 'fantasy', name: '판타지', suffix: 'epic fantasy concept art, volumetric light, intricate details' },
  { id: 'pixel', name: '픽셀 아트', suffix: 'pixel art, 16-bit, retro game style' },
  { id: 'product', name: '제품 사진', suffix: 'professional product photography, studio lighting, clean background' },
  { id: 'noir', name: '흑백 필름', suffix: 'black and white film photography, high contrast, film grain' },
];

export const IMAGE_SIZES = [
  { id: '16:9', name: '16:9', width: 1280, height: 720 },
  { id: '9:16', name: '9:16', width: 720, height: 1280 },
  { id: '1:1', name: '1:1', width: 1024, height: 1024 },
  { id: '4:3', name: '4:3', width: 1152, height: 864 },
  { id: '3:4', name: '3:4', width: 864, height: 1152 },
];

const ENGINES = { cloud: cloudEngine, local: localEngine, comfy: comfyEngine };

/**
 * 프롬프트로 이미지 한 장을 만들어 갤러리에 저장한다. (영상 탭의 '텍스트→영상'에서도 사용)
 * 한국어 프롬프트는 영어로 옮겨서 엔진에 보낸다. 갤러리에는 원문(prompt)과 영어(promptEn)를 함께 남긴다.
 */
export async function generateImage({ prompt, styleId = 'none', sizeId = '16:9', seed = randomSeed(), signal, onStatus, onTranslated }) {
  const style = STYLES.find((s) => s.id === styleId) || STYLES[0];
  const engine = ENGINES[state.engine] || cloudEngine;
  const size = engine.id === 'local' ? { width: 512, height: 512 } : IMAGE_SIZES.find((s) => s.id === sizeId) || IMAGE_SIZES[0];
  let promptEn = prompt;
  if (state.translate && hasKorean(prompt)) {
    const tr = await translatePrompt(prompt, { signal, onStatus });
    promptEn = tr.text;
    onTranslated?.(tr);
  }
  const fullPrompt = style.suffix ? `${promptEn}, ${style.suffix}` : promptEn;
  const blob = await engine.generate({ prompt: fullPrompt, width: size.width, height: size.height, seed, signal, onStatus });
  const meta = { prompt, style: style.id, seed, engine: engine.id, source: 'generated' };
  if (promptEn !== prompt) meta.promptEn = promptEn;
  return addImageAsset(blob, meta);
}

/** 번역 결과를 한 줄로 보여 주는 문구 */
export function translationNote(tr) {
  if (tr.via === 'failed') return '⚠ 번역기를 불러오지 못해 한국어 그대로 보냈습니다. 영어로 쓰면 더 잘 그려집니다.';
  return `영어로 옮김: ${tr.text}`;
}

export function initImageTab(root) {
  const ui = { style: 'cinematic', size: '16:9', count: 1, seedLocked: false, busy: false, ctrl: null };

  const prompt = el('textarea', {
    id: 'img-prompt', rows: 4, maxLength: 800,
    placeholder: '예) 노을 지는 붉은 사막 행성에 서 있는 우주비행사, 하늘에는 고리가 있는 거대한 행성',
  });
  const translated = el('p', { class: 'hint translated', id: 'img-translated', hidden: true });
  const trToggle = el('input', { type: 'checkbox', id: 'img-translate', checked: state.translate, onchange: () => { state.translate = trToggle.checked; saveState(); } });
  const seed = el('input', { type: 'number', id: 'img-seed', min: 0, max: 2147483647, value: randomSeed(), 'aria-label': '시드' });
  const status = el('p', { class: 'status-line', 'aria-live': 'polite' });
  const goBtn = el('button', { class: 'btn btn-primary btn-wide', id: 'img-generate', onclick: run }, '✨ 이미지 생성');
  const cancelBtn = el('button', { class: 'btn btn-wide', hidden: true, onclick: () => ui.ctrl?.abort() }, '취소');
  const grid = el('div', { class: 'grid', id: 'img-results' });
  const engineNote = el('p', { class: 'hint' });

  const chipRow = (items, get, set, cls = '') =>
    el(
      'div',
      { class: 'chips ' + cls, role: 'radiogroup' },
      items.map((it) =>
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
        }, it.name)
      )
    );

  const sizeRow = chipRow(IMAGE_SIZES, () => ui.size, (v) => (ui.size = v));
  // 내 PC 엔진: ComfyUI에 있는 그림 모델 중 하나를 고른다
  const ckpt = el('select', { id: 'img-ckpt', 'aria-label': '그림 모델', onchange: () => saveComfySettings({ ckpt: ckpt.value }) });
  const ckptRow = el('label', { class: 'mini-field', hidden: true }, el('span', {}, '그림 모델 (ComfyUI의 models/checkpoints)'), ckpt);
  const fillCheckpoints = (info) => {
    const list = info?.lists?.checkpoints || [];
    ckpt.replaceChildren(...list.map((n) => el('option', { value: n }, n)));
    const chosen = pickCheckpoint(info);
    if (chosen) ckpt.value = chosen;
  };
  bus.on('comfy:changed', fillCheckpoints);

  const updateEngine = async ({ byUser = false } = {}) => {
    const eng = ENGINES[state.engine] || cloudEngine;
    engineNote.textContent = eng.note;
    engineNote.classList.remove('warn');
    sizeRow.classList.toggle('disabled', state.engine === 'local');
    ckptRow.hidden = state.engine !== 'comfy';
    saveState();
    if (state.engine === 'local') {
      const res = await localEngine.check();
      if (!res.ok && state.engine === 'local') {
        engineNote.textContent = `⚠ ${res.reason} 「무료 클라우드」 엔진을 사용해 주세요.`;
        engineNote.classList.add('warn');
      }
    } else if (state.engine === 'comfy') {
      fillCheckpoints(comfyInfo());
      // 사이트를 열자마자 브라우저의 허용 창이 뜨지 않게, 직접 눌렀을 때나 이미 허용된 때만 연결해 본다
      if (!byUser && addressKind(location.origin) === 'public' && (await localAccessState()) !== 'granted') return;
      const res = await comfyEngine.check();
      if (state.engine !== 'comfy') return;
      fillCheckpoints(res.info);
      if (!res.ok) {
        engineNote.textContent = `⚠ ${res.reason}${res.info ? '' : ' 「AI 영상」 탭에서 연결을 먼저 확인해 주세요.'}`;
        engineNote.classList.add('warn');
      }
    }
  };

  root.append(
    el(
      'aside',
      { class: 'panel' },
      el('h2', {}, '이미지 스튜디오'),
      el('label', { class: 'field-label', for: 'img-prompt' }, '프롬프트'),
      prompt,
      el('label', { class: 'check check-tight', for: 'img-translate' }, trToggle, '한국어를 영어로 자동 번역'),
      translated,
      el('p', { class: 'hint' }, '한국어로 써도 됩니다. 장면·피사체·분위기·빛을 구체적으로 적어 보세요.'),
      el('div', { class: 'field-label' }, '스타일'),
      chipRow(STYLES, () => ui.style, (v) => (ui.style = v)),
      el('div', { class: 'field-label' }, '화면비'),
      sizeRow,
      el('div', { class: 'row' },
        el('div', { class: 'col' }, el('div', { class: 'field-label' }, '장수'), chipRow([{ id: 1, name: '1' }, { id: 2, name: '2' }, { id: 4, name: '4' }], () => ui.count, (v) => (ui.count = Number(v)))),
        el('div', { class: 'col' },
          el('label', { class: 'field-label', for: 'img-seed' }, '시드'),
          el('div', { class: 'row tight' }, seed, el('button', { class: 'btn btn-small', title: '새 시드', 'aria-label': '새 시드', onclick: () => (seed.value = randomSeed()) }, '🎲'))
        )
      ),
      el('div', { class: 'field-label' }, '생성 엔진'),
      chipRow(
        [{ id: 'cloud', name: '☁ 무료 클라우드' }, { id: 'local', name: '💻 브라우저 안 (WebGPU)' }, { id: 'comfy', name: '🖥 내 PC (ComfyUI)' }],
        () => state.engine,
        (v) => { state.engine = v; updateEngine({ byUser: true }); },
        'engine-chips'
      ),
      ckptRow,
      engineNote,
      goBtn,
      cancelBtn,
      status
    ),
    el('section', { class: 'content' }, el('div', { class: 'content-head' }, el('h3', {}, '만든 이미지'), el('span', { class: 'hint' }, '모든 결과는 이 브라우저 안에만 저장됩니다')), grid)
  );
  updateEngine();

  async function renderGrid() {
    const images = (await listAssets()).filter((a) => a.kind === 'image').slice(0, 60);
    const placeholders = [...grid.querySelectorAll('.card-skeleton')];
    grid.replaceChildren(...placeholders, ...images.map(assetCard));
    if (!images.length && !placeholders.length) {
      grid.append(el('div', { class: 'empty' }, el('div', { class: 'empty-icon' }, '🖼'), el('p', {}, '프롬프트를 입력하고 「이미지 생성」을 눌러 보세요'), el('p', { class: 'hint' }, '만든 이미지는 「영상 만들기」로 바로 움직이는 영상이 됩니다')));
    }
  }
  bus.on('assets:changed', renderGrid);
  renderGrid();

  async function run() {
    const text = prompt.value.trim();
    if (!text) { toast('프롬프트를 입력해 주세요', 'warn'); prompt.focus(); return; }
    if (ui.busy) return;
    ui.busy = true;
    ui.ctrl = new AbortController();
    goBtn.hidden = true;
    cancelBtn.hidden = false;
    const base = Number(seed.value) || randomSeed();
    let made = 0;
    translated.hidden = true;
    try {
      for (let i = 0; i < ui.count; i++) {
        const ph = el('article', { class: 'card card-skeleton' }, el('div', { class: 'card-media' }, el('span', { class: 'spinner' })), el('div', { class: 'card-body' }, el('p', { class: 'card-title' }, `${i + 1}/${ui.count} 생성 중…`)));
        grid.querySelector('.empty')?.remove();
        grid.prepend(ph);
        try {
          await generateImage({
            prompt: text, styleId: ui.style, sizeId: ui.size, seed: base + i, signal: ui.ctrl.signal,
            onStatus: (s) => (status.textContent = ui.count > 1 ? `[${i + 1}/${ui.count}] ${s}` : s),
            onTranslated: (tr) => {
              translated.textContent = translationNote(tr);
              translated.classList.toggle('warn', tr.via === 'failed');
              translated.hidden = false;
            },
          });
          made++;
        } finally {
          ph.remove();
        }
      }
      status.textContent = `완료! ${made}장을 만들었습니다.`;
      seed.value = randomSeed();
    } catch (e) {
      if (e.name === 'AbortError') status.textContent = '취소했습니다.';
      else {
        console.warn('[image]', e); // 사용자에게는 알림창으로 알린다
        status.textContent = '';
        toast(e.message, 'error', 7000);
      }
      renderGrid();
    } finally {
      ui.busy = false;
      goBtn.hidden = false;
      cancelBtn.hidden = true;
    }
  }
}
