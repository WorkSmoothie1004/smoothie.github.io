// IndexedDB 저장소: 생성한 이미지·영상(assets)과 깊이 맵(depth)을 브라우저 안에 보관한다.

const DB_NAME = 'smoothie-studio';
const DB_VERSION = 1;
let dbPromise;

function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('assets')) {
          const s = db.createObjectStore('assets', { keyPath: 'id' });
          s.createIndex('created', 'created');
        }
        if (!db.objectStoreNames.contains('depth')) db.createObjectStore('depth', { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

function tx(store, mode, fn) {
  return open().then(
    (db) =>
      new Promise((resolve, reject) => {
        const t = db.transaction(store, mode);
        const req = fn(t.objectStore(store));
        t.oncomplete = () => resolve(req && 'result' in req ? req.result : undefined);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      })
  );
}

/** asset: { id, kind: 'image'|'video'|'audio', blob, thumb, meta, created } */
export const putAsset = (asset) => tx('assets', 'readwrite', (s) => s.put(asset));
export const getAsset = (id) => tx('assets', 'readonly', (s) => s.get(id));
export const deleteAsset = (id) =>
  Promise.all([tx('assets', 'readwrite', (s) => s.delete(id)), tx('depth', 'readwrite', (s) => s.delete(id))]);
export async function listAssets() {
  const all = await tx('assets', 'readonly', (s) => s.getAll());
  return (all || []).sort((a, b) => b.created - a.created);
}

/** depth: { id(이미지 asset id), width, height, data(Uint8Array), source } */
export const putDepth = (d) => tx('depth', 'readwrite', (s) => s.put(d));
export const getDepth = (id) => tx('depth', 'readonly', (s) => s.get(id));
