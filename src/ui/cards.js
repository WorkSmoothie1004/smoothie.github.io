// 갤러리 카드, 크게 보기(라이트박스), 이미지 선택창
import { el, bus, toast, downloadBlob, videoFrame, makeThumb, fmtTime } from '../lib/util.js';
import { listAssets, thumbUrl, removeAsset, addImageAsset, addVideoAsset, addAudioAsset, getAsset } from '../lib/assets.js';
import { state, touchDraft, touchShots, touchAudio } from '../state.js';
import { newClipShot, newTrack } from '../video/timeline.js';
import { decodeAudio, rememberAudio, waveformCanvas, AUDIO_MAX_SECONDS } from '../video/audio.js';
import { upscaleImage, upscaleFactors } from '../engines/upscale.js';
import { characterOfAsset } from '../lib/characters.js';

export function sendToVideo(assetId, slot = 'srcA') {
  state.draft[slot] = assetId;
  touchDraft();
  bus.emit('tab:show', 'video');
}

/**
 * 영상을 씬빌더 맨 뒤에 클립 샷으로 넣는다.
 * @param {object} asset 갤러리의 영상
 * @param {{clipStart?:number, quiet?:boolean}} [o] clipStart: 앞에서 잘라 낼 길이(초)
 */
export async function addClipToScene(asset, { clipStart = 0, quiet = false } = {}) {
  let duration = Number(asset.meta?.duration) || 0;
  if (!duration) duration = (await videoFrame(asset.blob, 'first')).duration;
  if (!(duration > 0)) throw new Error('영상 길이를 읽지 못해 씬빌더에 넣을 수 없습니다');
  const shot = newClipShot(asset.id, duration, clipStart);
  state.shots.push(shot);
  touchShots();
  if (!quiet) toast('씬빌더 맨 뒤에 넣었습니다. 씬빌더 탭에서 순서와 길이를 바꾸고 한 편으로 내보낼 수 있어요.', 'ok', 5000);
  return shot;
}

/** 소리 파일을 씬빌더에 얹는다 (처음부터 나게. 시작 시각·크기·반복은 씬빌더의 소리 칸에서 바꾼다) */
export function addTrackToScene(asset, { quiet = false, ...partial } = {}) {
  const track = newTrack(asset.id, partial);
  state.audio.tracks.push(track);
  touchAudio();
  if (!quiet) toast('씬빌더에 소리를 얹었습니다. 씬빌더 탭의 「소리」 칸에서 시작 시각과 크기를 바꿀 수 있어요.', 'ok', 5000);
  return track;
}

const audioTitle = (m = {}) => `소리 · ${m.name || '이름 없음'} · ${fmtTime(m.duration || 0)}`;

/** 소리 파일 카드: 들어 보기, 씬빌더에 얹기, 내려받기, 지우기 */
function audioCard(asset) {
  const m = asset.meta || {};
  const title = audioTitle(m);
  return el(
    'article',
    { class: 'card card-audio', dataset: { id: asset.id } },
    el('button', { class: 'card-media', title: '들어 보기', onclick: () => openLightbox(asset) }, el('img', { src: thumbUrl(asset), alt: title, loading: 'lazy' }), el('span', { class: 'play-badge' }, '♪')),
    el('div', { class: 'card-body' }, el('p', { class: 'card-title', title }, title)),
    el(
      'div',
      { class: 'card-actions' },
      el('button', { class: 'btn btn-small btn-accent', dataset: { act: 'to-scene' }, title: '이 소리를 씬빌더의 영상 위에 얹습니다', onclick: () => addTrackToScene(asset) }, '🎵 씬빌더에 얹기'),
      el('button', { class: 'btn btn-small', title: '내려받기', 'aria-label': '내려받기', onclick: () => downloadBlob(asset.blob, m.name || `smoothie-${asset.id}.${m.ext || 'wav'}`) }, '⬇'),
      el('button', {
        class: 'btn btn-small', title: '삭제', 'aria-label': '삭제',
        onclick: async () => {
          const used = state.audio.tracks.some((t) => t.asset === asset.id);
          if (!confirm(used ? '이 소리는 씬빌더에 얹혀 있습니다. 지우면 씬빌더에서도 빠집니다. 그래도 지울까요?' : '이 항목을 갤러리에서 삭제할까요?')) return;
          await removeAsset(asset.id);
          if (used) {
            state.audio.tracks = state.audio.tracks.filter((t) => t.asset !== asset.id);
            touchAudio();
          }
          toast('삭제했습니다');
        },
      }, '🗑')
    )
  );
}

