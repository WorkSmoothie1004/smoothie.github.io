// 씬빌더 탭: 여러 샷을 이어 붙여 한 편의 영상으로 만든다.
import { el, bus, toast, fmtTime } from '../lib/util.js';
import { CAMERA_BY_ID } from '../video/camera.js';
import { TRANSITIONS, layout, cloneShot, newShot } from '../video/timeline.js';
import { state, touchShots, touchDraft } from '../state.js';
import { thumbUrlById } from '../lib/assets.js';
import { stage } from './stage.js';
import { outputControls } from './video-tab.js';

export function initSceneTab(root) {
  const stageHost = el('div', { class: 'stage-host', id: 'scene-stage-host' });
  const strip = el('div', { class: 'shot-strip', id: 'shot-strip' });
  const summary = el('span', { class: 'hint', id: 'scene-summary' });
  const exportBtn = el('button', { class: 'btn btn-primary', id: 'scene-export', onclick: () => stage.exportVideo() }, '⬇ 전체 영상 내보내기');
  const extendBtn = el('button', { class: 'btn btn-accent', id: 'scene-extend', title: '마지막 장면의 끝 프레임에서 이어지는 새 샷을 추가합니다', onclick: extend }, '⏩ 이어가기 (Extend)');
  const clearBtn = el('button', {
    class: 'btn',
    onclick: () => {
      if (!state.shots.length || !confirm('씬빌더의 모든 샷을 지울까요? (갤러리의 이미지는 그대로 남습니다)')) return;
      state.shots = [];
      touchShots();
    },
  }, '모두 지우기');

  root.append(
    el(
      'section',
      { class: 'content content-full' },
      el('div', { class: 'content-head' }, el('h2', {}, '씬빌더'), summary),
      stageHost,
      el('div', { class: 'action-bar' }, outputControls(), el('div', { class: 'row actions' }, clearBtn, extendBtn, exportBtn)),
      strip
    )
  );

  async function extend() {
    if (!state.shots.length) return toast('먼저 샷을 하나 이상 추가해 주세요', 'warn');
    extendBtn.disabled = true;
    try {
      const total = layout(state.shots).total;
      const asset = await stage.snapshotToGallery({ withFx: false, time: Math.max(0, total - 1 / 60), meta: { note: 'extend' } });
      const last = state.shots.at(-1);
      state.shots.push(newShot({
        srcA: asset.id, cameras: [...last.cameras], intensity: last.intensity, depthStrength: last.depthStrength,
        duration: last.duration, fx: [...last.fx], fxAmount: last.fxAmount, transition: 'cut',
      }));
      touchShots();
      toast('마지막 프레임에서 이어지는 샷을 추가했습니다', 'ok');
    } catch (e) {
      toast('이어가기 실패: ' + e.message, 'error');
    } finally {
      extendBtn.disabled = false;
    }
  }

  function move(i, dir) {
    const j = i + dir;
    if (j < 0 || j >= state.shots.length) return;
    [state.shots[i], state.shots[j]] = [state.shots[j], state.shots[i]];
    touchShots();
  }

  async function render() {
    const { items, total } = layout(state.shots);
    summary.textContent = state.shots.length ? `총 ${state.shots.length}샷 · ${fmtTime(total)}` : '';
    if (!state.shots.length) {
      strip.replaceChildren(
        el('div', { class: 'empty' }, el('div', { class: 'empty-icon' }, '🎞'), el('p', {}, '아직 샷이 없어요'), el('p', { class: 'hint' }, '「영상」 탭에서 샷을 만들고 「씬빌더에 추가」를 누르면 여기에 쌓입니다'),
          el('button', { class: 'btn btn-accent', onclick: () => bus.emit('tab:show', 'video') }, '영상 탭으로 가기'))
      );
      return;
    }
    const cards = await Promise.all(
      items.map(async ({ shot, start }, i) => {
        const url = await thumbUrlById(shot.srcA);
        const names = shot.cameras.map((c) => CAMERA_BY_ID[c]?.name).filter(Boolean).join(' + ') || '고정';
        const dur = el('input', {
          type: 'number', min: 1, max: 12, step: 0.5, value: shot.duration, 'aria-label': `샷 ${i + 1} 길이(초)`,
          onchange: () => { shot.duration = Math.min(12, Math.max(1, Number(dur.value) || 4)); touchShots(); },
        });
        const trans = el('select', { 'aria-label': `샷 ${i + 1} 전환 효과`, onchange: () => { shot.transition = trans.value; touchShots(); } }, TRANSITIONS.map((t) => el('option', { value: t.id }, t.name)));
        trans.value = shot.transition;
        return el(
          'article',
          { class: 'shot-card', dataset: { index: i } },
          i > 0 ? el('label', { class: 'shot-trans' }, el('span', {}, '전환'), trans) : el('div', { class: 'shot-trans shot-trans-first' }, '시작'),
          el('button', { class: 'shot-thumb', title: '이 샷으로 이동', onclick: () => stage.seek(start + 0.001) },
            url ? el('img', { src: url, alt: `샷 ${i + 1}` }) : el('span', { class: 'slot-ph' }, '이미지 없음'),
            el('span', { class: 'shot-no' }, `${i + 1}`),
            shot.mode === 'morph' ? el('span', { class: 'shot-tag' }, '시작·끝') : null
          ),
          el('p', { class: 'shot-name', title: names }, names),
          el('div', { class: 'row tight' }, el('label', { class: 'mini-field' }, el('span', {}, '초'), dur)),
          el('div', { class: 'row tight shot-btns' },
            el('button', { class: 'btn btn-small', title: '앞으로', 'aria-label': '앞으로 이동', disabled: i === 0, onclick: () => move(i, -1) }, '◀'),
            el('button', { class: 'btn btn-small', title: '뒤로', 'aria-label': '뒤로 이동', disabled: i === items.length - 1, onclick: () => move(i, 1) }, '▶'),
            el('button', { class: 'btn btn-small', title: '복제', onclick: () => { state.shots.splice(i + 1, 0, cloneShot(shot)); touchShots(); } }, '복제'),
            el('button', {
              class: 'btn btn-small', title: '영상 탭에서 편집',
              onclick: () => { state.draft = cloneShot(shot); state.editingId = shot.id; touchDraft(); bus.emit('tab:show', 'video'); },
            }, '편집'),
            el('button', { class: 'btn btn-small', title: '삭제', 'aria-label': '삭제', onclick: () => { state.shots.splice(i, 1); touchShots(); } }, '🗑')
          )
        );
      })
    );
    strip.replaceChildren(...cards);
  }

  bus.on('shots:changed', render);
  bus.on('assets:changed', render);
  bus.on('stage:time', ({ shotIndex }) => {
    if (stage.mode !== 'scene') return;
    for (const c of strip.querySelectorAll('.shot-card')) c.classList.toggle('current', Number(c.dataset.index) === shotIndex);
  });
  render();

  return { stageHost };
}
