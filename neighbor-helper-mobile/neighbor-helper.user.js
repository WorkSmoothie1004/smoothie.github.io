// ==UserScript==
// @name         이웃추가 도우미 (모바일)
// @namespace    https://github.com/WorkSmoothie1004/smoothie.github.io
// @version      0.2.0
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

  var L = NBH_LIB;
  var VERSION = '0.2.0';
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
