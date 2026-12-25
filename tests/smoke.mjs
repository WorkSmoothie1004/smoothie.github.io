// 자동 점검: 실제 브라우저(Chromium)에서 앱을 띄워 핵심 기능이 동작하는지 확인한다.
//   node tests/smoke.mjs            오프라인 점검 (외부 요청 차단, 간이 깊이 사용)
//   node tests/smoke.mjs --online   AI 깊이 모델(Hugging Face)까지 실제로 내려받아 점검
//   node tests/smoke.mjs --comfy=http://127.0.0.1:8188
//                                   내 PC에 켜 둔 진짜 ComfyUI로 연결 시험까지 점검 (앱을 8080 포트로 띄운다.
//                                   ComfyUI는 `--enable-cors-header http://127.0.0.1:8080` 으로 켜 둘 것)
import { startServer, ISOLATION_HEADERS } from './server.mjs';
import { startMockComfy } from './mock-comfy.mjs';
import { createRequire } from 'node:module';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ONLINE = process.argv.includes('--online');
const REAL_COMFY = process.argv.find((a) => a.startsWith('--comfy='))?.slice('--comfy='.length) || '';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'smoothie-test-'));
const ROOT = path.resolve(import.meta.dirname, '..');

const results = [];
const failedRequests = []; // 점검이 멈췄을 때 까닭을 찾는 데 쓴다
async function step(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`✔ ${name} (${Date.now() - t0}ms)`);
  } catch (e) {
    results.push({ name, ok: false, error: e.message });
    console.log(`✘ ${name}\n    ${e.message}`);
    // 무엇을 하다 멈췄는지 알 수 있게 화면에 떠 있던 안내를 함께 남긴다
    const seen = await page.evaluate(() => [...document.querySelectorAll('.toast, .tab.active .status-line')].map((n) => n.textContent.trim()).filter(Boolean).join(' | ')).catch(() => '');
    if (seen) console.log(`    화면 안내: ${seen}`);
    if (failedRequests.length) console.log(`    실패한 요청: ${failedRequests.slice(-3).join(' | ')}`);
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
page.on('requestfailed', (r) => { failedRequests.push(`${r.url().slice(0, 300)} (${r.failure()?.errorText})`); if (failedRequests.length > 20) failedRequests.shift(); });
// 가짜 ComfyUI를 일부러 꺼 두거나 막아 둔 동안 브라우저가 남기는 연결 실패 기록은 오류로 치지 않는다(앱이 안내문으로 처리한다)
page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|net::ERR/.test(m.text()) && !m.text().includes(mockHost)) errors.push(m.text()); });
// 내 PC 주소의 기본값(8188)에 진짜 ComfyUI가 떠 있어도 점검이 흔들리지 않게, 처음부터 가짜 서버를 가리키게 한다
// 모델 미리 읽기(warmup)는 연결할 때 저절로 작업을 하나 보내 다른 단계의 작업 수 세기를 흔들므로 꺼 두고, 따로 한 단계에서 켜서 본다
await ctx.addInitScript((u) => { if (!localStorage.getItem('smoothie:comfy:v1')) localStorage.setItem('smoothie:comfy:v1', JSON.stringify({ url: u, warmup: false })); }, mock.url);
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
const CLOUD_URL = 'https://image.pollinations.ai/**';
let cloudRoute; // 모의 무료 이미지 서버 (필요한 단계에서만 켠다)
const sentPrompt = () => decodeURIComponent(new URL(poll.requested).pathname).replace(/^\/prompt\//, '');
const cardCount = (sel) => page.locator(`${sel} .card:not(.card-skeleton)`).count();
// 브라우저 내장 번역기(Chrome Translator)와 같은 모양의 모의 객체. window.__translate 를 넣으면 그 답을 쓴다.
const mockTranslator = () => page.evaluate(() => {
  // window.__translateDelay(ms)를 넣으면 그만큼 걸리는 번역기가 되고, window.__translateLog 에 언제 옮겼는지 남긴다
  window.Translator = { availability: async () => 'available', create: async () => ({ translate: async (text) => {
    const t0 = Date.now();
    if (window.__translateDelay) await new Promise((r) => setTimeout(r, window.__translateDelay));
    window.__translateLog?.push({ text, t0, t1: Date.now() });
    return (window.__lastTranslated = text, window.__translate?.(text) || 'A small boat on the sea at sunset');
  } }) };
});

await step('앱이 오류 없이 열린다', async () => {
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__smoothie?.stage);
  const info = await page.evaluate(() => ({ renderer: !!window.__smoothie.stage.renderer, err: window.__smoothie.stage.error }));
  assert(info.renderer, 'WebGL2 렌더러 생성 실패: ' + info.err);
  // 지난 실행의 흔적을 지우고, 시작 설정(가짜 ComfyUI 주소, 미리 읽기 끔)만 다시 넣는다
  await page.evaluate((u) => { localStorage.clear(); localStorage.setItem('smoothie:comfy:v1', JSON.stringify({ url: u, warmup: false })); }, mock.url);
  for (const t of ['character', 'script', 'video', 'ai', 'scene', 'gallery', 'image']) { await page.click(`.tabs button[data-tab=${t}]`); assert(await page.isVisible(`#tab-${t}`), `${t} 탭이 보이지 않음`); }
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
  cloudRoute = (route) => {
    poll.calls++;
    poll.requested = route.request().url();
    const calls = poll.calls;
    const cors = { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'Retry-After' };
    if (calls === 1) return route.fulfill({ status: 402, headers: { ...cors, 'retry-after': '1', 'content-type': 'application/json' }, body: '{"error":{"code":"FREE_LIMIT"}}' });
    return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'image/png' }, body: png });
  };
  await page.route(CLOUD_URL, cloudRoute);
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
  await mockTranslator();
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
  await page.unroute(CLOUD_URL);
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
      await runWorkflow(base, testVideo({ image: 'example.png' }), { lostCheckEvery: 2 });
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
      const out = await runWorkflow(base, testVideo({ image: 'example.png' }), { lostCheckEvery: 2 });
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

// ── 캐릭터
const chars = () => page.evaluate(() => JSON.parse(localStorage.getItem('smoothie:characters:v1') || '[]'));
const MONGI_EN = 'an orange baby fox with a green scarf, big brown eyes';
const DALI_EN = 'a white baby rabbit, pink eyes, yellow raincoat';
const setTranslations = (table) => page.evaluate((table) => { window.__translate = (text) => table[text]; }, table);
const waitCard = (n) => page.waitForFunction((n) => document.querySelectorAll('#img-results .card:not(.card-skeleton)').length === n + 1, n, { timeout: 30000 });

await step('캐릭터: 이름 규칙·로마자 표기·@이름 찾기가 맞다', async () => {
  const unit = await page.evaluate(async () => {
    const c = await import('./src/lib/characters.js');
    const list = [{ id: 'a', name: '몽이' }, { id: 'b', name: '몽이짱' }, { id: 'c', name: 'Max' }];
    return {
      roman: ['몽이', '달이', '하루', '한별', 'Max2', '!!'].map(c.romanize),
      bad: ['', '몽 이', '@몽이', '가'.repeat(13)].map((n) => !!c.nameProblem(n)),
      ok: c.nameProblem('몽이'),
      found: [
        c.findMentions('@몽이짱이 @몽이를 본다', list).map((x) => x.name),
        c.findMentions('@max and @몽이, @MAX again', list).map((x) => x.name),
        c.findMentions('몽이가 걷는다 (@ 없음), 메일 a@b.com', list).map((x) => x.name),
      ],
      none: await c.castPrompt('@없는이름 이 걷는다'),
      gloss: (await import('./src/engines/translate.js')).applyGlossary('아기 허스키, 코랄색 리본, 줄무늬 잠옷', 'Baby Hussky, coral, striped pajamas'),
    };
  });
  assert(unit.roman.join(',') === 'Mongi,Dali,Haru,Hanbyeol,Max2,Character', '로마자 표기가 예상과 다름: ' + unit.roman.join(','));
  assert(unit.bad.every(Boolean) && unit.ok === null, '이름 규칙이 예상과 다름: ' + JSON.stringify(unit.bad) + ' / ' + unit.ok);
  assert(JSON.stringify(unit.found) === JSON.stringify([['몽이짱', '몽이'], ['Max', '몽이'], []]), '@이름 찾기가 예상과 다름: ' + JSON.stringify(unit.found));
  assert(unit.none === null, '등록하지 않은 이름을 캐릭터로 봄');
  assert(unit.gloss === 'Baby Hussky, coral, striped pajamas, husky, ribbon bow', '번역이 틀린 품종·소품 이름을 덧붙이지 않음: ' + unit.gloss);
});

await step('캐릭터 탭: 만들고, 고치고, 지우고, 새로 고쳐도 남는다', async () => {
  await mockTranslator();
  await setTranslations({ '초록 목도리를 한 주황색 아기 여우, 큰 갈색 눈': MONGI_EN });
  // 캐릭터가 없을 때: 이미지 탭이 캐릭터 탭으로 안내한다
  await page.click('.tabs button[data-tab=image]');
  await page.click('#img-cast .link-btn');
  assert(await page.isVisible('#tab-character'), '안내 단추가 캐릭터 탭으로 데려가지 않음');
  assert((await page.textContent('#char-list')).includes('캐릭터를 만들어 두면'), '빈 보관함 안내가 없음');
  // 이름 규칙을 바로 알려 준다
  await page.fill('#char-name', '몽 이');
  assert((await page.textContent('#char-name-hint')).includes('띄어쓰기') && (await page.locator('#char-name-hint.warn').count()) === 1, '잘못된 이름을 알려 주지 않음');
  await page.fill('#char-name', '몽이');
  const hint = await page.textContent('#char-name-hint');
  assert(hint.includes('@몽이') && hint.includes('Mongi'), '부르는 방법 안내가 없음: ' + hint);
  // 생김새를 적지 않으면 저장하지 않는다
  await page.click('#char-save');
  await waitToast(/생김새를 적어 주세요/);
  assert((await chars()).length === 0, '생김새 없이 저장됨');
  // 한국어 생김새는 영어로 옮겨 저장한다
  await page.fill('#char-desc', '초록 목도리를 한 주황색 아기 여우, 큰 갈색 눈');
  await page.click('#char-save');
  await page.waitForSelector('#char-list .char-card[data-name="몽이"]');
  let list = await chars();
  assert(list.length === 1 && list[0].nameEn === 'Mongi' && list[0].descEn === MONGI_EN && list[0].refId === null, '저장한 내용이 예상과 다름: ' + JSON.stringify(list));
  assert((await page.textContent('#char-status')).includes('「몽이」에 기준 그림이 없어'), '기준 그림이 없다는 안내가 없음');
  assert((await page.inputValue('#char-name')) === '', '저장한 뒤 칸을 비우지 않음');
  // 영어 설명을 직접 적었으면 번역하지 않고 그 말을 쓴다
  await page.evaluate(() => { window.__lastTranslated = null; });
  await page.fill('#char-name', '직접');
  await page.fill('#char-desc', '빨간 모자를 쓴 아기 펭귄');
  await page.fill('#char-desc-en', 'a baby penguin with a red hat');
  await page.click('#char-save');
  await page.waitForSelector('#char-list .char-card[data-name="직접"]');
  list = await chars();
  assert(list[1].descEn === 'a baby penguin with a red hat' && (await page.evaluate(() => window.__lastTranslated)) === null, '직접 적은 영어 설명을 번역으로 덮어씀: ' + list[1].descEn);
  page.once('dialog', (d) => d.accept());
  await page.click('#char-list .char-card[data-name="직접"] [data-act="delete"]');
  await page.waitForFunction(() => !document.querySelector('#char-list .char-card[data-name="직접"]'));
  // 영어로 쓴 생김새는 그대로 쓴다
  await page.fill('#char-name', '달이');
  await page.fill('#char-desc', 'a white baby rabbit in a yellow raincoat');
  await page.click('#char-save');
  await page.waitForSelector('#char-list .char-card[data-name="달이"]');
  // 같은 이름은 받지 않는다
  await page.fill('#char-name', '몽이');
  assert((await page.textContent('#char-name-hint')).includes('같은 이름'), '같은 이름을 알려 주지 않음');
  await page.fill('#char-desc', 'x');
  await page.click('#char-save');
  await waitToast(/같은 이름의 캐릭터가 이미 있습니다/);
  assert((await chars()).length === 2, '같은 이름으로 저장됨');
  // 고치기: 영어 설명을 직접 고치면 그 말을 그대로 쓴다
  await page.click('#char-list .char-card[data-name="달이"] [data-act="edit"]');
  assert((await page.textContent('#tab-character h2')).includes('캐릭터 고치기 — 달이') && (await page.inputValue('#char-desc')) === 'a white baby rabbit in a yellow raincoat', '고칠 캐릭터를 불러오지 않음');
  await page.fill('#char-desc-en', DALI_EN);
  await page.click('#char-save');
  await page.waitForFunction((en) => JSON.parse(localStorage.getItem('smoothie:characters:v1')).some((c) => c.name === '달이' && c.descEn === en), DALI_EN);
  list = await chars();
  assert(list.length === 2 && list[1].desc === 'a white baby rabbit in a yellow raincoat', '고친 뒤 목록이 예상과 다름: ' + JSON.stringify(list));
  // 지우기 (물어본 뒤)
  await page.fill('#char-name', '임시');
  await page.fill('#char-desc', 'a test robot');
  await page.click('#char-save');
  await page.waitForSelector('#char-list .char-card[data-name="임시"]');
  page.once('dialog', (d) => d.dismiss());
  await page.click('#char-list .char-card[data-name="임시"] [data-act="delete"]');
  assert((await chars()).length === 3, '취소했는데 지워짐');
  page.once('dialog', (d) => d.accept());
  await page.click('#char-list .char-card[data-name="임시"] [data-act="delete"]');
  await page.waitForFunction(() => !document.querySelector('#char-list .char-card[data-name="임시"]'));
  // 이미지·AI 영상 탭에 캐릭터 단추가 생긴다
  await page.waitForFunction(() => document.querySelectorAll('#img-cast .cast-chip').length === 2 && document.querySelectorAll('#ai-cast .cast-chip').length === 2).catch(() => { throw new Error('프롬프트 아래의 캐릭터 단추가 목록과 다름'); });
  // 새로 고쳐도 남아 있다
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => window.__smoothie?.stage);
  await mockTranslator();
  await page.click('.tabs button[data-tab=character]');
  await page.waitForFunction(() => document.querySelectorAll('#char-list .char-card').length === 2);
  await page.waitForFunction(() => document.querySelectorAll('#img-cast .cast-chip').length === 2).catch(() => { throw new Error('새로 고친 뒤 캐릭터 단추가 사라짐'); });
});

await step('캐릭터: 그림을 볼 수 없는 엔진에는 생김새 설명을 붙여 보낸다 (모의 서버)', async () => {
  await setTranslations({ 'X가 소파에서 Y를 안아 준다': 'X hugs Y on the sofa', 'X가 혼자 걷는다': 'Someone walks alone' });
  await page.route(CLOUD_URL, cloudRoute);
  await page.click('.tabs button[data-tab=image]');
  await page.click('#tab-image .engine-chips [data-id="cloud"]');
  await page.click('#tab-image .chips [data-id="anime"]');
  // 캐릭터 단추를 누르면 @이름이 들어간다
  await page.fill('#img-prompt', '');
  await page.click('#img-cast .cast-chip[data-name="몽이"]');
  assert((await page.inputValue('#img-prompt')) === '@몽이', '캐릭터 단추가 @이름을 넣지 않음: ' + (await page.inputValue('#img-prompt')));
  await page.fill('#img-prompt', '@몽이가 소파에서 @달이를 안아 준다');
  const note = await page.textContent('#img-cast-note');
  assert(await page.isVisible('#img-cast-note') && note.includes('@몽이 · @달이') && note.includes('생김새 설명만'), '설명만 보낸다는 안내가 없음: ' + note);
  let n = await cardCount('#img-results');
  await page.click('#img-generate');
  await waitCard(n);
  // 번역하는 동안은 X·Y 로 자리를 지키고, 영어 이름과 생김새를 붙인다
  assert((await page.evaluate(() => window.__lastTranslated)) === 'X가 소파에서 Y를 안아 준다', '번역기에 보낸 글이 예상과 다름');
  const want = `Mongi hugs Dali on the sofa, anime style, vibrant colors, clean line art, studio quality illustration. Mongi is ${MONGI_EN}. Dali is ${DALI_EN}.`;
  assert(sentPrompt() === want, '서버로 보낸 프롬프트가 예상과 다름: ' + sentPrompt());
  assert((await page.textContent('#img-translated')).includes('보낸 프롬프트: Mongi hugs Dali'), '보낸 프롬프트를 화면에 보여 주지 않음');
  let img = await newestAsset('image');
  assert(img.meta.prompt === '@몽이가 소파에서 @달이를 안아 준다' && img.meta.castMode === 'describe' && img.meta.cast.join() === '몽이,달이' && img.meta.promptEn === want, '갤러리 기록이 예상과 다름: ' + JSON.stringify(img.meta));
  // 번역이 이름 자리를 잃어버려도 장면에 누가 있는지는 알려 준다
  n = await cardCount('#img-results');
  await page.click('#tab-image .chips [data-id="none"]');
  await page.fill('#img-prompt', '@몽이가 혼자 걷는다');
  await page.click('#img-generate');
  await waitCard(n);
  assert(sentPrompt() === `Mongi in the scene: Someone walks alone. Mongi is ${MONGI_EN}.`, '이름을 잃은 번역을 바로잡지 않음: ' + sentPrompt());
  // 번역을 꺼도 @이름은 영어 이름과 생김새로 바뀐다
  await page.uncheck('#img-translate');
  n = await cardCount('#img-results');
  await page.fill('#img-prompt', '@달이 sleeping on a bed');
  await page.click('#img-generate');
  await waitCard(n);
  assert(sentPrompt() === `Dali sleeping on a bed. Dali is ${DALI_EN}.`, '번역을 껐을 때 프롬프트가 예상과 다름: ' + sentPrompt());
  await page.check('#img-translate');
  // @이름이 없으면 안내를 숨긴다
  await page.fill('#img-prompt', 'a red apple');
  assert(await page.isHidden('#img-cast-note'), '@이름이 없는데 안내가 보임');
  await page.unroute(CLOUD_URL);
});

let mongiRef;
await step('캐릭터: 내 PC의 FLUX.2 klein 은 기준 그림을 함께 보내 생김새를 지킨다', async () => {
  // 모델 준비 상태를 캐릭터 탭이 알려 준다
  mock.state.klein = true;
  mock.state.oldComfy = true;
  await page.click('.tabs button[data-tab=ai]');
  await page.click('#ai-connect');
  await waitText('#ai-conn-chip', /연결됨/);
  await page.click('.tabs button[data-tab=character]');
  await waitText('#char-model-state', /ComfyUI가 오래돼/);
  mock.state.oldComfy = false;
  mock.state.klein = false;
  await page.click('.tabs button[data-tab=ai]');
  await page.click('#ai-connect');
  await page.click('.tabs button[data-tab=character]');
  await waitText('#char-model-state', /FLUX\.2 klein 파일이 없습니다: flux-2-klein-4b-fp8\.safetensors, qwen_3_4b\.safetensors, flux2-vae\.safetensors/);
  mock.state.klein = true;
  await page.click('.tabs button[data-tab=ai]');
  await page.click('#ai-connect');
  await page.click('.tabs button[data-tab=character]');
  await waitText('#char-model-state', /FLUX\.2 klein 이 준비돼 있습니다/);
  assert((await page.locator('#char-model .file-list li.ok').count()) === 3, '있는 모델 파일 표시가 예상과 다름');

  // 이미지 탭: 모델 목록 맨 위에 FLUX.2 klein 이 생긴다
  await page.click('.tabs button[data-tab=image]');
  await page.click('#tab-image .engine-chips [data-id="comfy"]');
  await page.waitForFunction(() => document.querySelector('#img-ckpt').options.length === 3);
  assert((await page.locator('#img-ckpt option').first().getAttribute('value')) === '@flux2-klein', 'FLUX.2 klein 이 모델 목록 맨 위에 없음');
  assert(await page.isVisible('#img-refsize'), '기준 그림 읽는 크기 고르기가 보이지 않음');
  await page.selectOption('#img-ckpt', '@flux2-klein');

  // 캐릭터 탭에서 기준 그림을 그려 저장한다 (글만으로 그리기)
  await page.click('.tabs button[data-tab=character]');
  assert((await page.textContent('#char-engine-note')).includes('내 PC (ComfyUI)'), '기준 그림을 그릴 엔진을 알려 주지 않음');
  await page.click('#char-list .char-card[data-name="몽이"] [data-act="edit"]');
  let jobs = mock.state.prompts.length;
  await page.click('#char-draw');
  await page.waitForFunction(() => !document.querySelector('#char-ref img').hidden, null, { timeout: 30000 });
  assert(mock.state.prompts.length === jobs + 1, '기준 그림 작업을 한 번 보내지 않음');
  let wf = lastJob();
  const sheet = wf[nodeOf(wf, 'CFGGuider').inputs.positive[0]].inputs.text;
  assert(sheet.startsWith(`${MONGI_EN}, full body character design`), '기준 그림 프롬프트가 예상과 다름: ' + sheet);
  assert(!nodeOf(wf, 'ReferenceLatent') && !nodeOf(wf, 'LoadImage'), '기준 그림을 그릴 때는 참고 그림이 없어야 함');
  const sched = nodeOf(wf, 'Flux2Scheduler').inputs;
  assert(sched.steps === 4 && sched.width === 1024 && sched.height === 1024, '기준 그림 크기·횟수가 예상과 다름: ' + JSON.stringify(sched));
  assert(nodeOf(wf, 'UNETLoader').inputs.unet_name === 'flux-2-klein-4b-fp8.safetensors' && nodeOf(wf, 'CLIPLoader').inputs.type === 'flux2' && nodeOf(wf, 'CLIPLoader').inputs.clip_name === 'qwen_3_4b.safetensors' && nodeOf(wf, 'VAELoader').inputs.vae_name === 'flux2-vae.safetensors', '모델 파일을 잘못 고름');
  await page.click('#char-save');
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('smoothie:characters:v1')).find((c) => c.name === '몽이')?.refId);
  mongiRef = (await chars()).find((c) => c.name === '몽이').refId;
  await page.waitForSelector('#char-list .char-card[data-name="몽이"] img');
  // 달이는 갤러리에 있던 그림을 기준 그림으로 고른다
  await page.click('#char-list .char-card[data-name="달이"] [data-act="edit"]');
  await page.click('#char-ref');
  await page.click(`.picker .picker-tile[data-id="${imgB}"]`);
  await page.waitForFunction(() => !document.querySelector('#char-ref img').hidden);
  await page.click('#char-save');
  await page.waitForFunction((id) => JSON.parse(localStorage.getItem('smoothie:characters:v1')).find((c) => c.name === '달이')?.refId === id, imgB);

  // 「그리기」 → 이미지 탭 프롬프트에 들어간다
  await page.click('#char-list .char-card[data-name="몽이"] [data-act="use"]');
  assert(await page.isVisible('#tab-image') && (await page.inputValue('#img-prompt')).includes('@몽이'), '「그리기」가 프롬프트에 넣지 않음');
  // 두 캐릭터가 함께 나오는 장면: 기준 그림 두 장을 올리고, 누가 몇 번째 그림인지 적어 보낸다
  await page.selectOption('#img-refsize', '0.5');
  await page.click('#tab-image .chips [data-id="none"]');
  await page.click('#tab-image .chips [data-id="16:9"]');
  await page.fill('#img-prompt', '@몽이가 소파에서 @달이를 안아 준다');
  await waitText('#img-cast-note', /✔ @몽이 · @달이 — 기준 그림을 보고 그립니다/);
  await page.fill('#img-seed', '77');
  const ups = mock.state.uploads.length;
  let n = await cardCount('#img-results');
  await page.click('#img-generate');
  await waitCard(n);
  wf = lastJob();
  const sent = mock.state.uploads.slice(ups);
  assert(sent.length === 2 && sent.every((u) => /^smoothie-ref-[0-9a-f]{16}\.png$/.test(u.name)) && sent[0].name !== sent[1].name, '기준 그림 두 장을 올리지 않음: ' + sent.map((u) => u.name).join(' '));
  const loads = Object.values(wf).filter((x) => x.class_type === 'LoadImage').map((x) => x.inputs.image);
  assert(loads.join() === sent.map((u) => u.name).join(), '올린 그림과 워크플로의 그림 순서가 다름: ' + loads.join());
  const guider = nodeOf(wf, 'CFGGuider').inputs;
  // 참고 그림은 긍정·부정 양쪽에 두 장씩 차례로 이어진다
  const chain = (start) => { const seen = []; let at = start; while (wf[at[0]].class_type === 'ReferenceLatent') { seen.push(wf[wf[wf[wf[at[0]].inputs.latent[0]].inputs.pixels[0]].inputs.image[0]].inputs.image); at = wf[at[0]].inputs.conditioning; } return { seen: seen.reverse(), end: wf[at[0]] }; };
  const pos = chain(guider.positive);
  const neg = chain(guider.negative);
  assert(pos.seen.join() === loads.join() && neg.seen.join() === loads.join(), '참고 그림 연결이 예상과 다름: ' + pos.seen.join() + ' / ' + neg.seen.join());
  assert(pos.end.class_type === 'CLIPTextEncode' && neg.end.class_type === 'ConditioningZeroOut' && guider.cfg === 1, '조건 연결이 예상과 다름');
  const wantRef = `Mongi hugs Dali on the sofa. Mongi is the character in image 1 (${MONGI_EN}). Dali is the character in image 2 (${DALI_EN}). Keep every character exactly as in the reference image: same face, colors, fur or hair, outfit details and body proportions. Each character appears only once in the picture.`;
  assert(pos.end.inputs.text === wantRef, '보낸 프롬프트가 예상과 다름: ' + pos.end.inputs.text);
  const scales = Object.values(wf).filter((x) => x.class_type === 'ImageScaleToTotalPixels').map((x) => x.inputs.megapixels);
  // 고른 크기(0.5)를 따르되 원래 그림보다 키우지 않는다: 몽이 기준 그림은 모의 서버가 그린 64×64(→ 가장 작은 값 0.01), 달이는 960×540(0.49)
  assert(scales.join() === '0.01,0.49', '기준 그림 읽는 크기가 고른 값과 다름: ' + scales.join());
  const s2 = nodeOf(wf, 'Flux2Scheduler').inputs;
  assert(s2.width === 1280 && s2.height === 720 && nodeOf(wf, 'RandomNoise').inputs.noise_seed === 77, '크기·시드가 예상과 다름');
  let img = await newestAsset('image');
  assert(img.meta.castMode === 'reference' && img.meta.cast.join() === '몽이,달이' && img.meta.engine === 'comfy' && img.meta.promptEn === wantRef, '갤러리 기록이 예상과 다름: ' + JSON.stringify(img.meta));
  // 다시 그리면 같은 그림은 같은 이름으로 올라간다 (ComfyUI가 읽어 둔 것을 다시 쓴다)
  n = await cardCount('#img-results');
  await page.click('#img-generate');
  await waitCard(n);
  assert(mock.state.uploads.slice(-2).map((u) => u.name).join() === sent.map((u) => u.name).join(), '같은 기준 그림의 이름이 달라짐');
  // 체크포인트 모델을 골라 두었어도, @캐릭터가 있으면 기준 그림을 볼 수 있는 모델로 그린다
  await page.selectOption('#img-ckpt', 'toon-xl.safetensors');
  n = await cardCount('#img-results');
  await page.fill('#img-prompt', '@달이 sleeping on a bed');
  await page.click('#img-generate');
  await waitCard(n);
  wf = lastJob();
  assert(nodeOf(wf, 'UNETLoader') && !nodeOf(wf, 'CheckpointLoaderSimple') && Object.values(wf).filter((x) => x.class_type === 'LoadImage').length === 1, '@캐릭터가 있는데 기준 그림을 볼 수 없는 모델로 그림');
  assert(wf[nodeOf(wf, 'CFGGuider').inputs.positive[0]].class_type === 'ReferenceLatent', '기준 그림을 연결하지 않음');
  // 기준 그림을 갤러리에서 지우려 하면 알려 주고, 지우면 그 캐릭터는 설명만 쓴다
  await page.click('.tabs button[data-tab=gallery]');
  let asked = '';
  page.once('dialog', (d) => { asked = d.message(); d.accept(); });
  await page.locator(`#gallery-grid .card[data-id="${mongiRef}"] button[aria-label="삭제"]`).click();
  await page.waitForFunction((id) => !document.querySelector(`#gallery-grid .card[data-id="${id}"]`), mongiRef);
  assert(asked.includes('캐릭터 「몽이」의 기준 그림'), '기준 그림을 지운다는 것을 알려 주지 않음: ' + asked);
  await page.click('.tabs button[data-tab=image]');
  await page.selectOption('#img-ckpt', '@flux2-klein');
  await page.fill('#img-prompt', '@몽이가 소파에서 @달이를 안아 준다');
  n = await cardCount('#img-results');
  await page.click('#img-generate');
  await waitCard(n);
  wf = lastJob();
  const text = nodeOf(wf, 'CLIPTextEncode').inputs.text;
  assert(Object.values(wf).filter((x) => x.class_type === 'LoadImage').length === 1, '지워진 기준 그림을 보내려 함');
  assert(text.includes(`Mongi is ${MONGI_EN}. Dali is the character in image 1 (${DALI_EN}). Keep the character exactly`), '기준 그림이 없는 캐릭터의 프롬프트가 예상과 다름: ' + text);
  await page.click('#tab-image .engine-chips [data-id="cloud"]');
});

