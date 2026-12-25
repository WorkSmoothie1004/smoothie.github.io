// 이미지 스튜디오 탭
import { el, bus, toast, randomSeed } from '../lib/util.js';
import { listAssets, addImageAsset, thumbUrlById } from '../lib/assets.js';
import { cloudEngine } from '../engines/cloud.js';
import { localEngine } from '../engines/sdturbo.js';
import { comfyEngine, pickImageModel, KLEIN_ID, warmImageModel } from '../engines/comfy-image.js';
import { comfyInfo, loadComfySettings, saveComfySettings, localAccessState, addressKind, warmState, warmMessage } from '../engines/comfy.js';
import { findKleinModels, imageSizeFor } from '../engines/comfy-workflows.js';
import { translatePrompt, hasKorean } from '../engines/translate.js';
import { listCharacters, findMentions, castPrompt, MAX_CAST } from '../lib/characters.js';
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

/** 영상의 화면비에 맞는 그림 크기(IMAGE_SIZES 의 id). 대본·씬빌더에서 장면 그림을 그릴 때 쓴다 */
export const sizeIdForAspect = (aspect) => ({ '16:9': '16:9', '9:16': '9:16', '1:1': '1:1', '4:5': '3:4', '21:9': '16:9' })[aspect] || '16:9';

const ENGINES = { cloud: cloudEngine, local: localEngine, comfy: comfyEngine };

/**
 * 프롬프트로 이미지 한 장을 만들어 갤러리에 저장한다. (영상 탭의 '텍스트→영상', 캐릭터 탭, AI 영상 탭에서도 사용)
 * 한국어 프롬프트는 영어로 옮겨서 엔진에 보낸다. 갤러리에는 원문(prompt)과 영어(promptEn)를 함께 남긴다.
 * 프롬프트에 @캐릭터이름 이 있으면: 기준 그림을 볼 수 있는 엔진(내 PC의 FLUX.2 klein)에는 그림을 함께 보내고,
 * 그렇지 않은 엔진에는 생김새 설명만 붙인다.
 * engineId·width·height 를 주면 화면에서 고른 엔진·화면비 대신 그것을 쓴다. meta 는 갤러리 기록에 더할 값.
 */
export async function generateImage({ prompt, styleId = 'none', sizeId = '16:9', seed = randomSeed(), signal, onStatus, onTranslated, engineId = state.engine, width = 0, height = 0, meta: extra = {}, prepared = null }) {
  const engine = ENGINES[engineId] || cloudEngine;
  const size = width && height ? { width, height } : engine.id === 'local' ? { width: 512, height: 512 } : IMAGE_SIZES.find((s) => s.id === sizeId) || IMAGE_SIZES[0];
  // 미리 해 둔 준비(번역·기준 그림)는 같은 프롬프트·스타일·엔진일 때만 쓴다. 아니면 지금 한다.
  let prep = prepared ? await prepared : null;
  if (!prep || prep.prompt !== prompt || prep.styleId !== (STYLES.find((s) => s.id === styleId) || STYLES[0]).id || prep.engineId !== engine.id) {
    prep = await prepareImagePrompt({ prompt, styleId, engineId, signal, onStatus, onTranslated });
  }
  const { fullPrompt, refs, cast } = prep;
  if (prep.promptEn) extra = { promptEn: prep.promptEn, ...extra };
  // fit: 고른 크기로 그리는 경우(크기를 직접 주지 않음) — 내 PC 엔진은 그래픽 카드가 없으면 줄여 그린다
  const blob = await engine.generate({ prompt: fullPrompt, width: size.width, height: size.height, seed, signal, onStatus, refs, fit: !(width && height) });
  const meta = { prompt, style: prep.styleId, seed, engine: engine.id, source: 'generated', ...extra };
  if (cast) {
    meta.promptEn = cast.prompt;
    meta.cast = cast.cast.map((c) => c.name);
    meta.castMode = cast.reference ? 'reference' : 'describe'; // 기준 그림을 보고 그렸는지, 설명만 보냈는지
  }
  return addImageAsset(blob, meta);
}

/**
 * 그리기 전 준비만 한다: 캐릭터 기준 그림 고르기, 한국어 → 영어 번역, 스타일 붙이기.
 * 결과를 generateImage({ prepared }) 로 넘기면 그때 다시 하지 않는다 — 대본 탭이 앞 장면을 그리는 동안
 * 다음 장면의 번역을 미리 해 두는 데 쓴다. 엔진에 보내는 프롬프트는 바로 그릴 때와 같다.
 */
