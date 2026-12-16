// ==UserScript==
// @name         이웃추가 도우미 (모바일)
// @namespace    https://github.com/WorkSmoothie1004/smoothie.github.io
// @version      __VERSION__
// @description  네이버 블로그 이웃·서로이웃 신청 과정을 한 명씩 대신 눌러 주는 접근성 보조 도구
// @match        https://m.blog.naver.com/*
// @match        https://m.search.naver.com/*
// @run-at       document-start
// @inject-into  auto
// @grant        none
// @noframes
// @updateURL    https://raw.githubusercontent.com/WorkSmoothie1004/smoothie.github.io/main/neighbor-helper-mobile/neighbor-helper.user.js
// @downloadURL  https://raw.githubusercontent.com/WorkSmoothie1004/smoothie.github.io/main/neighbor-helper-mobile/neighbor-helper.user.js
// ==/UserScript==

// 설치하는 파일(neighbor-helper.user.js)은 tools/build-userscript.js 가
// neighbor-helper-mobile/src/main.js 와 neighbor-helper/lib.js 를 묶어 만듭니다.
// 고칠 때는 그 두 파일을 고친 뒤 다시 만드세요.
//
// 휴대폰에서는 탭을 뒤에서 몰래 열 수 없으므로, 지금 보고 있는 탭 하나가
// 이웃추가 화면 → (쉬기) → 다음 사람의 이웃추가 화면 순서로 직접 이동하며 진행합니다.
(function () {
  'use strict';
  if (window.top !== window) return;
  var HOST = location.hostname;
  if (HOST !== 'm.blog.naver.com' && HOST !== 'm.search.naver.com') return;

  /*__LIB__*/

  var L = NBH_LIB;
  var VERSION = '__VERSION__';
  var KEY = 'nbh:v1';
  var TICKET_KEY = 'nbh:ticket';
  var HOME = 'https://m.blog.naver.com/';

  function onReady(fn) {
    if (document.readyState !== 'loading') fn();
    else document.addEventListener('DOMContentLoaded', fn, { once: true });
  }

  // =====================================================================
  // 검색 화면: 도우미가 보냈을 때만 블로그를 모아 되돌아갑니다.
  // =====================================================================
  if (HOST === 'm.search.naver.com') {
    var asked = location.hash.match(/nbh-collect=(\w+)/) || (typeof window.name === 'string' && window.name.match(/^nbh-collect=(\w+)$/));
    if (!asked) return;
    var ticket = asked[1];
    try {
      window.name = '';
    } catch (e) {}
    var began = Date.now();
    var goBack = function (ids) {
      var payload = 'nbh-add=' + ticket + ':' + ids.join(',');
      try {
        window.name = payload;
      } catch (e) {}
      location.replace(HOME + '#' + payload);
    };
    onReady(function () {
      var note = document.createElement('div');
      note.textContent = '이웃추가 도우미: 블로그를 모으는 중…';
      note.setAttribute('role', 'status');
      note.style.cssText =
        'position:fixed;left:0;right:0;bottom:0;z-index:2147483647;padding:18px;background:#0a6b2d;color:#fff;' +
        'font:700 18px/1.4 system-ui,sans-serif;text-align:center';
      document.documentElement.appendChild(note);
      var poll = function () {
        var ids = L.collectIds().slice(0, 60);
        var waited = Date.now() - began;
        if ((ids.length && document.readyState === 'complete' && waited > 1500) || waited > 12000) return goBack(ids);
        setTimeout(poll, 500);
      };
      poll();
    });
    return;
  }

  // =====================================================================
  // 저장소
  // =====================================================================
  function ss(key, val) {
    try {
      if (val === undefined) return sessionStorage.getItem(key);
      if (val === null) sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, val);
    } catch (e) {}
    return null;
  }
  function load() {
    var raw = null;
    try {
      raw = JSON.parse(localStorage.getItem(KEY) || 'null');
    } catch (e) {}
    return L.normalizeState(raw);
  }
  function save(s) {
    try {
      localStorage.setItem(KEY, JSON.stringify(s));
    } catch (e) {}
  }
  var rand = function () {
    return Math.random().toString(36).slice(2) + Date.now().toString(36);
  };

  // 진행은 "시작"을 누른 그 탭에서만 합니다. 다른 탭은 구경만 합니다.
  var TAB = ss('nbh:tab');
  if (!TAB) {
    TAB = rand();
    ss('nbh:tab', TAB);
  }
  var mine = function (s) {
    return s.run.active && s.run.tabKey === TAB;
  };

  // =====================================================================
  // 페이지가 열리는 즉시 할 일
  // =====================================================================
  function installHook() {
    L.hookDialogs();
    // 스크립트가 페이지와 분리된 곳에서 돌 때를 대비해 페이지 쪽에도 한 번 더 심습니다.
    try {
      var el = document.createElement('script');
      el.textContent = '(' + L.hookDialogs.toString() + ')();';
      (document.head || document.documentElement).appendChild(el);
      el.remove();
    } catch (e) {}
  }
  function releaseHook() {
    window.postMessage({ __nbh: 'release' }, location.origin);
  }

  var boot = load();
  if (boot.run.active && Date.now() - (boot.run.touchedAt || 0) > L.LIMITS.staleMin * 60000) {
    L.applyStop(boot, '오래 멈춰 있어서 꺼 두었어요. 시작을 누르면 이어서 진행해요.', Date.now());
    save(boot);
  }
  if (mine(boot)) installHook();

  var uiOpen = ss('nbh:open') === '1';
  var uiMsg = ss('nbh:msg') || '';
  (function readIncoming() {
    var payload = null;
    var m = location.hash.match(/nbh-add=([^&]*)/);
    if (m) payload = m[1];
    else if (typeof window.name === 'string' && window.name.indexOf('nbh-add=') === 0) payload = window.name.slice(8);
    var wantsOpen = location.hash === '#nbh';
    if (payload !== null) {
      try {
        window.name = '';
      } catch (e) {}
      // 도우미가 직접 검색을 보냈을 때 발급한 표가 맞아야만 받습니다.
      // (남이 만든 링크로 대기 목록에 사람을 끼워 넣지 못하게 합니다.)
      var parts = [];
      var pending = null;
      try {
        parts = decodeURIComponent(payload).split(':');
        pending = JSON.parse(localStorage.getItem(TICKET_KEY) || 'null');
        localStorage.removeItem(TICKET_KEY);
      } catch (e) {}
      if (parts.length === 2 && pending && pending.n === parts[0] && Date.now() - pending.at < 3 * 60000) {
        var s = load();
        uiMsg = L.collectSummary(L.addIds(s, parts[1].split(',')));
        save(s);
        ss('nbh:msg', uiMsg);
        wantsOpen = true;
      }
    }
    if (wantsOpen) {
      uiOpen = true;
      ss('nbh:open', '1');
    }
    if (payload !== null || wantsOpen) {
      try {
        history.replaceState(history.state, '', location.pathname + location.search);
      } catch (e) {}
    }
  })();

  // =====================================================================
  // 진행
  // =====================================================================
  var timer = null;
  var lock = null;

  function keepAwake(on) {
    if (!on) {
      if (lock) {
        try {
          lock.release();
        } catch (e) {}
        lock = null;
      }
      return;
    }
    if (lock || !navigator.wakeLock || document.visibilityState !== 'visible') return;
    try {
      navigator.wakeLock.request('screen').then(
        function (l) {
          lock = l;
          l.addEventListener('release', function () {
            lock = null;
          });
        },
        function () {}
      );
    } catch (e) {}
  }

  function stopped(openPanel) {
    clearInterval(timer);
    timer = null;
    releaseHook();
    keepAwake(false);
    if (openPanel) setOpen(true);
    render();
  }

  function start() {
    var s = load();
    if (s.run.active) return;
    if (!s.queue.length) {
      s.run.note = '추가할 사람이 없어요. 먼저 목록을 채워 주세요.';
      s.run.stoppedAt = 0;
      save(s);
      render();
      return;
    }
    var now = Date.now();
    s.run = { active: true, note: '', job: null, consecFail: 0, nextAt: 0, tabKey: TAB, touchedAt: now, startedAt: now };
    save(s);
    setOpen(false);
    keepAwake(true);
    nextJob();
  }

  function stop() {
    var s = load();
    if (!s.run.active) return;
    L.applyStop(s, '멈췄어요. 다시 시작하면 이어서 진행해요.', Date.now());
    save(s);
    stopped(false);
  }

  function nextJob() {
    var s = load();
    if (!mine(s) || s.run.job) return;
    var pick = L.pickNext(s);
    if (!pick.id) {
      L.applyStop(s, pick.stopNote, Date.now());
      save(s);
      stopped(true);
      return;
    }
    var now = Date.now();
    L.clearDialogs();
    s.run.job = { id: pick.id, token: rand(), stage: 'opened', openedAt: now };
    s.run.nextAt = 0;
    s.run.touchedAt = now;
    save(s);
    render();
    location.href = L.formUrl(pick.id);
  }

  function finish(token, result) {
    var s = load();
    if (!s.run.job || s.run.job.token !== token) return;
    var now = Date.now();
    var out = L.applyResult(s, result, now);
    if (out.stopNote) {
      L.applyStop(s, out.stopNote, now);
      save(s);
      // 테스트·로그인·보안 문자는 화면을 직접 봐야 하므로 도우미 화면으로 덮지 않습니다.
      stopped(!out.keepTab);
      return;
    }
    s.run.nextAt = now + s.settings.intervalSec * 1000;
    s.run.touchedAt = now;
    save(s);
    render();
    waitLoop();
  }

  function waitLoop() {
    if (!timer) timer = setInterval(tick, 1000);
  }
  function tick() {
    var s = load();
    if (!mine(s)) {
      clearInterval(timer);
      timer = null;
      render();
      return;
    }
    if (s.run.job) return;
    var now = Date.now();
    if (now - (s.run.touchedAt || 0) > 5000) {
      s.run.touchedAt = now;
      save(s);
    }
    if (now >= (s.run.nextAt || 0)) {
      clearInterval(timer);
      timer = null;
      nextJob();
      return;
    }
    render();
  }

  // 페이지가 열린 뒤: 지금 진행 중인 일이 이 화면에서 할 일인지 보고 이어 갑니다.
  function drive() {
    var s = load();
    if (!mine(s)) return;
    keepAwake(true);
    var job = s.run.job;
    if (!job) {
      waitLoop();
      return;
    }
    var token = job.token;
    var fail = function (err) {
      finish(token, { status: 'error', detail: '오류: ' + String(err && err.message ? err.message : err).slice(0, 100) });
    };

    // 확인을 누른 뒤 넘어온 화면
    if (job.stage !== 'opened') {
      L.afterSubmit(job.clickedAt || job.openedAt).then(function (r) {
        finish(token, r);
      }, fail);
      return;
    }

    var here = '';
    try {
      here = (new URLSearchParams(location.search).get('blogId') || '').toLowerCase();
    } catch (e) {}
    if (!/BuddyAddForm/i.test(location.pathname) || here !== job.id) {
      // 이웃추가 화면이 아닌 곳으로 보내졌습니다. 그 사이에 뜬 알림창이 있으면 그 문구를 따릅니다.
      var d = L.lastDialogSince(job.openedAt);
      if (d) finish(token, d.status === 'ok' ? { status: 'unknown', detail: d.detail } : d);
      else
        finish(token, {
          status: 'layout',
          detail: '이웃추가 화면 대신 다른 화면으로 넘어갔어요.',
          diag: { movedTo: location.host + location.pathname },
        });
      return;
    }

    L.prepare(s.settings, job.openedAt)
      .then(function (prep) {
        if (!prep.ready) return finish(token, prep.result);
        if (s.settings.dryRun) return finish(token, L.dryResult(prep));
        // 그 사이에 멈춤을 눌렀다면 확인을 누르지 않습니다.
        var cur = load();
        if (!mine(cur) || !cur.run.job || cur.run.job.token !== token || cur.run.job.stage !== 'opened') return;
        var now = Date.now();
        cur.run.job.stage = 'submitting';
        cur.run.job.kind = prep.kind;
        cur.run.job.clickedAt = now;
        cur.run.touchedAt = now;
        save(cur);
        return L.submitAndWatch(prep).then(function (r) {
          finish(token, r);
        });
      })
      .catch(fail);
  }

  // =====================================================================
  // 화면 (네이버 페이지 위에 얹는 도우미 화면)
  // =====================================================================
  var CSS_TEXT = [
    ':host{all:initial}',
    '[hidden]{display:none!important}',
    '*{box-sizing:border-box}',
    '.wrap{--bg:#f4f5f2;--card:#fff;--ink:#16181d;--muted:#555b66;--line:#c9cdd4;--accent:#0a6b2d;--accent-ink:#fff;--danger:#a11b1b;--warn:#fff4d6;--focus:#1d4ed8;',
    'font:17px/1.5 -apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Noto Sans KR","Malgun Gothic",system-ui,sans-serif;color:var(--ink);-webkit-text-size-adjust:100%;text-align:left}',
    '@media (prefers-color-scheme:dark){.wrap{--bg:#111317;--card:#1b1e24;--ink:#f1f3f5;--muted:#b3bac5;--line:#4a505b;--accent:#37b869;--accent-ink:#06210f;--danger:#ff8a8a;--warn:#3a3112;--focus:#8ab4ff}}',
    'button{font:inherit;font-weight:700;min-height:58px;padding:10px 18px;border-radius:12px;border:2px solid var(--ink);background:var(--card);color:var(--ink);touch-action:manipulation}',
    'button.primary{background:var(--accent);border-color:var(--accent);color:var(--accent-ink)}',
    'button.danger{border-color:var(--danger);color:var(--danger)}',
    'button.quiet{border-color:var(--line);font-weight:500}',
    'button.armed{background:var(--danger);border-color:var(--danger);color:var(--card)}',
    'button:disabled{opacity:.4}',
    ':focus-visible{outline:4px solid var(--focus);outline-offset:2px}',
    '#fab{position:fixed;z-index:2147483646;left:12px;bottom:calc(12px + env(safe-area-inset-bottom,0px));min-height:56px;padding:0 20px;border-radius:28px;background:var(--accent);border-color:var(--accent);color:var(--accent-ink);box-shadow:0 4px 14px rgba(0,0,0,.35)}',
    '#bar{position:fixed;z-index:2147483646;left:0;right:0;bottom:0;padding:14px 14px calc(14px + env(safe-area-inset-bottom,0px));background:var(--card);border-top:4px solid var(--accent);box-shadow:0 -4px 14px rgba(0,0,0,.25)}',
    '#bar p{margin:0 0 12px;font-size:18px;font-weight:700}',
    '.btns{display:flex;gap:10px}.btns button{flex:1}',
    '#panel{position:fixed;z-index:2147483647;top:0;left:0;right:0;bottom:0;overflow-y:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;background:var(--bg)}',
    '.inner{max-width:640px;margin:0 auto;padding:0 14px calc(48px + env(safe-area-inset-bottom,0px))}',
    'header{position:sticky;top:0;z-index:1;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 0;background:var(--bg)}',
    'h1{font-size:22px;margin:0}h2{font-size:19px;margin:0 0 14px}h3{font-size:17px;margin:20px 0 10px}',
    '.card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:16px;margin-bottom:16px}',
    '.state{font-size:21px;font-weight:700;margin:0}',
    '.note{margin:8px 0 0}.note:not(:empty){background:var(--warn);border-radius:10px;padding:10px 12px}',
    '.counts{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:14px 0}',
    '.counts div{border:1px solid var(--line);border-radius:12px;padding:8px 10px}',
    '.counts dt{color:var(--muted);font-size:13px}.counts dd{margin:0;font-size:19px;font-weight:700}',
    '.big button{min-height:76px;font-size:22px}',
    '.field{margin:0 0 18px}.field>label{display:block;font-weight:700;margin-bottom:8px}',
    'input[type=text],textarea{font:inherit;width:100%;min-height:58px;padding:12px;border-radius:12px;border:2px solid var(--line);background:var(--card);color:var(--ink);margin:0 0 10px}',
    'textarea{resize:vertical}',
    '.wide{width:100%}',
    '.hint{color:var(--muted);font-size:15px;margin:6px 0 0}',
    '.msg{min-height:1.5em;margin:4px 0 0;font-weight:700;color:var(--accent)}',
    '.pill{font-size:14px;border:1px solid var(--line);border-radius:999px;padding:2px 10px;margin-left:6px}',
    '.chips{list-style:none;padding:0;margin:0 0 12px;display:flex;flex-wrap:wrap;gap:8px;max-height:280px;overflow:auto}',
    '.chips li{display:flex;align-items:center;gap:6px;border:1px solid var(--line);border-radius:12px;padding:4px 4px 4px 12px}',
    '.chips li button{min-height:48px;padding:6px 14px;border-width:1px;border-color:var(--line);font-weight:500}',
    '.chips .more{padding:12px;color:var(--muted)}',
    'fieldset{border:0;padding:0;margin:0 0 14px}legend{font-weight:700;margin-bottom:8px;padding:0}',
    '.opt,.check{display:flex;align-items:center;gap:12px;min-height:62px;padding:10px 14px;border:2px solid var(--line);border-radius:12px;margin:0 0 10px}',
    '.opt{font-weight:700;font-size:18px}',
    'input[type=radio],input[type=checkbox]{width:30px;height:30px;flex:none;margin:0;accent-color:var(--accent)}',
    '.stepper{display:grid;grid-template-columns:64px 1fr 64px;align-items:center;gap:8px;margin:0 0 16px}',
    '.stepper .lab{grid-column:1/-1;font-weight:700}.stepper button{padding:0;font-size:26px}',
    '.stepper output{text-align:center;font-size:21px;font-weight:700}',
    '.log{list-style:none;padding:0;margin:0 0 12px;max-height:420px;overflow:auto;border:1px solid var(--line);border-radius:12px}',
    '.log li{padding:10px 12px;border-bottom:1px solid var(--line)}.log li:last-child{border-bottom:0}',
    '.log .l1{display:flex;flex-wrap:wrap;gap:4px 10px;align-items:baseline}.log a{color:inherit;font-weight:700}',
    '.log .res{font-weight:700}.log .good{color:var(--accent)}.log .bad{color:var(--danger)}',
    '.log time{color:var(--muted);font-size:14px;margin-left:auto}.log .l2{font-size:15px;color:var(--muted)}',
    '.stack button{display:block;width:100%;margin:0 0 10px}',
    '.foot ul{margin:0;padding-left:1.2em}.foot li{margin-bottom:8px}',
  ].join('');

  var HTML_TEXT = [
    '<div class="wrap">',
    '<button id="fab" type="button">이웃추가 도우미</button>',
    '<div id="bar" hidden><p id="bar-text" role="status" aria-live="polite"></p><div class="btns">',
    '<button id="bar-stop" class="danger" type="button">멈춤</button>',
    '<button id="bar-open" type="button">도우미 열기</button>',
    '<button id="bar-close" class="quiet" type="button">알림 닫기</button>',
    '</div></div>',
    '<div id="panel" role="dialog" aria-label="이웃추가 도우미" hidden><div class="inner">',
    '<header><h1>이웃추가 도우미</h1><button id="btn-close" type="button">닫기</button></header>',

    '<section class="card">',
    '<p id="state" class="state" role="status" aria-live="polite"></p><p id="note" class="note" aria-live="polite"></p>',
    '<dl class="counts"><div><dt>남은 사람</dt><dd id="c-queue">0</dd></div>',
    '<div><dt>오늘 신청</dt><dd><span id="c-today">0</span> / <span id="c-limit">30</span></dd></div>',
    '<div><dt>다음까지</dt><dd id="c-next">–</dd></div></dl>',
    '<div class="btns big"><button id="btn-start" class="primary" type="button">시작</button>',
    '<button id="btn-stop" class="danger" type="button">멈춤</button></div>',
    '<p class="hint">진행하는 동안 이 탭을 화면에 띄워 두세요. 다른 앱으로 가거나 화면이 꺼지면 잠시 쉬었다가, 돌아오면 이어서 해요.</p>',
    '</section>',

    '<section class="card"><h2>1. 추가할 사람 모으기</h2>',
    '<div class="field"><label for="kw">검색어로 모으기</label>',
    '<input id="kw" type="text" autocomplete="off" enterkeyhint="search" placeholder="예: 휠체어 여행">',
    '<button id="btn-kw" class="wide" type="button">검색해서 모으기</button>',
    '<p class="hint">네이버 블로그 검색 첫 화면의 블로그를 목록에 넣고 이 화면으로 돌아와요.</p></div>',
    '<div class="field"><button id="btn-here" class="wide" type="button">이 화면에서 모으기</button>',
    '<p class="hint">도우미 뒤에 열려 있는 네이버 블로그 화면에 보이는 블로그를 목록에 넣어요.</p></div>',
    '<div class="field"><label for="ids">직접 넣기 (블로그 주소나 아이디, 한 줄에 하나)</label>',
    '<textarea id="ids" rows="3" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="blog.naver.com/아이디"></textarea>',
    '<button id="btn-add" type="button">목록에 넣기</button></div>',
    '<p id="collect-msg" class="msg" role="status" aria-live="polite"></p>',
    '<h3>대기 목록 <span id="q-count" class="pill">0명</span></h3>',
    '<ul id="queue" class="chips" aria-label="대기 목록"></ul>',
    '<button id="btn-clear-queue" class="quiet" type="button" data-confirm="한 번 더 누르면 목록을 비워요">목록 비우기</button>',
    '</section>',

    '<section class="card"><h2>2. 신청 방법</h2>',
    '<fieldset><legend>어떤 이웃으로 신청할까요?</legend>',
    '<label class="opt"><input type="radio" name="mode" value="both"> <span>서로이웃</span></label>',
    '<label class="opt"><input type="radio" name="mode" value="oneway"> <span>이웃</span></label></fieldset>',
    '<label class="check"><input id="fallback" type="checkbox"> <span>서로이웃을 받지 않는 블로그는 이웃으로 추가하기</span></label>',
    '<div class="field"><label for="message">서로이웃 인사말</label>',
    '<textarea id="message" rows="3" placeholder="비워 두면 네이버 기본 문구가 그대로 들어가요."></textarea>',
    '<button id="btn-sample" type="button">예시 문구 넣기</button> <span id="msg-len" class="hint"></span></div>',
    '<div class="stepper" role="group" aria-label="하루 최대"><span class="lab">하루 최대</span>',
    '<button id="daily-minus" type="button" aria-label="하루 최대 줄이기">−</button><output id="daily-val"></output>',
    '<button id="daily-plus" type="button" aria-label="하루 최대 늘리기">+</button></div>',
    '<div class="stepper" role="group" aria-label="신청 간격"><span class="lab">신청 간격</span>',
    '<button id="gap-minus" type="button" aria-label="신청 간격 줄이기">−</button><output id="gap-val"></output>',
    '<button id="gap-plus" type="button" aria-label="신청 간격 늘리기">+</button></div>',
    '<div class="field"><label for="myid">내 블로그 아이디 (선택 · 목록에서 나를 빼 줘요)</label>',
    '<input id="myid" type="text" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"></div>',
    '<label class="check"><input id="dry" type="checkbox"> <span>테스트 모드 — 첫 번째 사람 화면만 채워 보고, 확인 버튼은 누르지 않기</span></label>',
    '</section>',

    '<section class="card"><h2>3. 기록</h2>',
    '<ul id="log" class="log"></ul><p id="log-empty" class="hint">아직 기록이 없어요.</p>',
    '<div class="stack"><button id="btn-diag" type="button">진단 정보 복사</button>',
    '<button id="btn-clear-log" class="quiet" type="button" data-confirm="한 번 더 누르면 기록을 지워요">기록 지우기</button>',
    '<button id="btn-clear-history" class="quiet" type="button" data-confirm="한 번 더 누르면 처리 내역을 잊어요">처리한 사람 내역 초기화</button></div>',
    '<p id="log-msg" class="msg" role="status" aria-live="polite"></p>',
    '<textarea id="diag-box" rows="6" readonly hidden aria-label="진단 정보"></textarea>',
    '</section>',

    '<section class="card foot"><h2>알아 두세요</h2><ul>',
    '<li>네이버에 로그인된 브라우저에서만 동작해요. 아이디·비밀번호는 이 도구가 다루지 않아요.</li>',
    '<li>네이버 약관은 자동화 도구 사용을 제한하고 있어, 많이·빠르게 쓰면 이웃 신청이 막히거나 계정 이용이 제한될 수 있어요. 그래서 하루 횟수와 간격에 상한을 두었어요.</li>',
    '<li>보안 문자, 로그인 화면, 네이버의 한도 안내가 나오면 스스로 멈추고 알려 드려요.</li>',
    '<li id="ver"></li>',
    '</ul></section>',
    '</div></div></div>',
  ].join('');

  var host = null;
  var root = null;
  var sampleIdx = 0;
  var $ = function (id) {
    return root.getElementById(id);
  };

  function setOpen(open) {
    uiOpen = !!open;
    ss('nbh:open', open ? '1' : null);
  }
  function say(text) {
    uiMsg = text;
    ss('nbh:msg', text);
    if (root) $('collect-msg').textContent = text;
  }
  function update(fn) {
    var s = load();
    var r = fn(s);
    save(s);
    render();
    return r;
  }
  function patch(p) {
    update(function (s) {
      Object.assign(s.settings, p);
    });
  }
  var fmtTime = function (ts) {
    var d = new Date(ts);
    var p = function (n) {
      return String(n).padStart(2, '0');
    };
    return d.getMonth() + 1 + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  };
  var clamp = function (v, lo, hi) {
    return Math.min(hi, Math.max(lo, v));
  };

  function mount() {
    host = document.createElement('div');
    host.id = 'nbh-host';
    root = host.attachShadow({ mode: 'open' });
    root.innerHTML = '<style>' + CSS_TEXT + '</style>' + HTML_TEXT;
    document.documentElement.appendChild(host);
    $('ver').textContent = '이웃추가 도우미 모바일 ' + VERSION;
    wire();
    render();
  }

  function render() {
    if (!root) return;
    if (!host.isConnected) document.documentElement.appendChild(host);
    var s = load();
    var st = s.settings;
    var run = s.run;
    var own = mine(s);
    var left = Math.max(0, Math.round(((run.nextAt || 0) - Date.now()) / 1000));

    // --- 아래쪽 띠 / 동그란 버튼 ---
    var seen = null;
    try {
      seen = localStorage.getItem('nbh:seen');
    } catch (e) {}
    var fresh = !run.active && run.note && run.stoppedAt && Date.now() - run.stoppedAt < 30 * 60000 && seen !== String(run.stoppedAt);
    var barText = '';
    if (own) barText = run.job ? run.job.id + ' 님에게 신청하는 중… (남은 사람 ' + s.queue.length + '명)' : '다음 신청까지 ' + left + '초 (남은 사람 ' + s.queue.length + '명)';
    else if (run.active) barText = '다른 탭에서 이웃 신청을 진행하고 있어요.';
    else if (fresh) barText = run.note;
    var showBar = !!barText && !uiOpen;
    $('bar').hidden = !showBar;
    if ($('bar-text').textContent !== barText) $('bar-text').textContent = barText;
    $('bar-stop').hidden = !run.active;
    $('bar-close').hidden = run.active;
    $('fab').hidden = uiOpen || showBar;
    $('panel').hidden = !uiOpen;
    if (!uiOpen) return;

    // --- 상태 ---
    var text = '준비됐어요.';
    if (run.active && !own) text = '다른 탭에서 진행하고 있어요.';
    else if (run.active && run.job) text = run.job.id + ' 님에게 신청하는 중…';
    else if (run.active && run.nextAt) text = '잠시 쉬는 중… 곧 다음 사람으로 넘어가요.';
    else if (run.active) text = '시작하는 중…';
    else if (!s.queue.length) text = '먼저 추가할 사람을 모아 주세요.';
    if ($('state').textContent !== text) $('state').textContent = text;
    var note = run.active ? '' : run.note || '';
    if ($('note').textContent !== note) $('note').textContent = note;
    $('c-queue').textContent = s.queue.length + '명';
    $('c-today').textContent = s.daily.count;
    $('c-limit').textContent = st.dailyLimit;
    $('c-next').textContent = run.active ? (run.job ? '진행 중' : left + '초') : '–';
    $('btn-start').disabled = run.active;
    $('btn-stop').disabled = !run.active;
    $('btn-start').textContent = st.dryRun ? '테스트 시작' : '시작';
    $('btn-kw').disabled = run.active;
    if ($('collect-msg').textContent !== uiMsg) $('collect-msg').textContent = uiMsg;

    // --- 대기 목록 ---
    var sig = s.queue.join(',');
    var ul = $('queue');
    if (ul.dataset.sig !== sig) {
      ul.dataset.sig = sig;
      ul.textContent = '';
      s.queue.slice(0, 40).forEach(function (id) {
        var li = document.createElement('li');
        var name = document.createElement('span');
        name.textContent = id;
        var b = document.createElement('button');
        b.type = 'button';
        b.textContent = '빼기';
        b.setAttribute('aria-label', id + ' 빼기');
        b.addEventListener('click', function () {
          update(function (cur) {
            cur.queue = cur.queue.filter(function (q) {
              return q !== id;
            });
          });
        });
        li.append(name, b);
        ul.append(li);
      });
      if (s.queue.length > 40) {
        var more = document.createElement('li');
        more.className = 'more';
        more.textContent = '… 외 ' + (s.queue.length - 40) + '명';
        ul.append(more);
      }
    }
    $('q-count').textContent = s.queue.length + '명';
    $('btn-clear-queue').disabled = !s.queue.length;

    // --- 설정 (입력 중인 칸은 건드리지 않음) ---
    var focus = root.activeElement;
    root.querySelectorAll('input[name="mode"]').forEach(function (r) {
      r.checked = r.value === st.mode;
    });
    $('fallback').checked = !!st.fallbackOneway;
    $('fallback').disabled = st.mode !== 'both';
    $('dry').checked = !!st.dryRun;
    if (focus !== $('message')) $('message').value = st.message || '';
    if (focus !== $('myid')) $('myid').value = st.myId || '';
    $('msg-len').textContent = (st.message || '').length + '자';
    $('daily-val').textContent = st.dailyLimit + '명';
    $('gap-val').textContent = st.intervalSec + '초';
    $('daily-minus').disabled = st.dailyLimit <= 5;
    $('daily-plus').disabled = st.dailyLimit >= L.LIMITS.dailyMax;
    $('gap-minus').disabled = st.intervalSec <= L.LIMITS.intervalMinSec;
    $('gap-plus').disabled = st.intervalSec >= L.LIMITS.intervalMaxSec;

    // --- 기록 ---
    var lsig = s.log.length + ':' + (s.log[0] ? s.log[0].at : 0);
    var list = $('log');
    if (list.dataset.sig !== lsig) {
      list.dataset.sig = lsig;
      list.textContent = '';
      s.log.slice(0, 100).forEach(function (e) {
        var li = document.createElement('li');
        var l1 = document.createElement('div');
        l1.className = 'l1';
        var a = document.createElement('a');
        a.href = 'https://m.blog.naver.com/' + encodeURIComponent(e.id);
        a.textContent = e.id;
        var res = document.createElement('span');
        res.className = 'res ' + (e.status === 'ok' ? 'good' : ['already', 'skipped', 'dry'].indexOf(e.status) >= 0 ? '' : 'bad');
        res.textContent = e.label || e.status;
        var t = document.createElement('time');
        t.textContent = fmtTime(e.at);
        l1.append(a, res, t);
        var l2 = document.createElement('div');
        l2.className = 'l2';
        l2.textContent = e.detail || '';
        li.append(l1, l2);
        list.append(li);
      });
    }
    list.hidden = !s.log.length;
    $('log-empty').hidden = s.log.length > 0;
    $('btn-clear-log').disabled = !s.log.length;
  }

  function twoStep(btn, action) {
    var label = btn.textContent;
    var t = null;
    var disarm = function () {
      btn.classList.remove('armed');
      btn.textContent = label;
      clearTimeout(t);
      t = null;
    };
    btn.addEventListener('click', function () {
      if (!t) {
        btn.classList.add('armed');
        btn.textContent = btn.dataset.confirm;
        t = setTimeout(disarm, 6000);
        return;
      }
      disarm();
      action();
    });
  }

  function wire() {
    $('fab').addEventListener('click', function () {
      setOpen(true);
      render();
      $('btn-close').focus({ preventScroll: true });
    });
    $('btn-close').addEventListener('click', function () {
      setOpen(false);
      render();
    });
    $('bar-open').addEventListener('click', function () {
      setOpen(true);
      render();
    });
    $('bar-close').addEventListener('click', function () {
      try {
        localStorage.setItem('nbh:seen', String(load().run.stoppedAt || ''));
      } catch (e) {}
      render();
    });
    $('bar-stop').addEventListener('click', stop);
    $('btn-start').addEventListener('click', start);
    $('btn-stop').addEventListener('click', stop);

    // 모으기
    var searchCollect = function () {
      var kw = $('kw').value.trim();
      if (!kw) return say('검색어를 먼저 넣어 주세요.');
      if (load().run.active) return;
      var ticket = rand();
      try {
        localStorage.setItem(TICKET_KEY, JSON.stringify({ n: ticket, at: Date.now() }));
        window.name = 'nbh-collect=' + ticket;
      } catch (e) {}
      location.href = L.searchUrl(kw, true) + '#nbh-collect=' + ticket;
    };
    $('btn-kw').addEventListener('click', searchCollect);
    $('kw').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.isComposing) searchCollect();
    });
    $('btn-here').addEventListener('click', function () {
      var found = L.collectIds();
      var r = update(function (s) {
        return L.addIds(s, found);
      });
      say(found.length ? L.collectSummary(r) : '이 화면에는 블로그 링크가 보이지 않아요.');
    });
    $('btn-add').addEventListener('click', function () {
      var ids = L.parseIds($('ids').value);
      var r = update(function (s) {
        return L.addIds(s, ids);
      });
      say(L.collectSummary(r));
      if (r.added) $('ids').value = '';
    });
    twoStep($('btn-clear-queue'), function () {
      update(function (s) {
        s.queue = [];
      });
    });

    // 설정: 바꾸는 즉시 저장
    root.querySelectorAll('input[name="mode"]').forEach(function (r) {
      r.addEventListener('change', function () {
        if (r.checked) patch({ mode: r.value });
      });
    });
    $('fallback').addEventListener('change', function (e) {
      patch({ fallbackOneway: e.target.checked });
    });
    $('dry').addEventListener('change', function (e) {
      patch({ dryRun: e.target.checked });
    });
    $('message').addEventListener('input', function (e) {
      patch({ message: e.target.value });
    });
    $('myid').addEventListener('input', function (e) {
      patch({ myId: e.target.value.trim() });
    });
    $('btn-sample').addEventListener('click', function () {
      var text = L.SAMPLES[sampleIdx++ % L.SAMPLES.length];
      $('message').value = text;
      patch({ message: text });
    });
    var step = function (id, key, delta, lo, hi) {
      $(id).addEventListener('click', function () {
        var p = {};
        p[key] = clamp(load().settings[key] + delta, lo, hi);
        patch(p);
      });
    };
    step('daily-minus', 'dailyLimit', -5, 5, L.LIMITS.dailyMax);
    step('daily-plus', 'dailyLimit', 5, 5, L.LIMITS.dailyMax);
    step('gap-minus', 'intervalSec', -15, L.LIMITS.intervalMinSec, L.LIMITS.intervalMaxSec);
    step('gap-plus', 'intervalSec', 15, L.LIMITS.intervalMinSec, L.LIMITS.intervalMaxSec);

    // 기록
    twoStep($('btn-clear-log'), function () {
      update(function (s) {
        s.log = [];
      });
    });
    twoStep($('btn-clear-history'), function () {
      update(function (s) {
        s.history = {};
        s.fails = {};
      });
      $('log-msg').textContent = '처리한 사람 내역을 잊었어요.';
    });
    $('btn-diag').addEventListener('click', function () {
      var text = L.diagText(load().log, VERSION + ' (모바일)');
      var done = function () {
        $('log-msg').textContent =
          '진단 정보를 복사했어요. 그대로 붙여 넣어 보내 주세요. (블로그 아이디와 인사말은 넣지 않았고, 네이버가 보여 준 안내 문구와 화면 구조만 들어 있어요)';
      };
      var manual = function () {
        var box = $('diag-box');
        box.hidden = false;
        box.value = text;
        box.focus();
        box.select();
        $('log-msg').textContent = '자동으로 복사하지 못했어요. 아래 칸의 내용을 전체 선택해 복사해 주세요.';
      };
      try {
        navigator.clipboard.writeText(text).then(done, manual);
      } catch (e) {
        manual();
      }
    });
  }

  // =====================================================================
  // 시작
  // =====================================================================
  onReady(function () {
    mount();
    drive();
  });
  window.addEventListener('storage', function (e) {
    if (e.key === KEY) render();
  });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && mine(load())) keepAwake(true);
  });
  // "뒤로 가기"로 예전 화면이 되살아난 경우, 진행 상태와 어긋나지 않게 새로 엽니다.
  window.addEventListener('pageshow', function (e) {
    if (!e.persisted) return;
    if (mine(load())) location.reload();
    else render();
  });
})();