await step('그래픽 카드 없는 PC: 캐릭터 기준 그림을 자동으로 작게 읽고(어느 PC든 원래 크기보다 키우지 않음), 메모리를 아끼는 켜는 옵션과 LoRA 메모리를 알려 준다', async () => {
  // 앞 단계가 남긴 것: 몽이는 기준 그림이 지워졌고, 달이의 기준 그림은 갤러리 그림(960×540 = 0.49 메가화소)
  const scales = () => Object.values(lastJob()).filter((x) => x.class_type === 'ImageScaleToTotalPixels').map((x) => x.inputs.megapixels).join();
  const draw = async () => { const n = await cardCount('#img-results'); await page.click('#img-generate'); await waitCard(n); };
  const reconnect = async (chip) => { await page.click('.tabs button[data-tab=ai]'); await page.click('#ai-connect'); await waitText('#ai-conn-chip', chip); await page.click('.tabs button[data-tab=image]'); };
  const before = await page.evaluate(() => JSON.parse(localStorage.getItem('smoothie:comfy:v1') || '{}').refMegapixels ?? null);
  const saved = { argv: mock.state.argv, models: mock.state.models, fast: mock.state.fast, fastUnet: mock.state.fastUnet, klein: mock.state.klein };
  mock.state.klein = true;
  try {
    await reconnect(/연결됨 · Mock RTX/);
    await page.click('#tab-image .engine-chips [data-id="comfy"]');
    await page.waitForFunction(() => document.querySelector('#img-ckpt').options.length === 3);
    await page.selectOption('#img-ckpt', '@flux2-klein');
    await page.selectOption('#img-refsize', 'auto');
    assert(await page.evaluate(() => JSON.parse(localStorage.getItem('smoothie:comfy:v1')).refMegapixels) === null, '「자동」을 고르면 저장된 크기가 비어야 함');
    await page.fill('#img-prompt', '@달이 reading a book');
    // 그래픽 카드 있음 + 자동: 1 메가화소까지 읽되 원래(0.49)보다 키우지 않는다
    await draw();
    assert(scales() === '0.49', '원래 크기보다 키워 읽음: ' + scales());
    assert((await page.textContent('#img-refsize-note')) === '', '그래픽 카드가 있는데 작게 읽는다고 안내함');
    // 그래픽 카드 없음(CPU) + 자동: 0.1 메가화소(약 320×320)로 작게 읽고, 그렇게 한다고 알려 준다 (달이 기준 그림 960×540 → 0.1)
    mock.state.cpu = true;
    await reconnect(/연결됨 · CPU \(그래픽 카드 없음\)/);
    await waitText('#img-refsize-note', /그래픽 카드 없이\(CPU\).*약 320×320/);
    // 대본 탭도 장면 그림이 오래 걸린다고 미리 알려 준다
    await page.click('.tabs button[data-tab=script]');
    await waitText('#script-engine-note', /그래픽 카드 없이\(CPU\).*약 4분 30초.*3\/4 크기/);
    await page.click('.tabs button[data-tab=image]');
    await draw();
    assert(scales() === '0.1', '그래픽 카드 없는 PC에서 작게 읽지 않음: ' + scales());
    // 직접 고른 값은 CPU에서도 따른다 — 단, 원래보다 키우지는 않는다
    await page.selectOption('#img-refsize', '1');
    assert((await page.textContent('#img-refsize-note')) === '', '직접 고른 크기인데 자동 안내가 남음');
    await draw();
    assert(scales() === '0.49', '직접 고른 크기(또렷하게)를 따르지 않거나 원래보다 키움: ' + scales());
    await page.selectOption('#img-refsize', '0.25');
    await draw();
    assert(scales() === '0.25', '직접 고른 크기(빠르게)를 따르지 않음: ' + scales());
    // 「가장 빠르게」(0.1)도 고를 수 있고, 새로 고쳐도 그대로 남는다
    await page.selectOption('#img-refsize', '0.1');
    await draw();
    assert(scales() === '0.1', '직접 고른 크기(가장 빠르게)를 따르지 않음: ' + scales());
    assert(await page.evaluate(() => JSON.parse(localStorage.getItem('smoothie:comfy:v1')).refMegapixels) === 0.1, '「가장 빠르게」가 저장되지 않음');
    // AI 영상 탭: 메모리를 아끼는 옵션 없이 켠 CPU ComfyUI 면 붙일 옵션을 알려 준다 (진짜 /system_stats 의 argv 로 안다)
    mock.state.argv = ['main.py', '--cpu', '--enable-cors-header', 'http://127.0.0.1'];
    await reconnect(/CPU/);
    await page.click('.tabs button[data-tab=ai]');
    await waitText('#ai-cpu-flags', /--fp8_e4m3fn-unet --cache-none 없이 켰습니다/);
    assert(await page.isVisible('#ai-cpu-flags') && (await aiText('#ai-conn-status')).includes('그래픽 카드 없이(CPU) 돕니다'), 'CPU 연결 안내가 예상과 다름');
    mock.state.argv = ['main.py', '--cpu', '--fp8_e4m3fn-unet', '--cache-none', '--enable-cors-header', 'http://127.0.0.1'];
    await reconnect(/CPU/);
    await page.click('.tabs button[data-tab=ai]');
    await page.waitForFunction(() => document.querySelector('#ai-cpu-flags').hidden);
    // 빠른 영상 LoRA 만 있으면 CPU 에서는 메모리가 넘칠 수 있다고 알리고, 미리 합친 파일이 있으면 그것을 쓴다
    mock.state.models = true; mock.state.fast = true; mock.state.fastUnet = false;
    await page.click('#ai-speed [data-id="fast"]');
    await reconnect(/CPU/);
    await page.click('.tabs button[data-tab=ai]');
    await waitText('#ai-speed-hint', /LoRA를 덧입히는 동안 메모리가 크게 늘어/);
    mock.state.fastUnet = true;
    await reconnect(/CPU/);
    await page.click('.tabs button[data-tab=ai]');
    await waitText('#ai-speed-hint', /3번만 그려/);
    // 그래픽 카드가 있으면 LoRA 그대로 (안내 없음)
    mock.state.cpu = false; mock.state.fastUnet = false;
    await reconnect(/Mock RTX/);
    await page.click('.tabs button[data-tab=ai]');
    await waitText('#ai-speed-hint', /3번만 그려/);
    assert(await page.evaluate(() => document.querySelector('#ai-cpu-flags').hidden), '그래픽 카드가 있는데 CPU 옵션 안내가 보임');
  } finally {
    Object.assign(mock.state, saved);
    mock.state.cpu = false;
    await page.evaluate((v) => { const s = JSON.parse(localStorage.getItem('smoothie:comfy:v1') || '{}'); s.refMegapixels = v; localStorage.setItem('smoothie:comfy:v1', JSON.stringify(s)); }, before);
    await reconnect(/연결됨 · Mock RTX/);
    await page.click('#tab-image .engine-chips [data-id="cloud"]');
  }
});

await step('그래픽 카드 없는 PC: 장면 그림을 고른 크기의 3/4로 그리고, 크기를 직접 정한 그림(AI 영상 첫 장면)은 그대로 그린다', async () => {
  const latent = () => { const n = Object.values(lastJob()).find((x) => x.class_type === 'EmptyFlux2LatentImage'); return n ? `${n.inputs.width}x${n.inputs.height}` : 'none'; };
  const draw = async () => { const n = await cardCount('#img-results'); await page.click('#img-generate'); await waitCard(n); };
  const reconnect = async (chip) => { await page.click('.tabs button[data-tab=ai]'); await page.click('#ai-connect'); await waitText('#ai-conn-chip', chip); await page.click('.tabs button[data-tab=image]'); };
  const before = await page.evaluate(() => JSON.parse(localStorage.getItem('smoothie:comfy:v1') || '{}').cpuSize ?? null);
  const savedKlein = mock.state.klein;
  mock.state.klein = true;
  try {
    await reconnect(/연결됨 · Mock RTX/);
    await page.click('#tab-image .engine-chips [data-id="comfy"]');
    await page.waitForFunction(() => document.querySelector('#img-ckpt').options.length === 3);
    await page.selectOption('#img-ckpt', '@flux2-klein');
    await page.click('#tab-image .chips [data-id="16:9"]');
    await page.fill('#img-prompt', 'a quiet lake at dawn');
    // 그래픽 카드가 있으면: 고른 크기 그대로, 고르는 칸도 숨긴다
    await draw();
    assert(latent() === '1280x720', '그래픽 카드가 있는데 크기를 바꿈: ' + latent());
    assert(await page.isHidden('#img-cpusize-row'), '그래픽 카드가 있는데 「그래픽 카드가 없을 때 그림 크기」가 보임');
    // 그래픽 카드 없음 + 자동: 3/4 (960×544), 그렇게 한다고 알려 준다. 화면비를 바꾸면 안내도 따라 바뀐다
    mock.state.cpu = true;
    await reconnect(/CPU \(그래픽 카드 없음\)/);
    await page.waitForFunction(() => !document.querySelector('#img-cpusize-row').hidden);
    assert((await page.inputValue('#img-cpusize')) === 'auto', '기본값이 자동이 아님');
    await waitText('#img-cpusize-note', /1280×720 대신 960×544 크기로/);
    await draw();
    assert(latent() === '960x544', 'CPU 자동인데 3/4로 그리지 않음: ' + latent());
    await page.click('#tab-image .chips [data-id="9:16"]');
    await waitText('#img-cpusize-note', /720×1280 대신 544×960 크기로/);
    await draw();
    assert(latent() === '544x960', '세로 그림을 3/4로 그리지 않음: ' + latent());
    // 「고른 크기 그대로」: 줄이지 않고 안내도 지운다(설정에 남는다)
    await page.selectOption('#img-cpusize', 'full');
    assert((await page.textContent('#img-cpusize-note')) === '', '고른 크기 그대로인데 줄인다는 안내가 남음');
    assert(await page.evaluate(() => JSON.parse(localStorage.getItem('smoothie:comfy:v1')).cpuSize) === 'full', '「고른 크기 그대로」가 저장되지 않음');
    await draw();
    assert(latent() === '720x1280', '「고른 크기 그대로」인데 줄임: ' + latent());
    await page.selectOption('#img-cpusize', 'auto');
    // 크기를 직접 정한 그림(AI 영상의 첫 장면 — 영상 크기에 맞춘다)은 CPU 자동이어도 줄이지 않는다
    const jobs = mock.state.prompts.length;
    await page.evaluate(async () => {
      const { generateImage } = await import('./src/ui/image-tab.js');
      await generateImage({ prompt: 'a quiet lake at dawn', engineId: 'comfy', width: 832, height: 480, seed: 5 });
    });
    assert(mock.state.prompts.length === jobs + 1 && latent() === '832x480', '크기를 직접 정한 그림을 줄임: ' + latent());
  } finally {
    mock.state.klein = savedKlein;
    mock.state.cpu = false;
    await page.evaluate((v) => { const s = JSON.parse(localStorage.getItem('smoothie:comfy:v1') || '{}'); s.cpuSize = v; localStorage.setItem('smoothie:comfy:v1', JSON.stringify(s)); }, before);
    await reconnect(/연결됨 · Mock RTX/);
    await page.click('#tab-image .chips [data-id="16:9"]');
    await page.click('#tab-image .engine-chips [data-id="cloud"]');
  }
});

await step('그래픽 카드 없는 PC: 캐릭터 그림의 글 이해 모델은 작은 판이 있으면 그것으로 읽고, 캐릭터 탭도 작은 판을 안내한다 (그래픽 카드가 있으면 원래 판)', async () => {
  const clipOf = () => Object.values(lastJob()).find((x) => x.class_type === 'CLIPLoader')?.inputs.clip_name;
  const draw = async () => { const n = await cardCount('#img-results'); await page.click('#img-generate'); await waitCard(n); };
  const reconnect = async (chip) => { await page.click('.tabs button[data-tab=ai]'); await page.click('#ai-connect'); await waitText('#ai-conn-chip', chip); };
  const saved = { klein: mock.state.klein, kleinSmall: mock.state.kleinSmall };
  try {
    // 원래 판만 있는 그래픽 카드 없는 PC: 캐릭터 탭은 없는 파일 대신 작은 판을 받으라고 안내하지만, 있는 원래 판으로 그대로 그린다
    Object.assign(mock.state, { klein: false, cpu: true });
    await reconnect(/CPU \(그래픽 카드 없음\)/);
    await page.click('.tabs button[data-tab=character]');
    await waitText('#char-model-state', /FLUX\.2 klein 파일이 없습니다: flux-2-klein-4b-fp8\.safetensors, qwen_3_4b_fp4_flux2\.safetensors, flux2-vae\.safetensors/);
    const links = await page.$$eval('#char-model .file-list a', (as) => as.map((a) => [a.textContent, a.href]));
    assert(links[1][0] === 'qwen_3_4b_fp4_flux2.safetensors' && /Flux-2-Klein-4B\/resolve\/main\/split_files\/text_encoders\/qwen_3_4b_fp4_flux2\.safetensors$/.test(links[1][1]), '그래픽 카드 없는 PC에 작은 판을 안내하지 않음: ' + JSON.stringify(links));
    await waitText('#char-model-need', /작은 판으로 합쳐서 약 8GB/);
    mock.state.klein = true;
    await reconnect(/CPU \(그래픽 카드 없음\)/);
    await page.click('.tabs button[data-tab=character]');
    await waitText('#char-model-state', /FLUX\.2 klein 이 준비돼 있습니다/);
    await page.click('.tabs button[data-tab=image]');
    await page.click('#tab-image .engine-chips [data-id="comfy"]');
    await page.waitForFunction(() => document.querySelector('#img-ckpt').options.length === 3);
    await page.selectOption('#img-ckpt', '@flux2-klein');
    await page.fill('#img-prompt', 'a quiet lake at dawn');
    await draw();
    assert(clipOf() === 'qwen_3_4b.safetensors', '원래 판만 있는데 그것으로 그리지 않음: ' + clipOf());
    // 둘 다 있으면: 그래픽 카드 없는 PC는 작은 판
    mock.state.kleinSmall = true;
    await reconnect(/CPU \(그래픽 카드 없음\)/);
    await page.click('.tabs button[data-tab=image]');
    await draw();
    assert(clipOf() === 'qwen_3_4b_fp4_flux2.safetensors', '그래픽 카드 없는 PC인데 작은 판을 고르지 않음: ' + clipOf());
    // 그래픽 카드가 있으면 원래 판 (작은 판을 그래픽 카드에서 돌려 본 적이 없다)
    mock.state.cpu = false;
    await reconnect(/연결됨 · Mock RTX/);
    await page.click('.tabs button[data-tab=image]');
    await draw();
    assert(clipOf() === 'qwen_3_4b.safetensors', '그래픽 카드가 있는데 원래 판을 고르지 않음: ' + clipOf());
    await page.click('.tabs button[data-tab=character]');
    const named = await page.$$eval('#char-model .file-list a', (as) => as.map((a) => a.textContent));
    assert(named[1] === 'qwen_3_4b.safetensors', '그래픽 카드가 있는데 작은 판을 안내함: ' + named.join(', '));
    await waitText('#char-model-need', /합쳐서 약 12GB, 그래픽 카드 권장/);
  } finally {
    Object.assign(mock.state, saved, { cpu: false });
    await reconnect(/연결됨 · Mock RTX/);
    await page.click('.tabs button[data-tab=image]');
    await page.click('#tab-image .engine-chips [data-id="cloud"]');
  }
});

await step('AI 영상: @캐릭터를 쓰면 기준 그림으로 첫 장면을 그려서 시작한다', async () => {
  await setTranslations({ 'X가 손을 흔든다': 'X waves a hand' });
  mock.state.models = true;
  await page.click('.tabs button[data-tab=ai]');
  await page.click('#ai-connect');
  await page.waitForFunction(() => document.querySelectorAll('#ai-models li.ok').length === 3);
  await page.click('#ai-mode [data-id="wan"]');
  if (await page.isVisible('#ai-start-clear')) await page.click('#ai-start-clear');
  await page.waitForFunction(() => document.querySelector('#ai-start img').hidden);
  // 캐릭터 단추가 프롬프트에 @이름을 넣는다
  await page.fill('#ai-prompt', '');
  await page.click('#ai-cast .cast-chip[data-name="달이"]');
  assert((await page.inputValue('#ai-prompt')) === '@달이', 'AI 영상 탭의 캐릭터 단추가 @이름을 넣지 않음');
  await page.fill('#ai-prompt', '@달이가 손을 흔든다');
  await page.click('#ai-size [data-id="land-s"]');
  await page.fill('#ai-seed', '909');
  const jobs = mock.state.prompts.length;
  const n = await cardCount('#ai-results');
  await page.click('#ai-go');
  await page.waitForFunction((n) => document.querySelectorAll('#ai-results .card:not(.card-skeleton)').length === n + 1, n, { timeout: 40000 });
  await aiIdle();
  const [first, second] = mock.state.prompts.slice(jobs).map((p) => p.workflow);
  assert(mock.state.prompts.length === jobs + 2, `작업을 두 번(첫 장면 그림 → 영상) 보내야 함: ${mock.state.prompts.length - jobs}번`);
  // ① 기준 그림을 보고, 영상과 같은 크기로 첫 장면을 그린다
  const sched = nodeOf(first, 'Flux2Scheduler').inputs;
  const vsize = nodeOf(second, 'Wan22ImageToVideoLatent').inputs;
  assert(nodeOf(first, 'ReferenceLatent') && sched.width === vsize.width && sched.height === vsize.height, `첫 장면 크기가 영상과 다름: ${sched.width}×${sched.height} vs ${vsize.width}×${vsize.height}`);
  const firstText = Object.values(first).find((x) => x.class_type === 'CLIPTextEncode').inputs.text;
  assert(firstText.startsWith('Dali waves a hand. Dali is the character in image 1'), '첫 장면 프롬프트가 예상과 다름: ' + firstText);
  assert(!firstText.includes('appears only once'), '혼자 나오는 장면에는 "한 번씩만" 문장을 붙이지 않는다: ' + firstText);
  // ② 그 그림을 시작 이미지로 영상을 만든다. 영상 프롬프트에는 생김새 설명을 붙인다
  assert(!(await page.locator('#ai-start img').evaluate((i) => i.hidden)), '그린 첫 장면을 시작 이미지 칸에 넣지 않음');
  const frame = await newestAsset('image');
  assert(frame.meta.note === 'AI 영상 첫 장면' && frame.meta.castMode === 'reference', '첫 장면이 갤러리에 예상대로 남지 않음: ' + JSON.stringify(frame.meta));
  assert(nodeOf(second, 'LoadImage').inputs.image === mock.state.uploads.at(-1).name && mock.state.uploads.at(-1).name === `smoothie-${frame.id}.png`, '첫 장면을 영상의 시작 이미지로 보내지 않음');
  const ks = nodeOf(second, 'KSampler').inputs;
  assert(second[ks.positive[0]].inputs.text === `Dali waves a hand. Dali is ${DALI_EN}.`, '영상 프롬프트가 예상과 다름: ' + second[ks.positive[0]].inputs.text);
  const vid = await newestAsset('video');
  assert(vid.meta.cast.join() === '달이' && vid.meta.startFrom === frame.id && vid.meta.prompt === '@달이가 손을 흔든다', '영상 기록이 예상과 다름: ' + JSON.stringify(vid.meta));
  // 기준 그림을 볼 모델이 없으면: 알려 주고 설명만으로 만든다
  mock.state.klein = false;
  await page.click('#ai-connect');
  await waitText('#ai-conn-chip', /연결됨/);
  await page.click('#ai-start-clear');
  const jobs2 = mock.state.prompts.length;
  await page.click('#ai-go');
  await waitToast(/생김새 설명만으로 만듭니다/);
  await aiIdle();
  assert(mock.state.prompts.length === jobs2 + 1 && !nodeOf(lastJob(), 'LoadImage'), '기준 그림 모델이 없을 때의 흐름이 예상과 다름');
});

// ── 영상 고도화: 씬빌더의 영상 클립, 초안, 길게 만들기
const FIXTURE_CLIP = path.join(path.dirname(new URL(import.meta.url).pathname), 'fixtures', 'comfy-clip.mp4');
const isBlue = (c) => c[2] > c[0] + 40;
const isOrange = (c) => c[0] > c[2] + 40;
const far = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) > 60;
const resetShots = () => page.evaluate(async () => {
  const { state, touchShots } = await import('./src/state.js');
  state.shots = [];
  touchShots();
});
// 영상 클립이 든 타임라인에서 t초의 화면 평균색. 클립은 장면을 찾는 데 시간이 걸리므로 다 찾을 때까지 기다렸다가 읽는다.
const clipFrame = (t) => page.evaluate(async (t) => {
  const st = window.__smoothie.stage;
  st.pause();
  await st.refresh();
  st.seek(t);
  for (let i = 0; i < 300; i++) {
    if ([...st.sources.videos.values()].every((r) => r.want == null && !r.el.seeking)) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  st.draw();
  const c = document.createElement('canvas');
  c.width = 64; c.height = 36;
  const x = c.getContext('2d');
  x.drawImage(st.canvas, 0, 0, 64, 36);
  const d = x.getImageData(0, 0, 64, 36).data;
  const sum = [0, 0, 0];
  for (let i = 0; i < d.length; i += 4) { sum[0] += d[i]; sum[1] += d[i + 1]; sum[2] += d[i + 2]; }
  return sum.map((v) => Math.round(v / (d.length / 4)));
}, t);
const setField = async (sel, value) => {
  await page.fill(sel, String(value));
  await page.dispatchEvent(sel, 'change');
};
const shotsNow = () => page.evaluate(() => window.__smoothie.state.shots.map((s) => ({ kind: s.kind, srcA: s.srcA, duration: s.duration, clipStart: s.clipStart, clipLength: s.clipLength })));
const stageTotal = () => page.evaluate(() => window.__smoothie.stage.total());

await step('씬빌더: 영상 클립을 올려 넣고 자르고, 그림 샷과 이어 한 편으로 내보낸다', async () => {
  await resetShots();
  // 가지고 있는 영상 파일을 갤러리에 올린다 (진짜 ComfyUI가 만든 1초짜리: 앞 절반 파랑, 뒤 절반 주황)
  await page.click('.tabs button[data-tab=gallery]');
  await page.setInputFiles('#gallery-file', FIXTURE_CLIP);
  await waitToast(/1개를 갤러리에 추가했습니다/);
  const up = await newestAsset('video');
  assert(up.meta.source === 'upload' && up.meta.width === 320 && up.meta.height === 192 && Math.abs(up.meta.duration - 1) < 0.1 && up.meta.ext === 'mp4', '올린 영상 정보가 예상과 다름: ' + JSON.stringify(up.meta));
  assert(up.corner[2] > 150 && up.corner[0] < 90, '올린 영상의 작은 그림이 첫 장면(파랑)이 아님: ' + up.corner);
  // 카드의 단추로 씬빌더 맨 뒤에 넣는다
  await page.click(`#gallery-grid .card[data-id="${up.id}"] [data-act="to-scene"]`);
  await waitToast(/씬빌더 맨 뒤에 넣었습니다/);
  await page.click('.tabs button[data-tab=scene]');
  await page.waitForSelector('#shot-strip .shot-card.shot-clip');
  assert(Math.abs((await stageTotal()) - up.meta.duration) < 0.01, '클립 길이가 영상 길이와 다름: ' + (await stageTotal()));
  assert((await page.locator('#shot-strip .shot-card.shot-clip').textContent()).includes('영상 클립'), '클립 카드에 영상 클립이라고 적히지 않음');
  // 미리보기는 영상의 그 시각 장면을 보여 준다
  const early = await clipFrame(0.2);
  const late = await clipFrame(0.8);
  assert(isBlue(early) && isOrange(late), `미리보기가 영상의 제 시각을 보여 주지 않음: 0.2초 ${early} · 0.8초 ${late}`);
  // 앞에서 자르기: 0.6초를 잘라 내면 남은 0.4초는 모두 주황이다
  const card = '#shot-strip .shot-card.shot-clip';
  await setField(`${card} [data-field="clipStart"]`, 0.6);
  await page.waitForFunction(() => Math.abs(window.__smoothie.stage.total() - 0.4) < 0.05);
  const cut = await clipFrame(0.1);
  assert(isOrange(cut), '앞을 잘라 낸 뒤 첫 장면이 주황이 아님: ' + cut);
  // 영상보다 길게는 늘릴 수 없다. 자르기를 되돌리면 끝 지점은 그대로 두고 앞이 늘어난다
  await setField(`${card} [data-field="duration"]`, 9);
  await page.waitForFunction(() => Math.abs(window.__smoothie.stage.total() - 0.4) < 0.05);
  await setField(`${card} [data-field="clipStart"]`, 0);
  await page.waitForFunction((d) => Math.abs(window.__smoothie.stage.total() - d) < 0.01, up.meta.duration);
  assert(isBlue(await clipFrame(0.2)), '자르기를 되돌린 뒤 앞 장면이 돌아오지 않음');
  // 그림 샷을 뒤에 붙인다. 크로스페이드로 바꾸면 클립의 끝과 그림이 섞인다
  await page.evaluate(async (img) => {
    const { state, touchShots } = await import('./src/state.js');
    const { newShot } = await import('./src/video/timeline.js');
    state.shots.push(newShot({ srcA: img, cameras: ['dolly-in'], duration: 1, transition: 'cut' }));
    touchShots();
  }, imgA);
  await page.waitForFunction(() => document.querySelectorAll('#shot-strip .shot-card').length === 2);
  const picture = await clipFrame(1.5);
  assert(far(picture, early) && far(picture, late), '그림 샷이 클립과 구분되지 않음: ' + picture);
  await page.selectOption('#shot-strip .shot-card:nth-child(2) select', 'fade');
  await page.waitForFunction(() => Math.abs(window.__smoothie.stage.total() - 1.5) < 0.05);
  const mixed = await clipFrame(0.75);
  assert(far(mixed, late) && far(mixed, picture), `전환 구간에서 클립과 그림이 섞이지 않음: ${mixed} (클립 ${late}, 그림 ${picture})`);
  await page.selectOption('#shot-strip .shot-card:nth-child(2) select', 'cut');
  await page.waitForFunction(() => Math.abs(window.__smoothie.stage.total() - 2) < 0.05);
  // 한 편으로 내보낸다. 파일 속 장면도 제 시각에 있어야 한다
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 180000 }), page.click('#scene-export')]);
  const file = path.join(TMP, 'clip-' + dl.suggestedFilename());
  await dl.saveAs(file);
  assert(magic(file) !== 'unknown' && fs.statSync(file).size > 8000, '내보낸 파일이 올바르지 않음');
  const info = probeFrames(file);
  if (info) assert(info.n === 48 && info.w === 854 && info.h === 480, `프레임/크기 불일치: ${JSON.stringify(info)}`);
  const out = await page.evaluate(async (times) => {
    const a = (await (await import('./src/lib/assets.js')).listAssets()).find((x) => x.kind === 'video');
    const v = document.createElement('video');
    v.muted = true;
    v.src = URL.createObjectURL(a.blob);
    await new Promise((res, rej) => { v.onloadeddata = res; v.onerror = () => rej(new Error('내보낸 영상을 읽지 못함')); });
    const colors = [];
    for (const t of times) {
      const shown = (await import('./src/lib/util.js')).frameShown(v, t, 3000);
      await new Promise((res) => { v.onseeked = res; v.currentTime = t; });
      await shown; // seeked 직후에는 아직 옛 장면(또는 검은 화면)일 수 있다
      const c = new OffscreenCanvas(64, 36);
      const x = c.getContext('2d');
      x.drawImage(v, 0, 0, 64, 36);
      const d = x.getImageData(0, 0, 64, 36).data;
      const sum = [0, 0, 0];
      for (let i = 0; i < d.length; i += 4) { sum[0] += d[i]; sum[1] += d[i + 1]; sum[2] += d[i + 2]; }
      colors.push(sum.map((n) => Math.round(n / (d.length / 4))));
    }
    return { colors, meta: a.meta };
  }, [0.25, 0.75, 1.5]);
  assert(isBlue(out.colors[0]) && isOrange(out.colors[1]) && far(out.colors[2], out.colors[0]) && far(out.colors[2], out.colors[1]), '내보낸 영상의 장면 순서가 예상과 다름: ' + JSON.stringify(out.colors));
  assert(out.meta.shots === 2 && out.meta.clips === 1 && Math.abs(out.meta.duration - 2) < 0.05, '내보낸 영상 기록이 예상과 다름: ' + JSON.stringify(out.meta));
  console.log(`    → 미리보기 0.2초 ${early} · 0.8초 ${late} / 내보낸 파일 ${JSON.stringify(out.colors)}`);
  // 새로 고쳐도 클립 샷이 남아 있고 다시 보인다
  await page.waitForTimeout(400);
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => window.__smoothie?.state);
  await mockTranslator();
  await page.click('.tabs button[data-tab=scene]');
  await page.waitForSelector('#shot-strip .shot-card.shot-clip');
  const kept = await shotsNow();
  assert(kept.length === 2 && kept[0].kind === 'clip' && kept[0].srcA === up.id && kept[1].kind === 'image', '새로 고친 뒤 샷이 예상과 다름: ' + JSON.stringify(kept));
  assert(isBlue(await clipFrame(0.2)), '새로 고친 뒤 클립이 보이지 않음');
  // 이어가기: 영상 클립 뒤에서 누르면 클립의 마지막 장면(주황)이 그림 샷으로 붙는다
  await page.evaluate(async () => {
    const { state, touchShots } = await import('./src/state.js');
    state.shots.length = 1;
    touchShots();
  });
  await page.waitForFunction(() => document.querySelectorAll('#shot-strip .shot-card').length === 1);
  await page.click('#scene-extend');
  await page.waitForFunction(() => document.querySelectorAll('#shot-strip .shot-card').length === 2);
  const snap = await newestAsset('image');
  assert(snap.meta.source === 'snapshot' && snap.corner[0] > snap.corner[2] + 40, '이어가기가 클립의 마지막 장면을 쓰지 않음: ' + JSON.stringify(snap.meta) + ' ' + snap.corner);
  // 영상 고르는 창: 갤러리의 영상만 보이고, 고르면 맨 뒤에 붙는다
  await page.click('#scene-add-clip');
  await page.waitForSelector(`.picker .picker-tile[data-id="${up.id}"]`);
  const kinds = await page.evaluate(async () => {
    const all = await (await import('./src/lib/assets.js')).listAssets();
    return [...document.querySelectorAll('.picker .picker-tile[data-id]')].map((t) => all.find((a) => a.id === t.dataset.id)?.kind);
  });
  assert(kinds.length > 0 && kinds.every((k) => k === 'video'), '영상 고르는 창에 영상이 아닌 것이 섞임: ' + kinds.join(','));
  await page.click(`.picker .picker-tile[data-id="${up.id}"]`);
  await page.waitForFunction(() => document.querySelectorAll('#shot-strip .shot-card').length === 3);
  const after = await shotsNow();
  assert(after[2].kind === 'clip' && after[2].srcA === up.id, '고른 영상이 맨 뒤에 붙지 않음: ' + JSON.stringify(after));
});

