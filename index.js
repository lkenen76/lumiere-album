// 光影集 · Lumière — SillyTavern Native Extension (v1.25.1)
// 100% 相对路径接口，适配手机 Termux / PC / 云端全设备与多账号

const MODULE_NAME = 'lumiere_album';
const LUMIERE_HTML_URL = new URL('./lumiere.html', import.meta.url).href;

const DEFAULT_SETTINGS = {
  folderPrefix: '柏宝绘_',
  autoCategorize: true,
  showFloorMenuBtn: true,
  showFloatingBtn: false,
  sortOrder: 'desc', // 'desc' 最新优先 | 'asc' 最旧优先
  onlyShowNew: false,
  fabPos: null,
};

let chatVersion = 1;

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
  syncFloorMenuButtons();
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

const MIN_VALID_TS = Date.UTC(2020, 0, 1);

function isSaneTimestamp(ts) {
  const n = Number(ts);
  return Number.isFinite(n) && n >= MIN_VALID_TS && n <= (Date.now() + 86400000);
}

function parseSTDate(val) {
  if (!val) return 0;
  if (typeof val === 'number') {
    const ms = val < 1e11 ? val * 1000 : val;
    return isSaneTimestamp(ms) ? ms : 0;
  }
  let s = String(val).trim();
  if (!s) return 0;
  if (/^\d{10,13}$/.test(s)) {
    const n = Number(s);
    const ms = s.length === 10 ? n * 1000 : n;
    return isSaneTimestamp(ms) ? ms : 0;
  }
  let m = /(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:[\s@T]+(\d{1,2})[:h时](\d{1,2})(?:[:m分](\d{1,2}))?)?/.exec(s);
  if (m) {
    const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] || 0), Number(m[5] || 0), Number(m[6] || 0));
    if (isSaneTimestamp(dt.getTime())) return dt.getTime();
  }
  s = s.replace(/(\d{1,2}:\d{2})(am|pm)/i, '$1 $2').replace(/@/g, ' ');
  const parsed = Date.parse(s);
  return isSaneTimestamp(parsed) ? parsed : 0;
}

// 柏宝绘文件名专属解析：末尾 -g 后紧跟的 8 位 36 进制字符串即为毫秒级生成时间戳
function parseBaiBaiBase36Timestamp(name) {
  if (!name) return 0;
  const s = decodeURIComponent(String(name)).split('?')[0];
  const m = /(?:^|[-_])g([0-9a-z]{8})[0-9a-z]*(?:\.[a-z0-9]+)?$/i.exec(s);
  if (!m) return 0;
  const ms = parseInt(m[1].toLowerCase(), 36);
  return isSaneTimestamp(ms) ? ms : 0;
}

function parseStrictFilenameDate(name) {
  if (!name) return 0;
  const s = decodeURIComponent(String(name));
  let m = /(?:^|[^\d])(202\d)[-_](0[1-9]|1[0-2])[-_](0[1-9]|[12]\d|3[01])(?:[-_T\s]([01]\d|2[0-3])[-_:]?([0-5]\d)(?:[-_:]?([0-5]\d))?)?(?:[^\d]|$)/.exec(s);
  if (m) {
    const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] || 0), Number(m[5] || 0), Number(m[6] || 0));
    if (isSaneTimestamp(dt.getTime())) return dt.getTime();
  }
  m = /(?:^|[^\d])(202\d)(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])[-_]([01]\d)([0-5]\d)([0-5]\d)(?:[^\d]|$)/.exec(s);
  if (m) {
    const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
    if (isSaneTimestamp(dt.getTime())) return dt.getTime();
  }
  m = /(?:^|[^\d])(1[5-9]\d{11})(?:[^\d]|$)/.exec(s);
  if (m && isSaneTimestamp(Number(m[1]))) return Number(m[1]);
  return 0;
}

function extractApiItemTimestamp(item) {
  if (!item || typeof item !== 'object') return 0;
  for (const k of ['mtimeMs', 'mtime', 'lastModified', 'modified', 'createdAt', 'created', 'date', 'timestamp']) {
    const t = parseSTDate(item[k]);
    if (t > 0) return t;
  }
  return 0;
}

