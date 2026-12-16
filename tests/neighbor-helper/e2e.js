// 이웃추가 도우미 동작 시험
//
// 실제 네이버에는 접속하지 않습니다. 시험용 브라우저 안에서만 네이버 주소가
// 이 컴퓨터의 "모형 서버"로 연결되도록 해 두고, 확장 프로그램이 순서대로
// 잘 누르는지·멈춰야 할 때 멈추는지를 확인합니다. (openssl 필요)
//
//   node tests/neighbor-helper/e2e.js
//
// 모형 페이지는 네이버 모바일 이웃추가 화면을 기억에 의존해 흉내 낸 것이므로,
// 이 시험을 통과해도 실제 네이버 화면에서의 동작까지 보장하지는 않습니다.

const { chromium } = require('playwright');
const fs = require('fs');
const https = require('https');
const { execFileSync } = require('child_process');
const os = require('os');
const path = require('path');

const SRC = path.resolve(__dirname, '../../neighbor-helper');
const SHOTS = process.env.SHOTS_DIR || '';

// ---------- 모형 페이지 ----------
const page = (body) =>
  '<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>이웃추가</title></head><body>' + body + '</body></html>';

const classic = (id, onSubmit) =>
  page(`
<div class="header"><a href="#" class="btn_cancel">취소</a><h1>이웃추가</h1><a href="#" class="btn_ok" id="ok">확인</a></div>
<form id="buddyAddForm">
  <input type="radio" name="relation" id="buddyRadio" checked><label for="buddyRadio">이웃</label>
  <input type="radio" name="relation" id="bothBuddyRadio"><label for="bothBuddyRadio">서로이웃</label>
  <div id="msgwrap" style="display:none"><textarea class="textarea_t1" maxlength="200">우리 서로이웃해요~</textarea></div>
</form>
<script>
  const both = document.getElementById('bothBuddyRadio');
  const wrap = document.getElementById('msgwrap');
  document.forms[0].addEventListener('change', () => { wrap.style.display = both.checked ? 'block' : 'none'; });
  let sent = false;
  document.getElementById('ok').addEventListener('click', async (e) => {
    e.preventDefault();
    if (sent) return; sent = true;
    const type = both.checked ? 'both' : 'oneway';
    const msg = both.checked ? document.querySelector('textarea').value : '';
    ${onSubmit}
  });
  const submit = (type, msg) => fetch('/__submit?id=${id}&type=' + type + '&msg=' + encodeURIComponent(msg));
</script>`);

const FORMS = {
  // 예전부터 알려진 구조: 알림창으로 결과를 알리고 블로그로 이동
  ok: (id) => classic(id, `await submit(type, msg); alert('서로이웃을 신청하였습니다.'); location.href = '/${id}';`),
  // 확인 창을 한 번 더 띄우는 구조
  cfm: (id) => classic(id, `if (!confirm('서로이웃을 신청하시겠습니까?')) return; await submit(type, msg); alert('신청이 완료되었습니다.'); location.href = '/${id}';`),
  // 네이버의 하루 한도 안내
  limit: (id) => classic(id, `alert('하루에 신청 가능한 이웃수를 초과하였습니다. 내일 다시 시도해 주세요.');`),
  // 이미 신청해 둔 사람
  already: (id) => classic(id, `await submit(type, msg);`) + `<script>alert('이미 서로이웃 신청이 진행중입니다.');</script>`,
  // 서로이웃을 받지 않는 블로그
  nob: (id) => classic(id, `await submit(type, msg); alert('이웃으로 추가하였습니다.'); location.href = '/${id}';`).replace('id="bothBuddyRadio"', 'id="bothBuddyRadio" disabled'),
  // 아이디·클래스가 전혀 다른 새 구조: 글자만 보고 찾아야 하고, 입력 이벤트가 없으면 값이 반영되지 않음
  alt: (id) =>
    page(`
<main>
  <label><input type="radio" name="t" value="1" checked><span>이웃</span></label>
  <label><input type="radio" name="t" value="2"><span>서로이웃</span></label>
  <textarea placeholder="메시지를 입력하세요"></textarea>
  <button type="button" class="x1"><span>취소</span></button>
  <button type="button" class="x2"><span>확인</span></button>
</main>
<script>
  const model = { msg: '', type: 'oneway' };
  document.querySelector('textarea').addEventListener('input', (e) => { model.msg = e.target.value; });
  document.querySelectorAll('input[name=t]').forEach((r) => r.addEventListener('change', () => { model.type = r.value === '2' ? 'both' : 'oneway'; }));
  document.querySelector('.x2').addEventListener('click', async () => {
    await fetch('/__submit?id=${id}&type=' + model.type + '&msg=' + encodeURIComponent(model.msg));
    document.querySelector('main').innerHTML = '<p>서로이웃 신청이 완료되었습니다.</p>';
  });
</script>`),
  // 로그인이 풀린 경우
  login: () => page(`<script>location.replace('https://nid.naver.com/nidlogin.login?url=x');</script>`),
  // 네이버가 주소를 바꿔 다른 화면으로 보내는 경우
  moved: (id) => page(`<script>location.replace('https://blog.naver.com/BuddyAdd.naver?blogId=${id}');</script>`),
  // 전혀 알아볼 수 없는 화면
  weird: () => page(`<h1>블로그</h1><p>오늘의 글</p><a href="#" class="btn_more">더보기</a>`),
};

