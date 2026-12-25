// 내 PC(ComfyUI)에 보낼 작업 설명서(워크플로, API 형식)를 만든다.
// 그림→영상은 ComfyUI에 들어 있는 공식 예제 "Wan2.2 5B TI2V"(video_wan2_2_5B_ti2v)의 노드와 값을 그대로 따랐다.
// 2026-12 ComfyUI 0.49.0 에서 실제 모델 파일로 이 그래프가 돌기 시작하는 것(그리기 12번 중 4번)까지 확인했다.
// 완성된 영상은 아직 받아 보지 못했다(개발 환경의 메모리 부족). 그래픽 카드가 있는 PC에서 확인이 필요하다.

const HF = 'https://huggingface.co/Comfy-Org';

/** Wan 2.2 5B 그림→영상에 필요한 파일 3개 (Apache-2.0, 합쳐서 약 18GB) */
export const WAN_FILES = [
  {
    key: 'unet', label: '영상 모델', file: 'wan2.2_ti2v_5B_fp16.safetensors', folder: 'models/diffusion_models', size: '10.0GB',
    url: `${HF}/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/diffusion_models/wan2.2_ti2v_5B_fp16.safetensors`,
    match: /wan2[._]2.*ti2v.*5b.*\.safetensors$/i,
  },
  {
    key: 'clip', label: '글 이해 모델', file: 'umt5_xxl_fp8_e4m3fn_scaled.safetensors', folder: 'models/text_encoders', size: '6.7GB',
    url: `${HF}/Wan_2.1_ComfyUI_repackaged/resolve/main/split_files/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors`,
    match: /umt5.*xxl.*\.safetensors$/i,
  },
  {
    key: 'vae', label: '화면 변환 모델(VAE)', file: 'wan2.2_vae.safetensors', folder: 'models/vae', size: '1.4GB',
    url: `${HF}/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/vae/wan2.2_vae.safetensors`,
    match: /wan.?2[._]2.*vae.*\.safetensors$/i,
  },
];
const WAN_GGUF = /wan2[._]2.*ti2v.*5b.*\.gguf$/i;

// ── 빠른 영상: FastWan 2.2 5B(FastVideo, Apache-2.0)를 Wan 2.2 5B 위에 덧입히는 LoRA로 뽑은 파일(Kijai/WanVideo_comfy).
// 원래 방식(20번 그리기 × CFG 2번 계산 = 40번)을 3번 계산으로 줄인다. 그리는 지점은 FastWan이 배운 1000·757·522 그대로
// (DMD: 한 번에 완성본을 짐작한 뒤 다음 지점만큼 다시 흐리게 → ComfyUI의 lcm 방식과 같다). CFG는 쓰지 않는다(1).
// 2026-12-20 진짜 ComfyUI(CPU, 메모리 13GB 한도)에서 확인한 것: 이 LoRA 구성은 ComfyUI가 오류 없이 받았지만 LoRA를 덧입히다 메모리가
// 모자라 꺼졌다. 같은 LoRA를 미리 합친 모델 파일로(아래 { unet }) 640×640·25장을 그려 1시간 28분 → 15분이 됐고 생김새가 유지됐다(ROADMAP 기록).
// LoRA로 끝까지 그린 결과와 그래픽 카드에서의 시간은 아직 보지 못했다.
export const FAST_WAN_FILE = {
  key: 'fast', label: '빠른 영상 LoRA (FastWan)', file: 'Wan2_2_5B_FastWanFullAttn_lora_rank_128_bf16.safetensors', folder: 'models/loras', size: '661MB',
  url: 'https://huggingface.co/Kijai/WanVideo_comfy/resolve/main/FastWan/Wan2_2_5B_FastWanFullAttn_lora_rank_128_bf16.safetensors',
  match: /fastwan.*\.safetensors$/i,
};
// LoRA 대신 FastWan을 미리 합친 모델 파일(이름에 fastwan, 예: Kijai의 Wan2_2-TI2V-5B-FastWanFullAttn_bf16, 10GB)이 있으면 그것을 쓴다.
// LoRA를 덧입히지 않으니 그만큼 메모리가 덜 든다(12/20 개발 환경 CPU: LoRA를 덧입히다 13GB 한도를 넘었다).
const FAST_UNET = /fastwan.*\.safetensors$/i;
export const FAST_SIGMAS = '1.0, 0.757, 0.522, 0.0';

