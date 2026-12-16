// 자동 점검: 실제 브라우저(Chromium)에서 앱을 띄워 핵심 기능이 동작하는지 확인한다.
//   node tests/smoke.mjs            오프라인 점검 (외부 요청 차단, 간이 깊이 사용)
//   node tests/smoke.mjs --online   AI 깊이 모델(Hugging Face)까지 실제로 내려받아 점검
//   node tests/smoke.mjs --comfy=http://127.0.0.1:8188
//                                   내 PC에 켜 둔 진짜 ComfyUI로 연결 시험까지 점검 (앱을 8080 포트로 띄운다.
//                                   ComfyUI는 `--enable-cors-header http://127.0.0.1:8080` 으로 켜 둘 것)
import { startServer } from './server.mjs';
import { startMockComfy } from './mock-comfy.mjs';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ONLINE = process.argv.includes('--online');
const REAL_COMFY = process.argv.find((a) => a.startsWith('--comfy='))?.slice('--comfy='.length) || '';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'smoothie-test-'));

const results = [];
async function step(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`✔ ${name} (${Date.now() - t0}ms)`);
  } catch (e) {
    results.push({ name, ok: false, error: e.message });
    console.log(`✘ ${name}\n    ${e.message}`);
  }
}
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };

const { server, url } = await startServer(REAL_COMFY ? 8080 : 0);
const mock = await startMockComfy(); // 가짜 ComfyUI (내 PC 연결 점검용)
const mockHost = mock.url.replace('http://', '');
const launch = { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] };
if (ONLINE && process.env.HTTPS_PROXY) launch.proxy = { server: process.env.HTTPS_PROXY, bypass: '127.0.0.1,localhost' };
const browser = await chromium.launch(launch);
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
// 가짜 ComfyUI를 일부러 꺼 두거나 막아 둔 동안 브라우저가 남기는 연결 실패 기록은 오류로 치지 않는다(앱이 안내문으로 처리한다)
page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|net::ERR/.test(m.text()) && !m.text().includes(mockHost)) errors.push(m.text()); });
// 내 PC 주소의 기본값(8188)에 진짜 ComfyUI가 떠 있어도 점검이 흔들리지 않게, 처음부터 가짜 서버를 가리키게 한다
await ctx.addInitScript((u) => { if (!localStorage.getItem('smoothie:comfy:v1')) localStorage.setItem('smoothie:comfy:v1', JSON.stringify({ url: u })); }, mock.url);
if (!ONLINE) await page.route((u) => !/^http:\/\/127\.0\.0\.1/.test(u.href), (r) => r.abort());

// ── 페이지 안에서 쓰는 도우미
const sample = (t) => page.evaluate((t) => {
  const st = window.__smoothie.stage;
  st.pause();
  st.seek(t);
  const c = document.createElement('canvas');
  c.width = 64; c.height = 36;
  const x = c.getContext('2d');
  x.drawImage(st.canvas, 0, 0, 64, 36);
  return Array.from(x.getImageData(0, 0, 64, 36).data);
}, t);
const diff = (a, b) => { let s = 0; for (let i = 0; i < a.length; i += 4) s += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]); return s / ((a.length / 4) * 3); };
const mean = (a) => { let s = 0; for (let i = 0; i < a.length; i += 4) s += a[i] + a[i + 1] + a[i + 2]; return s / ((a.length / 4) * 3); };
const setDraft = (patch) => page.evaluate(async (patch) => {
  const { state, touchDraft } = await import('./src/state.js');
  Object.assign(state.draft, patch);
  touchDraft();
  await window.__smoothie.stage.refresh();
}, patch);
const makeImage = (hue) => page.evaluate(async (hue) => {
  // 하늘·땅·기둥이 있는 단순한 장면 (움직임을 감지하기 쉽도록 무늬를 넣는다)
  const c = new OffscreenCanvas(960, 540);
  const x = c.getContext('2d');
  const g = x.createLinearGradient(0, 0, 0, 540);
  g.addColorStop(0, `hsl(${hue} 70% 25%)`); g.addColorStop(0.6, `hsl(${hue + 40} 80% 60%)`); g.addColorStop(0.61, '#3a2a1a'); g.addColorStop(1, '#8a6a3a');
  x.fillStyle = g; x.fillRect(0, 0, 960, 540);
  for (let i = 0; i < 40; i++) { x.fillStyle = `hsl(${(hue + i * 37) % 360} 80% ${30 + (i % 5) * 12}%)`; x.fillRect((i * 97) % 960, 330 + ((i * 53) % 200), 26, 14); }
  for (let i = 0; i < 30; i++) { x.fillStyle = 'rgba(255,255,255,0.8)'; x.fillRect((i * 131) % 960, (i * 71) % 300, 4, 4); }
  x.fillStyle = `hsl(${hue + 180} 60% 45%)`; x.fillRect(400, 150, 160, 330);
  x.fillStyle = '#fff'; x.fillRect(440, 190, 30, 30); x.fillRect(490, 190, 30, 30);
  const { addImageAsset } = await import('./src/lib/assets.js');
  return (await addImageAsset(await c.convertToBlob({ type: 'image/png' }), { source: 'upload', name: 'test' })).id;
}, hue);
const magic = (file) => {
  const b = fs.readFileSync(file);
  if (b.subarray(4, 8).toString('latin1') === 'ftyp') return 'mp4';
  if (b.readUInt32BE(0) === 0x1a45dfa3) return 'webm';
  return 'unknown';
};
const probeFrames = (file) => {
  try {
    const out = execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames,width,height', '-of', 'csv=p=0', file], { encoding: 'utf8' });
    const [w, h, n] = out.trim().split(',').map(Number);
    return { w, h, n };
  } catch { return null; } // ffprobe 가 없으면 건너뜀
};

let imgA, imgB, presets, fxList;
const poll = { calls: 0, requested: '' }; // 모의 무료 이미지 서버가 받은 요청
const sentPrompt = () => decodeURIComponent(new URL(poll.requested).pathname).replace(/^\/prompt\//, '');
const cardCount = (sel) => page.locator(`${sel} .card:not(.card-skeleton)`).count();

await step('앱이 오류 없이 열린다', async () => {
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__smoothie?.stage);
  const info = await page.evaluate(() => ({ renderer: !!window.__smoothie.stage.renderer, err: window.__smoothie.stage.error }));
  assert(info.renderer, 'WebGL2 렌더러 생성 실패: ' + info.err);
  await page.evaluate(() => { localStorage.clear(); });
  for (const t of ['video', 'ai', 'scene', 'gallery', 'image']) { await page.click(`.tabs button[data-tab=${t}]`); assert(await page.isVisible(`#tab-${t}`), `${t} 탭이 보이지 않음`); }
  assert(!errors.length, '콘솔 오류: ' + errors.join(' | '));
});