export function assetCard(asset) {
  if (asset.kind === 'audio') return audioCard(asset);
  const isVideo = asset.kind === 'video';
  const m = asset.meta || {};
  const title = isVideo
    ? `${m.engine === 'comfy' ? (m.draft ? 'AI 영상(초안)' : 'AI 영상') : m.source === 'upload' ? '올린 영상' : '영상'} · ${m.width || '?'}×${m.height || '?'} · ${(m.duration || 0).toFixed(1)}초${m.audio ? ' · 🔊 소리 포함' : ''}${m.engine === 'comfy' && m.prompt ? ` · ${m.prompt}` : ''}`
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
      isVideo && m.draft && el('button', { class: 'btn btn-small btn-accent', dataset: { act: 'final' }, title: '이 초안과 같은 프롬프트·시드·시작 그림으로 본편 크기로 다시 만듭니다', onclick: () => bus.emit('ai:final', asset.id) }, '✨ 본편 만들기'),
      isVideo && !m.draft && el('button', { class: 'btn btn-small btn-accent', dataset: { act: 'continue' }, title: '이 영상의 마지막 장면을 시작 이미지로 삼아 AI 영상을 이어 만듭니다', onclick: () => bus.emit('ai:continue', asset.id) }, '⏭ 이어 만들기'),
      isVideo && el('button', { class: 'btn btn-small', dataset: { act: 'to-scene' }, title: '이 영상을 씬빌더 맨 뒤에 넣습니다 (다른 영상·그림과 이어 한 편으로)', 'aria-label': '씬빌더에 넣기', onclick: () => addClipToScene(asset).catch((e) => toast(e.message, 'error', 7000)) }, '🎞'),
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
  const isAudio = asset.kind === 'audio';
  const media = isVideo
    ? el('video', { src: url, controls: true, autoplay: true, loop: true, playsInline: true })
    : isAudio
      ? el('div', { class: 'lightbox-audio' }, el('img', { src: thumbUrl(asset), alt: '' }), el('audio', { src: url, controls: true, autoplay: true }))
      : el('img', { src: url, alt: asset.meta?.prompt || '' });
  let ctrl = null; // 진행 중인 확대 작업
  const close = () => { ctrl?.abort(); box.remove(); URL.revokeObjectURL(url); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => e.key === 'Escape' && close();
  const m = asset.meta || {};
  const info = [
    isAudio ? audioTitle(m) : m.prompt,
    m.promptEn ? `영어: ${m.promptEn}` : null,
    !isVideo && asset.width ? `${asset.width}×${asset.height}` : null,
    m.upscaled ? `AI ${m.upscaled}배 확대` : null,
    m.seed != null ? `시드 ${m.seed}` : null,
    m.engine === 'local' ? '브라우저 안에서 생성' : m.engine === 'cloud' ? '무료 클라우드' : m.engine === 'comfy' ? '내 PC (ComfyUI)' : null,
  ].filter(Boolean).join(' · ');

  const status = el('p', { class: 'status-line', 'aria-live': 'polite' });
  const bar = el('progress', { class: 'lightbox-progress', max: 1, value: 0, hidden: true });
  const cancelBtn = el('button', { class: 'btn btn-small', hidden: true, onclick: () => ctrl?.abort() }, '취소');
  const factors = isVideo || isAudio ? [] : upscaleFactors(asset.width, asset.height);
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
    isAudio && el('button', { class: 'btn btn-small btn-accent', title: '이 소리를 씬빌더의 영상 위에 얹습니다', onclick: () => { close(); addTrackToScene(asset); } }, '🎵 씬빌더에 얹기'),
    !isVideo && !isAudio && el('button', { class: 'btn btn-small btn-accent', onclick: () => { close(); sendToVideo(asset.id); } }, '🎬 영상 만들기'),
    !isVideo && !isAudio && el('button', { class: 'btn btn-small', dataset: { act: 'ai' }, title: '이 그림을 시작 이미지로 삼아 내 PC에서 AI 영상을 만듭니다', onclick: () => { close(); bus.emit('ai:start', asset.id); } }, '🧠 AI 영상'),
    isVideo && el('button', { class: 'btn btn-small btn-accent', title: '마지막 장면에서 이어 만들기', onclick: () => { close(); bus.emit('ai:continue', asset.id); } }, '⏭ 이어 만들기'),
    isVideo && el('button', { class: 'btn btn-small', title: '씬빌더 맨 뒤에 넣기', onclick: () => { close(); addClipToScene(asset).catch((e) => toast(e.message, 'error', 7000)); } }, '🎞 씬빌더에 넣기'),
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

/** 올린 영상 파일을 갤러리에 넣는다. 첫 장면을 작은 그림으로 쓰고 크기·길이를 적어 둔다. */
async function importVideo(file) {
  const f = await videoFrame(file, 'first');
  if (!(f.duration > 0)) throw new Error('길이를 읽지 못했습니다');
  const ext = (file.name.match(/\.(\w+)$/)?.[1] || file.type.split('/')[1] || 'mp4').toLowerCase();
  return addVideoAsset(file, await makeThumb(f.canvas), { width: f.width, height: f.height, duration: f.duration, ext, source: 'upload', name: file.name });
}

const AUDIO_EXT = /\.(mp3|wav|m4a|aac|ogg|oga|opus|flac)$/i;
const isAudioFile = (f) => f.type.startsWith('audio/') || (!f.type && AUDIO_EXT.test(f.name));

/** 올린 소리 파일(음악·목소리)을 갤러리에 넣는다. 풀어서 길이를 재고, 소리 모양 그림을 카드에 쓴다. */
async function importAudio(file) {
  const buffer = await decodeAudio(file);
  if (!buffer || !(buffer.duration > 0)) throw new Error('이 브라우저가 읽지 못하는 소리 파일입니다 (MP3·WAV·M4A·OGG를 권합니다)');
  if (buffer.duration > AUDIO_MAX_SECONDS) throw new Error(`${Math.round(AUDIO_MAX_SECONDS / 60)}분보다 긴 소리 파일은 아직 다루지 못합니다 (${fmtTime(buffer.duration)})`);
  const ext = (file.name.match(/\.(\w+)$/)?.[1] || file.type.split('/')[1] || 'wav').toLowerCase();
  const asset = await addAudioAsset(file, await makeThumb(waveformCanvas(buffer)), { duration: buffer.duration, channels: buffer.numberOfChannels, ext, source: 'upload', name: file.name });
  rememberAudio(asset.id, buffer);
  return asset;
}

/** 만든 내레이션(narrate()의 결과)을 소리 에셋으로 갤러리에 넣는다. 글·목소리·씨앗 값도 함께 적어 둔다(같은 값이면 같은 소리가 다시 나온다). */
export async function addNarrationAsset(result, text) {
  const buffer = await decodeAudio(result.blob);
  if (!buffer || !(buffer.duration > 0)) throw new Error('만든 목소리를 읽지 못했습니다');
  const line = String(text).replace(/\s+/g, ' ').trim();
  const name = `내레이션 - ${line.length > 18 ? `${line.slice(0, 18)}…` : line}.wav`;
  const asset = await addAudioAsset(result.blob, await makeThumb(waveformCanvas(buffer)), {
    duration: buffer.duration, channels: buffer.numberOfChannels, ext: 'wav', source: 'tts', name, text: line, voice: result.voice, lang: result.lang, seed: result.seed,
  });
  rememberAudio(asset.id, buffer);
  return asset;
}

/** 올린 파일(그림·영상·소리)을 갤러리에 넣는다 */
export async function importFiles(files) {
  const added = [];
  for (const f of files) {
    const isVideo = f.type.startsWith('video/');
    const isAudio = isAudioFile(f);
    if (!isVideo && !isAudio && !f.type.startsWith('image/')) continue;
    try {
      added.push(isAudio ? await importAudio(f) : isVideo ? await importVideo(f) : await addImageAsset(f, { source: 'upload', name: f.name }));
    } catch (e) {
      toast(isAudio ? `${f.name}: ${e.message}` : isVideo ? `${f.name}: 이 브라우저가 읽지 못하는 영상입니다 (MP4·WebM을 권합니다)` : `${f.name}: 이미지를 읽지 못했습니다`, 'error', 6000);
    }
  }
  return added;
}

/** 갤러리에서 이미지 한 장을 고르는 창. 고른 asset id (취소 시 null) 를 돌려준다. */
export const pickImage = (title = '이미지 선택') => pickAsset(title, 'image');
/** 갤러리에서 영상 하나를 고르는 창 */
export const pickVideo = (title = '영상 선택') => pickAsset(title, 'video');
/** 갤러리에서 소리 하나를 고르는 창 */
export const pickAudio = (title = '소리 선택') => pickAsset(title, 'audio');

const PICK = {
  image: { accept: 'image/*', upload: '내 이미지 올리기', empty: '아직 이미지가 없어요. 이미지 탭에서 만들거나 직접 올려 보세요.', badge: null },
  video: { accept: 'video/*', upload: '내 영상 올리기', empty: '아직 영상이 없어요. AI 영상 탭에서 만들거나, 가지고 있는 영상 파일을 올려 보세요.', badge: '▶' },
  audio: { accept: 'audio/*,.mp3,.wav,.m4a,.aac,.ogg,.opus,.flac', upload: '내 소리 파일 올리기', empty: '아직 소리 파일이 없어요. 가지고 있는 음악·목소리 파일(MP3·WAV 등)을 올려 보세요.', badge: '♪' },
};

function pickAsset(title, kind) {
  const isVideo = kind === 'video';
  const how = PICK[kind];
  return new Promise(async (resolve) => {
    const done = (id) => { box.remove(); document.removeEventListener('keydown', onKey); resolve(id); };
    const onKey = (e) => e.key === 'Escape' && done(null);
    const grid = el('div', { class: 'picker-grid' });
    const file = el('input', {
      type: 'file', accept: how.accept, hidden: true,
      onchange: async () => {
        const [a] = (await importFiles(file.files)).filter((x) => x.kind === kind);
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
    grid.append(el('button', { class: 'picker-tile picker-upload', onclick: () => file.click() }, el('span', {}, '＋'), how.upload));
    const items = (await listAssets()).filter((a) => a.kind === kind);
    for (const a of items) {
      const label = kind === 'audio' ? audioTitle(a.meta) : isVideo ? `${a.meta?.prompt || a.meta?.name || '영상'} · ${(a.meta?.duration || 0).toFixed(1)}초` : a.meta?.prompt || '';
      grid.append(el('button', { class: 'picker-tile', dataset: { id: a.id }, title: label, onclick: () => done(a.id) },
        el('img', { src: thumbUrl(a), alt: label || '이미지', loading: 'lazy' }), how.badge ? el('span', { class: 'play-badge' }, how.badge) : null,
        kind === 'audio' ? el('span', { class: 'picker-label' }, a.meta?.name || '소리') : null));
    }
    if (!items.length) grid.append(el('p', { class: 'hint picker-hint' }, how.empty));
  });
}

export { getAsset };
