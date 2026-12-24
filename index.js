// 光影集 · Lumière — SillyTavern Native Extension (v1.20.0)
// 100% 相对路径接口，适配手机 Termux / PC / 云端全设备与多账号

const MODULE_NAME = 'lumiere_album';
const LUMIERE_HTML_URL = new URL('./lumiere.html', import.meta.url).href;

const DEFAULT_SETTINGS = {
  folderPrefix: '柏宝绘_',
  autoCategorize: true,
  showChatQuickSave: true,
  showFloatingBtn: false,
  sortOrder: 'desc', // 'desc' 最新优先 | 'asc' 最旧优先
  fabPos: null,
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
  syncFloatingBtn();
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

function parseTimestampFromFilename(name) {
  if (!name) return 0;
  const s = decodeURIComponent(String(name));
  // 1) 常见 YYYYMMDD_HHMMSS / YYYY-MM-DD-HH-mm-ss
  let m = /(20\d{2})[-_]?([01]\d)[-_]?([0-3]\d)(?:[-_T\s]([0-2]\d)[-_: ]?([0-5]\d)(?:[-_: ]?([0-5]\d))?)?/.exec(s);
  if (m) {
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    const hh = Number(m[4] || 0), mm = Number(m[5] || 0), ss = Number(m[6] || 0);
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      const dt = new Date(y, mo - 1, d, hh, mm, ss);
      if (!Number.isNaN(dt.getTime())) return dt.getTime();
    }
  }
  // 2) 13位毫秒级时间戳 (2020-2035 区间)
  m = /(?:^|[^\d])(1[6-9]\d{11}|20\d{11})(?:[^\d]|$)/.exec(s);
  if (m) return Number(m[1]);
  // 3) 10位秒级时间戳
  m = /(?:^|[^\d])(1[6-9]\d{8}|20\d{8})(?:[^\d]|$)/.exec(s);
  if (m) return Number(m[1]) * 1000;
  return 0;
}

function extractItemTimestamp(item, fallbackName = '') {
  if (item && typeof item === 'object') {
    for (const k of ['mtimeMs', 'mtime', 'lastModified', 'modified', 'createdAt', 'created', 'date', 'timestamp']) {
      const v = item[k];
      if (typeof v === 'number' && v > 0) return v < 1e12 ? v * 1000 : v;
      if (typeof v === 'string') {
        const parsed = Date.parse(v);
        if (!Number.isNaN(parsed) && parsed > 0) return parsed;
      }
    }
  }
  return parseTimestampFromFilename(fallbackName);
}

function resolveImageUrl(folder, item, dirIndex = 0) {
  const raw = typeof item === 'string'
    ? item
    : (item?.path || item?.src || item?.url || item?.name || '');
  if (!raw) return null;
  const cleanName = raw.split('/').pop()?.split('?')[0] || 'image';
  const ts = extractItemTimestamp(item, cleanName);
  if (/^(https?:|data:|blob:)/i.test(raw)) {
    return { url: raw, name: cleanName, sourceKey: normalizeSourceKey(raw), ts, dirIndex };
  }
  if (raw.startsWith('/')) {
    return { url: raw, name: cleanName, sourceKey: normalizeSourceKey(raw), ts, dirIndex };
  }
  if (raw.startsWith('user/images/')) {
    const url = '/' + raw;
    return { url, name: cleanName, sourceKey: normalizeSourceKey(url), ts, dirIndex };
  }
  const url = `/user/images/${encodeURIComponent(folder)}/${encodeURIComponent(raw)}`;
  return { url, name: cleanName, sourceKey: normalizeSourceKey(url, folder, raw), ts, dirIndex };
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
  arr.forEach((item, idx) => {
    const resolved = resolveImageUrl(folder, item, idx);
    if (resolved) out.push({ ...resolved, folder });
  });
  // 返回包含 dirIndex 和 ts 的原始列表，默认由相册端按最新优先倒序排列
  return out;
}

