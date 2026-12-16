// 이웃추가 도우미 — 조작 화면
const $ = (id) => document.getElementById(id);
const ask = (msg) => chrome.runtime.sendMessage(msg);

const DEFAULTS = { mode: 'both', fallbackOneway: false, message: '', dailyLimit: 30, intervalSec: 30, dryRun: false, myId: '' };
const LIMITS = { dailyMax: 100, intervalMinSec: 15, intervalMaxSec: 300 };
const SAMPLES = [
  '안녕하세요! 글 잘 읽었어요. 서로이웃으로 자주 소통하고 싶어요 :)',
  '안녕하세요. 관심사가 비슷해서 서로이웃 신청드려요. 좋은 글 감사합니다.',
  '반갑습니다! 블로그 구경 잘 했어요. 서로이웃 하며 인사 나누어요.',
];

let state = { settings: DEFAULTS, queue: [], log: [], run: { active: false }, daily: { count: 0 } };
let sampleIdx = 0;

const dateKey = (d = new Date()) =>
  d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');

async function refresh() {
  const s = await chrome.storage.local.get(['settings', 'queue', 'log', 'run', 'daily']);
  state = {
    settings: Object.assign({}, DEFAULTS, s.settings || {}),
    queue: s.queue || [],
    log: s.log || [],
    run: Object.assign({ active: false, note: '', job: null, nextAt: 0 }, s.run || {}),
    daily: s.daily && s.daily.date === dateKey() ? s.daily : { count: 0 },
  };
  render();
}

const fmtTime = (ts) => {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
};

function renderCountdown() {
  const { run } = state;
  let text = '–';
  if (run.active && run.job) text = '진행 중';
  else if (run.active && run.nextAt) {
    const left = Math.max(0, Math.round((run.nextAt - Date.now()) / 1000));
    text = left + '초';
  }
  $('c-next').textContent = text;
}

function render() {
  const { settings, queue, log, run, daily } = state;

  // 상태
  let text = '준비됐어요.';
  if (run.active && run.job) text = run.job.id + ' 님에게 신청하는 중…';
  else if (run.active && run.nextAt) text = '잠시 쉬는 중… 곧 다음 사람으로 넘어가요.';
  else if (run.active) text = '시작하는 중…';
  else if (!queue.length) text = '먼저 추가할 사람을 모아 주세요.';
  $('state').textContent = text;
  $('note').textContent = run.active ? '' : run.note || '';
  $('c-queue').textContent = queue.length + '명';
  $('c-today').textContent = daily.count;
  $('c-limit').textContent = settings.dailyLimit;
  $('btn-start').disabled = run.active;
  $('btn-stop').disabled = !run.active;
  $('btn-start').textContent = settings.dryRun ? '테스트 시작' : '시작';
  renderCountdown();

  // 대기 목록
  $('q-count').textContent = queue.length + '명';
  const ul = $('queue');
  ul.textContent = '';
  const SHOW = 60;
  queue.slice(0, SHOW).forEach((id) => {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = id;
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = '빼기';
    b.setAttribute('aria-label', id + ' 빼기');
    b.addEventListener('click', () => ask({ type: 'removeId', id }));
    li.append(name, b);
    ul.append(li);
  });
  if (queue.length > SHOW) {
    const li = document.createElement('li');
    li.className = 'more';
    li.textContent = '… 외 ' + (queue.length - SHOW) + '명';
    ul.append(li);
  }
  $('btn-clear-queue').disabled = !queue.length;

  // 설정 (입력 중인 칸은 건드리지 않음)
  document.querySelectorAll('input[name="mode"]').forEach((r) => (r.checked = r.value === settings.mode));
  $('fallback').checked = !!settings.fallbackOneway;
  $('fallback').disabled = settings.mode !== 'both';
  $('dry').checked = !!settings.dryRun;
  if (document.activeElement !== $('message')) $('message').value = settings.message || '';
  if (document.activeElement !== $('myid')) $('myid').value = settings.myId || '';
  $('msg-len').textContent = (settings.message || '').length + '자';
  $('daily-val').textContent = settings.dailyLimit + '명';
  $('gap-val').textContent = settings.intervalSec + '초';
  $('daily-minus').disabled = settings.dailyLimit <= 5;
  $('daily-plus').disabled = settings.dailyLimit >= LIMITS.dailyMax;
  $('gap-minus').disabled = settings.intervalSec <= LIMITS.intervalMinSec;
  $('gap-plus').disabled = settings.intervalSec >= LIMITS.intervalMaxSec;

  // 기록
  const tb = $('log');
  tb.textContent = '';
  log.slice(0, 200).forEach((e) => {
    const tr = document.createElement('tr');
    const t = document.createElement('td');
    t.className = 't';
    t.textContent = fmtTime(e.at);
    const who = document.createElement('td');
    const a = document.createElement('a');
    a.href = 'https://blog.naver.com/' + encodeURIComponent(e.id);
    a.target = '_blank';
    a.rel = 'noopener';
    a.textContent = e.id;
    who.append(a);
    const r = document.createElement('td');
    r.className = 'r ' + (e.status === 'ok' ? 'good' : ['already', 'skipped', 'dry'].includes(e.status) ? '' : 'bad');
    r.textContent = e.label || e.status;
    const d = document.createElement('td');
    d.textContent = e.detail || '';
    tr.append(t, who, r, d);
    tb.append(tr);
  });
  $('log-empty').hidden = log.length > 0;
  $('btn-clear-log').disabled = !log.length;
}

