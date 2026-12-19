// 갤러리 asset 도우미 (이미지·영상·소리 저장, 썸네일 URL 캐시)
import { putAsset, deleteAsset, listAssets, getAsset } from './db.js';
import { uid, makeThumb, bus } from './util.js';

const thumbUrls = new Map();

export async function addImageAsset(blob, meta = {}) {
  const bmp = await createImageBitmap(blob);
  const thumb = await makeThumb(bmp);
  const asset = { id: uid('img'), kind: 'image', blob, thumb, width: bmp.width, height: bmp.height, meta, created: Date.now() };
  bmp.close();
  await putAsset(asset);
  bus.emit('assets:changed');
  return asset;
}

export async function addVideoAsset(blob, thumb, meta = {}) {
  const asset = { id: uid('vid'), kind: 'video', blob, thumb, meta, created: Date.now() };
  await putAsset(asset);
  bus.emit('assets:changed');
  return asset;
}

/** 소리 파일(음악·목소리). thumb 는 소리 모양을 그린 작은 그림 */
export async function addAudioAsset(blob, thumb, meta = {}) {
  const asset = { id: uid('aud'), kind: 'audio', blob, thumb, meta, created: Date.now() };
  await putAsset(asset);
  bus.emit('assets:changed');
  return asset;
}

export async function removeAsset(id) {
  await deleteAsset(id);
  bus.emit('asset:removed', id);
  const url = thumbUrls.get(id);
  if (url) URL.revokeObjectURL(url);
  thumbUrls.delete(id);
  bus.emit('assets:changed');
}

export function thumbUrl(asset) {
  if (!thumbUrls.has(asset.id)) thumbUrls.set(asset.id, URL.createObjectURL(asset.thumb || asset.blob));
  return thumbUrls.get(asset.id);
}

export async function thumbUrlById(id) {
  if (thumbUrls.has(id)) return thumbUrls.get(id);
  const asset = await getAsset(id);
  return asset ? thumbUrl(asset) : null;
}

export { listAssets, getAsset };