function isCandidateChatImg(img) {
  if (!img || img.tagName !== 'IMG') return false;
  if (img.closest('.avatar, .mes_buttons, .extraMesButtons, .mes_block_avatar, .mesAvatarWrapper, .lumiere-mes-overlay')) return false;
  if (img.classList.contains('emoji') || img.classList.contains('custom-emoji')) return false;
  const src = img.currentSrc || img.getAttribute('src') || '';
  if (!src || src.startsWith('data:image/svg')) return false;
  return true;
}

function scanChatImages() {
  const chatEl = document.getElementById('chat');
  if (!chatEl) return [];
  const defaultChar = getCurrentCharName();
  const seen = new Set();
  const items = [];
  let seq = 0;

  const collectFromImg = (img, mesEl) => {
    if (!isCandidateChatImg(img)) return;
    const src = img.currentSrc || img.getAttribute('src') || '';
    const w = img.naturalWidth || img.clientWidth || 0;
    const h = img.naturalHeight || img.clientHeight || 0;
    if (w > 0 && h > 0 && Math.max(w, h) < 72) return;
    const skey = normalizeSourceKey(src);
    if (seen.has(skey)) return;
    seen.add(skey);
    const mesChar = mesEl?.getAttribute('ch_name') || defaultChar;
    items.push({
      url: src,
      name: src.split('/').pop()?.split('?')[0] || 'chat_image',
      folder: '',
      charName: mesChar || '',
      sourceKey: skey,
      ts: 0,
      dirIndex: seq++,
    });
  };

  chatEl.querySelectorAll('.mes').forEach((mesEl) => {
    mesEl.querySelectorAll('img').forEach(img => collectFromImg(img, mesEl));
    // 兼容同源前端渲染 iframe（如 JS-Slash-Runner / TH-render）
    mesEl.querySelectorAll('iframe').forEach((ifr) => {
      try {
        ifr.contentDocument?.querySelectorAll('img').forEach(img => collectFromImg(img, mesEl));
      } catch (_) {}
    });
  });

  // dirIndex 越大越靠后（即越新），交由 sortSTItems 按「最新优先」倒序
  return items;
}

async function fetchImageBlob(url) {
  const res = await fetch(url, { credentials: 'same-origin' });
  if (!res.ok) throw new Error(`Fetch image failed: ${res.status}`);
  return await res.blob();
}

async function fetchImageWithMeta(url) {
  const res = await fetch(url, { credentials: 'same-origin' });
  if (!res.ok) throw new Error(`Fetch image failed: ${res.status}`);
  const lm = res.headers.get('last-modified');
  const lastModified = lm ? Date.parse(lm) : 0;
  const blob = await res.blob();
  return { blob, lastModified: Number.isNaN(lastModified) ? 0 : lastModified };
}

async function probeImageTimestamp(url) {
  try {
    const res = await fetch(url, { method: 'HEAD', credentials: 'same-origin' });
    const lm = res.headers.get('last-modified');
    if (lm) {
      const t = Date.parse(lm);
      if (!Number.isNaN(t) && t > 0) return t;
    }
  } catch (_) {}
  return 0;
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
  frameEl.setAttribute('allow', 'clipboard-write; web-share');
  overlayEl.appendChild(frameEl);
  document.body.appendChild(overlayEl);

  frameReadyPromise = new Promise((resolve) => {
    frameEl.addEventListener('load', () => resolve(frameEl), { once: true });
    frameEl.src = LUMIERE_HTML_URL;
  });
  return frameReadyPromise;
}

async function waitForHook(hookName, timeoutMs = 4500) {
  const frame = await ensureFrame();
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (typeof frame.contentWindow?.[hookName] === 'function') return frame.contentWindow;
    await new Promise(r => setTimeout(r, 60));
  }
  return null;
}

function openLumiere() {
  ensureFrame();
  document.documentElement.classList.add('lumiere-open');
  requestAnimationFrame(() => overlayEl.classList.add('open'));
}

