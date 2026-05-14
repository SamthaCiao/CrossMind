import {
  putHighlight,
  getHighlightsByUrl,
  getAllHighlights,
  deleteHighlight,
  getHighlightById,
  getSetting,
} from './utils/storage.js';
import { resolveOpenAiCompatibleConfig } from './utils/llm.js';
import { buildPageJsonDocument, fileNameForPageDoc } from './utils/page-json.js';
import { canonicalPageUrl } from './utils/url.js';

const MSG = {
  SAVE_HIGHLIGHT: 'SAVE_HIGHLIGHT',
  LOAD_FOR_URL: 'LOAD_FOR_URL',
  LIST_ALL: 'LIST_ALL',
  DELETE_HIGHLIGHT: 'DELETE_HIGHLIGHT',
};

const PH_WRITE_OFFSCREEN = 'PH_WRITE_OFFSCREEN';
const PH_READ_OFFSCREEN = 'PH_READ_OFFSCREEN';
const PH_WRITE_BRIDGE = 'PH_WRITE_BRIDGE';
const PH_READ_BRIDGE = 'PH_READ_BRIDGE';

/** 同一 URL 多次保存/删除合并为一次落盘，避免阻塞用户操作 */
const mirrorTimers = new Map();
const MIRROR_DEBOUNCE_MS = 420;

function scheduleLocalJsonMirror(pageUrl) {
  if (!pageUrl) return;
  const prev = mirrorTimers.get(pageUrl);
  if (prev) clearTimeout(prev);
  const t = setTimeout(() => {
    mirrorTimers.delete(pageUrl);
    mirrorPageJsonToLocalDir(pageUrl).catch((e) => console.warn('[CrossMind] 本机 json 写入', e));
  }, MIRROR_DEBOUNCE_MS);
  mirrorTimers.set(pageUrl, t);
}

function pageMetaFromTab(tab) {
  return new Promise((resolve) => {
    if (!tab?.id) {
      resolve({});
      return;
    }
    chrome.scripting.executeScript(
      {
        target: { tabId: tab.id },
        func: () => {
          const pick = (sel) => document.querySelector(sel)?.content || '';
          const title = document.title || '';
          const author =
            pick('meta[name="author"]') ||
            pick('meta[property="article:author"]') ||
            '';
          const site =
            pick('meta[property="og:site_name"]') ||
            pick('meta[name="application-name"]') ||
            '';
          const desc =
            pick('meta[name="description"]') ||
            pick('meta[property="og:description"]') ||
            '';
          const icon =
            document.querySelector('link[rel="icon"]')?.href ||
            document.querySelector('link[rel="shortcut icon"]')?.href ||
            '';
          return { title, author, siteName: site, description: desc, favicon: icon };
        },
      },
      (res) => {
        if (chrome.runtime.lastError || !res?.[0]?.result) {
          resolve({});
          return;
        }
        resolve(res[0].result);
      }
    );
  });
}

async function readAiSettings() {
  const data = await chrome.storage.local.get([
    'llmProvider',
    'aiBaseUrl',
    'aiApiKey',
    'aiModel',
    'contextParagraphs',
  ]);
  const llm = resolveOpenAiCompatibleConfig(data);
  const contextParagraphs =
    Number(data.contextParagraphs) >= 0 ? Number(data.contextParagraphs) : 1;
  return { ...llm, contextParagraphs };
}

