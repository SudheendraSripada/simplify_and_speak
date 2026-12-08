// IndexedDB audio blob cache for offline resilience and instant chunk scrubbing

const DB_NAME = "simplify-speak-audio-cache";
const DB_VERSION = 1;
const STORE_NAME = "chunks";
const MAX_ENTRIES = 500;

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: "key" });
        store.createIndex("lastAccessed", "lastAccessed", { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

function hashText(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/**
 * Builds deterministic cache key per (responseHash, mode, chunkIndex, voiceId).
 * Falls back to text hash when responseHash is absent (e.g. test audio).
 */
export function buildCacheKey({ responseHash, mode, chunkIndex, voiceId, provider, text }) {
  const voice = voiceId || "default";
  if (responseHash && chunkIndex !== undefined && chunkIndex !== null) {
    return `${responseHash}|${mode || "as-is"}|${chunkIndex}|${provider || "browser"}|${voice}`;
  }
  return `ad_hoc|${provider || "browser"}|${voice}|${hashText(text || "")}_${(text || "").length}`;
}

export async function getCachedAudio(key) {
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => {
        const record = req.result;
        if (!record) return resolve(null);
        record.lastAccessed = Date.now();
        store.put(record);
        resolve(record);
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function putCachedAudio(key, blob, mimeType) {
  if (!blob || blob.size === 0) return;
  try {
    const db = await openDb();
    await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      store.put({
        key,
        blob,
        mimeType: mimeType || blob.type || "audio/mpeg",
        size: blob.size,
        lastAccessed: Date.now()
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    await evictIfNeeded(db);
  } catch {
    // Cache write failures should never block playback
  }
}

async function evictIfNeeded(db) {
  const tx = db.transaction(STORE_NAME, "readwrite");
  const store = tx.objectStore(STORE_NAME);
  const countReq = store.count();
  countReq.onsuccess = () => {
    const excess = countReq.result - MAX_ENTRIES;
    if (excess <= 0) return;
    const idx = store.index("lastAccessed");
    let deleted = 0;
    idx.openCursor().onsuccess = (e) => {
      const cursor = e.target.result;
      if (cursor && deleted < excess) {
        cursor.delete();
        deleted++;
        cursor.continue();
      }
    };
  };
}

export async function clearAudioCache() {
  try {
    const db = await openDb();
    await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore
  }
}

export async function getCacheStats() {
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      let count = 0;
      let totalBytes = 0;
      store.openCursor().onsuccess = (e) => {
        const cursor = e.target.result;
        if (cursor) {
          count++;
          totalBytes += cursor.value.size || 0;
          cursor.continue();
        } else {
          resolve({ count, totalBytes });
        }
      };
      tx.onerror = () => resolve({ count: 0, totalBytes: 0 });
    });
  } catch {
    return { count: 0, totalBytes: 0 };
  }
}