async function openLumiereImport(tab = null) {
  openLumiere();
  const win = await waitForHook('LumiereOpenImportFromST');
  if (win) win.LumiereOpenImportFromST(tab, 'album');
}

async function openLumiereStudioDirect(stItems = null) {
  openLumiere();
  const win = await waitForHook('LumiereOpenStudioDirect');
  if (win) await win.LumiereOpenStudioDirect(stItems);
  else showSTToast('工作台尚未就绪，请稍后再试');
}

function closeLumiere() {
  overlayEl?.classList.remove('open');
  document.documentElement.classList.remove('lumiere-open');
  setTimeout(scheduleOverlaySync, 160);
}

function showSTToast(msg) {
  if (window.toastr?.info) {
    window.toastr.info(msg, 'Lumière', { timeOut: 1800 });
  } else {
    console.log('[Lumière]', msg);
  }
}

function buildItemFromChatImg(img) {
  const src = img.currentSrc || img.getAttribute('src') || '';
  if (!src) return null;
  const mesEl = img.closest('.mes');
  const charName = mesEl?.getAttribute('ch_name') || getCurrentCharName() || '';
  return {
    url: src,
    name: src.split('/').pop()?.split('?')[0] || 'chat_image',
    folder: '',
    charName,
    sourceKey: normalizeSourceKey(src),
  };
}

async function quickSaveChatImage(img) {
  const item = buildItemFromChatImg(img);
  if (!item) return;
  showSTToast('正在存入光影集...');
  const win = await waitForHook('LumiereImportFromST');
  if (!win) {
    showSTToast('相册尚未就绪，请稍后再试');
    return;
  }
  const res = await win.LumiereImportFromST([item]);
  if (res?.added > 0) showSTToast('已存入光影集 · Lumière');
  else if (res?.skipped > 0) showSTToast('该图片已在相册中');
  else showSTToast('未能读取该图片');
}

async function quickOpenInStudio(img) {
  const item = buildItemFromChatImg(img);
  if (!item) return;
  await openLumiereStudioDirect([item]);
}

/* ======================== .mes 级右上角快捷按钮覆盖层 ======================== */
// 直接挂载在 .mes 上并按 getBoundingClientRect() 定位：
// 彻底无视 img 外层的 overflow:hidden / <a> / <p> / flex 多图并排 / 柏宝绘卡片布局
const pillByImg = new WeakMap();
let overlaySyncRaf = 0;

let overlayDebounceTimer = 0;
function scheduleOverlaySync() {
  if (overlayEl?.classList.contains('open')) return;
  if (overlayDebounceTimer) return;
  overlayDebounceTimer = setTimeout(() => {
    overlayDebounceTimer = 0;
    if (overlayEl?.classList.contains('open') || overlaySyncRaf) return;
    overlaySyncRaf = requestAnimationFrame(() => {
      overlaySyncRaf = 0;
      syncChatImageOverlays();
    });
  }, 120);
}