await step('이미지를 갤러리에 넣고 영상 탭으로 보낸다', async () => {
  imgA = await makeImage(210);
  imgB = await makeImage(20);
  await page.click('.tabs button[data-tab=gallery]');
  await page.waitForSelector('#gallery-grid .card');
  assert((await page.locator('#gallery-grid .card').count()) === 2, '갤러리 카드 수가 2가 아님');
  await page.locator(`#gallery-grid .card[data-id="${imgA}"] .btn-accent`).click();
  await page.waitForSelector('#tab-video.active');
  await page.evaluate(async () => {
    const { state, touchOutput } = await import('./src/state.js');
    Object.assign(state.output, { aspect: '16:9', res: 480, fps: 24 });
    touchOutput();
  });
  await setDraft({ duration: 2, cameras: ['dolly-in'], fx: [], loop: false, timing: 'normal' });
  await page.waitForFunction((id) => window.__smoothie.stage.renderer.hasSource(id), imgA);
  const px = await sample(0);
  assert(mean(px) > 20, '미리보기가 비어 있음(검은 화면)');
});

await step('모든 카메라 프리셋이 움직임을 만든다', async () => {
  presets = await page.evaluate(async () => (await import('./src/video/camera.js')).CAMERA_PRESETS.map((p) => p.id));
  assert(presets.length >= 30, `프리셋 수가 부족: ${presets.length}`);
  const bad = [];
  for (const id of presets) {
    await setDraft({ cameras: [id], intensity: 1 });
    const f = [await sample(0), await sample(0.9), await sample(1.99)];
    if (f.some((p) => !(mean(p) > 15))) { bad.push(`${id}: 빈 프레임`); continue; }
    const motion = Math.max(diff(f[0], f[1]), diff(f[1], f[2]), diff(f[0], f[2]));
    if (id === 'static' ? motion > 0.5 : motion < 1.0) bad.push(`${id}: 움직임 ${motion.toFixed(2)}`);
  }
  assert(!bad.length, bad.join(', '));
});

await step('카메라 무브는 최대 3개까지 겹친다', async () => {
  await setDraft({ cameras: [] });
  for (const id of ['dolly-in', 'orbit-right', 'handheld', 'pan-left']) await page.click(`[data-cam="${id}"]`);
  const cams = await page.evaluate(() => window.__smoothie.state.draft.cameras);
  assert(cams.length === 3 && !cams.includes('pan-left'), '겹침 제한이 동작하지 않음: ' + cams.join(','));
  assert((await page.locator('.preset.on[data-cam]').count()) === 3, '선택 표시가 3개가 아님');
});

await step('모든 시각 효과가 화면을 바꾼다', async () => {
  fxList = await page.evaluate(async () => (await import('./src/video/fx.js')).FX_PRESETS.map((p) => p.id));
  await setDraft({ cameras: ['static'], fx: [], fxAmount: 1 });
  const times = [0.3, 0.8, 1.3, 1.7];
  const base = [];
  for (const t of times) base.push(await sample(t));
  const bad = [];
  for (const id of fxList) {
    await setDraft({ fx: [id] });
    let d = 0;
    for (let i = 0; i < times.length; i++) d = Math.max(d, diff(base[i], await sample(times[i])));
    if (d < 0.4) bad.push(`${id}: 변화 ${d.toFixed(2)}`);
  }
  await setDraft({ fx: [] });
  assert(!bad.length, bad.join(', '));
});

await step('시작·끝 프레임 모드는 A에서 B로 넘어간다', async () => {
  await setDraft({ mode: 'single', srcA: imgA, cameras: ['static'] });
  const a = await sample(0);
  await setDraft({ srcA: imgB });
  await page.waitForFunction((id) => window.__smoothie.stage.renderer.hasSource(id), imgB);
  const b = await sample(0);
  await setDraft({ mode: 'morph', srcA: imgA, srcB: imgB });
  const m0 = await sample(0), m1 = await sample(1), m2 = await sample(1.999);
  assert(diff(a, m0) < 1.5, `시작이 A와 다름 (${diff(a, m0).toFixed(2)})`);
  assert(diff(b, m2) < 1.5, `끝이 B와 다름 (${diff(b, m2).toFixed(2)})`);
  assert(diff(a, m1) > 3 && diff(b, m1) > 3, '중간 프레임이 섞이지 않음');
  await setDraft({ mode: 'single', srcA: imgA, srcB: null });
});

await step('샷을 영상 파일로 내보낸다', async () => {
  await setDraft({ cameras: ['orbit-right', 'dolly-in'], fx: ['cinematic'], duration: 2 });
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 120000 }), page.click('#vid-export')]);
  const file = path.join(TMP, dl.suggestedFilename());
  await dl.saveAs(file);
  const kind = magic(file);
  assert(kind !== 'unknown', '알 수 없는 파일 형식');
  assert(fs.statSync(file).size > 20000, '파일이 너무 작음');
  const info = probeFrames(file);
  if (info) assert(info.n === 48 && info.w === 854 && info.h === 480, `프레임/크기 불일치: ${JSON.stringify(info)}`);
  console.log(`    → ${kind.toUpperCase()} ${fs.statSync(file).size} bytes${info ? ` · ${info.w}×${info.h} · ${info.n}프레임` : ''}`);
});

await step('씬빌더: 샷 추가·전환·이어가기·내보내기', async () => {
  await page.click('#vid-add');
  await setDraft({ srcA: imgB, cameras: ['crane-up'], fx: [] });
  await page.click('#vid-add');
  await page.click('.tabs button[data-tab=scene]');
  await page.waitForSelector('#shot-strip .shot-card');
  assert((await page.locator('#shot-strip .shot-card').count()) === 2, '샷 카드가 2개가 아님');
  await page.selectOption('#shot-strip .shot-card:nth-child(2) select', 'fade');
  const total = await page.evaluate(() => window.__smoothie.stage.total());
  assert(Math.abs(total - 3.4) < 0.01, `전체 길이 계산 오류: ${total}`);
  const inA = await sample(0.7), mid = await sample(1.7), inB = await sample(2.7);
  assert(diff(inA, mid) > 2 && diff(inB, mid) > 2, '전환 구간이 섞이지 않음');
  await page.click('#scene-extend');
  await page.waitForFunction(() => document.querySelectorAll('#shot-strip .shot-card').length === 3);
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 180000 }), page.click('#scene-export')]);
  const file = path.join(TMP, 'scene-' + dl.suggestedFilename());
  await dl.saveAs(file);
  assert(magic(file) !== 'unknown' && fs.statSync(file).size > 30000, '씬 내보내기 결과가 올바르지 않음');
  const info = probeFrames(file);
  if (info) assert(info.n === Math.round(5.4 * 24), `프레임 수 불일치: ${info.n}`);
});

