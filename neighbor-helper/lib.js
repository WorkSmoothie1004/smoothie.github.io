// 이웃추가 도우미 — 공통 부분
// PC 확장 프로그램(진행 관리 · 이웃추가 화면 · 조작 화면)과
// 모바일용 유저스크립트가 이 파일 하나를 함께 씁니다.
// 네이버 화면이 바뀌면 대개 이 파일만 고치면 됩니다.
var NBH_LIB = (function () {
  'use strict';

  var LIMITS = {
    dailyMax: 100, // 하루 신청 횟수 상한 (설정에서 이보다 크게 둘 수 없음)
    intervalMinSec: 15, // 신청 사이 최소 간격
    intervalMaxSec: 300,
    jobTimeoutSec: 45, // 한 명 처리에 걸리는 최대 시간
    maxConsecFail: 3, // 연속으로 실패하면 스스로 멈춤
    logMax: 500,
    staleMin: 10, // (모바일) 이만큼 아무 진행이 없었으면 꺼 둠
  };

  var DEFAULT_SETTINGS = {
    mode: 'both', // 'both' = 서로이웃, 'oneway' = 이웃
    fallbackOneway: false,
    message: '',
    dailyLimit: 30,
    intervalSec: 30,
    dryRun: false,
    myId: '',
  };

  var LABEL = {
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

  var SAMPLES = [
    '안녕하세요! 글 잘 읽었어요. 서로이웃으로 자주 소통하고 싶어요 :)',
    '안녕하세요. 관심사가 비슷해서 서로이웃 신청드려요. 좋은 글 감사합니다.',
    '반갑습니다! 블로그 구경 잘 했어요. 서로이웃 하며 인사 나누어요.',
  ];

  var DLG_KEY = 'nbh:dlg';

  // =====================================================================
  // 아이디 · 주소
  // =====================================================================
  var RESERVED = [
    'postview', 'postlist', 'prologue', 'guestbook', 'api', 'rego', 'market', 'clip', 'moment',
    'section', 'mylog', 'buddyaddform', 'buddyadd', 'search', 'recommendation', 'feed', 'common',
  ];

  function cleanId(raw) {
    var id = String(raw || '').trim().toLowerCase();
    if (!/^[a-z0-9_-]{3,30}$/.test(id) || RESERVED.indexOf(id) >= 0) return null;
    return id;
  }

  function parseIds(text) {
    var out = [];
    var push = function (v) {
      var id = cleanId(v);
      if (id && out.indexOf(id) < 0) out.push(id);
    };
    String(text || '')
      .split(/[\s,;]+/)
      .forEach(function (piece) {
        if (!piece) return;
        var m;
        if ((m = piece.match(/[?&]blogId=([A-Za-z0-9_-]+)/i))) push(m[1]);
        else if ((m = piece.match(/blog\.naver\.com\/([A-Za-z0-9_-]+)(?=[/?#]|$)/i))) push(m[1]);
        else if ((m = piece.match(/^(?:https?:\/\/)?([A-Za-z0-9_-]+)\.blog\.me/i))) push(m[1]);
        else if (!/[/.:]/.test(piece)) push(piece.replace(/^@/, ''));
      });
    return out;
  }

  // 화면에 보이는 블로그 링크에서 아이디만 뽑습니다.
  // (다른 탭에 통째로 넘겨 실행하므로, 이 함수 밖의 것을 쓰면 안 됩니다.)
  function collectIds() {
    var ids = [];
    var add = function (v) {
      var id = String(v || '').toLowerCase();
      if (/^[a-z0-9_-]{3,30}$/.test(id) && ids.indexOf(id) < 0) ids.push(id);
    };
    var links = document.querySelectorAll('a[href]');
    for (var i = 0; i < links.length; i++) {
      var href = links[i].href || '';
      if (!/^https?:\/\/(m\.)?blog\.naver\.com\//i.test(href)) continue;
      var m;
      if ((m = href.match(/[?&]blogId=([A-Za-z0-9_-]+)/i))) add(m[1]);
      else if ((m = href.match(/blog\.naver\.com\/([A-Za-z0-9_-]+)(?=[/?#]|$)/i))) add(m[1]);
    }
    return ids;
  }

  function formUrl(id) {
    return 'https://m.blog.naver.com/BuddyAddForm.naver?blogId=' + encodeURIComponent(id);
  }
  function searchUrl(keyword, mobile) {
    return mobile
      ? 'https://m.search.naver.com/search.naver?ssc=tab.m_blog.all&query=' + encodeURIComponent(keyword)
      : 'https://search.naver.com/search.naver?ssc=tab.blog.all&query=' + encodeURIComponent(keyword);
  }

  // =====================================================================
  // 저장해 두는 내용과 진행 규칙 (화면과 무관)
  // =====================================================================
  function dateKey(d) {
    d = d || new Date();
    var p = function (n) {
      return String(n).padStart(2, '0');
    };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }

  function normalizeSettings(raw) {
    var s = Object.assign({}, DEFAULT_SETTINGS, raw || {});
    s.dailyLimit = Math.min(LIMITS.dailyMax, Math.max(1, Number(s.dailyLimit) || DEFAULT_SETTINGS.dailyLimit));
    s.intervalSec = Math.min(LIMITS.intervalMaxSec, Math.max(LIMITS.intervalMinSec, Number(s.intervalSec) || DEFAULT_SETTINGS.intervalSec));
    return s;
  }

  function normalizeState(raw) {
    var s = raw || {};
    var today = dateKey();
    return {
      settings: normalizeSettings(s.settings),
      queue: Array.isArray(s.queue) ? s.queue : [],
      history: s.history || {},
      fails: s.fails || {},
      log: Array.isArray(s.log) ? s.log : [],
      run: Object.assign({ active: false, note: '', job: null, consecFail: 0, nextAt: 0 }, s.run || {}),
      daily: s.daily && s.daily.date === today ? s.daily : { date: today, count: 0 },
    };
  }

  // 대기 목록에 넣기: 이미 있거나 처리한 사람, 내 아이디는 뺍니다.
  function addIds(s, ids) {
    var mine = cleanId(s.settings.myId);
    var added = 0;
    var known = 0;
    (ids || []).forEach(function (raw) {
      var id = cleanId(raw);
      if (!id || id === mine) return;
      if (s.queue.indexOf(id) >= 0 || s.history[id]) {
        known++;
        return;
      }
      s.queue.push(id);
      added++;
    });
    return { added: added, known: known };
  }

  function dailyNote(s) {
    return '오늘 정해 둔 ' + s.settings.dailyLimit + '명을 모두 신청했어요. 내일 이어서 할 수 있어요.';
  }

  // 다음 사람 고르기. 더 할 수 없으면 멈추는 이유를 돌려줍니다.
  function pickNext(s) {
    if (s.daily.count >= s.settings.dailyLimit) return { stopNote: dailyNote(s) };
    while (s.queue.length) {
      var c = s.queue.shift();
      if (!s.history[c]) return { id: c };
    }
    return { stopNote: '목록에 있는 사람을 모두 처리했어요.' };
  }

  // 한 명의 결과를 기록에 반영합니다.
  // 돌려주는 값: entry(기록 한 줄), keepTab(화면을 그대로 둘지), stopNote(멈춰야 하면 그 이유)
  function applyResult(s, result, now) {
    var job = s.run.job;
    var st = result.status;
    var entry = {
      at: now,
      id: job.id,
      status: st,
      label: LABEL[st] || st,
      detail: String(result.detail || '').slice(0, 160),
    };
    if (result.kind || job.kind) entry.kind = result.kind || job.kind;
    if (result.diag) entry.diag = result.diag;
    s.log.unshift(entry);
    if (s.log.length > LIMITS.logMax) s.log.length = LIMITS.logMax;

    var pressed = job.stage !== 'opened'; // 확인 버튼을 이미 눌렀는지
    var requeueFront = function () {
      if (s.queue.indexOf(job.id) < 0) s.queue.unshift(job.id);
    };
    if (pressed) {
      if (st === 'limit') requeueFront(); // 네이버가 받아 주지 않았으니 다음에 다시
      else s.history[job.id] = { status: ['ok', 'already', 'skipped'].indexOf(st) >= 0 ? st : 'unknown', at: now };
    } else if (['login', 'captcha', 'limit', 'dry'].indexOf(st) >= 0) {
      requeueFront(); // 이 사람 탓이 아니므로 맨 앞에 그대로 둡니다.
    } else if (['layout', 'timeout', 'error'].indexOf(st) >= 0) {
      // 한 번은 맨 뒤로 보내 다시 해 보고, 또 안 되면 접습니다.
      s.fails[job.id] = (s.fails[job.id] || 0) + 1;
      if (s.fails[job.id] < 2) {
        if (s.queue.indexOf(job.id) < 0) s.queue.push(job.id);
      } else {
        s.history[job.id] = { status: 'failed', at: now };
      }
    } else {
      s.history[job.id] = { status: st, at: now };
    }

    // 확인 버튼을 눌러 신청이 나갔을 수 있는 경우만 오늘 횟수에 넣습니다.
    if (pressed && ['ok', 'unknown', 'timeout', 'error'].indexOf(st) >= 0) s.daily.count += 1;

    var failed = ['layout', 'timeout', 'error', 'unknown'].indexOf(st) >= 0;
    s.run.consecFail = failed ? (s.run.consecFail || 0) + 1 : 0;
    s.run.job = null;

    var stopNote = null;
    if (st === 'dry') stopNote = '테스트를 마쳤어요. 화면의 초록·주황 테두리를 확인해 보세요. 실제로 신청하려면 테스트 모드를 끄고 시작하세요.';
    else if (st === 'login') stopNote = '네이버 로그인이 필요해요. 로그인한 뒤 다시 시작해 주세요.';
    else if (st === 'captcha') stopNote = '네이버가 보안 문자 입력을 요청했어요. 직접 확인한 뒤, 시간을 두고 다시 시작해 주세요.';
    else if (st === 'limit') stopNote = '네이버에서 오늘은 더 신청할 수 없다고 해요. 내일 이어서 해 주세요.';
    else if (s.run.consecFail >= LIMITS.maxConsecFail)
      stopNote = '연속으로 ' + LIMITS.maxConsecFail + '번 확인하지 못해 멈췄어요. 네이버 화면이 바뀌었을 수 있어요. 기록의 "진단 정보 복사"를 눌러 알려 주세요.';
    else if (!s.queue.length) stopNote = '목록에 있는 사람을 모두 처리했어요.';
    else if (s.daily.count >= s.settings.dailyLimit) stopNote = dailyNote(s);

    return { entry: entry, keepTab: ['dry', 'captcha', 'login'].indexOf(st) >= 0, stopNote: stopNote };
  }

  // 멈춤. 진행 중이던 사람이 빠지거나 두 번 신청되지 않게 정리합니다.
  // 돌려주는 값: 진행 중이던 작업(없으면 null)
  function applyStop(s, note, now) {
    var job = s.run.job;
    if (job) {
      if (job.stage === 'opened') {
        // 아직 확인을 누르기 전이면 다시 대기열 맨 앞으로 돌려놓습니다.
        if (s.queue.indexOf(job.id) < 0) s.queue.unshift(job.id);
      } else {
        // 확인을 누른 직후라면 신청이 나갔을 수 있으므로, 다시 신청하지 않도록 적어 둡니다.
        s.history[job.id] = { status: 'unknown', at: now };
        s.daily.count += 1;
        var entry = { at: now, id: job.id, status: 'unknown', label: LABEL.unknown, detail: '확인을 누른 직후에 멈춰서 결과를 보지 못했어요.' };
        if (job.kind) entry.kind = job.kind;
        s.log.unshift(entry);
      }
    }
    s.run = { active: false, note: note, job: null, consecFail: 0, nextAt: 0, stoppedAt: now };
    return job || null;
  }

  function collectSummary(r) {
    if (!r || r.error) return '모으지 못했어요. ' + ((r && r.error) || '');
    if (r.empty) return '검색어를 먼저 넣어 주세요.';
    if (!r.added && !r.known) return '새로 찾은 블로그가 없어요.';
    return r.added + '명을 목록에 넣었어요.' + (r.known ? ' (이미 있거나 처리한 ' + r.known + '명은 뺐어요)' : '');
  }

  function diagText(log, version) {
    var rows = (log || []).slice(0, 15).map(function (e) {
      return { status: e.status, detail: e.detail, kind: e.kind, diag: e.diag };
    });
    return JSON.stringify({ tool: '이웃추가 도우미 ' + version, browser: navigator.userAgent, recent: rows }, null, 1);
  }

  // =====================================================================
  // 네이버 알림창 (alert / confirm)
  // =====================================================================
  // 페이지 쪽에 심어, 알림창 문구를 받아 적고 자동으로 닫습니다.
  // (통째로 넘겨 실행하므로, 이 함수 밖의 것을 쓰면 안 됩니다.
  //  PC 확장 프로그램의 content/dialogs.js 에도 같은 내용이 있습니다.)
  function hookDialogs() {
    if (window.__nbhHooked) return;
    window.__nbhHooked = true;
    var KEY = 'nbh:dlg';
    var original = { alert: window.alert, confirm: window.confirm };
    var note = function (kind, text) {
      try {
        var list = JSON.parse(sessionStorage.getItem(KEY) || '[]');
        list.push({ kind: kind, text: String(text == null ? '' : text).slice(0, 300), at: Date.now() });
        if (list.length > 20) list = list.slice(-20);
        sessionStorage.setItem(KEY, JSON.stringify(list));
      } catch (e) {}
    };
    window.alert = function (text) {
      note('alert', text);
    };
    window.confirm = function (text) {
      note('confirm', text);
      return true;
    };
    window.addEventListener('message', function (e) {
      if (e.source !== window || !e.data || e.data.__nbh !== 'release') return;
      window.alert = original.alert;
      window.confirm = original.confirm;
      window.__nbhHooked = false;
    });
  }

  function readDialogs() {
    try {
      var list = JSON.parse(sessionStorage.getItem(DLG_KEY) || '[]');
      return Array.isArray(list) ? list : [];
    } catch (e) {
      return [];
    }
  }
  function clearDialogs() {
    try {
      sessionStorage.removeItem(DLG_KEY);
    } catch (e) {}
  }

  // =====================================================================
  // 이웃추가 화면 다루기
  // =====================================================================
  var sleep = function (ms) {
    return new Promise(function (r) {
      setTimeout(r, ms);
    });
  };
  var norm = function (s) {
    return String(s || '').replace(/\s+/g, ' ').trim();
  };

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    var r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    var cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none';
  }

  function pageLines() {
    return String(document.body ? document.body.innerText : '')
      .split(/\n+/)
      .map(norm)
      .filter(function (l) {
        return l && l.length <= 120;
      });
  }

  // 네이버가 보여 주는 문구를 보고 결과를 나눕니다.
  function classify(text) {
    var t = norm(text);
    if (!t) return null;
    if (/로그인/.test(t)) return { status: 'login', detail: t };
    if (/(하루|일일|오늘|1일|최대|5,?000).{0,30}(초과|제한|한도|없습니다)|(초과|한도).{0,30}(하루|일일|오늘|이웃\s*수)/.test(t))
      return { status: 'limit', detail: t };
    if (/이미.{0,20}(이웃|신청)|신청.{0,10}진행\s*중|수락.{0,10}대기/.test(t)) return { status: 'already', detail: t };
    if (/(받지\s*않|제한하|제한된|차단|신청할\s*수\s*없|추가할\s*수\s*없|불가)/.test(t)) return { status: 'skipped', detail: t };
    if (/(존재하지\s*않|찾을\s*수\s*없|삭제된|삭제되었|없는\s*블로그|잘못된\s*접근)/.test(t)) return { status: 'skipped', detail: t };
    if (/(신청|추가).{0,12}(완료|되었습니다|하였습니다|했습니다|보냈습니다)/.test(t)) return { status: 'ok', detail: t };
    return null;
  }

  // 화면에 적힌 글은 한 줄씩 따로 살펴봅니다.
  function classifyLines(lines, skip) {
    for (var i = 0; i < lines.length; i++) {
      if (skip && skip.has(lines[i])) continue;
      var c = classify(lines[i]);
      if (c) return { status: c.status, detail: c.detail.slice(0, 100) };
    }
    return null;
  }

  // 그 시각 이후에 뜬 알림창 가운데 뜻을 알 수 있는 마지막 것
  function lastDialogSince(since) {
    var list = readDialogs().filter(function (d) {
      return d.at >= since;
    });
    for (var i = list.length - 1; i >= 0; i--) {
      var hit = classify(list[i].text);
      if (hit) return hit;
    }
    var alerts = list.filter(function (d) {
      return d.kind === 'alert';
    });
    return alerts.length ? { status: 'unknown', detail: alerts[alerts.length - 1].text } : null;
  }

  function hasCaptcha() {
    if (document.querySelector('img[src*="captcha" i], input[name*="captcha" i], input[id*="captcha" i], iframe[src*="captcha" i]')) return true;
    return pageLines().some(function (l) {
      return /자동\s*입력\s*방지|보안\s*문자/.test(l);
    });
  }

  function labelFor(el) {
    return (el.id && document.querySelector('label[for="' + CSS.escape(el.id) + '"]')) || el.closest('label');
  }

  function labelOf(el) {
    var t = '';
    if (el.id) {
      var l = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
      if (l) t += ' ' + l.textContent;
    }
    var wrap = el.closest('label');
    if (wrap) t += ' ' + wrap.textContent;
    t += ' ' + (el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('title') || '');
    if (!norm(t) && el.getAttribute('role') === 'radio') t = el.textContent;
    if (!norm(t) && el.nextElementSibling) t = el.nextElementSibling.textContent;
    return norm(t);
  }

  function isDisabled(el) {
    return (
      !!el &&
      (el.disabled === true ||
        el.getAttribute('aria-disabled') === 'true' ||
        !!el.closest('[aria-disabled="true"], .disabled, .dimmed, .is_disabled'))
    );
  }

  function isChecked(el) {
    return el.checked === true || el.getAttribute('aria-checked') === 'true';
  }

  function findRadios() {
    var all = Array.prototype.slice.call(document.querySelectorAll('input[type="radio"], [role="radio"]'));
    var isBoth = function (el) {
      return /서로\s*이웃/.test(labelOf(el));
    };
    var isOneway = function (el) {
      return /이웃/.test(labelOf(el)) && !isBoth(el);
    };
    var both = document.querySelector('#bothBuddyRadio') || all.filter(isBoth)[0] || null;
    var oneway = null;
    if (both) {
      var group = all.filter(function (el) {
        return el !== both && (!both.name || el.name === both.name);
      });
      oneway = group.filter(isOneway)[0] || (group.length === 1 ? group[0] : null);
    } else {
      oneway = all.filter(isOneway)[0] || null;
    }
    return { both: both, oneway: oneway };
  }

  function findMessage() {
    var known = document.querySelector('textarea.textarea_t1, textarea[name="message"], textarea#message');
    if (known && isVisible(known)) return known;
    return (
      Array.prototype.slice.call(document.querySelectorAll('textarea')).filter(function (el) {
        return isVisible(el) && !el.readOnly && !el.disabled;
      })[0] || null
    );
  }

  var SUBMIT_WORDS = ['확인', '신청', '신청하기', '보내기', '완료', '추가', '추가하기', '이웃추가'];
  function findSubmit() {
    var known = Array.prototype.slice.call(document.querySelectorAll('.btn_ok')).filter(isVisible)[0];
    if (known) return known;
    var cands = Array.prototype.slice
      .call(document.querySelectorAll('button, a, input[type="button"], input[type="submit"], [role="button"]'))
      .filter(isVisible);
    for (var i = 0; i < SUBMIT_WORDS.length; i++) {
      for (var j = 0; j < cands.length; j++) {
        if (norm(cands[j].value || cands[j].textContent) === SUBMIT_WORDS[i]) return cands[j];
      }
    }
    var ta = document.querySelector('textarea');
    var form = ta ? ta.closest('form') : null;
    if (!form) return null;
    return Array.prototype.slice.call(form.querySelectorAll('button[type="submit"], input[type="submit"]')).filter(isVisible)[0] || null;
  }

  function isTextBox(el) {
    return el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !/^(radio|checkbox|button|submit)$/i.test(el.type));
  }

  function describe(el) {
    if (!el) return null;
    return {
      tag: el.tagName.toLowerCase(),
      type: el.getAttribute('type') || el.getAttribute('role') || '',
      id: el.id || '',
      cls: String(el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className || '').slice(0, 60),
      // 글을 적는 칸의 내용은 담지 않습니다.
      text: isTextBox(el) ? '' : norm(el.value || labelOf(el) || el.textContent).slice(0, 24),
      disabled: isDisabled(el),
    };
  }

  // 화면이 바뀌어 못 찾았을 때, 고칠 수 있도록 화면의 입력 요소 구조만 적어 둡니다.
  function snapshot() {
    var els = Array.prototype.slice
      .call(document.querySelectorAll('input, textarea, select, button, a[class*="btn"], [role="button"], [role="radio"]'))
      .filter(isVisible)
      .slice(0, 40);
    return { path: location.pathname, title: norm(document.title).slice(0, 40), controls: els.map(describe) };
  }

  function setValue(el, value) {
    var proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    var setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    var v = value;
    if (el.maxLength > 0 && v.length > el.maxLength) v = v.slice(0, el.maxLength);
    el.focus();
    setter.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.blur();
    return v;
  }

  async function choose(el) {
    if (isChecked(el)) return true;
    el.click();
    await sleep(150);
    if (isChecked(el)) return true;
    var label = labelFor(el);
    if (label) {
      label.click();
      await sleep(150);
    }
    return isChecked(el);
  }

  function mark(el, color) {
    if (!el) return;
    var target = el.matches('input[type="radio"]') ? labelFor(el) || el : el;
    target.style.outline = '4px solid ' + color;
    target.style.outlineOffset = '2px';
  }

  // 1단계: 화면이 준비되기를 기다려 서로이웃/이웃을 고르고 인사말을 넣습니다. 확인은 누르지 않습니다.
  // 돌려주는 값: { ready: true, kind, radio, box, submit, steps } 또는 { ready: false, result }
  async function prepare(settings, since) {
    var steps = [];
    var radios;
    var submit;
    var deadline = Date.now() + 15000;
    for (;;) {
      var d = lastDialogSince(since);
      if (d) return { ready: false, result: d.status === 'ok' ? { status: 'unknown', detail: d.detail } : d };
      if (hasCaptcha()) return { ready: false, result: { status: 'captcha', detail: '보안 문자 입력 화면이 나왔어요.' } };
      radios = findRadios();
      submit = findSubmit();
      if (submit && (radios.both || radios.oneway)) break;
      if (Date.now() > deadline) {
        var c = classifyLines(pageLines());
        if (c && c.status !== 'ok') return { ready: false, result: c };
        return { ready: false, result: { status: 'layout', detail: '이웃추가 화면을 알아보지 못했어요.', diag: snapshot() } };
      }
      await sleep(300);
    }

    var kind = settings.mode === 'oneway' ? 'oneway' : 'both';
    if (kind === 'both' && (!radios.both || isDisabled(radios.both))) {
      if (settings.fallbackOneway && radios.oneway && !isDisabled(radios.oneway)) {
        kind = 'oneway';
        steps.push('서로이웃을 받지 않아 이웃으로 바꿈');
      } else {
        return { ready: false, result: { status: 'skipped', detail: '서로이웃 신청을 받지 않는 블로그예요.' } };
      }
    }
    var radio = kind === 'both' ? radios.both : radios.oneway;
    if (!radio || isDisabled(radio)) {
      var c2 = classifyLines(pageLines());
      return {
        ready: false,
        result: c2 && c2.status !== 'ok' && c2.status !== 'login' ? c2 : { status: 'skipped', detail: '선택할 수 있는 항목이 없어요.' },
      };
    }
    var picked = await choose(radio);
    steps.push((kind === 'both' ? '서로이웃' : '이웃') + (picked ? ' 선택' : ' 선택 실패'));
    if (!picked) return { ready: false, result: { status: 'layout', detail: '서로이웃/이웃 선택이 되지 않았어요.', diag: snapshot() } };
    await sleep(400);

    // 인사말 (서로이웃일 때만 칸이 나옵니다)
    var box = findMessage();
    if (box && settings.message) {
      setValue(box, settings.message);
      steps.push('인사말 입력');
    } else if (!box && kind === 'both') {
      steps.push('인사말 칸 없음');
    }
    await sleep(300);
    return { ready: true, kind: kind, radio: radio, box: box, submit: findSubmit() || submit, steps: steps };
  }

  // 테스트 모드: 누를 곳에 테두리만 표시합니다.
  function dryResult(prep) {
    mark(prep.radio, '#0a7d33');
    mark(prep.box, '#0a7d33');
    mark(prep.submit, '#c2410c');
    return {
      status: 'dry',
      detail: prep.steps.join(' → ') + ' → 확인 버튼 찾음(누르지 않음)',
      diag: { found: { radio: describe(prep.radio), message: describe(prep.box), submit: describe(prep.submit) } },
    };
  }

  // 2단계: 확인을 한 번 누르고 결과를 기다립니다.
  async function submitAndWatch(prep) {
    var before = new Set(pageLines());
    var clickedAt = Date.now();
    var startHref = location.href;
    prep.submit.click();
    var end = clickedAt + 10000;
    var weak = null;
    var out = null;
    while (!out && Date.now() < end) {
      var d = lastDialogSince(clickedAt);
      if (d && d.status !== 'unknown') out = d;
      else {
        if (d) weak = d;
        var c = classifyLines(pageLines(), before);
        if (c) out = c;
        else if (location.href !== startHref || !isVisible(prep.submit)) {
          await sleep(400);
          out = lastDialogSince(clickedAt) || { status: 'ok', detail: '신청 후 화면이 바뀌었어요.' };
        } else await sleep(250);
      }
    }
    out = out || weak || { status: 'unknown', detail: '확인 버튼은 눌렀지만 결과 문구를 찾지 못했어요.' };
    return { status: out.status, detail: norm(out.detail).slice(0, 120), kind: prep.kind };
  }

  // 확인을 누른 뒤 다른 페이지로 넘어온 경우: 결과만 확인합니다.
  async function afterSubmit(since) {
    await sleep(1200);
    var d = lastDialogSince(since);
    var onForm = /BuddyAdd/i.test(location.pathname);
    var c = d || (onForm ? classifyLines(pageLines()) : null);
    return c && c.status !== 'unknown' ? c : { status: 'ok', detail: '신청 후 다음 화면으로 넘어갔어요.' };
  }

  return {
    LIMITS: LIMITS,
    DEFAULT_SETTINGS: DEFAULT_SETTINGS,
    LABEL: LABEL,
    SAMPLES: SAMPLES,
    cleanId: cleanId,
    parseIds: parseIds,
    collectIds: collectIds,
    formUrl: formUrl,
    searchUrl: searchUrl,
    dateKey: dateKey,
    normalizeSettings: normalizeSettings,
    normalizeState: normalizeState,
    addIds: addIds,
    pickNext: pickNext,
    applyResult: applyResult,
    applyStop: applyStop,
    collectSummary: collectSummary,
    diagText: diagText,
    hookDialogs: hookDialogs,
    clearDialogs: clearDialogs,
    lastDialogSince: lastDialogSince,
    prepare: prepare,
    dryResult: dryResult,
    submitAndWatch: submitAndWatch,
    afterSubmit: afterSubmit,
  };
})();
