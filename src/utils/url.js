/** 与 IndexedDB 中 url 对齐：去掉 hash，避免刷新后带锚点与保存时不一致 */
export function canonicalPageUrl(u) {
  try {
    const x = new URL(String(u || ''));
    return `${x.origin}${x.pathname}${x.search}`;
  } catch {
    return String(u || '').split('#')[0];
  }
}