// ── 소리
// ffmpeg 로 만든 1초짜리 영상(초록 화면, 440Hz 음이 든 VP9+Opus WebM). 소리가 든 클립을 점검할 때 쓴다.
const FIXTURE_TONE = path.join(path.dirname(new URL(import.meta.url).pathname), 'fixtures', 'clip-tone.webm');
// 한 가지 높이의 음만 나는 WAV(16비트 모노). 내보낸 파일에서 그 높이의 음을 찾아 소리가 제자리에 들어갔는지 본다.
const toneWav = (hz, seconds, amp = 0.5, rate = 48000) => {
  const n = Math.round(seconds * rate);
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * i) / rate) * amp * 32767), 44 + i * 2);
  return b;
};
// 소리 속에서 hz 높이의 음이 t0~t1초 사이에 얼마나 센지(진폭) 잰다. which: 'export'(갤러리의 가장 새 영상 파일) | 'mix'(지금 씬빌더를 섞은 결과)
const tones = (which, windows) => page.evaluate(async ({ which, windows }) => {
  const { state } = await import('./src/state.js');
  let buf = null;
  let meta = null;
  if (which === 'mix') buf = await (await import('./src/video/audio.js')).renderMix(state.shots, state.audio.tracks);
  else {
    const a = (await (await import('./src/lib/assets.js')).listAssets()).find((x) => x.kind === 'video');
    meta = a.meta;
    try { buf = await new OfflineAudioContext(1, 1, 48000).decodeAudioData(await a.blob.arrayBuffer()); } catch { /* 소리 트랙 없음 */ }
  }
  if (!buf) return { meta, duration: 0, levels: null };
  const d = buf.getChannelData(0);
  const sr = buf.sampleRate;
  const level = (hz, t0, t1) => {
    const i0 = Math.floor(t0 * sr);
    const n = Math.floor((t1 - t0) * sr);
    const c = 2 * Math.cos((2 * Math.PI * hz) / sr);
    let s1 = 0, s2 = 0;
    for (let i = 0; i < n; i++) { const s0 = (d[i0 + i] || 0) + c * s1 - s2; s2 = s1; s1 = s0; }
    return Math.round(((2 * Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - c * s1 * s2))) / n) * 1000) / 1000;
  };
  return { meta, duration: buf.duration, channels: buf.numberOfChannels, levels: windows.map(([hz, t0, t1]) => level(hz, t0, t1)) };
}, { which, windows });
// 누르면 confirm() 창이 뜨는 단추를 누르고, 창에 답한 뒤 창의 글을 돌려준다.
// 창이 누르는 도중에 뜨면 page.click 이 창이 닫힐 때까지 끝나지 않으므로, 답하는 일을 누르기 전에 걸어 둔다.
const clickAsk = async (selector, accept = true) => {
  let msg = null;
  const onDialog = (d) => { msg = d.message(); (accept ? d.accept() : d.dismiss()).catch(() => {}); };
  page.once('dialog', onDialog);
  await page.click(selector);
  for (let i = 0; msg == null && i < 300; i++) await page.waitForTimeout(50);
  page.off('dialog', onDialog);
  assert(msg != null, `${selector}: 묻는 창이 뜨지 않음`);
  return msg;
};

const tracksNow = () => page.evaluate(() => window.__smoothie.state.audio.tracks.map((t) => ({ asset: t.asset, start: t.start, volume: t.volume, loop: t.loop })));
const resetAudio = () => page.evaluate(async () => {
  const { state, touchAudio } = await import('./src/state.js');
  state.audio.tracks = [];
  touchAudio();
});

await step('씬빌더: 영상 클립의 소리와 올린 소리를 섞어 미리 듣고, 한 파일로 내보낸다', async () => {
  await resetShots();
  await resetAudio();
  // 소리가 든 영상(440Hz)과 소리 파일 둘(1320Hz 3초, 880Hz 0.4초)을 갤러리에 올린다
  await page.click('.tabs button[data-tab=gallery]');
  await page.setInputFiles('#gallery-file', [
    { name: 'clip-tone.webm', mimeType: 'video/webm', buffer: fs.readFileSync(FIXTURE_TONE) },
    { name: '배경 음악.wav', mimeType: 'audio/wav', buffer: toneWav(1320, 3) },
    { name: 'short.wav', mimeType: 'audio/wav', buffer: toneWav(880, 0.4) },
  ]);
  await waitToast(/3개를 갤러리에 추가했습니다/);
  const found = await page.evaluate(async () => {
    const all = await (await import('./src/lib/assets.js')).listAssets();
    const pick = (name) => { const a = all.find((x) => x.meta?.name === name); return a && { id: a.id, kind: a.kind, meta: a.meta, thumb: !!a.thumb }; };
    return { clip: pick('clip-tone.webm'), music: pick('배경 음악.wav'), short: pick('short.wav'), count: document.querySelector('#tab-gallery .content-head .hint').textContent };
  });
  const { clip, music, short } = found;
  assert(clip?.kind === 'video' && Math.abs(clip.meta.duration - 1) < 0.1, '소리가 든 영상이 갤러리에 없음: ' + JSON.stringify(clip));
  assert(music?.kind === 'audio' && music.thumb && Math.abs(music.meta.duration - 3) < 0.02 && music.meta.ext === 'wav' && music.meta.source === 'upload', '올린 소리 정보가 예상과 다름: ' + JSON.stringify(music));
  assert(short?.kind === 'audio' && Math.abs(short.meta.duration - 0.4) < 0.02, '짧은 소리 정보가 예상과 다름: ' + JSON.stringify(short));
  assert(/소리 2/.test(found.count), '갤러리 개수에 소리가 빠짐: ' + found.count);
  const musicCard = `#gallery-grid .card.card-audio[data-id="${music.id}"]`;
  assert((await page.locator(musicCard).textContent()).includes('배경 음악.wav'), '소리 카드에 파일 이름이 없음');
  // 읽을 수 없는 소리 파일은 까닭을 알리고 넣지 않는다
  await page.setInputFiles('#gallery-file', [{ name: 'broken.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from('this is not audio at all') }]);
  await waitToast(/broken\.mp3: 이 브라우저가 읽지 못하는 소리 파일/);
  // 영상은 씬빌더에 넣고, 소리는 얹는다
  await page.click(`#gallery-grid .card[data-id="${clip.id}"] [data-act="to-scene"]`);
  await waitToast(/씬빌더 맨 뒤에 넣었습니다/);
  await page.click(`${musicCard} [data-act="to-scene"]`);
  await waitToast(/씬빌더에 소리를 얹었습니다/);
  await page.click('.tabs button[data-tab=scene]');
  await page.waitForSelector(`#audio-list .audio-row[data-id="${music.id}"]`);
  assert((await page.locator('#audio-list .audio-row').textContent()).includes('배경 음악.wav'), '소리 칸에 파일 이름이 없음');
  // 소리가 든 클립에는 소리 크기 칸이 보인다
  await page.waitForFunction(() => document.querySelector('#shot-strip .shot-clip [data-role="clip-volume"]')?.hidden === false);
  // 그림 샷을 뒤에 붙여 2초로 만들고, 음악은 0.5초부터 절반 크기로
  await page.evaluate(async (img) => {
    const { state, touchShots } = await import('./src/state.js');
    const { newShot } = await import('./src/video/timeline.js');
    state.shots.push(newShot({ srcA: img, cameras: ['dolly-in'], duration: 1, transition: 'cut' }));
    touchShots();
  }, imgA);
  await page.waitForFunction(() => document.querySelectorAll('#shot-strip .shot-card').length === 2 && Math.abs(window.__smoothie.stage.total() - 2) < 0.05);
  const row = '#audio-list .audio-row';
  await setField(`${row} [data-field="start"]`, 0.5);
  await setField(`${row} [data-field="volume"]`, 50);
  const t1 = await tracksNow();
  assert(t1.length === 1 && t1[0].asset === music.id && t1[0].start === 0.5 && t1[0].volume === 0.5 && t1[0].loop === false, '소리 칸에서 바꾼 값이 저장되지 않음: ' + JSON.stringify(t1));
  // 미리 듣기: 재생하면 소리 두 조각(클립의 소리 + 음악)이 걸리고, 소리 시계가 화면을 이끈다. 멈추면 소리도 멈춘다
  await page.evaluate(() => window.__smoothie.stage.seek(0));
  await page.click('#scene-stage-host .transport button[aria-label="재생"]');
  await page.waitForFunction(() => window.__smoothie.stage.audio.active === 2 && window.__smoothie.stage.audio.clock() != null, null, { timeout: 15000 });
  await page.waitForFunction(() => window.__smoothie.stage.time > 0.3);
  const live = await page.evaluate(() => { const st = window.__smoothie.stage; return { clock: st.audio.clock(), time: st.time, ctx: st.audio.ctx.state }; });
  assert(live.ctx === 'running' && Math.abs(live.clock - live.time) < 0.2, '미리 듣기의 소리 시계와 화면이 어긋남: ' + JSON.stringify(live));
  await page.click('#scene-stage-host .transport button[aria-label="재생"]');
  await page.waitForFunction(() => window.__smoothie.stage.audio.active === 0 && !window.__smoothie.stage.playing);
  // 한 편으로 내보낸다. 파일 속 소리가 제자리에 있어야 한다:
  //   0~1초 클립의 440Hz, 0.5초부터 음악 1320Hz(절반 크기), 영상이 끝나며 음악이 서서히 줄어든다
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 180000 }), page.click('#scene-export')]);
  await waitToast(/영상 완성!.*소리 포함/);
  const file = path.join(TMP, 'sound-' + dl.suggestedFilename());
  await dl.saveAs(file);
  assert(magic(file) !== 'unknown', '내보낸 파일이 올바르지 않음');
  try {
    const streams = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name', '-of', 'csv=p=0', file], { encoding: 'utf8' }).trim().split('\n');
    assert(streams.some((l) => l.includes('audio')) && streams.some((l) => l.includes('video')), '내보낸 파일에 영상·소리 트랙이 함께 있지 않음: ' + streams.join(' / '));
  } catch (e) { if (e.code !== 'ENOENT') throw e; } // ffprobe 가 없으면 건너뜀
  const W = [[440, 0.1, 0.4], [1320, 0.1, 0.4], [440, 0.6, 0.9], [1320, 0.6, 0.9], [440, 1.15, 1.45], [1320, 1.05, 1.25], [1320, 1.75, 1.95]];
  const out = await tones('export', W);
  assert(out.levels, '내보낸 파일에서 소리를 읽지 못함');
  const [c0, m0, c1, m1, c2, m2, m3] = out.levels;
  assert(out.meta.audio && Math.abs(out.duration - 2) < 0.1, '내보낸 영상의 소리 기록·길이가 예상과 다름: ' + JSON.stringify({ audio: out.meta.audio, duration: out.duration }));
  assert(c0 > 0.08 && c0 < 0.17 && m0 < 0.01, `앞부분에는 클립의 소리만 나야 함: 440Hz ${c0}, 1320Hz ${m0}`);
  assert(c1 > 0.08 && m1 > 0.2 && m1 < 0.3, `0.5초부터 음악이 절반 크기로 섞여야 함: 440Hz ${c1}, 1320Hz ${m1}`);
  assert(c2 < 0.01 && m2 > 0.2, `클립이 끝난 뒤에는 음악만 나야 함: 440Hz ${c2}, 1320Hz ${m2}`);
  assert(m3 > 0.01 && m3 < m2 * 0.6, `영상이 끝날 때 음악이 서서히 줄지 않음: 끝 ${m3}, 그 전 ${m2}`);
  console.log(`    → 내보낸 파일(${out.meta.ext}, 소리 ${out.meta.audio}, ${out.channels}채널): 440Hz ${c0}→${c1}→${c2} · 1320Hz ${m0}→${m1}→${m2}→끝 ${m3}`);
  // H.264를 못 쓰는 브라우저에서는 WebM으로 내보낸다. 그 길에서도 소리가 함께 들어간다
  await page.evaluate(() => {
    const orig = VideoEncoder.isConfigSupported;
    window.__origVideoCheck = orig;
    VideoEncoder.isConfigSupported = async (c) => (c.codec.startsWith('avc1') ? { supported: false, config: c } : orig.call(VideoEncoder, c));
  });
  try {
    const [dl2] = await Promise.all([page.waitForEvent('download', { timeout: 180000 }), page.click('#scene-export')]);
    await waitToast(/영상 완성!.*소리 포함/);
    const file2 = path.join(TMP, 'sound-webm-' + dl2.suggestedFilename());
    await dl2.saveAs(file2);
    assert(magic(file2) === 'webm', 'H.264를 못 쓸 때 WebM으로 내보내지 않음: ' + magic(file2));
    const web = await tones('export', [[440, 0.1, 0.4], [1320, 0.6, 0.9], [440, 1.15, 1.45]]);
    assert(web.meta.ext === 'webm' && web.meta.audio === 'opus' && web.levels, 'WebM 파일에 소리가 없음: ' + JSON.stringify(web.meta));
    assert(web.levels[0] > 0.08 && web.levels[1] > 0.2 && web.levels[2] < 0.01, 'WebM 파일의 소리가 제자리에 없음: ' + web.levels);
    console.log(`    → WebM으로 내보낸 파일(소리 ${web.meta.audio}): 440Hz ${web.levels[0]} · 1320Hz ${web.levels[1]}`);
  } finally {
    await page.evaluate(() => { VideoEncoder.isConfigSupported = window.__origVideoCheck; delete window.__origVideoCheck; });
  }
  // 클립의 소리를 끄면 440Hz가 사라진다 (섞은 결과만 본다)
  await setField('#shot-strip .shot-clip [data-field="volume"]', 0);
  const muted = await tones('mix', [[440, 0.1, 0.4], [1320, 0.6, 0.9]]);
  assert(muted.levels[0] < 0.005 && muted.levels[1] > 0.2, '클립 소리를 꺼도 소리가 남음: ' + muted.levels);
  // 고르는 창으로 짧은 소리를 하나 더 얹고 반복을 켜면, 0.4초짜리가 영상 끝까지 되풀이된다
  await page.click('#scene-add-audio');
  await page.waitForSelector(`.picker .picker-tile[data-id="${short.id}"]`);
  const kinds = await page.evaluate(async () => {
    const all = await (await import('./src/lib/assets.js')).listAssets();
    return [...document.querySelectorAll('.picker .picker-tile[data-id]')].map((t) => all.find((a) => a.id === t.dataset.id)?.kind);
  });
  assert(kinds.length === 2 && kinds.every((k) => k === 'audio'), '소리 고르는 창에 소리가 아닌 것이 섞임: ' + kinds.join(','));
  await page.click(`.picker .picker-tile[data-id="${short.id}"]`);
  const shortRow = `#audio-list .audio-row[data-id="${short.id}"]`;
  await page.waitForSelector(shortRow);
  // (영상이 끝나며 잘리는 소리는 마지막 1초 동안 서서히 줄어들므로, 줄기 전인 0.5~0.9초와 줄어드는 1.6~1.9초를 본다)
  const LOOP_W = [[880, 0.05, 0.35], [880, 0.5, 0.9], [880, 1.6, 1.9]];
  const once = await tones('mix', LOOP_W);
  assert(once.levels[0] > 0.3 && once.levels[1] < 0.005 && once.levels[2] < 0.005, '반복을 켜지 않았는데 짧은 소리가 끝난 뒤에도 남: ' + once.levels);
  await page.check(`${shortRow} [data-field="loop"]`);
  const looped = await tones('mix', LOOP_W);
  assert(looped.levels[0] > 0.3 && looped.levels[1] > 0.3 && looped.levels[2] > 0.02 && looped.levels[2] < looped.levels[1] * 0.6, '반복을 켰는데 영상 끝까지 되풀이되지 않음: ' + looped.levels);
  // 영상보다 늦게 시작하는 소리는 들리지 않는다고 알려 준다
  await setField(`${shortRow} [data-field="start"]`, 5);
  await page.waitForFunction((sel) => /들리지 않아요/.test(document.querySelector(sel)?.textContent || ''), shortRow);
  // 새로 고쳐도 얹은 소리가 남아 있다
  await page.waitForTimeout(400);
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => window.__smoothie?.state);
  await mockTranslator();
  await page.click('.tabs button[data-tab=scene]');
  await page.waitForFunction(() => document.querySelectorAll('#audio-list .audio-row').length === 2);
  const kept = await tracksNow();
  assert(kept.length === 2 && kept[0].asset === music.id && kept[0].start === 0.5 && kept[1].asset === short.id && kept[1].loop === true && kept[1].start === 5, '새로 고친 뒤 소리가 예상과 다름: ' + JSON.stringify(kept));
  assert((await shotsNow()).length === 2 && (await page.evaluate(() => window.__smoothie.state.shots[0].volume)) === 0, '새로 고친 뒤 클립 소리 크기가 남아 있지 않음');
  // 소리 칸에서 빼면 갤러리에는 남는다. 갤러리에서 지우면 씬빌더에서도 빠진다(묻고 나서)
  await page.click(`${shortRow} [data-act="remove"]`);
  await page.waitForFunction(() => document.querySelectorAll('#audio-list .audio-row').length === 1);
  await page.click('.tabs button[data-tab=gallery]');
  await page.waitForSelector(`#gallery-grid .card[data-id="${short.id}"]`);
  let asked = '';
  page.once('dialog', (d) => { asked = d.message(); d.accept(); });
  await page.click(`${musicCard} button[aria-label="삭제"]`);
  await page.waitForFunction(() => window.__smoothie.state.audio.tracks.length === 0);
  assert(/씬빌더에 얹혀 있습니다/.test(asked), '씬빌더에 얹힌 소리를 지울 때 알리지 않음: ' + asked);
  // 날 소리가 하나도 없으면 섞을 것이 없다 (소리 트랙 없는 영상으로 내보낸다)
  const silent = await tones('mix', [[440, 0.1, 0.4]]);
  assert(silent.levels === null, '소리가 없는데 섞은 결과가 생김');
  await resetShots();
});

// ── 내레이션 (글 → 목소리)
// 목소리 모델(약 400MB)은 오프라인 점검에서 받을 수 없다. 워커 자리에 660Hz 음을 돌려주는 가짜를 끼워 화면·갤러리·타임라인 흐름을 보고,
// 진짜 모델은 아래 [온라인] 단계에서 본다. 가짜 워커는 받은 일을 BroadcastChannel('tts-mock')로 알려 준다.
const TTS_WORKER = '**/src/engines/tts.worker.js';
const MOCK_TTS_WORKER = `
const bc = new BroadcastChannel('tts-mock');
let pending = null;
self.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'cached') return self.postMessage({ type: 'cached', id: m.id, cached: false });
  if (m.type === 'cancel') {
    if (pending && pending.id === m.id) { clearTimeout(pending.timer); pending = null; self.postMessage({ type: 'error', id: m.id, name: 'AbortError', message: '취소했습니다' }); }
    return;
  }
  if (m.type !== 'synth') return;
  bc.postMessage(m);
  const sr = 44100;
  const pcm = new Float32Array(Math.round(sr * 1.5));
  for (let i = 0; i < pcm.length; i++) pcm[i] = Math.sin((2 * Math.PI * 660 * i) / sr) * 0.5;
  self.postMessage({ type: 'download', id: m.id, loaded: 199e6, total: 398e6 });
  const slow = m.text.includes('천천히'); // 이 글은 내려받다가 멈춰 있는다(취소 점검용)
  if (!slow) self.postMessage({ type: 'progress', id: m.id, done: 4, total: 8, chunk: 1, chunks: 1 });
  pending = { id: m.id, timer: setTimeout(() => { pending = null; self.postMessage({ type: 'result', id: m.id, pcm, sampleRate: sr, chunks: 1 }, [pcm.buffer]); }, slow ? 120000 : 300) };
};`;

