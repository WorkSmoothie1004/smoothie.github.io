// 프롬프트 번역 (한국어 → 영어).
// 1) 브라우저에 번역기가 이미 들어 있으면(Chrome 내장 Translator) 그것을 쓰고,
// 2) 없으면 번역 모델을 브라우저 안에서 직접 돌린다 (translate.worker.js).
// 둘 다 안 되면 원문을 그대로 돌려준다. 어떤 경우에도 프롬프트를 번역 서버로 보내지 않는다.

const CACHE_KEY = 'smoothie:translate:v1';
const CACHE_MAX = 200;
const BUILTIN_CHECK_TIMEOUT = 1500; // 내장 번역기가 있는지 묻는 데 쓰는 시간 (일부 브라우저는 답을 안 한다)
const BUILTIN_TIMEOUT = 6000;

export const hasKorean = (s) => /[\u3131-\u318E\uAC00-\uD7A3]/.test(s || '');

// 번역 모델이 자주 놓치는 말(그림 용어·한국 고유어). 번역 결과에 뜻이 빠졌으면 뒤에 덧붙인다.
// [한국어, 덧붙일 영어, 이 중 하나라도 결과에 있으면 이미 반영된 것으로 본다]
const GLOSSARY = [
  ['한옥', 'hanok traditional Korean house', ['hanok', 'korean house', 'korean traditional']],
  ['한복', 'hanbok traditional Korean dress', ['hanbok']],
  ['기와', 'traditional Korean tiled roof', ['tile', 'giwa']],
  ['초가집', 'thatched-roof cottage', ['thatch']],
  ['경복궁', 'Gyeongbokgung palace', ['gyeongbok', 'palace']],
  ['궁궐', 'royal palace', ['palace']],
  ['도깨비', 'dokkaebi Korean goblin', ['dokkaebi', 'goblin']],
  ['구미호', 'nine-tailed fox', ['nine-tailed', 'gumiho', 'fox']],
  ['떡볶이', 'tteokbokki spicy rice cakes', ['tteokbokki', 'rice cake']],
  ['비빔밥', 'bibimbap', ['bibimbap']],
  ['김밥', 'gimbap', ['gimbap', 'kimbap']],
  ['김치', 'kimchi', ['kimchi']],
  ['포장마차', 'Korean street food tent stall', ['street food', 'stall', 'pojangmacha']],
  ['서울', 'Seoul', ['seoul']],
  ['부산', 'Busan', ['busan']],
  ['제주', 'Jeju island', ['jeju']],
  ['한강', 'Han River', ['han river']],
  ['네온사인', 'neon signs', ['neon sign', 'neon light']],
  ['네온', 'neon', ['neon']],
  ['사이버펑크', 'cyberpunk', ['cyberpunk']],
  ['스팀펑크', 'steampunk', ['steampunk']],
  ['레트로', 'retro', ['retro']],
  ['빈티지', 'vintage', ['vintage']],
  ['파스텔', 'pastel colors', ['pastel']],
  ['수채화', 'watercolor painting', ['watercolor', 'watercolour']],
  ['유화', 'oil painting', ['oil paint']],
  ['수묵화', 'ink wash painting', ['ink wash', 'ink paint']],
  ['픽셀아트', 'pixel art', ['pixel art']],
  ['픽셀 아트', 'pixel art', ['pixel art']],
  ['로우폴리', 'low poly', ['low poly', 'low-poly']],
  ['아이소메트릭', 'isometric', ['isometric']],
  ['애니메이션', 'anime style', ['anime', 'animation', 'animated']],
  ['지브리', 'Studio Ghibli style', ['ghibli']],
  ['실사', 'photorealistic', ['photorealistic', 'realistic', 'photo']],
  ['시네마틱', 'cinematic', ['cinematic']],
  ['영화 같은', 'cinematic', ['cinematic', 'movie', 'film']],
  ['보케', 'bokeh', ['bokeh']],
  ['아웃포커스', 'shallow depth of field, bokeh', ['bokeh', 'depth of field', 'out of focus']],
  ['역광', 'backlit', ['backlit', 'backlight', 'back light']],
  ['골든아워', 'golden hour', ['golden hour']],
  ['클로즈업', 'close-up', ['close-up', 'closeup', 'close up']],
  ['광각', 'wide-angle lens', ['wide angle', 'wide-angle']],
  ['항공', 'aerial view', ['aerial', 'air', 'drone', 'bird']],
  ['드론', 'drone shot', ['drone']],
  ['실루엣', 'silhouette', ['silhouette']],
  ['은하수', 'Milky Way', ['milky way', 'galaxy']],
  ['오로라', 'aurora borealis', ['aurora', 'northern lights']],
  ['벚꽃', 'cherry blossoms', ['cherry blossom', 'cherry tree']],
  ['단풍', 'autumn maple leaves', ['autumn', 'maple', 'fall leaves', 'foliage']],
  ['노을', 'sunset glow', ['sunset', 'glow', 'dusk', 'twilight']],
  ['석양', 'sunset', ['sunset', 'setting sun']],
  ['일출', 'sunrise', ['sunrise', 'rising sun', 'dawn']],
  ['무지개', 'rainbow', ['rainbow']],
  ['안개', 'fog', ['fog', 'mist', 'haze']],
  ['번개', 'lightning', ['lightning', 'thunder']],
  ['눈보라', 'snowstorm', ['snowstorm', 'blizzard']],
  ['우주복', 'spacesuit', ['spacesuit', 'space suit']],
  ['우주비행사', 'astronaut', ['astronaut']],
  ['로봇', 'robot', ['robot']],
  ['용', 'dragon', ['dragon']],
  // 캐릭터 생김새에 자주 쓰는 말 (번역 모델이 품종·소품 이름을 자주 틀린다)
  ['허스키', 'husky', ['husky']],
  ['시바견', 'Shiba Inu', ['shiba']],
  ['코기', 'corgi', ['corgi']],
  ['푸들', 'poodle', ['poodle']],
  ['리트리버', 'retriever', ['retriever']],
  ['포메라니안', 'Pomeranian', ['pomeranian']],
  ['말티즈', 'Maltese dog', ['maltese']],
  ['햄스터', 'hamster', ['hamster']],
  ['수달', 'otter', ['otter']],
  ['너구리', 'raccoon', ['raccoon', 'racoon']],
  ['고슴도치', 'hedgehog', ['hedgehog']],
  ['펭귄', 'penguin', ['penguin']],
  ['판다', 'panda', ['panda']],
  ['안경', 'glasses', ['glasses', 'spectacles']],
  ['리본', 'ribbon bow', ['ribbon', 'bow']],
  ['잠옷', 'pajamas', ['pajama', 'pyjama']],
  ['목도리', 'scarf', ['scarf']],
  ['후드티', 'hoodie', ['hoodie', 'hood']],
  ['속눈썹', 'eyelashes', ['eyelash', 'lashes']],
  ['펠트', 'felt texture', ['felt']],
  ['봉제인형', 'plush toy', ['plush', 'stuffed']],
];