export async function prepareImagePrompt({ prompt, styleId = 'none', engineId = state.engine, signal, onStatus, onTranslated }) {
  const style = STYLES.find((s) => s.id === styleId) || STYLES[0];
  const engine = ENGINES[engineId] || cloudEngine;
  const prep = { prompt, styleId: style.id, engineId: engine.id, fullPrompt: prompt, refs: [], cast: null, promptEn: null };
  if (findMentions(prompt).length) {
    const reference = !!(await engine.referenceReady?.({ signal, onStatus }));
    const cast = await castPrompt(prompt, { reference, translate: state.translate, style: style.suffix, signal, onStatus });
    prep.cast = cast;
    prep.fullPrompt = cast.prompt;
    prep.refs = cast.refs;
    onTranslated?.({ text: cast.prompt, via: cast.translation?.via === 'failed' ? 'failed' : 'cast' });
  } else {
    let promptEn = prompt;
    if (state.translate && hasKorean(prompt)) {
      const tr = await translatePrompt(prompt, { signal, onStatus });
      promptEn = tr.text;
      onTranslated?.(tr);
    }
    prep.fullPrompt = style.suffix ? `${promptEn}, ${style.suffix}` : promptEn;
    if (promptEn !== prompt) prep.promptEn = promptEn;
  }
  return prep;
}

/** 번역 결과를 한 줄로 보여 주는 문구 */
export function translationNote(tr) {
  if (tr.via === 'failed') return '⚠ 번역기를 불러오지 못해 한국어 그대로 보냈습니다. 영어로 쓰면 더 잘 그려집니다.';
  if (tr.via === 'cast') return `보낸 프롬프트: ${tr.text}`;
  return `영어로 옮김: ${tr.text}`;
}

/**
 * 프롬프트 칸 아래에 붙이는 「등장 캐릭터」 줄: 캐릭터 단추를 누르면 @이름 이 프롬프트에 들어간다.
 * @param {HTMLTextAreaElement} input
 * @param {string} id 줄의 id (점검에서 찾는 데 쓴다)
 */
