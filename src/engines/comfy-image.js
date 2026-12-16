// 내 PC 이미지 엔진: 내 컴퓨터의 ComfyUI에 있는 그림 모델(체크포인트)로 그린다. 로고도 횟수 제한도 없다.
import { ensureComfy, runWorkflow, loadComfySettings } from './comfy.js';
import { textToImage } from './comfy-workflows.js';

/** 고른 모델이 목록에 있으면 그것을, 없으면 첫 번째 모델을 쓴다. */
export function pickCheckpoint(info, wanted = loadComfySettings().ckpt) {
  const list = info?.lists?.checkpoints || [];
  return list.includes(wanted) ? wanted : list[0] || null;
}

export const comfyEngine = {
  id: 'comfy',
  name: '내 PC (ComfyUI)',
  note: '내 PC의 ComfyUI에 있는 그림 모델로 그립니다. 서버 로고가 없고 횟수 제한도 없습니다. 연결 방법은 「AI 영상」 탭에 있습니다.',

  async check() {
    try {
      const info = await ensureComfy();
      if (!info.lists.checkpoints.length) {
        return { ok: false, info, reason: 'ComfyUI에 그림 모델이 없습니다. models/checkpoints 폴더에 모델 파일(.safetensors)을 넣고 다시 눌러 주세요.' };
      }
      return { ok: true, info };
    } catch (e) {
      return { ok: false, reason: e.message };
    }
  },

  /** @returns {Promise<Blob>} */
  async generate({ prompt, width, height, seed, signal, onStatus }) {
    const info = await ensureComfy({ signal, onStatus });
    const ckpt = pickCheckpoint(info);
    if (!ckpt) throw new Error('ComfyUI에 그림 모델이 없습니다. models/checkpoints 폴더에 모델 파일을 넣어 주세요.');
    const s = loadComfySettings();
    const wf = textToImage({ ckpt, prompt, width, height, seed, steps: Number(s.imgSteps) || 25, cfg: Number(s.imgCfg) || 7 });
    const results = await runWorkflow(info.url, wf, { signal, onStatus: (text) => onStatus?.(text) });
    const image = results.find((r) => r.kind === 'image');
    if (!image) throw new Error('ComfyUI가 그림을 돌려주지 않았습니다.');
    return image.blob;
  },
};