// ── 빠른 풀기: 그린 결과(latent)를 영상으로 푸는 작은 VAE. LightTAE for Wan 2.2(lightx2v/Autoencoders, Apache-2.0, 46MB).
// ComfyUI 기본 VAELoader가 models/vae_approx 의 이 이름(lighttaew2_2)을 알아보고 읽는다 — 이름을 바꾸거나 하위 폴더에 넣으면 못 읽는다.
// 시작 그림을 읽는 쪽(Wan22ImageToVideoLatent)은 원래 VAE를 그대로 쓰고, 마지막에 푸는 것만 바꾼다.
// 2026-12-21 진짜 ComfyUI(CPU)에서 같은 그리기 결과를 둘로 풀어 봤다: 원래 VAE 350.1초 → 2.2초. 털 결이 조금 거칠어진다(ROADMAP 기록).
export const TAE_FILE = {
  key: 'tae', label: '작은 VAE (빠른 풀기)', file: 'lighttaew2_2.safetensors', folder: 'models/vae_approx', size: '46MB',
  url: 'https://huggingface.co/lightx2v/Autoencoders/resolve/main/lighttaew2_2.safetensors',
  match: /^lighttaew2_2\.(safetensors|pth)$/,
};
export const FAST_STEPS = 3;
const FAST_NODES = ['LoraLoaderModelOnly', 'RandomNoise', 'CFGGuider', 'KSamplerSelect', 'ManualSigmas', 'SamplerCustomAdvanced'];

// 가로·세로는 32의 배수, 길이(장수)는 4의 배수 + 1 이어야 한다 (Wan22ImageToVideoLatent 의 규칙)
export const VIDEO_SIZES = [
  { id: 'land-s', name: '가로 · 가볍게', width: 832, height: 480, shape: 'land' },
  { id: 'port-s', name: '세로 · 가볍게', width: 480, height: 832, shape: 'port' },
  { id: 'land', name: '가로 · 720p', width: 1280, height: 704, shape: 'land' },
  { id: 'port', name: '세로 · 720p', width: 704, height: 1280, shape: 'port' },
  { id: 'square', name: '정사각', width: 704, height: 704, shape: 'square' },
];
// 초안(먼저 작게 만들어 움직임만 보는 것)에 쓰는 크기와 그리는 횟수. 가로·세로 모두 32의 배수여야 한다.
// 480p급보다 더 줄이지 않는다: 실제 모델로 448×256을 돌려 보니 첫 장면 뒤 0.3초쯤부터 얼굴과 배경이 뭉개졌다(ROADMAP 12/17 기록).
export const DRAFT_SIZES = { land: { width: 832, height: 480 }, port: { width: 480, height: 832 }, square: { width: 480, height: 480 } };
export const DRAFT_STEPS = 12;
/** 고른 크기에 맞는 초안 크기. 고른 크기가 이미 그만큼 작으면 그대로 쓴다(그리는 횟수만 줄어든다). */
export const draftSizeOf = (size) => {
  const d = DRAFT_SIZES[size?.shape] || DRAFT_SIZES.land;
  return size && size.width * size.height <= d.width * d.height ? { width: size.width, height: size.height } : d;
};
/** 길게 만들기: 끝 장면에서 이어 만드는 조각 수 */
export const VIDEO_PARTS = [
  { id: 1, name: '한 조각' },
  { id: 2, name: '2조각 이어서' },
  { id: 3, name: '3조각 이어서' },
];
export const VIDEO_FPS = 24;
export const VIDEO_LENGTHS = [
  { id: 49, name: '2초' },
  { id: 73, name: '3초' },
  { id: 97, name: '4초' },
  { id: 121, name: '5초' },
];

// 공식 예제의 부정 프롬프트 그대로 (모델이 중국어 부정 프롬프트로 맞춰져 있다): 흐림·정지 화면·깨진 손·자막 등을 피하라는 뜻
export const WAN_NEGATIVE =
  '色调艳丽，过曝，静态，细节模糊不清，字幕，风格，作品，画作，画面，静止，整体发灰，最差质量，低质量，JPEG压缩残留，丑陋的，残缺的，多余的手指，画得不好的手部，画得不好的脸部，畸形的，毁容的，形态畸形的肢体，手指融合，静止不动的画面，杂乱的背景，三条腿，背景人很多，倒着走';

/**
 * 연결 정보에서 Wan 2.2 5B 파일을 찾는다. 폴더 안에 넣었거나 이름이 조금 달라도 찾도록 느슨하게 본다.
 * 가벼운 GGUF 판(ComfyUI-GGUF 확장)만 있으면 그것을 쓴다.
 */
