// 네이버 모바일 블로그의 이웃추가 화면에서 실행됩니다.
// 도우미가 직접 연 탭에서만 동작하며, 사람이 누르던 순서 그대로
// (서로이웃/이웃 선택 → 인사말 입력 → 확인) 한 번씩만 눌러 줍니다.
(() => {
  const MARK = '__nbh';
  let token = null;
  try {
    const m = location.hash.match(/nbh=([\w-]+)/);
    if (m) {
      sessionStorage.setItem(MARK, m[1]);
      history.replaceState(history.state, '', location.pathname + location.search);
    }
    token = sessionStorage.getItem(MARK);
  } catch (e) {
    return;
  }
  if (!token || window.top !== window) return;

  // ---------- 알림창 문구 받기 ----------
  const dialogs = [];
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.__nbh !== 'dialog') return;
    dialogs.push({ kind: e.data.kind, text: String(e.data.text || ''), at: Date.now() });
  });

  // ---------- 작은 도구들 ----------
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const send = (msg) =>
    chrome.runtime.sendMessage(Object.assign({ token }, msg)).catch(() => null);

  const release = () => {
    try {
      sessionStorage.removeItem(MARK);
    } catch (e) {}
    window.postMessage({ __nbh: 'release' }, location.origin);
  };

  const domReady = () =>
    new Promise((resolve) => {
      if (document.readyState !== 'loading') resolve();
      else document.addEventListener('DOMContentLoaded', () => resolve(), { once: true });
    });

  const isVisible = (el) => {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none';
  };

  const pageLines = () =>
    String(document.body ? document.body.innerText : '')
      .split(/\n+/)
      .map(norm)
      .filter((l) => l && l.length <= 120);

  // ---------- 문구 해석 ----------
  // 네이버가 보여 주는 문구를 보고 결과를 나눕니다.
  const classify = (text) => {
    const t = norm(text);
    if (!t) return null;
    if (/로그인/.test(t)) return { status: 'login', detail: t };
    if (/(하루|일일|오늘|1일|최대|5,?000).{0,30}(초과|제한|한도|없습니다)|(초과|한도).{0,30}(하루|일일|오늘|이웃\s*수)/.test(t))
      return { status: 'limit', detail: t };
    if (/이미.{0,20}(이웃|신청)|신청.{0,10}진행\s*중|수락.{0,10}대기/.test(t)) return { status: 'already', detail: t };
    if (/(받지\s*않|제한하|제한된|차단|신청할\s*수\s*없|추가할\s*수\s*없|불가)/.test(t))
      return { status: 'skipped', detail: t };
    if (/(존재하지\s*않|찾을\s*수\s*없|삭제된|삭제되었|없는\s*블로그|잘못된\s*접근)/.test(t))
      return { status: 'skipped', detail: t };
    if (/(신청|추가).{0,12}(완료|되었습니다|하였습니다|했습니다|보냈습니다)/.test(t))
      return { status: 'ok', detail: t };
    return null;
  };

  // 화면에 적힌 글은 한 줄씩 따로 살펴봅니다.
  const classifyLines = (lines, skip) => {
    for (const line of lines) {
      if (skip && skip.has(line)) continue;
      const c = classify(line);
      if (c) return { status: c.status, detail: c.detail.slice(0, 100) };
    }
    return null;
  };

  const hasCaptcha = () => {
    if (document.querySelector('img[src*="captcha" i], input[name*="captcha" i], input[id*="captcha" i], iframe[src*="captcha" i]'))
      return true;
    return pageLines().some((l) => /자동\s*입력\s*방지|보안\s*문자/.test(l));
  };

  // ---------- 화면 요소 찾기 ----------
  const labelOf = (el) => {
    let t = '';
    if (el.id) {
      const l = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
      if (l) t += ' ' + l.textContent;
    }
    const wrap = el.closest('label');
    if (wrap) t += ' ' + wrap.textContent;
    t += ' ' + (el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('title') || '');
    if (!norm(t) && el.getAttribute('role') === 'radio') t = el.textContent;
    if (!norm(t) && el.nextElementSibling) t = el.nextElementSibling.textContent;
    return norm(t);
  };

  const isDisabled = (el) =>
    !!el &&
    (el.disabled === true ||
      el.getAttribute('aria-disabled') === 'true' ||
      !!el.closest('[aria-disabled="true"], .disabled, .dimmed, .is_disabled'));

  const isChecked = (el) => el.checked === true || el.getAttribute('aria-checked') === 'true';

  const findRadios = () => {
    const all = Array.from(document.querySelectorAll('input[type="radio"], [role="radio"]'));
    let both = document.querySelector('#bothBuddyRadio');
    if (!both) both = all.find((el) => /서로\s*이웃/.test(labelOf(el))) || null;
    let oneway = null;
    if (both) {
      const group = both.name ? all.filter((el) => el.name === both.name && el !== both) : all.filter((el) => el !== both);
      oneway = group.find((el) => /이웃/.test(labelOf(el)) && !/서로\s*이웃/.test(labelOf(el))) || (group.length === 1 ? group[0] : null);
    } else {
      oneway = all.find((el) => /이웃/.test(labelOf(el)) && !/서로\s*이웃/.test(labelOf(el))) || null;
    }
    return { both, oneway };
  };

  const findMessage = () => {
    const known = document.querySelector('textarea.textarea_t1, textarea[name="message"], textarea#message');
    if (known && isVisible(known)) return known;
    return Array.from(document.querySelectorAll('textarea')).find((el) => isVisible(el) && !el.readOnly && !el.disabled) || null;
  };

  const SUBMIT_WORDS = ['확인', '신청', '신청하기', '보내기', '완료', '추가', '추가하기', '이웃추가'];
  const findSubmit = () => {
    const known = Array.from(document.querySelectorAll('.btn_ok')).find(isVisible);
    if (known) return known;
    const cands = Array.from(
      document.querySelectorAll('button, a, input[type="button"], input[type="submit"], [role="button"]')
    ).filter(isVisible);
    for (const word of SUBMIT_WORDS) {
      const hit = cands.find((el) => norm(el.value || el.textContent) === word);
      if (hit) return hit;
    }
    const form = document.querySelector('textarea') ? document.querySelector('textarea').closest('form') : null;
    const inForm = form ? Array.from(form.querySelectorAll('button[type="submit"], input[type="submit"]')).find(isVisible) : null;
    return inForm || null;
  };

  const isTextBox = (el) =>
    el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !/^(radio|checkbox|button|submit)$/i.test(el.type));

  const describe = (el) => {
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
  };

  // 화면이 바뀌어 못 찾았을 때, 고칠 수 있도록 화면의 입력 요소 구조만 적어 둡니다.
  // (입력된 글 내용은 담지 않습니다.)
  const snapshot = () => {
    const els = Array.from(
      document.querySelectorAll('input, textarea, select, button, a[class*="btn"], [role="button"], [role="radio"]')
    )
      .filter(isVisible)
      .slice(0, 40);
    return {
      path: location.pathname,
      title: norm(document.title).slice(0, 40),
      controls: els.map(describe),
    };
  };

  const setValue = (el, value) => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    let v = value;
    if (el.maxLength > 0 && v.length > el.maxLength) v = v.slice(0, el.maxLength);
    el.focus();
    setter.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return v;
  };

  const choose = async (el) => {
    if (isChecked(el)) return true;
    el.click();
    await sleep(150);
    if (isChecked(el)) return true;
    const label = (el.id && document.querySelector('label[for="' + CSS.escape(el.id) + '"]')) || el.closest('label');
    if (label) {
      label.click();
      await sleep(150);
    }
    return isChecked(el);
  };

  const mark = (el, color) => {
    if (!el) return;
    const target = el.matches('input[type="radio"]') ? (el.id && document.querySelector('label[for="' + CSS.escape(el.id) + '"]')) || el.closest('label') || el : el;
    target.style.outline = '4px solid ' + color;
    target.style.outlineOffset = '2px';
  };

  // ---------- 결과 기다리기 ----------
  const lastDialogSince = (since) => {
    for (let i = dialogs.length - 1; i >= 0; i--) {
      if (dialogs[i].at >= since) {
        const hit = classify(dialogs[i].text);
        if (hit) return hit;
      }
    }
    const any = dialogs.filter((d) => d.at >= since && d.kind === 'alert').pop();
    return any ? { status: 'unknown', detail: any.text } : null;
  };

  const watchOutcome = async (since, beforeLines, submitEl, ms) => {
    const startHref = location.href;
    const end = Date.now() + ms;
    let weak = null;
    while (Date.now() < end) {
      const d = lastDialogSince(since);
      if (d && d.status !== 'unknown') return d;
      if (d) weak = d;
      const c = classifyLines(pageLines(), beforeLines);
      if (c) return c;
      if (location.href !== startHref || (submitEl && !isVisible(submitEl))) {
        await sleep(400);
        return lastDialogSince(since) || { status: 'ok', detail: '신청 후 화면이 바뀌었어요.' };
      }
      await sleep(250);
    }
    return weak || { status: 'unknown', detail: '확인 버튼은 눌렀지만 결과 문구를 찾지 못했어요.' };
  };

  // ---------- 본 작업 ----------
  const run = async () => {
    const job = await send({ type: 'hello', href: location.href });
    if (!job || !job.active) {
      release();
      return;
    }
    await domReady();
    const t0 = 0; // 이 페이지에서 뜬 알림창은 모두 살펴봅니다.

    // 신청 버튼을 누른 뒤 새 페이지로 넘어온 경우: 결과만 확인합니다.
    if (job.stage !== 'opened') {
      await sleep(1200);
      const d = lastDialogSince(t0);
      const onForm = /BuddyAdd/i.test(location.pathname);
      const c = d || (onForm ? classifyLines(pageLines()) : null);
      await send({
        type: 'result',
        result: c && c.status !== 'unknown' ? c : { status: 'ok', detail: '신청 후 다음 화면으로 넘어갔어요.' },
      });
      return;
    }

    const s = job.settings;
    const steps = [];

    // 1) 화면이 준비될 때까지 기다립니다.
    let radios = { both: null, oneway: null };
    let submit = null;
    const deadline = Date.now() + 15000;
    for (;;) {
      const d = lastDialogSince(t0);
      if (d) {
        if (d.status === 'login') release();
        await send({ type: 'result', result: d.status === 'ok' ? { status: 'unknown', detail: d.detail } : d });
        return;
      }
      if (hasCaptcha()) {
        release();
        await send({ type: 'result', result: { status: 'captcha', detail: '보안 문자 입력 화면이 나왔어요.' } });
        return;
      }
      radios = findRadios();
      submit = findSubmit();
      if (submit && (radios.both || radios.oneway)) break;
      if (Date.now() > deadline) {
        const c = classifyLines(pageLines());
        if (c && c.status !== 'ok') {
          if (c.status === 'login') release();
          await send({ type: 'result', result: c });
          return;
        }
        await send({
          type: 'result',
          result: { status: 'layout', detail: '이웃추가 화면을 알아보지 못했어요.', diag: snapshot() },
        });
        return;
      }
      await sleep(300);
    }

    // 2) 서로이웃 / 이웃 고르기
    let kind = s.mode === 'oneway' ? 'oneway' : 'both';
    if (kind === 'both' && (!radios.both || isDisabled(radios.both))) {
      if (s.fallbackOneway && radios.oneway && !isDisabled(radios.oneway)) {
        kind = 'oneway';
        steps.push('서로이웃을 받지 않아 이웃으로 바꿈');
      } else {
        await send({
          type: 'result',
          result: { status: 'skipped', detail: '서로이웃 신청을 받지 않는 블로그예요.' },
        });
        return;
      }
    }
    const radio = kind === 'both' ? radios.both : radios.oneway;
    if (!radio || isDisabled(radio)) {
      const c = classifyLines(pageLines());
      await send({
        type: 'result',
        result: c && c.status !== 'ok' && c.status !== 'login' ? c : { status: 'skipped', detail: '선택할 수 있는 항목이 없어요.' },
      });
      return;
    }
    const picked = await choose(radio);
    steps.push((kind === 'both' ? '서로이웃' : '이웃') + (picked ? ' 선택' : ' 선택 실패'));
    if (!picked) {
      await send({
        type: 'result',
        result: { status: 'layout', detail: '서로이웃/이웃 선택이 되지 않았어요.', diag: snapshot() },
      });
      return;
    }
    await sleep(400);

    // 3) 인사말 넣기 (서로이웃일 때만 칸이 나옵니다)
    const box = findMessage();
    if (box && s.message) {
      setValue(box, s.message);
      steps.push('인사말 입력');
    } else if (!box && kind === 'both') {
      steps.push('인사말 칸 없음');
    }
    await sleep(300);
    submit = findSubmit() || submit;

    // 4) 테스트 모드: 누르지 않고 여기서 멈춥니다.
    if (s.dryRun) {
      mark(radio, '#0a7d33');
      mark(box, '#0a7d33');
      mark(submit, '#c2410c');
      release();
      await send({
        type: 'result',
        result: {
          status: 'dry',
          detail: steps.join(' → ') + ' → 확인 버튼 찾음(누르지 않음)',
          diag: { found: { radio: describe(radio), message: describe(box), submit: describe(submit) } },
        },
      });
      return;
    }

    // 5) 확인 누르기 — 한 번만
    const ack = await send({ type: 'stage', stage: 'submitting', kind });
    if (!ack || !ack.ok) return;
    const before = new Set(pageLines());
    const clickedAt = Date.now();
    submit.click();
    const outcome = await watchOutcome(clickedAt, before, submit, 10000);
    outcome.detail = norm(outcome.detail).slice(0, 120);
    outcome.kind = kind;
    await send({ type: 'result', result: outcome });
  };

  run().catch((err) => {
    send({ type: 'result', result: { status: 'error', detail: '오류: ' + String(err && err.message ? err.message : err).slice(0, 100) } });
  });
})();
