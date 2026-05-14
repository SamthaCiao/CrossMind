import { listLlmPresets, resolveOpenAiCompatibleConfig } from '../utils/llm.js';
import { putSetting, deleteSetting, getSetting } from '../utils/storage.js';

const KEYS = [
  'contextParagraphs',
  'llmProvider',
  'aiBaseUrl',
  'aiApiKey',
  'aiModel',
  'localJsonMirrorEnabled',
  'autoAiTagsOnSave',
];

function fillProviderSelect() {
  const sel = document.getElementById('llmProvider');
  sel.innerHTML = '';
  for (const p of listLlmPresets()) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = `${p.label}`;
    sel.appendChild(opt);
  }
}

function refreshHint() {
  const data = {
    llmProvider: document.getElementById('llmProvider').value,
    aiBaseUrl: document.getElementById('aiBaseUrl').value,
    aiApiKey: document.getElementById('aiApiKey').value,
    aiModel: document.getElementById('aiModel').value,
  };
  const r = resolveOpenAiCompatibleConfig(data);
  const hint = document.getElementById('providerHint');
  hint.textContent = r.hint || `当前解析：Base = ${r.baseUrl || '（空）'}，模型 = ${r.model}`;
}

async function refreshDirStatus() {
  const el = document.getElementById('dirStatus');
  const { localJsonMirrorEnabled } = await chrome.storage.local.get('localJsonMirrorEnabled');
  const h = await getSetting('localJsonDir');
  if (localJsonMirrorEnabled && !h) {
    await chrome.storage.local.set({ localJsonMirrorEnabled: false });
    el.textContent = '已开启写盘但未找到目录授权，请重新选择目录。';
    return;
  }
  if (h && localJsonMirrorEnabled) {
    el.textContent = '已绑定 export 目录；保存时会镜像 json（Offscreen 优先，必要时最小化桥接窗）。';
  } else {
    el.textContent = '未绑定目录；保存不会写入本机 json。';
  }
}

async function verifyDirectoryWritable(dir) {
  const probe = '.ph-ext-write-probe.txt';
  const fh = await dir.getFileHandle(probe, { create: true });
  const w = await fh.createWritable();
  await w.write('ok');
  await w.close();
  await dir.removeEntry(probe);
}

async function bindExportDirectory(statusEl) {
  if (statusEl) statusEl.textContent = '';
  try {
    const dir = await window.showDirectoryPicker({
      mode: 'readwrite',
      id: 'ph-highlight-json-root',
    });
    await verifyDirectoryWritable(dir);
    await putSetting('localJsonDir', dir);
    await chrome.storage.local.set({ localJsonMirrorEnabled: true });
    await chrome.storage.local.remove(['mirrorDiskWriteBackend', 'jsonMirrorExportMode']);
    const ban = document.getElementById('installBanner');
    if (ban) ban.hidden = true;
    if (statusEl) statusEl.textContent = '目录已绑定。';
    return true;
  } catch (e) {
    if (e?.name === 'AbortError') return false;
    if (statusEl) statusEl.textContent = e?.message || String(e);
    return false;
  } finally {
    await refreshDirStatus();
  }
}

function setupInstallBanner() {
  const params = new URLSearchParams(window.location.search);
  if (params.get('install') === '1') {
    document.getElementById('installBanner').hidden = false;
    const clean = chrome.runtime.getURL('src/options/options.html');
    history.replaceState({}, '', clean);
  }
  document.getElementById('install-pick')?.addEventListener('click', async () => {
    const ok = await bindExportDirectory(document.getElementById('status'));
    if (ok) document.getElementById('installBanner').hidden = true;
  });
}

async function load() {
  await chrome.storage.local.remove(['jsonMirrorExportMode']);
  setupInstallBanner();
  fillProviderSelect();
  const data = await chrome.storage.local.get(KEYS);
  document.getElementById('contextParagraphs').value =
    data.contextParagraphs !== undefined ? String(data.contextParagraphs) : '1';
  document.getElementById('llmProvider').value =
    data.llmProvider && listLlmPresets().some((p) => p.id === data.llmProvider)
      ? data.llmProvider
      : 'zhipu';
  document.getElementById('aiBaseUrl').value = data.aiBaseUrl || '';
  document.getElementById('aiApiKey').value = data.aiApiKey || '';
  document.getElementById('aiModel').value = data.aiModel || '';
  document.getElementById('autoAiTagsOnSave').checked = data.autoAiTagsOnSave !== false;
  refreshHint();
  await refreshDirStatus();
}

document.getElementById('llmProvider').addEventListener('change', refreshHint);
document.getElementById('aiBaseUrl').addEventListener('input', refreshHint);
document.getElementById('aiModel').addEventListener('input', refreshHint);

document.getElementById('save').addEventListener('click', async () => {
  const status = document.getElementById('status');
  status.textContent = '';
  const n = Number(document.getElementById('contextParagraphs').value);
  await chrome.storage.local.set({
    contextParagraphs: Number.isFinite(n) ? Math.min(5, Math.max(0, Math.floor(n))) : 1,
    llmProvider: document.getElementById('llmProvider').value,
    aiBaseUrl: document.getElementById('aiBaseUrl').value.trim(),
    aiApiKey: document.getElementById('aiApiKey').value.trim(),
    aiModel: document.getElementById('aiModel').value.trim(),
    autoAiTagsOnSave: document.getElementById('autoAiTagsOnSave').checked,
  });
  status.textContent = '已保存。';
  refreshHint();
});

document.getElementById('pick-dir').addEventListener('click', async () => {
  await bindExportDirectory(document.getElementById('status'));
});

document.getElementById('clear-dir').addEventListener('click', async () => {
  await deleteSetting('localJsonDir');
  await chrome.storage.local.set({ localJsonMirrorEnabled: false });
  await chrome.storage.local.remove(['mirrorDiskWriteBackend']);
  document.getElementById('status').textContent = '已清除。';
  await refreshDirStatus();
});

load();
