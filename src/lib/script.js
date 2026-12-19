// 대본 읽기: 글을 줄마다 장면·대사·내레이션·쉼으로 나눈다.
// DOM·저장소에 기대지 않는다(점검에서 바로 부른다). 실제로 만드는 일은 src/ui/script-tab.js 가 한다.
//
// 대본 적는 법
//   # 공원 벤치에 @몽이와 @달이가 앉아 있다     ← 장면 줄: 이 설명으로 그림을 그리고 샷 하나가 된다 ("장면: …" 도 같다)
//   @몽이: 오늘 날씨 좋다!                       ← 대사: 그 캐릭터의 목소리로 읽는다 (@ 없이 "몽이: …" 도 된다)
//   둘은 아이스크림을 먹으러 갔어요.             ← 이름 없는 줄: 내레이션 목소리로 읽는다
//   (쉼 1.5)                                     ← 1.5초 쉰다
//   // 메모                                      ← 읽지 않는다
//   대사 안의 (괄호 속 말)은 읽지 않는다(지문).

/** 한 번에 만들 수 있는 말 줄 수 */
export const SCRIPT_MAX_SAYS = 120;
/** 한 번에 만들 수 있는 장면 수 */
export const SCRIPT_MAX_SCENES = 40;
/** 쉼의 가장 긴 길이(초) */
export const PAUSE_MAX = 10;
/** 이보다 긴 줄은 문장 단위로 나눠 읽는다(자막이 한 화면에 들어가도록) */
export const SAY_SPLIT = 48;

