// 씬빌더 탭: 여러 샷을 이어 붙여 한 편의 영상으로 만든다.
import { el, bus, toast, fmtTime, clamp, downloadBlob } from '../lib/util.js';
import { CAMERA_BY_ID } from '../video/camera.js';
import { TRANSITIONS, CLIP_MIN, layout, cloneShot, newShot, fitClip, newCaption, anchorOf } from '../video/timeline.js';
import { CAPTION_SIZES, CAPTION_POSITIONS, CAPTION_LOOKS, CAPTION_DEFAULT, placeCaptions, toSrt } from '../video/captions.js';
import { state, touchShots, touchDraft, touchAudio, touchCaptions } from '../state.js';
import { thumbUrlById, getAsset } from '../lib/assets.js';
import { audioOf } from '../video/audio.js';
import { stage } from './stage.js';
import { outputControls } from './video-tab.js';
import { pickVideo, pickAudio, addClipToScene, addTrackToScene, addNarrationAsset } from './cards.js';
import { generateImage, sizeIdForAspect } from './image-tab.js';
import { narrate, narrationProblem, ttsModelCached, TTS_VOICES, TTS_SPEEDS, TTS_LANGS, TTS_MAX_CHARS, TTS_MODEL_MB, TTS_LICENSE_URL } from '../engines/tts.js';

const TTS_KEY = 'smoothie:tts:v1'; // 마지막에 고른 목소리·빠르기·말
const loadTtsPrefs = () => { try { return JSON.parse(localStorage.getItem(TTS_KEY)) || {}; } catch { return {}; } };

const round2 = (n) => Math.round(n * 100) / 100;
/** 그림 샷 하나의 가장 긴 길이(초). 대본으로 만든 샷은 대사 길이만큼 길어질 수 있다 */
export const SHOT_MAX = 60;

