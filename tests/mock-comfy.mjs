// 점검용 가짜 ComfyUI. 실제 ComfyUI 0.49.0 이 주고받는 모양을 그대로 흉내 낸다(2026-12 에 실제 서버로 확인한 응답 기준).
//   - 주소 허용(CORS): state.cors 가 null 이면 실제처럼 다른 사이트의 요청을 403 으로 막는다
//   - 결과 영상은 진짜 ComfyUI 가 만든 작은 파일(tests/fixtures/comfy-clip.mp4: 앞 절반 파랑, 뒤 절반 주황)
import http from 'node:http';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const CLIP = readFileSync(fileURLToPath(new URL('./fixtures/comfy-clip.mp4', import.meta.url)));
// 작은 PNG 한 장 (그림 엔진 결과용, 64×64 단색). 파일을 따로 두지 않고 그 자리에서 만든다.
function solidPng(size, [r, g, b]) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body) >>> 0, body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head.set([8, 2, 0, 0, 0], 8); // 8비트 RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(size * 3, Buffer.from([r, g, b]))]);
  const pixels = Buffer.concat(Array.from({ length: size }, () => row));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}
const PNG = solidPng(64, [80, 200, 120]);

const WAN = { unet: 'wan2.2_ti2v_5B_fp16.safetensors', clip: 'umt5_xxl_fp8_e4m3fn_scaled.safetensors', vae: 'wan2.2_vae.safetensors' };
// 캐릭터 기준 그림을 보고 그리는 모델 (FLUX.2 klein 4B)
const KLEIN = { unet: 'flux-2-klein-4b-fp8.safetensors', clip: 'qwen_3_4b.safetensors', vae: 'flux2-vae.safetensors' };
// 빠른 영상(FastWan) LoRA
const FAST = 'Wan2_2_5B_FastWanFullAttn_lora_rank_128_bf16.safetensors';
// FastWan을 미리 합친 모델 파일
const FAST_UNET = 'Wan2_2-TI2V-5B-FastWanFullAttn_bf16.safetensors';