export function castChips(input, id) {
  const row = el('div', { class: 'cast-row', id });
  const insert = (name) => {
    const at = input.selectionStart ?? input.value.length;
    const before = input.value.slice(0, at);
    const after = input.value.slice(input.selectionEnd ?? at);
    const token = `${before && !/\s$/.test(before) ? ' ' : ''}@${name}`;
    input.value = before + token + (after.startsWith(' ') || !after ? after : ' ' + after);
    const pos = (before + token).length;
    input.focus();
    input.setSelectionRange(pos, pos);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  let drawn = 0; // 그리는 사이에 목록이 또 바뀌면 늦게 끝난 옛 결과는 버린다
  const render = async () => {
    const turn = ++drawn;
    const chars = listCharacters();
    if (!chars.length) {
      row.replaceChildren(el('button', { class: 'link-btn', onclick: () => bus.emit('tab:show', 'character') }, '🎭 캐릭터를 등록하면 @이름으로 불러, 같은 생김새로 계속 그릴 수 있습니다 →'));
      return;
    }
    const chips = await Promise.all(chars.map(async (c) => {
      const url = c.refId ? await thumbUrlById(c.refId) : null;
      return el('button', { class: 'cast-chip', dataset: { name: c.name }, title: `${c.desc} — 누르면 프롬프트에 @${c.name} 을 넣습니다`, onclick: () => insert(c.name) },
        url ? el('img', { src: url, alt: '' }) : el('span', { class: 'cast-noimg' }, '?'), `@${c.name}`);
    }));
    if (turn !== drawn) return;
    row.replaceChildren(el('span', { class: 'cast-label' }, '등장 캐릭터'), ...chips);
  };
  bus.on('characters:changed', render);
  bus.on('assets:changed', render);
  render();
  return row;
}

export function initImageTab(root) {
  const ui = { style: 'cinematic', size: '16:9', count: 1, seedLocked: false, busy: false, ctrl: null };

  const prompt = el('textarea', {
    id: 'img-prompt', rows: 4, maxLength: 800,
    placeholder: '예) 노을 지는 붉은 사막 행성에 서 있는 우주비행사, 하늘에는 고리가 있는 거대한 행성',
  });
  const translated = el('p', { class: 'hint translated', id: 'img-translated', hidden: true });
  const castNote = el('p', { class: 'hint cast-note', id: 'img-cast-note', hidden: true });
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

  const sizeRow = chipRow(IMAGE_SIZES, () => ui.size, (v) => { ui.size = v; updateCpuNote(comfyInfo()); });
  // 내 PC 엔진: ComfyUI에 있는 그림 모델 중 하나를 고른다. FLUX.2 klein 이 있으면 맨 위에 둔다(캐릭터 기준 그림을 볼 수 있는 모델).
  const ckpt = el('select', { id: 'img-ckpt', 'aria-label': '그림 모델', onchange: () => { saveComfySettings({ ckpt: ckpt.value }); updateCastNote(); } });
  const ckptRow = el('label', { class: 'mini-field', hidden: true }, el('span', {}, '그림 모델 (내 PC의 ComfyUI에 있는 것)'), ckpt);
  // 기준 그림을 읽는 크기: 작게 하면 빠르고 메모리를 덜 쓰지만 생김새의 잔 부분을 덜 지킨다
  // 자동: 그래픽 카드가 없으면(CPU) 빠르게, 있으면 또렷하게. 어느 쪽이든 원래 그림보다 크게 읽지는 않는다
  const refSize = el('select', { id: 'img-refsize', 'aria-label': '기준 그림을 읽는 크기', onchange: () => { saveComfySettings({ refMegapixels: refSize.value === 'auto' ? null : Number(refSize.value) }); updateRefNote(comfyInfo()); } },
    el('option', { value: 'auto' }, '자동 (그래픽 카드가 없으면 빠르게)'), el('option', { value: '1' }, '또렷하게'), el('option', { value: '0.5' }, '보통'), el('option', { value: '0.25' }, '빠르게 (작게 읽음)'), el('option', { value: '0.1' }, '가장 빠르게 (더 작게 읽음)'));
  refSize.value = ['1', '0.5', '0.25', '0.1'].includes(String(loadComfySettings().refMegapixels)) ? String(loadComfySettings().refMegapixels) : 'auto';
  const refNote = el('span', { class: 'hint', id: 'img-refsize-note' });
  const refRow = el('label', { class: 'mini-field', hidden: true }, el('span', {}, '캐릭터 기준 그림을 읽는 크기'), refSize, refNote);
  // 그래픽 카드 없는 PC에서 그릴 크기: 자동이면 고른 크기의 3/4로 그린다(그리는 계산이 거의 절반)
  const cpuSize = el('select', { id: 'img-cpusize', 'aria-label': '그래픽 카드가 없을 때 그림 크기', onchange: () => { saveComfySettings({ cpuSize: cpuSize.value === 'full' ? 'full' : null }); updateCpuNote(comfyInfo()); } },
    el('option', { value: 'auto' }, '자동 (3/4 크기로 빠르게)'), el('option', { value: 'full' }, '고른 크기 그대로 (느림)'));
  cpuSize.value = loadComfySettings().cpuSize === 'full' ? 'full' : 'auto';
  const cpuNote = el('span', { class: 'hint', id: 'img-cpusize-note' });
  const cpuRow = el('label', { class: 'mini-field', id: 'img-cpusize-row', hidden: true }, el('span', {}, '그래픽 카드가 없을 때 그림 크기'), cpuSize, cpuNote);
  const updateCpuNote = (info) => {
    const cpu = state.engine === 'comfy' && info?.deviceType === 'cpu';
    cpuRow.hidden = !cpu;
    const chosen = IMAGE_SIZES.find((x) => x.id === ui.size) || IMAGE_SIZES[0];
    const real = imageSizeFor(chosen.width, chosen.height, cpuSize.value, info?.deviceType);
    cpuNote.textContent = cpu && cpuSize.value === 'auto' ? `그래픽 카드 없이(CPU) 도는 ComfyUI라 ${chosen.width}×${chosen.height} 대신 ${real.width}×${real.height} 크기로 그립니다.` : '';
  };
  // 그래픽 카드 없는 PC에서 「자동」이면 작게 읽는다는 것을 알려 준다
  const updateRefNote = (info) => {
    refNote.textContent = refSize.value === 'auto' && info?.deviceType === 'cpu' ? '그래픽 카드 없이(CPU) 도는 ComfyUI라 약 320×320 크기로 작게 읽어 빠르게 그립니다.' : '';
  };
  const fillCheckpoints = (info) => {
    const list = info?.lists?.checkpoints || [];
    const klein = findKleinModels(info).ready;
    ckpt.replaceChildren(
      ...(klein ? [el('option', { value: KLEIN_ID }, 'FLUX.2 klein 4B — 캐릭터 유지')] : []),
      ...list.map((n) => el('option', { value: n }, n))
    );
    const chosen = pickImageModel(info);
    if (chosen) ckpt.value = chosen.kind === 'klein' ? KLEIN_ID : chosen.name;
    refRow.hidden = state.engine !== 'comfy' || !klein;
    updateRefNote(info);
    updateCpuNote(info);
    updateCastNote();
  };
  bus.on('comfy:changed', fillCheckpoints);
  // 모델 미리 읽기(첫 그림 빠르게) — 「내 PC」 엔진일 때만 보인다
  const warmLine = el('p', { class: 'hint', id: 'img-warm', 'aria-live': 'polite', hidden: true });
  const paintWarm = (w = warmState()) => {
    const text = state.engine === 'comfy' && w.kind === 'klein' ? warmMessage(w) : '';
    warmLine.hidden = !text;
    warmLine.textContent = text;
    warmLine.classList.toggle('warn', w.state === 'failed');
  };
  bus.on('comfy:warm', paintWarm);
  // 이 탭을 보고 있을 때 연결되면(다른 탭에서 연결해 둔 채 넘어온 경우는 shown) 미리 읽기를 보낸다
  bus.on('comfy:changed', (info) => { if (info && state.engine === 'comfy' && root.classList.contains('active')) warmImageModel(); });
  bus.on('tab:shown', (name) => { if (name === 'image' && state.engine === 'comfy') warmImageModel(); });

  /** 프롬프트에 @캐릭터가 있으면, 이번 엔진이 기준 그림을 보고 그리는지 설명만 보내는지 미리 알려 준다 */
  function updateCastNote() {
    const all = findMentions(prompt.value);
    castNote.hidden = !all.length;
    if (!all.length) return;
    const cast = all.slice(0, MAX_CAST);
    const names = cast.map((c) => `@${c.name}`).join(' · ');
    const canSee = state.engine === 'comfy' && findKleinModels(comfyInfo()).ready;
    const noRef = cast.filter((c) => !c.refId);
    let text;
    if (canSee) {
      const seen = cast.filter((c) => c.refId);
      text = seen.length ? `✔ ${names} — 기준 그림을 보고 그립니다 (FLUX.2 klein).` : `⚠ ${names} — 기준 그림이 없어 생김새 설명만 보냅니다. 「캐릭터」 탭에서 기준 그림을 정해 주세요.`;
      if (seen.length && noRef.length) text += ` ${noRef.map((c) => `@${c.name}`).join(' · ')}는 기준 그림이 없어 설명만 씁니다.`;
    } else {
      text = `⚠ ${names} — 지금 엔진은 기준 그림을 볼 수 없어 생김새 설명만 보냅니다. 비슷하게 나오지만 똑같지는 않습니다. 똑같이 유지하려면 「내 PC」 엔진과 FLUX.2 klein 모델이 필요합니다(「캐릭터」 탭에 안내).`;
    }
    if (all.length > MAX_CAST) text += ` 한 장면에는 ${MAX_CAST}명까지만 넣습니다.`;
    castNote.textContent = text;
    castNote.classList.toggle('warn', !canSee || cast.every((c) => !c.refId));
  }
  prompt.addEventListener('input', updateCastNote);
  bus.on('characters:changed', updateCastNote);
  // 캐릭터 탭의 「그리기」
  bus.on('image:mention', (name) => {
    if (!findMentions(prompt.value).some((c) => c.name === name)) prompt.value = `${prompt.value.trim()}${prompt.value.trim() ? ' ' : ''}@${name} `;
    updateCastNote();
    bus.emit('tab:show', 'image');
    prompt.focus();
  });

  const updateEngine = async ({ byUser = false } = {}) => {
    const eng = ENGINES[state.engine] || cloudEngine;
    engineNote.textContent = eng.note;
    engineNote.classList.remove('warn');
    sizeRow.classList.toggle('disabled', state.engine === 'local');
    ckptRow.hidden = state.engine !== 'comfy';
    refRow.hidden = true;
    cpuRow.hidden = true;
    updateCastNote();
    paintWarm();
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
      } else if (root.classList.contains('active')) warmImageModel();
    }
  };

  root.append(
    el(
      'aside',
      { class: 'panel' },
      el('h2', {}, '이미지 스튜디오'),
      el('label', { class: 'field-label', for: 'img-prompt' }, '프롬프트'),
      prompt,
      castChips(prompt, 'img-cast'),
      castNote,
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
      refRow,
      cpuRow,
      engineNote,
      warmLine,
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
