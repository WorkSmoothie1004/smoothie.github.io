// 캐릭터 보관함: 이름·생김새·기준 그림을 저장해 두고, 프롬프트에서 @이름 으로 불러 쓴다.
// 기준 그림을 참고해서 그릴 수 있는 엔진(내 PC의 FLUX.2 klein)에서는 그림을 함께 보내 생김새를 그대로 지키고,
// 그림을 볼 수 없는 엔진에서는 생김새 설명만 붙인다(비슷하지만 똑같지는 않다).
import { bus, uid } from './util.js';
import { getAsset } from './assets.js';
import { translatePrompt, hasKorean } from '../engines/translate.js';

const KEY = 'smoothie:characters:v1';
/** 한 장면에 함께 넣을 수 있는 캐릭터 수 (FLUX.2 klein 4B 가 참고 그림을 4장까지 받는다) */
export const MAX_CAST = 4;
export const NAME_MAX = 12;
// 번역하는 동안 캐릭터 자리를 지키는 글자. 번역 모델은 이름은 한글로 넣든 로마자로 넣든 엉뚱하게 옮기지만 X·Y 같은 글자는 대체로 그대로 둔다.
const SLOTS = ['X', 'Y', 'Z', 'W'];

let cache = null;
function load() {
  if (cache) return cache;
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '[]');
    cache = Array.isArray(raw) ? raw.filter((c) => c && c.id && c.name) : [];
  } catch {
    cache = [];
  }
  return cache;
}
function persist() {
  try {
    localStorage.setItem(KEY, JSON.stringify(cache));
  } catch {
    /* 저장 공간 부족은 무시 */
  }
  bus.emit('characters:changed');
}

/** @returns {Array<{id:string,name:string,nameEn:string,desc:string,descEn:string,refId:string|null,voice:string,speed:number,created:number}>} */
export const listCharacters = () => [...load()];
export const getCharacter = (id) => load().find((c) => c.id === id) || null;
/** 이 이미지가 어느 캐릭터의 기준 그림인지 (아니면 null) */
export const characterOfAsset = (assetId) => load().find((c) => c.refId === assetId) || null;

// ── 이름

const INITIALS = ['g', 'kk', 'n', 'd', 'tt', 'r', 'm', 'b', 'pp', 's', 'ss', '', 'j', 'jj', 'ch', 'k', 't', 'p', 'h'];
const VOWELS = ['a', 'ae', 'ya', 'yae', 'eo', 'e', 'yeo', 'ye', 'o', 'wa', 'wae', 'oe', 'yo', 'u', 'wo', 'we', 'wi', 'yu', 'eu', 'ui', 'i'];
const FINALS = ['', 'k', 'k', 'k', 'n', 'n', 'n', 't', 'l', 'k', 'm', 'l', 'l', 'l', 'p', 'l', 'm', 'p', 'p', 't', 't', 'ng', 't', 't', 'k', 't', 'p', 't'];

/** 한글 이름을 영어 프롬프트에 쓸 로마자로 바꾼다. 예) 몽이 → Mongi, 한별 → Hanbyeol */
export function romanize(name) {
  let out = '';
  for (const ch of String(name || '')) {
    const code = ch.codePointAt(0) - 0xac00;
    if (code >= 0 && code < 11172) out += INITIALS[Math.floor(code / 588)] + VOWELS[Math.floor((code % 588) / 28)] + FINALS[code % 28];
    else if (/[A-Za-z0-9]/.test(ch)) out += ch;
  }
  return out ? out[0].toUpperCase() + out.slice(1) : 'Character';
}