async function suggestPageTags({ pageTitle, excerpts }) {
  const { baseUrl, apiKey, model } = await readAiSettings();
  if (!apiKey) {
    throw new Error('请先在选项页填写 API Key');
  }
  if (!baseUrl) {
    throw new Error('请先在选项页选择服务商或填写自定义 Base URL');
  }
  const parts = (excerpts || []).map((t) => String(t || '').trim()).filter(Boolean);
  if (!parts.length) return [];
  const MAX = 12000;
  let bodyText = parts.map((t, i) => `【摘录${i + 1}】\n${t}`).join('\n\n');
  if (bodyText.length > MAX) {
    bodyText = `${bodyText.slice(0, MAX)}\n\n…（摘录过长，已截断）`;
  }
  const url = `${baseUrl.replace(/\/$/, '')}/chat/completions`;
  const body = {
    model,
    temperature: 0.3,
    messages: [
      {
        role: 'system',
        content:
          '你是阅读笔记助手。用户在同一网页中标注了多条摘录（可能覆盖全文不同位置）。请综合这些摘录的主题与关联，输出 5~8 个整页级标签，用英文逗号分隔，不要编号、不要解释。\n' +
          '硬性要求：每个标签必须是「简体中文」词或短语（2~8 字为宜）；禁止使用英文单词或中英混写标签。',
      },
      {
        role: 'user',
        content:
          `请只输出简体中文标签（英文逗号分隔），概括「用户在本页所有摘录整体上」在谈什么。\n\n页面标题：${pageTitle || '（无）'}\n\n用户在本页标注的摘录如下：\n\n${bodyText}`,
      },
    ],
  };
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const t = await res.text();
    throw new Error(`AI 请求失败 ${res.status}: ${t.slice(0, 200)}`);
  }
  const json = await res.json();
  const text = json?.choices?.[0]?.message?.content?.trim() || '';
  return text
    .split(/[,，、]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 10);
}

/** 根据该 URL 下全部摘录重算整页标签，并写回每条 highlight（关闭自动打标时不修改） */
async function regeneratePageTagsForUrl(pageUrl) {
  if (!pageUrl) return;
  const { autoAiTagsOnSave } = await chrome.storage.local.get('autoAiTagsOnSave');
  if (autoAiTagsOnSave === false) return;
  const list = await loadHighlightsForPageUrl(pageUrl);
  if (!list.length) return;
  const excerpts = list.map((h) => h.highlighted_sentence).filter(Boolean);
  if (!excerpts.length) return;
  try {
    const llm = await readAiSettings();
    if (!llm.apiKey || !llm.baseUrl) return;
    const pageTitle = list[0]?.title || '';
    const pageTags = await suggestPageTags({ pageTitle, excerpts });
    const now = Date.now();
    for (const h of list) {
      await putHighlight({
        ...h,
        url: canonicalPageUrl(h.url),
        tags: pageTags,
        aiGenerated: true,
        updatedAt: now,
      });
    }
  } catch (e) {
    console.warn('[CrossMind] 整页标签生成失败', e);
  }
}

/** 优先在 Offscreen 中读写；若环境拒绝 FileSystemHandle（常见），再回退到最小化桥接窗 */
async function ensureOffscreenWriter() {
  if (!chrome.offscreen?.createDocument) return;
  const path = 'src/offscreen/offscreen.html';
  let has = false;
  if (chrome.runtime.getContexts) {
    try {
      const ctx = await chrome.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT'],
      });
      has =
        Array.isArray(ctx) &&
        ctx.some((c) => String(c.documentUrl || '').includes('offscreen.html'));
    } catch {
      has = false;
    }
  }
  if (has) return;
  try {
    await chrome.offscreen.createDocument({
      url: path,
      reasons: ['DOM_SCRAPING'],
      justification:
        '在 Offscreen 文档中尝试使用 File System Access API 将高亮 JSON 写入用户授权目录；失败时由桥接扩展页接管',
    });
  } catch (e) {
    const msg = String(e?.message || e);
    if (!msg.includes('Only a single offscreen')) throw e;
  }
}
let fsBridgeWindowId = null;
/** 并发下必须用「单例 Promise」避免多个 chrome.windows.create */
let fsBridgeOpeningPromise = null;
const SESSION_FS_BRIDGE_WIN = 'fsBridgeWindowId';

async function findExistingFsBridgeWindowId() {
  const needle = 'fs-bridge/fs-bridge.html';
  try {
    const wins = await chrome.windows.getAll({ populate: true });
    for (const w of wins) {
      for (const t of w.tabs || []) {
        if (String(t.url || '').includes(needle)) return w.id;
      }
    }
  } catch (_) {}
  return null;
}

