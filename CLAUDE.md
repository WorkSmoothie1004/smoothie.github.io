# Smoothie Studio — 작업 규칙

무료 브라우저 이미지·영상 생성 스튜디오. 빌드 없는 정적 사이트다.

**저장소는 비공개로 쓴다(12/23 주인 결정).** 무료 요금제에서는 비공개 저장소로 GitHub Pages를 띄울 수 없으므로, 주인은 내 PC(윈도우 설치 도구·`tools/serve.py`)에서 쓴다. 보고에서 "사이트에 올라간다"고 쓰지 않는다. 다시 공개해 Pages로 띄울 수 있게 상대 경로 같은 규칙은 그대로 지킨다. 저장소 공개 설정은 개발 환경에서 바꿀 수 없다(설정 쓰기가 막혀 있음) — 주인이 직접 바꾼다. 비공개여도 주인의 실제 캐릭터 이름·그림은 저장소에 넣지 않는다(예시는 몽이·달이).

## 반드시 지킬 것

1. **무료만.** 유료 API, 결제, 사용자에게 API 키를 요구하는 기능은 넣지 않는다. 외부 서비스는 키 없이 무료로 쓸 수 있고 CORS가 열려 있을 때만 쓴다.
2. **빌드 과정 없음.** 번들러·프레임워크·npm 의존성 없이 브라우저가 바로 읽는 ES 모듈로만 쓴다. 외부 라이브러리는 `vendor/`에 파일로 두거나(라이선스 파일 포함) 버전을 고정한 CDN 주소로 불러온다.
3. **상대 경로만.** 사이트가 `/smoothie.github.io/` 아래에 올라가므로 `/assets/...` 같은 절대 경로는 깨진다.
4. **화면 글은 한국어, 쉬운 말.** 전문 용어는 괄호로 원어를 곁들인다.
5. **커밋 전에 `npm test`가 모두 통과해야 한다.** 깨진 채로 올리지 않는다. 점검을 끄거나 건너뛰어서 통과시키지 않는다.
6. **기능을 추가하면 점검도 추가한다.** `tests/smoke.mjs`에 단계 하나를 더한다.
7. **확인하지 못한 것은 확인했다고 쓰지 않는다.** README의 "알아 둘 점"과 ROADMAP의 "알려진 문제"에 그대로 적는다.
8. 비밀 값(키, 토큰)은 어떤 파일에도 넣지 않는다.
9. **외부 무료 서비스가 붙인 로고·워터마크를 지우는 기능은 만들지 않는다.** 무료 이용 조건이다. 로고 없는 결과는 내 PC 엔진 쪽을 키워서 해결한다.

## 매일 업데이트 순서

**저장소 주인 지시(12/20): 당분간 작업 시간(만드는 데 걸리는 시간) 줄이기에만 집중한다.** ROADMAP 「0순위 — 작업 시간 줄이기」에서 고르고, 조사도 그쪽(단계를 줄인 모델, 캐시, 겹쳐 돌리기, 여러 스레드, 하드웨어 인코딩)으로 한다. 줄었다고 쓸 때는 같은 조건에서 전후를 재서 숫자로 적는다.

