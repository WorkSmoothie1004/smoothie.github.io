// 갤러리 탭: 만든 이미지·영상과 올린 소리 파일 전체
import { el, bus, toast } from '../lib/util.js';
import { listAssets } from '../lib/assets.js';
import { assetCard, importFiles } from './cards.js';

export function initGalleryTab(root) {
  const grid = el('div', { class: 'grid', id: 'gallery-grid' });
  const count = el('span', { class: 'hint' });
  const file = el('input', {
    type: 'file', id: 'gallery-file', accept: 'image/*,video/*,audio/*,.mp3,.wav,.m4a,.aac,.ogg,.opus,.flac', multiple: true, hidden: true,
    onchange: async () => {
      const added = await importFiles(file.files);
      if (added.length) toast(`${added.length}개를 갤러리에 추가했습니다`, 'ok');
      file.value = '';
    },
  });
  root.append(
    el(
      'section',
      { class: 'content content-full' },
      el('div', { class: 'content-head' }, el('h2', {}, '갤러리'), count, el('span', { class: 'spacer' }), el('button', { class: 'btn btn-accent', onclick: () => file.click() }, '＋ 내 이미지·영상·소리 올리기'), file),
      grid
    )
  );

  async function render() {
    const assets = await listAssets();
    const n = (kind) => assets.filter((a) => a.kind === kind).length;
    count.textContent = assets.length ? `이미지 ${n('image')} · 영상 ${n('video')}${n('audio') ? ` · 소리 ${n('audio')}` : ''}` : '';
    grid.replaceChildren(...assets.map(assetCard));
    if (!assets.length) grid.append(el('div', { class: 'empty' }, el('div', { class: 'empty-icon' }, '📁'), el('p', {}, '아직 만든 것이 없어요'), el('p', { class: 'hint' }, '이미지·영상·소리는 이 브라우저 안(IndexedDB)에만 저장됩니다')));
  }
  bus.on('assets:changed', render);
  render();
}