export function findWanModels(info) {
  const lists = info?.lists || {};
  const pick = (list, re, not = null) => (list || []).find((n) => re.test(n) && !(not && not.test(n))) || null;
  const unet = pick(lists.unets, WAN_FILES[0].match, FAST_UNET); // 원래 모델(FastWan을 합친 파일은 빼고)
  const gguf = unet ? null : pick(lists.ggufs, WAN_GGUF);
  const found = { unet, gguf, clip: pick(lists.clips, WAN_FILES[1].match), vae: pick(lists.vaes, WAN_FILES[2].match) };
  const missing = WAN_FILES.filter((f) => (f.key === 'unet' ? !unet && !gguf : !found[f.key]));
  const nodesMissing = ['Wan22ImageToVideoLatent', 'CreateVideo', 'SaveVideo'].filter((n) => !info?.nodes?.[n]);
  const ready = !missing.length && !nodesMissing.length;
  // 빠른 영상: 5B 원본 위에 덧입히는 파일이라 원본이 있어야 쓴다
  const fast = pick(lists.loras, FAST_WAN_FILE.match);
  const fastUnet = pick(lists.unets, FAST_UNET);
  const fastNodesMissing = FAST_NODES.filter((n) => !info?.nodes?.[n] && !(fastUnet && n === 'LoraLoaderModelOnly'));
  const fastPick = fastUnet ? { unet: fastUnet } : fast ? { lora: fast } : null;
  // 빠른 풀기: 작은 VAE (원래 VAE 목록에 함께 나온다)
  const tae = pick(lists.vaes, TAE_FILE.match);
  return { ...found, missing, nodesMissing, ready, fast, fastUnet, fastPick, fastNodesMissing, fastReady: ready && !!fastPick && !fastNodesMissing.length, tae };
}

// 영상 저장 노드는 ComfyUI 버전에 따라 입력 이름이 다르다(옛: format·codec, 새: format·format.codec). 둘 다 적으면 양쪽에서 통한다.
const saveVideo = (video, prefix) => ({ class_type: 'SaveVideo', inputs: { video, filename_prefix: prefix, format: 'mp4', codec: 'h264', 'format.codec': 'h264' } });

/**
 * 그림 → 영상 (Wan 2.2 5B). image 는 uploadImage 가 돌려준 파일 이름. 없으면 글만으로 만든다.
 * fast 를 주면 3번만 그린다(steps·cfg 는 쓰지 않는다): { lora } 는 원래 모델에 LoRA를 덧입히고, { unet } 은 FastWan을 합친 모델 파일을 그대로 쓴다.
 * tae(작은 VAE 파일 이름)를 주면 마지막에 영상으로 푸는 것만 그 VAE로 한다.
 */
export function wanImageToVideo({ models, image = null, prompt, negative = WAN_NEGATIVE, width, height, length = 49, steps = 20, cfg = 5, seed = 0, fast = null, tae = null }) {
  const wf = {
    1: models.gguf
      ? { class_type: 'UnetLoaderGGUF', inputs: { unet_name: models.gguf } }
      : { class_type: 'UNETLoader', inputs: { unet_name: models.unet, weight_dtype: 'default' } },
    2: { class_type: 'ModelSamplingSD3', inputs: { model: ['1', 0], shift: 8 } },
    3: { class_type: 'CLIPLoader', inputs: { clip_name: models.clip, type: 'wan', device: 'default' } },
    4: { class_type: 'VAELoader', inputs: { vae_name: models.vae } },
    5: { class_type: 'CLIPTextEncode', inputs: { clip: ['3', 0], text: prompt } },
    6: { class_type: 'CLIPTextEncode', inputs: { clip: ['3', 0], text: negative } },
    8: { class_type: 'Wan22ImageToVideoLatent', inputs: { vae: ['4', 0], width, height, length, batch_size: 1 } },
    9: { class_type: 'KSampler', inputs: { model: ['2', 0], positive: ['5', 0], negative: ['6', 0], latent_image: ['8', 0], seed, steps, cfg, sampler_name: 'uni_pc', scheduler: 'simple', denoise: 1 } },
    10: { class_type: 'VAEDecode', inputs: { samples: ['9', 0], vae: ['4', 0] } },
    11: { class_type: 'CreateVideo', inputs: { images: ['10', 0], fps: VIDEO_FPS } },
    12: saveVideo(['11', 0], 'smoothie/video'),
  };
  if (image) {
    wf[7] = { class_type: 'LoadImage', inputs: { image } };
    wf[8].inputs.start_image = ['7', 0];
  }
  if (fast?.unet) {
    wf[1] = { class_type: 'UNETLoader', inputs: { unet_name: fast.unet, weight_dtype: 'default' } };
  } else if (fast?.lora) {
    wf[13] = { class_type: 'LoraLoaderModelOnly', inputs: { model: ['1', 0], lora_name: fast.lora, strength_model: 1 } };
    wf[2].inputs.model = ['13', 0];
  }
  if (fast) {
    wf[2].inputs.shift = 5; // FastWan 의 flow_shift. 그리는 지점을 직접 주므로 실제로는 거의 쓰이지 않는다
    wf[14] = { class_type: 'RandomNoise', inputs: { noise_seed: seed } };
    // CFG 1 이면 ComfyUI가 부정 프롬프트를 계산에 쓰지 않는다(samplers.py의 cfg1 최적화) → 읽는 것도 건너뛴다.
    // 같은 프롬프트를 두 자리에 넣어 글 읽기를 한 번으로 줄인다(12/21 CPU: 약 23초 절약, 풀어 낸 장면은 픽셀까지 같음 —
    // 파일 바이트는 ComfyUI가 넣는 작업 기록 때문에 달라진다).
    delete wf[6];
    wf[15] = { class_type: 'CFGGuider', inputs: { model: ['2', 0], positive: ['5', 0], negative: ['5', 0], cfg: 1 } };
    wf[16] = { class_type: 'KSamplerSelect', inputs: { sampler_name: 'lcm' } };
    wf[17] = { class_type: 'ManualSigmas', inputs: { sigmas: FAST_SIGMAS } };
    wf[9] = { class_type: 'SamplerCustomAdvanced', inputs: { noise: ['14', 0], guider: ['15', 0], sampler: ['16', 0], sigmas: ['17', 0], latent_image: ['8', 0] } };
  }
  if (tae) {
    wf[18] = { class_type: 'VAELoader', inputs: { vae_name: tae } };
    wf[10].inputs.vae = ['18', 0];
  }
  return wf;
}