function buildChatImageTimeMap() {
  const map = new Map();
  const ctx = getSTContext();
  const chat = Array.isArray(ctx?.chat) ? ctx.chat : [];
  const urlRe = /(?:\/?user\/images\/[^\s\x22\x27<>)\]]+\.(?:png|jpe?g|webp|gif|avif))/gi;

  const recordUrl = (rawUrl, ts) => {
    if (!rawUrl || !ts) return;
    const u = rawUrl.startsWith('user/images/') ? '/' + rawUrl : rawUrl;
    const key = normalizeSourceKey(u);
    if (!map.has(key)) map.set(key, ts);
  };

  const scanObj = (obj, ts, depth = 0) => {
    if (!obj || depth > 4) return;
    if (typeof obj === 'string') {
      const matches = obj.match(urlRe);
      if (matches) matches.forEach(m => recordUrl(m, ts));
      else if (/^(https?:|\/user\/images\/|user\/images\/)/i.test(obj) && /\.(png|jpe?g|webp|gif|avif)(\?|$)/i.test(obj)) {
        recordUrl(obj, ts);
      }
      return;
    }
    if (Array.isArray(obj)) { obj.forEach(v => scanObj(v, ts, depth + 1)); return; }
    if (typeof obj === 'object') {
      for (const v of Object.values(obj)) scanObj(v, ts, depth + 1);
    }
  };

  for (const msg of chat) {
    if (!msg) continue;
    const ts = parseSTDate(msg.send_date || msg.gen_finished || msg.gen_started);
    if (!ts) continue;
    if (typeof msg.mes === 'string') scanObj(msg.mes, ts, 0);
    if (msg.extra) scanObj(msg.extra, ts, 0);
  }
  return map;
}

function resolveImageUrl(folder, item, dirIndex = 0, chatTimeMap = null) {
  const raw = typeof item === 'string'
    ? item
    : (item?.path || item?.src || item?.url || item?.name || '');
  if (!raw) return null;
  const cleanName = raw.split('/').pop()?.split('?')[0] || 'image';
  let url = raw;
  let sourceKey = '';
  if (/^(https?:|data:|blob:)/i.test(raw)) {
    sourceKey = normalizeSourceKey(raw);
  } else if (raw.startsWith('/')) {
    sourceKey = normalizeSourceKey(raw);
  } else if (raw.startsWith('user/images/')) {
    url = '/' + raw;
    sourceKey = normalizeSourceKey(url);
  } else {
    url = `/user/images/${encodeURIComponent(folder)}/${encodeURIComponent(raw)}`;
    sourceKey = normalizeSourceKey(url, folder, raw);
  }
  const bbTs = parseBaiBaiBase36Timestamp(cleanName);
  const apiTs = extractApiItemTimestamp(item);
  const chatTs = chatTimeMap?.get(sourceKey) || 0;
  const ts = bbTs || apiTs || chatTs || 0;
  return { url, name: cleanName, sourceKey, ts, dirIndex };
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
  const chatTimeMap = buildChatImageTimeMap();
  const out = [];
  arr.forEach((item, idx) => {
    const resolved = resolveImageUrl(folder, item, idx, chatTimeMap);
    if (resolved) out.push({ ...resolved, folder });
  });
  return out;
}

function isCandidateChatImg(img) {
  if (!img || img.tagName !== 'IMG') return false;
  if (img.closest('.avatar, .mes_buttons, .extraMesButtons, .mes_block_avatar, .mesAvatarWrapper')) return false;
  if (img.classList.contains('emoji') || img.classList.contains('custom-emoji')) return false;
  const src = img.currentSrc || img.getAttribute('src') || '';
  if (!src || src.startsWith('data:image/svg')) return false;
  return true;
}

