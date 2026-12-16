// 갤러리 카드, 크게 보기(라이트박스), 이미지 선택창
import { el, bus, toast, downloadBlob } from '../lib/util.js';
import { listAssets, thumbUrl, removeAsset, addImageAsset, getAsset } from '../lib/assets.js';
import { state, touchDraft } from '../state.js';

export function sendToVideo(assetId, slot = 'srcA') {
  state.draft[slot] = assetId;
  touchDraft();
  bus.emit('tab:show', 'video');
}

export function assetCard(asset) {
  const isVideo = asset.kind === 'video';
  const m = asset.meta || {};
  const title = isVideo
    ? `영상 · ${m.width || '?'}×${m.height || '?'} · ${(m.duration || 0).toFixed(1)}초`
    : m.prompt || (m.source === 'upload' ? '업로드한 이미지' : m.source === 'snapshot' ? '영상에서 저장한 프레임' : '이미지');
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
      el('button', { class: 'btn btn-small', title: '내려받기', 'aria-label': '내려받기', onclick: () => downloadBlob(asset.blob, `smoothie-${asset.id}.${ext}`) }, '⬇'),
      el('button', {
        class: 'btn btn-small', title: '삭제', 'aria-label': '삭제',
        onclick: async () => {
          if (!confirm('이 항목을 갤러리에서 삭제할까요?')) return;
          await removeAsset(asset.id);
          toast('삭제했습니다');
        },
      }, '🗑')
    )
  );
}

export function openLightbox(asset) {
  const url = URL.createObjectURL(asset.blob);
  const media = asset.kind === 'video'
    ? el('video', { src: url, controls: true, autoplay: true, loop: true, playsInline: true })
    : el('img', { src: url, alt: asset.meta?.prompt || '' });
  const close = () => { box.remove(); URL.revokeObjectURL(url); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => e.key === 'Escape' && close();
  const m = asset.meta || {};
  const info = [m.prompt, m.seed != null ? `시드 ${m.seed}` : null, m.engine === 'local' ? '내 기기 생성' : m.engine === 'cloud' ? '무료 클라우드' : null].filter(Boolean).join(' · ');
  const box = el(
    'div',
    { class: 'lightbox', role: 'dialog', 'aria-modal': 'true', onclick: (e) => e.target === box && close() },
    el('div', { class: 'lightbox-inner' }, media, info ? el('p', { class: 'lightbox-info' }, info) : null, el('button', { class: 'btn lightbox-close', onclick: close }, '닫기'))
  );
  document.addEventListener('keydown', onKey);
  document.body.append(box);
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
      grid.append(el('button', { class: 'picker-tile', title: a.meta?.prompt || '', onclick: () => done(a.id) }, el('img', { src: thumbUrl(a), alt: a.meta?.prompt || '이미지', loading: 'lazy' })));
    }
    if (!images.length) grid.append(el('p', { class: 'hint picker-hint' }, '아직 이미지가 없어요. 이미지 탭에서 만들거나 직접 올려 보세요.'));
  });
}

export { getAsset };
