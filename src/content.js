/** 与 background / IndexedDB 对齐（内联，避免 content script 用 module 在少数站点加载异常） */
function canonicalPageUrl(u) {
  try {
    const x = new URL(String(u || ''));
    return `${x.origin}${x.pathname}${x.search}`;
  } catch {
    return String(u || '').split('#')[0];
  }
}

function isExtCtx() {
  try {
    return (
      typeof chrome !== 'undefined' &&
      Boolean(chrome.runtime?.id) &&
      typeof chrome.runtime?.sendMessage === 'function'
    );
  } catch {
    return false;
  }
}

const HL_CLASS = 'ph-ext-highlight';
const TOOL_ID = 'ph-ext-toolbar';

let toolbarEl = null;
let lastRange = null;
let restoreObserver = null;

const MSG = {
  SAVE_HIGHLIGHT: 'SAVE_HIGHLIGHT',
  LOAD_FOR_URL: 'LOAD_FOR_URL',
};

function send(type, payload) {
  return new Promise((resolve) => {
    try {
      if (!isExtCtx()) {
        resolve({ ok: false, error: 'Extension context invalidated.' });
        return;
      }
      chrome.runtime.sendMessage({ type, ...payload }, (res) => {
        const err = chrome.runtime?.lastError;
        if (err) {
          resolve({ ok: false, error: err.message || 'runtime_error' });
          return;
        }
        resolve(res);
      });
    } catch (e) {
      resolve({ ok: false, error: e?.message || String(e) });
    }
  });
}

async function storageLocalGet(keys) {
  try {
    if (!isExtCtx()) return {};
    const local = chrome.storage?.local;
    if (!local || typeof local.get !== 'function') return {};
    return await local.get(keys);
  } catch {
    return {};
  }
}

function paragraphEl(node) {
  let el = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
  while (el && el !== document.body) {
    const t = el.tagName?.toLowerCase();
    if (['p', 'blockquote', 'li', 'pre', 'h1', 'h2', 'h3', 'h4', 'td', 'th'].includes(t)) {
      return el;
    }
    el = el.parentElement;
  }
  return node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
}

function textOf(el) {
  return (el?.innerText || '').replace(/\s+/g, ' ').trim();
}