await step('씬빌더: 글을 적으면 내레이션(목소리)을 만들어 멈춰 둔 자리에 얹는다', async () => {
  // 글 다듬기·조각 나누기·WAV 만들기 (모델 없이 볼 수 있는 부분)
  const pure = await page.evaluate(async () => {
    const t = await import('./src/engines/tts-text.js');
    const { narrationProblem } = await import('./src/engines/tts.js');
    const long = `${'몽이는 아침에 일어나 창문을 열었어요. 달이는 아직 이불 속에서 자고 있었지요! '.repeat(6)}\n\n둘째 문단입니다. ${'가나다라 '.repeat(40)}`;
    const squash = (s) => s.replace(/\s+/g, '');
    const ko = t.chunkText(long, 'ko');
    const prep = t.prepareText('@몽이가 웃었다 😀', 'ko');
    const wav = t.pcmToWav(new Float32Array([0, 0.5, -1, 2]), 44100);
    const v = new DataView(await wav.arrayBuffer());
    return {
      langs: [t.detectLang('안녕 hello'), t.detectLang('Hello there'), t.detectLang('こんにちは'), t.detectLang('123')],
      prep: prep.normalize('NFC'),
      jamo: prep !== prep.normalize('NFC'),
      preps: [t.prepareText('😀 ♥', 'ko'), t.prepareText('Hello', 'en'), t.prepareText('정말?', 'ko').normalize('NFC')],
      koMax: Math.max(...ko.map((c) => c.length)),
      koCount: ko.length,
      koSame: squash(ko.join('')) === squash(long),
      enCount: t.chunkText(long, 'en').length,
      blank: t.chunkText('😀 !!', 'ko').length,
      wav: { size: wav.size, type: wav.type, rate: v.getUint32(24, true), samples: [0, 1, 2, 3].map((i) => v.getInt16(44 + i * 2, true)) },
      problems: [narrationProblem(''), narrationProblem('😀'), narrationProblem('가'.repeat(1501)), narrationProblem('안녕')],
    };
  });
  assert(pure.langs.join() === 'ko,en,ja,ko', '글자를 보고 말을 고르지 못함: ' + pure.langs);
  assert(pure.prep === '<ko>몽이가 웃었다.</ko>' && pure.jamo, '글 다듬기가 예상과 다름(@·이모지 빼기, 마침표, 자모 풀기): ' + pure.prep);
  assert(pure.preps[0] === '' && pure.preps[1] === '<en>Hello.</en>' && pure.preps[2] === '<ko>정말?</ko>', '글 다듬기가 예상과 다름: ' + JSON.stringify(pure.preps));
  assert(pure.koMax <= 120 && pure.koCount >= 6 && pure.koSame && pure.enCount < pure.koCount && pure.blank === 0, '긴 글을 조각으로 나누는 방법이 예상과 다름: ' + JSON.stringify(pure));
  assert(pure.wav.size === 52 && pure.wav.type === 'audio/wav' && pure.wav.rate === 44100 && pure.wav.samples.join() === '0,16384,-32767,32767', 'WAV 파일이 예상과 다름: ' + JSON.stringify(pure.wav));
  assert(pure.problems[0] === '읽어 줄 글을 적어 주세요' && pure.problems[1] === pure.problems[0] && /1501자/.test(pure.problems[2]) && pure.problems[3] === '', '글 검사가 예상과 다름: ' + JSON.stringify(pure.problems));

  // 가짜 워커를 끼우고 새로 연다 (워커는 한 번 만들면 계속 쓰기 때문)
  await page.route(TTS_WORKER, (r) => r.fulfill({ contentType: 'text/javascript', headers: ISOLATION_HEADERS, body: MOCK_TTS_WORKER }));
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => window.__smoothie?.state);
  await mockTranslator();
  await resetAudio();
  // 2초짜리 그림 샷 둘(모두 4초)을 깔아 둔다
  await page.evaluate(async (img) => {
    const { state, touchShots } = await import('./src/state.js');
    const { newShot } = await import('./src/video/timeline.js');
    state.shots = [0, 1].map(() => newShot({ srcA: img, cameras: ['dolly-in'], duration: 2, transition: 'cut' }));
    touchShots();
  }, imgA);
  await page.click('.tabs button[data-tab=scene]');
  await page.waitForFunction(() => Math.abs(window.__smoothie.stage.total() - 4) < 0.05);
  // 처음에는 접혀 있고, 누르면 펼쳐진다
  assert(await page.locator('#tts-form').isHidden(), '내레이션 칸이 처음부터 펼쳐져 있음');
  await page.click('#scene-tts-open');
  await page.waitForSelector('#tts-form:not([hidden])');
  const form = await page.evaluate(() => ({
    expanded: document.querySelector('#scene-tts-open').getAttribute('aria-expanded'),
    voices: document.querySelectorAll('#tts-voice option').length,
    speeds: document.querySelectorAll('#tts-speed option').length,
    langs: [...document.querySelectorAll('#tts-lang option')].map((o) => o.value).join(),
    focus: document.activeElement?.id,
    note: document.querySelector('#tts-form .tts-note').textContent,
  }));
  assert(form.expanded === 'true' && form.voices === 10 && form.speeds === 3 && form.langs === 'auto,ko,en,ja' && form.focus === 'tts-text', '내레이션 칸의 구성이 예상과 다름: ' + JSON.stringify(form));
  assert(/400MB/.test(form.note) && /OpenRAIL-M/.test(form.note) && /기계가 만든 목소리/.test(form.note), '내려받는 크기·쓰임 조건 안내가 없음: ' + form.note);
  const dialogs = [];
  const onDialog = (d) => { dialogs.push(d.message()); d.accept(); };
  page.on('dialog', onDialog);
  try {
    // 글이 없으면 내려받을지 묻기 전에 알린다
    await page.click('#tts-make');
    await waitToast(/읽어 줄 글을 적어 주세요/);
    assert(dialogs.length === 0 && (await page.textContent('#tts-status')) === '읽어 줄 글을 적어 주세요', '빈 글인데 안내가 없거나 내려받을지 먼저 물음: ' + dialogs);
    // 워커가 받은 일과 화면에 지나간 진행 안내를 적어 둔다
    await page.evaluate(() => {
      window.__ttsJobs = [];
      window.__ttsBc = new BroadcastChannel('tts-mock');
      window.__ttsBc.onmessage = (e) => window.__ttsJobs.push(e.data);
      window.__ttsSeen = [];
      const status = document.querySelector('#tts-status');
      new MutationObserver(() => { if (status.textContent && window.__ttsSeen.at(-1) !== status.textContent) window.__ttsSeen.push(status.textContent); }).observe(status, { childList: true, characterData: true, subtree: true });
    });
    // 미리보기를 1.5초에 멈춰 두고, 목소리·빠르기를 골라 만든다
    await page.evaluate(() => window.__smoothie.stage.seek(1.5));
    const TEXT = '@몽이가 소파에서 @달이를 꼭 안아 주었어요.';
    await page.fill('#tts-text', TEXT);
    await page.selectOption('#tts-voice', 'M5');
    await page.selectOption('#tts-speed', '0.9');
    await page.click('#tts-make');
    await waitToast(/내레이션\(0:01\.5\)을 만들어 0:01\.5 자리에 얹었습니다/);
    assert(dialogs.length === 1 && /약 400MB/.test(dialogs[0]), '처음 내려받기 전에 크기를 알리고 묻지 않음: ' + dialogs);
    const made = await page.evaluate(async () => {
      const a = (await (await import('./src/lib/assets.js')).listAssets()).find((x) => x.meta?.source === 'tts');
      return {
        asset: a && { id: a.id, kind: a.kind, meta: a.meta, thumb: !!a.thumb, type: a.blob.type, size: a.blob.size },
        jobs: window.__ttsJobs,
        seen: window.__ttsSeen,
        saved: localStorage.getItem('smoothie:tts:v1'),
        status: document.querySelector('#tts-status').textContent,
        busy: document.querySelector('#tts-make').disabled,
        cancel: !document.querySelector('#tts-cancel').hidden,
      };
    });
    const a = made.asset;
    assert(a?.kind === 'audio' && a.thumb && a.type === 'audio/wav' && a.size === 44 + 66150 * 2, '만든 목소리가 갤러리에 소리로 들어가지 않음: ' + JSON.stringify(a));
    assert(a.meta.ext === 'wav' && Math.abs(a.meta.duration - 1.5) < 0.02 && a.meta.name.startsWith('내레이션 - @몽이가 소파에서') && a.meta.name.endsWith('….wav') && a.meta.text === TEXT && a.meta.voice === 'M5' && a.meta.lang === 'ko' && Number.isInteger(a.meta.seed), '목소리 기록(이름·글·목소리·말·시드)이 예상과 다름: ' + JSON.stringify(a.meta));
    const job = made.jobs[0];
    assert(made.jobs.length === 1 && job.text === TEXT && job.lang === 'ko' && job.voice === 'M5' && job.speed === 0.9 && job.steps === 8 && job.seed === a.meta.seed, '워커에 보낸 일이 화면에서 고른 것과 다름: ' + JSON.stringify(made.jobs));
    assert(made.seen.some((s) => /내려받는 중… 199 \/ 398MB \(처음 한 번만\)/.test(s)) && made.seen.some((s) => /목소리를 만드는 중… 50%/.test(s)), '진행 안내가 보이지 않음: ' + made.seen.join(' | '));
    assert(made.saved === JSON.stringify({ voice: 'M5', speed: 0.9, lang: 'auto' }), '고른 목소리·빠르기가 기억되지 않음: ' + made.saved);
    assert(made.status === '' && !made.busy && !made.cancel, '끝난 뒤에도 만드는 중으로 보임: ' + JSON.stringify(made));
    const t1 = await tracksNow();
    assert(t1.length === 1 && t1[0].asset === a.id && t1[0].start === 1.5 && t1[0].volume === 1 && t1[0].loop === false, '멈춰 둔 자리(1.5초)에 얹히지 않음: ' + JSON.stringify(t1));
    assert((await page.locator(`#audio-list .audio-row[data-id="${a.id}"]`).textContent()).includes('내레이션 - '), '소리 칸에 내레이션 이름이 없음');
    // 섞은 결과: 1.5초 전에는 조용하고, 1.5~3초에 목소리(660Hz)가 있고, 그 뒤는 다시 조용하다
    const mix = await tones('mix', [[660, 0.4, 1.3], [660, 1.7, 2.8], [660, 3.2, 3.9]]);
    assert(mix.levels[0] < 0.005 && mix.levels[1] > 0.4 && mix.levels[1] < 0.6 && mix.levels[2] < 0.005, '내레이션이 제자리에 섞이지 않음: ' + mix.levels);
    // 만드는 도중에 취소하면 아무것도 얹지 않는다
    await page.fill('#tts-text', '천천히 읽어 주세요.');
    await page.click('#tts-make');
    await page.waitForFunction(() => /내려받는 중/.test(document.querySelector('#tts-status').textContent) && !document.querySelector('#tts-cancel').hidden && document.querySelector('#tts-make').disabled);
    await page.click('#tts-cancel');
    await waitToast(/취소했습니다/);
    await page.waitForFunction(() => !document.querySelector('#tts-make').disabled && document.querySelector('#tts-cancel').hidden && document.querySelector('#tts-status').textContent === '');
    assert((await tracksNow()).length === 1, '취소했는데 소리가 얹힘');
    // 미리보기가 맨 앞이면 맨 앞에 얹는다. 말이 「자동」이면 글자를 보고 고른다
    await page.evaluate(() => window.__smoothie.stage.seek(0));
    await page.fill('#tts-text', 'Hello there');
    await page.click('#tts-make');
    await waitToast(/을 만들어 0:00\.0 자리에 얹었습니다/);
    const t2 = await tracksNow();
    const lastJob = await page.evaluate(() => window.__ttsJobs.at(-1));
    assert(t2.length === 2 && t2[1].start === 0 && lastJob.lang === 'en' && lastJob.text === 'Hello there', '맨 앞에 얹히지 않거나 말을 잘못 고름: ' + JSON.stringify({ t2, lang: lastJob.lang }));
    // 갤러리에도 소리로 들어가 있다
    await page.click('.tabs button[data-tab=gallery]');
    await page.waitForSelector(`#gallery-grid .card.card-audio[data-id="${a.id}"]`);
    assert((await page.locator(`#gallery-grid .card.card-audio[data-id="${a.id}"]`).textContent()).includes('내레이션 - '), '갤러리의 소리 카드에 내레이션 이름이 없음');
  } finally {
    page.off('dialog', onDialog);
    await page.unroute(TTS_WORKER);
  }
  // 진짜 워커로 돌아간다
  await resetAudio();
  await resetShots();
  await page.waitForTimeout(400);
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => window.__smoothie?.state);
  await mockTranslator();
  // 새로 고치면 미리보기가 영상 탭 쪽(샷 하나)으로 돌아간다. 뒤 단계들이 씬빌더 쪽 길이를 읽으므로 씬빌더를 한 번 열어 둔다
  await page.click('.tabs button[data-tab=scene]');
  await page.waitForFunction(() => window.__smoothie.stage.mode === 'scene');
  if (ONLINE) return; // 진짜 모델은 아래 [온라인] 단계에서 본다
  // 인터넷이 없으면(모델을 받을 수 없으면) 까닭을 알리고, 앱은 그대로 쓸 수 있다
  await page.click('#scene-tts-open');
  await page.fill('#tts-text', '안녕하세요.');
  // 내려받지 않겠다고 하면 아무 일도 하지 않는다
  await clickAsk('#tts-make', false);
  await page.waitForFunction(() => !document.querySelector('#tts-make').disabled);
  const quiet = await page.evaluate(() => ({ status: document.querySelector('#tts-status').textContent, toast: [...document.querySelectorAll('.toast')].some((t) => /목소리를 만들지 못했습니다/.test(t.textContent)) }));
  assert(quiet.status === '' && !quiet.toast, '내려받지 않겠다고 했는데 무언가 진행됨: ' + JSON.stringify(quiet));
  await clickAsk('#tts-make');
  await waitToast(/목소리를 만들지 못했습니다: 인터넷에서 목소리 모델을 받아 오지 못했습니다/, 60000);
  await page.waitForFunction(() => !document.querySelector('#tts-make').disabled && document.querySelector('#tts-cancel').hidden);
  assert(/인터넷에서 목소리 모델을 받아 오지 못했습니다/.test(await page.textContent('#tts-status')) && (await tracksNow()).length === 0, '모델을 못 받았을 때 안내가 남지 않거나 소리가 얹힘');
});

// ── 자막
// 자막이 화면 어디에 찍혔는지: 자막을 켠 화면과 끈 화면에서 흰 점의 수를 위·가운데·아래 띠별로 세어 그 차이를 돌려준다.
const captionInk = (t) => page.evaluate(async (t) => {
  const { state } = await import('./src/state.js');
  const st = window.__smoothie.stage;
  st.pause();
  st.seek(t);
  const count = () => {
    st.draw();
    const W = st.canvas.width, H = st.canvas.height;
    const c = new OffscreenCanvas(W, H);
    const x = c.getContext('2d');
    x.drawImage(st.canvas, 0, 0);
    const d = x.getImageData(0, 0, W, H).data;
    const bands = [0, 0, 0];
    for (let y = 0; y < H; y++) for (let i = y * W * 4, e = i + W * 4; i < e; i += 4) if (d[i] > 225 && d[i + 1] > 225 && d[i + 2] > 225) bands[Math.min(2, Math.floor((y / H) * 3))]++;
    return bands;
  };
  const was = state.captions.on;
  state.captions.on = true;
  const on = count();
  state.captions.on = false;
  const off = count();
  state.captions.on = was;
  st.draw();
  return on.map((v, i) => v - off[i]);
}, t);
const captionsNow = () => page.evaluate(async () => {
  const { state } = await import('./src/state.js');
  const { layout } = await import('./src/video/timeline.js');
  const { placeCaptions } = await import('./src/video/captions.js');
  const r2 = (n) => Math.round(n * 100) / 100;
  return placeCaptions(state.captions.items, layout(state.shots).items).map((p) => ({ text: p.cap.text, start: r2(p.start), end: r2(p.end), shot: p.cap.shot || null }));
});
const resetCaptions = () => page.evaluate(async () => {
  const { state, touchCaptions } = await import('./src/state.js');
  Object.assign(state.captions, { on: true, size: 'm', pos: 'bottom', look: 'outline' });
  state.captions.items.length = 0;
  touchCaptions();
});

await step('씬빌더: 자막을 넣으면 미리보기와 내보낸 영상에 글자가 찍히고, 샷에 묶인 자막은 샷을 따라간다', async () => {
  // 줄 나누기·자리 잡기·SRT (화면 없이 볼 수 있는 부분)
  const pure = await page.evaluate(async () => {
    const c = await import('./src/video/captions.js');
    const measure = (s) => s.length * 10;
    const text = '오늘은 날씨가 정말 좋아서 우리 모두 다 함께 공원으로 산책을 나갔어요 정말';
    const greedy = c.wrapText(measure, text, 200);
    const even = c.balancedLines(measure, text, 200);
    const items = [{ shot: { id: 'a' }, start: 0 }, { shot: { id: 'b' }, start: 4 }];
    const placed = c.placeCaptions([{ text: '둘', start: 1, end: 2, shot: 'b' }, { text: '하나', start: 0.5, end: 3 }, { text: '없음', start: 0, end: 1, shot: 'zz' }], items);
    const at = (t) => c.captionAt(placed, t);
    return {
      greedy, even, long: c.wrapText(measure, '가'.repeat(45), 200).map((l) => l.length),
      placed: placed.map((p) => [p.cap.text, p.start, p.end]),
      texts: [at(0.4)?.text ?? null, at(1)?.text ?? null, at(3.5)?.text ?? null, at(5.5)?.text ?? null],
      alpha: [at(0.5).alpha, at(1.5).alpha, at(2.99).alpha].map((a) => Math.round(a * 100) / 100),
      srt: c.toSrt(placed),
    };
  });
  const widths = (lines) => lines.map((l) => l.length);
  assert(pure.greedy.length === pure.even.length && pure.even.every((l) => l.length <= 20) && pure.even.join(' ') === pure.greedy.join(' '), '줄 나누기가 글을 바꾸거나 폭을 넘음: ' + JSON.stringify(pure.even));
  assert(Math.max(...widths(pure.even)) - Math.min(...widths(pure.even)) < Math.max(...widths(pure.greedy)) - Math.min(...widths(pure.greedy)), `줄 길이를 고르게 맞추지 않음: ${widths(pure.greedy)} → ${widths(pure.even)}`);
  assert(pure.long.join() === '20,20,5', '긴 낱말을 글자 사이에서 자르지 않음: ' + pure.long);
  assert(JSON.stringify(pure.placed) === '[["하나",0.5,3],["둘",5,6]]', '자막 자리(샷에 묶인 것 포함)가 예상과 다름: ' + JSON.stringify(pure.placed));
  assert(JSON.stringify(pure.texts) === '[null,"하나",null,"둘"]' && pure.alpha[0] < 0.3 && pure.alpha[1] === 1 && pure.alpha[2] < 0.3, '그 시각에 보일 자막이 예상과 다름: ' + JSON.stringify([pure.texts, pure.alpha]));
  assert(pure.srt === '1\n00:00:00,500 --> 00:00:03,000\n하나\n\n2\n00:00:05,000 --> 00:00:06,000\n둘\n', 'SRT 글이 예상과 다름: ' + JSON.stringify(pure.srt));

  // 2초짜리 그림 샷 둘을 깔고, 0.5초에 멈춘 자리에 자막을 넣는다
  await resetAudio();
  await resetCaptions();
  await page.evaluate(async ([a, b]) => {
    const { state, touchShots } = await import('./src/state.js');
    const { newShot } = await import('./src/video/timeline.js');
    state.shots = [newShot({ srcA: a, cameras: ['static'], duration: 2 }), newShot({ srcA: b, cameras: ['static'], duration: 2 })];
    touchShots();
  }, [imgA, imgB]);
  await page.click('.tabs button[data-tab=scene]');
  await page.waitForFunction(() => Math.abs(window.__smoothie.stage.total() - 4) < 0.05);
  await page.evaluate(() => window.__smoothie.stage.refresh());
  await page.evaluate(() => window.__smoothie.stage.seek(0.5));
  await page.click('#caption-add');
  await page.waitForSelector('#caption-list .cap-row');
  const empty = await captionInk(1);
  assert(empty.every((v) => Math.abs(v) < 20), '글이 없는 자막인데 화면이 달라짐: ' + empty);
  await setField('#caption-list .cap-row [data-field="text"]', '오늘 날씨 진짜 좋다');
  let caps = await captionsNow();
  assert(caps.length === 1 && caps[0].start === 0.5 && caps[0].end === 3 && caps[0].text === '오늘 날씨 진짜 좋다' && !caps[0].shot, '넣은 자막이 예상과 다름: ' + JSON.stringify(caps));
  const bottom = await captionInk(1);
  assert(bottom[2] > 300 && Math.abs(bottom[0]) < 30, '자막이 화면 아래쪽에 찍히지 않음: ' + bottom);
  const gone = await captionInk(3.5);
  assert(gone.every((v) => Math.abs(v) < 20), '자막이 끝난 뒤에도 보임: ' + gone);
  // 자리·크기·모양
  await page.selectOption('#caption-pos', 'top');
  const top = await captionInk(1);
  assert(top[0] > 300 && Math.abs(top[2]) < 30, '「위」를 골랐는데 자막이 위로 가지 않음: ' + top);
  await page.selectOption('#caption-pos', 'bottom');
  await page.selectOption('#caption-size', 'l');
  const big = await captionInk(1);
  assert(big[2] > bottom[2] * 1.3, `「크게」가 더 크지 않음: ${bottom[2]} → ${big[2]}`);
  await page.selectOption('#caption-size', 'm');
  await page.selectOption('#caption-look', 'pop');
  const yellow = await captionInk(1);
  assert(Math.abs(yellow[2]) < bottom[2] * 0.3, `「노란 글자」인데 흰 글자가 찍힘: ${yellow[2]}`);
  await page.selectOption('#caption-look', 'outline');
  // 「자막 보이기」를 끄면 지우지 않고 숨긴다
  await page.uncheck('#caption-on');
  const hidden = await page.evaluate(() => ({ at: window.__smoothie.stage.captionAt(1), items: window.__smoothie.state.captions.items.length }));
  assert(hidden.at === null && hidden.items === 1, '자막을 껐는데 보이거나 지워짐: ' + JSON.stringify(hidden));
  await page.check('#caption-on');

  // 샷에 묶인 자막: 둘째 샷이 시작하고 0.2초 뒤에 나온다. 샷을 앞으로 옮기면 함께 옮겨지고, 샷을 지우면 함께 지워진다
  await page.evaluate(async () => {
    const { state, touchCaptions } = await import('./src/state.js');
    const { newCaption } = await import('./src/video/timeline.js');
    state.captions.items.push(newCaption('둘째 샷 자막', 0.2, 1.5, { shot: state.shots[1].id }));
    touchCaptions();
  });
  await page.waitForFunction(() => document.querySelectorAll('#caption-list .cap-row').length === 2);
  caps = await captionsNow();
  const tied = () => page.evaluate(() => { const r = document.querySelector('#caption-list .cap-row[data-shot]:not([data-shot=""])'); return r && { chip: r.querySelector('.anchor-chip')?.textContent, start: r.querySelector('[data-field="start"]').value, end: r.querySelector('[data-field="end"]').value }; });
  assert(caps[1].text === '둘째 샷 자막' && caps[1].start === 2.2 && caps[1].end === 3.5 && JSON.stringify(await tied()) === '{"chip":"샷 2","start":"2.2","end":"3.5"}', '샷에 묶인 자막의 자리가 예상과 다름: ' + JSON.stringify([caps, await tied()]));
  await page.click('#shot-strip .shot-card:nth-child(2) .shot-btns button[aria-label="앞으로 이동"]');
  await page.waitForFunction(() => document.querySelector('#caption-list .cap-row .anchor-chip')?.textContent === '샷 1');
  caps = await captionsNow();
  assert(caps[0].text === '둘째 샷 자막' && caps[0].start === 0.2 && caps[0].end === 1.5 && caps[1].start === 0.5, '샷을 옮겼는데 묶인 자막이 따라가지 않음: ' + JSON.stringify(caps));
  assert((await page.evaluate(() => window.__smoothie.stage.captionAt(0.3)?.text)) === '둘째 샷 자막', '옮긴 자리에 자막이 보이지 않음');
  // 시작을 고치면(화면에는 타임라인 시각) 길이는 그대로 두고 통째로 옮긴다
  await setField('#caption-list .cap-row[data-shot]:not([data-shot=""]) [data-field="start"]', 1);
  caps = await captionsNow();
  const moved = caps.find((c) => c.shot);
  assert(moved.start === 1 && moved.end === 2.3, '자막 시작을 고쳤을 때 자리가 예상과 다름: ' + JSON.stringify(moved));
  await page.click('#shot-strip .shot-card:nth-child(1) .shot-btns button[aria-label="삭제"]');
  await page.waitForFunction(() => document.querySelectorAll('#caption-list .cap-row').length === 1 && document.querySelectorAll('#shot-strip .shot-card').length === 1);
  caps = await captionsNow();
  assert(caps.length === 1 && caps[0].text === '오늘 날씨 진짜 좋다', '샷을 지웠는데 묶인 자막이 남음: ' + JSON.stringify(caps));

  // 자막 파일(SRT)
  const [srtDl] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), page.click('#caption-srt')]);
  const srtFile = path.join(TMP, 'captions.srt');
  await srtDl.saveAs(srtFile);
  assert(srtDl.suggestedFilename() === 'smoothie-captions.srt' && fs.readFileSync(srtFile, 'utf8') === '1\n00:00:00,500 --> 00:00:03,000\n오늘 날씨 진짜 좋다\n', 'SRT 파일이 예상과 다름: ' + JSON.stringify([srtDl.suggestedFilename(), fs.readFileSync(srtFile, 'utf8')]));

  // 내보낸 영상에도 찍힌다: 자막이 없는 0.2초 장면과 있는 1.2초 장면의 아래쪽 띠를 견준다
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 180000 }), page.click('#scene-export')]);
  const file = path.join(TMP, 'cap-' + dl.suggestedFilename());
  await dl.saveAs(file);
  assert(magic(file) !== 'unknown', '내보낸 파일이 올바르지 않음');
  const out = await page.evaluate(async (times) => {
    const a = (await (await import('./src/lib/assets.js')).listAssets()).find((x) => x.kind === 'video');
    const v = document.createElement('video');
    v.muted = true;
    v.src = URL.createObjectURL(a.blob);
    await new Promise((res, rej) => { v.onloadeddata = res; v.onerror = () => rej(new Error('내보낸 영상을 읽지 못함')); });
    const white = [];
    for (const t of times) {
      const shown = (await import('./src/lib/util.js')).frameShown(v, t, 3000);
      await new Promise((res) => { v.onseeked = res; v.currentTime = t; });
      await shown; // seeked 직후에는 아직 옛 장면(또는 검은 화면)일 수 있다
      const W = v.videoWidth, H = v.videoHeight;
      const c = new OffscreenCanvas(W, H);
      const x = c.getContext('2d');
      x.drawImage(v, 0, 0);
      const d = x.getImageData(0, Math.floor(H * 2 / 3), W, H - Math.floor(H * 2 / 3)).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] > 205 && d[i + 1] > 205 && d[i + 2] > 205) n++;
      white.push(n);
    }
    URL.revokeObjectURL(v.src);
    return { white, meta: a.meta };
  }, [0.2, 1.2]);
  assert(out.white[1] - out.white[0] > 300 && out.meta.captions === 1, `내보낸 영상에 자막이 찍히지 않음: 흰 점 ${out.white} · ${JSON.stringify(out.meta)}`);
  // 새로 고쳐도 남도록 저장된다
  await page.waitForTimeout(400);
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('smoothie:project:v1')).captions);
  assert(saved.items.length === 1 && saved.items[0].text === '오늘 날씨 진짜 좋다' && saved.on === true && saved.pos === 'bottom', '자막이 저장되지 않음: ' + JSON.stringify(saved));
  await page.click('#caption-list .cap-row [data-act="remove"]');
  await page.waitForFunction(() => !document.querySelector('#caption-list .cap-row'));
  await resetCaptions();
  await resetShots();
});

// ── 대본
// 대본 점검용 가짜 목소리 워커: 길이는 글자 수에 따라(0.6초 + 글자당 0.08초), 높이는 목소리에 따라(여자 660Hz, 남자 330Hz) 다르게 돌려준다.
// → 누가 언제 말하는지를 섞은 소리에서 음 높이로 가려볼 수 있다. '천천히'가 든 글은 끝나지 않는다(멈추기 점검용).
const MOCK_TTS_SCRIPT = `
const bc = new BroadcastChannel('tts-mock');
let pending = null;
self.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'cached') return self.postMessage({ type: 'cached', id: m.id, cached: false });
  if (m.type === 'cancel') {
    if (pending && pending.id === m.id) { clearTimeout(pending.timer); pending = null; self.postMessage({ type: 'error', id: m.id, name: 'AbortError', message: '취소했습니다' }); }
    return;
  }
  if (m.type !== 'synth') return;
  bc.postMessage({ text: m.text, voice: m.voice, speed: m.speed });
  const sr = 44100;
  const pcm = new Float32Array(Math.round(sr * (0.6 + 0.08 * m.text.length)));
  const hz = m.voice[0] === 'F' ? 660 : 330;
  for (let i = 0; i < pcm.length; i++) pcm[i] = Math.sin((2 * Math.PI * hz * i) / sr) * 0.4;
  self.postMessage({ type: 'progress', id: m.id, done: 4, total: 8, chunk: 1, chunks: 1 });
  pending = { id: m.id, timer: setTimeout(() => { pending = null; self.postMessage({ type: 'result', id: m.id, pcm, sampleRate: sr, chunks: 1 }, [pcm.buffer]); }, m.text.includes('천천히') ? 120000 : 60) };
};`;
const CHAR_KEY = 'smoothie:characters:v1';
// 씬빌더에 올라간 것: 샷, 소리(타임라인 시각·묶인 샷 번호·읽은 목소리), 자막
const sceneNow = () => page.evaluate(async () => {
  const { state } = await import('./src/state.js');
  const { layout, anchorOf } = await import('./src/video/timeline.js');
  const { getAsset } = await import('./src/lib/assets.js');
  const r2 = (n) => Math.round(n * 100) / 100;
  const { items, total } = layout(state.shots);
  const no = (x) => (x.shot ? items.findIndex((it) => it.shot.id === x.shot) + 1 : 0);
  const tracks = [];
  for (const t of state.audio.tracks) {
    const a = await getAsset(t.asset);
    tracks.push({ at: r2((anchorOf(t, items) ?? NaN) + t.start), shot: no(t), voice: a?.meta.voice, text: a?.meta.text, secs: r2(a?.meta.duration || 0), volume: t.volume });
  }
  tracks.sort((a, b) => a.at - b.at);
  const caps = state.captions.items.map((c) => ({ text: c.text, at: r2((anchorOf(c, items) ?? NaN) + c.start), end: r2((anchorOf(c, items) ?? NaN) + c.end), shot: no(c) })).sort((a, b) => a.at - b.at);
  return { total: r2(total), shots: state.shots.map((s) => ({ kind: s.kind, secs: r2(s.duration), cam: s.cameras.join('+'), trans: s.transition })), tracks, caps };
});
const scriptStatus = (re, timeout = 60000) => page.waitForFunction((src) => new RegExp(src).test(document.querySelector('#script-status').textContent), re.source, { timeout });
// 「한 편 만들기」를 누른다. 목소리 모델을 받아도 되는지 물으면 그러라고 답한다
const makeEpisode = () => clickAsk('#script-make');