// ── 미리 읽어 두기 (첫 작업 빠르게)
// ComfyUI를 켠 뒤 첫 작업은 모델 파일을 디스크에서 읽느라 몇 분 더 걸린다(12/24 CPU 실측: 영상 첫 작업 510.7초, 같은 작업 두 번째 314.6초).
// 사용자가 프롬프트를 쓰는 동안 진짜 작업과 같은 「모델 읽기」 노드만 돌려 파일을 미리 읽혀 둔다. 그리지도 풀지도 않는다.
// 읽은 결과는 PreviewAny(ComfyUI 기본 노드 「Preview as Text」 — 무엇이든 받아 글로 보여 주는 가장 가벼운 결과 노드)로 받는다.
//  - 그래픽 카드 PC(기본 설정): 읽은 모델이 ComfyUI 안에 남아, 진짜 작업은 같은 읽기 노드를 건너뛴다(입력이 같으면 다시 돌리지 않는다).
//  - CPU 켜는 옵션(--cache-none): 모델은 남지 않지만 파일이 운영 체제의 디스크 캐시에 올라와 진짜 작업이 빨리 읽는다.
// 진짜 작업과 읽기 노드의 입력이 똑같아야 하므로 진짜 작업 구성에서 읽기 노드만 떼어 온다.
export const WARMUP_NODE = 'PreviewAny';
const LOADERS = new Set(['UNETLoader', 'UnetLoaderGGUF', 'CLIPLoader', 'VAELoader', 'LoraLoaderModelOnly']);
function loadersOnly(full) {
  const wf = {};
  for (const [id, node] of Object.entries(full)) if (LOADERS.has(node.class_type)) wf[id] = node;
  let next = 90;
  for (const id of Object.keys(wf)) wf[String(next++)] = { class_type: WARMUP_NODE, inputs: { source: [id, 0] } };
  return wf;
}

/** 영상 작업(Wan 2.2)과 같은 파일 — 영상 모델(빠른 영상 파일·LoRA 포함)·글 이해 모델·VAE·작은 VAE — 을 읽기만 한다 */
export function wanWarmup({ models, fast = null, tae = null }) {
  return loadersOnly(wanImageToVideo({ models, prompt: '', width: 32, height: 32, length: 1, steps: 1, seed: 0, fast, tae }));
}