async function ensureFsBridgeWindow() {
  let sid = null;
  try {
    if (chrome.storage?.session?.get) {
      const o = await chrome.storage.session.get(SESSION_FS_BRIDGE_WIN);
      sid = o[SESSION_FS_BRIDGE_WIN] ?? null;
    }
  } catch (_) {}
  if (sid != null) {
    try {
      await chrome.windows.get(sid);
      fsBridgeWindowId = sid;
      return;
    } catch {
      try {
        await chrome.storage.session.remove(SESSION_FS_BRIDGE_WIN);
      } catch (_) {}
    }
  }
  try {
    if (fsBridgeWindowId != null) {
      await chrome.windows.get(fsBridgeWindowId);
      return;
    }
  } catch {
    fsBridgeWindowId = null;
  }

  const reuse = await findExistingFsBridgeWindowId();
  if (reuse != null) {
    fsBridgeWindowId = reuse;
    await chrome.storage.session.set({ [SESSION_FS_BRIDGE_WIN]: reuse }).catch(() => {});
    return;
  }

  fsBridgeOpeningPromise =
    fsBridgeOpeningPromise ||
    (async () => {
      const url = chrome.runtime.getURL('src/fs-bridge/fs-bridge.html');
      let win;
      try {
        win = await chrome.windows.create({
          url,
          type: 'popup',
          focused: false,
          state: 'minimized',
        });
      } catch {
        win = await chrome.windows.create({
          url,
          type: 'popup',
          width: 1,
          height: 1,
          left: 0,
          top: 0,
          focused: false,
        });
      }
      fsBridgeWindowId = win.id;
      await chrome.storage.session.set({ [SESSION_FS_BRIDGE_WIN]: win.id }).catch(() => {});
      await new Promise((r) => setTimeout(r, 280));
    })().finally(() => {
      fsBridgeOpeningPromise = null;
    });
  await fsBridgeOpeningPromise;
}

function sendMirrorMessage(message) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(message, (res) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      resolve(res);
    });
  });
}

async function sendMirrorWriteWithRetry(type, payload) {
  let last = null;
  for (let i = 0; i < 6; i++) {
    last = await sendMirrorMessage({ type, payload });
    if (last?.ok) return last;
    const err = String(last?.error || '');
    if (!err.includes('Receiving end') && !err.includes('Could not establish connection')) {
      return last;
    }
    await new Promise((r) => setTimeout(r, 80 + i * 40));
  }
  return last;
}

async function sendMirrorReadWithRetry(type, canonicalUrl) {
  let last = null;
  for (let i = 0; i < 6; i++) {
    last = await sendMirrorMessage({ type, canonicalUrl });
    if (last?.ok) return last;
    const err = String(last?.error || '');
    if (!err.includes('Receiving end') && !err.includes('Could not establish connection')) {
      return last;
    }
    await new Promise((r) => setTimeout(r, 80 + i * 40));
  }
  return last;
}

function isFsAccessContextError(err) {
  const s = String(err || '');
  return (
    s.includes('getFileHandle') ||
    s.includes('not allowed') ||
    s.includes('current context') ||
    s.includes('user agent')
  );
}

async function dispatchMirrorWrite(fileName, text) {
  let { mirrorDiskWriteBackend } = await chrome.storage.local.get('mirrorDiskWriteBackend');
  if (mirrorDiskWriteBackend !== 'bridge') {
    await ensureOffscreenWriter();
    const res = await sendMirrorWriteWithRetry(PH_WRITE_OFFSCREEN, { fileName, text });
    if (res?.ok) {
      await chrome.storage.local.set({ mirrorDiskWriteBackend: 'offscreen' });
      return res;
    }
    if (isFsAccessContextError(res?.error)) {
      await chrome.storage.local.set({ mirrorDiskWriteBackend: 'bridge' });
    } else {
      return res;
    }
  }
  await ensureFsBridgeWindow();
  return sendMirrorWriteWithRetry(PH_WRITE_BRIDGE, { fileName, text });
}

