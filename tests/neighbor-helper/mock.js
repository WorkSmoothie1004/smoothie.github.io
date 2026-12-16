// 네이버를 흉내 낸 모형 서버 (PC 확장 프로그램 시험과 모바일 스크립트 시험이 함께 씁니다)
//
// 시험용 브라우저 안에서만 네이버 주소가 이 컴퓨터의 모형 서버로 연결됩니다.
// 모형 페이지는 네이버 모바일 이웃추가 화면을 기억에 의존해 흉내 낸 것이므로,
// 시험을 통과해도 실제 네이버 화면에서의 동작까지 보장하지는 않습니다.

const fs = require('fs');
const https = require('https');
const path = require('path');
const { execFileSync } = require('child_process');

// ---------- 모형 페이지 ----------
const page = (body) =>
  '<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>이웃추가</title></head><body>' + body + '</body></html>';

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
  // 알림창을 띄우자마자 다른 화면으로 보내 버리는 경우
  gone: (id) => page(`<script>alert('이미 서로이웃 신청이 진행중입니다.'); location.replace('/${id}');</script>`),
  // 알림창을 띄우고 "뒤로 가기"를 해 버리는 경우
  back: () => page(`<script>alert('이미 서로이웃입니다.'); history.back();</script>`),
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

// 블로그 링크가 보이는 모바일 블로그 화면
const FEED = page(`<h1>이웃새글</h1>
<a href="https://m.blog.naver.com/feed_one/223000000009">글</a>
<a href="/PostView.naver?blogId=feed_two&logNo=3">글</a>
<a href="https://m.blog.naver.com/found_one">이미 아는 사람</a>`);

const HOSTS = ['m.blog.naver.com', 'blog.naver.com', 'nid.naver.com', 'search.naver.com', 'm.search.naver.com'];

// tmp: 임시 인증서를 둘 폴더
async function startMock(tmp) {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=mock',
    '-keyout', path.join(tmp, 'key.pem'), '-out', path.join(tmp, 'cert.pem')], { stdio: 'ignore' });
  const submits = [];
  const flags = { loggedIn: false };
  const server = https.createServer(
    { key: fs.readFileSync(path.join(tmp, 'key.pem')), cert: fs.readFileSync(path.join(tmp, 'cert.pem')) },
    (req, res) => {
      const host = String(req.headers.host || '').split(':')[0];
      const url = new URL(req.url, 'https://' + host);
      const html = (body) => {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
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
          let kind = id.split('_')[0];
          if (kind === 'needlogin') kind = flags.loggedIn ? 'ok' : 'login';
          return html((FORMS[kind] || FORMS.weird)(id));
        }
        if (url.pathname === '/feed') return html(FEED);
        return html(page('<h1>블로그 홈</h1>'));
      }
      if (host === 'nid.naver.com') return html(page('<h1>로그인</h1><input type="password">'));
      if (host === 'blog.naver.com') return html(page('<h1>이웃추가 (PC 화면)</h1>'));
      if (host === 'search.naver.com' || host === 'm.search.naver.com') return html(SEARCH);
      res.writeHead(404);
      res.end();
    }
  );
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  return {
    submits,
    flags,
    close: () => server.close(),
    // 시험용 브라우저에 줄 옵션: 네이버 주소만 모형 서버로, 그 밖의 주소는 어디에도 닿지 않게
    chromeArgs: [
      '--no-proxy-server',
      '--host-resolver-rules=' + HOSTS.map((h) => 'MAP ' + h + ' 127.0.0.1:' + port).join(', ') + ', MAP * ~NOTFOUND',
      '--ignore-certificate-errors',
    ],
  };
}

module.exports = { startMock };