1. `ROADMAP.md`를 읽는다.
2. 30분 안쪽으로 조사한다: 무료로 브라우저·내 PC에서 생성 시간을 줄이는 기술, Flow·Higgsfield의 새 기능 중 속도와 관련된 것. 쓸 만한 것은 ROADMAP에 추가한다.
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
npm run test:comfy   # 진짜 ComfyUI(127.0.0.1:8188)까지 연결해 점검 (있을 때만)
npm start            # http://127.0.0.1:8080
```

- Playwright의 Chromium을 쓴다. WebGL은 소프트웨어 렌더러로 돌린다:
  `--use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist`
- WebGPU가 필요하면 `--enable-unsafe-webgpu --enable-features=Vulkan --use-vulkan=swiftshader`를 더한다. 이 가상 GPU는 `shader-f16`이 없어서 fp16 모델(SD-Turbo 등)은 돌지 않는다.
- 외부 요청은 `proxy: { server: process.env.HTTPS_PROXY, bypass: '127.0.0.1,localhost' }`로 보낸다.
- 점검 서버(`tests/server.mjs`)는 교차 출처 격리 머리글(`ISOLATION_HEADERS`)을 붙여 내준다 → 점검 페이지는 처음부터 격리돼 서비스 워커를 설치하지 않고, `page.route`가 그대로 듣는다. 격리된 페이지의 **워커 파일**은 머리글이 없으면 막히므로(`ERR_BLOCKED_BY_RESPONSE`) 가짜 워커를 `route.fulfill`로 줄 때 `headers: ISOLATION_HEADERS`를 넣는다. 서비스 워커 길은 `startServer(0, { isolate: false })`로 머리글 없는 서버를 따로 띄워 새 context에서 본다. Playwright의 `serviceWorkers: 'block'`은 `register()`를 아무것도 없이 끝낸다(앱이 그래도 떠야 한다). 저절로 새로 고친 횟수는 `addInitScript`로 새 문서마다 세고(`framenavigated`는 `#` 바뀜도 센다), 서비스 워커가 내준 응답인지는 `response.fromServiceWorker()`로 본다.
- 무료 이미지 서버는 개발 환경에서 거의 항상 제한(402)에 걸린다. 점검은 모의 응답(`page.route`)으로 한다.
- 브라우저 안에서는 `window.__smoothie`로 `stage`, `state`, `bus`, `VERSION`을 볼 수 있다.
- 이 Chromium에는 `Translator`(Chrome 내장 번역기)가 있지만 `availability()`가 끝나지 않는다. 내장 번역기 경로는 `window.Translator`에 모의 객체를 넣어 점검한다.
- 가상 GPU에서 GPU 경로를 굳이 타게 하려면 페이지에서 `window.__smoothieForceGpu = true`를 먼저 넣는다(AI 확대만 해당). 512px 한 장에 10분 가까이 걸리니 결과 비교용으로만 쓴다.
- `page.waitForFunction`에 async 함수를 넘기면 Promise 자체가 참으로 읽혀 바로 통과한다. 조건은 동기 함수로 쓴다.
- 내 PC 연결(ComfyUI)은 모의 서버 `tests/mock-comfy.mjs`로 점검한다. `state.cors`(null이면 진짜 기본값처럼 403), `state.models`, `state.failWith`, `state.pollsBeforeDone`으로 상황을 바꾸고, 단계가 끝나면 원래 값으로 돌려놓는다(다음 단계가 물려받는다).
- **모델 미리 읽기(warmup)는 점검에서 꺼져 있다.** 연결할 때 저절로 작업을 하나 보내 다른 단계의 `mock.state.prompts` 세기를 흔들기 때문이다. 점검 시작 설정(`addInitScript`와 첫 단계)이 `smoothie:comfy:v1`에 `warmup: false`를 넣고, 「내 PC 연결: 연결하면 … 미리 읽어 두고…」 단계만 새 모의 ComfyUI(`startMockComfy()`)로 켜서 본다. 모의 ComfyUI는 `oldComfy`가 아니면 PreviewAny 노드를 준다.
- 모의 ComfyUI의 `state.klein`(FLUX.2 klein 파일 유무), `state.oldComfy`(FLUX.2 노드가 없는 옛 ComfyUI)로 캐릭터 기능의 상황을 바꾼다. `state.cpu`는 그래픽 카드 없이 도는 ComfyUI(`/system_stats`의 장치가 `cpu`), `state.argv`는 ComfyUI를 켤 때 붙인 옵션(진짜 `/system_stats`의 `system.argv`)이다. 모의 서버도 진짜처럼 올리지 않은 그림을 `LoadImage`로 부르면 400을 준다(`example.png`만 처음부터 있다).
- 모의 번역기는 `mockTranslator()`로 넣고, 답은 `setTranslations({원문: 영어})`로 정한다. 캐릭터 프롬프트는 번역하는 동안 `@이름`이 `X`·`Y`로 바뀌어 나가므로 원문도 그 모양으로 적는다. 페이지를 새로 고치면 모의 번역기가 사라지니 다시 넣는다.
- 깊이(AI·간이)는 그림 샷에만 쓴다. 씬빌더에 영상 클립만 있으면 깊이 칩이 비어 있으므로, 깊이를 보는 점검은 그림 샷을 먼저 넣는다.
- 영상 클립 점검은 `tests/fixtures/`의 1초짜리 영상을 갤러리에 올려서 한다(`#gallery-file`에 `setInputFiles`). 앞 절반은 파랑, 뒤 절반은 주황이라 `clipFrame(t)`로 미리보기 색을 읽어 자르기·순서가 맞는지 본다. 내보낸 파일의 색도 같은 식으로 확인한다.
- 소리 점검은 귀 대신 숫자로 한다: `toneWav(hz, 초)`로 한 가지 높이의 음만 나는 WAV를 만들어 올리고, `tones('export' | 'mix', [[hz, t0, t1], …])`로 내보낸 파일(또는 섞은 결과) 속 그 음의 세기를 구간별로 잰다. 클립의 소리는 440Hz(세기 0.125). 영상 끝에서 잘리는 소리는 마지막 1초 동안 줄어드니 그 구간을 "그대로"라고 보지 않는다. 끝나면 `resetAudio()`.
- `AudioEncoder`는 https나 localhost에서만 있다(`about:blank`에서는 undefined). 이 Chromium(리눅스)은 AAC(`mp4a.40.2`)를 만들지 못하고 Opus만 된다 → MP4에도 Opus가 들어간다. AAC 경로는 여기서 돌지 않으니 됐다고 쓰지 않는다. H.264를 못 쓰는 브라우저(WebM 경로)는 `VideoEncoder.isConfigSupported`를 잠깐 바꿔 흉내 낸다(끝나면 되돌린다).
- 내레이션(글 → 목소리)의 진짜 모델은 `[온라인]` 단계에서만 돈다(398MB를 받는다). 오프라인 점검은 워커 자리에 가짜를 끼운다: `page.route('**/src/engines/tts.worker.js', …)`로 660Hz 음을 돌려주는 워커를 내주고 페이지를 새로 고친다(워커는 한 번 만들면 계속 쓰기 때문). 가짜 워커는 받은 일을 `BroadcastChannel('tts-mock')`로 알려 준다. 끝나면 `unroute` 하고 다시 새로 고친다.
- **페이지를 새로 고친 단계는 씬빌더 탭을 한 번 열어 두고 끝낸다.** 새로 고치면 미리보기(`stage.mode`)가 `draft`로 돌아가, 뒤 단계의 `stage.total()`이 씬빌더 전체가 아니라 샷 하나의 길이를 돌려준다.
- `confirm()` 창이 뜨는 단추는 `clickAsk(선택자, 받아들일지)`로 누른다(창에 답하는 일을 누르기 **전에** 걸어 두고, 창의 글을 돌려준다). `page.waitForEvent('dialog')`를 걸고 `page.click`을 기다리는 식은 쓰지 않는다 — 창이 누르는 도중에 뜨면 click이 끝나지 않아 30초 뒤 멈추고, 열린 창 때문에 뒤 단계까지 멈춘다(12/19 온라인 점검에서 실제로 걸림). 내레이션·대본·목소리 들어 보기는 목소리 모델을 받아 두지 않았으면 만들기 전에 한 번 묻는다.
- 목소리가 맞는 말을 하는지는 귀 대신 음성 인식으로 본다: 만든 WAV를 Whisper(small)에 넣어 되받아 적은 글을 넣은 글과 견준다(자동 점검에는 없다 — 모델이 1GB). 개발 환경에서는 Hugging Face 파이썬 내려받기가 멈추므로 모델 파일을 curl로 `huggingface.co/<저장소>/resolve/main/<파일>`에서 받아 폴더째 읽히고 `HF_HUB_OFFLINE=1`로 돌린다. 44.1kHz → 16kHz는 `scipy.signal.resample_poly`로 직접 바꾼다(torchaudio 없음). 되받아 적은 글은 숫자를 숫자로 적고 소리가 같은 말을 다르게 적으니, 다르다고 바로 목소리 탓으로 쓰지 않는다.
- 자막이 화면에 찍혔는지는 `captionInk(t)`로 본다: 자막을 켰을 때와 껐을 때의 미리보기에서 흰 점 수의 차이를 위·가운데·아래 띠별로 센다. 자막은 함께 실은 글꼴로 그리지만 못 읽으면 PC 글꼴로 바뀌므로, 글자 모양·줄 수에 기대는 점검은 쓰지 않는다. 글꼴을 못 읽는 경우는 `page.route('**/vendor/fonts/**', r => r.abort())` 뒤에 새로 고쳐서 본다(글꼴은 한 번 읽으면 계속 쓰기 때문). 내려받는 파일 이름에 한글을 넣으면 이 Chromium은 이름을 `download`로 바꾼다 → 파일 이름은 영문으로 준다.
- 대본 점검은 가짜 목소리 워커 `MOCK_TTS_SCRIPT`를 쓴다: 길이가 `0.6 + 0.08 × 글자 수`초로 정해져 있어 샷 길이·시작 시각을 숫자로 맞춰 볼 수 있고, 여자 목소리(F)는 660Hz·남자 목소리(M)는 330Hz 음을 내 누가 말했는지 `tones()`로 가린다. '천천히'가 든 줄은 끝나지 않는다(멈추기 점검용). 씬빌더에 올라간 것은 `sceneNow()`(샷·소리·자막을 타임라인 시각으로), 화면 안내는 `scriptStatus(정규식)`으로 본다. 대본의 장면 그림은 단계 안의 모의 서버(`scriptCloud`, `box.failAt`번째 요청에 400)로 받는다.
- 점검에서 내보낸 영상 파일의 장면을 읽을 때도 `frameShown(v, t)`를 찾아가기 전에 걸어 두고 `seeked` 뒤에 기다린 다음 그린다. `seeked` 직후에 바로 그리면 드물게 검은 화면이 읽힌다(12/19에 한 번 걸림).
- AI 영상 탭의 그리는 횟수(`#ai-steps`)는 접힌 「고급 설정」 안에 있어 `page.fill`이 기다리다 멈춘다. `setSteps(n)`으로 넣는다.
- 무료 이미지 서버 모의 응답(`cloudRoute`)은 필요한 단계에서만 `page.route(CLOUD_URL, cloudRoute)`로 켜고 끝나면 끈다.
- 점검이 멈추면 그때 화면에 떠 있던 안내와 실패한 요청이 함께 찍힌다.
- 진짜 ComfyUI로 볼 때는 `python main.py --cpu --enable-cors-header http://127.0.0.1:8080`으로 켜고 `npm run test:comfy`. 모델 없이도 "연결 시험" 워크플로(LoadImage → RepeatImageBatch → CreateVideo → SaveVideo)는 돈다. FLUX.2 klein 파일이 있으면 캐릭터 실물 점검 단계가 하나 더 돈다(CPU로 3분쯤).
- 개발 환경은 그래픽 카드가 없고 메모리 15GB를 모든 작업이 함께 쓴다. FLUX.2 klein(약 12GB)은 CPU로 돈다(512px 2분 30초). 큰 모델을 한도 없이 돌리다 메모리가 다 차면 개발 환경이 통째로 다시 켜진다. **큰 모델은 메모리 한도를 건 칸(cgroup) 안에서 돌린다**: 내 셸의 cgroup(`/proc/self/cgroup`의 memory 줄) 아래에 하위 칸을 만들고 `memory.limit_in_bytes`·`memory.memsw.limit_in_bytes`를 12~13GB로 준 뒤, ComfyUI를 그 칸에 넣고(`echo $$ > …/cgroup.procs`) `oom_score_adj`를 1000으로 올려 켠다. 한도를 넘으면 ComfyUI만 꺼진다. 한도를 올릴 때는 memsw 먼저, 내릴 때는 limit 먼저.
- Wan 2.2(18GB)는 `--fp8_e4m3fn-unet --cache-none`으로 켜야 CPU에서 읽힌다. 12/17에 448×256·25장·12번을 끝까지 돌렸다(27분, 메모리 8.6GB). 결과는 0.3초 뒤부터 그림이 뭉개졌다. 같은 날 640×640·25장·20번은 1시간 28분(메모리 11.2GB, 한도 13GB)에 끝났고 1초 내내 캐릭터 생김새가 유지됐다. 크기와 횟수 중 무엇이 갈랐는지는 모른다. 1초보다 긴 길이·720p는 돌려 보지 못했다. 돌려 보지 않은 것을 됐다고 쓰지 않는다. 큰 모델이 도는 동안 자동 점검을 함께 돌리면 둘 다 느려지고, 타이밍에 기대는 점검이 드물게 흔들린다.
- 실제 사이트 주소(https)에서 내 PC로 가는 요청은 Chrome의 "로컬 네트워크 연결" 허용에 걸린다. 흉내 내려면 `page.route('https://worksmoothie1004.github.io/**')`로 로컬 파일을 대신 내주고(`.mjs`·`.js`의 MIME 형식 포함) `context.grantPermissions(['local-network-access'])`를 준다. 헤드리스는 허용 창을 띄우지 못해 허용 없이는 그냥 막힌다.
- **페이지를 열기만 해서는 내 PC로 요청을 보내지 않는다**(공개 주소에서 허용 창이 갑자기 뜬다). 사용자가 누른 뒤이거나 이미 허용된 경우에만 보낸다 — `localAccessState()`로 확인.
- 윈도우 설치 도구 점검에는 `python3`이 필요하다. 개발 환경에는 윈도우도 PowerShell도 없다(PowerShell 배포 저장소는 네트워크가 막는다. 다른 길로 구하려 하지 않는다). 그래서 `install.ps1`·`.bat`은 **돌려 보지 못한 채로 남아 있다** — 고칠 때마다 README·ROADMAP의 "확인하지 못한 것"을 그대로 둔다. 대신 점검이 깨지기 쉬운 곳을 본다: `.bat`은 영문·CRLF, `.ps1`은 UTF-8 BOM·CRLF(편집기로 고친 뒤 BOM·CRLF가 빠졌는지 확인), PowerShell 5.1이 모르는 문법(`??` `?.` `&&` `||`) 없음, 괄호 짝, 그래픽 카드 이름 가리는 식. 문법은 `@vscode/tree-sitter-wasm`의 PowerShell 문법을 임시 폴더에 받아 볼 수 있다(숫자 뒤 `GB`, 혼자 있는 `-` 인자는 오류로 본다 → 피해서 쓴다).
- `setup.py`·`serve.py`는 ComfyUI 묶음판의 파이썬으로 돈다. 그 파이썬은 스크립트 옆의 다른 파일을 불러오지 못하므로(`python313._pth`) 파일 하나에 기본 기능만으로 쓴다. 화면에 찍는 글자는 cp949에 있는 것만 쓴다(✔ 같은 기호는 쓰지 않는다).
- CDN에서 받는 실행 엔진(ONNX Runtime, Transformers.js)이 필요한 기능은 오프라인 점검에서 "실패해도 앱이 멈추지 않는지"를 보고, 실제 동작은 `[온라인]` 단계로 본다.