export function initSceneTab(root) {
  const stageHost = el('div', { class: 'stage-host', id: 'scene-stage-host' });
  const strip = el('div', { class: 'shot-strip', id: 'shot-strip' });
  const summary = el('span', { class: 'hint', id: 'scene-summary' });
  const exportBtn = el('button', { class: 'btn btn-primary', id: 'scene-export', onclick: () => stage.exportVideo() }, '⬇ 전체 영상 내보내기');
  const extendBtn = el('button', { class: 'btn btn-accent', id: 'scene-extend', title: '마지막 장면의 끝 프레임에서 이어지는 새 샷을 추가합니다', onclick: extend }, '⏩ 이어가기 (Extend)');
  const clipBtn = el('button', {
    class: 'btn', id: 'scene-add-clip', title: '갤러리의 영상(AI 영상, 올린 영상)을 맨 뒤에 넣습니다',
    onclick: async () => {
      const id = await pickVideo('씬빌더에 넣을 영상 선택');
      const asset = id && (await getAsset(id));
      if (asset) addClipToScene(asset, { quiet: true }).catch((e) => toast(e.message, 'error', 7000));
    },
  }, '＋ 영상 클립 넣기');
  const clearBtn = el('button', {
    class: 'btn',
    onclick: () => {
      if (!state.shots.length || !confirm('씬빌더의 모든 샷을 지울까요? (갤러리의 이미지는 그대로 남습니다)')) return;
      state.shots = [];
      touchShots();
    },
  }, '모두 지우기');

  // 소리 칸: 영상 위에 얹는 음악·목소리
  const audioList = el('div', { class: 'audio-list', id: 'audio-list' });
  const audioBtn = el('button', {
    class: 'btn', id: 'scene-add-audio', title: '갤러리의 소리 파일(음악·목소리)을 영상 위에 얹습니다',
    onclick: async () => {
      const id = await pickAudio('씬빌더에 얹을 소리 선택');
      const asset = id && (await getAsset(id));
      if (asset) addTrackToScene(asset, { quiet: true });
    },
  }, '＋ 소리 얹기');
  // 내레이션: 글을 적으면 브라우저 안에서 목소리로 바꿔 소리 칸에 얹는다
  const prefs = loadTtsPrefs();
  const options = (list, picked) => list.map((o) => el('option', { value: o.id, selected: String(o.id) === String(picked) }, o.label));
  const ttsText = el('textarea', { id: 'tts-text', rows: 3, maxlength: TTS_MAX_CHARS, placeholder: '읽어 줄 글을 적으세요. 예: 어느 날, 몽이와 달이는 마트에 갔어요.', 'aria-label': '내레이션으로 읽을 글' });
  const ttsVoice = el('select', { id: 'tts-voice', 'aria-label': '목소리' }, ...options(TTS_VOICES, prefs.voice || 'F1'));
  const ttsSpeed = el('select', { id: 'tts-speed', 'aria-label': '빠르기' }, ...options(TTS_SPEEDS, prefs.speed || 1.05));
  const ttsLang = el('select', { id: 'tts-lang', 'aria-label': '말(언어)', title: '자동이면 글에 쓰인 글자를 보고 고릅니다' }, ...options(TTS_LANGS, prefs.lang || 'auto'));
  const ttsStatus = el('p', { class: 'hint tts-status', id: 'tts-status', role: 'status' });
  let ttsAbort = null;
  const ttsCancel = el('button', { class: 'btn', id: 'tts-cancel', type: 'button', hidden: true, onclick: () => ttsAbort?.abort() }, '취소');
  const ttsMake = el('button', { class: 'btn btn-accent', id: 'tts-make', type: 'button', onclick: makeNarration }, '🗣 목소리 만들기');
  const ttsForm = el(
    'div',
    { class: 'tts-form', id: 'tts-form', hidden: true },
    ttsText,
    el('div', { class: 'tts-row' },
      el('label', { class: 'mini-field' }, el('span', {}, '목소리'), ttsVoice),
      el('label', { class: 'mini-field' }, el('span', {}, '빠르기'), ttsSpeed),
      el('label', { class: 'mini-field' }, el('span', {}, '말'), ttsLang),
      el('span', { class: 'spacer' }), ttsCancel, ttsMake),
    ttsStatus,
    el('p', { class: 'hint tts-note' },
      `처음 한 번 목소리 모델(약 ${TTS_MODEL_MB}MB)을 내려받습니다. 글은 어디로도 보내지 않고 이 브라우저 안에서 목소리로 바꿉니다(CPU로 계산해서 말소리 길이만큼, 또는 그보다 조금 더 걸려요). 만든 목소리는 지금 미리보기가 멈춰 있는 자리에 얹히고 갤러리에도 들어갑니다. `,
      '목소리 모델 Supertonic 3은 쓰임에 조건이 있습니다(OpenRAIL-M): 다른 사람을 흉내 내거나 속이는 데 쓰면 안 되고, 기계가 만든 목소리라는 것을 숨기면 안 됩니다. ',
      el('a', { href: TTS_LICENSE_URL, target: '_blank', rel: 'noopener' }, '조건 전문 보기'))
  );
  const ttsBtn = el('button', {
    class: 'btn', id: 'scene-tts-open', 'aria-expanded': 'false', title: '글을 적으면 목소리로 읽어 소리 파일로 만듭니다 (한국어·영어·일본어)',
    onclick: () => {
      ttsForm.hidden = !ttsForm.hidden;
      ttsBtn.setAttribute('aria-expanded', String(!ttsForm.hidden));
      if (!ttsForm.hidden) ttsText.focus();
    },
  }, '🗣 내레이션 만들기');

  async function makeNarration() {
    if (ttsAbort) return;
    const text = ttsText.value;
    const opts = { voice: ttsVoice.value, speed: Number(ttsSpeed.value), lang: ttsLang.value };
    try { localStorage.setItem(TTS_KEY, JSON.stringify(opts)); } catch { /* 저장을 못 해도 만드는 데는 지장 없다 */ }
    ttsAbort = new AbortController();
    ttsMake.disabled = true;
    try {
      const problem = narrationProblem(text);
      if (problem) throw new Error(problem);
      if (!(await ttsModelCached()) && !confirm(`목소리 모델(약 ${TTS_MODEL_MB}MB)을 처음 한 번 내려받습니다. 계속할까요?`)) return;
      ttsCancel.hidden = false;
      ttsStatus.textContent = '준비하는 중…';
      const res = await narrate({ text, ...opts, signal: ttsAbort.signal, onStatus: (msg) => { ttsStatus.textContent = msg; } });
      const asset = await addNarrationAsset(res, text);
      // 지금 미리보기가 멈춰 있는 자리에 얹는다 (영상 끝이거나 씬빌더 화면이 아니면 맨 앞)
      const { total } = layout(state.shots);
      const now = stage.mode === 'scene' ? stage.time : 0;
      const at = now > 0 && now < total - 0.05 ? Math.round(now * 10) / 10 : 0;
      addTrackToScene(asset, { quiet: true, start: at, volume: 1 });
      ttsStatus.textContent = '';
      toast(`내레이션(${fmtTime(res.seconds)})을 만들어 ${fmtTime(at)} 자리에 얹었습니다. 갤러리에도 넣어 두었어요.`, 'ok', 6000);
    } catch (e) {
      ttsStatus.textContent = e.name === 'AbortError' ? '' : e.message;
      toast(e.message, e.name === 'AbortError' ? 'info' : 'error', 7000);
    } finally {
      ttsAbort = null;
      ttsMake.disabled = false;
      ttsCancel.hidden = true;
    }
  }

  const audioPanel = el(
    'section',
    { class: 'audio-panel', id: 'scene-audio', 'aria-label': '소리' },
    el('div', { class: 'audio-head' }, el('h3', {}, '🎵 소리'),
      el('span', { class: 'hint' }, '음악·목소리 파일을 영상 위에 얹습니다. 영상 클립에 든 소리와 함께 섞여 내보내지고, 영상이 끝나면 소리도 함께 끝납니다.'),
      el('span', { class: 'spacer' }), ttsBtn, audioBtn),
    ttsForm,
    audioList
  );

  // 자막 칸: 영상 위에 그리는 글자. 미리보기에 바로 보이고 내보낸 영상에 함께 찍힌다
  const capList = el('div', { class: 'audio-list cap-list', id: 'caption-list' });
  const pick = (id, label, list, key) => {
    const sel = el('select', { id, 'aria-label': label, onchange: () => { state.captions[key] = sel.value; touchCaptions(); } }, list.map((o) => el('option', { value: o.id }, o.name)));
    return sel;
  };
  const capOn = el('input', { type: 'checkbox', id: 'caption-on', onchange: () => { state.captions.on = capOn.checked; touchCaptions(); } });
  const capSize = pick('caption-size', '자막 크기', CAPTION_SIZES, 'size');
  const capPos = pick('caption-pos', '자막 자리', CAPTION_POSITIONS, 'pos');
  const capLook = pick('caption-look', '자막 모양', CAPTION_LOOKS, 'look');
  const placedCaptions = () => placeCaptions(state.captions.items, layout(state.shots).items);
  const capAdd = el('button', {
    class: 'btn', id: 'caption-add', title: '지금 미리보기가 멈춰 있는 자리에 자막을 한 줄 넣습니다',
    onclick: () => {
      const { total } = layout(state.shots);
      if (!state.shots.length) return toast('자막은 영상 위에 얹습니다. 먼저 샷을 하나 이상 넣어 주세요', 'warn');
      const at = stage.mode === 'scene' ? Math.min(stage.time, Math.max(0, total - 0.5)) : 0;
      const cap = newCaption('', round2(at), round2(Math.min(total, at + CAPTION_DEFAULT)));
      state.captions.items.push(cap);
      touchCaptions();
      capList.querySelector(`[data-id="${cap.id}"] [data-field="text"]`)?.focus();
    },
  }, '＋ 자막 추가');
  const capSrt = el('button', {
    class: 'btn', id: 'caption-srt', title: '자막을 따로 올릴 수 있는 파일(SRT)로 받습니다. 유튜브 등에 자막으로 올릴 때 씁니다',
    onclick: () => {
      const srt = toSrt(placedCaptions());
      if (!srt) return toast('받을 자막이 없습니다', 'warn');
      downloadBlob(new Blob([srt], { type: 'text/plain;charset=utf-8' }), 'smoothie-captions.srt');
    },
  }, '자막 파일(.srt)');
  const capClear = el('button', {
    class: 'btn', id: 'caption-clear',
    onclick: () => {
      if (!state.captions.items.length || !confirm('자막을 모두 지울까요?')) return;
      state.captions.items.length = 0;
      touchCaptions();
    },
  }, '모두 지우기');
  const capPanel = el(
    'section',
    { class: 'audio-panel', id: 'scene-captions', 'aria-label': '자막' },
    el('div', { class: 'audio-head' }, el('h3', {}, '💬 자막'),
      el('span', { class: 'hint' }, '영상 위에 글자를 얹습니다. 미리보기에 바로 보이고, 내보낸 영상에 그대로 찍힙니다.'),
      el('span', { class: 'spacer' }), capAdd, capSrt, capClear),
    el('div', { class: 'tts-row cap-style' },
      el('label', { class: 'check-field', title: '끄면 자막을 지우지 않고 화면과 내보낸 영상에서만 숨깁니다' }, capOn, el('span', {}, '자막 보이기')),
      el('label', { class: 'mini-field' }, el('span', {}, '크기'), capSize),
      el('label', { class: 'mini-field' }, el('span', {}, '자리'), capPos),
      el('label', { class: 'mini-field' }, el('span', {}, '모양'), capLook)),
    capList
  );

  function renderCaptions() {
    const c = state.captions;
    capOn.checked = !!c.on;
    capSize.value = c.size;
    capPos.value = c.pos;
    capLook.value = c.look;
    const { items, total } = layout(state.shots);
    if (!c.items.length) {
      capList.replaceChildren(el('p', { class: 'hint audio-empty' }, '아직 자막이 없어요. 「＋ 자막 추가」로 한 줄씩 넣거나, 「대본」 탭에서 대본을 넣으면 대사마다 자막이 저절로 깔립니다.'));
      return;
    }
    capList.replaceChildren(...placeCaptions(c.items, items).map((p, i) => {
      const cap = p.cap;
      const base = p.start - cap.start; // 샷에 묶인 자막이면 그 샷의 시작, 아니면 0
      const shotNo = cap.shot ? items.findIndex((it) => it.shot.id === cap.shot) + 1 : 0;
      const text = el('input', {
        type: 'text', value: cap.text, maxlength: 200, placeholder: '자막 글을 적으세요', 'aria-label': `자막 ${i + 1} 글`, dataset: { field: 'text' },
        onchange: () => { cap.text = text.value; touchCaptions(); },
      });
      const start = el('input', {
        type: 'number', min: 0, step: 0.1, value: round2(p.start), 'aria-label': `자막 ${i + 1} 시작(초)`, dataset: { field: 'start' },
        onchange: () => {
          const len = cap.end - cap.start; // 시작을 옮기면 길이는 그대로 두고 통째로 옮긴다
          cap.start = Math.max(0, (Number(start.value) || 0) - base);
          cap.end = cap.start + len;
          touchCaptions();
        },
      });
      const end = el('input', {
        type: 'number', min: 0, step: 0.1, value: round2(p.end), 'aria-label': `자막 ${i + 1} 끝(초)`, dataset: { field: 'end' },
        onchange: () => { cap.end = Math.max(cap.start + 0.2, (Number(end.value) || 0) - base); touchCaptions(); },
      });
      return el(
        'div',
        { class: 'audio-row cap-row', dataset: { id: cap.id, shot: cap.shot || '' } },
        el('button', { class: 'btn btn-small', title: '이 자막이 나오는 자리로 이동', 'aria-label': `자막 ${i + 1} 자리로 이동`, dataset: { act: 'jump' }, onclick: () => stage.seek(p.start + 0.15) }, fmtTime(p.start)),
        text,
        shotNo ? el('span', { class: 'chip chip-muted anchor-chip', title: '이 자막은 이 샷에 묶여 있어, 샷을 옮기면 함께 따라가고 샷을 지우면 함께 지워집니다' }, `샷 ${shotNo}`) : null,
        el('label', { class: 'mini-field' }, el('span', {}, '시작'), start),
        el('label', { class: 'mini-field' }, el('span', {}, '끝'), end),
        total > 0 && p.start >= total - 0.01 ? el('span', { class: 'hint audio-late' }, '영상이 끝난 뒤라 보이지 않아요') : null,
        el('button', { class: 'btn btn-small', title: '이 자막 지우기', 'aria-label': '자막 지우기', dataset: { act: 'remove' }, onclick: () => { c.items.splice(c.items.indexOf(cap), 1); touchCaptions(); } }, '🗑')
      );
    }));
  }

  root.append(
    el(
      'section',
      { class: 'content content-full' },
      el('div', { class: 'content-head' }, el('h2', {}, '씬빌더'), summary),
      stageHost,
      el('div', { class: 'action-bar' }, outputControls(), el('div', { class: 'row actions' }, clearBtn, clipBtn, extendBtn, exportBtn)),
      strip,
      audioPanel,
      capPanel
    )
  );

  async function extend() {
    if (!state.shots.length) return toast('먼저 샷을 하나 이상 추가해 주세요', 'warn');
    extendBtn.disabled = true;
    try {
      const total = layout(state.shots).total;
      const asset = await stage.snapshotToGallery({ withFx: false, time: Math.max(0, total - 1 / 60), meta: { note: 'extend' } });
      const last = state.shots.at(-1);
      // 영상 클립 뒤에 이으면 카메라·깊이 값이 없으므로 기본값(천천히 다가가기)으로 시작한다
      state.shots.push(last.kind === 'clip'
        ? newShot({ srcA: asset.id, fx: [...last.fx], fxAmount: last.fxAmount, transition: 'cut' })
        : newShot({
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

  // 장면 그림 다시 그리기: 샷은 그대로 두고 그림만 바꾼다 → 샷에 묶인 목소리·자막·길이·카메라가 남는다
  const redraw = { id: null, text: '', style: 'none', busy: false, status: '', abort: null };
  const REDRAW_HINT = '설명을 고쳐도 됩니다. 목소리·자막·길이는 그대로 둡니다.';

  async function runRedraw(shotId) {
    const text = redraw.text.trim();
    if (!text) return toast('그림 설명을 적어 주세요', 'warn');
    redraw.busy = true;
    redraw.abort = new AbortController();
    redraw.status = '그리는 중…';
    await render();
    try {
      const image = await generateImage({
        prompt: text, styleId: redraw.style, sizeId: sizeIdForAspect(state.output.aspect), signal: redraw.abort.signal,
        onStatus: (m) => { redraw.status = m; const p = strip.querySelector('.shot-redraw .hint'); if (p) p.textContent = m; },
        meta: { note: '장면 다시 그리기' },
      });
      const target = state.shots.find((x) => x.id === shotId);
      if (target) {
        target.srcA = image.id;
        toast('장면 그림을 바꿨습니다. 앞 그림은 갤러리에 남아 있습니다', 'ok');
      } else {
        toast('그리는 동안 그 샷이 지워졌습니다. 새 그림은 갤러리에 있습니다', 'warn');
      }
      redraw.id = null;
      redraw.status = '';
    } catch (e) {
      redraw.status = e.name === 'AbortError' ? '멈췄습니다.' : `그리지 못했습니다: ${e.message}`;
      if (e.name !== 'AbortError') toast(redraw.status, 'error');
    } finally {
      redraw.busy = false;
      redraw.abort = null;
      touchShots();
    }
  }

  function redrawPanel(shot) {
    const box = el('textarea', { rows: 3, 'aria-label': '그림 설명', disabled: redraw.busy, oninput: () => { redraw.text = box.value; } });
    box.value = redraw.text;
    return el('div', { class: 'shot-redraw' },
      box,
      el('div', { class: 'row tight' },
        el('button', { class: 'btn btn-small btn-accent', dataset: { act: 'redraw-go' }, disabled: redraw.busy, onclick: () => runRedraw(shot.id) }, '다시 그리기'),
        el('button', {
          class: 'btn btn-small', dataset: { act: 'redraw-close' },
          onclick: () => { if (redraw.busy) redraw.abort?.abort(); else { redraw.id = null; redraw.status = ''; render(); } },
        }, redraw.busy ? '멈추기' : '닫기')),
      el('p', { class: 'hint', 'aria-live': 'polite' }, redraw.status || REDRAW_HINT));
  }

  async function render() {
    const { items, total } = layout(state.shots);
    summary.textContent = state.shots.length ? `총 ${state.shots.length}샷 · ${fmtTime(total)}` : '';
    if (!state.shots.length) {
      strip.replaceChildren(
        el('div', { class: 'empty' }, el('div', { class: 'empty-icon' }, '🎞'), el('p', {}, '아직 샷이 없어요'), el('p', { class: 'hint' }, '「영상」 탭에서 샷을 만들고 「씬빌더에 추가」를 누르거나, 위의 「＋ 영상 클립 넣기」로 AI 영상·올린 영상을 넣으면 여기에 쌓입니다'),
          el('button', { class: 'btn btn-accent', onclick: () => bus.emit('tab:show', 'video') }, '영상 탭으로 가기'))
      );
      return;
    }
    const cards = await Promise.all(
      items.map(async ({ shot, start }, i) => {
        const url = await thumbUrlById(shot.srcA);
        const isClip = shot.kind === 'clip';
        // 프롬프트로 만든 그림이면 그 설명을 불러와 「다시 그리기」를 내놓는다 (올린 사진·영상 클립·시작·끝 프레임 샷은 해당 없음)
        const made = !isClip && shot.mode !== 'morph' ? (await getAsset(shot.srcA))?.meta : null;
        const canRedraw = !!(made?.prompt && made.source === 'generated');
        const names = isClip ? '영상 클립' : shot.cameras.map((c) => CAMERA_BY_ID[c]?.name).filter(Boolean).join(' + ') || '고정';
        // 클립은 영상 길이 안에서만 늘이고 줄일 수 있다: 앞을 잘라 내고(clipStart), 남은 것 중 얼마를 쓸지(duration) 정한다
        const dur = isClip
          ? el('input', {
            type: 'number', min: CLIP_MIN, max: round2(shot.clipLength - shot.clipStart), step: 0.1, value: round2(shot.duration), 'aria-label': `샷 ${i + 1} 길이(초)`, dataset: { field: 'duration' },
            onchange: () => { shot.duration = Number(dur.value) || shot.clipLength; fitClip(shot); touchShots(); },
          })
          : el('input', {
            type: 'number', min: 1, max: SHOT_MAX, step: 0.5, value: round2(shot.duration), 'aria-label': `샷 ${i + 1} 길이(초)`, dataset: { field: 'duration' },
            onchange: () => { shot.duration = Math.min(SHOT_MAX, Math.max(1, Number(dur.value) || 4)); touchShots(); },
          });
        const cut = isClip && el('input', {
          type: 'number', min: 0, max: round2(shot.clipLength - CLIP_MIN), step: 0.1, value: round2(shot.clipStart), 'aria-label': `샷 ${i + 1} 앞에서 자르기(초)`, dataset: { field: 'clipStart' },
          title: `영상 전체 ${round2(shot.clipLength)}초 가운데 앞에서 이만큼을 잘라 냅니다`,
          onchange: () => {
            const end = shot.clipStart + shot.duration; // 끝나는 지점은 그대로 두고 앞만 자른다
            shot.clipStart = Number(cut.value) || 0;
            shot.duration = end - shot.clipStart;
            fitClip(shot);
            touchShots();
          },
        });
        // 클립에 소리가 들어 있으면(풀어 봐야 안다) 크기를 정하는 칸을 보여 준다
        const vol = isClip && el('input', {
          type: 'number', min: 0, max: 150, step: 5, value: Math.round((shot.volume ?? 1) * 100), 'aria-label': `샷 ${i + 1} 소리 크기(%)`, dataset: { field: 'volume' },
          title: '이 영상에 든 소리의 크기입니다. 0이면 끕니다',
          onchange: () => { shot.volume = clamp((Number(vol.value) || 0) / 100, 0, 1.5); touchShots(); },
        });
        const volRow = vol && el('div', { class: 'row tight', hidden: true, dataset: { role: 'clip-volume' } }, el('label', { class: 'mini-field' }, el('span', {}, '🔊 소리(%)'), vol));
        if (volRow) audioOf(shot.srcA).then((buf) => { volRow.hidden = !buf; });
        const trans = el('select', { 'aria-label': `샷 ${i + 1} 전환 효과`, onchange: () => { shot.transition = trans.value; touchShots(); } }, TRANSITIONS.map((t) => el('option', { value: t.id }, t.name)));
        trans.value = shot.transition;
        return el(
          'article',
          { class: 'shot-card' + (isClip ? ' shot-clip' : ''), dataset: { index: i, kind: shot.kind || 'image' } },
          i > 0 ? el('label', { class: 'shot-trans' }, el('span', {}, '전환'), trans) : el('div', { class: 'shot-trans shot-trans-first' }, '시작'),
          el('button', { class: 'shot-thumb', title: '이 샷으로 이동', onclick: () => stage.seek(start + 0.001) },
            url ? el('img', { src: url, alt: `샷 ${i + 1}` }) : el('span', { class: 'slot-ph' }, '이미지 없음'),
            el('span', { class: 'shot-no' }, `${i + 1}`),
            isClip ? el('span', { class: 'shot-tag' }, '🎞 영상') : shot.mode === 'morph' ? el('span', { class: 'shot-tag' }, '시작·끝') : null
          ),
          el('p', { class: 'shot-name', title: names }, names),
          el('div', { class: 'row tight' }, el('label', { class: 'mini-field' }, el('span', {}, '초'), dur)),
          cut ? el('div', { class: 'row tight' }, el('label', { class: 'mini-field' }, el('span', {}, '앞 자르기(초)'), cut)) : null,
          volRow || null,
          el('div', { class: 'row tight shot-btns' },
            el('button', { class: 'btn btn-small', title: '앞으로', 'aria-label': '앞으로 이동', disabled: i === 0, onclick: () => move(i, -1) }, '◀'),
            el('button', { class: 'btn btn-small', title: '뒤로', 'aria-label': '뒤로 이동', disabled: i === items.length - 1, onclick: () => move(i, 1) }, '▶'),
            el('button', { class: 'btn btn-small', title: '복제', onclick: () => { state.shots.splice(i + 1, 0, cloneShot(shot)); touchShots(); } }, '복제'),
            isClip ? null : el('button', {
              class: 'btn btn-small', title: '영상 탭에서 편집',
              onclick: () => { state.draft = cloneShot(shot); state.editingId = shot.id; touchDraft(); bus.emit('tab:show', 'video'); },
            }, '편집'),
            canRedraw ? el('button', {
              class: 'btn btn-small', dataset: { act: 'redraw' }, disabled: redraw.busy,
              title: '이 장면의 그림만 다시 그립니다. 목소리·자막·길이는 그대로 둡니다', 'aria-label': '그림 다시 그리기',
              onclick: () => { Object.assign(redraw, { id: redraw.id === shot.id ? null : shot.id, text: made.prompt, style: made.style || 'none', status: '' }); render(); },
            }, '🎲 다시 그리기') : null,
            el('button', { class: 'btn btn-small', title: '삭제', 'aria-label': '삭제', onclick: () => { state.shots.splice(i, 1); touchShots(); } }, '🗑')
          ),
          canRedraw && redraw.id === shot.id ? redrawPanel(shot) : null
        );
      })
    );
    strip.replaceChildren(...cards);
  }

  /** 소리 칸: 얹은 소리마다 시작 시각·크기·반복을 정한다 */
  async function renderAudio() {
    const tracks = state.audio.tracks;
    const { items, total } = layout(state.shots);
    if (!tracks.length) {
      audioList.replaceChildren(el('p', { class: 'hint audio-empty' }, '아직 얹은 소리가 없어요. 「＋ 소리 얹기」로 가지고 있는 음악이나 목소리 파일(MP3·WAV 등)을 넣거나, 「🗣 내레이션 만들기」로 글을 목소리로 바꿔 보세요.'));
      return;
    }
    const rows = await Promise.all(tracks.map(async (t, i) => {
      const asset = await getAsset(t.asset).catch(() => null);
      const remove = el('button', { class: 'btn btn-small', title: '이 소리를 씬빌더에서 빼기 (갤러리에는 남습니다)', 'aria-label': '소리 빼기', dataset: { act: 'remove' }, onclick: () => { state.audio.tracks.splice(i, 1); touchAudio(); } }, '🗑');
      if (!asset) return el('div', { class: 'audio-row audio-missing', dataset: { index: i } }, el('span', { class: 'audio-name' }, '갤러리에서 지워진 소리 파일'), el('span', { class: 'spacer' }), remove);
      const m = asset.meta || {};
      const base = anchorOf(t, items) ?? 0; // 샷에 묶인 소리는 그 샷의 시작을 더해 보여 준다
      const shotNo = t.shot ? items.findIndex((it) => it.shot.id === t.shot) + 1 : 0;
      const start = el('input', {
        type: 'number', min: 0, step: 0.1, value: round2(base + t.start), 'aria-label': `소리 ${i + 1} 시작 시각(초)`, dataset: { field: 'start' }, title: '영상의 몇 초부터 이 소리가 날지',
        onchange: () => { t.start = Math.max(0, (Number(start.value) || 0) - base); touchAudio(); },
      });
      const volume = el('input', {
        type: 'number', min: 0, max: 150, step: 5, value: Math.round(t.volume * 100), 'aria-label': `소리 ${i + 1} 크기(%)`, dataset: { field: 'volume' },
        onchange: () => { t.volume = clamp((Number(volume.value) || 0) / 100, 0, 1.5); touchAudio(); },
      });
      const loop = el('input', { type: 'checkbox', checked: !!t.loop, dataset: { field: 'loop' }, onchange: () => { t.loop = loop.checked; touchAudio(); } });
      const late = total > 0 && base + t.start >= total - 0.01;
      return el(
        'div',
        { class: 'audio-row', dataset: { index: i, id: t.asset, shot: t.shot || '' } },
        el('span', { class: 'audio-name', title: m.name || '' }, `♪ ${m.name || '소리'} · ${fmtTime(m.duration || 0)}`),
        shotNo ? el('span', { class: 'chip chip-muted anchor-chip', title: '이 소리는 이 샷에 묶여 있어, 샷을 옮기면 함께 따라가고 샷을 지우면 함께 지워집니다' }, `샷 ${shotNo}`) : null,
        el('label', { class: 'mini-field' }, el('span', {}, '시작(초)'), start),
        el('label', { class: 'mini-field' }, el('span', {}, '크기(%)'), volume),
        el('label', { class: 'check-field', title: '소리가 영상보다 짧으면 영상이 끝날 때까지 되풀이합니다' }, loop, el('span', {}, '반복')),
        late ? el('span', { class: 'hint audio-late' }, '영상이 끝난 뒤라 들리지 않아요') : null,
        el('span', { class: 'spacer' }),
        remove
      );
    }));
    audioList.replaceChildren(...rows);
  }

  bus.on('shots:changed', render);
  bus.on('assets:changed', render);
  bus.on('shots:changed', renderAudio);
  bus.on('audio:changed', renderAudio);
  bus.on('assets:changed', renderAudio);
  renderAudio();
  bus.on('shots:changed', renderCaptions);
  bus.on('captions:changed', renderCaptions);
  renderCaptions();
  bus.on('stage:time', ({ shotIndex }) => {
    if (stage.mode !== 'scene') return;
    for (const c of strip.querySelectorAll('.shot-card')) c.classList.toggle('current', Number(c.dataset.index) === shotIndex);
    const now = stage.captionAt()?.cap.id;
    for (const r of capList.querySelectorAll('.cap-row')) r.classList.toggle('current', r.dataset.id === now);
  });
  render();

  return { stageHost };
}
