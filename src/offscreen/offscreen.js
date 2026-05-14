/**
 * Offscreen：与桥接页相同逻辑；若环境允许 getFileHandle 则走此路径，否则由 background 回退桥接窗。
 */
import { getSetting } from '../utils/storage.js';
import { mainSiteHostForFilename } from '../utils/page-json.js';
import { canonicalPageUrl } from '../utils/url.js';

const TYPE_WRITE = 'PH_WRITE_OFFSCREEN';
const TYPE_READ = 'PH_READ_OFFSCREEN';

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const t = message?.type;
  if (t === TYPE_WRITE) {
    (async () => {
      const dir = await getSetting('localJsonDir');
      if (!dir) {
        sendResponse({ ok: false, error: 'no_dir' });
        return;
      }
      const { fileName, text } = message.payload || {};
      if (!fileName || typeof text !== 'string') {
        sendResponse({ ok: false, error: 'bad_payload' });
        return;
      }
      const fh = await dir.getFileHandle(fileName, { create: true });
      const w = await fh.createWritable();
      await w.write(text);
      await w.close();
      sendResponse({ ok: true });
    })().catch((e) => {
      sendResponse({ ok: false, error: e?.message || String(e) });
    });
    return true;
  }

  if (t === TYPE_READ) {
    (async () => {
      const dir = await getSetting('localJsonDir');
      if (!dir) {
        sendResponse({ ok: false, error: 'no_dir', doc: null });
        return;
      }
      const raw = String(message.canonicalUrl || '');
      const target = canonicalPageUrl(raw);
      if (!target) {
        sendResponse({ ok: false, error: 'bad_url', doc: null });
        return;
      }
      const suf = mainSiteHostForFilename(target);
      if (!suf || suf === 'unknown') {
        sendResponse({ ok: false, error: 'bad_host', doc: null });
        return;
      }
      const suffix = `_${suf}.json`;
      let best = null;
      let bestTs = -1;
      for await (const handle of dir.values()) {
        if (handle.kind !== 'file') continue;
        const name = handle.name;
        if (!name.endsWith(suffix)) continue;
        const file = await handle.getFile();
        const text = await file.text();
        let obj;
        try {
          obj = JSON.parse(text);
        } catch {
          continue;
        }
        const u = obj?.url;
        if (!u || canonicalPageUrl(u) !== target) continue;
        const ts = Number(obj.updatedAt) || 0;
        if (ts >= bestTs) {
          bestTs = ts;
          best = obj;
        }
      }
      sendResponse({ ok: true, doc: best });
    })().catch((e) => {
      sendResponse({ ok: false, error: e?.message || String(e), doc: null });
    });
    return true;
  }

  return false;
});
