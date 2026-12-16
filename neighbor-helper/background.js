// 이웃추가 도우미 — 진행 관리 (PC 확장 프로그램)
// 대기열에서 한 명씩 꺼내 이웃추가 화면을 탭으로 열고, 결과를 기록한 뒤,
// 정해 둔 간격만큼 쉬었다가 다음 사람으로 넘어갑니다.
// 누구를 고르고 결과를 어떻게 적는지의 규칙은 lib.js 에 있습니다.
importScripts('lib.js');
const L = NBH_LIB;

const HOSTS = [
  'https://m.blog.naver.com/*',
  'https://blog.naver.com/*',
  'https://section.blog.naver.com/*',
  'https://search.naver.com/*',
];
const KEYS = ['settings', 'queue', 'history', 'fails', 'log', 'run', 'daily'];
const STOPPED = '멈췄어요. 다시 시작하면 이어서 진행해요.';

const load = async () => L.normalizeState(await chrome.storage.local.get(KEYS));
// 설정은 조작 화면이 직접 저장하므로 여기서는 덮어쓰지 않습니다.
const save = (s) =>
  chrome.storage.local.set({ queue: s.queue, history: s.history, fails: s.fails, log: s.log, run: s.run, daily: s.daily });

// 여러 일이 동시에 저장소를 고치지 않도록 줄을 세웁니다.
let chain = Promise.resolve();
const locked = (fn) => {
  const p = chain.then(fn, fn);
  chain = p.catch(() => {});
  return p;
};

const closeTab = async (tabId) => {
  try {
    await chrome.tabs.remove(tabId);
  } catch (e) {}
};

async function badge(s) {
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

// ---------- 모으기 ----------
async function scanTab(tabId) {
  let frames;
  try {
    frames = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: L.collectIds });
  } catch (e) {
    try {
      frames = await chrome.scripting.executeScript({ target: { tabId }, func: L.collectIds });
    } catch (e2) {
      return [];
    }
  }
  const out = [];
  for (const f of frames || []) for (const id of f.result || []) if (L.cleanId(id) && !out.includes(id)) out.push(id);
  return out;
}

const addIds = (ids) =>
  locked(async () => {
    const s = await load();
    const r = L.addIds(s, ids);
    await save(s);
    await badge(s);
    return r;
  });

// ---------- 진행 ----------
// (잠금 안에서 부릅니다)
async function stopInner(s, note) {
  await chrome.alarms.clear('next');
  await chrome.alarms.clear('watchdog');
  const job = L.applyStop(s, note, Date.now());
  if (job) await closeTab(job.tabId);
  await save(s);
  await badge(s);
}

const stop = (note) => locked(async () => stopInner(await load(), note));

async function start() {
  const go = await locked(async () => {
    const s = await load();
    if (s.run.active) return false;
    if (!s.queue.length) {
      s.run.note = '추가할 사람이 없어요. 먼저 목록을 채워 주세요.';
      await save(s);
      return false;
    }
    s.run = { active: true, note: '', job: null, consecFail: 0, nextAt: 0, startedAt: Date.now() };
    await save(s);
    await badge(s);
    return true;
  });
  if (go) await step();
  return { ok: go };
}

const step = () =>
  locked(async () => {
    const s = await load();
    if (!s.run.active || s.run.job) return;
    const pick = L.pickNext(s);
    if (!pick.id) return stopInner(s, pick.stopNote);
    const token = Math.random().toString(36).slice(2) + Date.now().toString(36);
    const tab = await chrome.tabs.create({ url: L.formUrl(pick.id) + '#nbh=' + token, active: false });
    s.run.job = { id: pick.id, token, tabId: tab.id, stage: 'opened', openedAt: Date.now() };
    s.run.nextAt = 0;
    await save(s);
    await chrome.alarms.create('watchdog', { when: Date.now() + L.LIMITS.jobTimeoutSec * 1000 });
    await badge(s);
  });