await step('새로 고침해도 프로젝트가 남아 있다', async () => {
  await page.waitForTimeout(500);
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => window.__smoothie?.state);
  const n = await page.evaluate(() => window.__smoothie.state.shots.length);
  assert(n === 3, `복원된 샷 수: ${n}`);
  await page.click('.tabs button[data-tab=gallery]');
  await page.waitForSelector('#gallery-grid .card');
  const kinds = await page.evaluate(async () => (await (await import('./src/lib/assets.js')).listAssets()).map((a) => a.kind));
  assert(kinds.filter((k) => k === 'video').length === 2, '내보낸 영상이 갤러리에 저장되지 않음');
});

await step('이미지 생성: 무료 서버가 제한을 걸어도 기다렸다가 성공한다 (모의 서버)', async () => {
  // 실제 무료 서버는 45초에 1장 제한이 있어 테스트에서는 같은 응답 형식의 모의 서버를 쓴다.
  const png = Buffer.from(await page.evaluate(async () => {
    const c = new OffscreenCanvas(640, 360);
    const x = c.getContext('2d');
    x.fillStyle = '#204060'; x.fillRect(0, 0, 640, 360);
    x.fillStyle = '#e0a040'; x.fillRect(220, 120, 200, 200);
    const buf = new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
    return Array.from(buf);
  }));
  await page.route('https://image.pollinations.ai/**', (route) => {
    poll.calls++;
    poll.requested = route.request().url();
    const calls = poll.calls;
    const cors = { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'Retry-After' };
    if (calls === 1) return route.fulfill({ status: 402, headers: { ...cors, 'retry-after': '1', 'content-type': 'application/json' }, body: '{"error":{"code":"FREE_LIMIT"}}' });
    return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'image/png' }, body: png });
  });
  await page.click('.tabs button[data-tab=image]');
  const before = await page.locator('#img-results .card').count();
  await page.fill('#img-prompt', 'a quiet lake at dawn');
  await page.click('#tab-image .chips [data-id="anime"]');
  await page.click('#tab-image .engine-chips [data-id="cloud"]');
  await page.click('#img-generate');
  await page.waitForFunction((n) => document.querySelectorAll('#img-results .card:not(.card-skeleton)').length === n + 1, before, { timeout: 30000 });
  assert(poll.calls === 2, `재시도 횟수가 예상과 다름: ${poll.calls}`);
  const u = new URL(poll.requested);
  assert(decodeURIComponent(u.pathname).includes('a quiet lake at dawn, anime style'), '프롬프트에 스타일이 붙지 않음');
  assert(u.searchParams.get('width') === '1280' && u.searchParams.get('height') === '720', '요청 크기가 16:9가 아님');
});

await step('한국어 프롬프트는 영어로 옮겨서 보낸다 (모의 번역기·모의 서버)', async () => {
  // 낱말 나누기·사전 규칙
  const unit = await page.evaluate(async () => {
    const t = await import('./src/engines/translate.js');
    return {
      split: t.splitPrompt('귀여운 강아지 3마리 cinematic lighting, 수채화'),
      direct: [t.directTerm('수채화'), t.directTerm('지브리 스타일'), t.directTerm('귀여운 강아지')],
      gloss: t.applyGlossary('벚꽃이 흩날리는 한옥 마을', 'A village of cherry blossoms'),
      ko: [t.hasKorean('a red apple'), t.hasKorean('빨간 apple')],
    };
  });
  assert(JSON.stringify(unit.split) === JSON.stringify([[{ text: '귀여운 강아지 3마리', ko: true }, { text: 'cinematic lighting', ko: false }], [{ text: '수채화', ko: true }]]), '프롬프트 나누기가 예상과 다름: ' + JSON.stringify(unit.split));
  assert(unit.direct[0] === 'watercolor painting' && unit.direct[1] === 'Studio Ghibli style' && unit.direct[2] === null, '사전 바로 옮기기가 예상과 다름: ' + unit.direct.join(' | '));
  assert(unit.gloss === 'A village of cherry blossoms, hanok traditional Korean house', '빠진 핵심어를 덧붙이지 않음: ' + unit.gloss);
  assert(unit.ko[0] === false && unit.ko[1] === true, '한국어 감지가 틀림');

  // 브라우저 내장 번역기(Chrome Translator)와 같은 모양의 모의 객체를 넣어 전체 흐름을 본다
  await page.evaluate(() => {
    window.Translator = { availability: async () => 'available', create: async () => ({ translate: async (text) => (window.__lastTranslated = text, 'A small boat on the sea at sunset') }) };
  });
  await page.click('.tabs button[data-tab=image]');
  await page.click('#tab-image .chips [data-id="none"]');
  let n = await cardCount('#img-results');
  await page.fill('#img-prompt', '노을 지는 바다 위의 작은 배, 수채화');
  await page.click('#img-generate');
  await page.waitForFunction((n) => document.querySelectorAll('#img-results .card:not(.card-skeleton)').length === n + 1, n, { timeout: 30000 });
  assert(sentPrompt() === 'A small boat on the sea at sunset, watercolor painting', '서버로 보낸 프롬프트가 예상과 다름: ' + sentPrompt());
  assert((await page.textContent('#img-translated')).includes('영어로 옮김: A small boat on the sea at sunset, watercolor painting'), '번역 결과를 화면에 보여 주지 않음');
  const meta = await page.evaluate(async () => (await (await import('./src/lib/assets.js')).listAssets()).find((a) => a.meta?.promptEn)?.meta);
  assert(meta?.prompt === '노을 지는 바다 위의 작은 배, 수채화' && meta.promptEn === 'A small boat on the sea at sunset, watercolor painting', '갤러리에 원문과 영어가 함께 남지 않음');

  // 자동 번역을 끄면 쓴 그대로 보낸다
  await page.uncheck('#img-translate');
  n = await cardCount('#img-results');
  await page.fill('#img-prompt', '달빛 아래 고양이');
  await page.click('#img-generate');
  await page.waitForFunction((n) => document.querySelectorAll('#img-results .card:not(.card-skeleton)').length === n + 1, n, { timeout: 30000 });
  assert(sentPrompt() === '달빛 아래 고양이', '번역을 껐는데도 프롬프트가 바뀜: ' + sentPrompt());
  assert(await page.isHidden('#img-translated'), '번역을 껐는데 번역 결과가 보임');
  await page.check('#img-translate');
});