await step('자막 글꼴: 함께 실은 글꼴로 자막을 그리고, 글꼴을 못 읽어도 자막은 나온다', async () => {
  // 실은 파일이 기록해 둔 그대로인지, 라이선스 파일이 함께 있는지
  const fontFile = path.join(ROOT, 'vendor/fonts/Pretendard-ExtraBold.woff2');
  const sha = (await import('node:crypto')).createHash('sha256').update(fs.readFileSync(fontFile)).digest('hex');
  assert(sha === 'dd7c1e156f508eb962acc7a33a7a1896d1e0b71e11156fad96e731689ceb6dc3' && fs.readFileSync(path.join(ROOT, 'vendor/fonts/README.md'), 'utf8').includes(sha), '글꼴 파일이 기록해 둔 것과 다름: ' + sha);
  assert(/SIL OPEN FONT LICENSE/.test(fs.readFileSync(path.join(ROOT, 'vendor/fonts/LICENSE-Pretendard.txt'), 'utf8')), '글꼴 라이선스 파일이 없음');
  await resetShots();
  await resetCaptions();
  const setup = () => page.evaluate(async (img) => {
    const { state, touchShots, touchCaptions } = await import('./src/state.js');
    const { newShot, newCaption } = await import('./src/video/timeline.js');
    state.shots = [newShot({ srcA: img, cameras: ['static'], duration: 3 })];
    state.captions.items.length = 0;
    state.captions.items.push(newCaption('오늘도 제일 예뻐', 0, 3));
    touchShots();
    touchCaptions();
  }, imgA);
  const fontNow = () => page.evaluate(async () => {
    const cap = await import('./src/video/captions.js');
    const ok = await cap.loadCaptionFont();
    const c = new OffscreenCanvas(10, 10).getContext('2d');
    c.font = `800 60px "${cap.CAPTION_FONT_NAME}", monospace`;
    const mine = c.measureText('오늘도 제일 예뻐 Abc').width;
    c.font = '800 60px monospace';
    const other = c.measureText('오늘도 제일 예뻐 Abc').width;
    return { ok, ready: cap.captionFontReady(), check: document.fonts.check(`800 60px "${cap.CAPTION_FONT_NAME}"`), mine, other, own: cap.CAPTION_FONT_URL.startsWith(location.origin + location.pathname.replace(/[^/]*$/, '') + 'vendor/fonts/') };
  });
  await setup();
  await page.click('.tabs button[data-tab=scene]');
  let f = await fontNow();
  assert(f.ok && f.ready && f.check && f.own && Math.abs(f.mine - f.other) > 20, '함께 실은 글꼴을 읽지 못했거나 쓰지 않음: ' + JSON.stringify(f));
  let ink = await captionInk(1);
  assert(ink[2] > 300, '함께 실은 글꼴로 자막이 찍히지 않음: ' + JSON.stringify(ink));

  // 글꼴 파일을 못 읽는 경우: 오류 없이 PC의 글꼴로 그린다
  const block = (r) => r.abort();
  await page.route('**/vendor/fonts/**', block);
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => window.__smoothie?.stage);
  await setup();
  await page.click('.tabs button[data-tab=scene]');
  f = await fontNow();
  assert(!f.ok && !f.ready, '글꼴을 막았는데 읽었다고 함: ' + JSON.stringify(f));
  ink = await captionInk(1);
  assert(ink[2] > 300, '글꼴을 못 읽었을 때 자막이 나오지 않음: ' + JSON.stringify(ink));
  await page.unroute('**/vendor/fonts/**', block);
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => window.__smoothie?.stage);
  await mockTranslator();
  f = await fontNow();
  assert(f.ok && f.ready, '다시 열었는데 글꼴을 읽지 못함: ' + JSON.stringify(f));
  await resetCaptions();
  await resetShots();
  await page.click('.tabs button[data-tab=scene]'); // 새로 고친 단계는 씬빌더를 열어 두고 끝낸다
});

await step('대본: 장면 그림·캐릭터 목소리·자막을 한꺼번에 만들어 씬빌더에 올리고, 멈춘 자리에서 이어 만든다 (모의 서버·가짜 목소리)', async () => {
  // 대본 읽기 (화면 없이 볼 수 있는 부분)
  const pure = await page.evaluate(async () => {
    const s = await import('./src/lib/script.js');
    const chars = [{ id: 'c1', name: '몽이' }, { id: 'c2', name: '달이' }];
    const long = '첫 문장은 조금 길게 적어서 마흔여덟 자를 넘기려고 합니다. 둘째 문장도 이어서 적어 둡니다! 셋째?';
    const p = s.parseScript(['먼저 한마디.', '# 1. 공원 벤치에 @몽이가 앉아 있다', '@몽이: (웃으며) 오늘 날씨 좋다!', '달이: 그러게.', '// 메모는 읽지 않는다', '(쉼 1.5)', '@없는애: 나도 끼워 줘.', '참고: 이 줄은 내레이션이다.', '#', '장면: 밤하늘', '(2초 쉼)', long].join('\n'), chars);
    const brief = (l) => (l.kind === 'pause' ? ['쉼', l.seconds] : [l.who?.name || '', l.text]);
    const one = s.parseScript('@몽이: @달이야 안녕', chars).scenes[0].lines[0];
    return {
      scenes: p.scenes.map((sc) => ({ prompt: sc.prompt, row: sc.row, lines: sc.lines.map(brief) })), notes: p.notes, says: p.says, pictures: p.pictures, error: p.error,
      one: [one.who.name, one.text, one.caption],
      empty: s.parseScript('  \n// 메모만', chars).error,
      many: s.parseScript(Array.from({ length: 121 }, (_, i) => `${i}번 줄.`).join('\n'), chars).error,
      rest: s.remainingScript('# 하나\n가\n\n# 둘\n나', 3),
      noScene: s.parseScript('그냥 말.\n(쉼)\n몽이: 응.', chars).scenes.map((sc) => [sc.prompt, sc.lines.map(brief)]),
    };
  });
  assert(JSON.stringify(pure.scenes[0]) === JSON.stringify({ prompt: '공원 벤치에 @몽이가 앉아 있다', row: 0, lines: [['', '먼저 한마디.'], ['몽이', '오늘 날씨 좋다!'], ['달이', '그러게.'], ['쉼', 1.5], ['', '나도 끼워 줘.'], ['', '참고: 이 줄은 내레이션이다.']] }), '첫 장면을 읽은 결과가 예상과 다름: ' + JSON.stringify(pure.scenes[0]));
  assert(JSON.stringify(pure.scenes[1]) === JSON.stringify({ prompt: '밤하늘', row: 9, lines: [['쉼', 2], ['', '첫 문장은 조금 길게 적어서 마흔여덟 자를 넘기려고 합니다.'], ['', '둘째 문장도 이어서 적어 둡니다! 셋째?']] }), '둘째 장면(긴 줄 나누기 포함)을 읽은 결과가 예상과 다름: ' + JSON.stringify(pure.scenes[1]));
  assert(pure.scenes.length === 2 && pure.says === 7 && pure.pictures === 2 && pure.error === '' && pure.notes.length === 3 && /없는애/.test(pure.notes.join()) && /9번째 줄/.test(pure.notes.join()), '대본을 읽고 알려 주는 말이 예상과 다름: ' + JSON.stringify([pure.says, pure.pictures, pure.error, pure.notes]));
  assert(pure.one.join('|') === '몽이|@달이야 안녕|달이야 안녕' && /대본을 적어 주세요/.test(pure.empty) && /121줄/.test(pure.many) && pure.rest === '# 둘\n나', '대본 읽기의 나머지 규칙이 예상과 다름: ' + JSON.stringify([pure.one, pure.empty, pure.many, pure.rest]));
  assert(JSON.stringify(pure.noScene) === '[[null,[["","그냥 말."],["쉼",1],["몽이","응."]]]]', '장면 줄 없는 대본을 읽은 결과가 예상과 다름: ' + JSON.stringify(pure.noScene));

  // 가짜 목소리 워커와 모의 그림 서버를 끼우고 새로 연다. 캐릭터·엔진·화면비는 끝나면 되돌린다
  const png = Buffer.from(await page.evaluate(async () => {
    const c = new OffscreenCanvas(360, 640);
    const x = c.getContext('2d');
    x.fillStyle = '#285078'; x.fillRect(0, 0, 360, 640);
    x.fillStyle = '#e0a040'; x.fillRect(100, 220, 160, 200);
    return Array.from(new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer()));
  }));
  const box = { urls: [], failAt: 0, delay: 0, answered: [] };
  const scriptCloud = async (route) => {
    box.urls.push(route.request().url());
    const cors = { 'access-control-allow-origin': '*' };
    if (box.delay) await new Promise((r) => setTimeout(r, box.delay)); // 그림이 오래 걸리는 서버 흉내
    box.answered.push(Date.now());
    if (box.urls.length === box.failAt) return route.fulfill({ status: 400, headers: { ...cors, 'content-type': 'application/json' }, body: '{"error":"bad"}' });
    return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'image/png' }, body: png });
  };
  const promptOf = (u) => decodeURIComponent(new URL(u).pathname).replace(/^\/prompt\//, '');
  const before = await page.evaluate(async (key) => {
    const { state } = await import('./src/state.js');
    return { chars: localStorage.getItem(key), engine: state.engine, aspect: state.output.aspect };
  }, CHAR_KEY);
  await page.route(CLOUD_URL, scriptCloud);
  await page.route(TTS_WORKER, (r) => r.fulfill({ contentType: 'text/javascript', headers: ISOLATION_HEADERS, body: MOCK_TTS_SCRIPT }));
  await page.evaluate((key) => { localStorage.removeItem(key); localStorage.removeItem('smoothie:script:v1'); }, CHAR_KEY);
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => window.__smoothie?.state);
  await mockTranslator();
  await resetAudio();
  await resetCaptions();
  await resetShots();
  await page.evaluate(async () => {
    const { saveCharacter } = await import('./src/lib/characters.js');
    await saveCharacter({ name: '몽이', desc: '주황색 아기 여우', descEn: 'an orange baby fox', voice: 'M2' });
    await saveCharacter({ name: '달이', desc: '검은 고양이', descEn: 'a black cat' }); // 목소리를 정하지 않은 캐릭터
    const { state, saveState } = await import('./src/state.js');
    state.engine = 'cloud';
    saveState();
    window.__ttsJobs = [];
    window.__ttsBc = new BroadcastChannel('tts-mock');
    window.__ttsBc.onmessage = (e) => window.__ttsJobs.push({ ...e.data, at: Date.now() });
  });
  const jobs = () => page.evaluate(() => window.__ttsJobs.splice(0));

  // 대본 탭: 비어 있을 때의 안내 → 예시 넣기 → 내 대본
  await page.click('.tabs button[data-tab=script]');
  await page.waitForSelector('#script-outline .empty');
  await page.click('#script-example-empty');
  await page.waitForFunction(() => document.querySelectorAll('#script-outline .script-scene').length === 2);
  const example = await page.inputValue('#script-text');
  assert(example.includes('@몽이:') && example.includes('@달이:') && example.startsWith('# '), '예시 대본이 보관함의 캐릭터로 쓰이지 않음: ' + example.slice(0, 80));
  await page.selectOption('#script-aspect', '9:16');
  await page.fill('#script-text', ['# 공원 벤치에 @몽이와 @달이가 앉아 있다', '@몽이: 오늘 날씨 좋다!', '@달이: 그러게.', '(쉼 0.5)', '둘은 가게로 갔어요.', '', '# 가게 앞에서 @몽이가 웃는다', '@몽이: 딸기 맛이 최고야.'].join('\n'));
  await page.waitForFunction(() => /장면 2개 · 말 4줄/.test(document.querySelector('#script-summary').textContent));
  const preview = await page.evaluate(() => [...document.querySelectorAll('#script-outline .script-line:not(.script-pause)')].map((l) => `${l.dataset.who || '내레이션'}/${l.dataset.voice}`));
  assert(preview.join() === '몽이/M2,달이/F2,내레이션/F1,몽이/M2', '미리 읽어 보기의 목소리가 예상과 다름: ' + preview);

  // 한 편 만들기: 장면 그림과 목소리를 동시에 만들고 → 샷·소리·자막을 장면 순서대로 한꺼번에 올린다
  box.delay = 1500; // 그림 한 장에 1.5초 걸리는 서버: 목소리는 그림을 기다리지 않고 먼저 만들어져야 한다
  const asked = await makeEpisode();
  assert(/약 400MB/.test(asked), '목소리 모델을 받기 전에 묻지 않음: ' + asked);
  await scriptStatus(/한 편을 씬빌더에 올렸습니다 — 장면 2개/);
  assert(box.urls.length === 2, `그림을 그린 횟수가 예상과 다름: ${box.urls.length}`);
  const u = new URL(box.urls[0]);
  assert(u.searchParams.get('width') === '720' && u.searchParams.get('height') === '1280', '장면 그림이 고른 화면비(9:16)로 요청되지 않음: ' + u.search);
  assert(promptOf(box.urls[0]).includes('an orange baby fox') && promptOf(box.urls[0]).includes('a black cat') && promptOf(box.urls[1]).includes('an orange baby fox') && !promptOf(box.urls[1]).includes('a black cat'), '장면 그림에 그 장면의 캐릭터 생김새가 들어가지 않음: ' + promptOf(box.urls[0]) + ' / ' + promptOf(box.urls[1]));
  let got = await jobs();
  box.delay = 0;
  // 겹쳐 만들기: 둘째 장면의 목소리가 둘째 그림이 돌아오기 전에 이미 시작됐다(예전에는 그림이 끝난 뒤에야 시작)
  const secondVoice = got.find((j) => j.text === '딸기 맛이 최고야.')?.at;
  assert(secondVoice && secondVoice < box.answered[1], `그림과 목소리를 겹쳐 만들지 않음: 둘째 장면 목소리 ${secondVoice} · 둘째 그림 끝 ${box.answered[1]}`);
  assert(got.map((j) => `${j.voice}@${j.speed}:${j.text}`).join(' | ') === 'M2@1.05:오늘 날씨 좋다! | F2@1.05:그러게. | F1@1.05:둘은 가게로 갔어요. | M2@1.05:딸기 맛이 최고야.', '목소리를 만든 순서·목소리가 예상과 다름: ' + JSON.stringify(got));
  let now = await sceneNow();
  assert(JSON.stringify(now.shots) === JSON.stringify([{ kind: 'image', secs: 5.82, cam: 'dolly-in', trans: 'cut' }, { kind: 'image', secs: 2.5, cam: 'pan-right', trans: 'cut' }]) && now.total === 8.32, '올라간 샷이 예상과 다름: ' + JSON.stringify(now.shots));
  assert(now.tracks.map((t) => `${t.at}/${t.shot}/${t.voice}/${t.secs}`).join(' ') === '0.3/1/M2/1.32 1.97/1/F2/0.92 3.74/1/F1/1.48 6.12/2/M2/1.4' && now.tracks.every((t) => t.volume === 1), '목소리가 얹힌 자리가 예상과 다름: ' + JSON.stringify(now.tracks));
  assert(now.caps.map((c) => `${c.at}-${c.end}/${c.shot}/${c.text}`).join(' ') === '0.3-1.62/1/오늘 날씨 좋다! 1.97-2.89/1/그러게. 3.74-5.22/1/둘은 가게로 갔어요. 6.12-7.52/2/딸기 맛이 최고야.', '자막이 깔린 자리가 예상과 다름: ' + JSON.stringify(now.caps));
  // 섞은 소리: 남자 목소리(330Hz)와 여자 목소리(660Hz)가 제자리에 있고, 줄 사이는 조용하다
  let mix = await tones('mix', [[330, 0.5, 1.5], [660, 0.5, 1.5], [660, 2.1, 2.8], [330, 2.1, 2.8], [660, 3.9, 5.1], [330, 6.3, 7.4], [330, 1.7, 1.9], [660, 1.7, 1.9]]);
  assert(mix.levels[0] > 0.2 && mix.levels[1] < 0.02 && mix.levels[2] > 0.2 && mix.levels[3] < 0.02 && mix.levels[4] > 0.2 && mix.levels[5] > 0.2 && mix.levels[6] < 0.03 && mix.levels[7] < 0.03, '섞은 소리에서 목소리의 자리가 예상과 다름: ' + mix.levels);
  // 「씬빌더에서 보기」 → 씬빌더가 열리고 미리보기에 자막이 보인다
  await page.click('#script-open-scene');
  await page.waitForFunction(() => window.__smoothie.stage.mode === 'scene' && document.querySelectorAll('#shot-strip .shot-card').length === 2 && document.querySelectorAll('#caption-list .cap-row').length === 4 && document.querySelectorAll('#audio-list .audio-row').length === 4);
  await page.evaluate(() => window.__smoothie.stage.refresh());
  assert((await captionInk(1))[2] > 100, '대본으로 깐 자막이 미리보기에 보이지 않음');
  // 장면의 순서를 바꾸면 그 장면의 목소리와 자막이 함께 따라간다
  await page.click('#shot-strip .shot-card:nth-child(2) .shot-btns button[aria-label="앞으로 이동"]');
  await page.waitForFunction(() => document.querySelector('#caption-list .cap-row [data-field="text"]').value === '딸기 맛이 최고야.');
  now = await sceneNow();
  assert(now.tracks.map((t) => `${t.at}/${t.shot}/${t.voice}`).join(' ') === '0.3/1/M2 2.8/2/M2 4.47/2/F2 6.24/2/F1' && now.caps.map((c) => `${c.at}/${c.text}`).join(' ') === '0.3/딸기 맛이 최고야. 2.8/오늘 날씨 좋다! 4.47/그러게. 6.24/둘은 가게로 갔어요.', '샷을 옮겼는데 목소리·자막이 따라가지 않음: ' + JSON.stringify([now.tracks, now.caps]));
  mix = await tones('mix', [[660, 4.6, 5.3], [660, 2.1, 2.7], [330, 3, 4]]);
  assert(mix.levels[0] > 0.2 && mix.levels[1] < 0.02 && mix.levels[2] > 0.2, '샷을 옮긴 뒤 섞은 소리가 예상과 다름: ' + mix.levels);
  // 장면을 지우면 그 장면의 목소리와 자막도 함께 지워진다
  await page.click('#shot-strip .shot-card:nth-child(1) .shot-btns button[aria-label="삭제"]');
  await page.waitForFunction(() => document.querySelectorAll('#caption-list .cap-row').length === 3 && document.querySelectorAll('#audio-list .audio-row').length === 3);
  now = await sceneNow();
  assert(now.shots.length === 1 && now.total === 5.82 && now.tracks.length === 3 && now.tracks.every((t) => t.shot === 1), '샷을 지웠는데 묶인 목소리가 남음: ' + JSON.stringify(now));

  // 만들다 멈추면: 끝난 장면은 남기고, 대본 칸에는 남은 부분만 남긴다 → 다시 누르면 이어서 만든다
  await page.click('.tabs button[data-tab=script]');
  await page.fill('#script-text', ['# 첫 장면 바다', '바다가 보여요.', '', '# 둘째 장면 산', '산이 보여요.'].join('\n'));
  await page.waitForFunction(() => /장면 2개 · 말 2줄/.test(document.querySelector('#script-summary').textContent));
  box.failAt = box.urls.length + 2; // 둘째 장면의 그림에서 서버가 오류를 낸다
  await makeEpisode();
  await scriptStatus(/만들다 멈췄습니다: 무료 서버 오류 \(400\).*앞의 장면 1개는 씬빌더에 올려 두었고/);
  assert((await page.inputValue('#script-text')) === '# 둘째 장면 산\n산이 보여요.' && (await sceneNow()).shots.length === 2 && !(await page.isHidden('#script-open-scene')) && !(await page.isHidden('#script-make')), '멈춘 뒤 남은 대본·올라간 샷이 예상과 다름: ' + JSON.stringify(await page.inputValue('#script-text')));
  box.failAt = 0;
  await makeEpisode();
  await scriptStatus(/한 편을 씬빌더에 올렸습니다 — 장면 1개/);
  now = await sceneNow();
  assert(now.shots.length === 3 && now.tracks.length === 5 && now.caps.at(-1).text === '산이 보여요.' && now.caps.at(-1).shot === 3, '이어서 만든 장면이 예상과 다름: ' + JSON.stringify(now));
  await jobs();
  // 멈추기: 목소리를 만드는 도중에 멈추면 그 장면은 넣지 않는다
  await page.fill('#script-text', '# 셋째 장면 들판\n천천히 읽는 줄.');
  await page.waitForFunction(() => /장면 1개 · 말 1줄/.test(document.querySelector('#script-summary').textContent));
  await makeEpisode();
  await scriptStatus(/목소리 1\/1/);
  // 그림과 목소리를 함께 만드니, 그림이 끝나면 '목소리 만드는 중'으로 바뀐다
  await page.waitForFunction(() => document.querySelector('#script-outline .script-scene')?.dataset.state === 'voice');
  assert(await page.isHidden('#script-make'), '만드는 동안의 화면이 예상과 다름');
  await page.click('#script-cancel');
  await scriptStatus(/^멈췄습니다\.$/);
  assert((await sceneNow()).shots.length === 3 && (await page.inputValue('#script-text')) === '# 셋째 장면 들판\n천천히 읽는 줄.', '멈췄는데 반쪽짜리 장면이 올라갔거나 대본이 바뀜');
  await jobs(); // 멈춘 줄도 가짜 워커에는 한 번 갔다 — 다음 확인 전에 비운다

  // 장면 줄이 없는 대본: 씬빌더의 샷 위에 얹는다. 샷이 없으면 만들지 않고 알려 준다
  await resetShots();
  await page.waitForTimeout(100);
  assert((await sceneNow()).tracks.length === 0 && (await sceneNow()).caps.length === 0, '샷을 모두 지웠는데 샷에 묶인 목소리·자막이 남음');
  await page.fill('#script-text', '첫 줄.\n(쉼 1)\n몽이: 둘째 줄.');
  await page.waitForFunction(() => /장면 줄 없음/.test(document.querySelector('#script-summary').textContent) && !document.querySelector('#script-start-row').hidden);
  await page.click('#script-make');
  await scriptStatus(/장면 줄\(# 으로 시작하는 줄\)이 없는 대본은/);
  assert((await jobs()).length === 0, '샷이 없는데 목소리를 만들기 시작함');
  await page.evaluate(async (img) => {
    const { state, touchShots } = await import('./src/state.js');
    const { newShot } = await import('./src/video/timeline.js');
    state.shots = [newShot({ srcA: img, cameras: ['static'], duration: 5 })];
    touchShots();
  }, imgA);
  await setField('#script-start', 1);
  await makeEpisode();
  await scriptStatus(/말 2줄을 씬빌더의 샷 위에 얹었습니다/);
  now = await sceneNow();
  assert(now.shots.length === 1 && now.tracks.map((t) => `${t.at}/${t.shot}/${t.voice}`).join(' ') === '1/0/F1 3.27/0/M2' && now.caps.map((c) => `${c.at}-${c.end}/${c.shot}/${c.text}`).join(' ') === '1-1.92/0/첫 줄. 3.27-4.27/0/둘째 줄.', '장면 줄 없는 대본을 얹은 자리가 예상과 다름: ' + JSON.stringify(now));

  // 캐릭터 탭: 목소리를 고르고 들어 본다. 고른 목소리가 저장되고 카드에 보인다
  await page.click('.tabs button[data-tab=character]');
  await page.click('#char-list .char-card[data-name="몽이"] [data-act="edit"]');
  assert((await page.inputValue('#char-voice')) === 'M2', '저장해 둔 목소리가 고치기 화면에 보이지 않음');
  await page.selectOption('#char-voice', 'F4');
  await page.selectOption('#char-speed', '1.25');
  await jobs();
  await clickAsk('#char-voice-test');
  await page.waitForFunction(() => /여자 4/.test(document.querySelector('#char-voice-status').textContent));
  got = await jobs();
  assert(got.length === 1 && got[0].voice === 'F4' && got[0].speed === 1.25 && got[0].text === '안녕, 나는 몽이! 만나서 반가워.', '들어 보기가 고른 목소리로 만들지 않음: ' + JSON.stringify(got));
  await page.click('#char-save');
  await waitToast(/캐릭터 「몽이」을\(를\) 저장했습니다/);
  const voices = await page.evaluate(async () => {
    const { listCharacters, voiceOf } = await import('./src/lib/characters.js');
    return { saved: listCharacters().map((c) => [c.name, c.voice, c.speed, voiceOf(c).voice, voiceOf(c).auto]), cards: [...document.querySelectorAll('#char-list .char-card .char-voice')].map((p) => p.textContent) };
  });
  assert(JSON.stringify(voices.saved) === '[["몽이","F4",1.25,"F4",false],["달이","",0,"F2",true]]' && voices.cards.join('|') === '🔊 여자 4|🔊 여자 2 (자동)', '캐릭터 목소리가 저장되지 않거나 카드에 보이지 않음: ' + JSON.stringify(voices));

  // 뒷정리: 가짜 워커·모의 서버를 빼고, 캐릭터·엔진·화면비를 되돌린 뒤 새로 연다
  await resetAudio();
  await resetCaptions();
  await resetShots();
  await page.unroute(TTS_WORKER);
  await page.unroute(CLOUD_URL, scriptCloud);
  await page.evaluate(async ({ before, key }) => {
    const { state, touchOutput } = await import('./src/state.js');
    state.engine = before.engine;
    state.output.aspect = before.aspect;
    touchOutput();
    window.__ttsBc?.close();
    await new Promise((r) => setTimeout(r, 400)); // 저장이 끝난 뒤에 캐릭터를 되돌린다
    if (before.chars == null) localStorage.removeItem(key); else localStorage.setItem(key, before.chars);
    localStorage.removeItem('smoothie:script:v1');
  }, { before, key: CHAR_KEY });
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => window.__smoothie?.state);
  await mockTranslator();
  await page.click('.tabs button[data-tab=scene]');
  await page.waitForFunction(() => window.__smoothie.stage.mode === 'scene');
});

