// 光影集 · Lumière — SillyTavern Native Extension
// 100% 相对路径接口，适配手机 Termux / PC / 云端全设备与多账号

const MODULE_NAME = 'lumiere_album';
const LUMIERE_HTML_URL = new URL('./lumiere.html', import.meta.url).href;

const DEFAULT_SETTINGS = {
  folderPrefix: '柏宝绘_',
  autoCategorize: true,
  showChatQuickSave: true,
};

function getSTContext() {
  return window.SillyTavern?.getContext?.() || null;
}

function getHeaders(extra = {}) {
  const ctx = getSTContext();
  const base = typeof ctx?.getRequestHeaders === 'function'
    ? ctx.getRequestHeaders()
    : { 'Content-Type': 'application/json' };
  return { ...base, ...extra };
}

function getSettings() {
  const ctx = getSTContext();
  if (ctx?.extensionSettings) {
    if (!ctx.extensionSettings[MODULE_NAME]) {
      ctx.extensionSettings[MODULE_NAME] = { ...DEFAULT_SETTINGS };
    }
    return Object.assign({}, DEFAULT_SETTINGS, ctx.extensionSettings[MODULE_NAME]);
  }
  try {
    const raw = localStorage.getItem('lumiere_st_settings');
    return raw ? { ...DEFAULT_SETTINGS, ...JSON.parse(raw) } : { ...DEFAULT_SETTINGS };
  } catch (_) {
    return { ...DEFAULT_SETTINGS };
  }
}

function saveSettings(patch = {}) {
  const next = { ...getSettings(), ...patch };
  const ctx = getSTContext();
  if (ctx?.extensionSettings) {
    ctx.extensionSettings[MODULE_NAME] = next;
    ctx.saveSettingsDebounced?.();
  }
  try {
    localStorage.setItem('lumiere_st_settings', JSON.stringify(next));
  } catch (_) {}
  syncQuickSaveVisibility();
  return next;
}

function getCurrentCharName() {
  const ctx = getSTContext();
  if (!ctx) return '';
  if (ctx.characterId !== undefined && ctx.characters?.[ctx.characterId]?.name) {
    return ctx.characters[ctx.characterId].name;
  }
  return ctx.name2 || '';
}

function normalizeSourceKey(url, folder = '', filename = '') {
  if (folder && filename) return `st:${folder}/${filename}`;
  try {
    const u = new URL(url, window.location.origin);
    if (u.origin === window.location.origin) return `st:${decodeURIComponent(u.pathname)}`;
    return `st:${u.href}`;
  } catch (_) {
    return `st:${String(url).slice(0, 180)}`;
  }
}

function resolveImageUrl(folder, item) {
  const raw = typeof item === 'string'
    ? item
    : (item?.path || item?.src || item?.url || item?.name || '');
  if (!raw) return null;
  if (/^(https?:|data:|blob:)/i.test(raw)) {
    return { url: raw, name: raw.split('/').pop() || 'image', sourceKey: normalizeSourceKey(raw) };
  }
  if (raw.startsWith('/')) {
    return { url: raw, name: raw.split('/').pop() || 'image', sourceKey: normalizeSourceKey(raw) };
  }
  if (raw.startsWith('user/images/')) {
    const url = '/' + raw;
    return { url, name: raw.split('/').pop() || 'image', sourceKey: normalizeSourceKey(url) };
  }
  const url = `/user/images/${encodeURIComponent(folder)}/${encodeURIComponent(raw)}`;
  return { url, name: raw, sourceKey: normalizeSourceKey(url, folder, raw) };
}