await step('AI 확대: 배율 규칙이 맞고, 엔진을 못 불러와도 앱이 멈추지 않는다', async () => {
  const f = await page.evaluate(async () => {
    const { upscaleFactors } = await import('./src/engines/upscale.js');
    return [upscaleFactors(512, 512), upscaleFactors(1280, 720), upscaleFactors(2048, 1024), upscaleFactors(3000, 2000)];
  });
  assert(JSON.stringify(f) === '[[2,4],[2],[2],[]]', '확대 배율 규칙이 예상과 다름: ' + JSON.stringify(f));
  const model = await page.evaluate(async () => { const r = await fetch('./vendor/models/realesr-general-x4v3.onnx'); return { ok: r.ok, size: (await r.arrayBuffer()).byteLength }; });
  assert(model.ok && model.size > 4e6, '확대 모델 파일이 사이트에 없음');
  if (ONLINE) return; // 실제 확대는 아래 [온라인] 단계에서 본다
  // 오프라인에서는 실행 엔진(CDN)을 못 받는다 → 오류를 알리고 버튼이 다시 살아나야 한다
  await page.click('.tabs button[data-tab=gallery]');
  const n = await cardCount('#gallery-grid');
  await page.locator(`#gallery-grid .card[data-id="${imgA}"] [data-act="upscale"]`).click();
  await page.waitForSelector('.lightbox [data-upscale="2"]');
  await page.waitForFunction(() => [...document.querySelectorAll('.toast')].some((t) => t.textContent.includes('AI 확대에 실패')), null, { timeout: 30000 });
  assert(await page.isEnabled('.lightbox [data-upscale="2"]'), '실패한 뒤 확대 버튼이 다시 켜지지 않음');
  await page.click('.lightbox .lightbox-close');
  assert((await cardCount('#gallery-grid')) === n, '실패했는데 갤러리 항목 수가 바뀜');
});

await step('텍스트→영상: 프롬프트로 장면을 그려 바로 샷으로 쓴다 (모의 서버)', async () => {
  await page.click('.tabs button[data-tab=video]');
  await page.click('#tab-video .seg [data-id="text"]');
  await page.fill('#vid-prompt', 'misty mountain valley');
  const prev = await page.evaluate(() => window.__smoothie.state.draft.srcA);
  await page.click('#vid-text-go');
  await page.waitForFunction((prev) => { const s = window.__smoothie; return s.state.draft.srcA && s.state.draft.srcA !== prev && s.stage.renderer.hasSource(s.state.draft.srcA); }, prev, { timeout: 30000 });
  assert(mean(await sample(0.5)) > 15, '생성한 장면이 미리보기에 나타나지 않음');
  await page.unroute('https://image.pollinations.ai/**');
});

// ── 내 PC 연결 (ComfyUI). 가짜 서버로 흐름을 보고, 진짜 서버는 --comfy 로 본다.
const pngSize = (buf) => ({ w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) });
const aiText = (sel) => page.locator(sel).textContent();
const waitText = (sel, re, timeout = 20000) => page.waitForFunction(([sel, src]) => new RegExp(src).test(document.querySelector(sel)?.textContent || ''), [sel, re.source], { timeout });
const waitToast = (re, timeout = 20000) => page.waitForFunction((src) => [...document.querySelectorAll('.toast')].some((t) => new RegExp(src).test(t.textContent)), re.source, { timeout });
const aiIdle = () => page.waitForFunction(() => !document.querySelector('#ai-go').hidden, null, { timeout: 30000 });
const newestAsset = (kind) => page.evaluate(async (kind) => {
  const a = (await (await import('./src/lib/assets.js')).listAssets()).find((x) => x.kind === kind);
  if (!a) return null;
  const bmp = await createImageBitmap(kind === 'image' ? a.blob : a.thumb);
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  const x = c.getContext('2d');
  x.drawImage(bmp, 0, 0);
  return { id: a.id, meta: a.meta, width: a.width, height: a.height, type: a.blob.type, size: a.blob.size, corner: Array.from(x.getImageData(4, 4, 1, 1).data.slice(0, 3)) };
}, kind);
const lastJob = () => mock.state.prompts.at(-1)?.workflow;
const nodeOf = (wf, cls) => Object.values(wf || {}).find((n) => n.class_type === cls);

await step('내 PC 연결: 꺼져 있을 때와 막혀 있을 때를 가려서 안내한다', async () => {
  const origin = new URL(url).origin;
  await page.click('.tabs button[data-tab=ai]');
  await page.waitForFunction(() => !document.querySelector('#ai-connect').disabled);
  // ① 아무것도 없는 주소 (방금 닫은 포트)
  const gone = await startMockComfy();
  gone.close();
  await page.fill('#ai-url', gone.url.replace('http://', ''));
  await page.click('#ai-connect');
  await waitText('#ai-conn-status', /ComfyUI를 찾지 못했습니다/);
  assert((await page.inputValue('#ai-url')) === gone.url, '주소를 http:// 꼴로 다듬지 않음: ' + (await page.inputValue('#ai-url')));
  assert((await aiText('#ai-conn-chip')) === '연결 안 됨', '연결되지 않았는데 연결됨으로 표시');
  // ② 켜져 있지만 이 사이트를 막고 있는 ComfyUI (기본 상태)
  mock.state.cors = null;
  await page.fill('#ai-url', mock.url);
  await page.click('#ai-connect');
  await waitText('#ai-conn-status', /--enable-cors-header/);
  assert(await page.evaluate(() => document.querySelector('#ai-guide').open), '막혔을 때 준비 안내를 펼쳐 주지 않음');
  const cmd = await aiText('#ai-command');
  assert(cmd === `python main.py --enable-cors-header ${origin}`, '실행 명령에 이 사이트 주소가 들어 있지 않음: ' + cmd);
  assert(!mock.state.prompts.length && !mock.state.uploads.length, '연결도 안 됐는데 작업을 보냄');
});

await step('내 PC 연결: 연결되면 그래픽 카드와 모델 파일 유무를 보여 준다', async () => {
  mock.state.cors = new URL(url).origin;
  mock.state.models = false;
  await page.click('#ai-connect');
  await waitText('#ai-conn-chip', /연결됨/);
  const chip = await aiText('#ai-conn-chip');
  assert(chip === '연결됨 · Mock RTX 4070 · 12GB', '그래픽 카드 표시가 예상과 다름: ' + chip);
  assert((await page.locator('#ai-models li.no').count()) === 3, '없는 모델 파일 3개를 알려 주지 않음');
  const links = await page.locator('#ai-models li.no a').evaluateAll((as) => as.map((a) => a.href));
  assert(links.length === 3 && links.every((h) => h.startsWith('https://huggingface.co/Comfy-Org/')), '모델 내려받기 주소가 없음: ' + links.join(' '));
  mock.state.models = true;
  await page.click('#ai-connect');
  await page.waitForFunction(() => document.querySelectorAll('#ai-models li.ok').length === 3);
  assert((await aiText('#ai-models')).includes('wan2.2_vae.safetensors'), '찾은 모델 파일 이름을 보여 주지 않음');
});

