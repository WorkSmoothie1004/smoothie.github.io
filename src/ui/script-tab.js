// 대본 탭: 대본을 넣으면 장면마다 그림을 그리고, 줄마다 캐릭터의 목소리와 자막을 만들어 씬빌더에 한 편으로 올린다.
// 장면 하나는 "그림 → 목소리"를 다 만든 뒤에 한꺼번에 씬빌더에 넣는다(중간에 멈춰도 반쪽짜리 장면이 남지 않는다).
// 목소리와 자막은 그 장면의 샷에 묶어 둔다 — 씬빌더에서 샷을 옮기거나 지우면 함께 따라간다.
import { el, bus, toast, fmtTime, clamp } from '../lib/util.js';
import { parseScript, remainingScript, estimateSeconds } from '../lib/script.js';
import { listCharacters, voiceOf, DEFAULT_SPEED } from '../lib/characters.js';
import { narrate, ttsModelCached, TTS_VOICES, TTS_SPEEDS, TTS_MODEL_MB, TTS_LICENSE_URL } from '../engines/tts.js';
import { newShot, newTrack, newCaption, layout } from '../video/timeline.js';
import { state, ASPECTS, touchShots, touchAudio, touchCaptions, touchOutput } from '../state.js';
import { thumbUrlById } from '../lib/assets.js';
import { comfyInfo, warmState, warmMessage } from '../engines/comfy.js';
import { warmImageModel } from '../engines/comfy-image.js';
import { generateImage, prepareImagePrompt, STYLES, sizeIdForAspect } from './image-tab.js';
import { addNarrationAsset } from './cards.js';
import { SHOT_MAX } from './scene-tab.js';
import { stage } from './stage.js';

const KEY = 'smoothie:script:v1'; // 적어 둔 대본과 고른 값
const LEAD = 0.3; // 장면이 시작하고 첫 말이 나오기까지(초)
const TAIL = 0.6; // 마지막 말이 끝나고 장면이 넘어가기까지(초)
const SCENE_MIN = 2.5; // 말이 짧아도 장면은 이만큼은 보여 준다
const SCENE_EMPTY = 3; // 말이 없는 장면의 길이
const GAPS = [{ id: 0.2, label: '짧게' }, { id: 0.35, label: '보통' }, { id: 0.6, label: '길게' }];
// 장면마다 번갈아 쓰는 잔잔한 카메라 (대사가 있는 장면이라 세게 움직이지 않는다)
const CAMERAS = ['dolly-in', 'pan-right', 'zoom-out', 'truck-left', 'ken-burns', 'dolly-out', 'pan-left', 'crane-up'];
// 출력 화면비에 가장 가까운 그림 크기 (image-tab.js 의 IMAGE_SIZES)
const ENGINE_NAMES = { cloud: '무료 클라우드', local: '브라우저 안 (WebGPU)', comfy: '내 PC (ComfyUI)' };
const round2 = (n) => Math.round(n * 100) / 100;
const voiceName = (id) => (TTS_VOICES.find((v) => v.id === id)?.label || id).split(' · ')[0];

function loadPrefs() {
  try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; }
}

/** 보관함의 캐릭터로 적는 법을 보여 주는 예시 대본 */
function exampleScript() {
  const [a, b] = listCharacters();
  if (a && b) {
    return [
      `# 햇살 좋은 공원 벤치에 @${a.name}와 @${b.name}가 나란히 앉아 있다`,
      `@${a.name}: 오늘 날씨 진짜 좋다!`,
      `@${b.name}: 그러게. 우리 아이스크림 먹으러 갈까?`,
      '둘은 신나게 아이스크림 가게로 달려갔어요.',
      '',
      `# 아이스크림 가게 앞에서 @${a.name}와 @${b.name}가 아이스크림을 들고 웃고 있다`,
      `@${a.name}: 역시 딸기 맛이 최고야.`,
      '(쉼 0.5)',
      `@${b.name}: (고개를 저으며) 나는 초코가 더 좋은데!`,
    ].join('\n');
  }
  if (a) {
    return [
      `# 아침 햇살이 드는 방에서 @${a.name}가 기지개를 켠다`,
      `@${a.name}: 아, 잘 잤다!`,
      `${a.name}는 오늘 소풍을 가기로 했어요.`,
      '',
      `# 꽃이 핀 들판에서 @${a.name}가 도시락을 먹고 있다`,
      `@${a.name}: 역시 밖에서 먹는 밥이 제일 맛있어.`,
    ].join('\n');
  }
  return [
    '# 해 질 무렵의 조용한 바닷가, 작은 등대가 서 있다',
    '어느 조용한 바닷가 마을에 작은 등대가 하나 있었어요.',
    '등대는 매일 밤 바다를 비추며 배들을 기다렸답니다.',
    '',
    '# 밤바다 위로 작은 배 한 척이 등대 불빛을 향해 다가온다',
    '그러던 어느 날, 길을 잃은 작은 배가 불빛을 보고 찾아왔어요.',
    '(쉼 0.5)',
    '등대는 그날 밤 가장 밝게 빛났습니다.',
  ].join('\n');
}