const SCENE_RE = /^(?:#+|(?:장면|씬)\s*[:：])\s*(?:\d+\s*[.):：]\s*)?(.*)$/;
const PAUSE_RE = /^[(（]\s*(?:(?:쉼|쉬기|pause)\s*([\d.]+)?\s*초?|([\d.]+)\s*초\s*(?:쉼|쉬기)?)\s*[)）]$/i;
const SPEAKER_RE = /^(@?)([^\s:：@,.!?()（）[\]"']{1,12})\s*[:：]\s*(.*)$/;

/** 대사에서 읽지 않을 것(괄호 속 지문)을 빼고 다듬는다 */
function spoken(text) {
  return String(text).replace(/[(（][^)）]*[)）]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** 긴 글을 문장 단위로 나눈다. 짧은 문장은 앞 문장에 붙여 한 줄이 SAY_SPLIT 자를 넘지 않게 한다. */
export function splitSentences(text, max = SAY_SPLIT) {
  const t = String(text).trim();
  if (t.length <= max) return t ? [t] : [];
  const parts = t.split(/(?<=[.!?…。！？])\s+/).filter(Boolean);
  const out = [];
  for (const p of parts) {
    const last = out[out.length - 1];
    if (last && last.length + 1 + p.length <= max) out[out.length - 1] = `${last} ${p}`;
    else out.push(p);
  }
  return out;
}

/**
 * @param {string} text 대본
 * @param {Array<{id:string,name:string}>} [chars] 캐릭터 보관함
 * @returns {{
 *   scenes: Array<{prompt:string|null, row:number, lines:Array<{kind:'say'|'pause', who:object|null, text:string, caption:string, seconds:number, row:number}>}>,
 *   notes: string[], says:number, pictures:number, error:string
 * }}
 *   scenes: 장면 줄(#)마다 하나. 장면 줄 없이 시작한 대본은 prompt 가 null 인 묶음 하나로 온다.
 *   row: 대본의 몇 번째 줄에서 왔는지(0부터). notes: 알려 줄 것. error: 이대로는 만들 수 없는 까닭('' 이면 괜찮다).
 */
export function parseScript(text, chars = []) {
  const byName = new Map(chars.map((c) => [c.name.toLowerCase(), c]));
  const scenes = [];
  const notes = [];
  let cur = null;
  const open = (prompt, row) => { cur = { prompt, row, lines: [] }; scenes.push(cur); };
  String(text || '').split(/\r?\n/).forEach((raw, row) => {
    const line = raw.trim();
    if (!line || line.startsWith('//')) return;
    const scene = line.match(SCENE_RE);
    if (scene) {
      const prompt = scene[1].trim();
      if (!prompt) { notes.push(`${row + 1}번째 줄: 장면 줄에 그림 설명이 없어 건너뜁니다. 예) # 공원 벤치에 앉아 있는 강아지`); return; }
      open(prompt, row);
      return;
    }
    if (!cur) open(null, row);
    const pause = line.match(PAUSE_RE);
    if (pause) {
      const sec = Math.min(PAUSE_MAX, Math.max(0.1, Number(pause[1] ?? pause[2]) || 1));
      cur.lines.push({ kind: 'pause', who: null, text: '', caption: '', seconds: sec, row });
      return;
    }
    let who = null;
    let body = line;
    const sp = line.match(SPEAKER_RE);
    if (sp) {
      const found = byName.get(sp[2].toLowerCase());
      if (found) { who = found; body = sp[3]; }
      else if (sp[1]) { // @이름: 인데 그런 캐릭터가 없다 → 내레이션 목소리로 대사만 읽는다
        notes.push(`${row + 1}번째 줄: 「${sp[2]}」 캐릭터가 없어 내레이션 목소리로 읽습니다. 캐릭터 탭에서 만들면 그 캐릭터의 목소리로 읽어요.`);
        body = sp[3];
      }
    }
    const say = spoken(body);
    if (!say) return;
    for (const piece of splitSentences(say)) {
      cur.lines.push({ kind: 'say', who, text: piece, caption: piece.replace(/@(?=\S)/g, ''), seconds: 0, row });
    }
  });

  // 첫 장면 줄 앞에 적은 말은 첫 장면에 넣는다(그림 없이 말만 나오는 구간을 만들지 않는다)
  if (scenes.length > 1 && scenes[0].prompt === null) {
    const lead = scenes.shift();
    scenes[0].lines.unshift(...lead.lines);
    scenes[0].row = Math.min(scenes[0].row, lead.row);
    if (lead.lines.length) notes.push('첫 장면 줄(#) 앞에 적은 말은 첫 장면에 넣었습니다.');
  }
  const says = scenes.reduce((n, s) => n + s.lines.filter((l) => l.kind === 'say').length, 0);
  const pictures = scenes.filter((s) => s.prompt).length;
  let error = '';
  if (!says && !pictures) error = '대본을 적어 주세요. 「예시 넣기」를 누르면 적는 법을 볼 수 있어요.';
  else if (says > SCRIPT_MAX_SAYS) error = `말하는 줄이 너무 많습니다 (${says}줄). 한 번에 ${SCRIPT_MAX_SAYS}줄까지 만들 수 있어요 — 대본을 나눠서 만들어 주세요.`;
  else if (pictures > SCRIPT_MAX_SCENES) error = `장면이 너무 많습니다 (${pictures}개). 한 번에 ${SCRIPT_MAX_SCENES}개까지 만들 수 있어요 — 대본을 나눠서 만들어 주세요.`;
  return { scenes, notes, says, pictures, error };
}

/** 대본에서 row 번째 줄부터 끝까지 (만들다 멈췄을 때 남은 부분만 남기는 데 쓴다) */
export function remainingScript(text, row) {
  return String(text || '').split(/\r?\n/).slice(Math.max(0, row)).join('\n').trim();
}

/** 말소리 길이 어림(초): 만들어 보기 전에 대강의 길이를 보여 주는 데만 쓴다 */
export function estimateSeconds(parsed, gap = 0.35) {
  let sec = 0;
  for (const s of parsed.scenes) {
    let t = 0;
    for (const l of s.lines) t += l.kind === 'pause' ? l.seconds : 0.45 + l.text.replace(/\s/g, '').length * 0.17 + gap;
    sec += s.prompt ? Math.max(2.5, t + 0.9) : t;
  }
  return sec;
}