function createImageCollector(defaultChar) {
  const seen = new Set();
  const items = [];
  let seq = 0;

  const imgTagRe = /<img[^>]+src=[\x22\x27]([^\x22\x27]+)[\x22\x27]/gi;
  const mdImgRe = /!\[[^\]]*\]\(([^)\s]+)(?:\s+[\x22\x27][^\x22\x27]*[\x22\x27])?\)/gi;
  const userImgRe = /(?:\/?user\/images\/[^\s\x22\x27<>)\]]+\.(?:png|jpe?g|webp|gif|avif))/gi;

  const pushItem = (rawUrl, charName, ts = 0, floorId = -1) => {
    if (!rawUrl || typeof rawUrl !== 'string') return;
    let url = rawUrl.trim();
    if (!url || url.startsWith('data:image/svg')) return;
    if (url.startsWith('user/images/')) url = '/' + url;
    if (/\/(avatars|img\/|css\/|assets\/icons)/i.test(url) && !url.includes('/user/images/')) return;
    const cleanName = url.split('/').pop()?.split('?')[0] || 'chat_image';
    const bbTs = parseBaiBaiBase36Timestamp(cleanName);
    const finalTs = isSaneTimestamp(ts) ? ts : (bbTs || 0);
    const validFloor = (typeof floorId === 'number' && !Number.isNaN(floorId) && floorId >= 0) ? floorId : -1;
    const skey = normalizeSourceKey(url);
    if (seen.has(skey)) {
      const exist = items.find(x => x.sourceKey === skey);
      if (exist) {
        if (!exist.ts && finalTs > 0) exist.ts = finalTs;
        if (exist.floorId < 0 && validFloor >= 0) exist.floorId = validFloor;
      }
      return;
    }
    seen.add(skey);
    items.push({
      url,
      name: cleanName,
      folder: '',
      charName: charName || defaultChar || '',
      sourceKey: skey,
      ts: finalTs,
      floorId: validFloor,
      dirIndex: seq++,
    });
  };

  const scanExtraAny = (obj, charName, ts, floorId, depth = 0) => {
    if (!obj || depth > 5) return;
    if (typeof obj === 'string') {
      const uMatches = obj.match(userImgRe);
      if (uMatches) uMatches.forEach(u => pushItem(u, charName, ts, floorId));
      else if (/^(https?:\/\/|data:image\/(?!svg)|blob:|\/user\/images\/|user\/images\/)/i.test(obj)) {
        if (obj.startsWith('data:image/') || obj.startsWith('blob:') || /\.(png|jpe?g|webp|gif|avif)(\?|$)/i.test(obj)) {
          pushItem(obj, charName, ts, floorId);
        }
      }
      return;
    }
    if (Array.isArray(obj)) { obj.forEach(v => scanExtraAny(v, charName, ts, floorId, depth + 1)); return; }
    if (typeof obj === 'object') {
      if (typeof obj.url === 'string' && (!obj.type || String(obj.type).includes('image'))) {
        pushItem(obj.url, charName, ts, floorId);
      }
      for (const [k, v] of Object.entries(obj)) {
        if (k === 'avatar' || k === 'thumbnail_avatar') continue;
        scanExtraAny(v, charName, ts, floorId, depth + 1);
      }
    }
  };

  const collectMessageObj = (msg, floorId) => {
    if (!msg) return;
    const cName = msg.is_user ? defaultChar : (msg.name || defaultChar);
    const ts = parseSTDate(msg.send_date || msg.gen_finished || msg.gen_started);
    if (msg.extra) {
      if (typeof msg.extra.image === 'string') pushItem(msg.extra.image, cName, ts, floorId);
      scanExtraAny(msg.extra, cName, ts, floorId, 0);
    }
    if (typeof msg.mes === 'string' && msg.mes) {
      let m;
      imgTagRe.lastIndex = 0;
      while ((m = imgTagRe.exec(msg.mes)) !== null) pushItem(m[1], cName, ts, floorId);
      mdImgRe.lastIndex = 0;
      while ((m = mdImgRe.exec(msg.mes)) !== null) pushItem(m[1], cName, ts, floorId);
      const uMatches = msg.mes.match(userImgRe);
      if (uMatches) uMatches.forEach(u => pushItem(u, cName, ts, floorId));
    }
  };

  const collectDomRoot = (root, mesChar, mesTs, floorId) => {
    if (!root) return;
    root.querySelectorAll('img').forEach((img) => {
      if (!isCandidateChatImg(img)) return;
      const src = img.currentSrc || img.getAttribute('src') || '';
      const nw = img.naturalWidth || 0, nh = img.naturalHeight || 0;
      if (nw > 0 && nh > 0 && Math.max(nw, nh) < 64) return;
      pushItem(src, mesChar, mesTs, floorId);
    });
    root.querySelectorAll('[style*="background"]').forEach((el) => {
      if (el.closest('.avatar, .mes_buttons, .extraMesButtons, .mesAvatarWrapper')) return;
      const bg = el.style.backgroundImage || '';
      const bm = /url\([\x22\x27]?([^\x22\x27)]+)[\x22\x27]?\)/i.exec(bg);
      if (bm && bm[1]) pushItem(bm[1], mesChar, mesTs, floorId);
    });
    root.querySelectorAll('*').forEach((el) => {
      if (el.shadowRoot) collectDomRoot(el.shadowRoot, mesChar, mesTs, floorId);
    });
    root.querySelectorAll('iframe').forEach((ifr) => {
      try {
        if (ifr.contentDocument) collectDomRoot(ifr.contentDocument, mesChar, mesTs, floorId);
      } catch (_) {}
    });
  };

  return { items, collectMessageObj, collectDomRoot };
}

