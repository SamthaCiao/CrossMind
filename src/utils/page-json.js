/** Windows / 通用文件名非法字符 */
const ILLEGAL = /[<>:"/\\|?*\u0000-\u001f]/g;

const RESERVED = new Set(
  'con prn aux nul com0 com1 com2 com3 com4 com5 com6 com7 com8 com9 lpt0 lpt1 lpt2 lpt3 lpt4 lpt5 lpt6 lpt7 lpt8 lpt9'.split(
    ' '
  )
);

export function sanitizeFilenameForExport(name) {
  let s = String(name || '')
    .replace(ILLEGAL, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.+$/g, '')
    .slice(0, 120);
  if (!s) s = '未命名页面';
  if (RESERVED.has(s.toLowerCase())) s = `${s}_页`;
  return s;
}

/** 用户约定：到分钟时间戳（其它场景可用） */
export function formatTimestampYYYYMMDDHHmm(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}`;
}

/** 从页面 URL 得到可进文件名的主站标识（hostname，非 80/443 时带端口） */
export function mainSiteHostForFilename(url) {
  try {
    const u = new URL(url);
    const host = u.hostname || 'unknown';
    const port =
      u.port && u.port !== '80' && u.port !== '443' ? '_' + u.port : '';
    return String(host + port)
      .replace(ILLEGAL, '_')
      .replace(/\s+/g, '')
      .slice(0, 120);
  } catch {
    return 'unknown';
  }
}

export function fileNameForPageDoc(doc) {
  const base = sanitizeFilenameForExport(doc.title).slice(0, 100);
  const host = mainSiteHostForFilename(doc.url || '');
  return `${base || 'page'}_${host}.json`;
}

function derivePageTagsFromHighlights(sorted) {
  if (!sorted?.length) return [];
  const first = sorted[0].tags;
  if (sorted.every((h) => JSON.stringify(h.tags || []) === JSON.stringify(first || []))) {
    return Array.isArray(first) ? [...first] : [];
  }
  const seen = new Set();
  const out = [];
  for (const h of sorted) {
    for (const t of h.tags || []) {
      const k = String(t).trim();
      if (!k || seen.has(k)) continue;
      seen.add(k);
      out.push(k);
    }
  }
  return out;
}

export function buildPageJsonDocument(pageUrl, highlights) {
  const sorted = [...(highlights || [])].sort(
    (a, b) => (a.createdAt || 0) - (b.createdAt || 0)
  );
  const title = sorted.find((h) => h.title)?.title || '';
  const siteName = sorted.find((h) => h.siteName)?.siteName || '';
  const author = sorted.find((h) => h.author)?.author || '';
  const pageTags = derivePageTagsFromHighlights(sorted);
  const doc = {
    version: 3,
    schema: 'ph-page-json-v3',
    url: pageUrl,
    title,
    updatedAt: Date.now(),
    pageTags,
    highlights: sorted.map((h) => ({
      id: h.id,
      text: h.highlighted_sentence || '',
      context: Array.isArray(h.context_paragraphs) ? h.context_paragraphs : [],
      createdAt: h.createdAt,
      updatedAt: h.updatedAt,
    })),
  };
  if (author) doc.author = author;
  if (siteName) doc.siteName = siteName;
  const anyAi = sorted.some((h) => h.aiGenerated);
  if (anyAi) doc.pageTagsAiGenerated = true;
  return doc;
}