// ── 캐릭터를 지키는 그림 모델: FLUX.2 klein 4B (Apache-2.0, 합쳐서 약 12GB)
// ComfyUI에 들어 있는 공식 예제 "FLUX.2 Klein 4B Distilled" 의 글→그림·그림 고치기(참고 그림) 구성을 그대로 따랐다.
// 2026-12 ComfyUI 0.49.0 에서 그래픽 카드 없이(CPU) 실제로 돌려 확인했다: 글만으로 그리기, 참고 그림 1장·2장으로 그리기.
export const KLEIN_FILES = [
  {
    key: 'unet', label: '그림 모델', file: 'flux-2-klein-4b-fp8.safetensors', folder: 'models/diffusion_models', size: '3.8GB',
    url: 'https://huggingface.co/black-forest-labs/FLUX.2-klein-4b-fp8/resolve/main/flux-2-klein-4b-fp8.safetensors',
    // 'base' 가 붙은 파일은 4번이 아니라 20번 넘게 그려야 하는 다른 모델이라 고르지 않는다
    match: /flux[-_.]?2[-_.]?klein[-_.](?!base)[^/\\]*4b[^/\\]*\.safetensors$/i,
  },
  {
    key: 'clip', label: '글 이해 모델', file: 'qwen_3_4b.safetensors', folder: 'models/text_encoders', size: '7.5GB',
    url: `${HF}/Flux-2-Klein-4B/resolve/main/split_files/text_encoders/qwen_3_4b.safetensors`,
    match: /qwen_3_4b[^/\\]*\.safetensors$/i,
  },
  {
    key: 'vae', label: '화면 변환 모델(VAE)', file: 'flux2-vae.safetensors', folder: 'models/vae', size: '0.3GB',
    url: `${HF}/Flux-2-Klein-4B/resolve/main/split_files/vae/flux2-vae.safetensors`,
    match: /flux[-_.]?2[-_.]?vae[^/\\]*\.safetensors$/i,
  },
];
/**
 * 글 이해 모델의 작은 판(4비트·8비트를 섞어 줄인 파일, 같은 저장소의 공식 배포). 그래픽 카드 없는 PC는 이것을 받고 먼저 고른다.
 * 그림 한 장마다 이 모델을 다시 읽는데(--cache-none), 원래 판(7.5GB)은 메모리 16GB급에서 그림 모델과 함께 디스크 캐시에
 * 남지 못해 매번 디스크에서 다시 읽었다. (12/25 실측은 ROADMAP 「캐릭터 그림 — 작은 글 이해 모델」)
 */
export const KLEIN_CLIP_SMALL = {
  key: 'clip', label: '글 이해 모델 (작은 판)', file: 'qwen_3_4b_fp4_flux2.safetensors', folder: 'models/text_encoders', size: '3.6GB',
  url: `${HF}/Flux-2-Klein-4B/resolve/main/split_files/text_encoders/qwen_3_4b_fp4_flux2.safetensors`,
  match: /qwen_3_4b[^/\\]*fp4[^/\\]*\.safetensors$/i,
};
/** 이 PC에 받으라고 안내할 FLUX.2 klein 파일들. 그래픽 카드가 없으면(deviceType 'cpu') 글 이해 모델만 작은 판으로 바꾼다. */
export function kleinFilesFor(deviceType) {
  return deviceType === 'cpu' ? KLEIN_FILES.map((f) => (f.key === 'clip' ? KLEIN_CLIP_SMALL : f)) : KLEIN_FILES;
}
/**
 * 그래픽 카드 없이(--cpu) ComfyUI 를 켤 때 함께 붙여야 하는 옵션. 개발 환경의 CPU 숫자는 모두 이 옵션으로 쟀다.
 * --fp8_e4m3fn-unet: 그리는 모델을 8비트로 들고 있는다(없으면 영상 모델을 32비트로 풀어 메모리 15GB 에서 꺼졌다, 12/17).
 * --cache-none: 작업이 끝나면 모델을 내려놓는다(없으면 글 이해 모델과 그리는 모델을 함께 들고 있다 메모리가 넘쳤다).
 * 윈도우 설치 도구(tools/windows/setup.py 의 CPU_FLAGS)도 같은 옵션을 붙인다 — 점검이 맞춰 본다.
 */
export const CPU_FLAGS = ['--fp8_e4m3fn-unet', '--cache-none'];

/**
 * 그래픽 카드 없는 PC(CPU)에서 그림을 그릴 때 가로·세로에 곱하는 비율. 그리는 계산은 그림 조각 수에 따라 늘어
 * 3/4 로 줄이면 조각이 거의 절반이 된다. (12/23 실측은 ROADMAP 「그래픽 카드 없는 PC — 장면 크기」)
 */
export const CPU_IMAGE_SCALE = 0.75;

/**
 * 실제로 그릴 크기. 그래픽 카드 없이 도는 ComfyUI 이고 설정이 'full'(항상 고른 크기)이 아니면 가로·세로를
 * CPU_IMAGE_SCALE 배로 줄인다(16의 배수로 반올림, 256 아래로는 줄이지 않음). 그 밖에는 그대로.
 * 예) 720×1280 → 544×960, 1280×720 → 960×544, 1024×1024 → 768×768
 */
export function imageSizeFor(width, height, setting, deviceType) {
  if (deviceType !== 'cpu' || setting === 'full') return { width, height };
  const f = (v) => Math.max(256, Math.round((v * CPU_IMAGE_SCALE) / 16) * 16);
  return { width: f(width), height: f(height) };
}