function syncChatImageOverlays() {
  const show = !!getSettings().showChatQuickSave;
  const chatEl = document.getElementById('chat');
  if (!chatEl) return;

  if (!show) {
    chatEl.querySelectorAll('.lumiere-mes-overlay').forEach(el => el.remove());
    return;
  }

  chatEl.querySelectorAll('.mes').forEach((mesEl) => {
    const imgs = Array.from(mesEl.querySelectorAll('img')).filter(isCandidateChatImg);
    let overlay = mesEl.querySelector(':scope > .lumiere-mes-overlay');

    if (!imgs.length) {
      if (overlay) overlay.remove();
      return;
    }

    if (getComputedStyle(mesEl).position === 'static') {
      mesEl.style.position = 'relative';
    }
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.className = 'lumiere-mes-overlay';
      mesEl.appendChild(overlay);
    }

    const mRect = mesEl.getBoundingClientRect();
    const borderTop = mesEl.clientTop || 0;
    const borderLeft = mesEl.clientLeft || 0;
    const activePills = new Set();

    imgs.forEach((img) => {
      const iRect = img.getBoundingClientRect();
      if (iRect.width < 72 || iRect.height < 52 || mRect.width === 0) return;

      let pill = pillByImg.get(img);
      if (!pill || !pill.isConnected || pill.parentElement !== overlay) {
        pill = document.createElement('div');
        pill.className = 'lumiere-img-pill';
        pill.innerHTML = `
          <button type="button" class="lum-qs-save" title="存入光影集" aria-label="存入光影集">
            <svg viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
            <span>存相册</span>
          </button>
          <span class="lumiere-pill-sep"></span>
          <button type="button" class="lum-qs-studio" title="直接送入工作台" aria-label="直接送入工作台">
            <svg viewBox="0 0 24 24"><path d="M4 20L15 9M13 7l4 4M18 3v3M16.5 4.5h3"/></svg>
            <span>工作台</span>
          </button>
        `;
        const stopOnly = (e) => e.stopPropagation();
        pill.addEventListener('pointerdown', stopOnly);
        pill.addEventListener('mousedown', stopOnly);
        pill.addEventListener('touchstart', stopOnly, { passive: true });
        pill.querySelector('.lum-qs-save').addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          quickSaveChatImage(img);
        });
        pill.querySelector('.lum-qs-studio').addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          quickOpenInStudio(img);
        });
        overlay.appendChild(pill);
        pillByImg.set(img, pill);
      }

      const top = iRect.top - mRect.top - borderTop + mesEl.scrollTop + 6;
      const left = iRect.right - mRect.left - borderLeft + mesEl.scrollLeft - 6;
      pill.style.top = `${Math.max(2, Math.round(top))}px`;
      pill.style.left = `${Math.max(44, Math.round(left))}px`;
      pill.classList.toggle('compact', iRect.width < 190);
      activePills.add(pill);
    });

    // 清理已移除或不可见图片对应的旧胶囊
    Array.from(overlay.children).forEach((child) => {
      if (!activePills.has(child)) child.remove();
    });
  });
}

function syncQuickSaveVisibility() {
  scheduleOverlaySync();
}

/* ======================== 可选可拖动悬浮快捷球 ======================== */
let fabEl = null;
function ensureFloatingBtn() {
  if (fabEl) return fabEl;
  fabEl = document.createElement('button');
  fabEl.id = 'lumiere-fab';
  fabEl.type = 'button';
  fabEl.title = '打开光影集 · Lumière（长按直接开工作台）';
  fabEl.setAttribute('aria-label', '打开光影集');
  fabEl.innerHTML = `<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="1.8"/><path d="M21 15l-4.5-4.5L7 20"/></svg>`;
  document.body.appendChild(fabEl);

  let pid = null, sx = 0, sy = 0, ox = 0, oy = 0, moved = false, lp = null, lpHit = false;
  fabEl.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary) return;
    pid = e.pointerId; sx = e.clientX; sy = e.clientY; moved = false; lpHit = false;
    const r = fabEl.getBoundingClientRect();
    ox = r.left; oy = r.top;
    fabEl.setPointerCapture?.(pid);
    lp = setTimeout(() => {
      if (!moved) {
        lpHit = true;
        if (navigator.vibrate) try { navigator.vibrate(12); } catch (_) {}
        openLumiereStudioDirect();
      }
    }, 450);
  });
  fabEl.addEventListener('pointermove', (e) => {
    if (e.pointerId !== pid) return;
    const dx = e.clientX - sx, dy = e.clientY - sy;
    if (!moved && Math.hypot(dx, dy) > 8) {
      moved = true;
      if (lp) { clearTimeout(lp); lp = null; }
    }
    if (!moved) return;
    const nx = Math.max(8, Math.min(window.innerWidth - 50, ox + dx));
    const ny = Math.max(8, Math.min(window.innerHeight - 50, oy + dy));
    fabEl.style.left = `${nx}px`;
    fabEl.style.top = `${ny}px`;
    fabEl.style.right = 'auto';
    fabEl.style.bottom = 'auto';
  });
  const endFab = (e) => {
    if (e.pointerId !== pid) return;
    if (lp) { clearTimeout(lp); lp = null; }
    pid = null;
    if (moved) {
      const r = fabEl.getBoundingClientRect();
      saveSettings({ fabPos: { left: Math.round(r.left), top: Math.round(r.top) } });
    } else if (!lpHit) {
      openLumiere();
    }
  };
  fabEl.addEventListener('pointerup', endFab);
  fabEl.addEventListener('pointercancel', endFab);
  return fabEl;
}