let aiVideoId;
await step('AI 영상: 시작 이미지와 프롬프트를 내 PC로 보내고, 돌아온 영상을 갤러리에 넣는다', async () => {
  await page.evaluate((id) => window.__smoothie.bus.emit('ai:start', id), imgA);
  await page.waitForFunction(() => !document.querySelector('#ai-start img').hidden);
  await page.fill('#ai-prompt', '소녀가 손을 흔든다');
  await page.click('#ai-size [data-id="port-s"]');
  await page.click('#ai-length [data-id="73"]');
  await page.fill('#ai-seed', '4242');
  mock.state.pollsBeforeDone = 3;
  const before = mock.state.prompts.length;
  await page.click('#ai-go');
  await waitText('#ai-status', /장면을 그리는 중 3\/20 · \d+초 지남/); // 웹소켓으로 온 진행 상황 + 지난 시간
  assert(await page.isVisible('#ai-cancel'), '만드는 동안 취소 버튼이 없음');
  await waitText('#ai-status', /완료! 갤러리에 저장했습니다 \(영상 1개\)/, 30000);
  assert(mock.state.prompts.length === before + 1, '작업을 한 번만 보내야 함');
  const wf = lastJob();
  const classes = Object.values(wf).map((n) => n.class_type).sort().join(',');
  assert(classes === 'CLIPLoader,CLIPTextEncode,CLIPTextEncode,CreateVideo,KSampler,LoadImage,ModelSamplingSD3,SaveVideo,UNETLoader,VAEDecode,VAELoader,Wan22ImageToVideoLatent', '워크플로 노드 구성이 예상과 다름: ' + classes);
  const lat = nodeOf(wf, 'Wan22ImageToVideoLatent').inputs;
  assert(lat.width === 480 && lat.height === 832 && lat.length === 73 && Array.isArray(lat.start_image), '크기·길이·시작 이미지가 제대로 들어가지 않음: ' + JSON.stringify(lat));
  const ks = nodeOf(wf, 'KSampler').inputs;
  assert(ks.seed === 4242 && ks.steps === 20, '시드·횟수가 예상과 다름: ' + JSON.stringify(ks));
  assert(wf[ks.positive[0]].inputs.text === 'A small boat on the sea at sunset', '프롬프트를 영어로 옮겨 보내지 않음: ' + wf[ks.positive[0]].inputs.text);
  assert(nodeOf(wf, 'UNETLoader').inputs.unet_name === 'wan2.2_ti2v_5B_fp16.safetensors' && nodeOf(wf, 'VAELoader').inputs.vae_name === 'wan2.2_vae.safetensors', '찾은 모델 파일을 쓰지 않음');
  const up = mock.state.uploads.at(-1);
  assert(nodeOf(wf, 'LoadImage').inputs.image === up.name, '올린 그림 이름과 워크플로의 그림 이름이 다름');
  const size = pngSize(up.bytes);
  assert(size.w === 480 && size.h === 832, `시작 이미지를 영상 크기에 맞춰 보내지 않음: ${size.w}×${size.h}`);
  assert(mock.state.wsClients > 0, '진행 상황용 웹소켓에 붙지 않음');
  const v = await newestAsset('video');
  aiVideoId = v.id;
  assert(v.meta.engine === 'comfy' && v.meta.model === 'wan2.2-5b' && v.meta.width === 320 && v.meta.height === 192 && Math.abs(v.meta.duration - 1) < 0.1, '영상 정보가 예상과 다름: ' + JSON.stringify(v.meta));
  assert(v.meta.prompt === '소녀가 손을 흔든다' && v.meta.promptEn === 'A small boat on the sea at sunset' && v.meta.seed === 4242 && v.meta.startFrom === imgA, '프롬프트·시드·시작 이미지 기록이 빠짐');
  assert(v.type === 'video/mp4' && v.size > 3000, '영상 파일이 온전하지 않음');
  assert(v.corner[2] > 150 && v.corner[0] < 90, '썸네일이 영상의 첫 장면(파랑)이 아님: ' + v.corner);
  assert((await page.locator(`#ai-results .card-video[data-id="${v.id}"]`).count()) === 1, '만든 영상이 결과 목록에 없음');
  assert((await aiText('#ai-translated')).includes('영어로 옮김'), '번역 결과를 보여 주지 않음');
});

await step('AI 영상: 이어 만들기는 영상의 마지막 장면을 시작 이미지로 넣는다', async () => {
  await page.locator(`#ai-results .card[data-id="${aiVideoId}"] [data-act="continue"]`).click();
  await waitToast(/마지막 장면을 시작 이미지로/);
  const img = await newestAsset('image');
  assert(img.meta.source === 'snapshot' && img.meta.from === aiVideoId, '마지막 장면 그림의 기록이 예상과 다름: ' + JSON.stringify(img.meta));
  assert(img.width === 320 && img.height === 192, `마지막 장면 크기가 다름: ${img.width}×${img.height}`);
  assert(img.corner[0] > 180 && img.corner[2] < 90, '꺼낸 장면이 영상의 마지막 장면(주황)이 아님: ' + img.corner);
  // 그 그림으로 한 번 더 만들면, 방금 꺼낸 장면이 내 PC로 올라가야 한다
  await page.click('#ai-go');
  await waitText('#ai-status', /완료!/, 30000);
  assert(mock.state.uploads.at(-1).name === `smoothie-${img.id}.png`, '이어 만들기 때 마지막 장면을 보내지 않음: ' + mock.state.uploads.at(-1).name);
});