export function startMockComfy() {
  const state = {
    cors: null, // 허용할 사이트 주소. null 이면 막는다
    models: false, // Wan 2.2 파일이 들어 있는지
    klein: false, // FLUX.2 klein 4B 파일이 들어 있는지
    kleinSmall: false, // 글 이해 모델의 작은 판(qwen_3_4b_fp4_flux2)도 들어 있는지 (klein 과 함께 쓴다)
    fast: false, // 빠른 영상(FastWan) LoRA 파일이 들어 있는지
    fastUnet: false, // FastWan을 미리 합친 모델 파일이 들어 있는지
    tae: false, // 빠른 풀기용 작은 VAE(lighttaew2_2)가 models/vae_approx 에 들어 있는지
    oldComfy: false, // true 면 FLUX.2 용 기능(노드)이 없는 오래된 ComfyUI 흉내
    cpu: false, // true 면 그래픽 카드 없이 CPU로 도는 ComfyUI 흉내 (/system_stats 의 장치가 cpu)
    argv: ['main.py', '--enable-cors-header', 'http://127.0.0.1'], // ComfyUI 를 켤 때 붙인 옵션 (진짜 /system_stats 의 system.argv)
    checkpoints: ['dreamy-v1.safetensors', 'toon-xl.safetensors'],
    pollsBeforeDone: 2, // 몇 번 물어본 뒤에 끝났다고 답할지
    failWith: null, // 'oom' 이면 실행 중 메모리 부족 오류
    forget: false, // true 면 받은 작업을 잊는다 (도중에 꺼졌다 다시 켜진 ComfyUI: 줄에도 기록에도 없음)
    prompts: [], // 받은 작업들 { id, workflow }
    uploads: [], // 받은 그림들 { name, bytes }
    calls: [], // 받은 요청 'METHOD /path'
    wsClients: 0,
  };
  const polls = new Map();
  const sockets = new Set();

  const objectInfo = (cls) => {
    const list = (arr) => [arr, {}];
    const files = (key) => [...(state.models ? [WAN[key]] : []), ...(state.klein ? [KLEIN[key]] : [])];
    const table = {
      CheckpointLoaderSimple: { input: { required: { ckpt_name: list(state.checkpoints) } } },
      UNETLoader: { input: { required: { unet_name: list([...(state.fastUnet ? [FAST_UNET] : []), ...files('unet')]), weight_dtype: list(['default']) } } },
      CLIPLoader: { input: { required: { clip_name: list([...files('clip'), ...(state.klein && state.kleinSmall ? ['qwen_3_4b_fp4_flux2.safetensors'] : [])]), type: list(state.oldComfy ? ['wan'] : ['wan', 'flux2']) } } },
      // 새 형식(['COMBO', {options}])도 읽는지 보려고 VAE 목록은 새 형식으로 준다
      VAELoader: { input: { required: { vae_name: ['COMBO', { options: [...files('vae'), ...(state.tae ? ['lighttaew2_2.safetensors'] : []), 'pixel_space'] }] } } },
      Wan22ImageToVideoLatent: { input: { required: { vae: ['VAE', {}] } } },
      CreateVideo: { input: { required: { images: ['IMAGE', {}] } } },
      SaveVideo: { input: { required: { video: ['VIDEO', {}] } } },
      RepeatImageBatch: { input: { required: { image: ['IMAGE', {}] } } },
      LoraLoaderModelOnly: { input: { required: { model: ['MODEL', {}], lora_name: list(state.fast ? [FAST, 'some-style-lora.safetensors'] : ['some-style-lora.safetensors']), strength_model: ['FLOAT', {}] } } },
      RandomNoise: { input: { required: { noise_seed: ['INT', {}] } } },
      CFGGuider: { input: { required: { model: ['MODEL', {}], positive: ['CONDITIONING', {}], negative: ['CONDITIONING', {}], cfg: ['FLOAT', {}] } } },
      KSamplerSelect: { input: { required: { sampler_name: list(['euler', 'lcm', 'uni_pc']) } } },
      SamplerCustomAdvanced: { input: { required: { noise: ['NOISE', {}], guider: ['GUIDER', {}], sampler: ['SAMPLER', {}], sigmas: ['SIGMAS', {}], latent_image: ['LATENT', {}] } } },
      ...(state.oldComfy ? {} : {
        ManualSigmas: { input: { required: { sigmas: ['STRING', {}] } } },
        ReferenceLatent: { input: { required: { conditioning: ['CONDITIONING', {}] }, optional: { latent: ['LATENT', {}] } } },
        Flux2Scheduler: { input: { required: { steps: ['INT', {}], width: ['INT', {}], height: ['INT', {}] } } },
        EmptyFlux2LatentImage: { input: { required: { width: ['INT', {}], height: ['INT', {}], batch_size: ['INT', {}] } } },
        // 진짜 /object_info/PreviewAny 와 같은 모양 (모델 미리 읽기에 쓴다)
        PreviewAny: { input: { required: { source: ['*', {}] } }, output_node: true },
      }),
    };
    return table[cls] ? { [cls]: table[cls] } : {};
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const origin = req.headers.origin;
    state.calls.push(`${req.method} ${url.pathname}`);
    const cross = origin && origin !== `http://${req.headers.host}`;
    const headers = {};
    if (state.cors && cross) {
      Object.assign(headers, { 'Access-Control-Allow-Origin': state.cors, 'Access-Control-Allow-Methods': 'POST, GET, DELETE, PUT, OPTIONS, PATCH', 'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Allow-Credentials': 'true' });
    } else if (cross) {
      res.writeHead(403);
      return res.end();
    }
    const json = (status, body) => { res.writeHead(status, { ...headers, 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.method === 'OPTIONS') { res.writeHead(200, headers); return res.end(); }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks);
    const body = () => { try { return JSON.parse(raw.toString('utf8') || '{}'); } catch { return {}; } };

    if (url.pathname === '/system_stats') {
      // state.cpu: 그래픽 카드 없이 CPU로 도는 ComfyUI (--cpu). 진짜도 name·type 이 'cpu' 이고 vram_total 에 메모리 크기를 적는다
      const device = state.cpu ? { name: 'cpu', type: 'cpu', index: null, vram_total: 16 * 2 ** 30 } : { name: 'cuda:0 Mock RTX 4070 : cudaMallocAsync', type: 'cuda', vram_total: 12 * 2 ** 30 };
      return json(200, { system: { os: 'mock', comfyui_version: '0.49.0-mock', argv: state.argv }, devices: [device] });
    }
    if (url.pathname.startsWith('/object_info/')) return json(200, objectInfo(decodeURIComponent(url.pathname.slice('/object_info/'.length))));
    if (url.pathname === '/upload/image' && req.method === 'POST') {
      const form = await new Response(raw, { headers: { 'content-type': req.headers['content-type'] } }).formData();
      const file = form.get('image');
      state.uploads.push({ name: file.name, bytes: Buffer.from(await file.arrayBuffer()) });
      return json(200, { name: file.name, subfolder: '', type: 'input' });
    }
    if (url.pathname === '/prompt' && req.method === 'POST') {
      const { prompt } = body();
      // 실제 서버처럼: 목록에 없는 모델 이름이면 400 과 node_errors 를 준다
      for (const [id, node] of Object.entries(prompt || {})) {
        const name = node.inputs?.ckpt_name;
        if (node.class_type === 'CheckpointLoaderSimple' && !state.checkpoints.includes(name)) {
          return json(400, { error: { type: 'prompt_outputs_failed_validation', message: 'Prompt outputs failed validation', details: '', extra_info: {} }, node_errors: { [id]: { errors: [{ type: 'value_not_in_list', message: 'Value not in list', details: `ckpt_name: '${name}' not in list`, extra_info: { input_name: 'ckpt_name', received_value: name } }], dependent_outputs: [], class_type: node.class_type } } });
        }
      }
      // 실제 서버처럼: input 폴더에 없는 그림을 불러오라고 하면 400 (example.png 는 ComfyUI에 처음부터 들어 있다)
      for (const [id, node] of Object.entries(prompt || {})) {
        const image = node.inputs?.image;
        if (node.class_type === 'LoadImage' && image !== 'example.png' && !state.uploads.some((u) => u.name === image)) {
          return json(400, { error: { type: 'prompt_outputs_failed_validation', message: 'Prompt outputs failed validation', details: '', extra_info: {} }, node_errors: { [id]: { errors: [{ type: 'custom_validation_failed', message: 'Custom validation failed for node', details: `image - Invalid image file: ${image}`, extra_info: { input_name: 'image' } }], dependent_outputs: [], class_type: node.class_type } } });
        }
      }
      const id = crypto.randomUUID();
      state.prompts.push({ id, workflow: prompt });
      polls.set(id, 0);
      // 웹소켓으로 진행 상황을 알린다 (실제 서버의 executing → progress 순서)
      const sampler = Object.entries(prompt).find(([, n]) => /Sampler/.test(n.class_type))?.[0];
      for (const s of sockets) {
        if (sampler) wsSend(s, { type: 'executing', data: { node: sampler, display_node: sampler, prompt_id: id } });
        if (sampler) wsSend(s, { type: 'progress', data: { value: 3, max: 20, prompt_id: id, node: sampler } });
      }
      return json(200, { prompt_id: id, number: state.prompts.length, node_errors: {} });
    }
    if (url.pathname.startsWith('/history/')) {
      const id = url.pathname.slice('/history/'.length);
      const entry = state.prompts.find((p) => p.id === id);
      if (!entry || state.forget) return json(200, {});
      const n = polls.get(id) + 1;
      polls.set(id, n);
      if (n <= state.pollsBeforeDone) return json(200, {});
      if (state.failWith === 'oom') {
        return json(200, { [id]: { outputs: {}, status: { status_str: 'error', completed: false, messages: [['execution_start', { prompt_id: id }], ['execution_error', { prompt_id: id, node_id: '9', node_type: 'KSampler', exception_message: 'Allocation on device \nThis error means you ran out of memory on your GPU.', exception_type: 'torch.OutOfMemoryError', traceback: [] }]] } } });
      }
      const outputs = {};
      for (const [nodeId, node] of Object.entries(entry.workflow)) {
        if (/SaveVideo/.test(node.class_type)) outputs[nodeId] = { images: [{ filename: 'video_00001_.mp4', subfolder: 'smoothie', type: 'output', metadata: { kind: 'video' } }], animated: [true] };
        else if (node.class_type === 'SaveImage') outputs[nodeId] = { images: [{ filename: 'image_00001_.png', subfolder: 'smoothie', type: 'output' }] };
      }
      return json(200, { [id]: { outputs, status: { status_str: 'success', completed: true, messages: [['execution_success', { prompt_id: id }]] } } });
    }
    if (url.pathname === '/view') {
      const isVideo = /\.mp4$/.test(url.searchParams.get('filename') || '');
      res.writeHead(200, { ...headers, 'content-type': isVideo ? 'video/mp4' : 'image/png' });
      return res.end(isVideo ? CLIP : PNG);
    }
    if (url.pathname === '/queue' && req.method === 'GET') {
      const running = state.forget ? [] : state.prompts.filter((p) => polls.get(p.id) <= state.pollsBeforeDone).map((p, i) => [i, p.id, {}, {}, []]);
      return json(200, { queue_running: running, queue_pending: [] });
    }
    if (url.pathname === '/queue' || url.pathname === '/interrupt') { state.lastCancel = { path: url.pathname, body: body() }; res.writeHead(200, headers); return res.end(); }
    json(404, { error: 'not found' });
  });

  // 아주 작은 웹소켓 (서버 → 브라우저로 글 메시지만 보낸다)
  function wsSend(socket, obj) {
    const payload = Buffer.from(JSON.stringify(obj));
    const head = payload.length < 126 ? Buffer.from([0x81, payload.length]) : Buffer.from([0x81, 126, payload.length >> 8, payload.length & 255]);
    try { socket.write(Buffer.concat([head, payload])); } catch { /* 닫힌 연결 */ }
  }
  server.on('upgrade', (req, socket) => {
    const origin = req.headers.origin;
    if (!state.cors && origin && origin !== `http://${req.headers.host}`) { socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    sockets.add(socket);
    state.wsClients++;
    wsSend(socket, { type: 'status', data: { status: { exec_info: { queue_remaining: 0 } } } });
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => sockets.delete(socket));
    socket.on('data', () => {}); // 브라우저가 보내는 것(닫기 등)은 읽고 버린다
  });

  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({
        state,
        url: `http://127.0.0.1:${server.address().port}`,
        close: () => { for (const s of sockets) s.destroy(); server.close(); },
      })
    )
  );
}
