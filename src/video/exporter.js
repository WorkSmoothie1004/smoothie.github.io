// 영상 내보내기: 프레임을 하나씩 정확히 그려 WebCodecs로 인코딩한다(실시간 녹화가 아니라 오프라인 렌더).
// 우선순위: MP4(H.264) → WebM(VP9) → WebM(VP8) → MediaRecorder(실시간) 순으로 가능한 방식을 고른다.
import { Muxer as Mp4Muxer, ArrayBufferTarget as Mp4Target } from '../../vendor/mp4-muxer.mjs';
import { Muxer as WebmMuxer, ArrayBufferTarget as WebmTarget } from '../../vendor/webm-muxer.mjs';
import { sleep } from '../lib/util.js';

const CANDIDATES = [
  { container: 'mp4', mux: 'avc', codec: 'avc1.640034' },
  { container: 'mp4', mux: 'avc', codec: 'avc1.64002A' },
  { container: 'mp4', mux: 'avc', codec: 'avc1.4D4028' },
  { container: 'mp4', mux: 'avc', codec: 'avc1.42E01F' },
  { container: 'webm', mux: 'V_VP9', codec: 'vp09.00.40.08' },
  { container: 'webm', mux: 'V_VP8', codec: 'vp8' },
];

export async function pickCodec(width, height, fps, bitrate) {
  if (typeof VideoEncoder === 'undefined') return null;
  for (const c of CANDIDATES) {
    try {
      const cfg = { codec: c.codec, width, height, bitrate, framerate: fps };
      const { supported } = await VideoEncoder.isConfigSupported(cfg);
      if (supported) return { ...c, config: cfg };
    } catch {
      /* 다음 후보 */
    }
  }
  return null;
}

/**
 * @param {object} o
 * @param {HTMLCanvasElement} o.canvas 렌더 대상 캔버스 (크기는 이미 맞춰져 있어야 함)
 * @param {(time:number, index:number)=>void|Promise<void>} o.drawFrame time(초)의 프레임을 캔버스에 그린다
 * @param {number} o.duration 초
 * @param {number} o.fps
 * @param {(ratio:number)=>void} [o.onProgress]
 * @param {AbortSignal} [o.signal]
 * @returns {Promise<{blob:Blob, ext:string, codec:string, frames:number}>}
 */
export async function exportVideo({ canvas, drawFrame, duration, fps, onProgress, signal }) {
  const width = canvas.width;
  const height = canvas.height;
  const frames = Math.max(1, Math.round(duration * fps));
  const bitrate = Math.round(Math.min(40e6, Math.max(2e6, width * height * fps * 0.16)));
  const picked = await pickCodec(width, height, fps, bitrate);
  if (!picked) return recordRealtime({ canvas, drawFrame, duration, fps, onProgress, signal, bitrate });

  const isMp4 = picked.container === 'mp4';
  const target = isMp4 ? new Mp4Target() : new WebmTarget();
  const muxer = isMp4
    ? new Mp4Muxer({ target, video: { codec: picked.mux, width, height, frameRate: fps }, fastStart: 'in-memory', firstTimestampBehavior: 'offset' })
    : new WebmMuxer({ target, video: { codec: picked.mux, width, height, frameRate: fps }, firstTimestampBehavior: 'offset' });

  let encError = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (e) => { encError = e; },
  });
  encoder.configure({ ...picked.config, latencyMode: 'quality' });

  const frameDur = 1e6 / fps;
  const keyEvery = Math.max(1, Math.round(fps * 2));
  try {
    for (let i = 0; i < frames; i++) {
      if (signal?.aborted) throw new DOMException('내보내기를 취소했습니다', 'AbortError');
      if (encError) throw encError;
      await drawFrame(i / fps, i);
      const frame = new VideoFrame(canvas, { timestamp: Math.round(i * frameDur), duration: Math.round(frameDur) });
      encoder.encode(frame, { keyFrame: i % keyEvery === 0 });
      frame.close();
      while (encoder.encodeQueueSize > 6) await sleep(4);
      if (i % 3 === 0) {
        onProgress?.(i / frames);
        await sleep(0); // 화면이 멈추지 않도록 양보
      }
    }
    await encoder.flush();
    if (encError) throw encError;
    muxer.finalize();
  } finally {
    if (encoder.state !== 'closed') encoder.close();
  }
  onProgress?.(1);
  const blob = new Blob([target.buffer], { type: isMp4 ? 'video/mp4' : 'video/webm' });
  return { blob, ext: picked.container, codec: picked.codec, frames };
}

/** WebCodecs가 없는 브라우저용: 캔버스를 실시간으로 녹화 */
async function recordRealtime({ canvas, drawFrame, duration, fps, onProgress, signal, bitrate }) {
  if (typeof MediaRecorder === 'undefined' || !canvas.captureStream) {
    throw new Error('이 브라우저는 영상 내보내기를 지원하지 않습니다. 최신 Chrome/Edge를 사용해 주세요.');
  }
  const mime = ['video/mp4;codecs=avc1', 'video/webm;codecs=vp9', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m)) || '';
  const stream = canvas.captureStream(fps);
  const rec = new MediaRecorder(stream, { mimeType: mime || undefined, videoBitsPerSecond: bitrate });
  const chunks = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const done = new Promise((res) => (rec.onstop = res));
  rec.start(200);
  const t0 = performance.now();
  let index = 0;
  await new Promise((resolve, reject) => {
    const tick = async () => {
      const t = (performance.now() - t0) / 1000;
      if (signal?.aborted) return reject(new DOMException('내보내기를 취소했습니다', 'AbortError'));
      if (t >= duration) return resolve();
      await drawFrame(t, index++);
      onProgress?.(t / duration);
      requestAnimationFrame(tick);
    };
    tick();
  }).finally(() => rec.stop());
  await done;
  onProgress?.(1);
  const type = rec.mimeType || 'video/webm';
  return { blob: new Blob(chunks, { type }), ext: type.includes('mp4') ? 'mp4' : 'webm', codec: type, frames: index };
}
