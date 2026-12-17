// 갤러리 탭: 만든 이미지·영상 전체
import { el, bus, toast } from '../lib/util.js';
import { listAssets } from '../lib/assets.js';
import { assetCard, importFiles } from './cards.js';

export function initGalleryTab(root) {
  const grid = el('div', { class: 'grid', id: 'gallery-grid' });
  const count = el('span', { class: 'hint' });
  const file = el('input', {
    type: 'file', id: 'gallery-file', accept: 'image/*,video/*', multiple: true, hidden: true,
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
      el('div', { class: 'content-head' }, el('h2', {}, '갤러리'), count, el('span', { class: 'spacer' }), el('button', { class: 'btn btn-accent', onclick: () => file.click() }, '＋ 내 이미지·영상 올리기'), file),
      grid
    )
  );

  async function render() {
    const assets = await listAssets();
    const nImg = assets.filter((a) => a.kind === 'image').length;
    count.textContent = assets.length ? `이미지 ${nImg} · 영상 ${assets.length - nImg}` : '';
    grid.replaceChildren(...assets.map(assetCard));
    if (!assets.length) grid.append(el('div', { class: 'empty' }, el('div', { class: 'empty-icon' }, '📁'), el('p', {}, '아직 만든 것이 없어요'), el('p', { class: 'hint' }, '이미지와 영상은 이 브라우저 안(IndexedDB)에만 저장됩니다')));
  }
  bus.on('assets:changed', render);
  render();
}