## 구조

| 위치 | 역할 |
| --- | --- |
| `index.html`, `assets/app.css` | 화면 뼈대와 스타일 |
| `src/main.js` | 시작점, 탭 전환. 맨 앞에서 `ensureIsolation()`(`src/lib/isolation.js`)을 부른다 |
| `coi-sw.js`, `src/lib/isolation.js` | 교차 출처 격리(여러 스레드). 서비스 워커는 **이 사이트 파일에만** COOP `same-origin`·COEP `credentialless`를 붙이고 다른 사이트 요청은 건드리지 않는다. 처음 한 번 새로 고치고, 무엇이든 실패하면 스레드 하나로 그냥 뜬다(앱이 뜨는 것을 막지 않는다) |
| `src/state.js` | 프로젝트 상태(샷, 출력 설정, 얹은 소리 `state.audio.tracks`, 자막 `state.captions`). localStorage `smoothie:project:v1`. 소리를 바꾸면 `touchAudio()`, 자막을 바꾸면 `touchCaptions()`. `touchShots()`는 없어진 샷에 묶여 있던 소리·자막을 함께 지운다 |
| `src/lib/` | DOM 도우미, IndexedDB(`smoothie-studio`), 에셋 관리 |
| `src/lib/characters.js` | 캐릭터 보관함(localStorage `smoothie:characters:v1`): 이름 규칙·로마자 표기, 프롬프트의 `@이름` 찾기, 엔진에 보낼 영어 프롬프트 조립(`castPrompt`). 캐릭터의 목소리(`voice`·`speed`, 비우면 자동)와 `voiceOf(캐릭터)` |
| `src/lib/script.js` | 대본 읽기(DOM 없음): `parseScript(글, 캐릭터들)` → 장면(`prompt`)과 줄(`say`·`pause`), `remainingScript()`(멈춘 자리부터 남은 대본), `estimateSeconds()`. 규칙은 파일 맨 위 주석 |
| `src/engines/cloud.js` | 무료 서버 이미지 엔진 (Pollinations, 402/429면 `Retry-After`만큼 대기) |
| `src/engines/sdturbo*.js` | 브라우저 안 이미지 엔진 (ONNX Runtime Web + WebGPU, 워커) |
| `src/engines/comfy.js` | 내 PC의 ComfyUI 연결: 주소·설정 저장(localStorage `smoothie:comfy:v1`), 연결 확인과 원인 가리기, 그림 올리기, 작업 보내기·진행·취소·결과 받기 |
| `src/engines/comfy-workflows.js` | ComfyUI에 보낼 작업 구성(API 형식): Wan 2.2 5B 그림→영상, FLUX.2 klein 4B 글→그림·기준 그림 보고 그리기, 체크포인트 글→그림, 연결 시험, 내 워크플로 읽기·자리 바꿔 끼우기 |
| `src/engines/comfy-image.js` | 이미지 탭의 「내 PC (ComfyUI)」 엔진. `@캐릭터`가 있으면 기준 그림을 올리고 FLUX.2 klein 으로 그린다 |
| `src/engines/depth*.js` | 깊이 추정 (Depth Anything V2 Small, 워커) + 간이 깊이 + 다듬기 |
| `src/engines/translate*.js` | 한국어 프롬프트 → 영어 (Chrome 내장 번역기 → opus-mt-ko-en 워커 → 원문 순서로 시도). 낱말 사전(`GLOSSARY`) 포함 |
| `src/engines/tts*.js` | 내레이션(글 → 목소리). `tts-text.js`(글 다듬기·조각 나누기·WAV 만들기 — DOM 없이 워커와 화면이 함께 쓴다), `tts.worker.js`(Supertonic 3을 ONNX Runtime Web·WASM으로. 받은 파일은 Cache Storage `smoothie-tts-v1`), `tts.js`(`narrate()` → WAV Blob, `narrationProblem()`, `ttsModelCached()`). 마지막에 고른 목소리·빠르기는 localStorage `smoothie:tts:v1` |
| `src/engines/upscale*.js` | AI 확대 (Real-ESRGAN, ONNX Runtime Web 워커). 조각으로 나눠 처리 |
| `src/engines/gpu.js` | 쓸 만한 GPU 고르기. 소프트웨어 흉내 GPU는 CPU(WASM)보다 느려서 제외한다 |
| `vendor/models/` | 사이트에 함께 싣는 작은 모델 (지금은 AI 확대 모델 4.9MB). `tools/`에 변환 스크립트 |
| `vendor/fonts/` | 사이트에 함께 싣는 글꼴 (자막용 Pretendard ExtraBold, SIL OFL 1.1). 라이선스 파일과 출처·해시(`README.md`)를 함께 둔다. `captions.js`의 `loadCaptionFont()`가 `Smoothie Caption`이라는 이름으로 읽어 쓴다 |
| `src/video/camera.js` | 카메라 프리셋, 겹치기, 속도 연출, 안전 줌 계산 |
| `src/video/fx.js` | 시각 효과 프리셋 |
| `src/video/glsl.js` | 셰이더 (깊이 변위 장면 + 후처리) |
| `src/video/renderer.js` | WebGL2 렌더러. `setSource`는 그림·영상 요소를 받고, 영상은 `updateSource`로 장면마다 다시 올린다 |
| `src/video/timeline.js` | 샷 배치, 전환, 시간 → 프레임. 그림 샷(`newShot`)과 영상 클립 샷(`newClipShot`, `kind: 'clip'`, 앞 자르기 `clipStart`·길이 `duration`·소리 크기 `volume`), 얹는 소리(`newTrack`: `asset`·`start`·`volume`·`loop`) |
| `src/video/audio.js` | 소리. 풀기(`decodeAudio`·`audioOf` — 영상 파일 속 소리 포함), 계획(`buildPlan(shots, tracks)` → 조각 목록), 미리 듣기(`AudioPreview`, 스테이지가 `stage.audio`로 들고 있고 재생 중에는 `clock()`이 타임라인을 이끈다), 내보낼 소리 만들기(`renderMix`, 날 소리가 없으면 null). 미리 듣기와 내보내기는 같은 계획과 같은 `schedule()`을 쓴다 — 한쪽만 고치지 않는다 |
| `src/video/exporter.js` | WebCodecs로 프레임 단위 인코딩 (MP4/WebM), 안 되면 실시간 녹화(소리 없음). `audio`(AudioBuffer)를 주면 `pickAudioCodec`으로 고른 형식(MP4: AAC → Opus, WebM: Opus)으로 인코딩해 영상 조각 사이에 시각 순서대로 끼운다 |
| `src/video/captions.js` | 자막. 자리 잡기(`placeCaptions(captions, layout(shots).items)` — 샷에 묶인 자막은 그 샷의 시작을 더한다), 지금 보일 자막(`captionAt`), 줄 나누기·그리기(`drawCaption` — 2D 캔버스에 그려 `renderer.setOverlay`·`drawOverlay`로 화면 위에 덮는다), SRT(`toSrt`). 미리보기·내보내기·썸네일이 `stage._drawCaption` 한 길로 그린다 — 한쪽만 고치지 않는다 |
| `src/lib/util.js`의 `frameShown(video, t)` | 영상이 그 시각의 장면을 실제로 올릴 때까지 기다린다. `seeked` 직후에 바로 그리면 바쁜 PC에서 옛 장면이 찍힌다. 찾아가기 **전에** 걸어 두고 `seeked` 뒤에 기다린다 |
| `src/video/sources.js` | 이미지·깊이·영상 클립 불러오기와 캐시. 내보낼 때는 `seekVideos(frame)`로 정확한 시각을 찾아간 뒤 그리고, 미리보기는 `syncVideos(frame, playing)`로 맞춘다 |
| `src/ui/` | 탭별 화면, 공용 미리보기(`stage.js`). `ai-tab.js`가 AI 영상(내 PC 연결) 탭, `character-tab.js`가 캐릭터 탭, `script-tab.js`가 대본 탭(장면마다 `generateImage()` → 줄마다 `narrate()` → `commit()`이 샷·목소리·자막을 한꺼번에 올린다. 설정은 localStorage `smoothie:script:v1`) |
| `tools/windows/` | 윈도우 설치 도구. `install.bat`(두 번 누르는 파일) → `install.ps1`(그래픽 카드 확인, ComfyUI 공식 묶음판 받아 풀기) → `setup.py`(묶음판의 파이썬으로 실행: 모델 받기·해시 확인, 앱 복사, 켜는 파일 `Smoothie-Start.bat` 만들기) |
| `tools/serve.py` | 파이썬 기본 기능만 쓰는 앱 서버(127.0.0.1:8790). 설치 도구가 앱 폴더에 함께 복사한다 |
| `tests/mock-comfy.mjs`, `tests/fixtures/` | 점검용 모의 ComfyUI 서버와, 진짜 ComfyUI가 만든 3KB 영상(앞 절반 파랑·뒤 절반 주황), 소리가 든 1초 영상 `clip-tone.webm`(초록 화면 + 440Hz, ffmpeg로 만듦) |