export function initScriptTab(root) {
  const prefs = loadPrefs();
  const ui = { ctrl: null, parsed: null, thumbs: new Map(), states: new Map(), firstNew: null };
  const options = (list, picked) => list.map((o) => el('option', { value: o.id, selected: String(o.id) === String(picked) }, o.label || o.name));

  const text = el('textarea', {
    id: 'script-text', rows: 14, spellcheck: false, 'aria-label': '대본',
    placeholder: '# 공원 벤치에 @몽이와 @달이가 앉아 있다\n@몽이: 오늘 날씨 좋다!\n@달이: 아이스크림 먹으러 갈까?\n둘은 가게로 달려갔어요.',
  });
  text.value = prefs.text || '';
  const style = el('select', { id: 'script-style', 'aria-label': '그림체' }, ...options(STYLES, prefs.style || 'none'));
  const aspect = el('select', { id: 'script-aspect', 'aria-label': '화면비', onchange: () => { state.output.aspect = aspect.value; touchOutput(); } }, ...options(ASPECTS, state.output.aspect));
  const narrator = el('select', { id: 'script-voice', 'aria-label': '내레이션 목소리' }, ...options(TTS_VOICES, prefs.voice || 'F1'));
  const speed = el('select', { id: 'script-speed', 'aria-label': '내레이션 빠르기' }, ...options(TTS_SPEEDS, prefs.speed || DEFAULT_SPEED));
  const gap = el('select', { id: 'script-gap', 'aria-label': '줄 사이 쉼' }, ...options(GAPS, prefs.gap || 0.35));
  const withCaptions = el('input', { type: 'checkbox', id: 'script-captions', checked: prefs.captions !== false });
  const startAt = el('input', { type: 'number', id: 'script-start', min: 0, step: 0.1, value: 0, 'aria-label': '얹기 시작할 시각(초)' });
  const startRow = el('div', { class: 'row tight', id: 'script-start-row', hidden: true },
    el('label', { class: 'mini-field' }, el('span', {}, '얹기 시작할 시각(초)'), startAt));
  const makeBtn = el('button', { class: 'btn btn-primary btn-wide', id: 'script-make', onclick: make }, '🎬 한 편 만들기');
  const cancelBtn = el('button', { class: 'btn btn-wide', id: 'script-cancel', hidden: true, onclick: () => ui.ctrl?.abort() }, '멈추기');
  const openBtn = el('button', {
    class: 'btn btn-accent btn-wide', id: 'script-open-scene', hidden: true,
    onclick: () => {
      bus.emit('tab:show', 'scene');
      const it = layout(state.shots).items.find((x) => x.shot.id === ui.firstNew);
      if (it) stage.seek(it.start + 0.01);
    },
  }, '🎞 씬빌더에서 보기');
  const status = el('p', { class: 'status-line', id: 'script-status', 'aria-live': 'polite' });
  const engineNote = el('p', { class: 'hint', id: 'script-engine-note' });
  // 모델 미리 읽기(첫 장면 빠르게) — 「내 PC」 엔진일 때만 보인다
  const warmLine = el('p', { class: 'hint', id: 'script-warm', 'aria-live': 'polite', hidden: true });
  const paintWarm = (w = warmState()) => {
    const text = state.engine === 'comfy' && w.kind === 'klein' ? warmMessage(w) : '';
    warmLine.hidden = !text;
    warmLine.textContent = text;
    warmLine.classList.toggle('warn', w.state === 'failed');
  };
  bus.on('comfy:warm', paintWarm);
  // 대본은 캐릭터 기준 그림을 보고 그리므로 고른 모델과 상관없이 FLUX.2 klein 을 미리 읽는다
  const warmScenes = () => { if (state.engine === 'comfy' && !ui.ctrl) warmImageModel({ needReference: true }); };
  bus.on('comfy:changed', (info) => { if (info && root.classList.contains('active')) warmScenes(); });
  const summary = el('span', { class: 'hint', id: 'script-summary' });
  const notes = el('ul', { class: 'script-notes', id: 'script-notes', hidden: true });
  const outline = el('div', { class: 'script-outline', id: 'script-outline' });

  const save = () => {
    try {
      localStorage.setItem(KEY, JSON.stringify({ text: text.value, style: style.value, voice: narrator.value, speed: Number(speed.value), gap: Number(gap.value), captions: withCaptions.checked }));
    } catch { /* 저장을 못 해도 만드는 데는 지장 없다 */ }
  };

  function paintEngine() {
    aspect.value = state.output.aspect;
    engineNote.textContent = `장면 그림은 이미지 탭에서 고른 엔진(지금: ${ENGINE_NAMES[state.engine] || state.engine})으로 그립니다.`
      + (state.engine === 'cloud' ? ' 무료 클라우드는 한 장에 1분 가까이 기다릴 수 있고, 캐릭터는 설명만 보고 그려 장면마다 조금씩 달라집니다. 생김새를 똑같이 지키려면 「내 PC」 엔진을 쓰세요.' : '')
      // 그래픽 카드 없는 PC: 미리 알려 둔다 (숫자는 개발용 서버에서 잰 것 — ROADMAP 12/23)
      + (state.engine === 'comfy' && comfyInfo()?.deviceType === 'cpu' ? ' 지금 연결된 내 PC는 그래픽 카드 없이(CPU) 돌아 장면 그림 한 장에 몇 분씩 걸립니다(개발용 서버 4코어에서 세로 장면 한 장 약 4분 30초, ComfyUI를 켜고 처음 한 장은 모델을 읽느라 더 걸림). 그래서 장면은 3/4 크기(세로 544×960)로 그리고 캐릭터 기준 그림도 작게 읽습니다. 목소리는 그동안 함께 만듭니다.' : '');
  }

  const stateLabel = { wait: '기다리는 중', draw: '그림 그리는 중', voice: '목소리 만드는 중', done: '완료', fail: '멈춤' };

  /** 대본을 읽어 오른쪽에 장면·줄 목록으로 보여 준다 */
  function render() {
    const parsed = parseScript(text.value, listCharacters());
    ui.parsed = parsed;
    const hasText = !!text.value.trim();
    startRow.hidden = !(hasText && parsed.says && !parsed.pictures);
    notes.hidden = !parsed.notes.length;
    notes.replaceChildren(...parsed.notes.map((n) => el('li', {}, n)));
    if (!hasText) {
      summary.textContent = '';
      outline.replaceChildren(
        el('div', { class: 'empty' },
          el('div', { class: 'empty-icon' }, '📝'),
          el('p', {}, '대본을 적으면 장면 그림 · 캐릭터 목소리 · 자막을 한꺼번에 만들어 씬빌더에 올립니다'),
          el('p', { class: 'hint' }, '① 「캐릭터」 탭에서 등장인물을 만들고 목소리를 고릅니다 → ② 여기에 대본을 적습니다 → ③ 「한 편 만들기」 → ④ 씬빌더에서 다듬고 내보냅니다'),
          el('button', { class: 'btn btn-accent', id: 'script-example-empty', onclick: putExample }, '예시 대본 넣어 보기'))
      );
      return;
    }
    summary.textContent = parsed.error
      ? ''
      : [parsed.pictures ? `장면 ${parsed.pictures}개` : '장면 줄 없음 (씬빌더의 샷 위에 얹습니다)', `말 ${parsed.says}줄`, `어림 길이 ${fmtTime(estimateSeconds(parsed, Number(gap.value)))}`,
        ...(parsed.pictures && state.shots.length ? [`씬빌더의 샷 ${state.shots.length}개 뒤에 이어 붙습니다`] : [])].join(' · ');
    const cards = parsed.scenes.map((sc, i) => {
      const st = ui.states.get(i);
      const thumb = ui.thumbs.get(i);
      const lines = sc.lines.map((l) => {
        if (l.kind === 'pause') return el('li', { class: 'script-line script-pause' }, `⏸ ${l.seconds}초 쉼`);
        const v = l.who ? voiceOf(l.who) : { voice: narrator.value };
        return el('li', { class: 'script-line', dataset: { voice: v.voice, who: l.who?.name || '' } },
          el('span', { class: 'chip ' + (l.who ? 'chip-ok' : 'chip-muted'), title: `${voiceName(v.voice)} 목소리` }, l.who ? l.who.name : '내레이션'),
          el('span', { class: 'script-voice' }, voiceName(v.voice)),
          el('span', { class: 'script-say' }, l.caption));
      });
      return el(
        'article',
        { class: 'script-scene' + (st ? ` is-${st}` : ''), dataset: { index: i, state: st || '' } },
        sc.prompt
          ? el('div', { class: 'script-thumb' }, thumb ? el('img', { src: thumb, alt: `장면 ${i + 1} 그림` }) : el('span', {}, `장면 ${i + 1}`))
          : el('div', { class: 'script-thumb script-thumb-none' }, el('span', {}, '그림 없음')),
        el('div', { class: 'script-body' },
          el('div', { class: 'script-head' },
            el('strong', {}, sc.prompt ? `장면 ${i + 1}` : '말만 얹기'),
            st ? el('span', { class: 'chip ' + (st === 'done' ? 'chip-ok' : st === 'fail' ? 'chip-muted' : 'chip-busy'), dataset: { role: 'state' } }, stateLabel[st]) : null),
          sc.prompt ? el('p', { class: 'script-prompt' }, sc.prompt) : null,
          lines.length ? el('ul', { class: 'script-lines' }, lines) : el('p', { class: 'hint' }, '말이 없는 장면입니다 (3초 동안 그림만 보여 줍니다).'))
      );
    });
    outline.replaceChildren(...(parsed.error ? [el('p', { class: 'hint warn', id: 'script-error' }, parsed.error)] : []), ...cards);
  }

  let timer;
  const changed = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { save(); if (!ui.ctrl) { ui.states.clear(); ui.thumbs.clear(); openBtn.hidden = true; render(); } }, 200);
  };
  text.addEventListener('input', changed);
  for (const c of [style, narrator, speed, gap, withCaptions]) c.addEventListener('change', () => { save(); if (!ui.ctrl) render(); });

  function putExample() {
    if (text.value.trim() && !confirm('지금 적어 둔 대본을 예시로 바꿀까요?')) return;
    text.value = exampleScript();
    ui.states.clear();
    ui.thumbs.clear();
    save();
    render();
    text.focus();
  }

  function setBusy(on) {
    makeBtn.hidden = on;
    cancelBtn.hidden = !on;
    text.readOnly = on;
    for (const c of [style, aspect, narrator, speed, gap, withCaptions, startAt]) c.disabled = on;
  }

  const setState = (i, st) => { ui.states.set(i, st); render(); };

  /** 다 만든 장면 하나를 씬빌더에 넣는다: 샷(그림이 있으면) + 그 샷에 묶인 목소리와 자막 */
  async function commit(sc, i, image, made, cursor) {
    const shot = image
      ? newShot({ srcA: image.id, cameras: [CAMERAS[i % CAMERAS.length]], intensity: 0.6, depthStrength: 0.35, transition: 'cut' })
      : null;
    let t = shot ? LEAD : cursor;
    let end = t;
    const tracks = [];
    const caps = [];
    const g = Number(gap.value);
    for (const m of made) {
      if (m.line.kind === 'pause') { t += m.line.seconds; continue; }
      const asset = await addNarrationAsset(m.res, m.line.text);
      tracks.push(newTrack(asset.id, { start: round2(t), volume: 1, shot: shot?.id || null }));
      if (withCaptions.checked) caps.push(newCaption(m.line.caption, round2(t), round2(t + m.res.seconds), { shot: shot?.id || null }));
      end = t + m.res.seconds;
      t = end + g;
    }
    if (shot) {
      shot.duration = tracks.length ? round2(clamp(end + TAIL, SCENE_MIN, SHOT_MAX)) : SCENE_EMPTY;
      state.shots.push(shot);
      ui.firstNew ||= shot.id;
    }
    state.audio.tracks.push(...tracks);
    state.captions.items.push(...caps);
    touchShots();
    touchAudio();
    touchCaptions();
    return t;
  }

  async function make() {
    if (ui.ctrl) return;
    save();
    ui.states.clear();
    ui.thumbs.clear();
    ui.firstNew = null;
    openBtn.hidden = true;
    render();
    const parsed = ui.parsed;
    const scenes = parsed.scenes;
    if (parsed.error) { status.textContent = parsed.error; toast(parsed.error, 'warn', 6000); return; }
    if (!parsed.pictures && !state.shots.length) {
      const msg = '장면 줄(# 으로 시작하는 줄)이 없는 대본은 씬빌더에 이미 있는 샷 위에 얹습니다. 장면 줄을 넣거나, 먼저 씬빌더에 샷을 넣어 주세요.';
      status.textContent = msg;
      toast(msg, 'warn', 7000);
      return;
    }
    ui.ctrl = new AbortController();
    ui.lastError = null;
    const { signal } = ui.ctrl;
    setBusy(true);
    let cursor = Math.max(0, Number(startAt.value) || 0);
    let finished = 0;
    let secs = 0;
    let at = 0; // 지금 만드는 장면
    try {
      if (parsed.says && !(await ttsModelCached()) && !confirm(`목소리 모델(약 ${TTS_MODEL_MB}MB)을 처음 한 번 내려받습니다. 계속할까요?`)) return;
      const before = layout(state.shots).total;
      scenes.forEach((_, i) => ui.states.set(i, 'wait'));
      // 그림(내 PC·무료 서버·브라우저 GPU)과 목소리(브라우저 CPU)는 서로 다른 장치가 만든다 → 두 줄로 동시에 만들고,
      // 씬빌더에는 장면 순서대로 올린다. 전체 시간이 "그림 + 목소리"에서 "둘 중 긴 쪽"으로 준다.
      // 한쪽이 장면 i에서 실패하면 두 줄 모두 장면 i부터는 시작하지 않는다(앞 장면은 끝까지 만들어 올린다).
      const pics = scenes.map(() => null);
      const voices = scenes.map(() => null);
      const work = { limit: scenes.length, error: null, pic: '', voice: '' };
      const paint = () => { status.textContent = [work.pic, work.voice].filter(Boolean).join(' · ') || status.textContent; };
      const STOP = 'script-stop';
      const chain = (job) => {
        let prev = Promise.resolve();
        return scenes.map((sc, i) => {
          const p = prev.then(async () => {
            if (i >= work.limit) throw Object.assign(new Error('앞에서 멈춤'), { name: STOP });
            try { return await job(sc, i); } catch (e) {
              if (e.name !== STOP && !work.error) { work.error = e; ui.lastError = e; work.limit = Math.min(work.limit, i); }
              throw e;
            }
          });
          p.catch(() => {}); // 기다리지 않게 된 장면의 실패가 따로 떠돌지 않게
          prev = p;
          return p;
        });
      };
      const tagOf = (i) => (scenes.length > 1 ? `장면 ${i + 1}/${scenes.length} · ` : '');
      // 장면 설명의 번역(과 캐릭터 기준 그림 고르기)은 그림 줄보다 앞서 차례로 해 둔다: 장면 i를 그리는 동안 장면 i+1을 옮긴다.
      // 그림 줄이 그 장면에 닿았는데 아직 옮기는 중이면 그때만 그 안내를 보인다.
      const prepNote = scenes.map(() => '');
      let picAt = -1;
      const preps = chain(async (sc, i) => {
        if (!sc.prompt) return null;
        const prep = await prepareImagePrompt({
          prompt: sc.prompt, styleId: style.value, signal,
          onStatus: (st) => { prepNote[i] = st; if (picAt === i) { work.pic = `${tagOf(i)}${st}`; paint(); } },
        });
        prepNote[i] = '';
        return prep;
      });
      const picJobs = chain(async (sc, i) => {
        if (!sc.prompt) return null;
        setState(i, 'draw');
        picAt = i;
        work.pic = `${tagOf(i)}${prepNote[i] || '그림을 그리는 중…'}`;
        paint();
        const image = await generateImage({
          prompt: sc.prompt, styleId: style.value, sizeId: sizeIdForAspect(state.output.aspect), signal,
          prepared: preps[i],
          onStatus: (st) => { work.pic = `${tagOf(i)}${st}`; paint(); },
          meta: { note: '대본 장면', scene: i + 1 },
        });
        ui.thumbs.set(i, await thumbUrlById(image.id));
        if (i === scenes.length - 1) work.pic = '';
        if (ui.states.get(i) === 'draw') setState(i, 'voice');
        return image;
      });
      const voiceJobs = chain(async (sc, i) => {
        if (!sc.prompt && ui.states.get(i) === 'wait') setState(i, 'voice');
        const says = sc.lines.filter((l) => l.kind === 'say').length;
        const made = [];
        let k = 0;
        for (const line of sc.lines) {
          if (line.kind === 'pause') { made.push({ line }); continue; }
          k++;
          const v = line.who ? voiceOf(line.who) : { voice: narrator.value, speed: Number(speed.value) };
          const who = line.who ? line.who.name : '내레이션';
          work.voice = `${tagOf(i)}목소리 ${k}/${says} (${who})`;
          paint();
          const res = await narrate({
            text: line.text, voice: v.voice, speed: v.speed, signal,
            onStatus: (st) => { work.voice = `${tagOf(i)}목소리 ${k}/${says} — ${st}`; paint(); },
          });
          made.push({ line, res });
        }
        if (i === scenes.length - 1) work.voice = '';
        return made;
      });
      for (at = 0; at < scenes.length; at++) {
        pics[at] = await picJobs[at];
        voices[at] = await voiceJobs[at];
        cursor = await commit(scenes[at], at, pics[at], voices[at], cursor);
        setState(at, 'done');
        finished++;
      }
      secs = layout(state.shots).total - before;
      const msg = parsed.pictures
        ? `한 편을 씬빌더에 올렸습니다 — 장면 ${parsed.pictures}개, ${fmtTime(secs)}. 씬빌더에서 순서·길이·자막을 다듬고 내보내세요.`
        : `말 ${parsed.says}줄을 씬빌더의 샷 위에 얹었습니다. 씬빌더에서 들어 보세요.`;
      status.textContent = msg;
      toast(msg, 'ok', 7000);
      openBtn.hidden = false;
      const total = layout(state.shots).total;
      if (!parsed.pictures && cursor > total + 0.05) toast(`대본이 영상보다 ${fmtTime(cursor - total)} 깁니다. 영상이 끝난 뒤의 말은 들리지 않으니 샷을 더 넣거나 길이를 늘려 주세요.`, 'warn', 9000);
    } catch (err) {
      // 한 줄이 멈춘 표시(STOP)로 끝났으면 다른 줄의 진짜 원인을 보인다
      const e = err?.name === 'script-stop' && ui.lastError ? ui.lastError : err;
      const stopped = e.name === 'AbortError';
      if (at < scenes.length) ui.states.set(at, 'fail');
      // 끝난 장면은 씬빌더에 남기고, 대본 칸에는 아직 못 만든 부분만 남긴다 → 다시 누르면 이어서 만든다
      if (finished > 0) {
        text.value = remainingScript(text.value, scenes[at].row);
        save();
        ui.states.clear();
        ui.thumbs.clear();
        openBtn.hidden = false;
      }
      render();
      const kept = finished > 0 ? ` 앞의 장면 ${finished}개는 씬빌더에 올려 두었고, 대본 칸에는 남은 부분만 남겼습니다. 다시 누르면 이어서 만듭니다.` : '';
      status.textContent = (stopped ? '멈췄습니다.' : `만들다 멈췄습니다: ${e.message}`) + kept;
      if (!stopped) { console.warn('[script]', e); toast(e.message, 'error', 8000); }
    } finally {
      ui.ctrl?.abort(); // 실패·멈춤으로 끝났을 때 다른 줄에서 아직 돌던 그림·목소리를 멈춘다(다 끝났으면 아무 일도 없다)
      ui.ctrl = null;
      setBusy(false);
    }
  }

  root.append(
    el(
      'aside',
      { class: 'panel' },
      el('h2', {}, '대본으로 한 편 만들기'),
      el('p', { class: 'hint' }, '대본을 적으면 장면마다 그림을 그리고, 줄마다 목소리와 자막을 만들어 씬빌더에 순서대로 올립니다.'),
      el('div', { class: 'row tight' }, el('label', { class: 'field-label', for: 'script-text' }, '대본'), el('span', { class: 'spacer' }),
        el('button', { class: 'btn btn-small', id: 'script-example', onclick: putExample }, '예시 넣기')),
      text,
      el('details', { class: 'guide', id: 'script-help' }, el('summary', {}, '대본 적는 법'),
        el('ul', { class: 'script-help' },
          el('li', {}, el('code', {}, '# 공원 벤치에 @몽이가 앉아 있다'), ' — 장면 줄. 이 설명으로 그림을 그립니다. 캐릭터는 @이름으로 부릅니다.'),
          el('li', {}, el('code', {}, '@몽이: 오늘 날씨 좋다!'), ' — 대사. 그 캐릭터의 목소리로 읽습니다.'),
          el('li', {}, el('code', {}, '둘은 가게로 달려갔어요.'), ' — 이름 없는 줄은 내레이션 목소리로 읽습니다.'),
          el('li', {}, el('code', {}, '(쉼 1.5)'), ' — 1.5초 쉽니다. 대사 안의 ', el('code', {}, '(웃으며)'), ' 같은 괄호 속 말은 읽지 않습니다.'),
          el('li', {}, '긴 줄은 문장마다 나눠 읽고 자막도 문장마다 깔립니다.'))),
      el('div', { class: 'row tight script-opts' },
        el('label', { class: 'mini-field' }, el('span', {}, '그림체'), style),
        el('label', { class: 'mini-field' }, el('span', {}, '화면비'), aspect)),
      el('div', { class: 'row tight script-opts' },
        el('label', { class: 'mini-field' }, el('span', {}, '내레이션 목소리'), narrator),
        el('label', { class: 'mini-field' }, el('span', {}, '빠르기'), speed)),
      el('div', { class: 'row tight script-opts' },
        el('label', { class: 'mini-field' }, el('span', {}, '줄 사이 쉼'), gap),
        el('label', { class: 'check-field', title: '줄마다 말하는 동안 화면에 자막을 깝니다. 씬빌더에서 고치거나 끌 수 있어요' }, withCaptions, el('span', {}, '자막도 함께 깔기'))),
      startRow,
      makeBtn,
      cancelBtn,
      openBtn,
      status,
      engineNote,
      warmLine,
      el('p', { class: 'hint' },
        `캐릭터의 목소리는 「캐릭터」 탭에서 고릅니다. 목소리는 이 브라우저 안에서 만들고(처음 한 번 약 ${TTS_MODEL_MB}MB 내려받기), 대본은 어디로도 보내지 않습니다. `,
        '목소리 모델에는 쓰임 조건이 있습니다: 다른 사람을 흉내 내거나 속이는 데 쓰면 안 되고, 기계가 만든 목소리라는 것을 숨기면 안 됩니다. ',
        el('a', { href: TTS_LICENSE_URL, target: '_blank', rel: 'noopener' }, '조건 전문 보기'))
    ),
    el('section', { class: 'content' },
      el('div', { class: 'content-head' }, el('h3', {}, '미리 읽어 보기'), summary),
      notes,
      outline)
  );

  bus.on('characters:changed', () => { if (!ui.ctrl) render(); });
  bus.on('output:changed', paintEngine);
  bus.on('comfy:changed', paintEngine);
  paintEngine();
  render();
  return { shown: () => { paintEngine(); paintWarm(); warmScenes(); if (!ui.ctrl) render(); } };
}