function scanChatImages() {
  const defaultChar = getCurrentCharName();
  const col = createImageCollector(defaultChar);
  const ctx = getSTContext();
  const chatArr = Array.isArray(ctx?.chat) ? ctx.chat : [];

  chatArr.forEach((msg, msgIdx) => col.collectMessageObj(msg, msgIdx));

  const chatEl = document.getElementById('chat');
  if (chatEl) {
    chatEl.querySelectorAll('.mes').forEach((mesEl) => {
      const mesId = Number(mesEl.getAttribute('mesid'));
      const floorId = Number.isNaN(mesId) ? -1 : mesId;
      const chatMsg = (floorId >= 0 && chatArr[floorId]) ? chatArr[floorId] : null;
      const mesChar = mesEl.getAttribute('ch_name') || chatMsg?.name || defaultChar;
      const domTimeText = mesEl.querySelector('.timestamp')?.textContent || mesEl.getAttribute('send_date') || '';
      const mesTs = parseSTDate(chatMsg?.send_date || domTimeText);
      col.collectDomRoot(mesEl, mesChar, mesTs, floorId);
    });
  }
  return col.items;
}

function scanFloorImages(mesEl) {
  if (!mesEl) return { items: [], floorId: -1 };
  const defaultChar = getCurrentCharName();
  const col = createImageCollector(defaultChar);
  const ctx = getSTContext();
  const chatArr = Array.isArray(ctx?.chat) ? ctx.chat : [];
  const mesId = Number(mesEl.getAttribute('mesid'));
  const floorId = Number.isNaN(mesId) ? -1 : mesId;
  const chatMsg = (floorId >= 0 && chatArr[floorId]) ? chatArr[floorId] : null;
  if (chatMsg) col.collectMessageObj(chatMsg, floorId);
  const mesChar = mesEl.getAttribute('ch_name') || chatMsg?.name || defaultChar;
  const domTimeText = mesEl.querySelector('.timestamp')?.textContent || mesEl.getAttribute('send_date') || '';
  const mesTs = parseSTDate(chatMsg?.send_date || domTimeText);
  col.collectDomRoot(mesEl, mesChar, mesTs, floorId);
  return { items: col.items, floorId };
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

async function probeImageTimestamp(url, fallbackName = '') {
  try {
    const res = await fetch(url, { method: 'HEAD', credentials: 'same-origin' });
    const lm = res.headers.get('last-modified');
    if (lm) {
      const t = Date.parse(lm);
      if (isSaneTimestamp(t)) return t;
    }
  } catch (_) {}
  return parseStrictFilenameDate(fallbackName || url);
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

let lumiereSettleTimer = 0;
function openLumiere() {
  ensureFrame();
  clearTimeout(lumiereSettleTimer);
  document.documentElement.classList.add('lumiere-open');
  requestAnimationFrame(() => overlayEl.classList.add('open'));
  lumiereSettleTimer = setTimeout(() => {
    if (overlayEl?.classList.contains('open')) {
      document.documentElement.classList.add('lumiere-settled');
    }
  }, 300);
}

async function openLumiereImport(tab = null) {
  openLumiere();
  const win = await waitForHook('LumiereOpenImportFromST');
  if (win) win.LumiereOpenImportFromST(tab, 'album');
}

async function openLumiereFloorImport(mesEl) {
  const { items, floorId } = scanFloorImages(mesEl);
  if (!items.length) {
    showSTToast('本楼层暂未检测到图片');
    return;
  }
  openLumiere();
  const win = await waitForHook('LumiereOpenFloorImport');
  if (win) {
    win.LumiereOpenFloorImport(items, floorId >= 0 ? `第 ${floorId + 1} 楼图片` : '本楼图片');
  } else {
    showSTToast('相册尚未就绪，请稍后再试');
  }
}

async function openLumiereStudioDirect(stItems = null) {
  openLumiere();
  const win = await waitForHook('LumiereOpenStudioDirect');
  if (win) await win.LumiereOpenStudioDirect(stItems);
  else showSTToast('工作台尚未就绪，请稍后再试');
}

function closeLumiere() {
  clearTimeout(lumiereSettleTimer);
  document.documentElement.classList.remove('lumiere-settled');
  overlayEl?.classList.remove('open');
  document.documentElement.classList.remove('lumiere-open');
}

function showSTToast(msg) {
  if (window.toastr?.info) {
    window.toastr.info(msg, 'Lumière', { timeOut: 1800 });
  } else {
    console.log('[Lumière]', msg);
  }
}

/* ======================== 楼层操作菜单 (.extraMesButtons) 原生图标入口 ======================== */
// 挂载在每条消息的 .extraMesButtons 图标网格内（零坐标计算、零卡顿、绝不被柏宝绘遮挡）
function mountFloorButtonOnMes(mesEl) {
  if (!mesEl || !getSettings().showFloorMenuBtn) return;
  const host = mesEl.querySelector('.extraMesButtons');
  if (!host || host.querySelector('.lumiere-floor-btn')) return;

  const btn = document.createElement('div');
  btn.className = 'mes_button fa-solid fa-images interactable lumiere-floor-btn';
  btn.title = '光影集 · Lumière（收录本楼图片）';
  btn.setAttribute('aria-label', '收录本楼图片到光影集');
  btn.tabIndex = 0;
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    openLumiereFloorImport(mesEl);
  });
  host.appendChild(btn);
}