/** 한 번에 참고할 수 있는 그림 수 */
export const KLEIN_MAX_REFS = 4;
/**
 * 그래픽 카드가 없을 때(ComfyUI가 CPU로 돌 때) 기준 그림을 읽는 크기. 100만 화소 단위(1 = 1024×1024) — 0.1 은 약 320×320.
 * 기준 그림은 16×16 화소마다 조각 하나로 그릴 장면 뒤에 붙어 그리는 계산을 함께 늘린다(544×960 장면 2040조각, 512×512 기준 그림 하나 1024조각).
 * 12/26 실측(CPU, 544×960, 기준 그림 둘): 0.25 → 0.1 로 그리기 388.8→240.5초(부엌)·339.3→229.2초(마트), 두 장면 모두 생김새 유지(ROADMAP).
 */
export const REF_MP_CPU = 0.1;

/**
 * 기준 그림을 읽을 크기(100만 화소 단위). 설정값이 숫자면 그대로, 비었거나 'auto' 면
 * 그래픽 카드가 없을 때 REF_MP_CPU, 있을 때 1.
 */
export function refMegapixelsFor(setting, deviceType) {
  const n = Number(setting);
  if (n > 0) return n;
  return deviceType === 'cpu' ? REF_MP_CPU : 1;
}

/**
 * 기준 그림을 원래 크기보다 키우지 않는다. 키워 읽으면 모델이 볼 조각만 늘어 그리는 시간이 길어진다
 * (FLUX.2 klein 은 16×16 화소마다 조각 하나 — 512×512 그림을 1024×1024 로 키우면 1024 조각 → 4096 조각).
 * ComfyUI 가 받는 가장 작은 값은 0.01.
 */
export function fitRefMegapixels(want, width, height) {
  if (!(width > 0 && height > 0)) return want;
  const own = Math.floor(((width * height) / 1048576) * 100 + 1e-6) / 100;
  return Math.max(0.01, Math.min(want, own));
}

/**
 * 연결 정보에서 FLUX.2 klein 4B 파일을 찾는다.
 * 글 이해 모델은 원래 판과 작은 판(KLEIN_CLIP_SMALL) 어느 쪽이든 쓴다. 둘 다 있으면 그래픽 카드 없는 PC는 작은 판,
 * 그 밖에는 원래 판을 고른다(작은 판을 그래픽 카드에서 돌려 본 적은 없다).
 */
export function findKleinModels(info) {
  const lists = info?.lists || {};
  const pick = (list, re) => (list || []).find((n) => re.test(n)) || null;
  const clips = (lists.clips || []).filter((n) => KLEIN_FILES[1].match.test(n));
  const small = clips.filter((n) => KLEIN_CLIP_SMALL.match.test(n));
  const full = clips.filter((n) => !KLEIN_CLIP_SMALL.match.test(n));
  const clip = (info?.deviceType === 'cpu' ? small[0] || full[0] : full[0] || small[0]) || null;
  const found = { unet: pick(lists.unets, KLEIN_FILES[0].match), clip, vae: pick(lists.vaes, KLEIN_FILES[2].match) };
  const missing = kleinFilesFor(info?.deviceType).filter((f) => !found[f.key]);
  const nodesMissing = ['ReferenceLatent', 'Flux2Scheduler', 'EmptyFlux2LatentImage'].filter((n) => !info?.nodes?.[n]);
  if (info && lists.clipTypes?.length && !lists.clipTypes.includes('flux2')) nodesMissing.push('CLIPLoader(flux2)');
  return { ...found, missing, nodesMissing, ready: !missing.length && !nodesMissing.length };
}

const r16 = (n) => Math.max(256, Math.round(n / 16) * 16);

/**
 * 글 → 그림, 또는 참고 그림(캐릭터 기준 그림)을 보고 그리기 (FLUX.2 klein 4B, 4번 그리기).
 * refs 는 uploadImage 가 돌려준 파일 이름들. 프롬프트에서는 순서대로 image 1, image 2 … 로 부른다.
 * 참고 그림은 refMegapixels(100만 화소 단위) 크기로 줄여서 읽는다. 클수록 생김새를 잘 지키지만 느리고 메모리를 더 쓴다.
 * refMegapixels 는 숫자 하나(모든 그림에 같게) 또는 그림마다 하나씩의 배열.
 */
