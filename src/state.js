// 앱 전역 상태 + 로컬 저장
import { bus, even } from './lib/util.js';
import { newShot, newTrack } from './video/timeline.js';

const KEY = 'smoothie:project:v1';

export const ASPECTS = [
  { id: '16:9', name: '16:9 가로', w: 16, h: 9 },
  { id: '9:16', name: '9:16 세로 (쇼츠·릴스)', w: 9, h: 16 },
  { id: '1:1', name: '1:1 정사각', w: 1, h: 1 },
  { id: '4:5', name: '4:5 피드', w: 4, h: 5 },
  { id: '21:9', name: '21:9 시네마', w: 21, h: 9 },
];
export const RESOLUTIONS = [480, 720, 1080];
export const FPS_OPTIONS = [24, 30, 60];

export const state = {
  output: { aspect: '16:9', res: 720, fps: 30 },
  draft: newShot(),
  editingId: null, // 씬빌더의 샷을 편집 중이면 그 id
  shots: [],
  audio: { tracks: [] }, // 씬빌더에 얹은 소리(음악·목소리). 한 줄: newTrack()
  engine: 'cloud',
  translate: true, // 한국어 프롬프트를 영어로 자동 번역
};

export function loadState() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (!saved) return;
    if (saved.output) Object.assign(state.output, saved.output);
    if (saved.draft) state.draft = { ...newShot(), ...saved.draft };
    if (Array.isArray(saved.shots)) state.shots = saved.shots.map((s) => ({ ...newShot(), ...s }));
    if (Array.isArray(saved.audio?.tracks)) state.audio.tracks = saved.audio.tracks.filter((t) => t?.asset).map((t) => ({ ...newTrack(t.asset), ...t }));
    if (saved.engine) state.engine = saved.engine;
    if (typeof saved.translate === 'boolean') state.translate = saved.translate;
  } catch (e) {
    console.warn('저장된 프로젝트를 불러오지 못했습니다', e);
  }
}

let saveTimer;
export function saveState() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify({ output: state.output, draft: state.draft, shots: state.shots, audio: state.audio, engine: state.engine, translate: state.translate }));
    } catch {
      /* 저장 공간 부족 등은 무시 */
    }
  }, 250);
}

/** 출력 크기(픽셀). res 는 짧은 변 기준. maxShort 로 미리보기 크기를 제한할 수 있다. */
export function outputDims(maxShort = Infinity) {
  const a = ASPECTS.find((x) => x.id === state.output.aspect) || ASPECTS[0];
  const short = Math.min(state.output.res, maxShort);
  const ratio = a.w / a.h;
  return ratio >= 1 ? { width: even(short * ratio), height: even(short) } : { width: even(short), height: even(short / ratio) };
}

export function aspectRatio(id = state.output.aspect) {
  const a = ASPECTS.find((x) => x.id === id) || ASPECTS[0];
  return a.w / a.h;
}

// 변경 알림 도우미
export function touchDraft() {
  bus.emit('draft:changed');
  saveState();
}
export function touchShots() {
  bus.emit('shots:changed');
  saveState();
}
export function touchAudio() {
  bus.emit('audio:changed');
  saveState();
}
export function touchOutput() {
  bus.emit('output:changed');
  saveState();
}