// ---------- 설정 저장 ----------
async function patch(p) {
  const cur = (await chrome.storage.local.get('settings')).settings || {};
  await chrome.storage.local.set({ settings: Object.assign({}, DEFAULTS, cur, p) });
}
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

document.querySelectorAll('input[name="mode"]').forEach((r) =>
  r.addEventListener('change', () => r.checked && patch({ mode: r.value }))
);
$('fallback').addEventListener('change', (e) => patch({ fallbackOneway: e.target.checked }));
$('dry').addEventListener('change', (e) => patch({ dryRun: e.target.checked }));
$('message').addEventListener('input', (e) => patch({ message: e.target.value }));
$('myid').addEventListener('input', (e) => patch({ myId: e.target.value.trim() }));
$('btn-sample').addEventListener('click', async () => {
  const text = SAMPLES[sampleIdx++ % SAMPLES.length];
  $('message').value = text;
  await patch({ message: text });
});
$('daily-minus').addEventListener('click', () => patch({ dailyLimit: clamp(state.settings.dailyLimit - 5, 5, LIMITS.dailyMax) }));
$('daily-plus').addEventListener('click', () => patch({ dailyLimit: clamp(state.settings.dailyLimit + 5, 5, LIMITS.dailyMax) }));
$('gap-minus').addEventListener('click', () => patch({ intervalSec: clamp(state.settings.intervalSec - 15, LIMITS.intervalMinSec, LIMITS.intervalMaxSec) }));
$('gap-plus').addEventListener('click', () => patch({ intervalSec: clamp(state.settings.intervalSec + 15, LIMITS.intervalMinSec, LIMITS.intervalMaxSec) }));

// ---------- 진행 ----------
$('btn-start').addEventListener('click', () => ask({ type: 'start' }));
$('btn-stop').addEventListener('click', () => ask({ type: 'stop' }));

// ---------- 모으기 ----------
const say = (el, text) => {
  el.textContent = text;
};
const summary = (r) => {
  if (!r || r.error) return '모으지 못했어요. ' + ((r && r.error) || '');
  if (r.empty) return '검색어를 먼저 넣어 주세요.';
  if (!r.added && !r.known) return '새로 찾은 블로그가 없어요.';
  return r.added + '명을 목록에 넣었어요.' + (r.known ? ' (이미 있거나 처리한 ' + r.known + '명은 뺐어요)' : '');
};
async function busy(btn, label, fn) {
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = label;
  try {
    return await fn();
  } finally {
    btn.disabled = false;
    btn.textContent = old;
  }
}
$('btn-add').addEventListener('click', async () => {
  const r = await ask({ type: 'addText', text: $('ids').value });
  say($('collect-msg'), summary(r));
  if (r && r.added) $('ids').value = '';
});
$('btn-open').addEventListener('click', async () => {
  const r = await busy($('btn-open'), '모으는 중…', () => ask({ type: 'collectOpen' }));
  say($('collect-msg'), r && r.tabs === 0 ? '열려 있는 네이버 블로그·검색 탭이 없어요.' : summary(r));
});
const runKeyword = async () => {
  const r = await busy($('btn-kw'), '검색하는 중…', () => ask({ type: 'collectKeyword', keyword: $('kw').value }));
  say($('collect-msg'), summary(r));
};
$('btn-kw').addEventListener('click', runKeyword);
$('kw').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.isComposing) runKeyword();
});

// ---------- 두 번 눌러야 하는 버튼 ----------
function twoStep(btn, action) {
  const label = btn.textContent;
  let timer = null;
  const disarm = () => {
    btn.classList.remove('armed');
    btn.textContent = label;
    clearTimeout(timer);
    timer = null;
  };
  btn.addEventListener('click', async () => {
    if (!timer) {
      btn.classList.add('armed');
      btn.textContent = btn.dataset.confirm;
      timer = setTimeout(disarm, 6000);
      return;
    }
    disarm();
    await action();
  });
}
twoStep($('btn-clear-queue'), () => ask({ type: 'clearQueue' }));
twoStep($('btn-clear-log'), () => ask({ type: 'clearLog' }));
twoStep($('btn-clear-history'), async () => {
  await ask({ type: 'clearHistory' });
  say($('log-msg'), '처리한 사람 내역을 잊었어요.');
});

// ---------- 진단 정보 ----------
$('btn-diag').addEventListener('click', async () => {
  const rows = state.log.slice(0, 15).map((e) => ({ status: e.status, detail: e.detail, kind: e.kind, diag: e.diag }));
  const text = JSON.stringify(
    { tool: '이웃추가 도우미 ' + chrome.runtime.getManifest().version, browser: navigator.userAgent, recent: rows },
    null,
    1
  );
  try {
    await navigator.clipboard.writeText(text);
    say($('log-msg'), '진단 정보를 복사했어요. 그대로 붙여 넣어 보내 주세요. (블로그 아이디와 인사말은 넣지 않았고, 네이버가 보여 준 안내 문구와 화면 구조만 들어 있어요)');
  } catch (e) {
    say($('log-msg'), '복사하지 못했어요.');
  }
});

chrome.storage.onChanged.addListener(refresh);
setInterval(renderCountdown, 1000);
refresh();