## 새 기능을 붙일 때

- **카메라 무브**: `camera.js`의 `CAMERA_PRESETS`에 추가하면 UI와 점검에 자동으로 잡힌다.
- **시각 효과**: `fx.js`의 `FX_DEFAULTS`에 키를 더하고, `glsl.js`의 `POST_FS`에 `u` + 첫 글자 대문자 이름의 유니폼을 만든 뒤 `FX_PRESETS`에 추가한다.
- **전환**: `timeline.js`의 `TRANSITIONS`와 `POST_FS`의 `uTrans` 분기.
- **이미지 엔진**: `generate({ prompt, width, height, seed, signal, onStatus, refs })`가 Blob을 돌려주는 객체를 만들어 `image-tab.js`의 엔진 선택에 연결한다. 캐릭터 기준 그림을 볼 수 있는 엔진이면 `referenceReady()`가 true를 돌려주게 하고, `refs`(Blob 배열, 프롬프트의 image 1·image 2 순서)를 받아 쓴다. 볼 수 없는 엔진은 `refs`를 무시하면 된다(프롬프트에 생김새 설명이 붙어서 온다).
- **캐릭터가 나오는 프롬프트**: 직접 조립하지 말고 `generateImage()`(이미지)나 `castPrompt()`(그 밖)를 거친다. 이름은 번역하는 동안 `X`·`Y`·`Z`·`W`로 지키고, 번역이 이름을 빠뜨리면 앞에 덧붙인다.
- **씬빌더에 넣을 수 있는 것**: 갤러리의 영상은 `addClipToScene(asset, { clipStart })`(`src/ui/cards.js`)로 넣는다. 소리(`kind: 'audio'` 에셋, `addAudioAsset`)는 `addTrackToScene(asset)`으로 얹는다 — 만든 소리(내레이션·음악)도 소리 에셋으로 갤러리에 넣고 이 길을 탄다. 클립 샷은 깊이·카메라를 쓰지 않는다(평평한 깊이 `FLAT_DEPTH`).
- **샷에 묶이는 소리·자막**: 소리 조각(`newTrack`)과 자막(`newCaption`)에 `shot`(샷 id)을 주면 `start`·`end`가 그 샷의 시작에서 잰 시간이 된다(`anchorOf(item, layout(shots).items)`). 샷을 옮기면 따라가고, 샷을 지우면 `touchShots()`가 함께 지운다. 화면(씬빌더)은 타임라인 시각으로 보여 주고 고칠 때 다시 샷 기준으로 바꿔 적는다. 대본처럼 "이 장면에 딸린 것"은 묶고, 손으로 얹는 것은 묶지 않는다(`shot: null`).
- **샷의 내용만 바꿀 때는 샷을 지우고 새로 넣지 않는다.** 샷 id가 바뀌면 묶인 목소리·자막이 함께 지워진다. 씬빌더의 「다시 그리기」(`runRedraw`)처럼 `shot.srcA`만 바꾸고 `touchShots()`를 부른다. 장면 그림의 크기는 `sizeIdForAspect(state.output.aspect)`로 고른다.
- **대본 형식을 바꾸면** `src/lib/script.js`의 규칙과 대본 탭의 도움말(`.script-help`)·예시(`exampleScript()`)·README의 예시를 함께 고친다. 한 줄이 48자를 넘으면 문장 단위로 나눠 자막이 길어지지 않게 한다.
- **만든 목소리**: `narrate()`의 결과를 `addNarrationAsset(result, 글)`로 갤러리에 넣고 `addTrackToScene(asset, { start, volume, quiet })`로 얹는다. 목소리 모델·목소리 목록을 바꾸면 `tts.worker.js`의 `REPO`(판을 고정한 주소)·`MODELS`(파일 크기)와 `tts.js`의 `TTS_VOICES`·`TTS_MODEL_MB`를 같이 고친다. 모델 라이선스(OpenRAIL-M)의 쓰임 제한 안내(화면의 `.tts-note`, README)는 지우지 않는다. 화면에 내놓는 말(언어)은 실제로 만들어 음성 인식으로 되받아 적어 본 것만 넣는다. 조각의 길이 계산(`tts.worker.js`의 `PAD`·`SHORT_EXTRA`)을 건드리면 짧은 대사("네, 좋아요." "응, 알았어." 같은 한 음절 + 쉼표 + 한 낱말)를 목소리 여럿·빠르기 셋으로 만들어 되받아 적어 본다 — 시간이 모자라면 뒷말이 통째로 빠지는데 오류 없이 지나간다.
- **빠른 영상(FastWan)**: `comfy-workflows.js`의 `FAST_WAN_FILE`·`FAST_SIGMAS`·`FAST_STEPS`. LoRA를 원래 5B 모델에 덧입히고 `SamplerCustomAdvanced`(RandomNoise · CFGGuider cfg 1 · KSamplerSelect lcm · ManualSigmas)로 그린다. 그리는 지점은 FastWan 설명서의 `1000,757,522`를 그대로 옮긴 것이니 바꾸면 실물로 다시 확인한다. 파일을 바꾸면 `tools/windows/setup.py`의 영상 묶음도 고친다(점검이 `WAN_FILES` + `FAST_WAN_FILE`과 맞춰 본다). 모의 ComfyUI는 `state.fast`로 파일 유무를 바꾼다. LoRA 대신 FastWan을 미리 합친 모델 파일(이름에 `fastwan`)이 있으면 `{ unet }`으로 그 파일을 그대로 쓴다(`FAST_UNET` — 원래 모델 자리에는 고르지 않는다). 모의 ComfyUI는 `state.fastUnet`. CPU에서 LoRA를 덧입히면 메모리가 크게 늘어 13GB 한도를 넘는다(12/20) — 실물로 잴 때는 LoRA를 미리 합친 파일을 쓴다. 빠르게(CFG 1)일 때는 부정 프롬프트를 읽지 않고 `CFGGuider`의 `negative`에 긍정 프롬프트 결과를 그대로 넣는다(ComfyUI가 CFG 1이면 부정 쪽을 쓰지 않는다).
- **빠른 영상 풀기(작은 VAE)**: `comfy-workflows.js`의 `TAE_FILE`(`lighttaew2_2.safetensors`, `models/vae_approx`). ComfyUI 기본 `VAELoader`가 파일 이름(확장자 뺀 부분이 `lighttaew2_2`)으로 종류를 가리므로 이름을 바꾸거나 하위 폴더에 넣으면 못 읽는다. 마지막 `VAEDecode`만 작은 VAE를 쓰고, 시작 그림을 넣는 `Wan22ImageToVideoLatent`는 원래 VAE를 쓴다. 모의 ComfyUI는 `state.tae`. 화면 선택은 `ui.decode`('fast'·'clean', localStorage `smoothie:comfy:v1`의 `decode`).
- **그래픽 카드 없는 PC(CPU)**: ComfyUI는 `--cpu`면 32비트로 계산한다. 켤 때 `comfy-workflows.js`의 `CPU_FLAGS`(`--fp8_e4m3fn-unet --cache-none`)를 함께 붙여야 16GB PC에서 메모리가 넘치지 않는다 — 윈도우 설치 도구의 `setup.py` `CPU_FLAGS`도 같은 옵션이고 점검이 맞춰 본다. 앱은 `/system_stats`의 `system.argv`로 옵션이 빠졌는지 보고 AI 영상 탭(`#ai-cpu-flags`)에 알린다. 캐릭터 기준 그림은 `refMegapixelsFor(설정, 장치)`(「자동」이면 CPU 0.1MP·그 밖 1MP — 12/26에 0.25에서 내림, 기준 그림 조각이 그릴 장면 뒤에 붙어 그리는 계산을 늘리기 때문)와 `fitRefMegapixels(원하는 크기, 가로, 세로)`(원래 크기보다 키우지 않음)로 읽는 크기를 정해 `kleinImage`에 그림마다 넘긴다. 12/23 실물(720×1280, 512×512 기준 그림 둘, CPU)에서 1MP로 키우면 29분 10초, 원래 크기면 11분 13초였다. 장면 그림은 `imageSizeFor(가로, 세로, 설정, 장치)`가 CPU면 3/4(`CPU_IMAGE_SCALE`, 16의 배수)로 줄인다 — `generateImage`가 크기를 직접 받지 않았을 때만(`fit`) 줄이고, AI 영상 첫 장면처럼 크기를 정해 부른 그림은 그대로다. 설정은 localStorage `smoothie:comfy:v1`의 `cpuSize`('full'이면 줄이지 않음). 12/23 실물: 720×1280 648.7·682.8초 → 544×960 482.6초. CPU에서 FastWan LoRA를 덧입히면 메모리가 넘치므로 설치 도구가 `merge_fastwan()`으로 원래 모델에 미리 합친 fp8 파일(`wan22-5b-fastwan-merged-fp8.safetensors`)을 만든다(`FAST_UNET`이 고른다). 캐릭터 그림의 글 이해 모델은 CPU면 작은 판(`KLEIN_CLIP_SMALL`, `qwen_3_4b_fp4_flux2.safetensors` 3.6GB)을 받고(`setup.py`의 `CPU_SMALLER`·`catalog_for()` — 점검이 `--print-models --gpu cpu`와 `kleinFilesFor('cpu')`를 맞춰 본다), 둘 다 있으면 `findKleinModels`가 CPU에서는 작은 판, 그 밖에는 원래 판을 고른다(작은 판을 그래픽 카드에서 돌려 본 적 없음). 모의 ComfyUI는 `state.kleinSmall`. 12/25 실물: 원래 판은 13GB 칸에서 그림마다 약 10GB를 디스크에서 다시 읽었고 작은 판은 0.
- **EasyCache(ComfyUI 기본 노드, 앞 단계와 비슷한 계산 건너뛰기)는 Wan 2.2 5B에 넣지 않는다.** 12/22 실물(마트 그림 640×640·25장·20번, 기본값 문턱 0.2)에서 20번 중 3번을 건너뛰어 그리는 시간이 3579초 → 3180초(11%)였지만, 8번째 장면부터 그림이 겹쳐 보이고 뭉개졌다. 원인은 모른다. 다시 보려면 같은 조건의 끈 결과와 장면을 나란히 놓고 본다.
- **모델 미리 읽기(첫 작업 빠르게)**: 연결하면 진짜 작업 구성에서 읽기 노드(`UNETLoader`·`CLIPLoader`·`VAELoader`·`LoraLoaderModelOnly`)만 떼어 PreviewAny에 이은 작업(`comfy-workflows.js`의 `wanWarmup`·`kleinWarmup`)을 `comfy.js`의 `warmUp(kind, key, makeWorkflow)`로 보낸다. 진짜 작업과 읽기 노드의 입력이 같아야 ComfyUI가 결과를 다시 쓴다(`--cache-none` 없이 켰을 때 — 진짜 ComfyUI에서 `execution_cached`로 확인). 작업 구성(빠르게·풀기·모델 파일)을 바꾸면 미리 읽기도 같은 함수에서 나오므로 따로 고칠 것이 없다. 진짜 작업의 그리기·풀기 노드를 미리 읽기에 넣지 않는다 — `--cache-none`이면 그 계산을 진짜 작업이 다시 한다(12/24: 그리기 한 번 넣은 판 73.1초 vs 읽기만 8.2초). 페이지를 열기만 해서는 보내지 않는다(연결된 뒤에만). 새로 미리 읽을 곳을 붙이면 연결 뒤·탭을 열 때 부르고, 상태 줄은 `comfy:warm` 소식과 `warmMessage()`로 그린다.
- **대본의 장면 번역 미리 하기**: `image-tab.js`의 `prepareImagePrompt()`가 그리기 전 준비(캐릭터 기준 그림 고르기·번역·그림체)만 하고, `generateImage({ prepared })`가 그것을 받아 그린다. 준비한 것의 프롬프트·그림체·엔진이 다르면 쓰지 않고 다시 한다. 엔진에 보내는 프롬프트를 바꾸고 싶으면 `prepareImagePrompt()` 한 곳만 고친다. 모의 번역기는 `window.__translateDelay`(ms)로 느리게, `window.__translateLog`로 언제 옮겼는지 본다.
- 진짜 ComfyUI의 결과 두 개가 같은지는 파일 바이트가 아니라 `ffmpeg -f framemd5`(풀어 낸 장면)로 본다. `SaveVideo`가 작업 기록을 파일에 넣어 장면이 같아도 바이트가 다르다.
- **AI 영상의 크기·길이·초안·조각 수**: `comfy-workflows.js`의 `VIDEO_SIZES`·`VIDEO_LENGTHS`·`DRAFT_SIZES`·`VIDEO_PARTS`. Wan 2.2 5B는 가로·세로가 32의 배수여야 한다. 초안 크기는 480p급 아래로 내리지 않는다(448×256은 실제 모델에서 그림이 뭉개졌다).
- **내 PC(ComfyUI) 작업 프리셋**: `comfy-workflows.js`에 API 형식 그래프를 돌려주는 함수를 더하고, 필요한 노드·모델 파일을 `connectComfy()`의 `object_info` 목록과 `findWanModels()` 같은 확인 함수로 먼저 검사한다. 노드 이름과 입력 이름은 짐작하지 말고 ComfyUI 소스나 `/object_info` 응답으로 확인한다(선택 목록은 `[[값…], {…}]`과 `["COMBO", {options}]` 두 모양이 있다). ComfyUI(GPL-3.0)의 코드는 이 저장소에 넣지 않는다.
- **내 PC용 모델 파일을 바꾸거나 더하면** `tools/windows/setup.py`의 `MODELS`도 같이 고친다(파일 이름·폴더·주소·크기·SHA-256). 크기와 해시는 Hugging Face의 `/api/models/<저장소>/tree/main/<폴더>` 응답(`lfs.size`, `lfs.oid`)에서 읽는다. 점검이 앱의 목록과 맞춰 본다.
- 무거운 모델은 워커에서 돌리고, 내려받은 파일은 Cache Storage에 넣어 다시 받지 않게 한다.
- **글꼴을 더하면** `vendor/fonts/`에 파일을 고치지 않고 그대로 싣고 라이선스 파일·출처·SHA-256을 `vendor/fonts/README.md`에 적는다. SIL OFL 글꼴은 고쳐서(부분 집합 포함) 실으면 이름을 바꿔야 하니 그대로 싣는다. 그리기 전에 `loadCaptionFont()`처럼 읽기를 기다리고, 그림 캐시 열쇠에 읽혔는지를 넣는다(읽히기 전 그림이 남지 않게).
- 모델이 몇 MB 수준으로 작고 라이선스가 허락하면 `vendor/models/`에 함께 싣는다(외부 저장소가 사라져도 동작). 출처·해시·변환 방법을 `tools/`에 남긴다. 내려받은 가중치(pickle)는 torch로 바로 열지 말고 제한된 unpickler로 읽는다.
- GPU를 쓸 때는 `pickGpuAdapter()`로 고른다. `'gpu' in navigator`만 보면 소프트웨어 GPU를 진짜로 착각한다.
