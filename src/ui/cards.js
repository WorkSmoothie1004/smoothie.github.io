// 갤러리 카드, 크게 보기(라이트박스), 이미지 선택창
import { el, bus, toast, downloadBlob } from '../lib/util.js';
import { listAssets, thumbUrl, removeAsset, addImageAsset, getAsset } from '../lib/assets.js';
import { state, touchDraft } from '../state.js';
import { upscaleImage, upscaleFactors } from '../engines/upscale.js';
import { characterOfAsset } from '../lib/characters.js';

export function sendToVideo(assetId, slot = 'srcA') {
  state.draft[slot] = assetId;
  touchDraft();
  bus.emit('tab:show', 'video');
}

export function assetCard(asset) {
  const isVideo = asset.kind === 'video';
  const m = asset.meta || {};
  const title = isVideo
    ? `${m.engine === 'comfy' ? 'AI 영상' : '영상'} · ${m.width || '?'}×${m.height || '?'} · ${(m.duration || 0).toFixed(1)}초${m.engine === 'comfy' && m.prompt ? ` · ${m.prompt}` : ''}`
    : (m.prompt || (m.source === 'upload' ? '업로드한 이미지' : m.source === 'snapshot' ? '영상에서 저장한 프레임' : '이미지')) + (m.upscaled ? ` · AI ${m.upscaled}배 확대` : '');
  const img = el('img', { src: thumbUrl(asset), alt: title, loading: 'lazy' });
  const ext = isVideo ? m.ext || 'mp4' : (asset.blob.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
  return el(
    'article',
    { class: 'card' + (isVideo ? ' card-video' : ''), dataset: { id: asset.id } },
    el('button', { class: 'card-media', title: '크게 보기', onclick: () => openLightbox(asset) }, img, isVideo ? el('span', { class: 'play-badge' }, '▶') : null),
    el('div', { class: 'card-body' }, el('p', { class: 'card-title', title }, title)),
    el(
      'div',
      { class: 'card-actions' },
      !isVideo && el('button', { class: 'btn btn-small btn-accent', onclick: () => sendToVideo(asset.id) }, '🎬 영상 만들기'),
      !isVideo && upscaleFactors(asset.width, asset.height).length > 0 &&
        el('button', { class: 'btn btn-small', dataset: { act: 'upscale' }, title: 'AI로 2배 크고 선명하게', 'aria-label': 'AI 확대', onclick: () => openLightbox(asset, { upscale: 2 }) }, '🔍'),
      isVideo && el('button', { class: 'btn btn-small btn-accent', dataset: { act: 'continue' }, title: '이 영상의 마지막 장면을 시작 이미지로 삼아 AI 영상을 이어 만듭니다', onclick: () => bus.emit('ai:continue', asset.id) }, '⏭ 이어 만들기'),
      el('button', { class: 'btn btn-small', title: '내려받기', 'aria-label': '내려받기', onclick: () => downloadBlob(asset.blob, `smoothie-${asset.id}.${ext}`) }, '⬇'),
      el('button', {
        class: 'btn btn-small', title: '삭제', 'aria-label': '삭제',
        onclick: async () => {
          const owner = !isVideo && characterOfAsset(asset.id);
          if (!confirm(owner ? `이 그림은 캐릭터 「${owner.name}」의 기준 그림입니다. 지우면 그 캐릭터는 생김새 설명만으로 그리게 됩니다. 그래도 지울까요?` : '이 항목을 갤러리에서 삭제할까요?')) return;
          await removeAsset(asset.id);
          toast('삭제했습니다');
        },
      }, '🗑')
    )
  );
}

/** 크게 보기 창. 이미지는 여기서 AI 확대(2배·4배)를 할 수 있다. opts.upscale 을 주면 열자마자 그 배율로 확대를 시작한다. */
export function openLightbox(asset, opts = {}) {
  const url = URL.createObjectURL(asset.blob);
  const isVideo = asset.kind === 'video';
  const media = isVideo
    ? el('video', { src: url, controls: true, autoplay: true, loop: true, playsInline: true })
    : el('img', { src: url, alt: asset.meta?.prompt || '' });
  let ctrl = null; // 진행 중인 확대 작업
  const close = () => { ctrl?.abort(); box.remove(); URL.revokeObjectURL(url); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => e.key === 'Escape' && close();
  const m = asset.meta || {};
  const info = [
    m.prompt,
    m.promptEn ? `영어: ${m.promptEn}` : null,
    !isVideo && asset.width ? `${asset.width}×${asset.height}` : null,
    m.upscaled ? `AI ${m.upscaled}배 확대` : null,
    m.seed != null ? `시드 ${m.seed}` : null,
    m.engine === 'local' ? '브라우저 안에서 생성' : m.engine === 'cloud' ? '무료 클라우드' : m.engine === 'comfy' ? '내 PC (ComfyUI)' : null,
  ].filter(Boolean).join(' · ');

  const status = el('p', { class: 'status-line', 'aria-live': 'polite' });
  const bar = el('progress', { class: 'lightbox-progress', max: 1, value: 0, hidden: true });
  const cancelBtn = el('button', { class: 'btn btn-small', hidden: true, onclick: () => ctrl?.abort() }, '취소');
  const factors = isVideo ? [] : upscaleFactors(asset.width, asset.height);
  const upBtns = factors.map((f) =>
    el('button', { class: 'btn btn-small', dataset: { upscale: f }, title: `${asset.width * f}×${asset.height * f}로 키웁니다`, onclick: () => runUpscale(f) }, `🔍 AI ${f}배 확대`)
  );

  async function runUpscale(factor) {
    if (ctrl) return;
    ctrl = new AbortController();
    upBtns.forEach((b) => (b.disabled = true));
    cancelBtn.hidden = false;
    bar.hidden = false;
    bar.value = 0;
    status.textContent = '확대 AI를 준비하는 중…';
    try {
      const res = await upscaleImage(asset.blob, {
        factor, signal: ctrl.signal,
        onStatus: (text, p) => { status.textContent = text; if (p != null) bar.value = p; },
      });
      const { upscaled: _u, upscaledFrom: _f, ...rest } = m;
      const made = await addImageAsset(res.blob, { ...rest, source: m.source || 'upload', upscaled: (m.upscaled || 1) * factor, upscaledFrom: asset.id });
      toast(`${factor}배로 키웠습니다 (${res.width}×${res.height}). 갤러리에 새 이미지로 저장했어요.`, 'ok', 5000);
      ctrl = null;
      close();
      openLightbox(made);
    } catch (e) {
      ctrl = null;
      status.textContent = e.name === 'AbortError' ? '확대를 취소했습니다.' : '';
      if (e.name !== 'AbortError') { console.warn('[upscale]', e); toast(e.message, 'error', 7000); }
      upBtns.forEach((b) => (b.disabled = false));
      cancelBtn.hidden = true;
      bar.hidden = true;
    }
  }

  const tools = el(
    'div',
    { class: 'lightbox-tools' },
    !isVideo && el('button', { class: 'btn btn-small btn-accent', onclick: () => { close(); sendToVideo(asset.id); } }, '🎬 영상 만들기'),
    !isVideo && el('button', { class: 'btn btn-small', dataset: { act: 'ai' }, title: '이 그림을 시작 이미지로 삼아 내 PC에서 AI 영상을 만듭니다', onclick: () => { close(); bus.emit('ai:start', asset.id); } }, '🧠 AI 영상'),
    isVideo && el('button', { class: 'btn btn-small btn-accent', title: '마지막 장면에서 이어 만들기', onclick: () => { close(); bus.emit('ai:continue', asset.id); } }, '⏭ 이어 만들기'),
    upBtns,
    cancelBtn,
    el('button', { class: 'btn btn-small lightbox-close', onclick: close }, '닫기')
  );
  const box = el(
    'div',
    { class: 'lightbox', role: 'dialog', 'aria-modal': 'true', onclick: (e) => e.target === box && close() },
    el('div', { class: 'lightbox-inner' }, media, info ? el('p', { class: 'lightbox-info' }, info) : null, bar, status, tools)
  );
  document.addEventListener('keydown', onKey);
  document.body.append(box);
  if (opts.upscale && factors.includes(opts.upscale)) runUpscale(opts.upscale);
}

export async function importFiles(files) {
  const added = [];
  for (const f of files) {
    if (!f.type.startsWith('image/')) continue;
    try {
      added.push(await addImageAsset(f, { source: 'upload', name: f.name }));
    } catch {
      toast(`${f.name}: 이미지를 읽지 못했습니다`, 'error');
    }
  }
  return added;
}

/** 갤러리에서 이미지 한 장을 고르는 창. 고른 asset id (취소 시 null) 를 돌려준다. */
export function pickImage(title = '이미지 선택') {
  return new Promise(async (resolve) => {
    const done = (id) => { box.remove(); document.removeEventListener('keydown', onKey); resolve(id); };
    const onKey = (e) => e.key === 'Escape' && done(null);
    const grid = el('div', { class: 'picker-grid' });
    const file = el('input', {
      type: 'file', accept: 'image/*', hidden: true,
      onchange: async () => {
        const [a] = await importFiles(file.files);
        if (a) done(a.id);
      },
    });
    const box = el(
      'div',
      { class: 'lightbox', role: 'dialog', 'aria-modal': 'true', onclick: (e) => e.target === box && done(null) },
      el(
        'div',
        { class: 'picker' },
        el('header', {}, el('h3', {}, title), el('button', { class: 'btn btn-small', onclick: () => done(null) }, '닫기')),
        grid,
        file
      )
    );
    document.addEventListener('keydown', onKey);
    document.body.append(box);
    grid.append(el('button', { class: 'picker-tile picker-upload', onclick: () => file.click() }, el('span', {}, '＋'), '내 이미지 올리기'));
    const images = (await listAssets()).filter((a) => a.kind === 'image');
    for (const a of images) {
      grid.append(el('button', { class: 'picker-tile', dataset: { id: a.id }, title: a.meta?.prompt || '', onclick: () => done(a.id) }, el('img', { src: thumbUrl(a), alt: a.meta?.prompt || '이미지', loading: 'lazy' })));
    }
    if (!images.length) grid.append(el('p', { class: 'hint picker-hint' }, '아직 이미지가 없어요. 이미지 탭에서 만들거나 직접 올려 보세요.'));
  });
}

export { getAsset };