await step('대본: 다음 장면의 설명은 앞 장면을 그리는 동안 미리 영어로 옮겨 두고, 보내는 프롬프트는 그대로다 (모의 번역기·모의 서버)', async () => {
  await resetShots();
  await resetCaptions();
  await resetAudio();
  const body = Buffer.from(await page.evaluate(async () => {
    const c = new OffscreenCanvas(320, 180);
    const x = c.getContext('2d');
    x.fillStyle = '#3a6040'; x.fillRect(0, 0, 320, 180);
    return Array.from(new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer()));
  }));
  const asked = [];
  const route = async (r) => {
    const t0 = Date.now();
    await new Promise((ok) => setTimeout(ok, 900)); // 그림 한 장에 0.9초 걸리는 서버
    asked.push({ prompt: decodeURIComponent(new URL(r.request().url()).pathname).replace(/^\/prompt\//, ''), t0, t1: Date.now() });
    return r.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': 'image/png' }, body });
  };
  await page.route(CLOUD_URL, route);
  const TR = { '보름달 아래 바닷가 등대': 'A lighthouse on the beach under a full moon', '새벽 안개 속 기차역 승강장': 'A train platform in the dawn fog', '해 질 녘 갈대밭을 걷는 고양이': 'A cat walking through reeds at sunset' };
  await setTranslations(TR);
  const engineBefore = await page.evaluate(async () => {
    const { state } = await import('./src/state.js');
    const e = state.engine;
    state.engine = 'cloud';
    window.__translateDelay = 600; // 번역 한 번에 0.6초
    window.__translateLog = [];
    return e;
  });
  await page.click('.tabs button[data-tab=script]');
  await page.selectOption('#script-style', 'watercolor');
  await page.fill('#script-text', Object.keys(TR).map((k) => `# ${k}\n(쉼 1)`).join('\n\n'));
  await page.waitForFunction(() => /장면 3개/.test(document.querySelector('#script-summary').textContent));
  await page.click('#script-make'); // 말이 없으니 목소리 모델을 묻지 않는다
  await scriptStatus(/한 편을 씬빌더에 올렸습니다 — 장면 3개/);
  const log = await page.evaluate(() => window.__translateLog.splice(0));
  assert(log.length === 3 && log.map((t) => t.text).join('|') === Object.keys(TR).join('|'), '장면 설명을 차례로 한 번씩 옮기지 않음: ' + JSON.stringify(log.map((t) => t.text)));
  assert(asked.length === 3, '그림을 그린 횟수가 3이 아님: ' + asked.length);
  // 둘째·셋째 장면은 앞 장면의 그림이 끝나기 전에 이미 옮기기 시작한다(예전에는 앞 그림이 끝난 뒤에 옮겼다)
  assert(log[1].t0 < asked[0].t1 && log[2].t0 < asked[1].t1, '다음 장면의 번역을 앞 장면을 그리는 동안 하지 않음: ' + JSON.stringify({ log: log.map((t) => [t.t0, t.t1]), pics: asked.map((a) => [a.t0, a.t1]) }));
  // 보낸 프롬프트는 미리 옮기지 않고 바로 그릴 때와 같다(번역 + 그림체)
  const direct = await page.evaluate(async (texts) => {
    const { prepareImagePrompt } = await import('./src/ui/image-tab.js');
    return Promise.all(texts.map(async (t) => (await prepareImagePrompt({ prompt: t, styleId: 'watercolor' })).fullPrompt));
  }, Object.keys(TR));
  assert(asked.map((a) => a.prompt).join('|') === direct.join('|') && Object.values(TR).every((en, i) => asked[i].prompt.startsWith(en + ', ')), '미리 옮겨 보낸 프롬프트가 바로 그릴 때와 다름: ' + JSON.stringify({ sent: asked.map((a) => a.prompt), direct }));
  // 미리 해 둔 준비가 다른 프롬프트의 것이면 쓰지 않고 그 자리에서 다시 옮긴다
  await page.evaluate(async () => {
    const { generateImage, prepareImagePrompt } = await import('./src/ui/image-tab.js');
    await generateImage({ prompt: '보름달 아래 바닷가 등대', styleId: 'none', prepared: prepareImagePrompt({ prompt: '새벽 안개 속 기차역 승강장', styleId: 'none' }) });
  });
  assert(asked.length === 4 && asked[3].prompt === TR['보름달 아래 바닷가 등대'], '다른 프롬프트의 준비를 그대로 씀: ' + asked[3]?.prompt);
  // 뒷정리
  await page.unroute(CLOUD_URL, route);
  await page.selectOption('#script-style', 'none');
  await page.fill('#script-text', '');
  await page.evaluate(async (e) => {
    const { state, saveState } = await import('./src/state.js');
    state.engine = e;
    saveState();
    window.__translateDelay = 0;
    window.__translateLog = undefined;
    window.__translate = undefined;
    localStorage.removeItem('smoothie:script:v1');
  }, engineBefore);
  await resetShots();
  await resetCaptions();
  await resetAudio();
  await page.click('.tabs button[data-tab=scene]');
});

await step('씬빌더: 장면 그림만 다시 그려도 그 샷의 길이·카메라·자막은 그대로 남는다 (모의 서버)', async () => {
  await resetShots();
  await resetCaptions();
  const pic = (color) => page.evaluate(async (color) => {
    const c = new OffscreenCanvas(320, 180);
    const x = c.getContext('2d');
    x.fillStyle = color; x.fillRect(0, 0, 320, 180);
    return Array.from(new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer()));
  }, color);
  const box = { urls: [], fail: false, body: Buffer.from(await pic('#205080')) };
  const route = (r) => {
    box.urls.push(decodeURIComponent(new URL(r.request().url()).pathname).replace(/^\/prompt\//, ''));
    const cors = { 'access-control-allow-origin': '*' };
    if (box.fail) return r.fulfill({ status: 400, headers: { ...cors, 'content-type': 'application/json' }, body: '{"error":"bad"}' });
    return r.fulfill({ status: 200, headers: { ...cors, 'content-type': 'image/png' }, body: box.body });
  };
  await page.route(CLOUD_URL, route);
  const engineBefore = await page.evaluate(async () => { const { state } = await import('./src/state.js'); const e = state.engine; state.engine = 'cloud'; return e; });
  // 프롬프트로 만든 그림 샷(자막이 묶여 있다)과 올린 사진 샷을 하나씩 둔다
  const first = await page.evaluate(async (uploaded) => {
    const { state, touchShots, touchCaptions } = await import('./src/state.js');
    const { newShot, newCaption } = await import('./src/video/timeline.js');
    const { generateImage } = await import('./src/ui/image-tab.js');
    const image = await generateImage({ prompt: 'sunset over the sea', styleId: 'watercolor', sizeId: '16:9' });
    const shot = newShot({ srcA: image.id, cameras: ['orbit-left'], duration: 3.5 });
    state.shots = [shot, newShot({ srcA: uploaded, cameras: ['static'], duration: 2 })];
    state.captions.items.push(newCaption('바다가 보인다', 0.4, 2, { shot: shot.id }));
    touchShots();
    touchCaptions();
    return { shot: shot.id, asset: image.id };
  }, imgA);
  await page.click('.tabs button[data-tab=scene]');
  await page.waitForFunction(() => document.querySelectorAll('#shot-strip .shot-card').length === 2 && document.querySelector('#shot-strip .shot-card:nth-child(1) [data-act="redraw"]'));
  assert((await page.locator('#shot-strip .shot-card:nth-child(2) [data-act="redraw"]').count()) === 0, '올린 사진 샷에도 「다시 그리기」가 나옴');
  await page.click('#shot-strip .shot-card:nth-child(1) [data-act="redraw"]');
  await page.waitForSelector('#shot-strip .shot-redraw textarea');
  assert((await page.inputValue('#shot-strip .shot-redraw textarea')) === 'sunset over the sea', '다시 그리기 칸에 그 그림의 설명이 들어 있지 않음');

  // 실패하면 샷은 그대로이고 칸이 열린 채 까닭을 알려 준다
  box.fail = true;
  box.urls.length = 0;
  await page.click('#shot-strip [data-act="redraw-go"]');
  await page.waitForFunction(() => /그리지 못했습니다/.test(document.querySelector('#shot-strip .shot-redraw .hint')?.textContent || ''), null, { timeout: 30000 });
  let now = await page.evaluate(async () => { const { state } = await import('./src/state.js'); return state.shots.map((x) => [x.id, x.srcA, x.duration, x.cameras.join()]); });
  assert(now[0][0] === first.shot && now[0][1] === first.asset && !(await page.isDisabled('#shot-strip [data-act="redraw-go"]')), '그리지 못했는데 샷이 바뀌었거나 다시 누를 수 없음');

  // 설명을 고쳐 다시 그리면 그림만 바뀐다
  box.fail = false;
  box.body = Buffer.from(await pic('#f0f0f0'));
  box.urls.length = 0;
  await page.fill('#shot-strip .shot-redraw textarea', 'snowy mountain at dawn');
  await page.click('#shot-strip [data-act="redraw-go"]');
  await waitToast(/장면 그림을 바꿨습니다/, 30000);
  await page.waitForFunction(() => !document.querySelector('#shot-strip .shot-redraw'));
  now = await page.evaluate(async () => {
    const { state } = await import('./src/state.js');
    const { getAsset } = await import('./src/lib/assets.js');
    const a = await getAsset(state.shots[0].srcA);
    return { shots: state.shots.map((x) => [x.id, x.srcA, x.duration, x.cameras.join()]), meta: a.meta, caps: state.captions.items.map((c) => [c.text, c.shot, c.start, c.end]) };
  });
  assert(now.shots.length === 2 && now.shots[0][0] === first.shot && now.shots[0][1] !== first.asset && now.shots[0][2] === 3.5 && now.shots[0][3] === 'orbit-left', '다시 그린 뒤 샷이 예상과 다름: ' + JSON.stringify(now.shots));
  assert(now.meta.prompt === 'snowy mountain at dawn' && now.meta.style === 'watercolor' && /^snowy mountain at dawn, watercolor/.test(box.urls.at(-1)), '고친 설명·같은 그림체로 그리지 않음: ' + JSON.stringify([now.meta, box.urls]));
  assert(JSON.stringify(now.caps) === JSON.stringify([['바다가 보인다', first.shot, 0.4, 2]]), '다시 그렸더니 샷에 묶인 자막이 바뀜: ' + JSON.stringify(now.caps));
  // 미리보기에도 새 그림(밝은 색)이 나온다
  await page.evaluate(() => { const st = window.__smoothie.stage; st.pause(); st.seek(1); });
  await page.waitForFunction(() => {
    const c = document.querySelector('#tab-scene canvas') || window.__smoothie.stage.canvas;
    const t = document.createElement('canvas'); t.width = 8; t.height = 8;
    const x = t.getContext('2d'); x.drawImage(c, 0, 0, 8, 8);
    const d = x.getImageData(4, 1, 1, 1).data;
    return d[0] > 180 && d[1] > 180 && d[2] > 180;
  }, null, { timeout: 30000 });

  await page.unroute(CLOUD_URL, route);
  await page.evaluate(async (e) => { const { state, saveState } = await import('./src/state.js'); state.engine = e; saveState(); }, engineBefore);
  await page.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove()));
  await resetCaptions();
  await resetShots();
});

// 그리는 횟수 칸은 접혀 있는 「고급 설정」 안에 있어서, 펼치지 않고 값만 넣는다
const setSteps = (n) => page.evaluate((n) => { document.querySelector('#ai-steps').value = n; }, n);
const aiReady = async () => {
  mock.state.models = true;
  await page.click('.tabs button[data-tab=ai]');
  await page.click('#ai-connect');
  await page.waitForFunction(() => document.querySelectorAll('#ai-models li.ok').length === 3);
  await page.click('#ai-mode [data-id="wan"]');
  await page.evaluate((id) => window.__smoothie.bus.emit('ai:start', id), imgA);
  await page.waitForFunction(() => !document.querySelector('#ai-start img').hidden);
};

await step('AI 영상: 초안으로 먼저 보고, 마음에 드는 것만 본편으로 다시 만든다', async () => {
  await aiReady();
  await page.fill('#ai-prompt', '소녀가 손을 흔든다');
  await page.click('#ai-size [data-id="port"]');
  await page.click('#ai-length [data-id="97"]');
  await setSteps(24);
  await page.fill('#ai-seed', '777');
  await page.check('#ai-draft');
  // 이미 작은 크기를 골랐으면 더 줄이지 않고 횟수만 줄인다고 알린다 (448×256까지 줄이면 실제 모델에서 그림이 뭉개졌다)
  await page.click('#ai-size [data-id="land-s"]');
  assert(/고른 크기\(832×480\)가 이미 작아서/.test(await aiText('#ai-draft-hint')), '작은 크기의 초안 안내가 예상과 다름: ' + (await aiText('#ai-draft-hint')));
  await page.click('#ai-size [data-id="port"]');
  assert((await aiText('#ai-draft-hint')).includes('작게(480×832)'), '초안 크기를 알려 주지 않음: ' + (await aiText('#ai-draft-hint')));
  assert(await page.locator('#ai-parts button').evaluateAll((bs) => bs.every((b) => b.disabled)), '초안일 때 길게 만들기를 막지 않음');
  await page.click('#ai-go');
  await waitText('#ai-status', /초안 완료!/, 30000);
  const lat = nodeOf(lastJob(), 'Wan22ImageToVideoLatent').inputs;
  const ks = nodeOf(lastJob(), 'KSampler').inputs;
  assert(lat.width === 480 && lat.height === 832 && lat.length === 97 && ks.steps === 12 && ks.seed === 777, '초안의 크기·횟수가 예상과 다름: ' + JSON.stringify({ lat, steps: ks.steps, seed: ks.seed }));
  const small = pngSize(mock.state.uploads.at(-1).bytes);
  assert(small.w === 480 && small.h === 832, `시작 이미지를 초안 크기에 맞추지 않음: ${small.w}×${small.h}`);
  const d = await newestAsset('video');
  assert(d.meta.draft?.size === 'port' && d.meta.draft.steps === 24 && d.meta.frames === 97 && d.meta.steps === 12 && d.meta.seed === 777 && d.meta.startFrom === imgA, '초안 기록이 예상과 다름: ' + JSON.stringify(d.meta));
  const dcard = `#ai-results .card[data-id="${d.id}"]`;
  assert((await page.locator(`${dcard} [data-act="final"]`).count()) === 1 && (await page.locator(`${dcard} [data-act="continue"]`).count()) === 0, '초안 카드의 단추가 예상과 다름');
  assert((await page.locator(`${dcard} .card-title`).textContent()).startsWith('AI 영상(초안)'), '초안이라고 적히지 않음');
  // 화면 값을 다른 것으로 바꿔 놓아도, 「본편 만들기」는 초안의 프롬프트·시드·시작 그림과 처음 골랐던 크기로 만든다
  await page.fill('#ai-prompt', '다른 장면');
  await page.click('#ai-size [data-id="land-s"]');
  await page.click('#ai-length [data-id="49"]');
  await page.fill('#ai-seed', '1');
  await page.click('#ai-start-clear');
  const jobs = mock.state.prompts.length;
  await page.click(`${dcard} [data-act="final"]`);
  await waitText('#ai-status', /^완료! 갤러리에 저장했습니다/, 30000);
  assert(mock.state.prompts.length === jobs + 1, '본편은 한 번만 만들어야 함');
  const lat2 = nodeOf(lastJob(), 'Wan22ImageToVideoLatent').inputs;
  const ks2 = nodeOf(lastJob(), 'KSampler').inputs;
  assert(lat2.width === 704 && lat2.height === 1280 && lat2.length === 97 && ks2.steps === 24 && ks2.seed === 777, '본편의 크기·횟수·시드가 예상과 다름: ' + JSON.stringify({ lat2, steps: ks2.steps, seed: ks2.seed }));
  assert(lastJob()[ks2.positive[0]].inputs.text === 'A small boat on the sea at sunset' && (await page.inputValue('#ai-prompt')) === '소녀가 손을 흔든다', '본편이 초안의 프롬프트를 쓰지 않음: ' + (await page.inputValue('#ai-prompt')));
  const big = pngSize(mock.state.uploads.at(-1).bytes);
  assert(big.w === 704 && big.h === 1280 && mock.state.uploads.at(-1).name === `smoothie-${imgA}.png`, `본편이 초안의 시작 그림을 본편 크기로 보내지 않음: ${mock.state.uploads.at(-1).name} ${big.w}×${big.h}`);
  const f = await newestAsset('video');
  assert(f.meta.finalOf === d.id && !f.meta.draft && f.meta.seed === 777, '본편 기록이 예상과 다름: ' + JSON.stringify(f.meta));
  assert((await page.locator(`#ai-results .card[data-id="${f.id}"] [data-act="continue"]`).count()) === 1, '본편 카드에 이어 만들기가 없음');
  assert(await page.isChecked('#ai-draft'), '본편을 만든 뒤 초안 설정이 바뀜');
  await page.uncheck('#ai-draft');
  assert(await page.locator('#ai-parts button').evaluateAll((bs) => bs.every((b) => !b.disabled)), '초안을 끄면 길게 만들기를 다시 쓸 수 있어야 함');
});

await step('AI 영상: 길게 만들기는 끝 장면에서 이어 만들어 씬빌더에 차례로 넣는다', async () => {
  await resetShots();
  await aiReady();
  await setTranslations({ '소녀가 걷는다': 'A girl walks', '소녀가 멈춰서 하늘을 본다': 'The girl stops and looks at the sky' });
  await page.fill('#ai-prompt', '소녀가 걷는다\n소녀가 멈춰서 하늘을 본다');
  await page.click('#ai-size [data-id="land-s"]');
  await page.click('#ai-length [data-id="49"]');
  await setSteps(20);
  await page.fill('#ai-seed', '500');
  await page.click('#ai-parts [data-id="3"]');
  assert((await aiText('#ai-parts-hint')).includes('약 6초'), '전체 길이를 알려 주지 않음: ' + (await aiText('#ai-parts-hint')));
  const jobs = mock.state.prompts.length;
  const ups = mock.state.uploads.length;
  await page.click('#ai-go');
  await waitText('#ai-status', /조각 2\/3 · /, 30000);
  await waitText('#ai-status', /완료! 3조각\(약 3초\)을 갤러리에 저장하고 씬빌더에 차례로 넣었습니다/, 60000);
  await aiIdle();
  const made = mock.state.prompts.slice(jobs).map((p) => p.workflow);
  assert(made.length === 3, `작업을 세 번 보내야 함: ${made.length}번`);
  const texts = made.map((wf) => wf[nodeOf(wf, 'KSampler').inputs.positive[0]].inputs.text);
  assert(texts.join(' | ') === 'A girl walks | The girl stops and looks at the sky | The girl stops and looks at the sky', '조각마다 제 줄의 프롬프트를 쓰지 않음: ' + texts.join(' | '));
  assert(made.map((wf) => nodeOf(wf, 'KSampler').inputs.seed).join() === '500,501,502', '조각마다 시드가 하나씩 늘지 않음');
  // 둘째 조각부터는 앞 조각의 마지막 장면(주황)이 시작 이미지로 올라간다
  const chain = await page.evaluate(async () => {
    const all = await (await import('./src/lib/assets.js')).listAssets();
    const vids = all.filter((a) => a.kind === 'video' && a.meta?.chain).slice(0, 3).reverse();
    const joints = all.filter((a) => a.kind === 'image' && a.meta?.note === '길게 만들기 이음 장면').slice(0, 2).reverse();
    const corner = async (a) => {
      const bmp = await createImageBitmap(a.blob);
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const x = c.getContext('2d');
      x.drawImage(bmp, 0, 0);
      return Array.from(x.getImageData(4, 4, 1, 1).data.slice(0, 3));
    };
    return {
      vids: vids.map((v) => ({ id: v.id, chain: v.meta.chain, startFrom: v.meta.startFrom, prompt: v.meta.prompt })),
      joints: await Promise.all(joints.map(async (j) => ({ id: j.id, from: j.meta.from, corner: await corner(j) }))),
    };
  });
  assert(chain.vids.length === 3 && chain.vids.every((v, i) => v.chain.index === i && v.chain.total === 3 && v.chain.id === chain.vids[0].chain.id), '조각 기록이 예상과 다름: ' + JSON.stringify(chain.vids));
  assert(chain.vids[0].prompt === '소녀가 걷는다' && chain.vids[2].prompt === '소녀가 멈춰서 하늘을 본다', '조각의 프롬프트 기록이 예상과 다름');
  assert(chain.joints.length === 2 && chain.joints[0].from === chain.vids[0].id && chain.joints[1].from === chain.vids[1].id && chain.joints.every((j) => j.corner[0] > j.corner[2] + 40), '이음 장면이 앞 조각의 마지막 장면이 아님: ' + JSON.stringify(chain.joints));
  const names = mock.state.uploads.slice(ups).map((u) => u.name);
  assert(names.join() === [`smoothie-${imgA}.png`, `smoothie-${chain.joints[0].id}.png`, `smoothie-${chain.joints[1].id}.png`].join(), '조각마다 올린 시작 이미지가 예상과 다름: ' + names.join());
  assert(chain.vids[1].startFrom === chain.joints[0].id && chain.vids[2].startFrom === chain.joints[1].id, '조각의 시작 이미지 기록이 이음 장면이 아님');
  // 씬빌더에 차례로 들어가고, 둘째부터는 겹치는 첫 장면(1/24초)을 잘라 낸다
  const shots = await shotsNow();
  assert(shots.length === 3 && shots.every((s, i) => s.kind === 'clip' && s.srcA === chain.vids[i].id), '씬빌더에 조각이 차례로 들어가지 않음: ' + JSON.stringify(shots));
  assert(shots[0].clipStart === 0 && Math.abs(shots[1].clipStart - 1 / 24) < 1e-6 && Math.abs(shots[2].clipStart - 1 / 24) < 1e-6, '이음 장면을 잘라 내지 않음: ' + shots.map((s) => s.clipStart).join());
  const total = await stageTotal();
  assert(Math.abs(total - (shots[0].clipLength * 3 - 2 / 24)) < 0.01, '이어 붙인 전체 길이가 예상과 다름: ' + total);
  // 끝나면 시작 이미지 칸은 처음 고른 그림으로 돌아온다
  const slot = await page.evaluate(async (id) => (await (await import('./src/lib/assets.js')).thumbUrlById(id)) === document.querySelector('#ai-start img').src, imgA);
  assert(slot, '끝난 뒤 시작 이미지 칸이 처음 그림으로 돌아오지 않음');
  // 도중에 취소하면: 끝난 조각은 갤러리에 남고, 씬빌더는 건드리지 않는다
  const jobs2 = mock.state.prompts.length;
  await page.click('#ai-go');
  for (let i = 0; i < 400 && mock.state.prompts.length < jobs2 + 2; i++) await new Promise((r) => setTimeout(r, 25));
  mock.state.pollsBeforeDone = 100000; // 둘째 조각이 끝나지 않게 붙잡아 둔다
  assert(mock.state.prompts.length === jobs2 + 2, '둘째 조각이 시작되지 않음');
  await page.click('#ai-cancel');
  await waitText('#ai-status', /취소했습니다\. 끝난 조각 1개는 갤러리에 있습니다/);
  mock.state.pollsBeforeDone = 2;
  await aiIdle();
  assert((await shotsNow()).length === 3, '취소했는데 씬빌더가 바뀜');
  await page.click('#ai-parts [data-id="1"]');
});

await step('AI 영상: 빠르게 — 빠른 영상 파일이 있으면 3번만 그리는 구성으로 보내고, 없으면 꼼꼼하게로 만들고 알린다', async () => {
  const FAST = 'Wan2_2_5B_FastWanFullAttn_lora_rank_128_bf16.safetensors';
  await aiReady();
  await page.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove()));
  await page.click('#ai-speed [data-id="fast"]');
  // 파일이 없을 때: 없어도 되는 파일로 따로 알리고(빠진 필수 파일로 세지 않는다), 꼼꼼하게로 만든다
  assert((await page.locator('#ai-models li.no').count()) === 0, '빠른 영상 파일을 빠진 필수 파일처럼 보여 줌');
  assert((await page.locator('#ai-fast-missing a').getAttribute('href')) === `https://huggingface.co/Kijai/WanVideo_comfy/resolve/main/FastWan/${FAST}`, '빠른 영상 파일 주소가 없음');
  assert(/없어 지금은 꼼꼼하게로/.test(await aiText('#ai-speed-hint')), '파일이 없다는 안내가 없음: ' + (await aiText('#ai-speed-hint')));
  await page.fill('#ai-prompt', '소녀가 손을 흔든다');
  await page.click('#ai-size [data-id="land-s"]');
  await page.click('#ai-length [data-id="49"]');
  await setSteps(20);
  await page.fill('#ai-seed', '31');
  if (await page.isChecked('#ai-draft')) await page.uncheck('#ai-draft');
  let jobs = mock.state.prompts.length;
  await page.click('#ai-go');
  await waitToast(/빠른 영상 파일\(661MB\)이 없어 꼼꼼하게/);
  await waitText('#ai-status', /완료! 갤러리에 저장했습니다/, 30000);
  await aiIdle();
  let wf = lastJob();
  assert(mock.state.prompts.length === jobs + 1 && nodeOf(wf, 'KSampler')?.inputs.steps === 20 && !nodeOf(wf, 'LoraLoaderModelOnly'), '파일이 없는데 빠른 구성으로 보냄');

  // 파일을 넣고 다시 연결하면: LoRA를 덧입히고 1.0·0.757·0.522 세 지점만 그린다(CFG 1, lcm)
  mock.state.fast = true;
  await page.click('#ai-connect');
  await page.waitForFunction((f) => document.querySelector('#ai-models').textContent.includes('빠른 영상: ' + f), FAST);
  assert(/3번만 그려/.test(await aiText('#ai-speed-hint')), '빠르게 안내가 예상과 다름: ' + (await aiText('#ai-speed-hint')));
  // 초안: 빠르게면 크기만 줄인다(횟수는 그대로 3번)
  await page.click('#ai-size [data-id="port"]');
  await page.check('#ai-draft');
  const dh = await aiText('#ai-draft-hint');
  assert(dh.includes('작게(480×832)') && !dh.includes('번까지'), '빠르게일 때 초안 안내가 예상과 다름: ' + dh);
  await page.uncheck('#ai-draft');
  await page.click('#ai-size [data-id="land-s"]');
  await page.fill('#ai-seed', '31'); // 만들고 나면 시드가 새로 바뀌므로 다시 넣는다
  jobs = mock.state.prompts.length;
  await page.click('#ai-go');
  await waitText('#ai-status', /완료! 갤러리에 저장했습니다/, 30000);
  await aiIdle();
  wf = lastJob();
  assert(mock.state.prompts.length === jobs + 1, '작업을 한 번만 보내야 함');
  const classes = Object.values(wf).map((n) => n.class_type).sort().join(',');
  assert(classes === 'CFGGuider,CLIPLoader,CLIPTextEncode,CreateVideo,KSamplerSelect,LoadImage,LoraLoaderModelOnly,ManualSigmas,ModelSamplingSD3,RandomNoise,SamplerCustomAdvanced,SaveVideo,UNETLoader,VAEDecode,VAELoader,Wan22ImageToVideoLatent', '빠른 구성의 노드가 예상과 다름: ' + classes);
  const idOf = (cls) => Object.keys(wf).find((k) => wf[k].class_type === cls);
  const lora = nodeOf(wf, 'LoraLoaderModelOnly').inputs;
  assert(lora.lora_name === FAST && lora.strength_model === 1 && lora.model[0] === idOf('UNETLoader'), 'LoRA를 원래 모델에 덧입히지 않음: ' + JSON.stringify(lora));
  assert(nodeOf(wf, 'ModelSamplingSD3').inputs.model[0] === idOf('LoraLoaderModelOnly'), 'LoRA를 거친 모델로 그리지 않음');
  const guider = nodeOf(wf, 'CFGGuider').inputs;
  const adv = nodeOf(wf, 'SamplerCustomAdvanced').inputs;
  // CFG 1 이면 부정 프롬프트는 쓰이지 않으니 읽지 않는다(글 읽기 한 번)
  assert(guider.positive[0] === idOf('CLIPTextEncode') && guider.negative[0] === guider.positive[0], '빠르게인데 부정 프롬프트를 따로 읽음: ' + JSON.stringify(guider));
  assert(nodeOf(wf, 'ManualSigmas').inputs.sigmas === '1.0, 0.757, 0.522, 0.0' && nodeOf(wf, 'KSamplerSelect').inputs.sampler_name === 'lcm' && guider.cfg === 1 && guider.model[0] === idOf('ModelSamplingSD3'), '그리는 지점·방식·CFG가 예상과 다름');
  assert(nodeOf(wf, 'RandomNoise').inputs.noise_seed === 31 && adv.latent_image[0] === idOf('Wan22ImageToVideoLatent') && adv.sigmas[0] === idOf('ManualSigmas') && nodeOf(wf, 'VAEDecode').inputs.samples[0] === idOf('SamplerCustomAdvanced'), '빠른 구성의 연결이 예상과 다름');
  const meta = await page.evaluate(async () => (await (await import('./src/lib/assets.js')).listAssets()).find((a) => a.kind === 'video' && a.meta?.engine === 'comfy')?.meta);
  assert(meta?.speed === 'fast' && meta.steps === 3, '만든 영상에 빠르게·3번 기록이 없음: ' + JSON.stringify(meta));

  // FastWan을 미리 합친 모델 파일이 있으면 LoRA 없이 그 파일로 그린다(덧입히는 메모리가 들지 않는다). 원래 모델 자리에는 쓰지 않는다
  mock.state.fastUnet = true;
  await page.click('#ai-connect');
  await page.waitForFunction(() => document.querySelector('#ai-models').textContent.includes('빠른 영상: Wan2_2-TI2V-5B-FastWanFullAttn_bf16'));
  assert((await aiText('#ai-models')).includes('영상 모델: wan2.2_ti2v_5B_fp16.safetensors'), '합친 모델 파일을 원래 모델 자리에 씀: ' + (await aiText('#ai-models')));
  jobs = mock.state.prompts.length;
  await page.click('#ai-go');
  await waitText('#ai-status', /완료! 갤러리에 저장했습니다/, 30000);
  await aiIdle();
  wf = lastJob();
  assert(mock.state.prompts.length === jobs + 1 && nodeOf(wf, 'UNETLoader').inputs.unet_name === 'Wan2_2-TI2V-5B-FastWanFullAttn_bf16.safetensors' && !nodeOf(wf, 'LoraLoaderModelOnly') && nodeOf(wf, 'ManualSigmas') && nodeOf(wf, 'ModelSamplingSD3').inputs.model[0] === Object.keys(wf).find((k) => wf[k].class_type === 'UNETLoader'), '합친 모델 파일로 빠르게 그리지 않음: ' + JSON.stringify(nodeOf(wf, 'UNETLoader')));
  mock.state.fastUnet = false;
  await page.click('#ai-connect');
  await page.waitForFunction((f) => document.querySelector('#ai-models').textContent.includes('빠른 영상: ' + f), FAST);

  // 꼼꼼하게를 고르면 파일이 있어도 원래대로 그린다
  await page.click('#ai-speed [data-id="normal"]');
  jobs = mock.state.prompts.length;
  await page.click('#ai-go');
  await waitText('#ai-status', /완료! 갤러리에 저장했습니다/, 30000);
  await aiIdle();
  wf = lastJob();
  assert(mock.state.prompts.length === jobs + 1 && nodeOf(wf, 'KSampler')?.inputs.steps === 20 && !nodeOf(wf, 'LoraLoaderModelOnly'), '꼼꼼하게인데 빠른 구성으로 보냄');

  // 그리는 지점을 직접 주는 기능(ManualSigmas)이 없는 옛 ComfyUI: 꼼꼼하게로 만들고 업데이트하라고 알린다
  await page.click('#ai-speed [data-id="fast"]');
  mock.state.oldComfy = true;
  await page.click('#ai-connect');
  await waitText('#ai-speed-hint', /ComfyUI를 최신으로 업데이트해 주세요/);
  assert((await aiText('#ai-models')).includes('ManualSigmas'), '없는 기능 이름을 알려 주지 않음');
  mock.state.oldComfy = false;
  // 원래 영상 모델이 없을 때는 업데이트가 아니라 빠진 파일부터 넣으라고 안내한다 (12/20 실제 화면에서 잘못 안내하던 것)
  mock.state.models = false;
  await page.click('#ai-connect');
  await waitText('#ai-speed-hint', /빠진 파일부터 넣어 주세요/);
  mock.state.models = true;
  mock.state.fast = false;
  await page.click('#ai-connect');
  await page.waitForFunction(() => !!document.querySelector('#ai-fast-missing'));
  await page.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove()));
});