await step('AI 영상: 메모리 부족·취소·모델 없음을 알기 쉽게 알린다', async () => {
  // ① 그래픽 카드 메모리 부족
  mock.state.failWith = 'oom';
  await page.click('#ai-go');
  await waitToast(/그래픽 카드 메모리가 모자랍니다/, 30000);
  await aiIdle();
  mock.state.failWith = null;
  // ② 취소: 내가 보낸 작업만 멈춘다
  mock.state.pollsBeforeDone = 1e6;
  const sent = mock.state.prompts.length;
  const videos = await cardCount('#ai-results');
  await page.click('#ai-go');
  await waitText('#ai-status', /장면을 그리는 중/);
  await page.click('#ai-cancel');
  await waitText('#ai-status', /취소했습니다/);
  const t0 = Date.now();
  while (mock.state.lastCancel?.path !== '/interrupt' && Date.now() - t0 < 5000) await new Promise((r) => setTimeout(r, 50));
  assert(mock.state.prompts.length === sent + 1, '취소할 작업이 보내지지 않았음');
  assert(mock.state.lastCancel?.path === '/interrupt' && mock.state.lastCancel.body.prompt_id === mock.state.prompts.at(-1).id, '내 작업 번호로 중단을 요청하지 않음: ' + JSON.stringify(mock.state.lastCancel));
  assert(mock.state.calls.includes('POST /queue'), '대기 줄에서 내 작업을 빼지 않음');
  assert((await cardCount('#ai-results')) === videos, '취소했는데 결과가 늘어남');
  mock.state.pollsBeforeDone = 2;
  // ②-2 ComfyUI가 도중에 꺼졌다 다시 켜져 작업이 사라지면, 끝없이 기다리지 않고 알린다
  mock.state.forget = true;
  const lost = await page.evaluate(async (base) => {
    const { runWorkflow } = await import('./src/engines/comfy.js');
    const { testVideo } = await import('./src/engines/comfy-workflows.js');
    try {
      await runWorkflow(base, testVideo({ image: 'x.png' }), { lostCheckEvery: 2 });
      return { ok: true };
    } catch (e) {
      return { kind: e.kind, message: e.message };
    }
  }, mock.url);
  mock.state.forget = false;
  assert(lost.kind === 'failed' && /작업이 사라졌습니다/.test(lost.message), '사라진 작업을 알아채지 못함: ' + JSON.stringify(lost));
  // 반대로, 오래 걸릴 뿐 줄에 남아 있는 작업은 사라졌다고 하지 않는다
  mock.state.pollsBeforeDone = 5;
  const slow = await page.evaluate(async (base) => {
    const { runWorkflow } = await import('./src/engines/comfy.js');
    const { testVideo } = await import('./src/engines/comfy-workflows.js');
    try {
      const out = await runWorkflow(base, testVideo({ image: 'x.png' }), { lostCheckEvery: 2 });
      return { kinds: out.map((r) => r.kind) };
    } catch (e) {
      return { kind: e.kind, message: e.message };
    }
  }, mock.url);
  mock.state.pollsBeforeDone = 2;
  assert(slow.kinds?.[0] === 'video', '줄에 남아 있는 작업을 끝까지 기다리지 않음: ' + JSON.stringify(slow));
  // ③ 모델 파일이 없으면 작업을 보내지 않고 무엇을 받아야 하는지 알려 준다
  mock.state.models = false;
  await page.click('#ai-connect');
  await page.waitForFunction(() => document.querySelectorAll('#ai-models li.no').length === 3);
  const n = mock.state.prompts.length;
  await page.click('#ai-go');
  await waitToast(/영상 모델 파일이 없습니다: wan2\.2_ti2v_5B_fp16\.safetensors/);
  await aiIdle();
  assert(mock.state.prompts.length === n, '모델이 없는데도 작업을 보냄');
  mock.state.models = true;
  await page.click('#ai-connect');
  await page.waitForFunction(() => document.querySelectorAll('#ai-models li.ok').length === 3);
});

await step('내 워크플로: 프롬프트·시작 이미지·시드 자리를 찾아 바꿔 끼운다', async () => {
  const unit = await page.evaluate(async () => {
    const { parseWorkflow, fillWorkflow } = await import('./src/engines/comfy-workflows.js');
    const tokens = parseWorkflow(JSON.stringify({
      1: { class_type: 'CLIPTextEncode', inputs: { text: 'masterpiece, {{prompt}}' } },
      2: { class_type: 'LoadImage', inputs: { image: '{{image}}' } },
      3: { class_type: 'KSampler', inputs: { seed: '{{ seed }}', steps: 8 } },
    }));
    // 표시 없는 파일: 샘플러 → (조건 노드) → 글 노드로 거슬러 올라가 찾아야 한다 (Wan 2.1 그림→영상 모양)
    const autoSrc = {
      p: { class_type: 'CLIPTextEncode', inputs: { text: 'old positive', clip: ['c', 0] } },
      n: { class_type: 'CLIPTextEncode', inputs: { text: 'old negative', clip: ['c', 0] } },
      w: { class_type: 'WanImageToVideo', inputs: { positive: ['p', 0], negative: ['n', 0], start_image: ['i', 0] } },
      i: { class_type: 'LoadImage', inputs: { image: 'example.png' } },
      k: { class_type: 'KSampler', inputs: { positive: ['w', 0], negative: ['w', 1], seed: 1, steps: 20 } },
    };
    const auto = parseWorkflow(JSON.stringify(autoSrc));
    const filled = fillWorkflow(auto, { prompt: 'new positive', image: 'mine.png', seed: 99 });
    return {
      ui: parseWorkflow(JSON.stringify({ nodes: [], links: [], version: 0.4 })),
      junk: parseWorkflow('not json').ok,
      list: parseWorkflow('[1,2]').ok,
      tokenSlots: tokens.slots,
      tokenFill: fillWorkflow(tokens, { prompt: 'hello', image: 'a.png', seed: 7 }),
      autoSlots: auto.slots,
      filled,
      untouched: auto.workflow.p.inputs.text,
    };
  });
  assert(unit.ui.ok === false && unit.ui.error.includes('내보내기(API)'), '화면용 워크플로 파일을 가려내지 못함');
  assert(unit.junk === false && unit.list === false, '엉뚱한 파일을 받아들임');
  assert(unit.tokenSlots.prompt && unit.tokenSlots.image && unit.tokenSlots.seed && !unit.tokenSlots.negative, '{{표시}} 자리를 찾지 못함: ' + JSON.stringify(unit.tokenSlots));
  assert(unit.tokenFill[1].inputs.text === 'masterpiece, hello' && unit.tokenFill[2].inputs.image === 'a.png' && unit.tokenFill[3].inputs.seed === 7 && unit.tokenFill[3].inputs.steps === 8, '{{표시}} 바꿔 끼우기가 틀림: ' + JSON.stringify(unit.tokenFill));
  assert(unit.autoSlots.prompt && unit.autoSlots.negative && unit.autoSlots.image && unit.autoSlots.seed, '표시 없는 파일에서 자리를 찾지 못함: ' + JSON.stringify(unit.autoSlots));
  assert(unit.filled.p.inputs.text === 'new positive' && unit.filled.n.inputs.text === 'old negative' && unit.filled.i.inputs.image === 'mine.png' && unit.filled.k.inputs.seed === 99, '자동으로 찾은 자리에 끼우기가 틀림: ' + JSON.stringify(unit.filled));
  assert(unit.untouched === 'old positive', '올려 둔 원본 워크플로를 바꿔 버림');

  // 화면에서: 파일을 올리고 실행하면 값이 끼워진 워크플로가 내 PC로 간다
  await page.click('#ai-mode [data-id="custom"]');
  const flow = {
    10: { class_type: 'LoadImage', inputs: { image: 'example.png' } },
    11: { class_type: 'CLIPTextEncode', inputs: { text: 'placeholder', clip: ['12', 1] } },
    12: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'dreamy-v1.safetensors' } },
    13: { class_type: 'KSampler', inputs: { positive: ['11', 0], seed: 5, steps: 4 } },
    14: { class_type: 'SaveVideo', inputs: { video: ['13', 0], filename_prefix: 'mine' } },
  };
  await page.setInputFiles('#ai-wf-file', { name: 'my-flow.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(flow)) });
  await waitText('#ai-wf-info', /my-flow\.json · 노드 5개 · .*프롬프트 ✔ · 시작 이미지 ✔ · 시드 ✔/);
  assert(await page.isHidden('#ai-size'), '내 워크플로에서는 크기 설정이 숨겨져야 함');
  await page.fill('#ai-prompt', 'a dancing robot');
  await page.fill('#ai-seed', '777');
  const n = mock.state.prompts.length;
  await page.click('#ai-go');
  await waitText('#ai-status', /완료!/, 30000);
  assert(mock.state.prompts.length === n + 1, '내 워크플로를 보내지 않음');
  const wf = lastJob();
  assert(wf[11].inputs.text === 'a dancing robot' && wf[13].inputs.seed === 777 && wf[13].inputs.steps === 4, '내 워크플로에 값이 끼워지지 않음: ' + JSON.stringify(wf));
  assert(wf[10].inputs.image === mock.state.uploads.at(-1).name && wf[10].inputs.image !== 'example.png', '시작 이미지를 올려서 끼우지 않음');
  const v = await newestAsset('video');
  assert(v.meta.model === 'custom:my-flow.json' && v.meta.engine === 'comfy', '결과 기록이 예상과 다름: ' + JSON.stringify(v.meta));
  // 새로 고쳐도 올려 둔 워크플로가 남아 있어야 한다 (이 브라우저에 저장)
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('smoothie:comfy:v1')));
  assert(saved.customName === 'my-flow.json' && saved.mode === 'custom' && JSON.parse(saved.customText)[11], '올린 워크플로를 저장하지 않음');
  // {{image}} 자리가 있는 워크플로는 시작 이미지 없이 보내지 않는다 (빈 이름을 보내면 ComfyUI가 알기 어려운 오류를 낸다)
  await page.click('#ai-start-clear');
  const needsImage = { 1: { class_type: 'LoadImage', inputs: { image: '{{image}}' } }, 2: { class_type: 'SaveImage', inputs: { images: ['1', 0], filename_prefix: 'mine' } } };
  await page.setInputFiles('#ai-wf-file', { name: 'needs-image.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(needsImage)) });
  await waitText('#ai-wf-info', /needs-image\.json · 노드 2개/);
  const before = mock.state.prompts.length;
  await page.click('#ai-go');
  await waitToast(/시작 이미지가 필요합니다/);
  assert(mock.state.prompts.length === before, '시작 이미지가 없는데도 작업을 보냄');
  await page.click('#ai-wf-clear');
  assert((await aiText('#ai-wf-info')).includes('아직 올린 워크플로가 없습니다'), '워크플로 지우기가 안 됨');
  await page.click('#ai-mode [data-id="wan"]');
});

