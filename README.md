# 🥤 Smoothie Studio

돈 한 푼 안 쓰고 이미지와 영상을 만드는 브라우저 스튜디오입니다.
가입·결제·API 키·워터마크가 없고, 영상은 전부 내 컴퓨터의 브라우저 안에서 렌더링됩니다.

![영상 스튜디오 화면](docs/screenshot-video.jpg)

## 무엇을 할 수 있나

### 🖼 이미지 만들기
- **무료 서버 엔진** — 프롬프트를 넣으면 공개 무료 서버(Pollinations)가 그림을 그려 줍니다. 키가 필요 없습니다.
- **내 PC 엔진 (실험)** — SD-Turbo 모델을 브라우저(WebGPU)에서 직접 돌립니다. 처음 한 번 약 2.4GB를 내려받고, 이후에는 인터넷 없이도 됩니다.
- 스타일 12종, 화면비 5종, 시드 고정, 갤러리 저장.

### 🎬 영상 만들기
이미지 한 장을 AI가 깊이(앞뒤 거리)로 분석해 입체 장면으로 바꾼 뒤, 가상 카메라를 움직여 촬영합니다.

| 기능 | 설명 |
| --- | --- |
| 이미지 → 영상 | 사진·그림 한 장에 카메라 움직임을 입혀 영상으로 |
| 시작·끝 프레임 | 두 장을 넣으면 A에서 B로 넘어가는 샷 |
| 텍스트 → 영상 | 프롬프트로 장면을 그린 다음 바로 샷으로 |
| 카메라 무브 34종 | 돌리, 줌, 팬, 틸트, 트럭, 크레인, 오비트, 버티고(돌리 줌), 랙 포커스, 크래시 줌, 휩 팬, FPV 드론, 핸드헬드 등 |
| 카메라 겹치기 | 무브를 최대 3개까지 한 샷에 겹쳐 쓰기 |
| 속도 연출 | 스피드 램프, 불릿 타임, 역재생, 반복(루프) |
| 시각 효과 19종 | 시네마틱, 필름, 누아르, 네온, VHS, 글리치, 빛샘, 안개, 눈, 비, 먼지 등 |
| 씬빌더 | 샷을 이어 붙이고 전환(페이드·와이프·슬라이드·줌 블러 등) 넣기 |
| 이어가기 (Extend) | 마지막 장면에서 이어지는 새 샷 만들기 |
| 내보내기 | MP4(H.264) 또는 WebM, 480p·720p·1080p, 24·30·60fps |

![씬빌더 화면](docs/screenshot-scene.jpg)

## 쓰는 법

1. **이미지** 탭에서 그림을 만들거나, **갤러리** 탭에서 내 사진을 올립니다.
2. 그림 위의 **영상으로** 버튼을 누릅니다.
3. **영상** 탭에서 카메라 무브와 효과를 고르고 ▶ 로 미리 봅니다.
4. **영상 내보내기**로 파일을 받거나, **씬빌더에 추가**해서 여러 샷을 이어 붙입니다.

권장 브라우저는 최신 Chrome·Edge입니다. (MP4 내보내기와 내 PC 엔진은 WebCodecs·WebGPU가 필요합니다.)

## 사이트로 띄우기 (GitHub Pages)

1. 이 저장소의 **Settings → Pages**로 갑니다.
2. **Source**를 *Deploy from a branch*로, 브랜치를 `main` / `/ (root)`로 고르고 저장합니다.
3. 1~2분 뒤 `https://worksmoothie1004.github.io/smoothie.github.io/` 에서 열립니다.

빌드 과정이 없는 정적 사이트라서 설정은 이게 전부입니다.

## 내 컴퓨터에서 띄우기

```bash
npm start          # http://127.0.0.1:8080
```

Node.js만 있으면 되고 설치할 패키지는 없습니다.

## 알아 둘 점 (솔직한 한계)

- **영상은 "2.5D 카메라" 방식입니다.** Veo나 Higgsfield처럼 사람이 걷거나 물이 흐르는 새 움직임을 만들어 내지는 않습니다. 한 장의 그림을 입체로 바꿔 카메라를 움직이는 방식이라, 카메라를 크게 돌리면 가장자리가 늘어져 보일 수 있습니다. 브라우저에서 도는 진짜 AI 영상 모델은 [ROADMAP](ROADMAP.md)의 연구 과제입니다.
- **무료 서버 엔진은 45초에 1장 제한**이 있습니다(같은 네트워크 기준). 순서를 기다렸다가 자동으로 다시 시도합니다. 외부 무료 서비스라 정책이 바뀌거나 중단될 수 있습니다.
- **내 PC 엔진은 실제 GPU에서의 생성 결과를 아직 확인하지 못했습니다.** 모델 내려받기와 로딩까지만 검증됐습니다. `shader-f16`을 지원하는 GPU가 필요합니다.
- 첫 영상 때 AI 깊이 모델(기기에 따라 약 25~100MB)을 한 번 내려받습니다. 실패하면 간이 깊이로 대신합니다.
- 만든 결과는 브라우저 저장소(IndexedDB)에만 있습니다. 브라우저 데이터를 지우면 함께 사라지니 필요한 것은 파일로 받아 두세요.

## 개발

```bash
npm test           # 브라우저 자동 점검 (오프라인, 약 1분)
npm run test:online  # AI 깊이 모델까지 실제로 내려받아 점검
```

점검에는 Playwright와 Chromium이 필요합니다. 구조와 작업 규칙은 [CLAUDE.md](CLAUDE.md), 계획은 [ROADMAP.md](ROADMAP.md)에 있습니다.

```
index.html            화면 뼈대
assets/app.css        스타일
src/main.js           탭 전환, 시작점
src/state.js          프로젝트 상태 (localStorage)
src/engines/          이미지 생성 엔진, 깊이 추정
src/video/            카메라, 셰이더, 렌더러, 타임라인, 내보내기
src/ui/               탭별 화면
vendor/               mp4-muxer, webm-muxer (MIT)
tests/                자동 점검
```

## 쓰인 오픈 소스

- [Depth Anything V2](https://github.com/DepthAnything/Depth-Anything-V2) (Small, Apache-2.0) — 깊이 추정
- [Transformers.js](https://github.com/huggingface/transformers.js), [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) — 브라우저 AI 실행
- [SD-Turbo](https://huggingface.co/stabilityai/sd-turbo) — 내 PC 이미지 엔진 (모델 라이선스는 해당 페이지 참고)
- [mp4-muxer](https://github.com/Vanilagy/mp4-muxer), [webm-muxer](https://github.com/Vanilagy/webm-muxer) (MIT) — 영상 파일 만들기
- [Pollinations](https://pollinations.ai) — 무료 이미지 서버