await step('AI 영상: 영상 풀기 — 작은 VAE가 있으면 마지막 풀기만 그것으로 하고, 없으면 원래 VAE로 풀고 알린다', async () => {
  const TAE = 'lighttaew2_2.safetensors';
  await aiReady();
  await page.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove()));
  await page.click('#ai-speed [data-id="normal"]');
  await page.click('#ai-decode [data-id="fast"]');
  // 파일이 없을 때: 없어도 되는 파일로 따로 알리고, 원래 VAE로 푼다
  assert((await page.locator('#ai-models li.no').count()) === 0, '작은 VAE 파일을 빠진 필수 파일처럼 보여 줌');
  assert((await page.locator('#ai-tae-missing a').getAttribute('href')) === `https://huggingface.co/lightx2v/Autoencoders/resolve/main/${TAE}`, '작은 VAE 파일 주소가 없음');
  assert((await aiText('#ai-tae-missing')).includes('models/vae_approx'), '작은 VAE를 넣을 자리를 알려 주지 않음');
  assert(/없어 지금은 원래 VAE로/.test(await aiText('#ai-decode-hint')), '파일이 없다는 안내가 없음: ' + (await aiText('#ai-decode-hint')));
  await page.fill('#ai-prompt', '소녀가 손을 흔든다');
  await page.click('#ai-size [data-id="land-s"]');
  await page.click('#ai-length [data-id="49"]');
  if (await page.isChecked('#ai-draft')) await page.uncheck('#ai-draft');
  const vaeOf = (wf, input) => wf[input[0]]?.class_type === 'VAELoader' ? wf[input[0]].inputs.vae_name : null;
  const run = async () => {
    const jobs = mock.state.prompts.length;
    await page.click('#ai-go');
    await waitText('#ai-status', /완료! 갤러리에 저장했습니다/, 30000);
    await aiIdle();
    assert(mock.state.prompts.length === jobs + 1, '작업을 한 번만 보내야 함');
    return lastJob();
  };
  let wf = await run();
  await waitToast(/작은 VAE 파일\(46MB\)이 없어 원래 VAE로 풉니다/);
  assert(vaeOf(wf, nodeOf(wf, 'VAEDecode').inputs.vae) === 'wan2.2_vae.safetensors', '파일이 없는데 다른 VAE로 풂');

  // 파일을 넣고 다시 연결하면: 시작 그림은 원래 VAE로 읽고, 마지막 풀기만 작은 VAE로
  mock.state.tae = true;
  await page.click('#ai-connect');
  await page.waitForFunction((t) => document.querySelector('#ai-models').textContent.includes('빠른 풀기: ' + t), TAE);
  assert(/몇 초 만에/.test(await aiText('#ai-decode-hint')), '빠른 풀기 안내가 예상과 다름: ' + (await aiText('#ai-decode-hint')));
  assert(!(await page.locator('#ai-decode-hint').getAttribute('class')).includes('warn'), '파일이 있는데 경고로 보임');
  wf = await run();
  assert(vaeOf(wf, nodeOf(wf, 'VAEDecode').inputs.vae) === TAE, '작은 VAE로 풀지 않음: ' + JSON.stringify(nodeOf(wf, 'VAEDecode')));
  assert(vaeOf(wf, nodeOf(wf, 'Wan22ImageToVideoLatent').inputs.vae) === 'wan2.2_vae.safetensors', '시작 그림을 원래 VAE로 읽지 않음');
  assert(Object.values(wf).filter((n) => n.class_type === 'VAELoader').length === 2, 'VAE를 둘(원래·작은 것) 읽어야 함');
  let meta = await page.evaluate(async () => (await (await import('./src/lib/assets.js')).listAssets()).find((a) => a.kind === 'video' && a.meta?.engine === 'comfy')?.meta);
  assert(meta?.decode === 'fast', '만든 영상에 빠른 풀기 기록이 없음: ' + JSON.stringify(meta));

  // 「깨끗하게」를 고르면 파일이 있어도 원래 VAE로 푼다 (빠르게 그리기와 함께 써도 된다)
  await page.click('#ai-decode [data-id="clean"]');
  assert(/가장 깨끗하지만/.test(await aiText('#ai-decode-hint')), '깨끗하게 안내가 없음');
  wf = await run();
  assert(vaeOf(wf, nodeOf(wf, 'VAEDecode').inputs.vae) === 'wan2.2_vae.safetensors' && Object.values(wf).filter((n) => n.class_type === 'VAELoader').length === 1, '깨끗하게인데 작은 VAE를 씀');
  meta = await page.evaluate(async () => (await (await import('./src/lib/assets.js')).listAssets()).find((a) => a.kind === 'video' && a.meta?.engine === 'comfy')?.meta);
  assert(meta?.decode === 'clean', '만든 영상에 깨끗하게 기록이 없음: ' + JSON.stringify(meta));
  // 고른 것은 다시 열어도 남는다
  assert((await page.evaluate(() => JSON.parse(localStorage.getItem('smoothie:comfy:v1') || '{}').decode)) === 'clean', '고른 풀기 방식을 저장하지 않음');

  await page.click('#ai-decode [data-id="fast"]');
  await page.click('#ai-speed [data-id="fast"]');
  mock.state.tae = false;
  await page.click('#ai-connect');
  await page.waitForFunction(() => !!document.querySelector('#ai-tae-missing'));
  await page.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove()));
});

await step('내 PC 연결: 연결하면 프롬프트를 쓰는 동안 모델을 미리 읽어 두고(같은 모델은 한 번만), 끄면 보내지 않는다', async () => {
  // 다른 단계의 작업이 섞이지 않게 새 가짜 ComfyUI로 본다
  const wm = await startMockComfy();
  Object.assign(wm.state, { cors: new URL(url).origin, models: true, fastUnet: true, tae: true, klein: true, pollsBeforeDone: 0 });
  const engineBefore = await page.evaluate(() => window.__smoothie.state.engine);
  const setWarmup = (on) => page.evaluate((on) => {
    const s = JSON.parse(localStorage.getItem('smoothie:comfy:v1') || '{}');
    s.warmup = on;
    localStorage.setItem('smoothie:comfy:v1', JSON.stringify(s));
    document.querySelector('#ai-warmup').checked = on; // change 를 일으키지 않고 칸만 맞춘다
  }, on);
  const until = async (fn, what) => {
    for (let i = 0; i < 400 && !fn(); i++) await new Promise((r) => setTimeout(r, 25));
    assert(fn(), what);
  };
  const vaes = (wf) => Object.values(wf).filter((n) => n.class_type === 'VAELoader').map((n) => n.inputs.vae_name);
  try {
    await aiReady();
    await page.click('#ai-mode [data-id="wan"]');
    await page.click('#ai-speed [data-id="fast"]');
    await page.click('#ai-decode [data-id="fast"]');
    assert(!(await page.isChecked('#ai-warmup')), '점검은 미리 읽기를 끈 채로 시작해야 함');
    await setWarmup(true);
    // ① 연결하면 진짜 영상 작업과 같은 「모델 읽기」 노드만 돌리는 작업을 하나 보낸다(그리지도 풀지도 않는다)
    await page.fill('#ai-url', wm.url);
    await page.click('#ai-connect');
    await waitText('#ai-warm', /영상 모델을 미리 읽어 두었습니다/);
    assert(wm.state.prompts.length === 1, '미리 읽기 작업을 한 번 보내야 함: ' + wm.state.prompts.length);
    let wf = wm.state.prompts[0].workflow;
    const kinds = new Set(Object.values(wf).map((n) => n.class_type));
    assert([...kinds].every((k) => ['UNETLoader', 'CLIPLoader', 'VAELoader', 'PreviewAny'].includes(k)), '미리 읽기에 읽기 말고 다른 일이 섞임: ' + [...kinds]);
    assert(Object.entries(wf).filter(([, n]) => n.class_type === 'PreviewAny').every(([, n]) => wf[n.inputs.source[0]]), '읽은 모델을 받는 노드가 없는 노드를 가리킴');
    assert(nodeOf(wf, 'UNETLoader').inputs.unet_name === 'Wan2_2-TI2V-5B-FastWanFullAttn_bf16.safetensors', '진짜 작업(빠르게)과 다른 영상 모델을 읽음: ' + nodeOf(wf, 'UNETLoader').inputs.unet_name);
    assert(vaes(wf).includes('lighttaew2_2.safetensors') && vaes(wf).includes('wan2.2_vae.safetensors'), '진짜 작업과 같은 VAE 둘을 읽지 않음: ' + vaes(wf));
    assert(nodeOf(wf, 'CLIPLoader').inputs.type === 'wan', '영상용 글 이해 모델을 읽지 않음');
    assert(!wm.state.uploads.length, '미리 읽기에 그림을 올림');
    // ② 같은 모델이면 다시 연결하거나 탭을 오가도 다시 보내지 않는다
    await page.click('#ai-connect');
    await page.waitForFunction(() => document.querySelector('#ai-conn-chip').textContent.startsWith('연결됨'));
    await page.click('.tabs button[data-tab=gallery]');
    await page.click('.tabs button[data-tab=ai]');
    await page.waitForTimeout(600);
    assert(wm.state.prompts.length === 1, '같은 모델을 또 미리 읽음: ' + wm.state.prompts.length);
    // ③ 다른 파일을 고르면(깨끗하게 = 원래 VAE로만 풀기) 그 묶음을 읽어 둔다
    await page.click('#ai-decode [data-id="clean"]');
    await until(() => wm.state.prompts.length === 2, '고른 파일이 바뀌었는데 미리 읽지 않음');
    wf = wm.state.prompts[1].workflow;
    assert(!vaes(wf).includes('lighttaew2_2.safetensors'), '깨끗하게인데 작은 VAE를 읽음');
    await waitText('#ai-warm', /두었습니다/);
    // ④ 대본 탭(「내 PC」 엔진): 장면 그림 모델(FLUX.2 klein)을 미리 읽는다 — 한 번만
    await page.click('.tabs button[data-tab=image]');
    await page.click('#tab-image .engine-chips [data-id="comfy"]');
    await page.click('.tabs button[data-tab=script]');
    await waitText('#script-warm', /그림 모델을 미리 읽어 두었습니다/);
    const kleins = wm.state.prompts.filter((p) => nodeOf(p.workflow, 'CLIPLoader')?.inputs.type === 'flux2');
    assert(kleins.length === 1, '그림 모델 미리 읽기를 한 번 보내야 함: ' + kleins.length);
    const kw = kleins[0].workflow;
    assert(Object.values(kw).every((n) => ['UNETLoader', 'CLIPLoader', 'VAELoader', 'PreviewAny'].includes(n.class_type)), '그림 미리 읽기에 읽기 말고 다른 일이 섞임');
    assert(nodeOf(kw, 'UNETLoader').inputs.unet_name.includes('klein'), '그림 모델(FLUX.2 klein)을 읽지 않음');
    // ⑤ 미리 읽기에 쓰는 노드(PreviewAny)가 없는 옛 ComfyUI에는 보내지 않는다
    let sent = wm.state.prompts.length;
    wm.state.oldComfy = true;
    await page.click('.tabs button[data-tab=ai]');
    await page.click('#ai-connect');
    await page.waitForFunction(() => document.querySelector('#ai-conn-chip').textContent.startsWith('연결됨'));
    await page.click('#ai-speed [data-id="normal"]');
    await page.waitForTimeout(600);
    assert(wm.state.prompts.length === sent, '옛 ComfyUI에 미리 읽기를 보냄');
    wm.state.oldComfy = false;
    await page.click('#ai-connect');
    await page.waitForFunction(() => document.querySelector('#ai-conn-chip').textContent.startsWith('연결됨'));
    await until(() => wm.state.prompts.length === sent + 1, '다시 새 ComfyUI가 되었는데 (꼼꼼하게) 영상 모델을 미리 읽지 않음');
    await waitText('#ai-warm', /두었습니다/);
    // ⑥ 끄면 파일을 바꿔도 보내지 않는다
    await page.click('#ai-speed [data-id="fast"]');
    await page.click('#ai-decode [data-id="fast"]');
    sent = wm.state.prompts.length;
    // 끄기 칸은 접힌 「고급 설정」 안에 있다 — 펼쳐서 사용자처럼 누른다
    await page.evaluate(() => { document.querySelector('#ai-warmup').closest('details').open = true; });
    await page.uncheck('#ai-warmup');
    await page.evaluate(() => { document.querySelector('#ai-warmup').closest('details').open = false; });
    assert((await page.evaluate(() => JSON.parse(localStorage.getItem('smoothie:comfy:v1')).warmup)) === false, '끈 것을 저장하지 않음');
    await page.click('#ai-speed [data-id="normal"]'); // 꼼꼼하게 + 빠른 풀기: 아직 읽은 적 없는 묶음
    await page.waitForTimeout(600);
    assert(wm.state.prompts.length === sent, '꺼 두었는데 미리 읽기를 보냄');
  } finally {
    await setWarmup(false);
    await page.click('.tabs button[data-tab=ai]');
    await page.click('#ai-speed [data-id="fast"]');
    await page.click('#ai-decode [data-id="fast"]');
    await page.fill('#ai-url', mock.url);
    await page.click('#ai-connect');
    await page.waitForFunction(() => document.querySelector('#ai-conn-chip').textContent.startsWith('연결됨'));
    if (engineBefore !== 'comfy') {
      await page.click('.tabs button[data-tab=image]');
      await page.click(`#tab-image .engine-chips [data-id="${engineBefore}"]`);
    }
    wm.close();
  }
});

await step('여러 스레드: 머리글을 못 고치는 곳(GitHub Pages)에서는 서비스 워커로 격리하고 다른 사이트 요청은 건드리지 않는다. 서비스 워커를 못 쓰면 새로 고치지 않고 그대로 돈다', async () => {
  // 점검 서버는 머리글을 주므로 처음부터 격리돼 있고, 서비스 워커를 설치하지 않는다
  assert(await page.evaluate(() => self.crossOriginIsolated && window.__smoothie.isolation === 'isolated' && !navigator.serviceWorker.controller), '점검 서버(머리글 있음)에서 격리되지 않았거나 서비스 워커를 설치함');
  const plain = await startServer(0, { isolate: false }); // GitHub Pages처럼 머리글 없이 내주는 서버
  // 새 문서가 열릴 때마다 센다(주소의 # 만 바뀌는 것은 세지 않는다)
  const opened = async (c) => c.addInitScript(() => sessionStorage.setItem('__opens', String(Number(sessionStorage.getItem('__opens') || 0) + 1)));
  const opens = (p) => p.evaluate(() => Number(sessionStorage.getItem('__opens') || 0));
  try {
    const ctxSw = await browser.newContext();
    await opened(ctxSw);
    try {
      const p = await ctxSw.newPage();
      const errs = [];
      p.on('pageerror', (e) => errs.push(e.message));
      await p.goto(plain.url);
      await p.waitForFunction(() => window.__smoothie?.VERSION && self.crossOriginIsolated, null, { timeout: 20000 });
      assert((await opens(p)) === 2, `처음 열 때 한 번만 새로 고쳐야 하는데 ${(await opens(p)) - 1}번 새로 고침`);
      assert(await p.evaluate(() => window.__smoothie.isolation === 'isolated' && !!navigator.serviceWorker.controller && typeof SharedArrayBuffer === 'function'), '서비스 워커로 격리되지 않음');
      // 다시 열면 바로 격리돼 있다(더 새로 고치지 않는다)
      await p.reload();
      await p.waitForFunction(() => window.__smoothie?.VERSION, null, { timeout: 20000 });
      await p.waitForTimeout(500);
      assert((await opens(p)) === 3 && await p.evaluate(() => self.crossOriginIsolated), `다시 열 때 또 새로 고침(열린 문서 ${await opens(p)}개) 또는 격리되지 않음`);
      // 이 사이트의 파일은 서비스 워커가 내주고, 다른 사이트(다른 포트의 서버) 요청은 손대지 않는다
      const [own] = await Promise.all([
        p.waitForResponse((r) => r.url().endsWith('/src/engines/tts-text.js')),
        p.evaluate(() => fetch('./src/engines/tts-text.js').then((r) => r.text())),
      ]);
      assert(own.fromServiceWorker(), '이 사이트 파일을 서비스 워커가 내주지 않음');
      const other = `${url}index.html`;
      const [ext] = await Promise.all([
        p.waitForResponse((r) => r.url() === other),
        p.evaluate((u) => fetch(u, { mode: 'no-cors' }).then(() => true), other),
      ]);
      assert(!ext.fromServiceWorker(), '다른 사이트 요청을 서비스 워커가 가로챔');
      assert(!errs.length, '페이지 오류: ' + errs.join(' / '));
    } finally {
      await ctxSw.close();
    }
    // 서비스 워커를 못 쓰는 브라우저(사생활 보호 창 등): 한 번만 열고, 스레드 하나로 그대로 돈다
    const ctxNo = await browser.newContext({ serviceWorkers: 'block' });
    await opened(ctxNo);
    try {
      const p = await ctxNo.newPage();
      await p.goto(plain.url);
      await p.waitForFunction(() => window.__smoothie?.VERSION, null, { timeout: 20000 });
      await p.waitForTimeout(1000);
      const how = await p.evaluate(() => ({ iso: self.crossOriginIsolated, result: window.__smoothie.isolation }));
      assert((await opens(p)) === 1 && !how.iso && ['failed', 'unsupported'].includes(how.result), `서비스 워커 없이: 열린 문서 ${await opens(p)}개, ${JSON.stringify(how)}`);
    } finally {
      await ctxNo.close();
    }
  } finally {
    plain.server.close();
  }
});

