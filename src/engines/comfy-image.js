// 내 PC 이미지 엔진: 내 컴퓨터의 ComfyUI에 있는 그림 모델로 그린다. 로고도 횟수 제한도 없다.
// 모델은 두 가지를 쓸 수 있다.
//  - FLUX.2 klein 4B: 캐릭터 기준 그림을 보고 그릴 수 있다(생김새가 그대로 유지된다). 글만으로도 그린다.
//  - 체크포인트(SD 1.5·SDXL 등 한 파일짜리 모델): 글만으로 그린다.
import { ensureComfy, runWorkflow, uploadImage, loadComfySettings, comfyInfo, warmUp } from './comfy.js';
import { textToImage, kleinImage, kleinWarmup, findKleinModels, KLEIN_MAX_REFS, refMegapixelsFor, imageSizeFor, fitRefMegapixels } from './comfy-workflows.js';
import { blobHash } from '../lib/util.js';

/** 모델 고르기 목록에서 FLUX.2 klein 을 가리키는 값 */
export const KLEIN_ID = '@flux2-klein';

/** 그림의 가로·세로. 읽지 못하면 [0, 0] (그때는 고른 크기 그대로 읽힌다) */
async function imageSize(blob) {
  try {
    const bmp = await createImageBitmap(blob);
    const size = [bmp.width, bmp.height];
    bmp.close();
    return size;
  } catch {
    return [0, 0];
  }
}

/** 고른 체크포인트가 목록에 있으면 그것을, 없으면 첫 번째를 쓴다. */
export function pickCheckpoint(info, wanted = loadComfySettings().ckpt) {
  const list = info?.lists?.checkpoints || [];
  return list.includes(wanted) ? wanted : list[0] || null;
}

/**
 * 이번에 쓸 그림 모델을 정한다.
 * 참고 그림이 있으면(needReference) FLUX.2 klein 을 먼저 쓰고, 아니면 사용자가 고른 것 → klein → 첫 체크포인트 순서.
 * @returns {{kind:'klein', models:object} | {kind:'ckpt', name:string} | null}
 */
export function pickImageModel(info, { wanted = loadComfySettings().ckpt, needReference = false } = {}) {
  const klein = findKleinModels(info);
  const ckpts = info?.lists?.checkpoints || [];
  if (klein.ready && (needReference || wanted === KLEIN_ID || !ckpts.includes(wanted))) return { kind: 'klein', models: klein };
  const name = pickCheckpoint(info, wanted);
  return name ? { kind: 'ckpt', name } : null;
}

/**
 * 연결돼 있고 이번에 FLUX.2 klein 으로 그리게 되면, 프롬프트를 쓰는 동안 같은 파일을 미리 읽혀 둔다(첫 그림 빠르게).
 * needReference: 캐릭터 기준 그림을 볼 일이 있으면(대본) 고른 체크포인트가 있어도 klein 을 쓰게 되므로 true.
 * 체크포인트 모델은 미리 읽지 않는다.
 */
export function warmImageModel({ needReference = false } = {}) {
  const info = comfyInfo();
  if (!info) return;
  const model = pickImageModel(info, { needReference });
  if (model?.kind !== 'klein') return;
  const { unet, clip, vae } = model.models;
  warmUp('klein', ['klein', unet, clip, vae].join('|'), () => kleinWarmup({ models: model.models }));
}

export const comfyEngine = {
  id: 'comfy',
  name: '내 PC (ComfyUI)',
  note: '내 PC의 ComfyUI에 있는 그림 모델로 그립니다. 서버 로고가 없고 횟수 제한도 없습니다. FLUX.2 klein 모델이 있으면 캐릭터 기준 그림을 보고 그려서 생김새가 유지됩니다. 연결 방법은 「AI 영상」 탭에 있습니다.',

  async check() {
    try {
      const info = await ensureComfy();
      if (!pickImageModel(info)) {
        return { ok: false, info, reason: 'ComfyUI에 그림 모델이 없습니다. 「캐릭터」 탭의 안내대로 FLUX.2 klein 파일을 넣거나, models/checkpoints 폴더에 모델 파일(.safetensors)을 넣고 다시 눌러 주세요.' };
      }
      return { ok: true, info };
    } catch (e) {
      return { ok: false, reason: e.message };
    }
  },

  /** 캐릭터 기준 그림을 보고 그릴 수 있는 상태인지 (FLUX.2 klein 파일이 다 있는지) */
  async referenceReady({ signal, onStatus } = {}) {
    try {
      return findKleinModels(await ensureComfy({ signal, onStatus })).ready;
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      return false;
    }
  },

  /**
   * @param {{prompt:string,width:number,height:number,seed:number,signal?:AbortSignal,onStatus?:Function,refs?:Blob[],fit?:boolean}} opts
   *   refs: 참고할 그림(캐릭터 기준 그림). 프롬프트에서는 순서대로 image 1, image 2 … 로 부른다.
   *   fit: 고른 크기(16:9 등)로 그리는 경우. 그래픽 카드가 없으면 「그림 크기」 설정대로 줄여 그린다.
   *        영상 크기에 맞춰야 하는 그림(AI 영상 첫 장면)처럼 크기를 직접 정한 경우에는 false.
   * @returns {Promise<Blob>}
   */
  async generate({ prompt, width, height, seed, signal, onStatus, refs = [], fit = false }) {
    const info = await ensureComfy({ signal, onStatus });
    if (fit) ({ width, height } = imageSizeFor(width, height, loadComfySettings().cpuSize, info.deviceType));
    const model = pickImageModel(info, { needReference: refs.length > 0 });
    if (!model) throw new Error('ComfyUI에 그림 모델이 없습니다. models/checkpoints 폴더에 모델 파일을 넣어 주세요.');
    const s = loadComfySettings();
    let wf;
    if (model.kind === 'klein') {
      const names = [];
      const sizes = [];
      // 그래픽 카드가 없으면(CPU) 작게 읽는다. 어느 쪽이든 원래 크기보다는 키우지 않는다
      const want = refMegapixelsFor(s.refMegapixels, info.deviceType);
      for (const blob of refs.slice(0, KLEIN_MAX_REFS)) {
        sizes.push(fitRefMegapixels(want, ...(await imageSize(blob))));
        onStatus?.(`캐릭터 기준 그림을 내 PC로 보내는 중… (${names.length + 1}/${Math.min(refs.length, KLEIN_MAX_REFS)})`);
        // 같은 그림은 같은 이름으로 올라가게 한다 (ComfyUI가 이미 읽어 둔 것을 다시 쓴다)
        const ext = (blob.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
        names.push(await uploadImage(info.url, blob, `smoothie-ref-${await blobHash(blob)}.${ext}`, { signal }));
      }
      wf = kleinImage({ models: model.models, prompt, refs: names, width, height, seed, refMegapixels: sizes });
    } else {
      wf = textToImage({ ckpt: model.name, prompt, width, height, seed, steps: Number(s.imgSteps) || 25, cfg: Number(s.imgCfg) || 7 });
    }
    const results = await runWorkflow(info.url, wf, { signal, onStatus: (text) => onStatus?.(text) });
    const image = results.find((r) => r.kind === 'image');
    if (!image) throw new Error('ComfyUI가 그림을 돌려주지 않았습니다.');
    return image.blob;
  },
};
