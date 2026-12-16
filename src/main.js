// Smoothie Studio 진입점
import { $, $$, bus, hasWebGPU } from './lib/util.js';
import { state, loadState } from './state.js';
import { stage } from './ui/stage.js';
import { initImageTab } from './ui/image-tab.js';
import { initVideoTab } from './ui/video-tab.js';
import { initSceneTab } from './ui/scene-tab.js';
import { initGalleryTab } from './ui/gallery-tab.js';

export const VERSION = '0.1.0';
const TABS = ['image', 'video', 'scene', 'gallery'];

loadState();

initImageTab($('#tab-image'));
const video = initVideoTab($('#tab-video'));
const scene = initSceneTab($('#tab-scene'));
initGalleryTab($('#tab-gallery'));

function showTab(name) {
  if (!TABS.includes(name)) name = 'image';
  for (const b of $$('.tabs button')) {
    const on = b.dataset.tab === name;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  }
  for (const s of $$('.tab')) s.classList.toggle('active', s.id === `tab-${name}`);
  if (name === 'video') stage.mount(video.stageHost, 'draft');
  else if (name === 'scene') stage.mount(scene.stageHost, 'scene');
  else stage.pause();
  if (location.hash !== `#${name}`) history.replaceState(null, '', `#${name}`);
}

for (const b of $$('.tabs button')) b.addEventListener('click', () => showTab(b.dataset.tab));
bus.on('tab:show', showTab);
window.addEventListener('hashchange', () => showTab(location.hash.slice(1)));

// 스페이스바로 재생/일시정지
document.addEventListener('keydown', (e) => {
  if (e.code !== 'Space' || /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(e.target.tagName)) return;
  if ($('#tab-video').classList.contains('active') || $('#tab-scene').classList.contains('active')) {
    e.preventDefault();
    stage.toggle();
  }
});

$('#sys-status').textContent = hasWebGPU() ? 'WebGPU 사용 가능' : 'WebGPU 미지원 (클라우드 엔진 사용)';
$('#sys-status').classList.toggle('chip-ok', hasWebGPU());
$('#app-version').textContent = `v${VERSION}`;

showTab(location.hash.slice(1) || 'image');

// 디버깅·자동 테스트용
window.__smoothie = { stage, state, bus, VERSION };