function normalizeWs(s) {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

function dedupeContextLines(lines) {
  const seen = new Set();
  const out = [];
  for (const raw of lines || []) {
    const t = normalizeWs(raw);
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

async function getContextParagraphs(range) {
  const { contextParagraphs: nRaw } = await storageLocalGet(['contextParagraphs']);
  const n = Math.min(5, Math.max(0, Number(nRaw) >= 0 ? Number(nRaw) : 1));
  const startBlock = paragraphEl(range.startContainer);
  const endBlock = paragraphEl(range.endContainer);
  const before = [];
  let el = startBlock;
  for (let i = 0; i < n && el; i++) {
    const prev = el.previousElementSibling;
    if (!prev) break;
    const txt = textOf(prev);
    if (txt) before.push(txt);
    el = prev;
  }
  before.reverse();
  const after = [];
  el = endBlock;
  for (let i = 0; i < n && el; i++) {
    const next = el.nextElementSibling;
    if (!next) break;
    const txt = textOf(next);
    if (txt) after.push(txt);
    el = next;
  }
  const merged = dedupeContextLines([...before, ...after]);
  const hy = normalizeWs(range.toString());
  if (!hy) return merged;
  return merged.filter((p) => {
    const P = normalizeWs(p);
    if (P.length < 8) return true;
    return !hy.includes(P);
  });
}

function removeFloatingUi() {
  toolbarEl?.remove();
  toolbarEl = null;
}

function placeNear(rect, el) {
  const pad = 8;
  const h = el.offsetHeight || 40;
  const top = Math.min(window.innerHeight - h - pad, rect.bottom + pad);
  const left = Math.min(window.innerWidth - 220, rect.left);
  el.style.top = `${Math.max(pad, top)}px`;
  el.style.left = `${Math.max(pad, left)}px`;
}

function ensureToolbar() {
  if (toolbarEl) return toolbarEl;
  const root = document.createElement('div');
  root.id = TOOL_ID;
  root.innerHTML = `
      <button type="button" data-a="save">保存高亮</button>
      <button type="button" data-a="close">×</button>
    `;
  root.querySelector('[data-a="save"]').addEventListener('click', onSave);
  root.querySelector('[data-a="close"]').addEventListener('click', () => removeFloatingUi());
  document.documentElement.appendChild(root);
  toolbarEl = root;
  return root;
}

async function onSave() {
  if (!lastRange || !isExtCtx()) return;
  try {
    const sentence = lastRange.toString().replace(/\s+/g, ' ').trim();
    if (!sentence) return;
    const context_paragraphs = await getContextParagraphs(lastRange);
    const res = await send(MSG.SAVE_HIGHLIGHT, {
      payload: {
        highlighted_sentence: sentence,
        context_paragraphs,
      },
    });
    if (!res?.ok) {
      const err = String(res?.error || '');
      if (err.includes('invalidated') || err.includes('Receiving end')) {
        alert('扩展已重新加载，请刷新本页后再保存。');
      } else {
        alert(res?.error || '保存失败');
      }
      return;
    }
    try {
      wrapRangeWithMark(lastRange.cloneRange(), res.record.id);
    } catch {
      /* 跨节点选区可能失败，数据已存 */
    }
    lastRange = null;
    window.getSelection()?.removeAllRanges();
    removeFloatingUi();
  } catch (e) {
    const msg = e?.message || String(e);
    if (msg.includes('invalidated') || msg.includes('Extension context')) {
      alert('扩展已重新加载，请刷新本页后再试。');
    } else {
      alert('保存失败：' + msg);
    }
  }
}

function rangeInsideSingleHighlight(range) {
  let n = range.startContainer;
  if (n.nodeType === Node.TEXT_NODE) n = n.parentElement;
  const mark = n?.closest?.(`.${HL_CLASS}`);
  if (!mark) return false;
  try {
    return mark.contains(range.endContainer);
  } catch {
    return false;
  }
}

function wrapRangeWithMark(range, id) {
  if (range.collapsed) return;
  if (rangeInsideSingleHighlight(range)) return;
  const doc = range.commonAncestorContainer.ownerDocument || document;

  if (
    range.startContainer === range.endContainer &&
    range.startContainer.nodeType === Node.TEXT_NODE
  ) {
    const span = doc.createElement('mark');
    span.className = HL_CLASS;
    span.dataset.phId = id;
    try {
      range.surroundContents(span);
      return;
    } catch {
      /* fall through */
    }
  }

  const segments = [];
  const common = range.commonAncestorContainer;
  let root = common.nodeType === Node.ELEMENT_NODE ? common : common.parentElement;
  if (!root || root.nodeType !== Node.ELEMENT_NODE) root = document.body;

  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
  let node;
  while ((node = walker.nextNode())) {
    if (!range.intersectsNode(node)) continue;
    let start = 0;
    let end = node.nodeValue.length;
    if (node === range.startContainer) start = range.startOffset;
    if (node === range.endContainer) end = range.endOffset;
    if (start < end) segments.push({ node, start, end });
  }

  for (let i = segments.length - 1; i >= 0; i--) {
    const { node, start, end } = segments[i];
    const r = doc.createRange();
    r.setStart(node, start);
    r.setEnd(node, end);
    const span = doc.createElement('mark');
    span.className = HL_CLASS;
    span.dataset.phId = id;
    try {
      r.surroundContents(span);
    } catch {
      const frag = r.extractContents();
      if (!frag.textContent?.length) continue;
      span.appendChild(frag);
      r.insertNode(span);
    }
  }
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchCollapsedNeedle(val, needle) {
  const parts = needle.split(' ').map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return null;
  const rx = new RegExp(parts.map(escapeRegExp).join('\\s+'));
  return rx.exec(val);
}

const ZW_G = /[\u200b\u200c\u200d\ufeff\u2060]/g;

function stripZW(s) {
  return String(s || '').replace(ZW_G, '');
}

function isZwCh(ch) {
  if (!ch) return false;
  const c = ch.charCodeAt(0);
  return c === 0x200b || c === 0x200c || c === 0x200d || c === 0xfeff || c === 0x2060;
}

function rawOffsetFromStrippedIndex(raw, stIdx) {
  let st = 0;
  for (let i = 0; i <= raw.length; i++) {
    if (st === stIdx) return i;
    if (i === raw.length) break;
    if (!isZwCh(raw[i])) st++;
  }
  return raw.length;
}

function getBodyTextLayout() {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      let p = node.parentElement;
      while (p) {
        if (p.classList?.contains(HL_CLASS)) return NodeFilter.FILTER_REJECT;
        p = p.parentElement;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const parts = [];
  let concat = '';
  let n;
  while ((n = walker.nextNode())) {
    const raw = n.nodeValue || '';
    const st = stripZW(raw);
    parts.push({ node: n, raw, st, startInConcat: concat.length });
    concat += st;
  }
  return { concat, parts };
}

function mapConcatIndexToRaw(parts, idx) {
  for (let pi = 0; pi < parts.length; pi++) {
    const p = parts[pi];
    const a = p.startInConcat;
    const b = a + p.st.length;
    if (idx >= a && idx < b) {
      return { node: p.node, off: rawOffsetFromStrippedIndex(p.raw, idx - a) };
    }
    if (idx === b) {
      const next = parts[pi + 1];
      if (next) return { node: next.node, off: rawOffsetFromStrippedIndex(next.raw, 0) };
      return { node: p.node, off: p.raw.length };
    }
  }
  if (idx === 0 && parts.length) {
    return { node: parts[0].node, off: 0 };
  }
  const last = parts[parts.length - 1];
  if (last && idx === last.startInConcat + last.st.length) {
    return { node: last.node, off: last.raw.length };
  }
  return null;
}

function wrapRangeWithMarkExtract(range, id) {
  const span = document.createElement('mark');
  span.className = HL_CLASS;
  span.dataset.phId = id;
  const frag = range.extractContents();
  if (!frag.textContent?.length) return false;
  span.appendChild(frag);
  range.insertNode(span);
  return true;
}

/** 在整页「未高亮」文本拼接串上找 needle（空白折叠），可跨多个 Text 节点 */
function wrapSpanningCollapsed(needle, id) {
  const needleNorm = normalizeWs(needle);
  if (!needleNorm) return false;
  const { concat, parts } = getBodyTextLayout();
  if (!parts.length) return false;
  let m = matchCollapsedNeedle(concat, needleNorm);
  let cs;
  let ce;
  if (m) {
    cs = m.index;
    ce = m.index + m[0].length;
  } else {
    const idx = concat.indexOf(needleNorm);
    if (idx === -1) return false;
    cs = idx;
    ce = idx + needleNorm.length;
  }
  const start = mapConcatIndexToRaw(parts, cs);
  const end = mapConcatIndexToRaw(parts, ce);
  if (!start || !end) return false;
  const range = document.createRange();
  try {
    range.setStart(start.node, start.off);
    range.setEnd(end.node, end.off);
  } catch {
    return false;
  }
  try {
    wrapRangeWithMark(range, id);
    return true;
  } catch {
    return wrapRangeWithMarkExtract(range, id);
  }
}

function wrapFirstOccurrence(text, id) {
  const needle = String(text || '').replace(/\s+/g, ' ').trim();
  if (!needle) return false;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      let p = node.parentElement;
      while (p) {
        if (p.classList && p.classList.contains(HL_CLASS)) return NodeFilter.FILTER_REJECT;
        p = p.parentElement;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  let node;
  while ((node = walker.nextNode())) {
    const raw = node.nodeValue || '';
    const val = stripZW(raw);
    let idx = val.indexOf(needle);
    let len = needle.length;
    if (idx === -1) {
      const mm = matchCollapsedNeedle(val, needle);
      if (!mm) continue;
      idx = mm.index;
      len = mm[0].length;
    }
    const mapIdx = (i) => rawOffsetFromStrippedIndex(raw, i);
    const startOff = mapIdx(idx);
    const endOff = mapIdx(idx + len);
    const range = document.createRange();
    range.setStart(node, startOff);
    range.setEnd(node, endOff);
    const span = document.createElement('mark');
    span.className = HL_CLASS;
    span.dataset.phId = id;
    try {
      range.surroundContents(span);
    } catch {
      const frag = range.extractContents();
      if (!frag.textContent?.length) continue;
      span.appendChild(frag);
      range.insertNode(span);
    }
    return true;
  }
  return false;
}

function markExistsForId(id) {
  return !!document.querySelector(`mark.ph-ext-highlight[data-ph-id="${String(id)}"]`);
}

function wrapHighlightText(text, id) {
  if (markExistsForId(id)) {
    return true;
  }
  if (wrapFirstOccurrence(text, id)) return true;
  return wrapSpanningCollapsed(text, id);
}

let restoreInFlight = false;

async function restoreHighlightsOnce() {
  if (restoreInFlight) return { target: 0, done: -1 };
  restoreInFlight = true;
  try {
    if (!document.body || !isExtCtx()) return { target: 0, done: 0 };
    const url = canonicalPageUrl(location.href);
    const res = await send(MSG.LOAD_FOR_URL, { url });
    if (!res?.ok || !Array.isArray(res.list)) return { target: 0, done: 0 };
    const list = res.list.filter((h) => h.highlighted_sentence);
    for (const h of list) {
      wrapHighlightText(h.highlighted_sentence, h.id);
    }
    let done = 0;
    for (const h of list) {
      if (markExistsForId(h.id)) done++;
    }
    return { target: list.length, done };
  } finally {
    restoreInFlight = false;
  }
}

async function restoreHighlightsWithRetry() {
  for (let round = 0; round < 80; round++) {
    const { target, done } = await restoreHighlightsOnce();
    if (done < 0) {
      await new Promise((r) => setTimeout(r, 60));
      continue;
    }
    if (target === 0 || done >= target) break;
    await new Promise((r) => setTimeout(r, 200 + Math.min(round, 20) * 40));
  }
}

function startRestoreObserver() {
  restoreObserver?.disconnect();
  if (!document.body || !isExtCtx()) return;
  let t = null;
  let fires = 0;
  restoreObserver = new MutationObserver(() => {
    if (!isExtCtx()) {
      restoreObserver?.disconnect();
      restoreObserver = null;
      return;
    }
    if (fires >= 24) {
      restoreObserver?.disconnect();
      restoreObserver = null;
      return;
    }
    clearTimeout(t);
    t = setTimeout(() => {
      fires++;
      restoreHighlightsOnce().catch(() => {});
    }, 600);
  });
  restoreObserver.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
  });
  setTimeout(() => {
    restoreObserver?.disconnect();
    restoreObserver = null;
  }, 45000);
}

function bootRestore() {
  if (!isExtCtx()) return;
  restoreHighlightsWithRetry().catch(() => {});
  startRestoreObserver();
}

function onMouseUp(e) {
  if (!isExtCtx()) return;
  if (e.target.closest(`#${TOOL_ID}`)) return;
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) {
    removeFloatingUi();
    return;
  }
  const range = sel.getRangeAt(0);
  if (!document.body.contains(range.commonAncestorContainer)) return;
  const text = range.toString().trim();
  if (!text || text.length < 2) {
    removeFloatingUi();
    return;
  }
  lastRange = range.cloneRange();
  const rect = range.getBoundingClientRect();
  const bar = ensureToolbar();
  placeNear(rect, bar);
}

document.addEventListener('mouseup', onMouseUp);
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootRestore);
} else {
  bootRestore();
}