function syncFloatingBtn() {
  const s = getSettings();
  if (!s.showFloatingBtn && !fabEl) return;
  const el = ensureFloatingBtn();
  el.classList.toggle('show', !!s.showFloatingBtn);
  if (s.fabPos && typeof s.fabPos.left === 'number' && typeof s.fabPos.top === 'number') {
    el.style.left = `${Math.max(8, Math.min(window.innerWidth - 50, s.fabPos.left))}px`;
    el.style.top = `${Math.max(8, Math.min(window.innerHeight - 50, s.fabPos.top))}px`;
    el.style.right = 'auto';
    el.style.bottom = 'auto';
  }
}

/* ======================== SLASH COMMANDS (支持 QR 快捷回复调用) ======================== */
let slashRegistered = false;
function registerSlashCommands() {
  if (slashRegistered) return;
  const ctx = getSTContext();
  if (!ctx) return;

  const handleMainCmd = async (_args, value) => {
    const sub = String(value || '').trim().toLowerCase();
    if (sub === 'studio' || sub === 'edit' || sub === 'workbench') {
      await openLumiereStudioDirect();
    } else if (sub === 'import' || sub === 'chat') {
      await openLumiereImport(sub === 'chat' ? 'chat' : null);
    } else if (sub === 'close') {
      closeLumiere();
    } else {
      openLumiere();
    }
    return '';
  };

  try {
    if (ctx.SlashCommandParser?.addCommandObject && ctx.SlashCommand?.fromProps) {
      ctx.SlashCommandParser.addCommandObject(ctx.SlashCommand.fromProps({
        name: 'lumiere',
        aliases: ['相册', '光影集'],
        returns: '',
        helpString: '打开光影集 · Lumière（可选参数：studio 直开工作台 / import 打开导入 / chat 扫当前聊天 / close 关闭）',
        callback: handleMainCmd,
      }));
      ctx.SlashCommandParser.addCommandObject(ctx.SlashCommand.fromProps({
        name: 'lumiere-studio',
        aliases: ['工作台'],
        returns: '',
        helpString: '跳过相册，直接打开 Lumière 工作台',
        callback: async () => { await openLumiereStudioDirect(); return ''; },
      }));
      ctx.SlashCommandParser.addCommandObject(ctx.SlashCommand.fromProps({
        name: 'lumiere-import',
        returns: '',
        helpString: '打开光影集并弹出「从酒馆导入」窗口',
        callback: async () => { await openLumiereImport(); return ''; },
      }));
      slashRegistered = true;
      return;
    }
  } catch (err) {
    console.warn('[Lumière] SlashCommandParser 注册失败，尝试兼容接口:', err);
  }

  try {
    if (typeof ctx.registerSlashCommand === 'function') {
      ctx.registerSlashCommand('lumiere', handleMainCmd, ['相册', '光影集'], '打开光影集 · Lumière（可选：studio / import / chat / close）', true, true);
      ctx.registerSlashCommand('lumiere-studio', async () => { await openLumiereStudioDirect(); return ''; }, ['工作台'], '直接打开 Lumière 工作台', true, true);
      ctx.registerSlashCommand('lumiere-import', async () => { await openLumiereImport(); return ''; }, [], '打开从酒馆导入窗口', true, true);
      slashRegistered = true;
    }
  } catch (err) {
    console.warn('[Lumière] registerSlashCommand 失败:', err);
  }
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
  fetchImageWithMeta,
  probeImageTimestamp,
};