/** 결과에 빠진 핵심어를 뒤에 덧붙인다. */
export function applyGlossary(source, translated) {
  const low = translated.toLowerCase();
  const extra = [];
  for (const [ko, en, hints] of GLOSSARY) {
    if (ko.length < 2) {
      // 한 글자 낱말('용')은 다른 말의 일부일 수 있으니 따로 떨어져 있을 때만
      if (!new RegExp(`(^|[\\s,])${ko}(이|가|은|는|을|를|의|과|와|도)?(?=[\\s,.]|$)`).test(source)) continue;
    } else if (!source.includes(ko)) continue;
    if (hints.some((h) => low.includes(h)) || extra.some((x) => x.toLowerCase().includes(hints[0]))) continue;
    extra.push(en);
  }
  return extra.length ? `${translated}, ${extra.join(', ')}` : translated;
}

/**
 * 프롬프트를 쉼표·줄바꿈 단위로 나누고, 그 안에서 다시 한국어 부분과 그 밖(영어·숫자)으로 나눈다.
 * 번역 모델은 한국어와 영어가 섞인 문장을 잘 못 옮기므로 한국어 부분만 번역한다.
 * @returns {{text: string, ko: boolean}[][]} 조각(쉼표 단위)들의 배열. 각 조각은 연속 구간의 배열.
 */
export function splitPrompt(text) {
  return text
    .split(/[,\n;|]+|(?<=[.!?。])\s+/)
    .map((c) => c.trim())
    .filter(Boolean)
    .map((chunk) => {
      const runs = [];
      for (const word of chunk.split(/\s+/)) {
        const ko = hasKorean(word);
        const neutral = !/[A-Za-z\u3131-\u318E\uAC00-\uD7A3]/.test(word); // 숫자·기호만 있는 낱말은 앞 구간에 붙인다
        const last = runs[runs.length - 1];
        if (last && (neutral || last.ko === ko)) last.text += ' ' + word;
        else runs.push({ text: word, ko: neutral ? false : ko });
      }
      return runs;
    });
}

const tidy = (s) => s.replace(/\s+/g, ' ').replace(/\s+([,.])/g, '$1').replace(/[.。]+$/g, '').trim();

// ───────── 캐시: 같은 프롬프트는 같은 영어가 되게 한다 (시드 재현에 필요) ─────────
let cache = null;
function loadCache() {
  if (cache) return cache;
  try {
    cache = new Map(JSON.parse(localStorage.getItem(CACHE_KEY) || '[]'));
  } catch {
    cache = new Map();
  }
  return cache;
}
function remember(src, value) {
  const c = loadCache();
  c.delete(src);
  c.set(src, value);
  while (c.size > CACHE_MAX) c.delete(c.keys().next().value);
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify([...c]));
  } catch {
    /* 저장 공간 부족은 무시 */
  }
}