await step('이미지: 「내 PC」 엔진은 ComfyUI에 있는 그림 모델로 그린다', async () => {
  await page.click('.tabs button[data-tab=image]');
  await page.click('#tab-image .engine-chips [data-id="comfy"]');
  await page.waitForFunction(() => document.querySelector('#img-ckpt').options.length === 2);
  assert(await page.isVisible('#img-ckpt'), '그림 모델 고르기가 보이지 않음');
  await page.selectOption('#img-ckpt', 'toon-xl.safetensors');
  await page.click('#tab-image .chips [data-id="none"]');
  await page.click('#tab-image .chips [data-id="16:9"]');
  await page.fill('#img-prompt', 'a red apple');
  await page.fill('#img-seed', '31');
  let n = await cardCount('#img-results');
  await page.click('#img-generate');
  await page.waitForFunction((n) => document.querySelectorAll('#img-results .card:not(.card-skeleton)').length === n + 1, n, { timeout: 30000 });
  const wf = lastJob();
  assert(nodeOf(wf, 'CheckpointLoaderSimple').inputs.ckpt_name === 'toon-xl.safetensors', '고른 그림 모델을 쓰지 않음');
  const ks = nodeOf(wf, 'KSampler').inputs;
  assert(wf[ks.positive[0]].inputs.text === 'a red apple' && ks.seed === 31, '프롬프트·시드가 예상과 다름');
  const lat = nodeOf(wf, 'EmptyLatentImage').inputs;
  assert(lat.width === 1280 && lat.height === 720, `요청 크기가 16:9가 아님: ${lat.width}×${lat.height}`);
  const img = await newestAsset('image');
  assert(img.meta.engine === 'comfy' && img.meta.prompt === 'a red apple' && img.width === 64, '갤러리 기록이 예상과 다름: ' + JSON.stringify(img.meta));
  assert(img.corner[1] > 150, '내 PC가 돌려준 그림이 아님: ' + img.corner);
  // ComfyUI에서 그 모델 파일이 사라졌으면(서버가 400) 무엇이 문제인지 알려 준다
  mock.state.checkpoints = ['other.safetensors'];
  n = await cardCount('#img-results');
  await page.click('#img-generate');
  await waitToast(/모델 파일을 찾지 못했습니다: toon-xl\.safetensors/);
  await page.waitForFunction(() => !document.querySelector('#img-generate').hidden);
  assert((await cardCount('#img-results')) === n, '실패했는데 그림이 늘어남');
  mock.state.checkpoints = ['dreamy-v1.safetensors', 'toon-xl.safetensors'];
  await page.click('#tab-image .engine-chips [data-id="cloud"]');
  assert(await page.isHidden('#img-ckpt'), '다른 엔진에서는 그림 모델 고르기가 숨겨져야 함');
});

if (REAL_COMFY) {
  await step('[내 PC] 진짜 ComfyUI에 연결해 그림 한 장을 영상으로 돌려받는다', async () => {
    await page.click('.tabs button[data-tab=ai]');
    await page.fill('#ai-url', REAL_COMFY);
    await page.click('#ai-connect');
    await waitText('#ai-conn-chip', /연결됨/, 30000);
    console.log(`    → ${await aiText('#ai-conn-chip')} · ${await aiText('#ai-conn-status')}`);
    await page.click('#ai-test');
    await waitText('#ai-status', /연결 시험 성공! 내 PC가 만든 320×192 · 1\.0초 영상을 받았습니다/, 120000);
    await page.fill('#ai-url', mock.url);
  });
}

