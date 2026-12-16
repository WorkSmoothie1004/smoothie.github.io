// 이웃추가 도우미 동작 시험 — 모바일용 유저스크립트
//
// 실제 네이버에는 접속하지 않습니다. 휴대폰 크기의 시험용 브라우저에
// 스크립트를 심고, 네이버 주소를 이 컴퓨터의 모형 서버(mock.js)로 연결해
// 한 탭 안에서 순서대로 잘 진행하는지·멈춰야 할 때 멈추는지를 확인합니다.
//
//   node tests/neighbor-helper/mobile.js      (Playwright, openssl 필요)
//
// 아이폰 사파리나 Firefox 자체에서 돌려 본 것은 아니며, 모형 페이지는 기억에 의존해
// 흉내 낸 것이므로 이 시험을 통과해도 실제 환경에서의 동작까지 보장하지는 않습니다.

const { chromium, devices } = require('playwright');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startMock } = require('./mock');
const { build, OUT } = require('../../tools/build-userscript');

const SHOTS = process.env.SHOTS_DIR || '';
const BLOG = 'https://m.blog.naver.com';

let failed = 0;
const check = (name, cond, extra) => {
  if (cond) console.log('  ok   ' + name);
  else {
    failed++;
    console.log('  FAIL ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : ''));
  }
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const built = build();
  console.log('0. 설치 파일');
  check('neighbor-helper.user.js 가 최신 상태', fs.readFileSync(OUT, 'utf8') === built);
  check('머리말(==UserScript==)로 시작', built.startsWith('// ==UserScript==') && /@match\s+https:\/\/m\.blog\.naver\.com\/\*/.test(built));
  // 시험에서는 기다리는 시간만 짧게 바꿉니다.
  if (!built.includes('intervalMinSec: 15')) throw new Error('간격 상수를 찾지 못했어요');
  const script = built.replace('intervalMinSec: 15', 'intervalMinSec: 1');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nbh-m-'));
  const mock = await startMock(tmp);
  const submits = mock.submits;
  const phone = Object.assign({}, devices['iPhone 13']);
  delete phone.defaultBrowserType;
  const ctx = await chromium.launchPersistentContext(
    path.join(tmp, 'profile'),
    Object.assign(phone, { channel: 'chromium', headless: true, ignoreHTTPSErrors: true, args: mock.chromeArgs })
  );
  await ctx.addInitScript({ content: script });

  // 상태를 들여다보는 용도의 탭 (진행에는 끼어들지 않습니다)
  const peek = await ctx.newPage();
  await peek.goto(BLOG + '/peek');
  const state = () => peek.evaluate(() => JSON.parse(localStorage.getItem('nbh:v1') || '{}'));
  const setState = (fn, arg) =>
    peek.evaluate(
      ([src, a]) => {
        const s = JSON.parse(localStorage.getItem('nbh:v1') || '{}');
        new Function('s', 'a', src)(s, a);
        localStorage.setItem('nbh:v1', JSON.stringify(s));
      },
      [fn, arg]
    );

  let page = await ctx.newPage();
  const reset = async (settings) => {
    await page.close();
    await peek.evaluate((s) => {
      localStorage.clear();
      localStorage.setItem('nbh:v1', JSON.stringify({ settings: s }));
    }, Object.assign({ intervalSec: 1 }, settings));
    submits.length = 0;
    mock.flags.loggedIn = false;
    page = await ctx.newPage(); // 새 탭 = 새 진행 탭
    await page.goto(BLOG + '/#nbh');
    await page.locator('#panel').waitFor();
  };
  const addIds = async (ids) => {
    await page.locator('#ids').fill(ids.join('\n'));
    await page.locator('#btn-add').click();
  };
  const until = async (fn, ms = 60000, what = '') => {
    const end = Date.now() + ms;
    for (;;) {
      const s = await state();
      if (fn(s)) return s;
      if (Date.now() > end) throw new Error('기다리다 시간 초과: ' + what + ' ' + JSON.stringify(s.run));
      await sleep(200);
    }
  };
  const runToEnd = async (ms) => {
    await page.locator('#btn-start').click();
    return until((s) => s.run && s.run.active === false && s.run.stoppedAt, ms, '진행 끝');
  };
  const byId = (log) => Object.fromEntries(log.map((e) => [e.id, e]));

  // --- A. 여러 경우가 섞인 목록 ---
  console.log('A. 여러 경우가 섞인 목록');
  await reset({ message: '안녕하세요, 반가워요!' });
  await addIds(['ok_a1', 'alt_b2', 'nob_c3', 'already_d4', 'gone_d5', 'back_d6', 'weird_e5', 'cfm_f6', 'limit_g7', 'ok_h8']);
  check('목록에 10명', (await state()).queue.length === 10);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'm-panel.png'), fullPage: false });
  let s = await runToEnd(120000);
  let L = byId(s.log);
  check('알려진 구조: 신청 완료', L.ok_a1 && L.ok_a1.status === 'ok', L.ok_a1);
  check('새 구조(글자로 찾기): 신청 완료', L.alt_b2 && L.alt_b2.status === 'ok', L.alt_b2);
  check('서로이웃 안 받는 블로그: 건너뜀', L.nob_c3 && L.nob_c3.status === 'skipped', L.nob_c3);
  check('이미 신청 중: 표시만 하고 넘어감', L.already_d4 && L.already_d4.status === 'already', L.already_d4);
  check('알림 뒤 다른 화면으로 보내도 문구를 놓치지 않음', L.gone_d5 && L.gone_d5.status === 'already', L.gone_d5);
  check('알림 뒤 "뒤로 가기"를 해도 문구를 놓치지 않음', L.back_d6 && L.back_d6.status === 'already', L.back_d6);
  check('알 수 없는 화면: 누르지 않고 기록', L.weird_e5 && L.weird_e5.status === 'layout' && !!L.weird_e5.diag, L.weird_e5);
  check('확인 창이 뜨는 구조: 신청 완료', L.cfm_f6 && L.cfm_f6.status === 'ok', L.cfm_f6);
  check('네이버 한도 안내: 멈춤', L.limit_g7 && L.limit_g7.status === 'limit', L.limit_g7);
  check('한도 뒤의 사람은 건드리지 않음', !L.ok_h8, L.ok_h8);
  check('남은 목록 보존', same(s.queue, ['limit_g7', 'ok_h8', 'weird_e5']), s.queue);
  check('신청은 정확히 3건, 모두 서로이웃 + 내 인사말',
    submits.length === 3 && submits.every((x) => x.type === 'both' && x.msg === '안녕하세요, 반가워요!'), submits);
  check('오늘 횟수 3', s.daily.count === 3, s.daily);
  await page.locator('#panel').waitFor();
  check('끝나면 도우미 화면이 열리고 이유를 알려 줌', /더 신청할 수 없다/.test(await page.locator('#note').textContent()));
  if (SHOTS) {
    await page.screenshot({ path: path.join(SHOTS, 'm-after.png') });
    await page.locator('#log').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(SHOTS, 'm-log.png') });
  }

  // --- B. 서로이웃을 안 받으면 이웃으로 ---
  console.log('B. 서로이웃을 받지 않으면 이웃으로 추가');
  await reset({ message: '안녕하세요', fallbackOneway: true });
  await addIds(['nob_x1']);
  s = await runToEnd();
  check('이웃으로 추가됨', s.log[0] && s.log[0].status === 'ok' && s.log[0].kind === 'oneway', s.log[0]);
  check('이웃 신청 1건', submits.length === 1 && submits[0].type === 'oneway', submits);

  // --- C. 이웃만 추가 (화면의 선택 버튼으로 바꾸기) ---
  console.log('C. "이웃" 방식');
  await reset({});
  await page.locator('input[name="mode"][value="oneway"]').check();
  await addIds(['ok_o1']);
  s = await runToEnd();
  check('이웃으로 신청', submits.length === 1 && submits[0].type === 'oneway' && s.log[0].status === 'ok', [submits, s.log[0]]);

  // --- D. 테스트 모드 ---
  console.log('D. 테스트 모드');
  await reset({ message: '테스트 문구' });
  await page.locator('#dry').check();
  await addIds(['ok_y1', 'ok_y2']);
  check('시작 버튼 이름이 바뀜', (await page.locator('#btn-start').textContent()) === '테스트 시작');
  s = await runToEnd();
  check('아무것도 신청하지 않음', submits.length === 0, submits);
  check('기록은 테스트 1건', s.log.length === 1 && s.log[0].status === 'dry', s.log);
  check('목록 그대로', same(s.queue, ['ok_y1', 'ok_y2']), s.queue);
  check('오늘 횟수 0', s.daily.count === 0, s.daily);
  check('이웃추가 화면에 그대로 머무름', page.url().includes('BuddyAddForm') && page.url().includes('ok_y1'), page.url());
  check('인사말이 채워져 있음', (await page.inputValue('textarea.textarea_t1')) === '테스트 문구');
  await page.locator('#bar').waitFor();
  check('아래 띠로 결과를 알려 줌 (화면을 덮지 않음)', /테스트를 마쳤어요/.test(await page.locator('#bar-text').textContent()) && !(await page.locator('#panel').isVisible()));
  check('네이버 알림창을 원래대로 돌려놓음', await page.evaluate(() => /native code/.test(String(window.alert))));
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'm-dry.png') });

  // --- E. 로그인이 풀린 경우 ---
  console.log('E. 로그인이 풀린 경우');
  await reset({});
  await addIds(['needlogin_z1', 'ok_z2']);
  await page.locator('#btn-start').click();
  await page.waitForURL(/nid\.naver\.com/);
  await sleep(2500);
  s = await state();
  check('로그인 화면에서 기다림 (아무도 건너뛰지 않음)', s.run.active && s.run.job && s.run.job.id === 'needlogin_z1' && s.log.length === 0 && submits.length === 0, [s.run, s.log]);
  mock.flags.loggedIn = true; // 로그인을 마치면 네이버가 원래 화면으로 돌려보냅니다.
  await page.goto(BLOG + '/BuddyAddForm.naver?blogId=needlogin_z1');
  s = await until((x) => x.run.active === false && x.run.stoppedAt, 30000, '로그인 뒤 이어서');
  check('로그인 뒤 이어서 두 명 모두 신청', submits.length === 2 && s.log.every((e) => e.status === 'ok') && s.queue.length === 0, [submits, s.log]);

  // --- F. 하루 횟수 ---
  console.log('F. 하루 횟수 상한');
  await reset({ dailyLimit: 2 });
  await addIds(['ok_p1', 'ok_p2', 'ok_p3']);
  s = await runToEnd();
  check('2명만 신청하고 멈춤', submits.length === 2 && s.daily.count === 2 && same(s.queue, ['ok_p3']), [submits.length, s.daily, s.queue]);
  await page.locator('#btn-start').click();
  await sleep(2500);
  s = await state();
  check('다시 눌러도 오늘은 더 하지 않음', submits.length === 2 && !s.run.active && s.queue.length === 1, [submits.length, s.run, s.queue]);

  // --- G. 멈춤 ---
  console.log('G. 멈춤 버튼');
  await reset({ intervalSec: 20 });
  await addIds(['ok_s1', 'ok_s2']);
  await page.locator('#btn-start').click();
  await until((x) => x.run.active && !x.run.job && x.run.nextAt, 20000, '쉬는 중');
  await page.locator('#bar-stop').waitFor();
  check('쉬는 동안 아래 띠에 남은 시간 표시', /다음 신청까지 \d+초/.test(await page.locator('#bar-text').textContent()));
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'm-bar.png') });
  await page.locator('#bar-stop').click();
  await sleep(1500);
  s = await state();
  check('쉬는 동안 멈추면 다음 사람으로 넘어가지 않음', submits.length === 1 && !s.run.active && same(s.queue, ['ok_s2']), [submits, s.queue, s.run]);

  await reset({});
  await addIds(['ok_r1', 'ok_r2']);
  await page.locator('#btn-start').click();
  await page.waitForURL(/BuddyAddForm/);
  await page.locator('#bar-stop').click();
  await sleep(2500);
  s = await state();
  check('신청 도중 멈춰도 빠지는 사람이 없음',
    !s.run.active && submits.length <= 1 && s.queue.length + Object.keys(s.history || {}).length === 2 &&
    (submits.length === 0 ? s.queue[0] === 'ok_r1' : !s.queue.includes('ok_r1')), [submits, s.queue, s.history, s.log]);

  // --- H. 같은 사람에게 두 번 신청하지 않음 ---
  console.log('H. 이미 처리한 사람은 다시 넣지 않음');
  await reset({});
  await addIds(['ok_t1']);
  await runToEnd();
  await page.locator('#panel').waitFor();
  await addIds(['ok_t1', 'https://m.blog.naver.com/brand_new/22300']);
  s = await state();
  check('새 사람만 추가', same(s.queue, ['brand_new']), s.queue);
  check('안내 문구', /1명을 목록에 넣었어요.*1명은 뺐어요/.test(await page.locator('#collect-msg').textContent()));

  // --- I. 모으기 ---
  console.log('I. 블로그 모으기');
  await reset({ myId: 'me_myself' });
  await page.locator('#btn-close').click();
  await page.goto(BLOG + '/feed');
  check('닫아 두면 작은 버튼만 보임', (await page.locator('#fab').isVisible()) && !(await page.locator('#panel').isVisible()));
  await page.locator('#fab').click();
  await page.locator('#btn-here').click();
  s = await state();
  check('이 화면에서 모으기', same(s.queue, ['feed_one', 'feed_two', 'found_one']), s.queue);
  await page.locator('#kw').fill('휠체어 여행');
  await page.locator('#btn-kw').click();
  await page.waitForURL(/m\.search\.naver\.com/);
  check('모바일 블로그 검색으로 이동', decodeURIComponent(page.url()).includes('query=휠체어 여행'), page.url());
  await page.waitForURL(/m\.blog\.naver\.com/, { timeout: 20000 });
  await page.locator('#panel').waitFor();
  s = await state();
  check('검색에서 모아 돌아옴 (중복·내 아이디·메뉴 주소 제외)', same(s.queue, ['feed_one', 'feed_two', 'found_one', 'found_two', 'found_three']), s.queue);
  check('돌아온 뒤 주소가 깨끗함', !page.url().includes('nbh'), page.url());
  check('안내 문구', /2명을 목록에 넣었어요/.test(await page.locator('#collect-msg').textContent()), await page.locator('#collect-msg').textContent());

  // --- J. 진행 중이 아닐 때는 건드리지 않음 ---
  console.log('J. 진행 중이 아닐 때는 네이버 화면을 건드리지 않음');
  await reset({ message: '건드리면 안 됨' });
  await addIds(['ok_q1']);
  let sawAlert = false;
  page.on('dialog', (d) => {
    sawAlert = true;
    d.accept();
  });
  await page.goto(BLOG + '/BuddyAddForm.naver?blogId=already_m1');
  await sleep(1500);
  check('네이버 알림창이 그대로 뜸', sawAlert);
  check('아무것도 선택·입력하지 않음', (await page.isChecked('#bothBuddyRadio')) === false && submits.length === 0);
  await page.goto('https://m.search.naver.com/search.naver?query=x');
  await sleep(2500);
  check('직접 연 검색 화면에서는 아무 일도 하지 않음', page.url().includes('m.search.naver.com') && (await state()).queue.length === 1);
  await page.goto(BLOG + '/#nbh-add=abc123:evil_one,evil_two');
  await sleep(800);
  await page.goto('https://m.search.naver.com/search.naver?query=x#nbh-collect=abc123');
  await page.waitForURL(/m\.blog\.naver\.com/, { timeout: 20000 });
  await sleep(800);
  s = await state();
  check('남이 만든 링크로는 대기 목록에 넣을 수 없음', same(s.queue, ['ok_q1']), s.queue);

  // --- K. 다른 탭 · 오래 방치 ---
  console.log('K. 다른 탭과 오래 방치된 경우');
  await reset({ intervalSec: 20 });
  await addIds(['ok_k1', 'ok_k2']);
  await page.locator('#btn-start').click();
  await until((x) => x.run.active && !x.run.job && x.run.nextAt, 20000, '쉬는 중');
  const other = await ctx.newPage();
  await other.goto(BLOG + '/BuddyAddForm.naver?blogId=ok_k2');
  await other.locator('#bar').waitFor();
  await sleep(1500);
  s = await state();
  check('다른 탭은 끼어들지 않음', /다른 탭에서/.test(await other.locator('#bar-text').textContent()) && submits.length === 1 && s.run.active && same(s.queue, ['ok_k2']), [submits, s.run, s.queue]);
  await other.close();
  await page.close(); // 진행하던 탭을 닫아 버림
  await setState('s.run.touchedAt = Date.now() - 11 * 60000;');
  page = await ctx.newPage();
  await page.goto(BLOG + '/');
  await sleep(800);
  s = await state();
  check('오래 방치되면 스스로 꺼 둠', !s.run.active && /오래 멈춰/.test(s.run.note) && same(s.queue, ['ok_k2']) && submits.length === 1, [s.run, s.queue]);

  await ctx.close();
  mock.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failed ? '\n실패 ' + failed + '건' : '\n모두 통과');
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