const finish = (token, result) =>
  locked(async () => {
    const s = await load();
    const job = s.run.job;
    if (!job || (token && job.token !== token)) return;
    await chrome.alarms.clear('watchdog');
    const out = L.applyResult(s, result, Date.now());
    if (out.keepTab) {
      // 테스트·로그인·보안 문자: 사람이 볼 수 있게 탭을 앞으로 가져옵니다.
      try {
        await chrome.tabs.update(job.tabId, { active: true });
      } catch (e) {}
    } else {
      await closeTab(job.tabId);
    }
    if (out.stopNote) return stopInner(s, out.stopNote);
    s.run.nextAt = Date.now() + s.settings.intervalSec * 1000;
    await save(s);
    await chrome.alarms.create('next', { when: s.run.nextAt });
    await badge(s);
  });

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

// 진행 중인 탭이 모바일 블로그 밖으로 넘어갔는지 살핍니다.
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
      finish(job.token, { status: 'layout', detail: '이웃추가 화면 대신 다른 화면으로 넘어갔어요.', diag: { movedTo: where } });
    } else {
      finish(job.token, { status: 'ok', detail: '신청 후 다른 화면으로 넘어갔어요.' });
    }
  });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  load().then((s) => {
    const job = s.run.job;
    if (!job || job.tabId !== tabId) return;
    finish(job.token, { status: job.stage === 'opened' ? 'error' : 'unknown', detail: '진행 중인 탭이 닫혔어요.' });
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
        const { mode, fallbackOneway, message, dryRun } = s.settings;
        return { active: true, stage: job.stage, settings: { mode, fallbackOneway, message, dryRun } };
      }
      if (!mine) return { ok: false };
      if (msg.type === 'stage') {
        return locked(async () => {
          const cur = await load();
          if (!cur.run.job || cur.run.job.token !== msg.token || cur.run.job.stage !== 'opened') return { ok: false };
          cur.run.job.stage = msg.stage;
          if (msg.kind) cur.run.job.kind = msg.kind;
          await save(cur);
          return { ok: true };
        });
      }
      await finish(msg.token, msg.result || { status: 'error', detail: '결과가 비어 있어요.' });
      return { ok: true };
    }

    // --- 조작 화면에서 오는 메시지 ---
    if (msg.type === 'start') return start();
    if (msg.type === 'stop') {
      await stop(STOPPED);
      return { ok: true };
    }
    if (msg.type === 'addText') return addIds(L.parseIds(msg.text));
    if (msg.type === 'removeId' || msg.type === 'clearQueue' || msg.type === 'clearLog' || msg.type === 'clearHistory') {
      return locked(async () => {
        const s = await load();
        if (msg.type === 'removeId') s.queue = s.queue.filter((q) => q !== msg.id);
        if (msg.type === 'clearQueue') s.queue = [];
        if (msg.type === 'clearLog') s.log = [];
        if (msg.type === 'clearHistory') {
          s.history = {};
          s.fails = {};
        }
        await save(s);
        return { ok: true };
      });
    }
    if (msg.type === 'collectOpen') {
      const tabs = await chrome.tabs.query({ url: HOSTS });
      const found = [];
      for (const t of tabs) for (const id of await scanTab(t.id)) if (!found.includes(id)) found.push(id);
      return Object.assign(await addIds(found), { tabs: tabs.length, found: found.length });
    }
    if (msg.type === 'collectKeyword') {
      const kw = String(msg.keyword || '').trim();
      if (!kw) return { added: 0, known: 0, found: 0, empty: true };
      const tab = await chrome.tabs.create({ url: L.searchUrl(kw, false), active: false });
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
        await closeTab(tab.id);
      }
      return Object.assign(await addIds(found), { found: found.length });
    }
    return null;
  })()
    .then((r) => sendResponse(r))
    .catch((e) => sendResponse({ error: String(e && e.message ? e.message : e) }));
  return true;
});

chrome.action.onClicked.addListener(() => openPanel());
chrome.commands.onCommand.addListener((cmd) => {
  if (cmd === 'open-panel') openPanel();
  if (cmd === 'toggle-run') load().then((s) => (s.run.active ? stop(STOPPED) : start()));
});
chrome.runtime.onInstalled.addListener((d) => {
  if (d.reason === 'install') openPanel();
});

// 브라우저를 껐다 켰을 때: 진행 중이던 탭은 사라졌으므로 깔끔하게 멈춤 상태로 돌립니다.
chrome.runtime.onStartup.addListener(() => {
  locked(async () => {
    const s = await load();
    if (s.run.active) await stopInner(s, '브라우저가 다시 켜져서 멈춰 두었어요. 시작을 누르면 이어서 진행해요.');
  });
});