async function dispatchMirrorRead(canonicalUrl) {
  let { mirrorDiskWriteBackend } = await chrome.storage.local.get('mirrorDiskWriteBackend');
  if (mirrorDiskWriteBackend !== 'bridge') {
    await ensureOffscreenWriter();
    const res = await sendMirrorReadWithRetry(PH_READ_OFFSCREEN, canonicalUrl);
    if (res?.ok) {
      await chrome.storage.local.set({ mirrorDiskWriteBackend: 'offscreen' });
      return res;
    }
    if (isFsAccessContextError(res?.error)) {
      await chrome.storage.local.set({ mirrorDiskWriteBackend: 'bridge' });
    } else {
      return res;
    }
  }
  await ensureFsBridgeWindow();
  return sendMirrorReadWithRetry(PH_READ_BRIDGE, canonicalUrl);
}

/** 避免同一页短时间重复扫目录 */
const exportReadCache = new Map();

function recordsFromExportDoc(doc) {
  if (!doc?.highlights || !Array.isArray(doc.highlights)) return [];
  const pageUrl = canonicalPageUrl(doc.url);
  const title = doc.title || '';
  const pageTags = Array.isArray(doc.pageTags) ? doc.pageTags : [];
  return doc.highlights.map((h) => {
    if (h.highlighted_sentence != null) {
      return {
        ...h,
        url: canonicalPageUrl(h.url || pageUrl),
        highlighted_sentence: h.highlighted_sentence,
        context_paragraphs: Array.isArray(h.context_paragraphs)
          ? h.context_paragraphs
          : Array.isArray(h.context)
            ? h.context
            : [],
        tags: Array.isArray(h.tags) && h.tags.length ? h.tags : pageTags,
      };
    }
    return {
      id: h.id,
      url: pageUrl,
      title,
      highlighted_sentence: h.text ?? '',
      context_paragraphs: Array.isArray(h.context) ? h.context : [],
      tags: pageTags,
      aiGenerated: !!doc.pageTagsAiGenerated,
      siteName: doc.siteName || '',
      author: '',
      description: '',
      favicon: '',
      createdAt: h.createdAt,
      updatedAt: h.updatedAt,
    };
  });
}

async function readExportDocCached(canonicalUrl) {
  const dirHandle = await getSetting('localJsonDir');
  if (!dirHandle) return null;
  const now = Date.now();
  const hit = exportReadCache.get(canonicalUrl);
  if (hit && now - hit.t < 12000) {
    return hit.doc;
  }
  const res = await dispatchMirrorRead(canonicalUrl);
  const doc = res?.ok ? res.doc || null : null;
  exportReadCache.set(canonicalUrl, { t: now, doc });
  return doc;
}

/** IndexedDB 为主；export 补充 id。IndexedDB 非空时限制合并频率，减轻桥接页扫盘与后台压力 */
const exportMergeThrottle = new Map();

async function mergeHighlightsFromExport(canonicalUrl, idbList) {
  try {
    const now = Date.now();
    if (idbList.length > 0) {
      const last = exportMergeThrottle.get(canonicalUrl) || 0;
      if (now - last < 12000) return idbList;
      exportMergeThrottle.set(canonicalUrl, now);
    }
    const doc = await readExportDocCached(canonicalUrl);
    if (!doc) return idbList;
    const fromFile = recordsFromExportDoc(doc);
    if (!fromFile.length) return idbList;
    const byId = new Map();
    for (const h of idbList) {
      byId.set(h.id, h);
    }
    for (const h of fromFile) {
      if (!byId.has(h.id)) {
        byId.set(h.id, h);
      }
    }
    return [...byId.values()].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  } catch {
    return idbList;
  }
}