/* ======================== MOUNT UI & EVENTS ======================== */
function mountMagicWandEntries() {
  const extMenu = document.getElementById('extensionsMenu');
  if (!extMenu) return;

  if (!document.getElementById('lumiere_ext_studio_item')) {
    const studioItem = document.createElement('div');
    studioItem.id = 'lumiere_ext_studio_item';
    studioItem.className = 'list-group-item flex-container flexGap5 interactable';
    studioItem.tabIndex = 0;
    studioItem.innerHTML = `<i class="fa-solid fa-wand-magic-sparkles"></i><span>Lumière 工作台</span>`;
    studioItem.addEventListener('click', () => {
      extMenu.style.display = 'none';
      openLumiereStudioDirect();
    });
    extMenu.prepend(studioItem);
  }
  if (!document.getElementById('lumiere_ext_menu_item')) {
    const item = document.createElement('div');
    item.id = 'lumiere_ext_menu_item';
    item.className = 'list-group-item flex-container flexGap5 interactable';
    item.tabIndex = 0;
    item.innerHTML = `<i class="fa-solid fa-images"></i><span>光影集 · Lumière</span>`;
    item.addEventListener('click', () => {
      extMenu.style.display = 'none';
      openLumiere();
    });
    extMenu.prepend(item);
  }
}

function copyText(txt, tip) {
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(txt).then(() => showSTToast(tip)).catch(() => showSTToast(`请手动复制：${txt}`));
  } else {
    showSTToast(`请手动复制：${txt}`);
  }
}