async function listFolders() {
  const res = await fetch('/api/images/folders', {
    method: 'POST',
    headers: getHeaders(),
    body: JSON.stringify({}),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  return Array.isArray(data) ? data.filter(Boolean) : [];
}

async function listFolderImages(folder) {
  let res = await fetch(`/api/images/list/${encodeURIComponent(folder)}`, {
    method: 'POST',
    headers: getHeaders(),
    body: JSON.stringify({}),
  });
  if (!res.ok) {
    res = await fetch('/api/images/list', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({ folder }),
    });
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  const arr = Array.isArray(data) ? data : (Array.isArray(data?.images) ? data.images : []);
  const out = [];
  for (const item of arr) {
    const resolved = resolveImageUrl(folder, item);
    if (resolved) out.push({ ...resolved, folder });
  }
  return out;
}

function scanChatImages() {
  const chatEl = document.getElementById('chat');
  if (!chatEl) return [];
  const defaultChar = getCurrentCharName();
  const seen = new Set();
  const items = [];

  chatEl.querySelectorAll('.mes img').forEach((img) => {
    if (img.closest('.avatar, .mes_buttons, .extraMesButtons, .mes_block_avatar')) return;
    const src = img.currentSrc || img.getAttribute('src') || '';
    if (!src || src.startsWith('data:image/svg')) return;
    const w = img.naturalWidth || img.clientWidth || 0;
    const h = img.naturalHeight || img.clientHeight || 0;
    if (w > 0 && h > 0 && Math.max(w, h) < 72) return;

    const skey = normalizeSourceKey(src);
    if (seen.has(skey)) return;
    seen.add(skey);

    const mesEl = img.closest('.mes');
    const mesChar = mesEl?.getAttribute('ch_name') || defaultChar;
    items.push({
      url: src,
      name: src.split('/').pop()?.split('?')[0] || 'chat_image',
      folder: '',
      charName: mesChar || '',
      sourceKey: skey,
    });
  });

  return items.reverse();
}

async function fetchImageBlob(url) {
  const res = await fetch(url, { credentials: 'same-origin' });
  if (!res.ok) throw new Error(`Fetch image failed: ${res.status}`);
  return await res.blob();
}

/* ======================== IFRAME OVERLAY ======================== */
let overlayEl = null;
let frameEl = null;
let frameReadyPromise = null;

function ensureFrame() {
  if (overlayEl && frameEl) return frameReadyPromise;

  overlayEl = document.createElement('div');
  overlayEl.id = 'lumiere-st-overlay';
  frameEl = document.createElement('iframe');
  frameEl.id = 'lumiere-st-frame';
  frameEl.setAttribute('allow', 'clipboard-write');
  overlayEl.appendChild(frameEl);
  document.body.appendChild(overlayEl);

  frameReadyPromise = new Promise((resolve) => {
    frameEl.addEventListener('load', () => resolve(frameEl), { once: true });
    frameEl.src = LUMIERE_HTML_URL;
  });
  return frameReadyPromise;
}

function openLumiere() {
  ensureFrame();
  requestAnimationFrame(() => overlayEl.classList.add('open'));
}

function closeLumiere() {
  overlayEl?.classList.remove('open');
}

function showSTToast(msg) {
  if (window.toastr?.info) {
    window.toastr.info(msg, 'Lumière', { timeOut: 1800 });
  } else {
    console.log('[Lumière]', msg);
  }
}

async function quickSaveChatImage(img) {
  const src = img.currentSrc || img.getAttribute('src') || '';
  if (!src) return;
  const mesEl = img.closest('.mes');
  const charName = mesEl?.getAttribute('ch_name') || getCurrentCharName() || '';
  const item = {
    url: src,
    name: src.split('/').pop()?.split('?')[0] || 'chat_image',
    folder: '',
    charName,
    sourceKey: normalizeSourceKey(src),
  };

  showSTToast('正在存入光影集...');
  const frame = await ensureFrame();
  // 等待 Lumière 初始化完成
  for (let i = 0; i < 30; i++) {
    if (frame.contentWindow?.LumiereImportFromST) break;
    await new Promise(r => setTimeout(r, 80));
  }
  if (!frame.contentWindow?.LumiereImportFromST) {
    showSTToast('相册尚未就绪，请稍后再试');
    return;
  }
  const res = await frame.contentWindow.LumiereImportFromST([item]);
  if (res?.added > 0) showSTToast('已存入光影集 · Lumière');
  else if (res?.skipped > 0) showSTToast('该图片已在相册中');
  else showSTToast('未能读取该图片');
}

/* ======================== CHAT IMAGE QUICK-SAVE ======================== */
function decorateChatImages() {
  if (!getSettings().showChatQuickSave) return;
  const chatEl = document.getElementById('chat');
  if (!chatEl) return;

  chatEl.querySelectorAll('.mes img').forEach((img) => {
    if (img.dataset.lumiereBound) return;
    if (img.closest('.avatar, .mes_buttons, .extraMesButtons, .mes_block_avatar')) return;
    const src = img.getAttribute('src') || '';
    if (!src || src.startsWith('data:image/svg')) return;

    const attach = () => {
      if (img.dataset.lumiereBound || !img.isConnected) return;
      const w = img.naturalWidth || img.clientWidth || 0;
      const h = img.naturalHeight || img.clientHeight || 0;
      if (Math.max(w, h) < 110) return;

      img.dataset.lumiereBound = '1';
      const parent = img.parentElement;
      if (!parent) return;
      if (getComputedStyle(parent).position === 'static') {
        parent.style.position = 'relative';
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'lumiere-quick-save-btn';
      btn.textContent = '存 Lumière';
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        quickSaveChatImage(img);
      });
      parent.appendChild(btn);
    };

    if (img.complete && img.naturalWidth) attach();
    else img.addEventListener('load', attach, { once: true });
  });
}

function syncQuickSaveVisibility() {
  const show = !!getSettings().showChatQuickSave;
  document.querySelectorAll('.lumiere-quick-save-btn').forEach(b => {
    b.style.display = show ? '' : 'none';
  });
  if (show) decorateChatImages();
}

/* ======================== EXPOSE BRIDGE ======================== */
window.LumiereSTBridge = {
  isST: true,
  close: closeLumiere,
  getSettings,
  saveSettings,
  getCurrentCharName,
  listFolders,
  listFolderImages,
  scanChatImages,
  fetchImageBlob,
};

/* ======================== MOUNT UI IN SILLYTAVERN ======================== */
function mountExtensionUI() {
  // 1. 聊天输入框旁的扩展菜单入口 (#extensionsMenu)
  const extMenu = document.getElementById('extensionsMenu');
  if (extMenu && !document.getElementById('lumiere_ext_menu_item')) {
    const item = document.createElement('div');
    item.id = 'lumiere_ext_menu_item';
    item.className = 'list-group-item flex-container flexGap5 interactable';
    item.tabIndex = 0;
    item.innerHTML = `<i class="fa-solid fa-images"></i><span>光影集 · Lumière</span>`;
    item.addEventListener('click', () => {
      extMenu.style.display = 'none';
      openLumiere();
    });
    extMenu.appendChild(item);
  }

  // 2. 扩展设置面板 (#extensions_settings2 或 #extensions_settings)
  const settingsHost = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
  if (settingsHost && !document.getElementById('lumiere_st_settings_drawer')) {
    const s = getSettings();
    const drawer = document.createElement('div');
    drawer.id = 'lumiere_st_settings_drawer';
    drawer.className = 'inline-drawer';
    drawer.innerHTML = `
      <div class="inline-drawer-toggle inline-drawer-header">
        <b>光影集 · Lumière</b>
        <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
      </div>
      <div class="inline-drawer-content">
        <div class="lumiere-st-settings">
          <button type="button" id="lumiere_st_open_btn" class="menu_button">打开光影集 · Lumière</button>
          <div class="lumiere-st-row">
            <label for="lumiere_st_prefix">图库前缀</label>
            <input type="text" id="lumiere_st_prefix" class="text_pole" value="${s.folderPrefix}" placeholder="默认 柏宝绘_" />
          </div>
          <label class="checkbox_label" for="lumiere_st_quicksave">
            <input type="checkbox" id="lumiere_st_quicksave" ${s.showChatQuickSave ? 'checked' : ''} />
            <span>聊天图片右上角显示「存 Lumière」快捷按钮</span>
          </label>
        </div>
      </div>
    `;
    settingsHost.appendChild(drawer);

    drawer.querySelector('#lumiere_st_open_btn')?.addEventListener('click', openLumiere);
    drawer.querySelector('#lumiere_st_prefix')?.addEventListener('change', (e) => {
      saveSettings({ folderPrefix: e.target.value.trim() });
    });
    drawer.querySelector('#lumiere_st_quicksave')?.addEventListener('change', (e) => {
      saveSettings({ showChatQuickSave: e.target.checked });
    });
  }

  // 3. 监听聊天区新增图片
  const chatEl = document.getElementById('chat');
  if (chatEl && !chatEl.dataset.lumiereObserved) {
    chatEl.dataset.lumiereObserved = '1';
    const obs = new MutationObserver(() => decorateChatImages());
    obs.observe(chatEl, { childList: true, subtree: true });
    decorateChatImages();
  }
}

function init() {
  mountExtensionUI();
  // 兜底监听一次，确保酒馆延迟渲染的菜单也能挂上
  setTimeout(mountExtensionUI, 1500);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