/** 与 content 侧一致，用于同页去重（含弯引号/直引号统一，避免同句多条） */
function normalizeHighlightSentence(s) {
  return String(s || '')
    .replace(/[\u2018\u2019\u2032\u2035]/g, "'")
    .replace(/[\u201c\u201d\u00ab\u00bb]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 仅用于去重比对：统一弯引号/书名号等，避免「同句不同 Unicode」漏合并 */
function normalizeForDedupe(s) {
  return normalizeHighlightSentence(s)
    .replace(/[\u201c\u201d\u201e\u00ab\u00bb\u300c\u300d\uff02]/g, '"')
    .replace(/[\u2018\u2019\uff07]/g, "'");
}

/** 同一句 / 一句为另一句子串时视为同一条（避免多版本金句与多次打标） */
function isSameOrContainedHighlight(a, b) {
  const A = normalizeForDedupe(a);
  const B = normalizeForDedupe(b);
  if (!A || !B) return false;
  if (A === B) return true;
  const shorter = A.length <= B.length ? A : B;
  if (shorter.length < 12) return false;
  return A.includes(B) || B.includes(A);
}

function findDuplicateHighlight(existingList, sentence) {
  if (!existingList?.length || !sentence) return null;
  let best = null;
  for (const h of existingList) {
    if (!isSameOrContainedHighlight(sentence, h.highlighted_sentence)) continue;
    if (!best) {
      best = h;
      continue;
    }
    const cur = normalizeForDedupe(h.highlighted_sentence).length;
    const prev = normalizeForDedupe(best.highlighted_sentence).length;
    if (cur > prev) best = h;
  }
  return best;
}

/** 清理同页「一长包一短」的历史重复条，只保留最长金句那条 */
async function dedupeStoredHighlightsForUrl(pageUrl) {
  const list = await loadHighlightsForPageUrl(pageUrl);
  if (list.length < 2) return 0;
  const byLen = [...list].sort(
    (a, b) =>
      normalizeForDedupe(b.highlighted_sentence).length -
      normalizeForDedupe(a.highlighted_sentence).length
  );
  const survivors = [];
  const toDelete = [];
  for (const h of byLen) {
    if (
      survivors.some((s) =>
        isSameOrContainedHighlight(h.highlighted_sentence, s.highlighted_sentence)
      )
    ) {
      toDelete.push(h.id);
    } else {
      survivors.push(h);
    }
  }
  for (const id of toDelete) {
    await deleteHighlight(id);
  }
  return toDelete.length;
}

/** 与 IndexedDB 对齐：先精确 url，再 canonical，再全表按 canonical 过滤（兼容旧数据带 hash） */
async function loadHighlightsForPageUrl(url) {
  const c = canonicalPageUrl(url);
  let list = await getHighlightsByUrl(c);
  if (list.length) return list;
  list = await getHighlightsByUrl(String(url || ''));
  if (list.length) return list;
  const all = await getAllHighlights();
  return all.filter((h) => canonicalPageUrl(h.url) === c);
}

async function mirrorPageJsonToLocalDir(pageUrl) {
  const { localJsonMirrorEnabled } = await chrome.storage.local.get('localJsonMirrorEnabled');
  if (!localJsonMirrorEnabled || !pageUrl) {
    console.info('[CrossMind] 跳过写盘：未开启目录镜像或 URL 为空');
    return;
  }
  const dirHandle = await getSetting('localJsonDir');
  if (!dirHandle) {
    console.info('[CrossMind] 跳过写盘：未绑定 export 目录');
    return;
  }
  const key = canonicalPageUrl(pageUrl);
  await dedupeStoredHighlightsForUrl(key);
  const list = await loadHighlightsForPageUrl(key);
  const doc = buildPageJsonDocument(key, list);
  const text = JSON.stringify(doc, null, 2);
  const fileName = fileNameForPageDoc(doc);

  const res = await dispatchMirrorWrite(fileName, text);
  if (res?.ok) {
    console.info('[CrossMind] 已写入', fileName, `(${list.length} 条高亮)`);
    exportReadCache.delete(key);
  } else {
    console.warn('[CrossMind] 本机 JSON 同步失败', res?.error);
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (
    message?.type === PH_WRITE_OFFSCREEN ||
    message?.type === PH_READ_OFFSCREEN ||
    message?.type === PH_WRITE_BRIDGE ||
    message?.type === PH_READ_BRIDGE
  ) {
    return;
  }
  (async () => {
    if (message?.type === MSG.SAVE_HIGHLIGHT) {
      const tab = sender.tab;
      const now = Date.now();
      const meta = await pageMetaFromTab(tab);
      const payload = message.payload || {};
      const id = payload.id || crypto.randomUUID();
      let record = {
        id,
        url: canonicalPageUrl(tab?.url || payload.url || ''),
        title: meta.title || payload.title || '',
        author: meta.author || payload.author || '',
        highlighted_sentence: payload.highlighted_sentence || '',
        context_paragraphs: Array.isArray(payload.context_paragraphs)
          ? payload.context_paragraphs
          : [],
        tags: [],
        aiGenerated: false,
        siteName: meta.siteName || '',
        description: meta.description || '',
        favicon: meta.favicon || '',
        createdAt: payload.createdAt || now,
        updatedAt: now,
      };
      const existingList = await loadHighlightsForPageUrl(record.url);
      const dup = findDuplicateHighlight(existingList, record.highlighted_sentence);
      if (dup) {
        const newLen = normalizeForDedupe(record.highlighted_sentence).length;
        const oldLen = normalizeForDedupe(dup.highlighted_sentence).length;
        const longerText =
          newLen >= oldLen ? record.highlighted_sentence : dup.highlighted_sentence;
        record = {
          ...dup,
          id: dup.id,
          highlighted_sentence: longerText,
          context_paragraphs: record.context_paragraphs,
          title: record.title || dup.title,
          author: record.author || dup.author,
          siteName: record.siteName || dup.siteName,
          description: record.description || dup.description,
          favicon: record.favicon || dup.favicon,
          updatedAt: now,
        };
      }
      const { autoAiTagsOnSave } = await chrome.storage.local.get('autoAiTagsOnSave');
      const wantAuto = autoAiTagsOnSave !== false;
      if (dup) {
        record.tags = dup.tags || [];
      }
      await putHighlight(record);
      await dedupeStoredHighlightsForUrl(record.url);
      if (wantAuto) {
        await regeneratePageTagsForUrl(record.url);
      }
      const saved = await getHighlightById(record.id);
      sendResponse({ ok: true, record: saved || record });
      exportMergeThrottle.delete(record.url);
      scheduleLocalJsonMirror(record.url);
      return;
    }

    if (message?.type === MSG.LOAD_FOR_URL) {
      const url = canonicalPageUrl(message.url || sender.tab?.url || '');
      let list = await loadHighlightsForPageUrl(url);
      list = await mergeHighlightsFromExport(url, list);
      sendResponse({ ok: true, list });
      return;
    }

    if (message?.type === MSG.LIST_ALL) {
      const list = await getAllHighlights();
      sendResponse({ ok: true, list });
      return;
    }

    if (message?.type === MSG.DELETE_HIGHLIGHT) {
      const existing = await getHighlightById(message.id);
      const pageUrl = existing?.url || '';
      await deleteHighlight(message.id);
      sendResponse({ ok: true });
      if (pageUrl) {
        await regeneratePageTagsForUrl(pageUrl);
        scheduleLocalJsonMirror(pageUrl);
      }
      return;
    }

    sendResponse({ ok: false, error: 'unknown_message' });
  })().catch((e) => {
    sendResponse({ ok: false, error: e?.message || String(e) });
  });
  return true;
});

/** 扩展安装/更新后对 IndexedDB 全页去重（清理历史重复条） */
async function dedupeAllStoredHighlights() {
  const all = await getAllHighlights();
  const urls = [...new Set(all.map((h) => h.url).filter(Boolean))];
  for (const url of urls) {
    await dedupeStoredHighlightsForUrl(url);
  }
}

chrome.runtime.onInstalled.addListener((d) => {
  (async () => {
    await chrome.storage.local.remove(['jsonMirrorExportMode']);
    if (d.reason === 'install') {
      const url = new URL(chrome.runtime.getURL('src/options/options.html'));
      url.searchParams.set('install', '1');
      await chrome.tabs.create({ url: url.href, active: true });
    }
  })();

  if (d.reason === 'install' || d.reason === 'update') {
    dedupeAllStoredHighlights().catch((e) =>
      console.warn('[CrossMind] 全库去重失败', e)
    );
  }
});
