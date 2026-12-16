# Smoothie Studio — 작업 규칙

무료 브라우저 이미지·영상 생성 스튜디오. GitHub Pages에 올라가는 정적 사이트다.

## 반드시 지킬 것

1. **무료만.** 유료 API, 결제, 사용자에게 API 키를 요구하는 기능은 넣지 않는다. 외부 서비스는 키 없이 무료로 쓸 수 있고 CORS가 열려 있을 때만 쓴다.
2. **빌드 과정 없음.** 번들러·프레임워크·npm 의존성 없이 브라우저가 바로 읽는 ES 모듈로만 쓴다. 외부 라이브러리는 `vendor/`에 파일로 두거나(라이선스 파일 포함) 버전을 고정한 CDN 주소로 불러온다.
3. **상대 경로만.** 사이트가 `/smoothie.github.io/` 아래에 올라가므로 `/assets/...` 같은 절대 경로는 깨진다.
4. **화면 글은 한국어, 쉬운 말.** 전문 용어는 괄호로 원어를 곁들인다.
5. **커밋 전에 `npm test`가 모두 통과해야 한다.** 깨진 채로 올리지 않는다. 점검을 끄거나 건너뛰어서 통과시키지 않는다.
6. **기능을 추가하면 점검도 추가한다.** `tests/smoke.mjs`에 단계 하나를 더한다.
7. **확인하지 못한 것은 확인했다고 쓰지 않는다.** README의 "알아 둘 점"과 ROADMAP의 "알려진 문제"에 그대로 적는다.
8. 비밀 값(키, 토큰)은 어떤 파일에도 넣지 않는다.

## 매일 업데이트 순서

1. `ROADMAP.md`를 읽는다.
2. 30분 안쪽으로 조사한다: 무료로 브라우저에서 돌릴 수 있는 새 생성 기술, Flow·Higgsfield의 새 기능. 쓸 만한 것은 ROADMAP에 추가한다.
3. "다음에 할 일"에서 위쪽 항목 1~2개를 골라 구현한다. 하루에 끝낼 수 없으면 쪼갠다.
4. 실제 브라우저로 직접 확인한다(아래 점검 방법). 화면이 바뀌면 스크린샷도 본다.
5. `src/main.js`의 `VERSION`과 `package.json`의 version을 올린다(기능 추가는 0.x.0, 수정은 0.0.x).
6. ROADMAP의 체크박스와 "기록"을 갱신한다. README의 기능 표와 한계도 맞춘다.
7. 지정된 작업 브랜치에 커밋·푸시하고, 열린 PR이 없으면 초안 PR을 만든다. PR이 이미 병합됐으면 최신 `main`에서 브랜치를 다시 시작한다.
8. `main`에 직접 푸시하거나 PR을 병합하는 것은 저장소 주인이 허락했을 때만 한다.

## 점검 방법

```bash
npm test             # 오프라인 (외부 요청 차단, 간이 깊이)
npm run test:online  # AI 깊이 모델을 실제로 내려받아 점검
npm start            # http://127.0.0.1:8080
```

- Playwright의 Chromium을 쓴다. WebGL은 소프트웨어 렌더러로 돌린다:
  `--use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist`
- WebGPU가 필요하면 `--enable-unsafe-webgpu --enable-features=Vulkan --use-vulkan=swiftshader`를 더한다. 이 가상 GPU는 `shader-f16`이 없어서 fp16 모델(SD-Turbo 등)은 돌지 않는다.
- 외부 요청은 `proxy: { server: process.env.HTTPS_PROXY, bypass: '127.0.0.1,localhost' }`로 보낸다.
- 무료 이미지 서버는 개발 환경에서 거의 항상 제한(402)에 걸린다. 점검은 모의 응답(`page.route`)으로 한다.
- 브라우저 안에서는 `window.__smoothie`로 `stage`, `state`, `bus`, `VERSION`을 볼 수 있다.

## 구조

| 위치 | 역할 |
| --- | --- |
| `index.html`, `assets/app.css` | 화면 뼈대와 스타일 |
| `src/main.js` | 시작점, 탭 전환 |
| `src/state.js` | 프로젝트 상태(샷, 출력 설정). localStorage `smoothie:project:v1` |
| `src/lib/` | DOM 도우미, IndexedDB(`smoothie-studio`), 에셋 관리 |
| `src/engines/cloud.js` | 무료 서버 이미지 엔진 (Pollinations, 402/429면 `Retry-After`만큼 대기) |
| `src/engines/sdturbo*.js` | 내 PC 이미지 엔진 (ONNX Runtime Web + WebGPU, 워커) |
| `src/engines/depth*.js` | 깊이 추정 (Depth Anything V2 Small, 워커) + 간이 깊이 + 다듬기 |
| `src/video/camera.js` | 카메라 프리셋, 겹치기, 속도 연출, 안전 줌 계산 |
| `src/video/fx.js` | 시각 효과 프리셋 |
| `src/video/glsl.js` | 셰이더 (깊이 변위 장면 + 후처리) |
| `src/video/renderer.js` | WebGL2 렌더러 |
| `src/video/timeline.js` | 샷 배치, 전환, 시간 → 프레임 |
| `src/video/exporter.js` | WebCodecs로 프레임 단위 인코딩 (MP4/WebM), 안 되면 실시간 녹화 |
| `src/video/sources.js` | 이미지·깊이 불러오기와 캐시 |
| `src/ui/` | 탭별 화면, 공용 미리보기(`stage.js`) |

## 새 기능을 붙일 때

- **카메라 무브**: `camera.js`의 `CAMERA_PRESETS`에 추가하면 UI와 점검에 자동으로 잡힌다.
- **시각 효과**: `fx.js`의 `FX_DEFAULTS`에 키를 더하고, `glsl.js`의 `POST_FS`에 `u` + 첫 글자 대문자 이름의 유니폼을 만든 뒤 `FX_PRESETS`에 추가한다.
- **전환**: `timeline.js`의 `TRANSITIONS`와 `POST_FS`의 `uTrans` 분기.
- **이미지 엔진**: `generate({ prompt, width, height, seed, signal, onStatus })`가 Blob을 돌려주는 객체를 만들어 `image-tab.js`의 엔진 선택에 연결한다.
- 무거운 모델은 워커에서 돌리고, 내려받은 파일은 Cache Storage에 넣어 다시 받지 않게 한다.