function mountSettingsDrawer() {
  const settingsHost = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
  if (!settingsHost || document.getElementById('lumiere_st_settings_drawer')) return;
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
        <div class="lumiere-st-btn-row">
          <button type="button" id="lumiere_st_open_btn" class="menu_button">打开光影集</button>
          <button type="button" id="lumiere_st_studio_btn" class="menu_button">直达工作台</button>
        </div>
        <div class="lumiere-st-row">
          <label for="lumiere_st_prefix">图库前缀</label>
          <input type="text" id="lumiere_st_prefix" class="text_pole" value="${s.folderPrefix}" placeholder="默认 柏宝绘_" />
        </div>
        <label class="checkbox_label" for="lumiere_st_quicksave">
          <input type="checkbox" id="lumiere_st_quicksave" ${s.showChatQuickSave ? 'checked' : ''} />
          <span>楼层图片右上角显示「存相册 / 工作台」</span>
        </label>
        <label class="checkbox_label" for="lumiere_st_fab">
          <input type="checkbox" id="lumiere_st_fab" ${s.showFloatingBtn ? 'checked' : ''} />
          <span>在聊天界面显示可拖动悬浮入口球</span>
        </label>
        <div class="lumiere-qr-box">
          <div style="opacity:0.75;">QR 快捷指令（新建快速回复粘贴即可）：</div>
          <div class="lumiere-qr-item"><code>/lumiere</code><button type="button" class="menu_button" data-copy="/lumiere" style="padding:2px 10px;width:auto;">复制</button></div>
          <div class="lumiere-qr-item"><code>/lumiere-studio</code><button type="button" class="menu_button" data-copy="/lumiere-studio" style="padding:2px 10px;width:auto;">复制</button></div>
          <div class="lumiere-qr-item"><code>/lumiere-import</code><button type="button" class="menu_button" data-copy="/lumiere-import" style="padding:2px 10px;width:auto;">复制</button></div>
        </div>
      </div>
    </div>
  `;
  settingsHost.appendChild(drawer);

  drawer.querySelector('#lumiere_st_open_btn')?.addEventListener('click', openLumiere);
  drawer.querySelector('#lumiere_st_studio_btn')?.addEventListener('click', () => openLumiereStudioDirect());
  drawer.querySelector('#lumiere_st_prefix')?.addEventListener('change', (e) => {
    saveSettings({ folderPrefix: e.target.value.trim() });
  });
  drawer.querySelector('#lumiere_st_quicksave')?.addEventListener('change', (e) => {
    saveSettings({ showChatQuickSave: e.target.checked });
  });
  drawer.querySelector('#lumiere_st_fab')?.addEventListener('change', (e) => {
    saveSettings({ showFloatingBtn: e.target.checked });
  });
  drawer.querySelectorAll('[data-copy]').forEach(btn => {
    btn.addEventListener('click', () => copyText(btn.dataset.copy, `已复制 ${btn.dataset.copy}`));
  });
}

let chatObservedEl = null;
let chatResizeObs = null;
function bindChatObserver() {
  const chatEl = document.getElementById('chat');
  if (!chatEl || chatObservedEl === chatEl) return;
  chatObservedEl = chatEl;

  const obs = new MutationObserver((muts) => {
    if (overlayEl?.classList.contains('open')) return;
    const relevant = muts.some(m => {
      if (m.target?.closest?.('.lumiere-mes-overlay')) return false;
      if (m.type === 'childList') {
        for (const n of m.addedNodes) {
          if (n.nodeType === 1 && !n.classList?.contains('lumiere-mes-overlay') && !n.closest?.('.lumiere-mes-overlay')) return true;
        }
        return false;
      }
      return m.target?.tagName === 'IMG' || m.target?.classList?.contains('mes');
    });
    if (relevant) scheduleOverlaySync();
  });
  obs.observe(chatEl, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['src'],
  });
  chatEl.addEventListener('load', scheduleOverlaySync, true);

  if (window.ResizeObserver) {
    if (chatResizeObs) chatResizeObs.disconnect();
    chatResizeObs = new ResizeObserver(scheduleOverlaySync);
    chatResizeObs.observe(chatEl);
  }
  scheduleOverlaySync();
}

let stEventsBound = false;
function bindSTEvents() {
  if (stEventsBound) return;
  const ctx = getSTContext();
  if (!ctx?.eventSource?.on) return;
  stEventsBound = true;

  const et = ctx.eventTypes || ctx.event_types || {};
  const names = [
    et.APP_READY,
    et.CHAT_CHANGED,
    et.CHARACTER_MESSAGE_RENDERED,
    et.USER_MESSAGE_RENDERED,
    et.MESSAGE_UPDATED,
    et.MESSAGE_EDITED,
    et.MESSAGE_SWIPED,
    et.IMAGE_SWIPED,
    et.MORE_MESSAGES_LOADED,
  ].filter(Boolean);

  names.forEach(ev => {
    ctx.eventSource.on(ev, () => {
      mountExtensionUI();
      setTimeout(scheduleOverlaySync, 120);
      setTimeout(scheduleOverlaySync, 420);
    });
  });
}

let wandBtnBound = false;
function bindWandButton() {
  if (wandBtnBound) return;
  const wandBtn = document.getElementById('extensionsMenuButton');
  if (!wandBtn) return;
  wandBtnBound = true;
  wandBtn.addEventListener('click', () => {
    setTimeout(mountMagicWandEntries, 0);
  });
}

function mountExtensionUI() {
  mountMagicWandEntries();
  mountSettingsDrawer();
  bindChatObserver();
  bindWandButton();
  bindSTEvents();
  registerSlashCommands();
  syncFloatingBtn();
}

let resizeBound = false;
function init() {
  mountExtensionUI();
  if (!resizeBound) {
    resizeBound = true;
    window.addEventListener('resize', scheduleOverlaySync);
  }
  // 针对手机端延迟渲染菜单/聊天区的兜底重试
  [600, 1500, 3200, 6000].forEach(ms => setTimeout(mountExtensionUI, ms));
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
