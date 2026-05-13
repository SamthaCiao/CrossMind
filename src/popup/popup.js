const MSG = { LIST_ALL: 'LIST_ALL', DELETE_HIGHLIGHT: 'DELETE_HIGHLIGHT' };

function send(type, extra) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type, ...extra }, resolve);
  });
}

function renderList(items) {
  const root = document.getElementById('list');
  root.innerHTML = '';
  if (!items.length) {
    root.textContent = '暂无高亮。在网页中划词后点「保存高亮」。';
    return;
  }
  for (const h of items) {
    const div = document.createElement('div');
    div.className = 'ph-pop-item';
    const tags = (h.tags || []).join(', ');
    div.innerHTML = `
      <div class="ph-pop-meta">${escapeHtml(h.title || h.url || '')}</div>
      <q>${escapeHtml((h.highlighted_sentence || '').slice(0, 200))}</q>
      <div class="ph-pop-meta">${escapeHtml(tags)} · <a href="#" data-del="${escapeHtml(h.id)}">删除</a></div>
    `;
    div.querySelector('[data-del]')?.addEventListener('click', (e) => {
      e.preventDefault();
      send(MSG.DELETE_HIGHLIGHT, { id: h.id }).then(load);
    });
    div.addEventListener('click', (e) => {
      if (e.target.closest('[data-del]')) return;
      if (h.url) chrome.tabs.create({ url: h.url });
    });
    root.appendChild(div);
  }
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function load() {
  const res = await send(MSG.LIST_ALL);
  if (!res?.ok) {
    document.getElementById('list').textContent = res?.error || '加载失败';
    return;
  }
  renderList(res.list || []);
}

document.getElementById('open-options').addEventListener('click', (e) => {
  e.preventDefault();
  if (chrome.runtime.openOptionsPage) chrome.runtime.openOptionsPage();
});

load();
