// 이웃추가 도우미 — 진행 관리
// 대기열에서 한 명씩 꺼내 이웃추가 화면을 열고, 결과를 기록한 뒤,
// 정해 둔 간격만큼 쉬었다가 다음 사람으로 넘어갑니다.

const LIMITS = {
  dailyMax: 100, // 하루 신청 횟수 상한 (설정에서 이보다 크게 둘 수 없음)
  intervalMinSec: 15, // 신청 사이 최소 간격
  jobTimeoutSec: 45, // 한 명 처리에 걸리는 최대 시간
  maxConsecFail: 3, // 연속으로 실패하면 스스로 멈춤
  logMax: 500,
};

const DEFAULT_SETTINGS = {
  mode: 'both', // 'both' = 서로이웃, 'oneway' = 이웃
  fallbackOneway: false,
  message: '',
  dailyLimit: 30,
  intervalSec: 30,
  dryRun: false,
  myId: '',
};

const HOSTS = [
  'https://m.blog.naver.com/*',
  'https://blog.naver.com/*',
  'https://section.blog.naver.com/*',
  'https://search.naver.com/*',
];

const formUrl = (id) => 'https://m.blog.naver.com/BuddyAddForm.naver?blogId=' + encodeURIComponent(id);
const searchUrl = (kw) => 'https://search.naver.com/search.naver?ssc=tab.blog.all&query=' + encodeURIComponent(kw);

// ---------- 저장소 ----------
const dateKey = (d = new Date()) =>
  d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');

async function load() {
  const s = await chrome.storage.local.get(['settings', 'queue', 'history', 'fails', 'log', 'run', 'daily']);
  const settings = Object.assign({}, DEFAULT_SETTINGS, s.settings || {});
  settings.dailyLimit = Math.min(LIMITS.dailyMax, Math.max(1, Number(settings.dailyLimit) || DEFAULT_SETTINGS.dailyLimit));
  settings.intervalSec = Math.max(LIMITS.intervalMinSec, Number(settings.intervalSec) || DEFAULT_SETTINGS.intervalSec);
  const today = dateKey();
  return {
    settings,
    queue: Array.isArray(s.queue) ? s.queue : [],
    history: s.history || {},
    fails: s.fails || {},
    log: Array.isArray(s.log) ? s.log : [],
    run: Object.assign({ active: false, note: '', job: null, consecFail: 0, nextAt: 0 }, s.run || {}),
    daily: s.daily && s.daily.date === today ? s.daily : { date: today, count: 0 },
  };
}
const save = (obj) => chrome.storage.local.set(obj);

// 여러 일이 동시에 저장소를 고치지 않도록 줄을 세웁니다.
let chain = Promise.resolve();
const locked = (fn) => {
  const p = chain.then(fn, fn);
  chain = p.catch(() => {});
  return p;
};

// ---------- 아이디 다루기 ----------
const RESERVED = new Set([
  'postview', 'postlist', 'prologue', 'guestbook', 'api', 'rego', 'market', 'clip', 'moment',
  'section', 'mylog', 'buddyaddform', 'buddyadd', 'search', 'recommendation', 'feed', 'common',
]);
const cleanId = (raw) => {
  const id = String(raw || '').trim().toLowerCase();
  if (!/^[a-z0-9_-]{3,30}$/.test(id) || RESERVED.has(id)) return null;
  return id;
};