/** 이름 규칙에 맞는지 본다. 맞으면 null, 아니면 까닭. */
export function nameProblem(name, exceptId = null) {
  const n = String(name || '').trim();
  if (!n) return '이름을 적어 주세요.';
  if (n.length > NAME_MAX) return `이름은 ${NAME_MAX}자까지입니다.`;
  if (/[\s@,.!?"'()[\]{}]/.test(n)) return '이름에는 띄어쓰기와 기호(@ , . 등)를 쓸 수 없습니다.';
  if (load().some((c) => c.id !== exceptId && c.name.toLowerCase() === n.toLowerCase())) return '같은 이름의 캐릭터가 이미 있습니다.';
  return null;
}

// ── 저장·삭제

/**
 * 캐릭터를 새로 만들거나 고친다. 생김새가 한국어면 영어로 한 번 옮겨 저장해 둔다(매번 같은 영어가 나가야 생김새가 덜 흔들린다).
 * descEn 을 직접 주면 그 말을 그대로 쓴다.
 */
export async function saveCharacter({ id = null, name, desc, descEn = '', refId = null, voice = '', speed = 0 }, { signal, onStatus } = {}) {
  const problem = nameProblem(name, id);
  if (problem) throw new Error(problem);
  const d = String(desc || '').trim();
  if (!d) throw new Error('생김새를 적어 주세요. 예) 주황색 아기 여우, 초록 목도리, 큰 갈색 눈');
  let en = String(descEn || '').trim();
  let translated = null;
  if (!en) {
    if (hasKorean(d)) {
      translated = await translatePrompt(d, { signal, onStatus });
      en = translated.text;
    } else en = d;
  }
  const list = load();
  const prev = id ? list.find((c) => c.id === id) : null;
  const n = String(name).trim();
  const rec = {
    id: prev?.id || uid('char'), name: n, nameEn: romanize(n), desc: d, descEn: en.replace(/[.\s]+$/, ''), refId: refId || null,
    voice: String(voice || ''), speed: Number(speed) || 0, // 대본을 읽힐 때 쓸 목소리. 비어 있으면 voiceOf() 가 골라 준다
    created: prev?.created || Date.now(),
  };
  if (prev) list[list.indexOf(prev)] = rec;
  else list.push(rec);
  persist();
  return { character: rec, translated };
}

export function removeCharacter(id) {
  const list = load();
  const i = list.findIndex((c) => c.id === id);
  if (i < 0) return;
  list.splice(i, 1);
  persist();
}

// ── 목소리

// 목소리를 정하지 않은 캐릭터에게 차례로 나눠 줄 목소리(서로 다르게 들리도록 남·여를 번갈아). 값은 tts.js 의 TTS_VOICES 에 있어야 한다.
const AUTO_VOICES = ['M4', 'F2', 'M1', 'F5', 'M2', 'F1', 'M5', 'F4', 'M3', 'F3'];
export const DEFAULT_SPEED = 1.05;

/**
 * 대본에서 이 캐릭터의 대사를 읽을 목소리와 빠르기. 캐릭터 탭에서 정해 두지 않았으면 보관함 순서대로 서로 다른 목소리를 준다.
 * @returns {{voice:string, speed:number, auto:boolean}}
 */
export function voiceOf(character) {
  const i = Math.max(0, load().findIndex((c) => c.id === character?.id));
  return { voice: character?.voice || AUTO_VOICES[i % AUTO_VOICES.length], speed: Number(character?.speed) || DEFAULT_SPEED, auto: !character?.voice };
}

// ── 프롬프트에서 @이름 찾기

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 프롬프트에 나온 캐릭터를 처음 나온 순서대로 돌려준다(겹치지 않게). 긴 이름부터 맞춰 본다: @몽이짱 은 '몽이'가 아니라 '몽이짱'. */
export function findMentions(text, chars = load()) {
  const src = String(text || '');
  if (!src.includes('@') || !chars.length) return [];
  const byLength = [...chars].sort((a, b) => b.name.length - a.name.length);
  const hits = [];
  for (let i = src.indexOf('@'); i >= 0; i = src.indexOf('@', i + 1)) {
    const rest = src.slice(i + 1).toLowerCase();
    const c = byLength.find((x) => rest.startsWith(x.name.toLowerCase()));
    if (c && !hits.includes(c)) hits.push(c);
  }
  return hits;
}

/** 프롬프트의 @이름 을 다른 말로 바꾼다 (긴 이름부터) */
function replaceMentions(text, cast, to) {
  let out = text;
  for (const c of [...cast].sort((a, b) => b.name.length - a.name.length)) {
    out = out.replace(new RegExp('@' + esc(c.name), 'gi'), to(c));
  }
  return out;
}

/** 캐릭터 기준 그림 파일을 읽어 온다 (지워졌으면 null) */
export async function referenceBlob(character) {
  if (!character?.refId) return null;
  const asset = await getAsset(character.refId);
  return asset?.blob || null;
}

/**
 * @이름 이 들어간 프롬프트를 엔진에 보낼 영어 프롬프트로 바꾼다.
 * reference=true 면 "누구는 몇 번째 그림의 캐릭터"라고 적고(그림을 함께 보내는 엔진), 아니면 생김새 설명만 붙인다.
 * style 은 장면 설명 바로 뒤에 붙일 그림체 말(영어).
 * @returns {Promise<null | {prompt:string, cast:object[], refs:Blob[], reference:boolean, dropped:object[], translation:object|null}>}
 *   @이름 이 없으면 null. refs 는 함께 보낼 기준 그림(나온 순서). dropped 는 한 장면 제한을 넘어 빠진 캐릭터.
 */
export async function castPrompt(text, { reference = false, translate = true, style = '', signal, onStatus } = {}) {
  const all = findMentions(text);
  if (!all.length) return null;
  const cast = all.slice(0, MAX_CAST);
  const dropped = all.slice(MAX_CAST);
  // 제한을 넘은 캐릭터는 이름만 남긴다
  let body = replaceMentions(String(text), dropped, (c) => c.nameEn);
  let translation = null;
  if (translate && hasKorean(body)) {
    // 번역하는 동안은 X·Y… 로 자리를 지킨다
    body = replaceMentions(body, cast, (c) => SLOTS[cast.indexOf(c)]);
    translation = await translatePrompt(body, { signal, onStatus });
    body = translation.text;
    cast.forEach((c, i) => { body = body.replace(new RegExp(`\\b${SLOTS[i]}\\b`, 'g'), c.nameEn); });
  } else {
    body = replaceMentions(body, cast, (c) => c.nameEn);
  }
  body = body.replace(/\s+/g, ' ').replace(/[.\s]+$/, '').trim();
  // 번역이 이름을 빠뜨렸으면 장면에 누가 있는지 앞에 적어 준다
  const lost = cast.filter((c) => !new RegExp(`\\b${esc(c.nameEn)}\\b`).test(body));
  if (lost.length) body = `${lost.map((c) => c.nameEn).join(' and ')} in the scene: ${body}`;

  const refs = [];
  const who = [];
  for (const c of cast) {
    const blob = reference ? await referenceBlob(c) : null;
    if (blob) {
      refs.push(blob);
      who.push(`${c.nameEn} is the character in image ${refs.length} (${c.descEn})`);
    } else {
      who.push(`${c.nameEn} is ${c.descEn}`);
    }
  }
  let prompt = `${style ? `${body}, ${style}` : body}. ${who.join('. ')}.`;
  if (refs.length) {
    prompt += ` Keep ${refs.length > 1 ? 'every character' : 'the character'} exactly as in the reference image: same face, colors, fur or hair, outfit details and body proportions.`;
    // 둘 이상이 나오는 장면에서 한 캐릭터가 두 번 그려지는 일이 있었다(실제 모델로 4장 중 2장). 이 문장을 더하니 같은 시드에서 사라졌다.
    if (cast.length > 1) prompt += ' Each character appears only once in the picture.';
  }
  return { prompt, cast, refs, reference: refs.length > 0, dropped, translation };
}