if (ONLINE) {
  await step('[온라인] AI 깊이 모델이 실제로 동작한다', async () => {
    await page.click('.tabs button[data-tab=scene]');
    await page.waitForFunction(() => /AI 깊이 적용됨/.test(document.querySelector('.stage .chip')?.textContent || ''), null, { timeout: 180000 });
  });

  await step('[온라인] 번역 모델이 실제로 한국어를 영어로 옮긴다', async () => {
    const r = await page.evaluate(async () => {
      window.Translator = undefined; // 내장 번역기 없이, 브라우저에서 도는 번역 모델만으로
      const { translatePrompt } = await import('./src/engines/translate.js');
      return translatePrompt('우주복을 입은 고양이가 달 위에 서 있다, 수채화, cinematic lighting');
    });
    console.log(`    → ${r.via}: ${r.text}`);
    assert(r.via === 'model', `번역 모델을 쓰지 않음 (${r.via})`);
    assert(/cat/i.test(r.text) && /moon/i.test(r.text), '번역에 핵심 낱말(cat, moon)이 없음: ' + r.text);
    assert(r.text.includes('watercolor painting') && r.text.includes('cinematic lighting'), '사전 낱말·영어 부분이 그대로 남지 않음: ' + r.text);
    assert(!/[\u3131-\u318E\uAC00-\uD7A3]/.test(r.text), '번역 결과에 한국어가 남아 있음: ' + r.text);
  });

  await step('[온라인] AI 확대가 실제로 이미지를 2배로 키운다', async () => {
    // 조각 두 개로 나뉘는 크기(400×240)의 그림을 만들어 화면의 버튼으로 확대한다
    const src = await page.evaluate(async () => {
      const c = new OffscreenCanvas(400, 240);
      const x = c.getContext('2d');
      const g = x.createLinearGradient(0, 0, 400, 240);
      g.addColorStop(0, '#203a6a'); g.addColorStop(1, '#e8a04a');
      x.fillStyle = g; x.fillRect(0, 0, 400, 240);
      x.fillStyle = '#fff'; x.font = 'bold 44px sans-serif'; x.fillText('Smoothie', 90, 130);
      x.strokeStyle = '#111'; x.lineWidth = 3; for (let i = 0; i < 12; i++) { x.beginPath(); x.moveTo(20 + i * 32, 170); x.lineTo(40 + i * 32, 220); x.stroke(); }
      const { addImageAsset } = await import('./src/lib/assets.js');
      return (await addImageAsset(await c.convertToBlob({ type: 'image/png' }), { source: 'upload', name: 'upscale-test' })).id;
    });
    await page.click('.tabs button[data-tab=gallery]');
    await page.locator(`#gallery-grid .card[data-id="${src}"] [data-act="upscale"]`).click();
    // 끝나면 크게 보기 창이 새로 만든 이미지로 바뀐다
    await page.waitForFunction(() => /AI 2배 확대/.test(document.querySelector('.lightbox-info')?.textContent || ''), null, { timeout: 240000 });
    const r = await page.evaluate(async (src) => {
      const { listAssets, getAsset } = await import('./src/lib/assets.js');
      const up = (await listAssets()).find((a) => a.meta?.upscaledFrom === src);
      const orig = await getAsset(src);
      const px = async (blob, w, h, smooth) => {
        const c = new OffscreenCanvas(w, h); const x = c.getContext('2d', { willReadFrequently: true });
        x.imageSmoothingEnabled = true; x.imageSmoothingQuality = smooth;
        x.drawImage(await createImageBitmap(blob), 0, 0, w, h);
        return x.getImageData(0, 0, w, h).data;
      };
      // ① 다시 원래 크기로 줄이면 원본과 거의 같아야 한다 (엉뚱한 그림이 아님)
      const a = await px(orig.blob, 400, 240, 'high'); const b = await px(up.blob, 400, 240, 'high');
      let d = 0; for (let i = 0; i < a.length; i += 4) d += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
      // ② 그냥 늘린 것보다 윤곽이 또렷해야 한다 (이웃 픽셀 차이의 합으로 비교)
      const edge = (p, w, h) => { let s = 0; for (let y = 0; y < h; y++) for (let x = 1; x < w; x++) { const i = (y * w + x) * 4; s += Math.abs(p[i + 1] - p[i - 3]); } return s / (w * h); };
      const plain = await px(orig.blob, 800, 480, 'high'); const ai = await px(up.blob, 800, 480, 'high');
      // ③ 조각 경계(x=400)에 이음매가 없어야 한다
      const colDiff = (p, x) => { let s = 0; for (let y = 0; y < 480; y++) { const i = (y * 800 + x) * 4; s += Math.abs(p[i] - p[i - 4]) + Math.abs(p[i + 1] - p[i - 3]) + Math.abs(p[i + 2] - p[i - 2]); } return s / 480; };
      return { w: up.width, h: up.height, upscaled: up.meta.upscaled, type: up.blob.type, diff: d / (400 * 240 * 3), edgePlain: edge(plain, 800, 480), edgeAi: edge(ai, 800, 480), seam: colDiff(ai, 400), near: (colDiff(ai, 398) + colDiff(ai, 402)) / 2 };
    }, src);
    console.log(`    → ${r.w}×${r.h} ${r.type} · 원본과 차이 ${r.diff.toFixed(2)} · 또렷함 ${r.edgePlain.toFixed(2)} → ${r.edgeAi.toFixed(2)} · 경계 ${r.seam.toFixed(2)} (주변 ${r.near.toFixed(2)})`);
    assert(r.w === 800 && r.h === 480 && r.upscaled === 2, `결과 크기가 2배가 아님: ${r.w}×${r.h}`);
    assert(r.diff < 6, `확대한 그림이 원본과 다름 (차이 ${r.diff.toFixed(2)})`);
    assert(r.edgeAi > r.edgePlain * 1.05, `그냥 늘린 것보다 또렷하지 않음 (${r.edgePlain.toFixed(2)} → ${r.edgeAi.toFixed(2)})`);
    assert(r.seam < r.near + 6, `조각 경계에 이음매가 보임 (${r.seam.toFixed(2)} vs ${r.near.toFixed(2)})`);
    await page.click('.lightbox .lightbox-close');
  });
}

await step('실행 중 콘솔 오류가 없다', async () => {
  assert(!errors.length, errors.join(' | '));
});

await browser.close();
server.close();
mock.close();
fs.rmSync(TMP, { recursive: true, force: true });
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 통과`);
process.exit(failed.length ? 1 : 0);