// ───────── 1) 브라우저 내장 번역기 ─────────
let builtin = null;
let builtinOff = false; // 한 번 실패하거나 답이 없으면 이 방문 동안은 다시 묻지 않는다
const within = (promise, ms) => Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error('시간 초과')), ms))]);

async function translateBuiltin(text) {
  const T = globalThis.Translator;
  if (builtinOff || !T?.availability || !T?.create) return null;
  const opts = { sourceLanguage: 'ko', targetLanguage: 'en' };
  try {
    if (!builtin) {
      // 언어 팩이 이미 있을 때만 쓴다 (새로 받아야 하면 사용자 모르게 내려받게 되므로 쓰지 않는다)
      if ((await within(T.availability(opts), BUILTIN_CHECK_TIMEOUT)) !== 'available') { builtinOff = true; return null; }
      builtin = await within(T.create(opts), BUILTIN_TIMEOUT);
    }
    const out = await within(builtin.translate(text), BUILTIN_TIMEOUT);
    if (typeof out === 'string' && out.trim()) return out;
  } catch (e) {
    console.warn('[translate] 내장 번역기를 쓸 수 없어 번역 모델로 넘어갑니다:', e?.message || e);
  }
  builtin = null;
  builtinOff = true;
  return null;
}

// ───────── 2) 브라우저에서 도는 번역 모델 ─────────
let worker = null;
let seq = 0;
const pending = new Map();
let onModelProgress = null;

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./translate.worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => {
    const m = e.data;
    if (m.type === 'progress') onModelProgress?.(m.total ? Math.round((m.loaded / m.total) * 100) : 0);
    else if (m.type === 'result') { pending.get(m.id)?.resolve(m.texts); pending.delete(m.id); }
    else if (m.type === 'error') { pending.get(m.id)?.reject(new Error(m.message)); pending.delete(m.id); }
  };
  worker.onerror = (e) => {
    for (const p of pending.values()) p.reject(new Error(e.message || '번역 워커 오류'));
    pending.clear();
    worker = null;
  };
  return worker;
}

function runModel(texts) {
  const w = getWorker();
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    w.postMessage({ id, texts });
  });
}

/** 구간 전체가 사전에 있는 말이면 모델 없이 바로 옮긴다 (모델은 낱말 하나짜리 입력을 자주 틀린다). 예) '수채화', '지브리 스타일' */
export function directTerm(text) {
  const t = text.trim();
  const find = (k) => GLOSSARY.find(([ko]) => ko === k)?.[1];
  const hit = find(t);
  if (hit) return hit;
  const m = t.match(/^(.+?)\s*(스타일|풍|느낌|화풍|그림체)(으로|로)?$/);
  const base = m && find(m[1].trim());
  if (base) return /style$/i.test(base) ? base : `${base} style`;
  return null;
}

async function translateWithModel(text, onStatus) {
  const chunks = splitPrompt(text);
  const koRuns = chunks.flat().filter((r) => r.ko);
  for (const r of koRuns) r.en = directTerm(r.text);
  const todo = koRuns.filter((r) => !r.en);
  if (todo.length) {
    onModelProgress = (pct) => onStatus?.(`번역 모델을 내려받는 중… ${pct}% (처음 한 번만, 약 120MB)`);
    const out = await runModel(todo.map((r) => r.text));
    todo.forEach((r, i) => (r.en = tidy(out[i] || '')));
    if (todo.every((r) => !r.en)) throw new Error('번역 결과가 비어 있습니다');
  }
  return chunks
    .map((runs) => runs.map((r) => (r.ko ? r.en : r.text)).filter(Boolean).join(', '))
    .filter(Boolean)
    .join(', ');
}

/**
 * 한국어가 섞인 프롬프트를 영어로 옮긴다.
 * @returns {Promise<{text: string, via: 'none'|'cache'|'builtin'|'model'|'failed'}>}
 *   via 'none' = 한국어가 없어 그대로, 'failed' = 번역을 못 해 원문 그대로.
 */
export async function translatePrompt(text, { onStatus, signal } = {}) {
  const src = (text || '').trim();
  if (!hasKorean(src)) return { text: src, via: 'none' };
  const hit = loadCache().get(src);
  if (hit) return { text: hit, via: 'cache' };
  const aborted = () => {
    if (signal?.aborted) throw Object.assign(new Error('취소했습니다'), { name: 'AbortError' });
  };
  onStatus?.('프롬프트를 영어로 옮기는 중…');
  let out = await translateBuiltin(src);
  let via = 'builtin';
  aborted();
  if (!out) {
    try {
      out = await translateWithModel(src, onStatus);
      via = 'model';
    } catch (e) {
      console.warn('[translate] 번역 모델 실패', e);
      aborted();
      return { text: src, via: 'failed' };
    }
  }
  aborted();
  const result = applyGlossary(src, tidy(out));
  remember(src, result);
  return { text: result, via };
}