export function kleinImage({ models, prompt, refs = [], width, height, steps = 4, seed = 0, refMegapixels = 1 }) {
  const w = r16(width);
  const h = r16(height);
  const wf = {
    1: { class_type: 'UNETLoader', inputs: { unet_name: models.unet, weight_dtype: 'default' } },
    2: { class_type: 'CLIPLoader', inputs: { clip_name: models.clip, type: 'flux2', device: 'default' } },
    3: { class_type: 'VAELoader', inputs: { vae_name: models.vae } },
    4: { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: prompt } },
    5: { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['4', 0] } },
  };
  // 참고 그림은 긍정·부정 조건 양쪽에 차례로 이어 붙인다 (공식 예제의 Reference Conditioning 과 같은 모양)
  let positive = ['4', 0];
  let negative = ['5', 0];
  refs.slice(0, KLEIN_MAX_REFS).forEach((image, i) => {
    const b = 20 + i * 10;
    wf[b] = { class_type: 'LoadImage', inputs: { image } };
    const megapixels = Array.isArray(refMegapixels) ? refMegapixels[i] ?? 1 : refMegapixels;
    wf[b + 1] = { class_type: 'ImageScaleToTotalPixels', inputs: { image: [String(b), 0], upscale_method: 'lanczos', megapixels, resolution_steps: 16 } };
    wf[b + 2] = { class_type: 'VAEEncode', inputs: { pixels: [String(b + 1), 0], vae: ['3', 0] } };
    wf[b + 3] = { class_type: 'ReferenceLatent', inputs: { conditioning: positive, latent: [String(b + 2), 0] } };
    wf[b + 4] = { class_type: 'ReferenceLatent', inputs: { conditioning: negative, latent: [String(b + 2), 0] } };
    positive = [String(b + 3), 0];
    negative = [String(b + 4), 0];
  });
  Object.assign(wf, {
    6: { class_type: 'CFGGuider', inputs: { model: ['1', 0], positive, negative, cfg: 1 } },
    7: { class_type: 'Flux2Scheduler', inputs: { steps, width: w, height: h } },
    8: { class_type: 'EmptyFlux2LatentImage', inputs: { width: w, height: h, batch_size: 1 } },
    9: { class_type: 'RandomNoise', inputs: { noise_seed: seed } },
    10: { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } },
    11: { class_type: 'SamplerCustomAdvanced', inputs: { noise: ['9', 0], guider: ['6', 0], sampler: ['10', 0], sigmas: ['7', 0], latent_image: ['8', 0] } },
    12: { class_type: 'VAEDecode', inputs: { samples: ['11', 0], vae: ['3', 0] } },
    13: { class_type: 'SaveImage', inputs: { images: ['12', 0], filename_prefix: 'smoothie/image' } },
  });
  return wf;
}

/** 캐릭터 그림(FLUX.2 klein)과 같은 파일 — 그림 모델·글 이해 모델·VAE — 을 읽기만 한다 */
export function kleinWarmup({ models }) {
  return loadersOnly(kleinImage({ models, prompt: '', width: 256, height: 256, steps: 1, seed: 0 }));
}

/** 글 → 그림 (체크포인트 한 파일짜리 모델: SD 1.5·SDXL 등) */
export function textToImage({ ckpt, prompt, negative = 'blurry, low quality, watermark, text', width, height, steps = 25, cfg = 7, seed = 0 }) {
  const r8 = (n) => Math.max(64, Math.round(n / 8) * 8);
  return {
    1: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: ckpt } },
    2: { class_type: 'CLIPTextEncode', inputs: { clip: ['1', 1], text: prompt } },
    3: { class_type: 'CLIPTextEncode', inputs: { clip: ['1', 1], text: negative } },
    4: { class_type: 'EmptyLatentImage', inputs: { width: r8(width), height: r8(height), batch_size: 1 } },
    5: { class_type: 'KSampler', inputs: { model: ['1', 0], positive: ['2', 0], negative: ['3', 0], latent_image: ['4', 0], seed, steps, cfg, sampler_name: 'euler', scheduler: 'normal', denoise: 1 } },
    6: { class_type: 'VAEDecode', inputs: { samples: ['5', 0], vae: ['1', 2] } },
    7: { class_type: 'SaveImage', inputs: { images: ['6', 0], filename_prefix: 'smoothie/image' } },
  };
}

/** 연결 시험: 모델 없이도 도는 작업. 올린 그림 한 장을 1초짜리 영상으로 만들어 돌려받는다. */
export function testVideo({ image }) {
  return {
    1: { class_type: 'LoadImage', inputs: { image } },
    2: { class_type: 'RepeatImageBatch', inputs: { image: ['1', 0], amount: VIDEO_FPS } },
    3: { class_type: 'CreateVideo', inputs: { images: ['2', 0], fps: VIDEO_FPS } },
    4: saveVideo(['3', 0], 'smoothie/test'),
  };
}

// ── 내 워크플로 (ComfyUI에서 「내보내기(API)」로 저장한 파일)

const isLink = (v) => Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && Number.isInteger(v[1]);
const TOKEN = /\{\{\s*(prompt|negative|image|seed)\s*\}\}/gi;

