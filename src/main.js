// Smoothie Studio 진입점
import { $, $$, bus } from './lib/util.js';
import { pickGpuAdapter } from './engines/gpu.js';
import { state, loadState } from './state.js';
import { stage } from './ui/stage.js';
import { initImageTab } from './ui/image-tab.js';
import { initVideoTab } from './ui/video-tab.js';
import { initAiTab } from './ui/ai-tab.js';
import { initCharacterTab } from './ui/character-tab.js';
import { initSceneTab } from './ui/scene-tab.js';
import { initScriptTab } from './ui/script-tab.js';
import { initGalleryTab } from './ui/gallery-tab.js';
import { ensureIsolation } from './lib/isolation.js';

export const VERSION = '0.20.0';
const TABS = ['image', 'character', 'script', 'video', 'ai', 'scene', 'gallery'];

// 여러 스레드로 돌 수 있게 교차 출처 격리를 켠다. 처음 한 번 새로 고칠 때는 앱을 그리지 않고 기다린다.
const isolation = await ensureIsolation();
if (isolation === 'reloading') await new Promise(() => {});

loadState();

initImageTab($('#tab-image'));
const video = initVideoTab($('#tab-video'));
const ai = initAiTab($('#tab-ai'));
const character = initCharacterTab($('#tab-character'));
const scene = initSceneTab($('#tab-scene'));
const script = initScriptTab($('#tab-script'));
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
  if (name === 'ai') ai.autoConnect();
  if (name === 'character') character.shown();
  if (name === 'script') script.shown();
  if (location.hash !== `#${name}`) history.replaceState(null, '', `#${name}`);
  bus.emit('tab:shown', name);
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

// 실제로 쓸 수 있는 GPU가 있는지 알려 준다 (AI 깊이·확대가 GPU로 도는지 CPU로 도는지가 여기서 갈린다)
$('#sys-status').textContent = 'GPU 확인 중…';
pickGpuAdapter().then((adapter) => {
  $('#sys-status').textContent = adapter ? 'GPU 가속 사용 가능' : 'GPU 가속 없음 · CPU로 동작';
  $('#sys-status').title = adapter ? 'AI 기능이 그래픽 카드(WebGPU)로 빠르게 돕니다' : '이 브라우저·기기에서는 AI 기능이 CPU로 돌아 조금 느립니다';
  $('#sys-status').classList.toggle('chip-ok', !!adapter);
});
$('#app-version').textContent = `v${VERSION}`;

showTab(location.hash.slice(1) || 'image');

// 디버깅·자동 테스트용
window.__smoothie = { stage, state, bus, VERSION, isolation };
