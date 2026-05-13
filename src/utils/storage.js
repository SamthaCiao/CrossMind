const DB_NAME = 'post-highlight-ext';
const DB_VERSION = 2;
const STORE = 'highlights';
const STORE_SETTINGS = 'settings';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const os = db.createObjectStore(STORE, { keyPath: 'id' });
        os.createIndex('url', 'url', { unique: false });
        os.createIndex('createdAt', 'createdAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_SETTINGS)) {
        db.createObjectStore(STORE_SETTINGS, { keyPath: 'key' });
      }
    };
  });
}

export function putHighlight(record) {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const t = db.transaction(STORE, 'readwrite');
        const store = t.objectStore(STORE);
        const r = store.put(record);
        r.onerror = () => reject(r.error);
        t.oncomplete = () => resolve(record);
        t.onerror = () => reject(t.error);
      })
  );
}

export function getHighlightById(id) {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const t = db.transaction(STORE, 'readonly');
        const r = t.objectStore(STORE).get(id);
        r.onerror = () => reject(r.error);
        r.onsuccess = () => resolve(r.result || null);
      })
  );
}

export function getHighlightsByUrl(url) {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const t = db.transaction(STORE, 'readonly');
        const store = t.objectStore(STORE);
        const idx = store.index('url');
        const out = [];
        const cur = idx.openCursor(IDBKeyRange.only(url));
        cur.onerror = () => reject(cur.error);
        cur.onsuccess = (e) => {
          const c = e.target.result;
          if (c) {
            out.push(c.value);
            c.continue();
          } else {
            out.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
            resolve(out);
          }
        };
      })
  );
}

export function getAllHighlights() {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const t = db.transaction(STORE, 'readonly');
        const store = t.objectStore(STORE);
        const out = [];
        const cur = store.openCursor();
        cur.onerror = () => reject(cur.error);
        cur.onsuccess = (e) => {
          const c = e.target.result;
          if (c) {
            out.push(c.value);
            c.continue();
          } else {
            out.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
            resolve(out);
          }
        };
      })
  );
}

export function deleteHighlight(id) {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const t = db.transaction(STORE, 'readwrite');
        const store = t.objectStore(STORE);
        const r = store.delete(id);
        r.onerror = () => reject(r.error);
        t.oncomplete = () => resolve(true);
        t.onerror = () => reject(t.error);
      })
  );
}

export function getSetting(key) {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const t = db.transaction(STORE_SETTINGS, 'readonly');
        const r = t.objectStore(STORE_SETTINGS).get(key);
        r.onerror = () => reject(r.error);
        r.onsuccess = () => resolve(r.result?.value ?? null);
      })
  );
}

export function putSetting(key, value) {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const t = db.transaction(STORE_SETTINGS, 'readwrite');
        const r = t.objectStore(STORE_SETTINGS).put({ key, value });
        r.onerror = () => reject(r.error);
        t.oncomplete = () => resolve(true);
        t.onerror = () => reject(t.error);
      })
  );
}

export function deleteSetting(key) {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const t = db.transaction(STORE_SETTINGS, 'readwrite');
        const r = t.objectStore(STORE_SETTINGS).delete(key);
        r.onerror = () => reject(r.error);
        t.oncomplete = () => resolve(true);
        t.onerror = () => reject(t.error);
      })
  );
}