/** 긍정·부정 프롬프트가 들어 있는 글 노드를 찾는다: 'positive'/'negative' 입력에서 선을 거슬러 올라가 text 가 있는 노드까지. */
function findTextNode(workflow, inputName) {
  const seen = new Set();
  const walk = (id) => {
    const node = workflow[id];
    if (!node || seen.has(id)) return null;
    seen.add(id);
    if (typeof node.inputs?.text === 'string') return id;
    const next = node.inputs?.[inputName] ?? node.inputs?.conditioning;
    return isLink(next) ? walk(next[0]) : null;
  };
  for (const node of Object.values(workflow)) {
    const link = node?.inputs?.[inputName];
    if (!isLink(link)) continue;
    const id = walk(link[0]);
    if (id) return id;
  }
  return null;
}

/**
 * 워크플로 파일을 읽고, 프롬프트·시작 이미지·시드를 어디에 끼워 넣을지 찾는다.
 * 파일 안에 {{prompt}} {{negative}} {{image}} {{seed}} 를 직접 적어 두면 그 자리를 쓰고, 없으면 흔한 모양을 알아서 찾는다.
 * @returns {{ok:true, workflow:object, slots:{prompt:boolean,negative:boolean,image:boolean,seed:boolean}, nodeCount:number} | {ok:false, error:string}}
 */
export function parseWorkflow(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, error: 'JSON 파일이 아닙니다. ComfyUI에서 저장한 워크플로 파일(.json)을 골라 주세요.' };
  }
  if (data && typeof data === 'object' && Array.isArray(data.nodes) && 'links' in data) {
    return { ok: false, error: '화면용 워크플로 파일입니다. ComfyUI 메뉴의 「워크플로 → 내보내기(API)」(Export (API))로 저장한 파일을 올려 주세요.' };
  }
  if (data && typeof data === 'object' && data.prompt && typeof data.prompt === 'object') data = data.prompt;
  const entries = data && typeof data === 'object' && !Array.isArray(data) ? Object.entries(data) : [];
  if (!entries.length || !entries.every(([, n]) => n && typeof n.class_type === 'string' && n.inputs && typeof n.inputs === 'object')) {
    return { ok: false, error: '워크플로 형식을 알아보지 못했습니다. 「내보내기(API)」로 저장한 파일인지 확인해 주세요.' };
  }
  const workflow = Object.fromEntries(entries);
  const tokens = new Set();
  for (const [, n] of entries) for (const v of Object.values(n.inputs)) if (typeof v === 'string') for (const m of v.matchAll(TOKEN)) tokens.add(m[1].toLowerCase());
  const plan = { tokens: [...tokens], promptNode: null, negativeNode: null, imageNode: null, seedInputs: [] };
  if (!tokens.has('prompt')) plan.promptNode = findTextNode(workflow, 'positive');
  if (!tokens.has('negative')) plan.negativeNode = findTextNode(workflow, 'negative');
  if (plan.negativeNode === plan.promptNode) plan.negativeNode = null;
  if (!tokens.has('image')) plan.imageNode = entries.find(([, n]) => n.class_type === 'LoadImage' && typeof n.inputs.image === 'string')?.[0] || null;
  if (!tokens.has('seed')) {
    for (const [id, n] of entries) for (const key of ['seed', 'noise_seed']) if (typeof n.inputs[key] === 'number') plan.seedInputs.push([id, key]);
  }
  return {
    ok: true,
    workflow,
    plan,
    nodeCount: entries.length,
    slots: {
      prompt: tokens.has('prompt') || !!plan.promptNode,
      negative: tokens.has('negative') || !!plan.negativeNode,
      image: tokens.has('image') || !!plan.imageNode,
      seed: tokens.has('seed') || plan.seedInputs.length > 0,
    },
  };
}

/** parseWorkflow 결과에 이번 값들을 끼워 넣은 새 워크플로를 만든다. 비워 둔 값은 파일에 적힌 대로 둔다. */
export function fillWorkflow(parsed, { prompt = '', negative = '', image = '', seed = 0 } = {}) {
  const values = { prompt, negative, image, seed };
  const wf = structuredClone(parsed.workflow);
  for (const node of Object.values(wf)) {
    for (const [key, v] of Object.entries(node.inputs)) {
      if (typeof v !== 'string' || !/\{\{/.test(v)) continue;
      const whole = v.match(/^\s*\{\{\s*(prompt|negative|image|seed)\s*\}\}\s*$/i);
      if (whole && whole[1].toLowerCase() === 'seed') node.inputs[key] = seed;
      else node.inputs[key] = v.replace(TOKEN, (_, name) => String(values[name.toLowerCase()]));
    }
  }
  const { plan } = parsed;
  if (plan.promptNode && prompt) wf[plan.promptNode].inputs.text = prompt;
  if (plan.negativeNode && negative) wf[plan.negativeNode].inputs.text = negative;
  if (plan.imageNode && image) wf[plan.imageNode].inputs.image = image;
  for (const [id, key] of plan.seedInputs) wf[id].inputs[key] = seed;
  return wf;
}