await step('윈도우 설치 도구: 모델을 이어 받아 확인하고, 앱을 복사해 켜는 파일을 만든다', async () => {
  const win = path.join(ROOT, 'tools', 'windows');
  const py = (args, opts = {}) => spawnSync('python3', args, { encoding: 'utf8', timeout: 120000, ...opts });
  assert(py(['--version']).status === 0, '이 점검에는 python3 이 필요합니다');

  // ① 설치 파일의 꼴. 윈도우에서 직접 돌려 보지 못하므로 깨지기 쉬운 곳을 여기서 지킨다.
  const bat = fs.readFileSync(path.join(win, 'install.bat')).toString('latin1');
  assert(!/[^\x00-\x7f]/.test(bat), 'install.bat 에 영문이 아닌 글자가 있음 (명령 창에서 깨진다)');
  assert(bat.includes('\r\n') && !/(^|[^\r])\n/.test(bat), 'install.bat 줄 끝이 CRLF 가 아님');
  assert(bat.includes('-ExecutionPolicy Bypass -File "%~dp0install.ps1" %*'), 'install.bat 이 install.ps1 을 부르지 않음');
  const psRaw = fs.readFileSync(path.join(win, 'install.ps1'));
  assert(psRaw[0] === 0xef && psRaw[1] === 0xbb && psRaw[2] === 0xbf, 'install.ps1 에 BOM 이 없음 (윈도우 기본 PowerShell 이 한글을 깨뜨린다)');
  const ps = psRaw.toString('utf8').slice(1);
  assert(!/(^|[^\r])\n/.test(ps), 'install.ps1 줄 끝이 CRLF 가 아님');
  // 글과 주석을 걷어 낸 코드만 놓고: 괄호 짝이 맞고, 옛 PowerShell(5.1)이 모르는 문법이 없어야 한다
  const code = ps.split('\r\n').map((l) => l.replace(/'[^']*'/g, "''").replace(/"[^"]*"/g, '""').replace(/#.*$/, '')).join('\n');
  for (const [open, close] of [['{', '}'], ['(', ')'], ['[', ']']]) assert(code.split(open).length === code.split(close).length, `install.ps1 의 ${open} ${close} 짝이 맞지 않음`);
  for (const bad of ['??', '?.', '&&', '||']) assert(!code.includes(bad), `install.ps1 에 PowerShell 5.1 이 모르는 문법: ${bad}`);
  for (const name of ['nvidia', 'nvidia_cu126', 'amd', 'intel']) assert(ps.includes(`ComfyUI_windows_portable_${name}.7z`), `install.ps1 에 ${name} 묶음판 이름이 없음`);

  // 그래픽 카드 이름을 가리는 식(.NET 정규식, 여기 쓴 범위에서는 JS 와 같다)을 꺼내 표본 이름으로 맞춰 본다
  const body1 = ps.slice(ps.indexOf('function Get-GpuKindOfName'), ps.indexOf('function Get-GpuKind('));
  const [anyNvidia, oldNvidia, amd, amdBuiltIn, arc] = [...body1.matchAll(/-(?:not)?match '([^']+)'/g)].map((m) => new RegExp(m[1], 'i'));
  assert(arc && [...body1.matchAll(/-(?:not)?match '/g)].length === 5, 'install.ps1 의 그래픽 카드 가리는 식이 5개가 아님 (점검도 함께 고칠 것)');
  const kindOf = (n) => (anyNvidia.test(n) ? (oldNvidia.test(n) ? 'nvidia_cu126' : 'nvidia') : amd.test(n) && !amdBuiltIn.test(n) ? 'amd' : arc.test(n) ? 'intel' : 'cpu');
  const gpus = {
    'NVIDIA GeForce RTX 4070': 'nvidia', 'NVIDIA GeForce RTX 3060 Laptop GPU': 'nvidia', 'NVIDIA GeForce GTX 1660 SUPER': 'nvidia', 'NVIDIA GeForce GTX 1650': 'nvidia', 'NVIDIA GeForce MX450': 'nvidia', 'NVIDIA RTX A2000': 'nvidia',
    'NVIDIA GeForce GTX 1060 6GB': 'nvidia_cu126', 'NVIDIA GeForce GTX 1080 Ti': 'nvidia_cu126', 'NVIDIA GeForce GTX 970': 'nvidia_cu126', 'NVIDIA GeForce GTX 750 Ti': 'nvidia_cu126', 'NVIDIA GeForce GT 1030': 'nvidia_cu126', 'NVIDIA GeForce MX150': 'nvidia_cu126', 'NVIDIA Quadro P2000': 'nvidia_cu126',
    'AMD Radeon RX 6700 XT': 'amd', 'Radeon (TM) RX 480 Graphics': 'amd', 'AMD Radeon(TM) RX 7600': 'amd',
    'AMD Radeon(TM) Graphics': 'cpu', 'AMD Radeon(TM) RX Vega 11 Graphics': 'cpu', 'AMD Radeon(TM) Vega 8 Graphics': 'cpu',
    'Intel(R) Arc(TM) A770 Graphics': 'intel', 'Intel(R) Arc(TM) B580 Graphics': 'intel',
    'Intel(R) Arc(TM) Graphics': 'cpu', 'Intel(R) UHD Graphics 630': 'cpu', 'Intel(R) Iris(R) Xe Graphics': 'cpu', 'Microsoft Basic Display Adapter': 'cpu',
  };
  for (const [name, want] of Object.entries(gpus)) assert(kindOf(name) === want, `그래픽 카드 "${name}" 을 ${kindOf(name)} 로 봄 (${want} 여야 함)`);

  // ② 설치 도구가 받는 모델이 앱이 찾는 모델과 같아야 한다 (이름·넣을 자리·주소)
  const listed = JSON.parse(py([path.join(win, 'setup.py'), '--print-models']).stdout);
  //    그래픽 카드 없는 PC(--gpu cpu)는 캐릭터 그림의 글 이해 모델을 작은 판으로 받는다 — 앱의 kleinFilesFor('cpu')와 같아야 한다
  const listedCpu = JSON.parse(py([path.join(win, 'setup.py'), '--print-models', '--gpu', 'cpu']).stdout);
  const inApp = await page.evaluate(async () => { const m = await import('./src/engines/comfy-workflows.js'); return { video: [...m.WAN_FILES, m.FAST_WAN_FILE, m.TAE_FILE], image: m.KLEIN_FILES, imageCpu: m.kleinFilesFor('cpu') }; });
  for (const [group, list, files] of [['video', listed.video, inApp.video], ['image', listed.image, inApp.image], ['video(cpu)', listedCpu.video, inApp.video], ['image(cpu)', listedCpu.image, inApp.imageCpu]]) {
    assert(list.length === files.length, `${group} 모델 개수가 앱과 다름`);
    for (const f of files) {
      const m = list.find((x) => x.file === f.file);
      assert(m && `models/${m.folder}` === f.folder && m.url === f.url, `설치 도구의 ${group} ${f.file} 이 앱과 다름`);
      assert(m.size > 1e7 && /^[0-9a-f]{64}$/.test(m.sha256), `${f.file} 의 크기·해시가 없음`); // 가장 작은 것: 작은 VAE 46MB
    }
  }
  assert(listedCpu.image.some((m) => m.file === 'qwen_3_4b_fp4_flux2.safetensors') && !listedCpu.image.some((m) => m.file === 'qwen_3_4b.safetensors'), '그래픽 카드 없는 PC에 글 이해 모델 원래 판을 받게 함');

  // ③ 가짜 모델 서버: 처음엔 3분의 1만 주고 끊는다. 다시 물으면 이어서 준다.
  const body = crypto.randomBytes(300000);
  const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
  const asked = [];
  const models = http.createServer((req, res) => {
    asked.push(req.headers.range || 'whole');
    const from = Number(/bytes=(\d+)-/.exec(req.headers.range || '')?.[1] || 0);
    if (!req.headers.range && asked.filter((r) => r === 'whole').length === 1) {
      res.writeHead(200, { 'content-length': body.length });
      res.write(body.subarray(0, 100000), () => res.destroy());
      return;
    }
    res.writeHead(from ? 206 : 200, { 'content-length': body.length - from, ...(from ? { 'content-range': `bytes ${from}-${body.length - 1}/${body.length}` } : {}) });
    res.end(body.subarray(from));
  });
  await new Promise((r) => models.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${models.address().port}`;
  const dir = path.join(TMP, 'win-install');
  const comfy = path.join(dir, 'ComfyUI_windows_portable', 'ComfyUI');
  fs.mkdirSync(path.join(comfy, 'models'), { recursive: true });
  fs.writeFileSync(path.join(comfy, 'main.py'), '');
  const catalog = path.join(TMP, 'models.json');
  fs.writeFileSync(catalog, JSON.stringify({
    video: [{ file: 'fake-video.safetensors', folder: 'diffusion_models', size: body.length, sha256: sha(body), url: `${base}/a` }],
    image: [{ file: 'broken.safetensors', folder: 'vae', size: body.length, sha256: '0'.repeat(64), url: `${base}/b` }],
  }));
  const setup = (...extra) => new Promise((resolve) => { // 가짜 서버가 이 프로세스 안에 있어 동기 실행은 쓸 수 없다
    const child = spawn('python3', [path.join(win, 'setup.py'), '--dir', dir, '--app', ROOT, '--models-json', catalog, '--no-desktop', '--no-gpu-check', ...extra], { env: { ...process.env, NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' } });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', (status) => resolve({ status, out }));
  });
  let model;
  try {
    const ok = await setup('--models', 'video', '--gpu', 'nvidia');
    assert(ok.status === 0, `설치 단계가 실패함: ${ok.out.slice(-300)}`);
    model = path.join(comfy, 'models', 'diffusion_models', 'fake-video.safetensors');
    assert(fs.existsSync(model) && fs.readFileSync(model).equals(body), '받은 모델이 원본과 다름');
    assert(asked.includes('bytes=100000-'), `끊긴 데서부터 이어 받지 않음 (요청: ${asked.join(', ')})`);
    assert(!fs.existsSync(model + '.part'), '받다 만 조각 파일이 남음');
    // 다시 실행하면 이미 있는 파일은 다시 받지 않는다
    const before = asked.length;
    // 그래픽 카드 없는 PC 는 빠른 영상 LoRA 를 원래 모델에 미리 합친다. 여기 파이썬(torch 없음)·가짜 파일로는 합치지 못하는데,
    // 그래도 설치는 끝나고 반쯤 만든 파일이 남지 않아야 한다 (실제로 합치는 것은 ComfyUI 묶음판의 파이썬으로 따로 확인 — ROADMAP 12/23)
    fs.mkdirSync(path.join(comfy, 'models', 'loras'), { recursive: true });
    const fakeBase = path.join(comfy, 'models', 'diffusion_models', 'wan2.2_ti2v_5B_fp16.safetensors');
    const fakeLora = path.join(comfy, 'models', 'loras', 'Wan2_2_5B_FastWanFullAttn_lora_rank_128_bf16.safetensors');
    fs.writeFileSync(fakeBase, 'not a model'); fs.writeFileSync(fakeLora, 'not a model');
    const again = await setup('--models', 'video', '--gpu', 'cpu');
    assert(again.status === 0 && asked.length === before && again.out.includes('이미 있음'), '이미 받은 모델을 또 받음');
    assert(again.out.includes('빠른 영상 파일을 미리 합칩니다') && again.out.includes('합치지 못했습니다'), `그래픽 카드 없는 PC 에서 빠른 영상 파일을 합치려 하지 않거나, 실패를 알리지 않음: ${again.out.slice(-300)}`);
    const merged = path.join(comfy, 'models', 'diffusion_models', 'wan22-5b-fastwan-merged-fp8.safetensors');
    assert(!fs.existsSync(merged) && !fs.existsSync(merged + '.part'), '합치지 못한 파일이 남음');
    fs.rmSync(fakeBase); fs.rmSync(fakeLora);
    // 해시가 다른 파일은 버리고 실패로 끝낸다
    const bad = await setup('--models', 'image', '--gpu', 'nvidia');
    assert(bad.status === 1 && bad.out.includes('원본과 다릅니다'), `깨진 파일을 받아들임: ${bad.out.slice(-200)}`);
    assert(fs.readdirSync(path.join(comfy, 'models', 'vae')).length === 0, '깨진 파일이 남아 있음');
  } finally {
    models.close();
  }

  const { CPU_FLAGS } = await import(new URL('../src/engines/comfy-workflows.js', import.meta.url));
  // ④ 켜는 파일: 그래픽 카드가 없을 때(위에서 마지막으로 성공한 실행)는 --cpu 와, CPU 에서 메모리를 아끼는 옵션 두 개가 붙는다
  //    (개발 환경의 CPU 숫자는 모두 이 옵션으로 쟀다. --cpu 만으로는 영상 모델을 32비트로 풀어 메모리 15GB 에서 꺼졌다)
  const launcher = fs.readFileSync(path.join(dir, 'Smoothie-Start.bat'), 'utf8');
  assert(!/(^|[^\r])\n/.test(launcher), '켜는 파일의 줄 끝이 CRLF 가 아님');
  const commands = launcher.split('\r\n').filter((l) => !l.startsWith('echo'));
  assert(!commands.some((l) => /[^\x00-\x7f]/.test(l)), '켜는 파일의 명령 줄에 영문이 아닌 글자가 있음');
  const main = commands.find((l) => l.includes('ComfyUI\\main.py'));
  assert(main && main.includes('python_embeded\\python.exe') && main.includes('--disable-auto-launch') && main.endsWith(`--enable-cors-header http://127.0.0.1:8790 --cpu ${CPU_FLAGS.join(' ')}`) && CPU_FLAGS.join(' ') === '--fp8_e4m3fn-unet --cache-none', `ComfyUI 실행 줄이 이상함: ${main}`);
  assert(commands.some((l) => l.includes('app\\serve.py" 8790')) && commands.includes('start "" "http://127.0.0.1:8790/"'), '앱을 띄우는 줄이 없음');

  // ⑤ 복사된 앱을 설치 도구의 서버로 띄워 실제로 연다
  const app = path.join(dir, 'app');
  for (const f of ['index.html', 'src/main.js', 'assets/app.css', 'vendor/mp4-muxer.mjs', 'serve.py']) assert(fs.existsSync(path.join(app, f)), `앱 파일이 복사되지 않음: ${f}`);
  const served = spawn('python3', [path.join(app, 'serve.py'), '0']);
  const page2 = await ctx.newPage();
  try {
    const appUrl = await new Promise((resolve, reject) => {
      let out = '';
      served.stdout.on('data', (d) => { out += d; const m = /http:\/\/127\.0\.0\.1:\d+\//.exec(out); if (m) resolve(m[0]); });
      served.on('exit', () => reject(new Error(`앱 서버가 꺼짐: ${out}`)));
      setTimeout(() => reject(new Error('앱 서버가 켜지지 않음')), 10000);
    });
    const head = async (p) => { const r = await fetch(appUrl + p); await r.arrayBuffer(); return `${r.status} ${r.headers.get('content-type')}`; };
    assert((await head('src/main.js')).startsWith('200 text/javascript'), `.js 의 형식이 틀림: ${await head('src/main.js')}`);
    assert((await head('vendor/mp4-muxer.mjs')).startsWith('200 text/javascript'), '.mjs 의 형식이 틀림');
    assert((await head('vendor/')).startsWith('404') && (await head('serve.py')).startsWith('404'), '폴더 목록이나 서버 파일이 그대로 보임');
    const pageErrors = [];
    page2.on('pageerror', (e) => pageErrors.push(e.message));
    await page2.route((u) => !/^http:\/\/127\.0\.0\.1/.test(u.href), (r) => r.abort());
    await page2.goto(appUrl);
    await page2.waitForFunction(() => window.__smoothie?.VERSION, null, { timeout: 20000 });
    const iso = await fetch(appUrl);
    await iso.arrayBuffer();
    assert(iso.headers.get('cross-origin-opener-policy') === 'same-origin' && iso.headers.get('cross-origin-embedder-policy') === 'credentialless', '앱 서버가 교차 출처 격리 머리글을 주지 않음');
    assert(await page2.evaluate(() => self.crossOriginIsolated && window.__smoothie.isolation === 'isolated'), '설치판 앱이 격리되지 않음(여러 스레드를 못 씀)');
    assert(await page2.evaluate(() => window.__smoothie.VERSION) === await page.evaluate(() => window.__smoothie.VERSION), '복사된 앱의 버전이 다름');
    assert(!pageErrors.length, `복사된 앱에서 오류: ${pageErrors.join(' | ')}`);
  } finally {
    await page2.close();
    served.kill();
  }

  // ⑥ 앱 안 안내에 설치 파일 소개가 있다
  await page.click('.tabs button[data-tab=ai]');
  assert((await page.textContent('#ai-guide-win')).includes('tools\\windows\\install.bat'), '「처음이라면」에 윈도우 설치 파일 안내가 없음');
  assert((await page.getAttribute('#ai-guide-win a', 'href')).endsWith('/archive/refs/heads/main.zip'), '파일 묶음 주소가 이상함');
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

  // 진짜 ComfyUI에 FLUX.2 klein 파일이 있을 때만 넣는 단계 (없으면 단계 자체를 만들지 않는다 — 통과한 것처럼 세지 않으려고)
  const realUnets = await fetch(`${REAL_COMFY}/object_info/UNETLoader`).then((r) => r.json()).then((j) => j.UNETLoader?.input?.required?.unet_name).catch(() => null);
  const realHasKlein = JSON.stringify(realUnets || '').includes('klein');
  if (!realHasKlein) console.log('  (이 ComfyUI에는 FLUX.2 klein 파일이 없어 캐릭터 실물 점검 단계를 넣지 않음)');
  else await step('[내 PC] 진짜 FLUX.2 klein 이 캐릭터 기준 그림을 보고 그림을 그려 온다', async () => {
    await page.fill('#ai-url', REAL_COMFY);
    await page.click('#ai-connect');
    await waitText('#ai-conn-chip', /연결됨/, 30000);
    const t0 = Date.now();
    // 그래픽 카드 없이도 끝나도록 작게(512×512, 기준 그림은 작게 읽기) 그린다
    const r = await page.evaluate(async () => {
      const { saveComfySettings, loadComfySettings } = await import('./src/engines/comfy.js');
      const { generateImage } = await import('./src/ui/image-tab.js');
      const before = loadComfySettings().refMegapixels;
      saveComfySettings({ refMegapixels: 0.25 });
      try {
        const a = await generateImage({ prompt: '@달이 standing in a sunny park', styleId: 'none', engineId: 'comfy', width: 512, height: 512, seed: 5 });
        const bmp = await createImageBitmap(a.blob);
        const c = new OffscreenCanvas(64, 64);
        const x = c.getContext('2d');
        x.drawImage(bmp, 0, 0, 64, 64);
        const d = x.getImageData(0, 0, 64, 64).data;
        let min = 255; let max = 0;
        for (let i = 0; i < d.length; i += 4) { const v = (d[i] + d[i + 1] + d[i + 2]) / 3; min = Math.min(min, v); max = Math.max(max, v); }
        return { w: a.width, h: a.height, meta: a.meta, range: max - min };
      } finally {
        saveComfySettings({ refMegapixels: before });
      }
    });
    console.log(`    → ${r.w}×${r.h} · ${Math.round((Date.now() - t0) / 1000)}초 · ${r.meta.promptEn}`);
    assert(r.w === 512 && r.h === 512 && r.meta.castMode === 'reference' && r.meta.engine === 'comfy', '결과가 예상과 다름: ' + JSON.stringify(r.meta));
    assert(r.range > 40, `그림이 한 가지 색에 가까움 (밝기 차이 ${r.range})`);
    await page.fill('#ai-url', mock.url);
  });
}

if (ONLINE) {
  await step('[온라인] AI 깊이 모델이 실제로 동작한다', async () => {
    // 깊이는 그림 샷에만 쓴다(영상 클립은 쓰지 않는다). 앞 단계가 클립만 남겨 두었으므로 그림 샷을 하나 넣고 본다.
    await page.evaluate(async (img) => {
      const { state, touchShots } = await import('./src/state.js');
      const { newShot } = await import('./src/video/timeline.js');
      state.shots = [newShot({ srcA: img, cameras: ['dolly-in'], duration: 2 })];
      touchShots();
    }, imgA);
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

  await step('[온라인] 캐릭터 이름은 실제 번역 모델을 거쳐도 프롬프트에 남는다', async () => {
    const r = await page.evaluate(async () => {
      window.Translator = undefined; // 브라우저에서 도는 번역 모델만으로
      const c = await import('./src/lib/characters.js');
      const built = await c.castPrompt('@몽이와 @달이가 공원에서 함께 달리기를 한다');
      return { prompt: built.prompt, via: built.translation?.via, cast: built.cast.map((x) => x.nameEn) };
    });
    console.log(`    → ${r.via}: ${r.prompt}`);
    const scene = r.prompt.split('. Mongi is ')[0];
    assert(r.via === 'model', `번역 모델을 쓰지 않음 (${r.via})`);
    assert(/\bMongi\b/.test(scene) && /\bDali\b/.test(scene), '장면 설명에 캐릭터 이름이 남지 않음: ' + scene);
    assert(!/[\u3131-\u318E\uAC00-\uD7A3]/.test(r.prompt) && !/\b[XY]\b/.test(scene), '번역 뒤에 한국어나 자리표(X·Y)가 남음: ' + r.prompt);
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

  await step('[온라인] 목소리 모델이 실제로 글을 읽어 내레이션을 만든다', async () => {
    await resetAudio();
    // 6초짜리 그림 샷 하나를 깔고 1초에 멈춰 둔다
    await page.evaluate(async (img) => {
      const { state, touchShots } = await import('./src/state.js');
      const { newShot } = await import('./src/video/timeline.js');
      state.shots = [newShot({ srcA: img, cameras: ['dolly-in'], duration: 6 })];
      touchShots();
    }, imgA);
    await page.click('.tabs button[data-tab=scene]');
    await page.waitForFunction(() => Math.abs(window.__smoothie.stage.total() - 6) < 0.05);
    await page.evaluate(() => window.__smoothie.stage.seek(1));
    if (await page.locator('#tts-form').isHidden()) await page.click('#scene-tts-open');
    await page.fill('#tts-text', '안녕하세요. 오늘은 날씨가 참 좋아요.');
    await page.selectOption('#tts-voice', 'F1');
    await page.selectOption('#tts-speed', '1.05');
    await page.selectOption('#tts-lang', 'auto');
    const t0 = Date.now();
    const askedSize = await clickAsk('#tts-make');
    assert(/약 400MB/.test(askedSize), '처음 내려받기 전에 크기를 알리지 않음: ' + askedSize);
    await waitToast(/내레이션\(0:0\d\.\d\)을 만들어 0:01\.0 자리에 얹었습니다/, 900000);
    const took = Math.round((Date.now() - t0) / 1000);
    const r = await page.evaluate(async () => {
      const { state } = await import('./src/state.js');
      const a = (await (await import('./src/lib/assets.js')).listAssets()).find((x) => x.meta?.source === 'tts');
      const bytes = await a.blob.arrayBuffer();
      const v = new DataView(bytes);
      const pcm = new Int16Array(bytes, 44);
      const rate = v.getUint32(24, true);
      let first = -1, last = -1, peak = 0;
      for (let i = 0; i < pcm.length; i++) { const x = Math.abs(pcm[i]) / 32767; if (x > peak) peak = x; if (x > 0.01) { if (first < 0) first = i; last = i; } }
      const mix = await (await import('./src/video/audio.js')).renderMix(state.shots, state.audio.tracks);
      const d = mix.getChannelData(0);
      const rms = (t0, t1) => { let s = 0; const i0 = Math.floor(t0 * mix.sampleRate), i1 = Math.floor(t1 * mix.sampleRate); for (let i = i0; i < i1; i++) s += d[i] * d[i]; return Math.sqrt(s / (i1 - i0)); };
      return { id: a.id, meta: a.meta, rate, channels: v.getUint16(22, true), seconds: pcm.length / rate, lead: first / rate, tail: (pcm.length - 1 - last) / rate, peak, before: rms(0.1, 0.9), during: rms(1.1, 2.3), tracks: state.audio.tracks.map((t) => ({ asset: t.asset, start: t.start, volume: t.volume })) };
    });
    console.log(`    → ${r.seconds.toFixed(2)}초 · ${r.rate}Hz · 내려받기까지 ${took}초 · 가장 큰 소리 ${r.peak.toFixed(2)} · 앞 여백 ${r.lead.toFixed(2)}초 · 뒤 여백 ${r.tail.toFixed(2)}초 · 섞은 결과 세기: 얹기 전 ${r.before.toFixed(4)}, 말하는 동안 ${r.during.toFixed(4)}`);
    assert(r.meta.lang === 'ko' && r.meta.voice === 'F1' && r.meta.ext === 'wav' && r.rate === 44100 && r.channels === 1, '목소리 기록이 예상과 다름: ' + JSON.stringify(r.meta));
    assert(r.seconds > 1.5 && r.seconds < 8 && Math.abs(r.meta.duration - r.seconds) < 0.02, `두 문장을 읽은 길이로 보기 어려움 (${r.seconds.toFixed(2)}초)`);
    assert(r.peak > 0.1 && r.peak <= 1, `목소리가 너무 작거나 깨짐 (가장 큰 소리 ${r.peak})`);
    assert(r.lead < 0.1 && r.tail < 0.1, `앞뒤의 조용한 부분이 잘리지 않음 (앞 ${r.lead.toFixed(2)}초, 뒤 ${r.tail.toFixed(2)}초)`);
    assert(r.tracks.length === 1 && r.tracks[0].asset === r.id && r.tracks[0].start === 1 && r.tracks[0].volume === 1, '멈춰 둔 자리(1초)에 얹히지 않음: ' + JSON.stringify(r.tracks));
    assert(r.before < 0.001 && r.during > 0.01, `섞은 결과에서 목소리가 제자리에 없음 (얹기 전 ${r.before}, 말하는 동안 ${r.during})`);
    // 받아 둔 모델을 다시 쓴다. 같은 시드면 같은 소리가 나오고, 목소리를 바꾸면 달라진다. 영어 글은 영어로 읽는다
    const again = await page.evaluate(async () => {
      const { narrate, ttsModelCached } = await import('./src/engines/tts.js');
      const cached = await ttsModelCached();
      const hash = async (b) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', await b.arrayBuffer()))].map((x) => x.toString(16).padStart(2, '0')).join('').slice(0, 16);
      const a = await narrate({ text: '네, 좋아요.', voice: 'F1', seed: 7 });
      const b = await narrate({ text: '네, 좋아요.', voice: 'F1', seed: 7 });
      const c = await narrate({ text: '네, 좋아요.', voice: 'M2', seed: 7 });
      const e = await narrate({ text: 'Good morning.', seed: 7 });
      const f = await narrate({ text: '네, 좋아요.', voice: 'M2', seed: 7, speed: 1.25 });
      return { cached, a: await hash(a.blob), b: await hash(b.blob), c: await hash(c.blob), secs: [a.seconds, c.seconds, e.seconds], fast: f.seconds, lang: e.lang };
    });
    console.log(`    → 같은 시드 ${again.a} = ${again.b} · 다른 목소리 ${again.c} · 길이 ${again.secs.map((s) => s.toFixed(2)).join(' / ')}초 · 빠르게 ${again.fast.toFixed(2)}초 · 영어 글 → ${again.lang}`);
    assert(again.cached, '받아 둔 모델을 알아보지 못함 (다음에도 다시 내려받게 됨)');
    assert(again.a === again.b && again.a !== again.c, '같은 시드인데 소리가 다르거나, 목소리를 바꿔도 같음: ' + JSON.stringify(again));
    assert(again.lang === 'en' && again.secs.every((s) => s > 0.3 && s < 5), '짧은 글의 길이·말이 예상과 다름: ' + JSON.stringify(again));
    // 짧은 대사는 말할 시간이 모자라면 뒷말이 빠진다("네, 좋아요." → "네", 0.34초). 온전하면 0.8초쯤이다 — 귀 대신 길이로 본다
    assert(again.secs[1] > 0.6 && again.fast > 0.6, `짧은 대사의 뒷말이 빠진 것으로 보임 (보통 ${again.secs[1].toFixed(2)}초, 빠르게 ${again.fast.toFixed(2)}초)`);
    await resetAudio();
    await resetShots();
  });

  await step('[온라인] 대본: 진짜 목소리 모델이 캐릭터마다 다른 목소리로 읽고, 자막이 말소리와 맞는다', async () => {
    await resetAudio();
    await resetCaptions();
    // 12초짜리 그림 샷 하나 위에, 목소리가 다른 캐릭터 둘과 내레이션이 차례로 말하는 대본을 얹는다
    await page.evaluate(async (img) => {
      const { state, touchShots } = await import('./src/state.js');
      const { newShot } = await import('./src/video/timeline.js');
      const { saveCharacter, listCharacters, removeCharacter } = await import('./src/lib/characters.js');
      for (const c of listCharacters().filter((x) => ['온몽', '온달'].includes(x.name))) removeCharacter(c.id);
      await saveCharacter({ name: '온몽', desc: 'an orange baby fox', descEn: 'an orange baby fox', voice: 'M2' });
      await saveCharacter({ name: '온달', desc: 'a black cat', descEn: 'a black cat', voice: 'F2' });
      state.shots = [newShot({ srcA: img, cameras: ['dolly-in'], duration: 12 })];
      touchShots();
    }, imgA);
    await page.click('.tabs button[data-tab=script]');
    await page.fill('#script-text', '@온몽: 오늘 날씨 진짜 좋다!\n@온달: 그러게, 우리 산책 갈까?\n둘은 공원으로 걸어갔어요.');
    await page.waitForFunction(() => /말 3줄/.test(document.querySelector('#script-summary').textContent));
    await page.selectOption('#script-voice', 'F5');
    const accept = (d) => d.accept(); // 목소리 모델을 아직 받지 않았으면 받아도 되는지 묻는다
    page.on('dialog', accept);
    const t0 = Date.now();
    await page.click('#script-make');
    await scriptStatus(/말 3줄을 씬빌더의 샷 위에 얹었습니다|멈췄습니다/, 400000);
    page.off('dialog', accept);
    const now = await sceneNow();
    assert(/얹었습니다/.test(await page.textContent('#script-status')), '대본을 만들다 멈춤: ' + (await page.textContent('#script-status')));
    console.log(`    → ${now.tracks.map((t) => `${t.voice} ${t.secs}초 @${t.at}`).join(' · ')} · 만드는 데 ${Math.round((Date.now() - t0) / 1000)}초`);
    assert(now.tracks.map((t) => t.voice).join() === 'M2,F2,F5' && now.tracks.every((t) => t.secs > 0.6 && t.secs < 6), '목소리·길이가 예상과 다름: ' + JSON.stringify(now.tracks));
    assert(now.caps.length === 3 && now.caps.every((c, i) => Math.abs(c.at - now.tracks[i].at) < 0.011 && Math.abs(c.end - c.at - now.tracks[i].secs) < 0.03), '자막의 시작·길이가 말소리와 맞지 않음: ' + JSON.stringify([now.caps, now.tracks]));
    assert(now.tracks.every((t, i) => i === 0 || Math.abs(t.at - (now.tracks[i - 1].at + now.tracks[i - 1].secs + 0.35)) < 0.03), '줄 사이 쉼이 예상과 다름: ' + JSON.stringify(now.tracks));
    // 섞은 소리: 자막이 떠 있는 동안에는 말소리가 있고, 줄 사이는 조용하다
    const rms = await page.evaluate(async (wins) => {
      const { state } = await import('./src/state.js');
      const buf = await (await import('./src/video/audio.js')).renderMix(state.shots, state.audio.tracks);
      const d = buf.getChannelData(0);
      return wins.map(([t0, t1]) => { let s = 0; const a = Math.floor(t0 * buf.sampleRate), b = Math.floor(t1 * buf.sampleRate); for (let i = a; i < b; i++) s += d[i] * d[i]; return Math.sqrt(s / Math.max(1, b - a)); });
    }, [...now.caps.map((c) => [c.at + 0.1, c.end - 0.1]), ...now.caps.slice(0, -1).map((c, i) => [c.end + 0.1, now.caps[i + 1].at - 0.1])]);
    console.log(`    → 말하는 동안 소리 세기 ${rms.slice(0, 3).map((v) => v.toFixed(3)).join(' / ')} · 줄 사이 ${rms.slice(3).map((v) => v.toFixed(4)).join(' / ')}`);
    assert(rms.slice(0, 3).every((v) => v > 0.01) && rms.slice(3).every((v) => v < 0.004), '말소리가 자막 구간에 없거나 줄 사이가 조용하지 않음: ' + rms);
    await page.evaluate(async () => {
      const { listCharacters, removeCharacter } = await import('./src/lib/characters.js');
      for (const c of listCharacters().filter((x) => ['온몽', '온달'].includes(x.name))) removeCharacter(c.id);
      localStorage.removeItem('smoothie:script:v1');
    });
    await resetAudio();
    await resetCaptions();
    await resetShots();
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
