// 내 PC(ComfyUI)에 보낼 작업 설명서(워크플로, API 형식)를 만든다.
// 그림→영상은 ComfyUI에 들어 있는 공식 예제 "Wan2.2 5B TI2V"(video_wan2_2_5B_ti2v)의 노드와 값을 그대로 따랐다.
// 2026-12 ComfyUI 0.49.0 에서 이 그래프가 서버 검증을 통과하는 것까지 확인했다(실제 생성은 그래픽 카드가 있는 PC에서 확인 필요).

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

// 가로·세로는 32의 배수, 길이(장수)는 4의 배수 + 1 이어야 한다 (Wan22ImageToVideoLatent 의 규칙)
export const VIDEO_SIZES = [
  { id: 'land-s', name: '가로 · 가볍게', width: 832, height: 480 },
  { id: 'port-s', name: '세로 · 가볍게', width: 480, height: 832 },
  { id: 'land', name: '가로 · 720p', width: 1280, height: 704 },
  { id: 'port', name: '세로 · 720p', width: 704, height: 1280 },
  { id: 'square', name: '정사각', width: 704, height: 704 },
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
  const pick = (list, re) => (list || []).find((n) => re.test(n)) || null;
  const unet = pick(lists.unets, WAN_FILES[0].match);
  const gguf = unet ? null : pick(lists.ggufs, WAN_GGUF);
  const found = { unet, gguf, clip: pick(lists.clips, WAN_FILES[1].match), vae: pick(lists.vaes, WAN_FILES[2].match) };
  const missing = WAN_FILES.filter((f) => (f.key === 'unet' ? !unet && !gguf : !found[f.key]));
  const nodesMissing = ['Wan22ImageToVideoLatent', 'CreateVideo', 'SaveVideo'].filter((n) => !info?.nodes?.[n]);
  return { ...found, missing, nodesMissing, ready: !missing.length && !nodesMissing.length };
}

// 영상 저장 노드는 ComfyUI 버전에 따라 입력 이름이 다르다(옛: format·codec, 새: format·format.codec). 둘 다 적으면 양쪽에서 통한다.
const saveVideo = (video, prefix) => ({ class_type: 'SaveVideo', inputs: { video, filename_prefix: prefix, format: 'mp4', codec: 'h264', 'format.codec': 'h264' } });

/** 그림 → 영상 (Wan 2.2 5B). image 는 uploadImage 가 돌려준 파일 이름. 없으면 글만으로 만든다. */
export function wanImageToVideo({ models, image = null, prompt, negative = WAN_NEGATIVE, width, height, length = 49, steps = 20, cfg = 5, seed = 0 }) {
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
  return wf;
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