function syncFloorMenuButtons() {
  const show = !!getSettings().showFloorMenuBtn;
  const chatEl = document.getElementById('chat');
  if (!chatEl) return;
  if (!show) {
    chatEl.querySelectorAll('.lumiere-floor-btn').forEach(el => el.remove());
    return;
  }
  chatEl.querySelectorAll('.mes').forEach(mountFloorButtonOnMes);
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
  getChatVersion: () => chatVersion,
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
        <label class="checkbox_label" for="lumiere_st_floormenu">
          <input type="checkbox" id="lumiere_st_floormenu" ${s.showFloorMenuBtn ? 'checked' : ''} />
          <span>楼层操作菜单（...）中显示「光影集」图标</span>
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
  drawer.querySelector('#lumiere_st_floormenu')?.addEventListener('change', (e) => {
    saveSettings({ showFloorMenuBtn: e.target.checked });
  });
  drawer.querySelector('#lumiere_st_fab')?.addEventListener('change', (e) => {
    saveSettings({ showFloatingBtn: e.target.checked });
  });
  drawer.querySelectorAll('[data-copy]').forEach(btn => {
    btn.addEventListener('click', () => copyText(btn.dataset.copy, `已复制 ${btn.dataset.copy}`));
  });
}

// 仅在新增 .mes 节点时挂载楼层菜单图标，零布局测量、零滚动卡顿
let chatObservedEl = null;
function bindChatObserver() {
  const chatEl = document.getElementById('chat');
  if (!chatEl || chatObservedEl === chatEl) return;
  chatObservedEl = chatEl;

  const obs = new MutationObserver((muts) => {
    if (!getSettings().showFloorMenuBtn) return;
    for (const m of muts) {
      for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.classList?.contains('mes')) mountFloorButtonOnMes(n);
        else n.querySelectorAll?.('.mes').forEach(mountFloorButtonOnMes);
      }
    }
  });
  obs.observe(chatEl, { childList: true });

  // 点开楼层「...」扩展按钮菜单时，兜底确认该楼层图标已挂载
  chatEl.addEventListener('click', (e) => {
    if (e.target.closest('.extraMesButtonsHint, .mes_buttons')) {
      const mes = e.target.closest('.mes');
      if (mes) mountFloorButtonOnMes(mes);
    }
  }, true);

  syncFloorMenuButtons();
}

let stEventsBound = false;
function bindSTEvents() {
  if (stEventsBound) return;
  const ctx = getSTContext();
  if (!ctx?.eventSource?.on) return;
  stEventsBound = true;

  const et = ctx.eventTypes || ctx.event_types || {};
  const chatEvents = [
    et.CHAT_CHANGED,
    et.CHARACTER_MESSAGE_RENDERED,
    et.USER_MESSAGE_RENDERED,
    et.MESSAGE_UPDATED,
    et.MESSAGE_EDITED,
    et.MESSAGE_SWIPED,
    et.IMAGE_SWIPED,
    et.MORE_MESSAGES_LOADED,
  ].filter(Boolean);

  if (et.APP_READY) {
    ctx.eventSource.on(et.APP_READY, () => mountExtensionUI());
  }
  chatEvents.forEach(ev => {
    ctx.eventSource.on(ev, () => {
      chatVersion++;
      syncFloorMenuButtons();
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

function init() {
  mountExtensionUI();
  [600, 1800, 4000].forEach(ms => setTimeout(mountExtensionUI, ms));
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