const SEARCH = page(`
<a href="https://blog.naver.com/found_one/223000000001">글 하나</a>
<a href="https://blog.naver.com/found_one">같은 사람</a>
<a href="https://m.blog.naver.com/PostView.naver?blogId=found_two&logNo=1">글 둘</a>
<a href="https://blog.naver.com/PostView.naver?blogId=Found_Three&logNo=2">글 셋</a>
<a href="https://blog.naver.com/me_myself/1">내 글</a>
<a href="https://blog.naver.com/PostList.naver">목록</a>
<a href="https://cafe.naver.com/somecafe">카페</a>`);

// ---------- 시험 도구 ----------
let failed = 0;
const check = (name, cond, extra) => {
  if (cond) console.log('  ok   ' + name);
  else {
    failed++;
    console.log('  FAIL ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : ''));
  }
};

(async () => {
  // 시험에서는 기다리는 시간만 짧게 바꾼 사본을 씁니다.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nbh-'));
  const ext = path.join(tmp, 'ext');
  fs.cpSync(SRC, ext, { recursive: true });
  const bg = path.join(ext, 'background.js');
  const srcBg = fs.readFileSync(bg, 'utf8');
  if (!srcBg.includes('intervalMinSec: 15')) throw new Error('간격 상수를 찾지 못했어요');
  fs.writeFileSync(bg, srcBg.replace('intervalMinSec: 15', 'intervalMinSec: 1'));

  // 모형 서버 (임시 인증서)
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=mock',
    '-keyout', path.join(tmp, 'key.pem'), '-out', path.join(tmp, 'cert.pem')], { stdio: 'ignore' });
  const submits = [];
  const server = https.createServer(
    { key: fs.readFileSync(path.join(tmp, 'key.pem')), cert: fs.readFileSync(path.join(tmp, 'cert.pem')) },
    (req, res) => {
      const host = String(req.headers.host || '').split(':')[0];
      const url = new URL(req.url, 'https://' + host);
      const html = (body) => {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(body);
      };
      if (host === 'm.blog.naver.com') {
        if (url.pathname === '/__submit') {
          submits.push({ id: url.searchParams.get('id'), type: url.searchParams.get('type'), msg: url.searchParams.get('msg') });
          res.writeHead(200, { 'content-type': 'text/plain' });
          return res.end('ok');
        }
        if (url.pathname.startsWith('/BuddyAddForm')) {
          const id = url.searchParams.get('blogId') || '';
          const make = FORMS[id.split('_')[0]] || FORMS.weird;
          return html(make(id));
        }
        return html(page('<h1>블로그 홈</h1>'));
      }
      if (host === 'nid.naver.com') return html(page('<h1>로그인</h1><input type="password">'));
      if (host === 'blog.naver.com') return html(page('<h1>이웃추가 (PC 화면)</h1>'));
      if (host === 'search.naver.com') return html(SEARCH);
      res.writeHead(404);
      res.end();
    }
  );
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const map = ['m.blog.naver.com', 'blog.naver.com', 'nid.naver.com', 'search.naver.com'].map((h) => 'MAP ' + h + ' 127.0.0.1:' + port).join(', ');

  const ctx = await chromium.launchPersistentContext(path.join(tmp, 'profile'), {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1000, height: 900 },
    args: [
      '--disable-extensions-except=' + ext,
      '--load-extension=' + ext,
      '--no-proxy-server',
      '--host-resolver-rules=' + map + ', MAP * ~NOTFOUND',
      '--ignore-certificate-errors',
    ],
  });

  let sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker'));
  const extId = new URL(sw.url()).host;
  const panel = await ctx.newPage();
  await panel.goto('chrome-extension://' + extId + '/panel.html');

  const store = (keys) => panel.evaluate((k) => chrome.storage.local.get(k), keys);
  const reset = async (settings) => {
    await panel.evaluate((s) => chrome.storage.local.clear().then(() => chrome.storage.local.set({ settings: s })), Object.assign({ intervalSec: 1 }, settings));
    submits.length = 0;
    await panel.reload();
  };
  const addIds = async (ids) => {
    await panel.fill('#ids', ids.join('\n'));
    await panel.click('#btn-add');
    await panel.waitForFunction((n) => document.querySelectorAll('#queue li').length >= n, ids.length);
  };
  const runToEnd = async (ms = 60000) => {
    await panel.click('#btn-start');
    await panel.waitForFunction(() => document.getElementById('btn-stop').disabled === false, null, { timeout: 5000 }).catch(() => {});
    await panel.waitForFunction(() => document.getElementById('btn-start').disabled === false, null, { timeout: ms });
    return store(['queue', 'log', 'run', 'daily', 'history']);
  };
  const byId = (log) => Object.fromEntries(log.map((e) => [e.id, e]));
  const openTabs = () => ctx.pages().map((p) => p.url());

  // --- A. 여러 경우가 섞인 목록 ---
  console.log('A. 여러 경우가 섞인 목록');
  await reset({ message: '안녕하세요, 반가워요!' });
  await addIds(['ok_a1', 'alt_b2', 'nob_c3', 'already_d4', 'weird_e5', 'cfm_f6', 'limit_g7', 'ok_h8']);
  if (SHOTS) await panel.screenshot({ path: path.join(SHOTS, 'panel-queue.png'), fullPage: true });
  let s = await runToEnd(90000);
  let L = byId(s.log);
  check('알려진 구조: 신청 완료', L.ok_a1 && L.ok_a1.status === 'ok', L.ok_a1);
  check('새 구조(글자로 찾기): 신청 완료', L.alt_b2 && L.alt_b2.status === 'ok', L.alt_b2);
  check('서로이웃 안 받는 블로그: 건너뜀', L.nob_c3 && L.nob_c3.status === 'skipped', L.nob_c3);
  check('이미 신청 중: 표시만 하고 넘어감', L.already_d4 && L.already_d4.status === 'already', L.already_d4);
  check('알 수 없는 화면: 누르지 않고 기록', L.weird_e5 && L.weird_e5.status === 'layout' && !!L.weird_e5.diag, L.weird_e5);
  check('확인 창이 뜨는 구조: 신청 완료', L.cfm_f6 && L.cfm_f6.status === 'ok', L.cfm_f6);
  check('네이버 한도 안내: 멈춤', L.limit_g7 && L.limit_g7.status === 'limit' && !s.run.active, L.limit_g7);
  check('한도 뒤의 사람은 건드리지 않음', !L.ok_h8, L.ok_h8);
  check('남은 목록 보존', JSON.stringify(s.queue) === JSON.stringify(['limit_g7', 'ok_h8', 'weird_e5']), s.queue);
  check('신청은 정확히 3건, 모두 서로이웃 + 내 인사말',
    submits.length === 3 && submits.every((x) => x.type === 'both' && x.msg === '안녕하세요, 반가워요!'), submits);
  check('오늘 횟수 3', s.daily.count === 3, s.daily);
  check('작업 탭이 남아 있지 않음', openTabs().filter((u) => u.includes('naver.com')).length === 0, openTabs());
  if (SHOTS) await panel.screenshot({ path: path.join(SHOTS, 'panel-after.png'), fullPage: true });

  // --- B. 서로이웃을 안 받으면 이웃으로 ---
  console.log('B. 서로이웃을 받지 않으면 이웃으로 추가');
  await reset({ message: '안녕하세요', fallbackOneway: true });
  await addIds(['nob_x1']);
  s = await runToEnd();
  check('이웃으로 추가됨', s.log[0] && s.log[0].status === 'ok' && s.log[0].kind === 'oneway', s.log[0]);
  check('이웃 신청 1건', submits.length === 1 && submits[0].type === 'oneway', submits);

  // --- C. 이웃만 추가 ---
  console.log('C. "이웃" 방식');
  await reset({ mode: 'oneway' });
  await addIds(['ok_o1']);
  s = await runToEnd();
  check('이웃으로 신청', submits.length === 1 && submits[0].type === 'oneway' && s.log[0].status === 'ok', [submits, s.log[0]]);

  // --- D. 테스트 모드 ---
  console.log('D. 테스트 모드');
  await reset({ message: '테스트 문구', dryRun: true });
  await addIds(['ok_y1', 'ok_y2']);
  s = await runToEnd();
  check('아무것도 신청하지 않음', submits.length === 0, submits);
  check('기록은 테스트 1건', s.log.length === 1 && s.log[0].status === 'dry', s.log);
  check('목록 그대로', JSON.stringify(s.queue) === JSON.stringify(['ok_y1', 'ok_y2']), s.queue);
  check('오늘 횟수 0', s.daily.count === 0, s.daily);
  const dryTab = ctx.pages().find((p) => p.url().includes('BuddyAddForm'));
  check('확인용 탭이 열려 있음', !!dryTab, openTabs());
  if (dryTab) {
    check('탭 안에 인사말이 채워져 있음', (await dryTab.inputValue('textarea')) === '테스트 문구');
    if (SHOTS) await dryTab.screenshot({ path: path.join(SHOTS, 'dry-tab.png') });
    await dryTab.close();
  }

  // --- E. 로그인 풀림 ---
  console.log('E. 로그인이 풀린 경우');
  await reset({});
  await addIds(['login_z1', 'ok_z2']);
  s = await runToEnd();
  check('로그인 필요로 멈춤', s.log[0] && s.log[0].status === 'login' && !s.run.active, s.log);
  check('아무도 건너뛰지 않음', JSON.stringify(s.queue) === JSON.stringify(['login_z1', 'ok_z2']) && submits.length === 0, [s.queue, submits]);
  for (const p of ctx.pages()) if (p.url().includes('nid.naver.com')) await p.close();

  console.log('E2. 네이버가 다른 화면으로 보내는 경우');
  await reset({});
  await addIds(['moved_a1', 'moved_a2', 'moved_a3', 'ok_a4']);
  s = await runToEnd();
  check('세 번 연속 실패하면 스스로 멈춤', !s.run.active && s.log.length === 3 && s.log.every((e) => e.status === 'layout') && /연속/.test(s.run.note), [s.log.map((e) => e.status), s.run.note]);
  check('아무도 신청되지 않고 목록에 남음', submits.length === 0 && s.queue.includes('ok_a4') && s.queue.includes('moved_a2'), [submits, s.queue]);
  check('옮겨 간 주소가 진단 정보에 남음', s.log[0].diag && s.log[0].diag.movedTo === 'blog.naver.com/BuddyAdd.naver', s.log[0].diag);

  // --- F. 하루 횟수 ---
  console.log('F. 하루 횟수 상한');
  await reset({ dailyLimit: 2 });
  await addIds(['ok_p1', 'ok_p2', 'ok_p3']);
  s = await runToEnd();
  check('2명만 신청하고 멈춤', submits.length === 2 && s.daily.count === 2 && JSON.stringify(s.queue) === JSON.stringify(['ok_p3']), [submits.length, s.daily, s.queue]);
  await panel.click('#btn-start');
  await panel.waitForTimeout(2500);
  s = await store(['queue', 'run']);
  check('다시 눌러도 오늘은 더 하지 않음', submits.length === 2 && !s.run.active && s.queue.length === 1, [submits.length, s]);

  // --- G. 멈춤 버튼 ---
  console.log('G. 멈춤 버튼');
  await reset({});
  await addIds(['ok_r1', 'ok_r2']);
  await panel.click('#btn-start');
  await panel.waitForFunction(() => /신청하는 중/.test(document.getElementById('state').textContent), null, { timeout: 20000 });
  await panel.click('#btn-stop');
  await panel.waitForFunction(() => document.getElementById('btn-start').disabled === false);
  await panel.waitForTimeout(2500);
  s = await store(['queue', 'run', 'history', 'log']);
  // 누른 순간에 따라 0명 또는 1명이 신청되지만, 누구도 빠지거나 두 번 신청되면 안 됩니다.
  check('신청 도중 멈춰도 빠지는 사람이 없음',
    !s.run.active && submits.length <= 1 && s.queue.length + Object.keys(s.history || {}).length === 2 &&
    (submits.length === 0 ? s.queue[0] === 'ok_r1' : !s.queue.includes('ok_r1')), [submits, s.queue, s.history, s.log]);
  check('작업 탭이 닫힘', openTabs().filter((u) => u.includes('naver.com')).length === 0, openTabs());

  await reset({ intervalSec: 20 });
  await addIds(['ok_s1', 'ok_s2']);
  await panel.click('#btn-start');
  await panel.waitForFunction(() => /쉬는 중/.test(document.getElementById('state').textContent), null, { timeout: 20000 });
  await panel.click('#btn-stop');
  await panel.waitForFunction(() => document.getElementById('btn-start').disabled === false);
  await panel.waitForTimeout(1500);
  s = await store(['queue', 'run']);
  check('쉬는 동안 멈추면 다음 사람으로 넘어가지 않음', submits.length === 1 && !s.run.active && JSON.stringify(s.queue) === JSON.stringify(['ok_s2']), [submits, s]);

  // --- H. 같은 사람에게 두 번 신청하지 않음 ---
  console.log('H. 이미 처리한 사람은 다시 넣지 않음');
  await panel.fill('#ids', 'ok_s1\nok_s2\nhttps://blog.naver.com/brand_new/22300');
  await panel.click('#btn-add');
  await panel.waitForFunction(() => document.getElementById('collect-msg').textContent.length > 0);
  s = await store(['queue']);
  check('새 사람만 추가', JSON.stringify(s.queue) === JSON.stringify(['ok_s2', 'brand_new']), s.queue);

  // --- I. 모으기 ---
  console.log('I. 블로그 모으기');
  await reset({ myId: 'me_myself' });
  const searchTab = await ctx.newPage();
  await searchTab.goto('https://search.naver.com/search.naver?query=x');
  await panel.bringToFront();
  await panel.click('#btn-open');
  await panel.waitForFunction(() => document.getElementById('collect-msg').textContent.length > 0);
  s = await store(['queue']);
  check('열린 탭에서 모으기 (중복·내 아이디·메뉴 주소 제외)', JSON.stringify(s.queue) === JSON.stringify(['found_one', 'found_two', 'found_three']), s.queue);
  await searchTab.close();
  await reset({});
  await panel.fill('#kw', '휠체어 여행');
  await panel.click('#btn-kw');
  await panel.waitForFunction(() => document.getElementById('collect-msg').textContent.length > 0, null, { timeout: 30000 });
  s = await store(['queue']);
  check('검색어로 모으기', s.queue.length === 4 && s.queue.includes('found_two'), s.queue);
  check('검색용 탭은 닫힘', openTabs().filter((u) => u.includes('search.naver.com')).length === 0, openTabs());

  // --- J. 도우미가 열지 않은 탭은 건드리지 않음 ---
  console.log('J. 직접 연 이웃추가 화면은 건드리지 않음');
  await reset({ message: '건드리면 안 됨' });
  await addIds(['ok_q1']);
  const manual = await ctx.newPage();
  let sawAlert = false;
  manual.on('dialog', (d) => {
    sawAlert = true;
    d.accept();
  });
  await manual.goto('https://m.blog.naver.com/BuddyAddForm.naver?blogId=already_m1');
  await manual.waitForTimeout(1500);
  check('네이버 알림창이 그대로 뜸', sawAlert);
  check('아무것도 선택·입력하지 않음', (await manual.isChecked('#bothBuddyRadio')) === false && submits.length === 0);
  await manual.close();

  await ctx.close();
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failed ? '\n실패 ' + failed + '건' : '\n모두 통과');
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