function parseIds(text) {
  const out = [];
  const push = (v) => {
    const id = cleanId(v);
    if (id && !out.includes(id)) out.push(id);
  };
  for (const piece of String(text || '').split(/[\s,;]+/)) {
    if (!piece) continue;
    let m;
    if ((m = piece.match(/[?&]blogId=([A-Za-z0-9_-]+)/i))) push(m[1]);
    else if ((m = piece.match(/blog\.naver\.com\/([A-Za-z0-9_-]+)(?=[/?#]|$)/i))) push(m[1]);
    else if ((m = piece.match(/^(?:https?:\/\/)?([A-Za-z0-9_-]+)\.blog\.me/i))) push(m[1]);
    else if (!/[/.:]/.test(piece)) push(piece.replace(/^@/, ''));
  }
  return out;
}

// 탭 안에서 실행: 화면에 보이는 블로그 링크에서 아이디만 뽑습니다.
function collectInPage() {
  const ids = [];
  const add = (v) => {
    const id = String(v || '').toLowerCase();
    if (/^[a-z0-9_-]{3,30}$/.test(id) && !ids.includes(id)) ids.push(id);
  };
  for (const a of document.querySelectorAll('a[href]')) {
    const href = a.href || '';
    if (!/^https?:\/\/(m\.)?blog\.naver\.com\//i.test(href)) continue;
    let m;
    if ((m = href.match(/[?&]blogId=([A-Za-z0-9_-]+)/i))) add(m[1]);
    else if ((m = href.match(/blog\.naver\.com\/([A-Za-z0-9_-]+)(?=[/?#]|$)/i))) add(m[1]);
  }
  return ids;
}

async function scanTab(tabId) {
  let frames;
  try {
    frames = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: collectInPage });
  } catch (e) {
    try {
      frames = await chrome.scripting.executeScript({ target: { tabId }, func: collectInPage });
    } catch (e2) {
      return [];
    }
  }
  const out = [];
  for (const f of frames || []) for (const id of f.result || []) if (cleanId(id) && !out.includes(id)) out.push(id);
  return out;
}

async function addIds(ids, source) {
  return locked(async () => {
    const s = await load();
    const mine = cleanId(s.settings.myId);
    let added = 0;
    let known = 0;
    for (const raw of ids) {
      const id = cleanId(raw);
      if (!id || id === mine) continue;
      if (s.queue.includes(id) || s.history[id]) {
        known++;
        continue;
      }
      s.queue.push(id);
      added++;
    }
    await save({ queue: s.queue });
    await badge();
    return { added, known, source };
  });
}

// ---------- 표시 ----------
async function badge() {
  const s = await load();
  const text = s.run.active ? String(s.queue.length + (s.run.job ? 1 : 0)) : '';
  await chrome.action.setBadgeBackgroundColor({ color: '#0a7d33' });
  await chrome.action.setBadgeText({ text });
}

async function openPanel() {
  const url = chrome.runtime.getURL('panel.html');
  const tabs = await chrome.tabs.query({ url });
  if (tabs.length) {
    await chrome.tabs.update(tabs[0].id, { active: true });
    await chrome.windows.update(tabs[0].windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url });
  }
}

// ---------- 진행 ----------
async function start() {
  return locked(async () => {
    const s = await load();
    if (s.run.active) return { ok: true };
    if (!s.queue.length) {
      await save({ run: Object.assign(s.run, { active: false, note: '추가할 사람이 없어요. 먼저 목록을 채워 주세요.' }) });
      return { ok: false };
    }
    await save({ run: { active: true, note: '', job: null, consecFail: 0, nextAt: 0, startedAt: Date.now() } });
    await badge();
    return { ok: true, go: true };
  }).then(async (r) => {
    if (r.go) await step();
    return r;
  });
}

async function stop(note) {
  return locked(() => stopInner(note || '멈췄어요.'));
}

async function stopInner(note) {
  const s = await load();
  const job = s.run.job;
  await chrome.alarms.clear('next');
  await chrome.alarms.clear('watchdog');
  if (job) {
    if (job.stage === 'opened') {
      // 아직 확인을 누르기 전이면 다시 대기열 맨 앞으로 돌려놓습니다.
      if (!s.queue.includes(job.id)) s.queue.unshift(job.id);
    } else {
      // 확인을 누른 직후라면 신청이 나갔을 수 있으므로, 다시 신청하지 않도록 적어 둡니다.
      const at = Date.now();
      s.history[job.id] = { status: 'unknown', at };
      s.daily.count += 1;
      const entry = { at, id: job.id, status: 'unknown', label: LABEL.unknown, detail: '확인을 누른 직후에 멈춰서 결과를 보지 못했어요.' };
      if (job.kind) entry.kind = job.kind;
      s.log.unshift(entry);
    }
    try {
      await chrome.tabs.remove(job.tabId);
    } catch (e) {}
  }
  await save({
    queue: s.queue,
    history: s.history,
    daily: s.daily,
    log: s.log,
    run: { active: false, note, job: null, consecFail: 0, nextAt: 0, stoppedAt: Date.now() },
  });
  await badge();
}

async function step() {
  return locked(async () => {
    const s = await load();
    if (!s.run.active || s.run.job) return;
    if (s.daily.count >= s.settings.dailyLimit) {
      return stopInner('오늘 정해 둔 ' + s.settings.dailyLimit + '명을 모두 신청했어요. 내일 이어서 할 수 있어요.');
    }
    let id = null;
    while (s.queue.length) {
      const c = s.queue.shift();
      if (!s.history[c]) {
        id = c;
        break;
      }
    }
    if (!id) {
      await save({ queue: [] });
      return stopInner('목록에 있는 사람을 모두 처리했어요.');
    }
    const token = Math.random().toString(36).slice(2) + Date.now().toString(36);
    const tab = await chrome.tabs.create({ url: formUrl(id) + '#nbh=' + token, active: false });
    s.run.job = { id, token, tabId: tab.id, stage: 'opened', openedAt: Date.now() };
    s.run.nextAt = 0;
    await save({ queue: s.queue, run: s.run });
    await chrome.alarms.create('watchdog', { when: Date.now() + LIMITS.jobTimeoutSec * 1000 });
    await badge();
  });
}

const LABEL = {
  ok: '신청 완료',
  already: '이미 이웃이거나 신청 중',
  skipped: '건너뜀',
  unknown: '확인 필요',
  dry: '테스트(누르지 않음)',
  layout: '화면을 알아보지 못함',
  timeout: '시간 초과',
  error: '오류',
  login: '로그인 필요',
  captcha: '보안 문자',
  limit: '네이버 한도 도달',
};

async function finish(token, result) {
  let goNext = false;
  await locked(async () => {
    const s = await load();
    const job = s.run.job;
    if (!job || (token && job.token !== token)) return;
    const st = result.status;
    const entry = {
      at: Date.now(),
      id: job.id,
      status: st,
      label: LABEL[st] || st,
      detail: String(result.detail || '').slice(0, 160),
    };
    if (result.kind || job.kind) entry.kind = result.kind || job.kind;
    if (result.diag) entry.diag = result.diag;
    s.log.unshift(entry);
    if (s.log.length > LIMITS.logMax) s.log.length = LIMITS.logMax;

    const pressed = job.stage !== 'opened'; // 확인 버튼을 이미 눌렀는지
    const requeueFront = () => {
      if (!s.queue.includes(job.id)) s.queue.unshift(job.id);
    };
    if (pressed) {
      if (st === 'limit') requeueFront(); // 네이버가 받아 주지 않았으니 다음에 다시
      else s.history[job.id] = { status: ['ok', 'already', 'skipped'].includes(st) ? st : 'unknown', at: entry.at };
    } else if (['login', 'captcha', 'limit', 'dry'].includes(st)) {
      requeueFront(); // 이 사람 탓이 아니므로 맨 앞에 그대로 둡니다.
    } else if (['layout', 'timeout', 'error'].includes(st)) {
      // 한 번은 맨 뒤로 보내 다시 해 보고, 또 안 되면 접습니다.
      s.fails[job.id] = (s.fails[job.id] || 0) + 1;
      if (s.fails[job.id] < 2) {
        if (!s.queue.includes(job.id)) s.queue.push(job.id);
      } else {
        s.history[job.id] = { status: 'failed', at: entry.at };
      }
    } else {
      s.history[job.id] = { status: st, at: entry.at };
    }

    // 확인 버튼을 눌러 신청이 나갔을 수 있는 경우만 오늘 횟수에 넣습니다.
    if (pressed && ['ok', 'unknown', 'timeout', 'error'].includes(st)) s.daily.count += 1;

    const failed = ['layout', 'timeout', 'error', 'unknown'].includes(st);
    s.run.consecFail = failed ? (s.run.consecFail || 0) + 1 : 0;

    const keepTab = ['dry', 'captcha', 'login'].includes(st);
    await chrome.alarms.clear('watchdog');
    if (keepTab) {
      try {
        await chrome.tabs.update(job.tabId, { active: true });
      } catch (e) {}
    } else {
      try {
        await chrome.tabs.remove(job.tabId);
      } catch (e) {}
    }
    s.run.job = null;
    await save({ queue: s.queue, history: s.history, fails: s.fails, log: s.log, daily: s.daily, run: s.run });

    let stopNote = null;
    if (st === 'dry') stopNote = '테스트를 마쳤어요. 열린 탭에서 초록·주황 테두리를 확인해 보세요. 실제로 신청하려면 테스트 모드를 끄고 시작하세요.';
    else if (st === 'login') stopNote = '네이버 로그인이 필요해요. 로그인한 뒤 다시 시작해 주세요.';
    else if (st === 'captcha') stopNote = '네이버가 보안 문자 입력을 요청했어요. 직접 확인한 뒤, 시간을 두고 다시 시작해 주세요.';
    else if (st === 'limit') stopNote = '네이버에서 오늘은 더 신청할 수 없다고 해요. 내일 이어서 해 주세요.';
    else if (s.run.consecFail >= LIMITS.maxConsecFail)
      stopNote = '연속으로 ' + LIMITS.maxConsecFail + '번 확인하지 못해 멈췄어요. 네이버 화면이 바뀌었을 수 있어요. 아래 기록의 "진단 정보 복사"를 눌러 알려 주세요.';

    if (stopNote) {
      await stopInner(stopNote);
      return;
    }
    if (!s.queue.length) {
      await stopInner('목록에 있는 사람을 모두 처리했어요.');
      return;
    }
    if (s.daily.count >= s.settings.dailyLimit) {
      await stopInner('오늘 정해 둔 ' + s.settings.dailyLimit + '명을 모두 신청했어요. 내일 이어서 할 수 있어요.');
      return;
    }
    const when = Date.now() + s.settings.intervalSec * 1000;
    s.run.nextAt = when;
    await save({ run: s.run });
    await chrome.alarms.create('next', { when });
    await badge();
    goNext = true;
  });
  return goNext;
}

// ---------- 이벤트 ----------
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'next') step();
  if (alarm.name === 'watchdog') {
    load().then((s) => {
      const job = s.run.job;
      if (!job) return;
      finish(job.token, {
        status: 'timeout',
        detail: job.stage === 'opened' ? '화면이 제때 열리지 않았어요.' : '확인을 누른 뒤 응답이 없었어요.',
      });
    });
  }
});

// 진행 중인 탭이 권한 밖 주소(예: 로그인 화면)로 넘어갔는지 살핍니다.
chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status !== 'complete') return;
  load().then((s) => {
    const job = s.run.job;
    if (!job || job.tabId !== tabId) return;
    const url = tab.url || '';
    if (/^https:\/\/m\.blog\.naver\.com\//.test(url)) return; // 화면 안 스크립트가 알아서 보고합니다.
    if (job.stage === 'opened' && !url) {
      // 주소를 볼 수 없는 곳(권한 밖)으로 갔다면 대개 로그인 화면입니다.
      finish(job.token, { status: 'login', detail: '이웃추가 화면 대신 로그인 화면으로 넘어간 것 같아요.' });
    } else if (job.stage === 'opened') {
      let where = '';
      try {
        const u = new URL(url);
        where = u.host + u.pathname;
      } catch (e) {}
      finish(job.token, {
        status: 'layout',
        detail: '이웃추가 화면 대신 다른 화면으로 넘어갔어요.',
        diag: { movedTo: where },
      });
    } else {
      finish(job.token, { status: 'ok', detail: '신청 후 다른 화면으로 넘어갔어요.' });
    }
  });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  load().then((s) => {
    const job = s.run.job;
    if (!job || job.tabId !== tabId) return;
    finish(job.token, {
      status: job.stage === 'opened' ? 'error' : 'unknown',
      detail: '진행 중인 탭이 닫혔어요.',
    });
  });
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    // --- 이웃추가 화면에서 오는 메시지 ---
    if (msg.type === 'hello' || msg.type === 'stage' || msg.type === 'result') {
      const s = await load();
      const job = s.run.job;
      const mine = !!(job && sender.tab && sender.tab.id === job.tabId && msg.token === job.token);
      if (msg.type === 'hello') {
        if (!mine || !s.run.active) return { active: false };
        return {
          active: true,
          stage: job.stage,
          settings: {
            mode: s.settings.mode,
            fallbackOneway: s.settings.fallbackOneway,
            message: s.settings.message,
            dryRun: s.settings.dryRun,
          },
        };
      }
      if (!mine) return { ok: false };
      if (msg.type === 'stage') {
        return locked(async () => {
          const cur = await load();
          if (!cur.run.job || cur.run.job.token !== msg.token || cur.run.job.stage !== 'opened') return { ok: false };
          cur.run.job.stage = msg.stage;
          if (msg.kind) cur.run.job.kind = msg.kind;
          await save({ run: cur.run });
          return { ok: true };
        });
      }
      await finish(msg.token, msg.result || { status: 'error', detail: '결과가 비어 있어요.' });
      return { ok: true };
    }

    // --- 조작 화면에서 오는 메시지 ---
    if (msg.type === 'start') return start();
    if (msg.type === 'stop') {
      await stop('멈췄어요. 다시 시작하면 이어서 진행해요.');
      return { ok: true };
    }
    if (msg.type === 'toggle') {
      const s = await load();
      if (s.run.active) await stop('멈췄어요. 다시 시작하면 이어서 진행해요.');
      else await start();
      return { ok: true };
    }
    if (msg.type === 'addText') return addIds(parseIds(msg.text), 'text');
    if (msg.type === 'removeId')
      return locked(async () => {
        const s = await load();
        await save({ queue: s.queue.filter((q) => q !== msg.id) });
        return { ok: true };
      });
    if (msg.type === 'clearQueue') {
      await locked(() => save({ queue: [] }));
      return { ok: true };
    }
    if (msg.type === 'clearLog') {
      await locked(() => save({ log: [] }));
      return { ok: true };
    }
    if (msg.type === 'clearHistory') {
      await locked(() => save({ history: {}, fails: {} }));
      return { ok: true };
    }
    if (msg.type === 'collectOpen') {
      const tabs = await chrome.tabs.query({ url: HOSTS });
      const found = [];
      for (const t of tabs) for (const id of await scanTab(t.id)) if (!found.includes(id)) found.push(id);
      const r = await addIds(found, 'open');
      return Object.assign(r, { tabs: tabs.length, found: found.length });
    }
    if (msg.type === 'collectKeyword') {
      const kw = String(msg.keyword || '').trim();
      if (!kw) return { added: 0, known: 0, found: 0, empty: true };
      const tab = await chrome.tabs.create({ url: searchUrl(kw), active: false });
      let found = [];
      try {
        const end = Date.now() + 20000;
        while (Date.now() < end) {
          await new Promise((r) => setTimeout(r, 1000));
          const cur = await chrome.tabs.get(tab.id).catch(() => null);
          if (!cur) break;
          if (cur.status !== 'complete') continue;
          found = await scanTab(tab.id);
          if (found.length) break;
        }
      } finally {
        try {
          await chrome.tabs.remove(tab.id);
        } catch (e) {}
      }
      const r = await addIds(found, 'keyword');
      return Object.assign(r, { found: found.length });
    }
    if (msg.type === 'limits') return { limits: LIMITS, defaults: DEFAULT_SETTINGS };
    return null;
  })()
    .then((r) => sendResponse(r))
    .catch((e) => sendResponse({ error: String(e && e.message ? e.message : e) }));
  return true;
});

chrome.action.onClicked.addListener(() => openPanel());
chrome.commands.onCommand.addListener((cmd) => {
  if (cmd === 'open-panel') openPanel();
  if (cmd === 'toggle-run') load().then((s) => (s.run.active ? stop('멈췄어요. 다시 시작하면 이어서 진행해요.') : start()));
});
chrome.runtime.onInstalled.addListener((d) => {
  if (d.reason === 'install') openPanel();
});

// 브라우저를 껐다 켰을 때: 진행 중이던 탭은 사라졌으므로 깔끔하게 멈춤 상태로 돌립니다.
chrome.runtime.onStartup.addListener(() => {
  locked(async () => {
    const s = await load();
    if (s.run.active) await stopInner('브라우저가 다시 켜져서 멈춰 두었어요. 시작을 누르면 이어서 진행해요.');
  });
});
