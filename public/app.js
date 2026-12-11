/* Nursery QR Signboards (Punjab Forest Department): admin web app.
 *
 * Runs in the browser. Google Drive work is done here with the admin's own
 * Google sign-in (scope: drive.file, so the app only sees files it created).
 * The server (/api/*) only turns plant details into PDFs and QR images.
 *
 * Drive layout (created on first sign-in):
 *   Nursery QR Signboards/
 *     nursery-catalog.json          list of plants + settings (do not edit by hand)
 *     Plant PDFs (public via QR)/   one PDF per plant, "anyone with the link" can view
 *     Signboards (for printing)/    one signboard PDF per plant
 *     Photos/                       the photo used in each PDF, plus a small thumbnail
 */
'use strict';

const DRIVE = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const SCOPES = `${DRIVE_SCOPE} https://www.googleapis.com/auth/userinfo.email`;
const ROOT_NAME = 'Nursery QR Signboards';
const MAX_BOARDS_PER_FILE = 400;
const DEFAULT_SETTINGS = {
  org_en: 'Punjab Forest Department',
  org_pa: 'ਪੰਜਾਬ ਜੰਗਲਾਤ ਵਿਭਾਗ',
  nursery_en: 'Forest Nursery',
  nursery_pa: 'ਜੰਗਲਾਤ ਨਰਸਰੀ',
  sign_size: 'A5',
  sign_template: 'classic',
};
// The five signboard designs (same ids as nursery/pdfs.py TEMPLATES).
const TEMPLATES = [
  ['classic', 'Classic green', 'ਕਲਾਸਿਕ ਹਰਾ', 'Green header, white board. Clear and familiar.', 'light'],
  ['sarson', 'Sarson yellow', 'ਸਰ੍ਹੋਂ ਪੀਲਾ', 'Bright yellow band. Easy to spot from a path.', 'light'],
  ['herbarium', 'Herbarium label', 'ਹਰਬੇਰੀਅਮ ਲੇਬਲ', 'Cream card with a double border, like a botanical label.', 'light'],
  ['minimal', 'Simple white', 'ਸਾਦਾ ਚਿੱਟਾ', 'Plain white with a green edge. Nothing but the names and QR.', 'light'],
  ['leaf', 'Leaf', 'ਪੱਤਾ', 'Pale green with a large leaf drawn behind the names.', 'light'],
  ['forest', 'Deep forest', 'ਗੂੜ੍ਹਾ ਹਰਾ', 'Dark green board with yellow lines. Stands out among plants.', 'dark'],
  ['bigqr', 'Big QR', 'ਵੱਡਾ QR', 'Largest QR code, for boards scanned from a distance.', 'dark'],
  ['phulkari', 'Phulkari', 'ਫੁਲਕਾਰੀ', 'Deep red with a gold diamond border, like Punjabi phulkari.', 'dark'],
  ['wood', 'Wooden board', 'ਲੱਕੜ ਦਾ ਬੋਰਡ', 'Brown wood grain with cream lettering, like a carved sign.', 'dark'],
  ['slate', 'Slate', 'ਸਲੇਟੀ', 'Blue-grey board, names at the top, department along the foot.', 'dark'],
];
const THEMES = [
  ['light', 'Light boards', 'Dark text on a pale board.'],
  ['dark', 'Dark boards', 'Light text on a dark board.'],
];
// What the plant is grown for (same keys as nursery/pdfs.py PLANT_USES).
const USES = [
  ['herbal', 'Herbal', 'ਔਸ਼ਧੀ'],
  ['ornamental', 'Ornamental', 'ਸਜਾਵਟੀ'],
  ['timber', 'Timber', 'ਇਮਾਰਤੀ ਲੱਕੜ'],
];
const USE_MAP = Object.fromEntries(USES.map((u) => [u[0], u]));
const plantUses = (p) => {
  const got = new Set(Array.isArray(p?.uses) ? p.uses : []);
  return USES.map((u) => u[0]).filter((k) => got.has(k));
};
const TEMPLATE_IDS = TEMPLATES.map((t) => t[0]);
const currentTemplate = () => (TEMPLATE_IDS.includes(settings().sign_template) ? settings().sign_template : 'classic');
const currentSize = () => settings().sign_size || 'A5';
// A plant's signboard in Drive is out of date when it was made in another design or size.
const signIsStale = (p) => Boolean(p.signId) && ((p.signTemplate || 'classic') !== currentTemplate() || (p.signSize || 'A5') !== currentSize());
// Version of the PDF/signboard layout. 2 = no plant numbers printed.
const LAYOUT_VERSION = 2;
const PLANT_FIELDS = ['name_pa', 'name_en', 'scientific', 'family', 'type', 'desc_pa', 'desc_en'];
const TYPES = [
  ['tree', 'Tree', 'ਰੁੱਖ'],
  ['shrub', 'Shrub', 'ਝਾੜੀ'],
  ['herb', 'Herb', 'ਬੂਟੀ'],
  ['climber', 'Climber', 'ਵੇਲ'],
  ['grass', 'Grass / Bamboo', 'ਘਾਹ / ਬਾਂਸ'],
  ['palm', 'Palm', 'ਪਾਮ'],
  ['other', 'Other', 'ਹੋਰ'],
];
const TYPE_MAP = Object.fromEntries(TYPES.map((t) => [t[0], t]));
const EXAMPLE_PLANT = {
  name_pa: 'ਅਰੇਕਾ ਪਾਮ',
  name_en: 'Areca palm',
  scientific: 'Dypsis lutescens',
  family: 'Arecaceae',
  type: 'palm',
  desc_pa: 'ਅਰੇਕਾ ਪਾਮ ਇੱਕ ਸੁੰਦਰ ਸਜਾਵਟੀ ਪਾਮ ਹੈ। ਇਸ ਦੇ ਕਈ ਪਤਲੇ, ਸੁਨਹਿਰੀ-ਹਰੇ ਤਣੇ ਇਕੱਠੇ ਉੱਗਦੇ ਹਨ ਅਤੇ ਪੱਤੇ ਖੰਭਾਂ ਵਾਂਗ ਝੁਕੇ ਹੁੰਦੇ ਹਨ।\n'
    + '- ਇਹ ਮੂਲ ਰੂਪ ਵਿੱਚ ਮੈਡਾਗਾਸਕਰ ਦਾ ਪੌਦਾ ਹੈ।\n'
    + "- ਘਰ ਦੇ ਅੰਦਰ ਅਤੇ ਬਾਹਰ ਛਾਂ ਵਾਲੀ ਥਾਂ 'ਤੇ ਚੰਗਾ ਵਧਦਾ ਹੈ।\n"
    + '- ਤੇਜ਼ ਪਰ ਸਿੱਧੀ ਨਾ ਪੈਣ ਵਾਲੀ ਧੁੱਪ, ਨਮ ਮਿੱਟੀ ਅਤੇ ਨਿਯਮਤ ਪਾਣੀ ਪਸੰਦ ਕਰਦਾ ਹੈ।\n'
    + '- ਸਰਦੀਆਂ ਵਿੱਚ ਕੋਰੇ ਤੋਂ ਬਚਾਓ।',
  uses: ['ornamental'],
  desc_en: 'Areca palm is a graceful ornamental palm with clusters of slender, golden-green stems and arching, feather-like fronds.\n'
    + '- Native to Madagascar.\n'
    + '- Grows well indoors and in shaded spots outdoors.\n'
    + '- Likes bright, indirect light, moist well-drained soil and regular watering.\n'
    + '- Protect from frost in winter.',
};

const S = {
  clientId: '',
  tokenClient: null,
  token: '',
  tokenExp: 0,
  tokenPromise: null,
  email: '',
  folders: {},
  catalogId: '',
  catalog: null,
  view: 'loading',
  filter: 'all',
  sort: (() => {
    try {
      const v = localStorage.getItem('nqr-sort');
      return v === 'number' ? 'old' : (v || 'new');
    } catch { return 'new'; }
  })(),
  selecting: false,
  selected: new Set(),
  pendingStamp: null,
  draft: null,          // { id, number, rec } of a new plant whose save has started
  editing: null,        // plant record being edited, or null for a new plant
  photo: null,          // { blob, changed }
  photoLoading: null,   // Promise while an existing photo downloads
  dirty: false,
  busy: false,
  warnedNoPhoto: false,
  sheetId: null,
  lastSign: null,       // { id, blob, name } of the signboard just made
  justSavedId: null,
  pending: new Map(),   // plants saved on this phone, waiting to upload: id -> outbox entry
  offline: false,       // true while Google or the server can't be reached
  syncing: false,
  syncNote: '',
  pendingUrls: new Map(), // id -> object URL of a waiting plant's photo
  thumbs: new Map(),    // Drive file id -> object URL
  photos: new Map(),
};

// --------------------------------------------------------------------------
// Small helpers
// --------------------------------------------------------------------------
const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nowIso = () => new Date().toISOString();
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2));
const pdfUrl = (id) => `https://drive.google.com/file/d/${id}/view`;
const qrSrc = (url) => `/api/qr.svg?u=${encodeURIComponent(url)}`;
const plantUrl = (p) => p.url || (p.pdfId ? pdfUrl(p.pdfId) : '');
const safeName = (s) => String(s || '').replace(/[\\/:*?"<>|\n\r\t]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 150);
const settings = () => (S.catalog ? S.catalog.settings : DEFAULT_SETTINGS);

class AuthError extends Error {}

// Send an error to the server's log (Vercel > Logs) so problems on a phone can be looked into.
function reportError(where, err, extra = {}) {
  try {
    console.error(where, err);
    if (!S.token) return;
    fetch('/api/client-log', {
      method: 'POST',
      keepalive: true,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${S.token}` },
      body: JSON.stringify({
        where: String(where).slice(0, 80),
        message: String(err?.message || err).slice(0, 900),
        status: Number.isInteger(err?.status) ? err.status : null,
        detail: String(err?.detail || err?.stack || '').slice(0, 1800),
        ua: navigator.userAgent.slice(0, 280),
        online: navigator.onLine,
        visible: document.visibilityState,
        ...extra,
      }),
    }).catch(() => {});
  } catch { /* never let logging break the app */ }
}

let toastTimer = 0;
function toast(msg, ms = 4000) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  if (ms) toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

function fileBase(rec) {
  return safeName(`${rec.name_en}${rec.name_pa ? ' - ' + rec.name_pa : ''}`);
}

function pickPlant(rec, withDescriptions = true) {
  const p = {};
  for (const f of PLANT_FIELDS) {
    if (!withDescriptions && f.startsWith('desc_')) continue;
    p[f] = rec[f] || '';
  }
  p.uses = plantUses(rec);
  p.photo_credit = rec.photo_credit || '';
  return p;
}

function pickSettings(st) {
  return { org_en: st.org_en || '', org_pa: st.org_pa || '', nursery_en: st.nursery_en || '', nursery_pa: st.nursery_pa || '' };
}

function downloadBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 5000);
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(new Error('Could not read the photo.'));
    r.readAsDataURL(blob);
  });
}

function loadImage(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('This photo format is not supported. Please use a JPEG photo.')); };
    img.src = url;
  });
}

function encodeJpeg(img, maxDim, quality) {
  return new Promise((resolve, reject) => {
    const s = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * s));
    const h = Math.max(1, Math.round(img.naturalHeight * s));
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    c.toBlob((b) => (b ? resolve(b) : reject(new Error('The photo could not be processed.'))), 'image/jpeg', quality);
  });
}

// Resize a camera photo in the browser so uploads stay small (Vercel accepts up to 4.5 MB).
async function compressImage(file) {
  const img = await loadImage(file);
  let dim = 1600;
  let q = 0.82;
  let blob = await encodeJpeg(img, dim, q);
  while (blob.size > 1_800_000 && dim > 900) {
    dim = Math.round(dim * 0.8);
    q = Math.max(0.6, q - 0.08);
    blob = await encodeJpeg(img, dim, q);
  }
  return blob;
}

async function makeThumb(blob) {
  return encodeJpeg(await loadImage(blob), 360, 0.74);
}

// --------------------------------------------------------------------------
// Navigation: the phone's back button closes sheets and forms
// --------------------------------------------------------------------------
let navDepth = 0;
function pushNav() { history.pushState({ nqr: true }, ''); navDepth += 1; }
function popNav() {
  if (navDepth > 0) { history.back(); return true; }
  return false;
}
window.addEventListener('popstate', () => {
  if (navDepth > 0) navDepth -= 1;
  if (S.busy) { pushNav(); return; }
  if (!$('#confirm').hidden) { $('#confirm').hidden = true; syncScrollLock(); }
  if (!$('#sheet').hidden) { hideSheet(); return; }
  if (S.selecting) { S.selecting = false; S.selected.clear(); renderList(); return; }
  if (S.view === 'form' || S.view === 'settings') {
    if (S.view === 'form' && S.dirty && !window.confirm('Discard the changes to this plant?')) { pushNav(); return; }
    if (S.view === 'form') clearFormDraft();
    S.dirty = false;
    showList();
  }
});

function show(view) {
  S.view = view;
  document.querySelectorAll('.view').forEach((v) => { v.hidden = v.id !== `view-${view}`; });
  $('#fab').hidden = view !== 'list';
  if (S.catalog) renderSelectBar();
  window.scrollTo(0, 0);
}

function showList() {
  renderList();
  show('list');
}

function loading(text) {
  $('#loading-text').textContent = text || 'Loading…';
  show('loading');
}

// --------------------------------------------------------------------------
// Google sign-in
// --------------------------------------------------------------------------
function waitForGoogle(timeout = 15000) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    (function poll() {
      if (window.google?.accounts?.oauth2) return resolve();
      if (Date.now() - t0 > timeout) return reject(new Error('Google sign-in could not load. Check the internet connection and reload the page.'));
      setTimeout(poll, 100);
    })();
  });
}

// --------------------------------------------------------------------------
// Working without signal. The app's files are kept by the service worker
// (sw.js); the last copy of the plant register is kept here; plants saved with
// no signal wait in an outbox (IndexedDB, with their photo) and upload later.
// --------------------------------------------------------------------------
const OFFLINE_KEY = 'nqr-offline-copy';
const CONFIG_KEY = 'nqr-config';

const isNetworkError = (e) => Boolean(e && (e.network || e instanceof TypeError || e.name === 'TypeError'));
const online = () => navigator.onLine !== false && !S.offline;

function saveOfflineCopy() {
  if (!S.catalog || !S.catalogId) return;
  try {
    localStorage.setItem(OFFLINE_KEY, JSON.stringify({
      email: S.email, catalogId: S.catalogId, folders: S.folders, catalog: S.catalog, savedAt: nowIso(),
    }));
  } catch { /* storage full: the app still works online */ }
}

function loadOfflineCopy(email) {
  try {
    const c = JSON.parse(localStorage.getItem(OFFLINE_KEY) || 'null');
    if (!c || !c.catalog || !c.catalogId) return null;
    if (email && c.email && c.email !== email) return null;
    return c;
  } catch { return null; }
}

let dbPromise = null;
function outboxDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open('nqr', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('outbox', { keyPath: 'id' });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

async function outboxTx(mode, fn) {
  const db = await outboxDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('outbox', mode);
    const out = fn(tx.objectStore('outbox'));
    tx.oncomplete = () => resolve(out && 'result' in out ? out.result : undefined);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}
const outboxAll = () => outboxTx('readonly', (st) => st.getAll());
const outboxPut = (entry) => outboxTx('readwrite', (st) => st.put(entry));
const outboxDelete = (id) => outboxTx('readwrite', (st) => st.delete(id));

async function loadOutbox() {
  try {
    const all = await outboxAll();
    S.pending = new Map(all.map((e) => [e.id, e]));
  } catch {
    S.pending = new Map(); // private mode or storage blocked: offline saving unavailable
  }
}

// A plant from the register, or the newer copy waiting in the outbox.
function getPlant(id) {
  const e = S.pending.get(id);
  if (e) return { ...e.rec, _pending: true };
  return S.catalog?.plants[id] || null;
}

function allPlants() {
  const out = { ...(S.catalog?.plants || {}) };
  for (const [id, e] of S.pending) out[id] = { ...e.rec, _pending: true };
  return Object.values(out);
}
const uploadedOnly = (list) => list.filter((p) => !p._pending);

function pendingPhotoUrl(id) {
  const e = S.pending.get(id);
  if (!e?.photoBlob) return null;
  if (!S.pendingUrls.has(id)) S.pendingUrls.set(id, URL.createObjectURL(e.photoBlob));
  return S.pendingUrls.get(id);
}

function needsSignal(what) {
  if (online()) return false;
  toast(`${what} needs internet. You can keep adding plants; they upload when there's signal.`, 6000);
  return true;
}

// --------------------------------------------------------------------------
// Staying signed in. Google's sign-in tokens last one hour and can't be made
// longer, so the app (1) keeps the token on this device until it expires, so a
// page reload doesn't sign you out, and (2) quietly gets a new one on your next
// tap once it has under 10 minutes left, while you are working.
// --------------------------------------------------------------------------
const SESSION_KEY = 'nqr-session';
const EMAIL_KEY = 'nqr-email';
const RENEW_BEFORE = 10 * 60 * 1000;

function saveSession() {
  try {
    if (S.token) localStorage.setItem(SESSION_KEY, JSON.stringify({ token: S.token, exp: S.tokenExp }));
    if (S.email) localStorage.setItem(EMAIL_KEY, S.email);
  } catch { /* private mode: sign-in lasts until the page closes */ }
}
function loadSession() {
  try {
    const v = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
    return { token: v?.token || '', exp: Number(v?.exp) || 0, email: localStorage.getItem(EMAIL_KEY) || '' };
  } catch { return { token: '', exp: 0, email: '' }; }
}
function forgetToken() {
  S.token = '';
  S.tokenExp = 0;
  try { localStorage.removeItem(SESSION_KEY); } catch { /* ignore */ }
}

function requestToken() {
  if (S.tokenPromise) return S.tokenPromise;
  if (!S.tokenClient) {
    loadGoogle();
    return Promise.reject(new Error('Google sign-in needs internet. Plants you save now are kept on this phone and upload later.'));
  }
  S.tokenPromise = new Promise((resolve, reject) => {
    S.tokenClient.callback = (resp) => {
      if (resp.error) return reject(new Error(resp.error_description || resp.error));
      if (!google.accounts.oauth2.hasGrantedAllScopes(resp, DRIVE_SCOPE)) {
        return reject(new Error('Tick the Google Drive box on the Google screen so the app can save files, then sign in again.'));
      }
      S.token = resp.access_token;
      S.tokenExp = Date.now() + (Number(resp.expires_in || 3600) - 60) * 1000;
      saveSession();
      resolve(S.token);
    };
    S.tokenClient.error_callback = (err) => {
      const map = {
        popup_closed: 'The Google sign-in window was closed before finishing.',
        popup_failed_to_open: 'The browser blocked the Google sign-in window. Allow pop-ups for this site and tap again.',
      };
      reject(new Error(map[err?.type] || err?.message || 'Google sign-in failed.'));
    };
    const opts = { prompt: '' };
    if (S.email) opts.login_hint = S.email;
    S.tokenClient.requestAccessToken(opts);
  }).finally(() => { S.tokenPromise = null; });
  return S.tokenPromise;
}

// Call this synchronously at the very start of a tap handler, so a sign-in
// pop-up (if one is needed) is allowed by the browser.
function ensureToken() {
  if (S.token && Date.now() < S.tokenExp - RENEW_BEFORE) return Promise.resolve(S.token);
  return requestToken();
}

// While someone is using the app, renew the sign-in on their next tap once it
// is close to expiring, so it never runs out in the middle of a save.
function renewOnTap(ev) {
  if (!S.catalog || !S.token || S.tokenPromise || S.view === 'signin') return;
  if (Date.now() < S.tokenExp - RENEW_BEFORE) return;
  if (!ev.target.closest('button, a, label, [role="button"], .tag')) return;
  // Taps that open their own tab (ChatGPT, Claude, a PDF) don't need Drive, and
  // the browser allows only one new window per tap.
  if (ev.target.closest('[data-ai], #ai-copy, a[target="_blank"]')) return;
  requestToken()
    .then(() => { const list = $('#plant-list'); if (list) attachThumbs(list); })
    .catch(() => { /* the next action asks again */ });
}

// --------------------------------------------------------------------------
// Google Drive (REST v3)
// --------------------------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Every Google call goes through here. Dropped connections, rate limits and
// Google-side errors are retried twice (uploads that create files are not; see upsertFile).
async function gfetch(url, opts = {}) {
  const { retry = true, ...init } = opts;
  const headers = Object.assign({ Authorization: `Bearer ${S.token}` }, init.headers || {});
  const tries = retry ? 3 : 1;
  for (let attempt = 1; ; attempt += 1) {
    let r;
    // Weak signal can leave a request hanging; give up after a while so the
    // save can be kept on the phone instead. Uploads get longer.
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), init.body && typeof init.body !== 'string' ? 180000 : 45000);
    try {
      r = await fetch(url, { ...init, headers, signal: ctl.signal });
    } catch (netErr) {
      clearTimeout(timer);
      if (attempt < tries) { await sleep(900 * attempt); continue; }
      const e = new Error('The connection to Google dropped. Check the internet connection and tap Save again. Nothing will be duplicated.');
      e.network = true;
      e.detail = String(netErr);
      throw e;
    }
    clearTimeout(timer);
    if ((r.status === 429 || r.status >= 500) && attempt < tries) { await sleep(1200 * attempt); continue; }
    if (r.status === 401) {
      forgetToken();
      throw new AuthError('Your Google sign-in has expired. Tap the button again to sign in.');
    }
    if (!r.ok) {
      let msg = '';
      try { const j = await r.json(); msg = j.error?.message || j.detail || ''; } catch { /* not JSON */ }
      const e = new Error(msg ? `Google Drive said: ${msg}` : `Google Drive error (${r.status})`);
      e.status = r.status;
      throw e;
    }
    return r;
  }
}

async function driveJson(path, { method = 'GET', json } = {}) {
  const r = await gfetch(DRIVE + path, {
    method,
    headers: json ? { 'Content-Type': 'application/json' } : {},
    body: json ? JSON.stringify(json) : undefined,
  });
  return r.status === 204 ? null : r.json();
}

async function driveBlob(id) {
  return (await gfetch(`${DRIVE}/files/${id}?alt=media`)).blob();
}

async function driveFind(q) {
  const r = await driveJson(`/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=10&spaces=drive&orderBy=createdTime`);
  return r.files[0] || null;
}

async function driveUpload({ id, name, mimeType, parents, appProperties, blob }) {
  const meta = {};
  if (name) meta.name = name;
  if (appProperties) meta.appProperties = appProperties;
  if (id) meta.trashed = false;
  else {
    meta.mimeType = mimeType;
    if (parents) meta.parents = parents;
  }
  const boundary = 'nqr' + Math.random().toString(36).slice(2);
  const body = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n`,
    `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`,
    blob,
    `\r\n--${boundary}--`,
  ]);
  const url = id
    ? `${UPLOAD}/files/${id}?uploadType=multipart&fields=id,name`
    : `${UPLOAD}/files?uploadType=multipart&fields=id,name`;
  const r = await gfetch(url, {
    method: id ? 'PATCH' : 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body,
    retry: Boolean(id), // updating in place is safe to repeat; creating is handled by upsertFile
  });
  return r.json();
}

// Files the app made for a plant carry its id, so a repeated save can find them.
async function findPlantFile(role, plantId) {
  if (!plantId) return null;
  return driveFind(`appProperties has { key='nqr' and value='${role}' } and appProperties has { key='plant' and value='${plantId}' } and trashed=false`);
}

// Update a file in place (keeps its ID and link) or create it if it is missing.
// With `lookup`, or when a create fails midway, look for a file this plant already
// has before creating another, so a repeated save never leaves duplicates.
async function upsertFile(id, { name, mimeType, folder, role, plantId, blob, lookup = false }) {
  if (id) {
    try {
      return { ...(await driveUpload({ id, name, mimeType, blob })), replaced: false };
    } catch (e) {
      if (e.status !== 404) throw e;
    }
  }
  const update = async (found) => ({ ...(await driveUpload({ id: found.id, name, mimeType, blob })), replaced: Boolean(id) });
  if (lookup) {
    const found = await findPlantFile(role, plantId);
    if (found) return update(found);
  }
  const create = () => driveUpload({ name, mimeType, blob, parents: [folder], appProperties: { nqr: role, plant: plantId } });
  try {
    return { ...(await create()), replaced: Boolean(id) };
  } catch (e) {
    if (!(e.network || e.status === 429 || (e.status >= 500))) throw e;
    await sleep(1500);
    const found = await findPlantFile(role, plantId);
    if (found) return update(found);
    return { ...(await create()), replaced: Boolean(id) };
  }
}

async function makePublic(id) {
  await driveJson(`/files/${id}/permissions?fields=id`, {
    method: 'POST',
    json: { type: 'anyone', role: 'reader', allowFileDiscovery: false },
  });
}

async function trashFile(id) {
  if (!id) return;
  try {
    await driveJson(`/files/${id}?fields=id`, { method: 'PATCH', json: { trashed: true } });
  } catch (e) {
    if (e.status !== 404) throw e;
  }
}

async function ensureFolder(role, name, parent) {
  const q = `appProperties has { key='nqr' and value='${role}' } and mimeType='application/vnd.google-apps.folder' and trashed=false`;
  const found = await driveFind(q);
  if (found) return found.id;
  const meta = { name, mimeType: 'application/vnd.google-apps.folder', appProperties: { nqr: role } };
  if (parent) meta.parents = [parent];
  return (await driveJson('/files?fields=id', { method: 'POST', json: meta })).id;
}

// --------------------------------------------------------------------------
// Catalog (the list of plants), stored as one JSON file in Drive
// --------------------------------------------------------------------------
// Names saved by the first version of the app, before it was set up for Punjab.
const OLD_DEFAULTS = { org_en: 'Forest Department', org_pa: 'ਜੰਗਲਾਤ ਵਿਭਾਗ', nursery_pa: 'ਨਰਸਰੀ' };

function normalizeCatalog(c) {
  c = c && typeof c === 'object' ? c : {};
  const st = { ...DEFAULT_SETTINGS, ...(c.settings || {}) };
  for (const [k, v] of Object.entries(OLD_DEFAULTS)) if (st[k] === v) st[k] = DEFAULT_SETTINGS[k];
  return {
    version: 1,
    settings: st,
    nextNumber: Number(c.nextNumber) > 0 ? Number(c.nextNumber) : 1,
    plants: c.plants && typeof c.plants === 'object' ? c.plants : {},
    updatedAt: c.updatedAt || null,
  };
}

async function fetchCatalog() {
  const r = await gfetch(`${DRIVE}/files/${S.catalogId}?alt=media`);
  return normalizeCatalog(await r.json());
}

// Re-read, change and write back, so two phones editing at once do not overwrite each other.
async function mutateCatalog(change) {
  const latest = await fetchCatalog();
  change(latest);
  latest.updatedAt = nowIso();
  await driveUpload({
    id: S.catalogId,
    mimeType: 'application/json',
    blob: new Blob([JSON.stringify(latest, null, 1)], { type: 'application/json' }),
  });
  S.catalog = latest;
  saveOfflineCopy();
  renderBrand();
}

async function setupDrive() {
  const root = await ensureFolder('root', ROOT_NAME);
  const [pdfs, signs, photos] = await Promise.all([
    ensureFolder('pdfs', 'Plant PDFs (public via QR)', root),
    ensureFolder('signs', 'Signboards (for printing)', root),
    ensureFolder('photos', 'Photos', root),
  ]);
  S.folders = { root, pdfs, signs, photos };

  const cat = await driveFind("appProperties has { key='nqr' and value='catalog' } and trashed=false");
  if (cat) {
    S.catalogId = cat.id;
    S.catalog = await fetchCatalog();
  } else {
    S.catalog = normalizeCatalog({});
    const r = await driveUpload({
      name: 'nursery-catalog.json',
      mimeType: 'application/json',
      parents: [root],
      appProperties: { nqr: 'catalog' },
      blob: new Blob([JSON.stringify(S.catalog, null, 1)], { type: 'application/json' }),
    });
    S.catalogId = r.id;
  }
}

// --------------------------------------------------------------------------
// Server calls (PDF generation)
// --------------------------------------------------------------------------
async function apiPdf(path, payload) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 120000);
  let r;
  try {
    r = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${S.token}` },
      body: JSON.stringify(payload),
      signal: ctl.signal,
    });
  } catch (netErr) {
    const e = new Error('The connection dropped while making the PDF.');
    e.network = true;
    e.detail = String(netErr);
    throw e;
  } finally {
    clearTimeout(timer);
  }
  if (!r.ok) {
    let msg = '';
    try {
      const j = await r.json();
      msg = Array.isArray(j.detail)
        ? j.detail.map((d) => `${(d.loc || []).slice(-1)[0]}: ${d.msg}`).join('; ')
        : (j.detail || '');
    } catch { /* not JSON */ }
    if (r.status === 401) throw new AuthError(msg || 'Please sign in again.');
    if (r.status === 413) msg = msg || 'The photo is too large. Please choose a smaller one.';
    throw new Error(msg || `Server error (${r.status})`);
  }
  return r.blob();
}

// Make the PDF + signboard for one plant and put them in Drive.
// Files are updated in place, so the QR link never changes.
async function buildAndUpload(rec, { photoBlob, photoChanged, step = () => {}, lookup = false }) {
  const st = settings();
  const size = currentSize();
  const template = currentTemplate();
  const notes = [];
  const base = fileBase(rec);

  const photo = photoBlob ? await blobToDataUrl(photoBlob) : null;
  const pdfBlob = await apiPdf('/api/plant-pdf', { plant: pickPlant(rec), settings: pickSettings(st), photo });
  step();

  if (photoBlob && (photoChanged || !rec.photoId)) {
    const ph = await upsertFile(rec.photoId, {
      name: `${base}.jpg`, mimeType: 'image/jpeg', folder: S.folders.photos, role: 'photo', plantId: rec.id, blob: photoBlob, lookup,
    });
    rec.photoId = ph.id;
  }
  if (photoBlob && (photoChanged || !rec.thumbId)) {
    try {
      const thumb = await makeThumb(photoBlob);
      const th = await upsertFile(rec.thumbId, {
        name: `${base} (small).jpg`, mimeType: 'image/jpeg', folder: S.folders.photos, role: 'thumb', plantId: rec.id, blob: thumb, lookup,
      });
      if (th.id !== rec.thumbId) S.thumbs.delete(rec.thumbId);
      rec.thumbId = th.id;
      if (S.thumbs.has(th.id)) URL.revokeObjectURL(S.thumbs.get(th.id));
      S.thumbs.set(th.id, URL.createObjectURL(thumb));
      keepThumb(th.id, thumb);
    } catch (e) {
      if (e instanceof AuthError) throw e;
    }
  }
  const pdf = await upsertFile(rec.pdfId, {
    name: `${base}.pdf`, mimeType: 'application/pdf', folder: S.folders.pdfs, role: 'pdf', plantId: rec.id, blob: pdfBlob, lookup,
  });
  if (pdf.replaced) {
    notes.push('The old PDF had been deleted from Drive, so a new one was made with a new link. Print a new signboard for this plant.');
  }
  rec.pdfId = pdf.id;
  rec.url = pdfUrl(pdf.id);
  try {
    await makePublic(pdf.id);
  } catch (e) {
    notes.push(`The PDF could not be made public (${e.message}), so visitors can't open it. If this is an office Google account, its administrator may block link sharing.`);
  }
  step();

  const signBlob = await apiPdf('/api/signboards', {
    plants: [{ ...pickPlant(rec, false), url: rec.url }], settings: pickSettings(st), size, template,
  });
  const sign = await upsertFile(rec.signId, {
    name: `${base} - signboard.pdf`, mimeType: 'application/pdf', folder: S.folders.signs, role: 'sign', plantId: rec.id, blob: signBlob, lookup,
  });
  rec.signId = sign.id;
  rec.signSize = size;
  rec.signTemplate = template;
  rec.layout = LAYOUT_VERSION;
  step();

  return { rec, signBlob, notes };
}

// --------------------------------------------------------------------------
// Progress overlay
// --------------------------------------------------------------------------
function progress(labels, title = 'Saving…') {
  $('#progress-title').textContent = title;
  $('#steps').innerHTML = labels.map((l) => `<li>${esc(l)}</li>`).join('');
  $('#progress-error').hidden = true;
  $('#progress-back').hidden = true;
  $('#progress-keep').hidden = false;
  $('#progress-spinner').classList.remove('stopped');
  $('#progress').hidden = false;
  document.body.classList.add('no-scroll');
  const lis = [...$('#steps').children];
  let i = 0;
  lis[0]?.classList.add('active');
  return {
    next() {
      if (lis[i]) { lis[i].classList.remove('active'); lis[i].classList.add('ok'); }
      i += 1;
      lis[i]?.classList.add('active');
    },
    label(text) { if (lis[i]) lis[i].textContent = text; },
    current() { return lis[i]?.textContent || ''; },
    done() {
      $('#progress').hidden = true;
      syncScrollLock();
    },
    fail(err, backLabel = 'Back to the form') {
      if (lis[i]) { lis[i].classList.remove('active'); lis[i].classList.add('bad'); }
      $('#progress-title').textContent = 'That didn’t work';
      $('#progress-spinner').classList.add('stopped');
      $('#progress-error').textContent = err?.message || String(err);
      $('#progress-error').hidden = false;
      $('#progress-keep').hidden = true;
      const back = $('#progress-back');
      back.textContent = backLabel;
      back.hidden = false;
      back.onclick = () => { this.done(); };
      back.focus();
    },
  };
}

// --------------------------------------------------------------------------
// Signboard preview (HTML version of the printed board)
// --------------------------------------------------------------------------
function boardHtml(p, { qr = '', placeholder = false, template = null, st = settings() } = {}) {
  const tpl = template || currentTemplate();
  const t = TYPE_MAP[p.type];
  const meta = [p.family, t ? `${t[1]} ${t[2]}` : ''].filter(Boolean);
  const head1 = [st.org_pa, st.nursery_pa].filter(Boolean).join(' · ');
  const head2 = [st.org_en, st.nursery_en].filter(Boolean).join(' · ');
  const ph = (v, fallback) => (v ? esc(v) : `<span class="board-placeholder">${fallback}</span>`);
  const uses = plantUses(p);
  const rows = [
    p.family ? ['Family / ਪਰਿਵਾਰ', p.family] : null,
    t ? ['Type / ਕਿਸਮ', `${t[1]} · ${t[2]}`] : null,
    uses.length ? ['Used as / ਵਰਤੋਂ', uses.map((u) => `${USE_MAP[u][1]} ${USE_MAP[u][2]}`).join(', ')] : null,
  ].filter(Boolean);
  return `<div class="board-in tpl-${tpl}">
    <div class="board-head">
      ${head1 ? `<span class="board-org-pa" lang="pa">${esc(head1)}</span>` : ''}
      ${head2 ? `<span class="board-org-en">${esc(head2)}</span>` : ''}
    </div>
    <div class="board-names">
      <div class="board-main">
        ${uses.length ? `<div class="board-uses">${uses.map((u) => `<span class="use-${u}"><span lang="pa">${USE_MAP[u][2]}</span> · ${USE_MAP[u][1]}</span>`).join('')}</div>` : ''}
        <div class="board-pa" lang="pa">${placeholder ? ph(p.name_pa, 'ਪੰਜਾਬੀ ਨਾਮ') : esc(p.name_pa)}</div>
        <div class="board-en">${placeholder ? ph(p.name_en, 'English name') : esc(p.name_en)}</div>
        ${p.scientific || placeholder ? `<div class="board-sci">${placeholder ? ph(p.scientific, 'Scientific name') : esc(p.scientific)}</div>` : ''}
        ${meta.length ? `<div class="board-rule"></div><div class="board-meta">${esc(meta.join(' · '))}</div>` : ''}
      </div>
      ${rows.length ? `<div class="board-rows">${rows.map(([k, v]) => `<div><span>${esc(k)}</span>${esc(v)}</div>`).join('')}</div>` : ''}
    </div>
    <div class="board-qr">
      <div class="qr-box">${qr ? `<img src="${esc(qr)}" alt="">` : '<div class="qr-placeholder">The QR code is made when you save</div>'}</div>
      <div class="board-scan-pa" lang="pa">ਹੋਰ ਜਾਣਕਾਰੀ ਲਈ ਸਕੈਨ ਕਰੋ</div>
      <div class="board-scan-en">Scan for more information</div>
    </div>
  </div>`;
}

// Shrink long names so they fit the board, like the printed version does:
// keep the Punjabi name on one line where possible, then make sure everything fits.
function fitBoard(board) {
  const names = board.querySelector('.board-names');
  if (!names || !names.clientHeight) return;
  const pa = board.querySelector('.board-pa');
  const en = board.querySelector('.board-en');
  pa.style.fontSize = '';
  en.style.fontSize = '';
  const cq = board.clientWidth / 100;
  if (!cq) return;
  let paSize = parseFloat(getComputedStyle(pa).fontSize) / cq;
  let enSize = parseFloat(getComputedStyle(en).fontSize) / cq;
  const paMin = paSize * 0.68;
  const enMin = enSize * 0.75;
  const oneLine = (el) => el.scrollHeight <= parseFloat(getComputedStyle(el).fontSize) * 1.6;
  while (!oneLine(pa) && paSize > paMin) { paSize -= 0.5; pa.style.fontSize = `${paSize}cqw`; }
  while (!oneLine(en) && enSize > enMin) { enSize -= 0.25; en.style.fontSize = `${enSize}cqw`; }
  let guard = 0;
  while (names.scrollHeight > names.clientHeight + 1 && guard < 40) {
    if (paSize > 5) paSize -= 0.5; else if (enSize > 3.4) enSize -= 0.25; else break;
    pa.style.fontSize = `${paSize}cqw`;
    en.style.fontSize = `${enSize}cqw`;
    guard += 1;
  }
}

function renderBoard(el, p, opts) {
  el.innerHTML = boardHtml(p, opts);
  requestAnimationFrame(() => fitBoard(el));
}

// --------------------------------------------------------------------------
// Brand + plant register
// --------------------------------------------------------------------------
function renderBrand() {
  const st = settings();
  $('#brand-title').textContent = st.org_en || 'Punjab Forest Department';
  $('#brand-sub').textContent = st.org_pa || 'ਪੰਜਾਬ ਜੰਗਲਾਤ ਵਿਭਾਗ';
  const nursery = [st.nursery_en, st.nursery_pa].filter(Boolean);
  $('#register-nursery').innerHTML = nursery.length
    ? `${esc(st.nursery_en || '')}${st.nursery_pa ? ` <span lang="pa">${esc(st.nursery_pa)}</span>` : ''}`
    : '';
  // Remind only while the placeholder name is still set; a blank name is a choice (boards shared between nurseries).
  $('#name-nudge').hidden = !S.catalog || st.nursery_en !== DEFAULT_SETTINGS.nursery_en;
}

function plantsSorted() {
  const n = (p) => (p.number == null ? Number.MAX_SAFE_INTEGER : p.number);
  return allPlants().sort((a, b) => n(a) - n(b) || String(a.createdAt).localeCompare(String(b.createdAt)));
}

function plantsForList() {
  const list = plantsSorted();
  if (S.sort === 'new') list.reverse();
  if (S.sort === 'az') list.sort((a, b) => (a.name_en || '').localeCompare(b.name_en || '', 'en', { sensitivity: 'base' }));
  return list;
}

function matchesSearch(p, q) {
  if (!q) return true;
  const uses = plantUses(p).flatMap((u) => USE_MAP[u].slice(1));
  return [p.name_en, p.name_pa, p.scientific, p.family, ...uses].some((v) => String(v || '').toLowerCase().includes(q));
}

function filteredPlants() {
  const q = $('#search').value.trim().toLowerCase();
  const ok = (p) => {
    if (S.filter === 'all') return true;
    if (S.filter.startsWith('use:')) return plantUses(p).includes(S.filter.slice(4));
    return (p.type || 'none') === S.filter;
  };
  return plantsForList().filter((p) => matchesSearch(p, q) && ok(p));
}

function renderFilters() {
  const all = plantsSorted();
  const counts = {};
  for (const p of all) {
    counts[p.type || 'none'] = (counts[p.type || 'none'] || 0) + 1;
    for (const u of plantUses(p)) counts[`use:${u}`] = (counts[`use:${u}`] || 0) + 1;
  }
  if (S.filter !== 'all' && !counts[S.filter]) S.filter = 'all';
  const chips = [['all', 'All', '', all.length]];
  for (const [key, en, pa] of TYPES) if (counts[key]) chips.push([key, en, pa, counts[key]]);
  if (counts.none) chips.push(['none', 'No type', '', counts.none]);
  for (const [key, en, pa] of USES) if (counts[`use:${key}`]) chips.push([`use:${key}`, en, pa, counts[`use:${key}`]]);
  $('#filters').hidden = all.length < 2 || chips.length < 3;
  $('#filters').innerHTML = chips.map(([key, en, pa, n]) => `
    <button type="button" class="filter${key.startsWith('use:') ? ` filter-use use-${key.slice(4)}` : ''}" data-filter="${key}" aria-pressed="${S.filter === key}">
      ${esc(en)}${pa ? ` <span lang="pa">${esc(pa)}</span>` : ''} <span class="n">${n}</span>
    </button>`).join('');
}

function renderList() {
  if (!S.catalog) return;
  renderBrand();
  renderFilters();
  const all = plantsSorted();
  const items = filteredPlants();
  const q = $('#search').value.trim();
  $('#register-title').textContent = 'Plant register';
  $('#count').textContent = items.length === all.length
    ? `${all.length} plant${all.length === 1 ? '' : 's'}`
    : `${items.length} of ${all.length} plants`;
  $('#list-bar').hidden = all.length === 0;
  $('#sort').value = S.sort;
  $('#btn-print').textContent = items.length && items.length !== all.length
    ? `Print ${items.length} signboard${items.length === 1 ? '' : 's'}`
    : 'Print signboards';
  $('#btn-print').disabled = items.length === 0;
  $('#btn-csv').disabled = all.length === 0;
  $('#empty').hidden = all.length !== 0;
  $('#search').closest('.search').hidden = all.length === 0;
  $('#no-results').hidden = !(all.length && !items.length);
  $('#no-results').textContent = q ? `No plants match “${q}”.` : 'No plants of this type.';

  const list = $('#plant-list');
  list.classList.toggle('selecting', S.selecting);
  list.innerHTML = items.map((p) => `
    <li class="tag-item${p.id === S.justSavedId ? ' just-saved' : ''}${S.selected.has(p.id) ? ' is-selected' : ''}">
      <button type="button" class="tag" data-id="${esc(p.id)}"${S.selecting ? ` aria-pressed="${S.selected.has(p.id)}"` : ''}>
        <span class="tag-stub" aria-hidden="true">
          <svg class="tag-leaf" viewBox="0 0 24 24"><path d="M12 21V11"/><path d="M12 13c0-5 3.5-8 8.5-8-.6 5.3-4 8-8.5 8Z"/><path d="M12 16.5c0-4-2.8-6.5-7-6.5.6 4.5 3.4 6.5 7 6.5Z"/></svg>
          <svg class="tag-tick" viewBox="0 0 24 24"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>
        </span>
        <span class="tag-photo">${p._pending && pendingPhotoUrl(p.id)
          ? `<img alt="" class="ready" src="${pendingPhotoUrl(p.id)}">`
          : (p.thumbId || p.photoId ? `<img alt="" data-file="${esc(p.thumbId || p.photoId)}">` : '')}</span>
        <span class="tag-names">
          ${p.name_pa ? `<span class="tag-pa" lang="pa">${esc(p.name_pa)}</span>` : ''}
          <span class="tag-en">${esc(p.name_en)}</span>
          ${p.scientific ? `<span class="tag-sci">${esc(p.scientific)}</span>` : ''}
          ${p._pending ? '<span class="tag-wait">Waiting to upload</span>' : ''}
        </span>
      </button>
    </li>`).join('');
  S.justSavedId = null;
  attachThumbs(list);

  // Plants whose PDF and signboard still carry the old printed number.
  const up = uploadedOnly(all);
  const old = up.filter((p) => (p.layout || 1) < LAYOUT_VERSION);
  const stale = up.filter((p) => (p.layout || 1) >= LAYOUT_VERSION && signIsStale(p));
  $('#layout-nudge').hidden = (!old.length && !stale.length) || S.selecting || !online();
  if (old.length) {
    $('#layout-nudge-text').textContent = old.length === 1
      ? '1 plant still has the old number printed on its PDF and signboard.'
      : `${old.length} plants still have the old numbers printed on their PDFs and signboards.`;
  } else if (stale.length) {
    $('#layout-nudge-text').textContent = stale.length === 1
      ? '1 signboard in Drive is still in the old design or size.'
      : `${stale.length} signboards in Drive are still in the old design or size.`;
  }
  $('#btn-select').disabled = all.length === 0;
  renderSelectBar();
  renderOutboxBar();
}

// Thumbnails load from Drive as they scroll into view, four at a time.
const thumbQueue = [];
let thumbActive = 0;
const thumbObserver = 'IntersectionObserver' in window
  ? new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (e.isIntersecting) { thumbObserver.unobserve(e.target); queueThumb(e.target); }
    }
  }, { rootMargin: '300px' })
  : null;

function attachThumbs(root) {
  root.querySelectorAll('img[data-file]').forEach((img) => {
    const id = img.dataset.file;
    if (S.thumbs.has(id)) { img.src = S.thumbs.get(id); img.classList.add('ready'); return; }
    if (thumbObserver) thumbObserver.observe(img); else queueThumb(img);
  });
}

function queueThumb(img) { thumbQueue.push(img); pumpThumbs(); }

function pumpThumbs() {
  while (thumbActive < 4 && thumbQueue.length) {
    const img = thumbQueue.shift();
    thumbActive += 1;
    blobUrl(img.dataset.file, S.thumbs)
      .then((url) => { if (url && img.isConnected) { img.src = url; img.classList.add('ready'); } })
      .finally(() => { thumbActive -= 1; pumpThumbs(); });
  }
}

// Small photos are kept on the phone (Cache Storage) so the list has pictures without signal.
const THUMB_CACHE = 'nqr-thumbs';
const thumbKey = (id) => `/__nqr-thumb/${id}`;
async function keepThumb(id, blob) {
  if (!('caches' in window) || !id || !blob) return;
  try { await (await caches.open(THUMB_CACHE)).put(thumbKey(id), new Response(blob, { headers: { 'Content-Type': blob.type || 'image/jpeg' } })); } catch { /* storage full */ }
}

// While there is good signal, quietly save the small photos the list has not shown yet.
async function keepAllThumbs() {
  if (S.keepingThumbs || !('caches' in window) || !S.catalog) return;
  const net = navigator.connection;
  if (net && (net.saveData || /(^|-)2g$/.test(net.effectiveType || ''))) return;
  S.keepingThumbs = true;
  try {
    const cache = await caches.open(THUMB_CACHE);
    for (const p of uploadedOnly(plantsSorted())) {
      if (!online() || !tokenFresh() || document.visibilityState === 'hidden') break; // picked up again on return
      if (!p.thumbId) continue;
      if (await cache.match(thumbKey(p.thumbId))) continue;
      try {
        await keepThumb(p.thumbId, await driveBlob(p.thumbId));
      } catch (e) {
        if (e instanceof AuthError || isNetworkError(e)) break;
      }
      await sleep(150);
    }
  } catch { /* best effort */ } finally {
    S.keepingThumbs = false;
  }
}

async function blobUrl(id, cache) {
  if (!id) return null;
  if (cache.has(id)) return cache.get(id);
  const keep = cache === S.thumbs && 'caches' in window;
  const key = thumbKey(id);
  if (keep) {
    try {
      const hit = await (await caches.open(THUMB_CACHE)).match(key);
      if (hit) {
        const url = URL.createObjectURL(await hit.blob());
        cache.set(id, url);
        return url;
      }
    } catch { /* no cache storage */ }
  }
  if (!S.token || Date.now() > S.tokenExp || !online()) return null;
  try {
    const blob = await driveBlob(id);
    if (keep) await keepThumb(id, blob);
    const url = URL.createObjectURL(blob);
    cache.set(id, url);
    return url;
  } catch {
    return null;
  }
}

async function downloadSignboard(tokenP, rec) {
  try {
    await tokenP;
    if (S.lastSign && S.lastSign.id === rec.id) {
      downloadBlob(S.lastSign.blob, S.lastSign.name);
      return;
    }
    toast('Getting the signboard…', 0);
    let blob;
    const fresh = () => apiPdf('/api/signboards', {
      plants: [{ ...pickPlant(rec, false), url: plantUrl(rec) }],
      settings: pickSettings(settings()),
      size: currentSize(),
      template: currentTemplate(),
    });
    if (signIsStale(rec) || !rec.signId) {
      blob = await fresh();
    } else {
      try {
        blob = await driveBlob(rec.signId);
      } catch (e) {
        if (e.status !== 404) throw e;
        blob = await fresh();
      }
    }
    downloadBlob(blob, `${fileBase(rec)} - signboard.pdf`);
    toast('Signboard downloaded.');
  } catch (e) {
    reportError('download signboard', e, { plant: rec.id });
    toast(e.message, 7000);
  }
}

async function printSignboards(tokenP, all) {
  const items = uploadedOnly(all);
  const waiting = all.length - items.length;
  if (!items.length) {
    toast(waiting ? 'These plants are still waiting to upload. Their signboards can be printed once they have uploaded.' : 'There are no signboards to print.', 6000);
    return;
  }
  if (waiting) toast(`${waiting} plant${waiting === 1 ? ' is' : 's are'} still waiting to upload and left out.`, 6000);
  try {
    await tokenP;
    const size = currentSize();
    const template = currentTemplate();
    for (let i = 0; i < items.length; i += MAX_BOARDS_PER_FILE) {
      const chunk = items.slice(i, i + MAX_BOARDS_PER_FILE);
      toast(`Making ${chunk.length} signboard${chunk.length === 1 ? '' : 's'}…`, 0);
      const blob = await apiPdf('/api/signboards', {
        plants: chunk.map((p) => ({ ...pickPlant(p, false), url: plantUrl(p) })),
        settings: pickSettings(settings()),
        size,
        template,
      });
      const part = items.length > MAX_BOARDS_PER_FILE ? ` (part ${Math.floor(i / MAX_BOARDS_PER_FILE) + 1})` : '';
      downloadBlob(blob, `Signboards ${size} - ${chunk.length} plant${chunk.length === 1 ? '' : 's'}${part}.pdf`);
    }
    toast(`Downloaded. Each page is one ${size} signboard at actual size.`, 6000);
  } catch (e) {
    reportError('print signboards', e, { count: items.length });
    toast(e.message, 7000);
  }
}

function exportCsv() {
  const cols = [
    ['Punjabi name', (p) => p.name_pa], ['English name', (p) => p.name_en],
    ['Scientific name', (p) => p.scientific], ['Family', (p) => p.family], ['Type', (p) => TYPE_MAP[p.type]?.[1] || ''],
    ['Used as', (p) => plantUses(p).map((u) => USE_MAP[u][1]).join(', ')],
    ['Punjabi description', (p) => p.desc_pa], ['English description', (p) => p.desc_en],
    ['Photo credit', (p) => p.photo_credit],
    ['Plant PDF link (QR)', plantUrl],
    ['Signboard file', (p) => (p.signId ? pdfUrl(p.signId) : '')],
    ['Added on', (p) => (p.createdAt || '').slice(0, 10)],
    ['Last updated', (p) => (p.updatedAt || '').slice(0, 10)],
  ];
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [cols.map((c) => cell(c[0])).join(',')];
  for (const p of plantsSorted()) lines.push(cols.map((c) => cell(c[1](p))).join(','));
  // BOM so Excel shows Punjabi correctly
  downloadBlob(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }), 'Nursery plants.csv');
}

// --------------------------------------------------------------------------
// Plant detail sheet
// --------------------------------------------------------------------------
function openSheet(id, { saved = false, notes = [] } = {}) {
  const p = getPlant(id);
  if (!p) return;
  $('#sheet').classList.toggle('is-pending', Boolean(p._pending));
  $('#sheet-pending').hidden = !p._pending;
  S.sheetId = id;
  const url = plantUrl(p);
  $('#sheet-saved').hidden = !saved;
  $('#sheet-title').textContent = p.name_pa || p.name_en;
  $('#sheet-en').textContent = p.name_pa ? p.name_en : '';
  $('#sheet-en').hidden = !p.name_pa;
  $('#sheet-sci').textContent = p.scientific || '';
  $('#sheet-sci').hidden = !p.scientific;
  const t = TYPE_MAP[p.type];
  $('#sheet-chips').innerHTML = [
    p.family ? `<span class="chip">${esc(p.family)}</span>` : '',
    t ? `<span class="chip">${esc(t[1])} <span lang="pa">${esc(t[2])}</span></span>` : '',
    ...plantUses(p).map((u) => `<span class="chip chip-use use-${u}">${esc(USE_MAP[u][1])} <span lang="pa">${esc(USE_MAP[u][2])}</span></span>`),
  ].join('');
  $('#sheet-qr').src = url ? qrSrc(url) : '';
  $('#sheet-pdf').href = url || '#';
  $('#sheet-notes').innerHTML = notes.map((n) => `<li>${esc(n)}</li>`).join('');

  const box = $('#sheet-photo');
  const img = $('#sheet-img');
  img.removeAttribute('src');
  box.classList.toggle('no-photo', !(p.photoId || p.thumbId));
  if (p._pending && pendingPhotoUrl(id)) {
    box.classList.remove('no-photo');
    img.src = pendingPhotoUrl(id);
  } else if (p.thumbId && S.thumbs.has(p.thumbId)) img.src = S.thumbs.get(p.thumbId);
  if (p.photoId && !(p._pending && pendingPhotoUrl(id))) {
    blobUrl(p.photoId, S.photos).then((u) => { if (u && S.sheetId === id) img.src = u; });
  }

  const sheet = $('#sheet');
  sheet.hidden = false;
  document.body.classList.add('no-scroll');
  requestAnimationFrame(() => requestAnimationFrame(() => sheet.classList.add('open')));
  if (!saved) pushNav();
  setTimeout(() => $('.sheet-close').focus({ preventScroll: true }), 50);
}

function hideSheet() {
  const sheet = $('#sheet');
  sheet.classList.remove('open');
  S.sheetId = null;
  document.body.classList.toggle('no-scroll', !$('#progress').hidden || !$('#confirm').hidden);
  if (S.pendingStamp && S.view === 'list') {
    S.justSavedId = S.pendingStamp;
    S.pendingStamp = null;
    renderList();
    const el = document.querySelector('.tag-item.just-saved');
    if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
  setTimeout(() => { if (!sheet.classList.contains('open')) sheet.hidden = true; }, 260);
}

function closeSheet() {
  if (!popNav()) hideSheet();
}

async function shareLink(p) {
  const url = plantUrl(p);
  const title = [p.name_pa, p.name_en].filter(Boolean).join(' / ');
  try {
    if (navigator.share) {
      await navigator.share({ title, text: `${title}: plant information`, url });
      return;
    }
    await navigator.clipboard.writeText(url);
    toast('Link copied.');
  } catch (e) {
    if (e?.name !== 'AbortError') toast(url, 9000);
  }
}

// --------------------------------------------------------------------------
// Add / edit form
// --------------------------------------------------------------------------
function renderUseChips() {
  $('#use-chips').innerHTML = USES.map(([key, en, pa]) => `
    <label class="type-chip use-chip use-${key}">
      <input type="checkbox" name="uses" value="${key}">
      <span>${esc(en)} <i lang="pa">${esc(pa)}</i></span>
    </label>`).join('');
}

function setUses(form, uses) {
  const want = new Set(uses || []);
  form.querySelectorAll('input[name="uses"]').forEach((i) => { i.checked = want.has(i.value); });
}

function setPhotoCredit(credit) {
  const form = $('#plant-form');
  form.elements.photo_credit.value = credit || '';
  $('#photo-credit').hidden = !credit;
  $('#photo-credit').textContent = credit ? `Photo: ${credit}. Taking your own photo replaces it.` : '';
}

function renderTypeChips() {
  $('#type-chips').innerHTML = [['', 'Not set', '']].concat(TYPES).map(([key, en, pa]) => `
    <label class="type-chip">
      <input type="radio" name="type" value="${key}">
      <span>${esc(en)}${pa ? ` <i lang="pa">${esc(pa)}</i>` : ''}</span>
    </label>`).join('');
}

function setPhotoPreview(blob) {
  const img = $('#photo-preview');
  if (img.dataset.url) { URL.revokeObjectURL(img.dataset.url); delete img.dataset.url; }
  const box = $('#photo');
  if (!blob) {
    img.hidden = true;
    img.removeAttribute('src');
    box.classList.remove('has-photo');
    $('#photo-empty').hidden = false;
    $('.photo-empty-text').textContent = 'Take a photo of the plant';
    return;
  }
  const url = URL.createObjectURL(blob);
  img.dataset.url = url;
  img.src = url;
  img.hidden = false;
  box.classList.add('has-photo');
  $('#photo-empty').hidden = true;
}

function readForm() {
  const form = $('#plant-form');
  const data = {};
  for (const f of PLANT_FIELDS) data[f] = (form.elements[f].value || '').trim();
  data.uses = [...form.querySelectorAll('input[name="uses"]:checked')].map((i) => i.value);
  data.photo_credit = form.elements.photo_credit.value.trim();
  return data;
}

function updatePreview() {
  if (S.dirty) scheduleFormDraft();
  const data = readForm();
  const qr = S.editing ? plantUrl(S.editing) : '';
  renderBoard($('#preview-board'), data, { qr: qr ? qrSrc(qr) : '', placeholder: true });
}

function formIsEmpty() {
  const d = readForm();
  return !d.name_pa && !d.name_en && !d.scientific && !d.desc_pa && !d.desc_en;
}

function openForm(rec, { noPush = false } = {}) {
  S.editing = rec || null;
  S.draft = null;
  S.photo = null;
  S.photoDataUrl = null;
  S.photoLoading = null;
  S.warnedNoPhoto = false;
  S.dirty = false;
  const form = $('#plant-form');
  form.reset();
  for (const f of PLANT_FIELDS) {
    if (f === 'type') continue;
    form.elements[f].value = rec ? rec[f] || '' : '';
  }
  const typeInput = form.querySelector(`input[name="type"][value="${rec?.type || ''}"]`);
  if (typeInput) typeInput.checked = true;
  setUses(form, plantUses(rec));
  setPhotoCredit(rec?.photo_credit || '');
  $('#form-title').textContent = rec ? 'Edit plant' : 'New plant';
  $('#danger').hidden = !rec;
  $('#btn-example').hidden = Boolean(rec);
  $('#btn-save').textContent = !online() ? 'Save on this phone' : (rec ? 'Save changes' : 'Save and make PDF');
  $('#form-warning').hidden = true;
  setPhotoPreview(null);

  const waiting = rec ? S.pending.get(rec.id) : null;
  if (waiting?.photoBlob) {
    // Still on this phone: use its own photo, and keep it marked as new if it was.
    S.photo = { blob: waiting.photoBlob, changed: Boolean(waiting.photoChanged) };
    setPhotoPreview(waiting.photoBlob);
  } else if (rec?.photoId) {
    $('.photo-empty-text').textContent = online() ? 'Loading photo…' : 'The photo is in Drive and shows when there is signal.';
    const id = rec.photoId;
    S.photoLoading = driveBlob(id)
      .then((blob) => {
        if (S.editing?.photoId === id && !S.photo) {
          S.photo = { blob, changed: false };
          setPhotoPreview(blob);
        }
      })
      .catch(() => { if (!S.photo) $('.photo-empty-text').textContent = 'Photo not found in Drive. Take a new one.'; })
      .finally(() => { S.photoLoading = null; });
  }
  if (!noPush) pushNav();
  show('form');
  updatePreview();
}

// --------------------------------------------------------------------------
// What you type in the form is kept on this device until you save or discard
// it, so a page reload (common on phones after using the camera or switching
// to ChatGPT) doesn't lose it.
// --------------------------------------------------------------------------
const DRAFT_KEY = 'nqr-form-draft';
const DRAFT_MAX_AGE = 12 * 60 * 60 * 1000;
let draftTimer = 0;

function scheduleFormDraft() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(saveFormDraft, 400);
}

function saveFormDraft() {
  clearTimeout(draftTimer);
  if (S.view !== 'form' || !S.dirty) return;
  const fields = readForm();
  fields.ai_answer = $('#ai-answer').value;
  const draft = {
    at: Date.now(),
    editingId: S.editing?.id || null,
    saving: S.draft ? { id: S.draft.id, number: S.draft.number, rec: S.draft.rec } : null,
    fields,
    photo: S.photo?.changed ? S.photoDataUrl || null : null,
    hadPhoto: Boolean(S.photo?.changed),
  };
  const write = (d) => localStorage.setItem(DRAFT_KEY, JSON.stringify(d));
  try {
    write(draft);
  } catch {
    try { write({ ...draft, photo: null }); } catch { /* storage full or private mode */ }
  }
}

function clearFormDraft() {
  clearTimeout(draftTimer);
  try { localStorage.removeItem(DRAFT_KEY); } catch { /* ignore */ }
}

async function restoreFormDraft() {
  let d = null;
  try { d = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null'); } catch { d = null; }
  if (!d) return;
  if (!d.fields || Date.now() - (d.at || 0) > DRAFT_MAX_AGE) { clearFormDraft(); return; }
  const rec = d.editingId ? getPlant(d.editingId) : null;
  if (d.editingId && !rec) { clearFormDraft(); return; }
  if (!rec && d.saving && getPlant(d.saving.id)) { clearFormDraft(); return; } // that save did finish
  openForm(rec);
  const form = $('#plant-form');
  for (const f of PLANT_FIELDS) {
    if (f === 'type') continue;
    form.elements[f].value = d.fields[f] || '';
  }
  const typeInput = form.querySelector(`input[name="type"][value="${d.fields.type || ''}"]`);
  if (typeInput) typeInput.checked = true;
  setUses(form, d.fields.uses);
  setPhotoCredit(d.fields.photo_credit || '');
  $('#ai-answer').value = d.fields.ai_answer || '';
  if (d.saving) S.draft = d.saving;
  if (d.photo) {
    try {
      const blob = await (await fetch(d.photo)).blob();
      S.photo = { blob, changed: true };
      S.photoDataUrl = d.photo;
      setPhotoPreview(blob);
    } catch { /* photo could not be restored; the rest still is */ }
  }
  S.dirty = true;
  updatePreview();
  toast(d.hadPhoto && !S.photo
    ? 'Brought back what you were typing before the page reloaded. Take the photo again.'
    : 'Brought back what you were typing before the page reloaded.', 7000);
}

function leaveForm() {
  if (S.dirty && !window.confirm('Discard the changes to this plant?')) return;
  S.dirty = false;
  clearFormDraft();
  if (!popNav()) showList();
}

async function onPhotoChosen(input) {
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  $('#photo-empty').hidden = false;
  $('.photo-empty-text').textContent = 'Preparing photo…';
  try {
    const blob = await compressImage(file);
    S.photo = { blob, changed: true };
    S.photoDataUrl = blob.size < 2_000_000 ? await blobToDataUrl(blob) : null;
    setPhotoCredit('');
    S.dirty = true;
    setPhotoPreview(blob);
    saveFormDraft();
    $('#form-warning').hidden = true;
  } catch (e) {
    setPhotoPreview(S.photo?.blob || null);
    toast(e.message, 6000);
  }
}

function fillExample() {
  const form = $('#plant-form');
  if (!formIsEmpty() && !window.confirm('Replace what you have typed with the example plant?')) return;
  for (const f of PLANT_FIELDS) {
    if (f === 'type') continue;
    form.elements[f].value = EXAMPLE_PLANT[f];
  }
  form.querySelector(`input[name="type"][value="${EXAMPLE_PLANT.type}"]`).checked = true;
  setUses(form, EXAMPLE_PLANT.uses);
  S.dirty = true;
  updatePreview();
  toast('Example filled in. Add any photo, then save.');
}

function onSubmitPlant(ev) {
  ev.preventDefault();
  if (S.busy) return;
  const data = readForm();
  if (!data.name_en) {
    toast('Type the English name first.');
    $('#plant-form').elements.name_en.focus();
    return;
  }
  if (!S.photo && !S.photoLoading && !S.warnedNoPhoto) {
    S.warnedNoPhoto = true;
    $('#form-warning').textContent = 'There is no photo yet. Tap “Save” again to save without one, or take a photo first.';
    $('#form-warning').hidden = false;
    $('#form-warning').scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
  // No signal (or the app was opened without it): keep the plant on the phone.
  if (!online() || !S.tokenClient) {
    queueSave(data);
    return;
  }
  const tokenP = ensureToken(); // must run inside the tap
  savePlant(tokenP, data);
}

// Keep a plant on this phone until there is signal. Its photo is stored with it.
async function queueSave(data, { reason = 'offline' } = {}) {
  const existing = S.editing;
  const before = existing ? S.pending.get(existing.id) : null;
  const base = before ? before.rec : (existing || S.draft?.rec || {});
  const id = existing?.id || S.draft?.id || newId();
  const rec = {
    ...base,
    ...data,
    id,
    number: base.number ?? S.draft?.number ?? null,
    createdAt: base.createdAt || nowIso(),
    updatedAt: nowIso(),
  };
  if (S.photoLoading) { try { await S.photoLoading; } catch { /* keep the old photo */ } }
  const photoChanged = Boolean(S.photo?.changed) || Boolean(before?.photoChanged);
  const photoBlob = S.photo?.changed ? S.photo.blob : (before?.photoBlob || null);
  const entry = {
    id, rec, photoBlob, photoChanged,
    isNew: before ? before.isNew : !existing,
    partial: Boolean(S.draft) || Boolean(before?.partial), // some files may already be in Drive
    email: S.email || '',
    queuedAt: before?.queuedAt || nowIso(),
    lastError: '',
  };
  try {
    await outboxPut(entry);
  } catch {
    toast('This phone could not store the plant (storage is full or blocked). Connect to the internet and tap Save again.', 9000);
    return;
  }
  if (S.pendingUrls.has(id)) { URL.revokeObjectURL(S.pendingUrls.get(id)); S.pendingUrls.delete(id); }
  S.pending.set(id, entry);
  S.dirty = false;
  S.draft = null;
  clearFormDraft();
  S.editing = getPlant(id);
  S.justSavedId = id;
  showList();
  const n = S.pending.size;
  toast(reason === 'dropped'
    ? 'The signal dropped, so the plant is saved on this phone. It will upload when there is signal.'
    : `Saved on this phone. ${n === 1 ? 'It uploads' : `${n} plants upload`} when there is signal.`, 7000);
}

async function savePlant(tokenP, data) {
  S.busy = true;
  const steps = progress(['Checking Google sign-in', 'Making the plant PDF', 'Saving it to Google Drive', 'Making the signboard', 'Updating the plant register'],
    S.editing ? 'Saving changes…' : 'Saving the plant…');
  try {
    await tokenP;
    steps.next();

    const existing = S.editing;
    const retrying = Boolean(S.draft);
    let number = existing?.number ?? S.draft?.number;
    if (number == null) number = (await fetchCatalog()).nextNumber;
    const prev = S.draft?.rec || {};
    const rec = {
      ...(existing || {}),
      photoId: prev.photoId, thumbId: prev.thumbId, pdfId: prev.pdfId, url: prev.url, signId: prev.signId,
      ...(existing ? { photoId: existing.photoId, thumbId: existing.thumbId, pdfId: existing.pdfId, url: existing.url, signId: existing.signId } : {}),
      ...data,
      id: existing?.id || S.draft?.id || newId(),
      number,
      createdAt: existing?.createdAt || prev.createdAt || nowIso(),
      updatedAt: nowIso(),
    };
    if (!existing) {
      for (const k of ['photoId', 'thumbId', 'pdfId', 'url', 'signId']) if (prev[k]) rec[k] = prev[k];
    }
    delete rec._pending;
    const waiting = S.pending.get(rec.id);
    S.draft = { id: rec.id, number, rec };
    saveFormDraft();
    if (S.photoLoading) await S.photoLoading;

    const result = await buildAndUpload(rec, {
      photoBlob: S.photo?.blob || null,
      photoChanged: Boolean(S.photo?.changed),
      step: () => steps.next(),
      lookup: retrying || Boolean(waiting),
    });

    await mutateCatalog((c) => {
      c.plants[result.rec.id] = result.rec;
      c.nextNumber = Math.max(c.nextNumber, number + 1);
    });
    if (waiting) await discardWaiting([result.rec.id]);
    steps.next();
    S.dirty = false;
    S.draft = null;
    clearFormDraft();
    S.editing = result.rec;
    S.lastSign = { id: result.rec.id, blob: result.signBlob, name: `${fileBase(result.rec)} - signboard.pdf` };
    S.pendingStamp = result.rec.id;
    steps.done();
    showList();
    if (navDepth === 0) pushNav();
    openSheet(result.rec.id, { saved: true, notes: result.notes });
  } catch (e) {
    if (isNetworkError(e)) {
      steps.done();
      S.busy = false;
      S.offline = true;
      await queueSave(data, { reason: 'dropped' });
      return;
    }
    reportError(`save: ${steps.current()}`, e, { plant: S.draft?.id || S.editing?.id || '' });
    steps.fail(e);
  } finally {
    S.busy = false;
  }
}

// --------------------------------------------------------------------------
// Uploading the outbox when there is signal again
// --------------------------------------------------------------------------
const tokenFresh = () => Boolean(S.token) && Date.now() < S.tokenExp - 2 * 60 * 1000;

async function syncOutbox() {
  if (S.syncing || !S.pending.size || !S.catalogId) { renderOutboxBar(); return; }
  if (navigator.onLine === false || !tokenFresh()) { renderOutboxBar(); return; }
  const mine = [...S.pending.values()].filter((e) => !e.email || !S.email || e.email === S.email);
  if (!mine.length) { renderOutboxBar(); return; }
  S.syncing = true;
  S.syncNote = '';
  let done = 0;
  const failed = [];
  try {
    S.catalog = await fetchCatalog(); // pick up changes made on other phones meanwhile
    S.offline = false;
    saveOfflineCopy();
    for (const entry of mine) {
      S.syncNote = `Uploading ${done + failed.length + 1} of ${mine.length}: ${entry.rec.name_en}`;
      renderOutboxBar();
      try {
        const rec = { ...entry.rec };
        if (rec.number == null) rec.number = (await fetchCatalog()).nextNumber;
        let photoBlob = entry.photoBlob;
        let photoChanged = entry.photoChanged;
        if (!photoBlob && rec.photoId) {
          // Edited without signal, so its photo never loaded: use the one in Drive.
          try { photoBlob = await driveBlob(rec.photoId); photoChanged = false; } catch (e) { if (e instanceof AuthError || isNetworkError(e)) throw e; }
        }
        const res = await buildAndUpload(rec, { photoBlob, photoChanged, lookup: true });
        await mutateCatalog((c) => {
          c.plants[res.rec.id] = res.rec;
          c.nextNumber = Math.max(c.nextNumber, rec.number + 1);
        });
        await outboxDelete(entry.id);
        S.pending.delete(entry.id);
        if (S.pendingUrls.has(entry.id)) { URL.revokeObjectURL(S.pendingUrls.get(entry.id)); S.pendingUrls.delete(entry.id); }
        done += 1;
        if (S.sheetId === entry.id && !$('#sheet').hidden) openSheet(entry.id, { saved: true });
      } catch (e) {
        if (e instanceof AuthError || isNetworkError(e)) throw e;
        entry.lastError = e.message;
        try { await outboxPut(entry); } catch { /* keep going */ }
        failed.push(`${entry.rec.name_en}: ${e.message}`);
        reportError('upload waiting plant', e, { plant: entry.rec.name_en });
      }
      if (S.view === 'list') renderList();
    }
  } catch (e) {
    if (isNetworkError(e)) S.offline = true;
    else if (!(e instanceof AuthError)) reportError('upload waiting plants', e, { count: done });
  } finally {
    S.syncing = false;
    S.syncNote = '';
    if (S.view === 'list') renderList(); else renderOutboxBar();
  }
  if (done) toast(`${done} plant${done === 1 ? '' : 's'} uploaded: PDF${done === 1 ? '' : 's'}, QR code${done === 1 ? '' : 's'} and signboard${done === 1 ? '' : 's'} are ready.`, 7000);
  if (failed.length) toast(`Could not upload: ${failed.join('; ')}`, 12000);
}

// The bar above the plant list: what is waiting, and what will happen next.
function renderOutboxBar() {
  const bar = $('#outbox-bar');
  if (!bar) return;
  const n = S.pending.size;
  const noSignal = !online();
  const btn = $('#outbox-upload');
  btn.hidden = true;
  let text = '';
  if (S.syncing) {
    text = S.syncNote || 'Uploading plants saved on this phone…';
  } else if (noSignal && n) {
    text = `No signal. ${n} plant${n === 1 ? ' is' : 's are'} saved on this phone and will upload when there is signal.`;
  } else if (noSignal) {
    text = 'No signal. You can still add plants: they are kept on this phone and upload later.';
  } else if (n) {
    const err = [...S.pending.values()].find((e) => e.lastError);
    text = err
      ? `${n} plant${n === 1 ? ' is' : 's are'} waiting to upload. Last try: ${err.lastError}`
      : `${n} plant${n === 1 ? ' is' : 's are'} waiting to upload.`;
    btn.hidden = false;
    btn.textContent = n === 1 ? 'Upload it now' : `Upload ${n} now`;
  }
  if (noSignal && !S.syncing && navigator.onLine !== false) {
    // The phone shows a connection but Google could not be reached: let them try again.
    btn.hidden = false;
    btn.textContent = 'Try again';
  }
  bar.hidden = !text;
  bar.classList.toggle('is-offline', noSignal);
  bar.classList.toggle('is-busy', S.syncing);
  $('#outbox-text').textContent = text;
  document.body.classList.toggle('is-offline', noSignal);
  const save = $('#btn-save');
  if (save) save.textContent = noSignal ? 'Save on this phone' : (S.editing ? 'Save changes' : 'Save and make PDF');
}

function onUploadTap() {
  if (S.syncing) return;
  if (navigator.onLine === false) { toast('There is still no signal.'); return; }
  S.offline = false;
  renderOutboxBar();
  if (!S.tokenClient) { toast('Google sign-in is still loading. Try again in a moment.'); loadGoogle(); return; }
  ensureToken().then(reconnect).catch((e) => toast(e.message, 7000));
}

// Signal is back (or may be): refresh the register, then upload what is waiting.
async function reconnect() {
  if (!S.folders.root || !S.catalogId) { afterSignIn(); return; }
  if (S.pending.size) { await syncOutbox(); return; }
  try {
    S.catalog = await fetchCatalog();
    S.offline = false;
    saveOfflineCopy();
    setTimeout(keepAllThumbs, 3000);
  } catch (e) {
    if (isNetworkError(e)) S.offline = true;
    toast(e.message, 7000);
  }
  if (S.view === 'list') renderList(); else renderOutboxBar();
}

// While the app thinks there is no signal but the phone says it is connected,
// check every so often whether Google answers again.
async function probeConnection() {
  if (!S.offline || navigator.onLine === false || S.syncing || S.busy || !tokenFresh() || !S.catalogId) return;
  if (document.visibilityState === 'hidden') return;
  try {
    S.catalog = await fetchCatalog();
  } catch {
    return;
  }
  S.offline = false;
  saveOfflineCopy();
  loadGoogle();
  if (S.pending.size) syncOutbox();
  else if (S.view === 'list') renderList(); else renderOutboxBar();
}

// --------------------------------------------------------------------------
// Deleting plants
// --------------------------------------------------------------------------
function syncScrollLock() {
  const locked = !$('#sheet').hidden || !$('#progress').hidden || !$('#confirm').hidden;
  document.body.classList.toggle('no-scroll', locked);
}

// In-page confirmation. `onConfirm` runs inside the tap, so a Google sign-in
// pop-up (if needed) is allowed by the browser.
function askConfirm({ title, body, ok = 'Delete', danger = true, onConfirm }) {
  $('#confirm-title').textContent = title;
  $('#confirm-body').textContent = body;
  $('#confirm-ok').textContent = ok;
  $('#confirm-ok').className = danger ? 'btn btn-danger-solid' : 'btn btn-primary';
  $('#confirm').hidden = false;
  syncScrollLock();
  const close = () => { $('#confirm').hidden = true; syncScrollLock(); };
  $('#confirm-cancel').onclick = close;
  $('#confirm-ok').onclick = () => { close(); onConfirm(); };
  setTimeout(() => $('#confirm-cancel').focus(), 30);
}

// --------------------------------------------------------------------------
// AI helper: the admin's own ChatGPT or Claude account writes the descriptions.
// The app only opens the site with the question typed in and reads back what
// is pasted, so no AI account or key is connected and nothing is paid for.
// --------------------------------------------------------------------------
const AI_SITES = {
  chatgpt: ['ChatGPT', (q) => `https://chatgpt.com/?q=${encodeURIComponent(q)}`],
  claude: ['Claude', (q) => `https://claude.ai/new?q=${encodeURIComponent(q)}`],
};

function aiQuestion() {
  const d = readForm();
  const t = TYPE_MAP[d.type];
  const plant = [
    d.name_en && `English name: ${d.name_en}`,
    d.name_pa && `Punjabi name: ${d.name_pa}`,
    d.scientific && `Scientific name: ${d.scientific}`,
    d.family && `Family: ${d.family}`,
    t && `Type: ${t[1]}`,
  ].filter(Boolean).join('\n');
  return `I work in a forest nursery of the Punjab Forest Department. Visitors scan a QR code on each plant's signboard and read a short information sheet about the plant.

${plant}

Write the information sheet text for this plant twice, once in Punjabi (Gurmukhi script) and once in English, with the same content in both. Each should be 120 to 180 words, in simple words a school student understands.
Cover: what the plant looks like, where it grows naturally and in Punjab, when it flowers and fruits, its uses (medicinal, timber, fodder, ecological, cultural) and one or two tips for growing it.
Put the uses as short lines that start with "- ".
Only write facts you are sure about. Do not invent local names or medicinal claims. No headings, no bold text, no emojis.

Reply in exactly this format and nothing else:
[PUNJABI]
(Punjabi text)
[ENGLISH]
(English text)
[USE] (the ones that fit, from: herbal, ornamental, timber)`;
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;opacity:0;top:0;left:0';
    document.body.append(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    return ok;
  }
}

function aiReady() {
  const d = readForm();
  if (d.name_en || d.scientific || d.name_pa) return true;
  toast('Type the plant’s name first, so the AI knows which plant to write about.', 5000);
  $('#plant-form').elements.name_en.focus();
  return false;
}

async function askAi(site) {
  if (!aiReady()) return;
  const q = aiQuestion();
  const [name, url] = AI_SITES[site];
  // Open the tab first, while the tap still counts as a user action.
  const win = window.open(url(q), '_blank', 'noopener');
  const copied = await copyText(q);
  if (!win && !copied) { toast(`Could not open ${name}. Allow pop-ups for this site and try again.`, 7000); return; }
  toast(copied
    ? `${name} opened with the question typed in. If its box is empty, paste the question there (it is copied).`
    : `${name} opened with the question typed in.`, 8000);
}

// Turn a pasted answer into the two descriptions. Works with the [PUNJABI] /
// [ENGLISH] format the question asks for, and falls back to sorting the
// paragraphs by script when the AI used its own headings.
function parseAiAnswer(raw) {
  let text = String(raw || '').replace(/\r/g, '').trim();
  if (!text) return null;
  let uses = [];
  const useLine = text.match(/^[ \t*_`]*\[USE\][ \t*_`]*[:：]?(.*)$/im);
  if (useLine) {
    uses = parseUses(useLine[1]);
    text = text.replace(useLine[0], '').trim();
  }
  const marker = /^[ \t#*>_`\-]*\[?\s*(punjabi|ਪੰਜਾਬੀ|english|ਅੰਗਰੇਜ਼ੀ)(?:\s+(?:text|version|description))?\s*\]?\s*[:：]?[ \t*_`]*$/gim;
  const parts = { pa: [], en: [] };
  const hits = [...text.matchAll(marker)];
  if (hits.length) {
    hits.forEach((m, i) => {
      const end = i + 1 < hits.length ? hits[i + 1].index : text.length;
      const body = text.slice(m.index + m[0].length, end);
      const lang = /punjabi|ਪੰਜਾਬੀ/i.test(m[1]) ? 'pa' : 'en';
      parts[lang].push(body);
    });
  } else {
    const gur = (s) => (s.match(/[\u0A00-\u0A7F]/g) || []).length;
    const lat = (s) => (s.match(/[A-Za-z]/g) || []).length;
    for (const para of text.split(/\n\s*\n/)) {
      if (!para.trim()) continue;
      parts[gur(para) > lat(para) ? 'pa' : 'en'].push(para);
    }
  }
  const tidy = (chunks) => chunks.join('\n\n')
    .replace(/\*\*|__/g, '')
    .split('\n')
    .map((l) => l.replace(/^\s*(?:[*•●▪◦]|\d+[.)])\s+/, '- ').replace(/^#+\s*/, '').trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const out = { pa: tidy(parts.pa), en: tidy(parts.en), uses };
  return out.pa || out.en ? out : null;
}

function fillFromAi() {
  const box = $('#ai-answer');
  const res = parseAiAnswer(box.value);
  if (!res) { toast('Paste the AI’s answer in the box first.', 5000); box.focus(); return; }
  const form = $('#plant-form');
  const apply = () => {
    if (res.pa) form.elements.desc_pa.value = res.pa;
    if (res.en) form.elements.desc_en.value = res.en;
    if (res.uses.length && !form.querySelector('input[name="uses"]:checked')) setUses(form, res.uses);
    box.value = '';
    S.dirty = true;
    updatePreview();
    const missing = !res.pa ? 'Punjabi' : !res.en ? 'English' : '';
    form.elements[res.pa ? 'desc_pa' : 'desc_en'].scrollIntoView({ behavior: 'smooth', block: 'center' });
    toast(missing
      ? `Filled the ${missing === 'Punjabi' ? 'English' : 'Punjabi'} description. The answer had no ${missing} part; ask again or type it.`
      : 'Both descriptions filled. Read them through before you save.', 7000);
  };
  const hasText = (res.pa && form.elements.desc_pa.value.trim()) || (res.en && form.elements.desc_en.value.trim());
  if (hasText) {
    askConfirm({
      title: 'Replace the descriptions?',
      body: 'The text already in the description boxes will be replaced by the AI’s answer.',
      ok: 'Replace', danger: false, onConfirm: apply,
    });
  } else {
    apply();
  }
}

// --------------------------------------------------------------------------
// Adding plants from a spreadsheet (CSV). Same columns as "Export list", plus
// an optional photo link (an image on the web, e.g. Wikimedia Commons).
// --------------------------------------------------------------------------
function parseUses(text) {
  const out = new Set();
  for (const part of String(text || '').toLowerCase().split(/[,;/|+&]+|\band\b/)) {
    const v = part.trim();
    if (!v) continue;
    if (/herb|medic|ਔਸ਼ਧ|ਜੜੀ/.test(v)) out.add('herbal');
    if (/ornament|ਸਜਾਵ/.test(v)) out.add('ornamental');
    if (/timber|wood|ਲੱਕੜ/.test(v)) out.add('timber');
  }
  return USES.map((u) => u[0]).filter((k) => out.has(k));
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const s = String(text).replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') { field += '"'; i += 1; } else if (ch === '"') quoted = false; else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i += 1;
      row.push(field); field = '';
      if (row.some((v) => v.trim())) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((v) => v.trim())) rows.push(row);
  return rows;
}

const IMPORT_COLUMNS = [
  ['photo_credit', /photo\s*credit|credit/i],
  ['photo_url', /photo\s*(link|url)|image\s*(link|url)|^photo$/i],
  ['desc_pa', /punjabi\s*desc|ਪੰਜਾਬੀ\s*ਜਾਣਕਾਰੀ/i],
  ['desc_en', /english\s*desc|^description$/i],
  ['name_pa', /punjabi\s*name|ਪੰਜਾਬੀ\s*ਨਾਮ/i],
  ['name_en', /english\s*name|common\s*name|^name$/i],
  ['scientific', /scientific|botanical/i],
  ['family', /^family/i],
  ['uses', /used\s*as|^uses?$|category/i],
  ['type', /^type|plant\s*type|ਕਿਸਮ/i],
];

function plantTypeKey(v) {
  const t = String(v || '').trim().toLowerCase();
  if (!t) return '';
  const hit = TYPES.find(([key, en, pa]) => t === key || t === en.toLowerCase() || t === pa || en.toLowerCase().split(' / ').includes(t));
  return hit ? hit[0] : '';
}

function readImportFile(text) {
  const rows = parseCsv(text);
  if (rows.length < 2) throw new Error('The file has no plant rows. The first row should be the column names.');
  const header = rows[0].map((h) => h.trim());
  const col = {};
  for (const [key, re] of IMPORT_COLUMNS) {
    const i = header.findIndex((h, n) => re.test(h) && !Object.values(col).includes(n));
    if (i >= 0) col[key] = i;
  }
  if (col.name_en == null) throw new Error('No "English name" column was found in the first row of the file.');
  const get = (r, k) => (col[k] == null ? '' : String(r[col[k]] || '').trim());
  const items = [];
  for (const r of rows.slice(1)) {
    const name_en = get(r, 'name_en');
    if (!name_en) continue;
    const url = get(r, 'photo_url');
    items.push({
      name_en,
      name_pa: get(r, 'name_pa'),
      scientific: get(r, 'scientific'),
      family: get(r, 'family'),
      type: plantTypeKey(get(r, 'type')),
      uses: parseUses(get(r, 'uses')),
      desc_pa: get(r, 'desc_pa'),
      desc_en: get(r, 'desc_en'),
      photo_url: /^https:\/\//.test(url) ? url : '',
      photo_credit: get(r, 'photo_credit'),
    });
  }
  return items;
}

const plantKey = (p) => (p.scientific || p.name_en || '').trim().toLowerCase().replace(/\s+/g, ' ');

async function onImportFile(input) {
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  let items;
  try {
    items = readImportFile(await file.text());
  } catch (e) {
    toast(e.message, 7000);
    return;
  }
  const have = new Set(allPlants().flatMap((p) => [plantKey(p), (p.name_en || '').trim().toLowerCase()]));
  const fresh = [];
  for (const it of items) {
    const k = plantKey(it);
    if (have.has(k) || have.has(it.name_en.toLowerCase())) continue;
    have.add(k);
    fresh.push(it);
  }
  const skipped = items.length - fresh.length;
  if (!fresh.length) {
    toast(items.length ? `All ${items.length} plants in this file are already in the register.` : 'No plants with an English name were found in the file.', 7000);
    return;
  }
  const mins = Math.max(1, Math.round(fresh.length * 8 / 60));
  askConfirm({
    title: `Add ${fresh.length} plant${fresh.length === 1 ? '' : 's'}?`,
    body: `From "${file.name}". Each plant gets its PDF, QR link and signboard in Google Drive.`
      + (skipped ? `\n${skipped} plant${skipped === 1 ? ' is' : 's are'} already in the register and will be skipped.` : '')
      + `\nThis takes about ${mins} minute${mins === 1 ? '' : 's'}. Keep this page open; if it stops, choose the file again to finish.`,
    ok: `Add ${fresh.length} plant${fresh.length === 1 ? '' : 's'}`,
    danger: false,
    onConfirm: () => importPlants(ensureToken(), fresh),
  });
}

// A photo link may be a Wikipedia article (its main photo is used), a Wikimedia
// Commons file page, or a direct link to an image. For Wikipedia and Commons the
// photographer and licence are looked up so the PDF can credit them.
async function resolvePhotoLink(link) {
  const u = new URL(link);
  const wiki = /(^|\.)wikipedia\.org$/.test(u.hostname);
  const commons = u.hostname === 'commons.wikimedia.org';
  if (!(wiki || commons) || !u.pathname.startsWith('/wiki/')) return { src: link, credit: '' };
  const api = (host, params) => fetch(`https://${host}/w/api.php?${new URLSearchParams({ origin: '*', format: 'json', formatversion: '2', ...params })}`)
    .then((r) => { if (!r.ok) throw new Error(`photo lookup ${r.status}`); return r.json(); });
  let title = decodeURIComponent(u.pathname.slice(6)).replace(/_/g, ' ');
  let file = /^(file|image):/i.test(title) ? title.replace(/^[^:]+:/, '') : null;
  if (!file) {
    const j = await api(u.hostname, { action: 'query', redirects: '1', prop: 'pageimages', piprop: 'name', titles: title });
    file = j.query?.pages?.[0]?.pageimage;
    if (!file) throw new Error('that page has no photo');
  }
  const j = await api(u.hostname, { action: 'query', prop: 'imageinfo', iiprop: 'url|extmetadata', iiurlwidth: '1280', titles: `File:${file}` });
  const ii = j.query?.pages?.[0]?.imageinfo?.[0];
  if (!ii) throw new Error('photo not found');
  const meta = ii.extmetadata || {};
  const text = (html) => {
    const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
    return (doc.body.textContent || '').replace(/\s+/g, ' ').trim();
  };
  let artist = text(meta.Artist?.value).replace(/^(photo(graph)? by|own work by|by)\s+/i, '').replace(/https?:\S+/g, '').trim();
  if (artist.length > 70) artist = `${artist.slice(0, 67).replace(/\s+\S*$/, '')}…`;
  let lic = text(meta.LicenseShortName?.value);
  if (/public domain/i.test(lic)) lic = 'public domain';
  const credit = [artist, lic].filter(Boolean).join(', ') + ', via Wikimedia Commons';
  return { src: ii.thumburl || ii.url, credit };
}

async function fetchPhoto(url) {
  const r = await fetch(url, { mode: 'cors', referrerPolicy: 'no-referrer' });
  if (!r.ok) throw new Error(`photo ${r.status}`);
  const blob = await r.blob();
  if (!/^image\//.test(blob.type)) throw new Error('not an image');
  return compressImage(new File([blob], 'photo', { type: blob.type }));
}

async function importPlants(tokenP, items) {
  S.busy = true;
  const steps = progress(['Checking Google sign-in', `Adding 0 of ${items.length}`, 'Finishing'], 'Adding plants…');
  const added = [];
  const failed = [];
  const noPhoto = [];
  try {
    await tokenP;
    steps.next();
    let number = (await fetchCatalog()).nextNumber;
    for (let i = 0; i < items.length; i += 1) {
      const it = items[i];
      steps.label(`Adding ${i + 1} of ${items.length}: ${it.name_en}`);
      if (Date.now() > S.tokenExp - 2 * 60 * 1000) throw new AuthError('Your Google sign-in ran out. Choose the file again to add the rest.');
      const { photo_url: photoUrl, ...fields } = it;
      let photoBlob = null;
      if (photoUrl) {
        try {
          const { src, credit } = await resolvePhotoLink(photoUrl);
          photoBlob = await fetchPhoto(src);
          if (!fields.photo_credit) fields.photo_credit = credit;
        } catch { noPhoto.push(it.name_en); }
      }
      if (!photoBlob) fields.photo_credit = '';
      const now = nowIso();
      const rec = { ...fields, id: newId(), number, createdAt: now, updatedAt: now };
      try {
        const res = await buildAndUpload(rec, { photoBlob, photoChanged: Boolean(photoBlob) });
        await mutateCatalog((c) => {
          c.plants[res.rec.id] = res.rec;
          c.nextNumber = Math.max(c.nextNumber, number + 1);
        });
        number += 1;
        added.push(res.rec);
      } catch (e) {
        if (e instanceof AuthError) throw e;
        failed.push(`${it.name_en} (${e.message})`);
        reportError('import plant', e, { plant: it.name_en });
      }
    }
    steps.next();
    steps.done();
    S.busy = false;
    S.lastSign = null;
    if (!popNav()) showList(); else renderList();
    const parts = [`${added.length} plant${added.length === 1 ? '' : 's'} added.`];
    if (noPhoto.length) parts.push(`No photo for: ${noPhoto.join(', ')}.`);
    if (failed.length) parts.push(`Not added: ${failed.join('; ')}. Choose the file again to retry them.`);
    toast(parts.join(' '), failed.length || noPhoto.length ? 15000 : 7000);
  } catch (e) {
    reportError(`import: ${steps.current()}`, e, { count: added.length });
    steps.fail(new Error(`${e.message} (${added.length} of ${items.length} added; choose the file again to add the rest).`), 'Close');
    renderList();
  } finally {
    S.busy = false;
  }
}

const plantLabel = (p) => [p.name_en, p.name_pa].filter(Boolean).join(' / ') || 'this plant';

async function discardWaiting(ids) {
  for (const id of ids) {
    try { await outboxDelete(id); } catch { /* already gone */ }
    S.pending.delete(id);
    if (S.pendingUrls.has(id)) { URL.revokeObjectURL(S.pendingUrls.get(id)); S.pendingUrls.delete(id); }
    S.selected.delete(id);
  }
}

function confirmDelete(recs, after) {
  // Plants that were never uploaded live only on this phone and can go without signal.
  const localOnly = recs.filter((r) => r._pending && S.pending.get(r.id)?.isNew);
  const remote = recs.filter((r) => !localOnly.includes(r));
  if (remote.length && needsSignal('Deleting a plant that is already in Google Drive')) return;
  if (!remote.length) {
    const one = localOnly.length === 1;
    askConfirm({
      title: one ? `Delete ${plantLabel(localOnly[0])}?` : `Delete ${localOnly.length} plants?`,
      body: one ? 'It has not been uploaded yet, so it is only on this phone.' : 'They have not been uploaded yet, so they are only on this phone.',
      ok: one ? 'Delete plant' : `Delete ${localOnly.length} plants`,
      onConfirm: async () => {
        await discardWaiting(localOnly.map((r) => r.id));
        S.dirty = false;
        after();
        renderList();
        toast(one ? `${plantLabel(localOnly[0])} deleted from this phone.` : `${localOnly.length} plants deleted from this phone.`);
      },
    });
    return;
  }
  const one = recs.length === 1;
  askConfirm({
    title: one ? `Delete ${plantLabel(recs[0])}?` : `Delete ${recs.length} plants?`,
    body: (one
      ? 'Its PDF, signboard and photo move to Google Drive trash, where you can restore them for 30 days.'
      : 'Their PDFs, signboards and photos move to Google Drive trash, where you can restore them for 30 days.')
      + (one ? '\nIf its signboard is already printed, its QR code will stop working.' : '\nPrinted signboards for these plants will stop working.'),
    ok: one ? 'Delete plant' : `Delete ${recs.length} plants`,
    onConfirm: () => {
      const tokenP = ensureToken();
      discardWaiting(localOnly.map((r) => r.id)).then(() => deletePlants(tokenP, remote, after));
    },
  });
}

async function deletePlants(tokenP, recs, after = () => {}) {
  if (S.busy || !recs.length) return;
  S.busy = true;
  const many = recs.length > 1;
  const steps = progress(['Checking Google sign-in',
    many ? `Moving files to Drive trash (0 of ${recs.length})` : 'Moving its files to Drive trash',
    'Updating the plant register'], many ? `Deleting ${recs.length} plants…` : 'Deleting…');
  const done = [];
  try {
    await tokenP;
    steps.next();
    for (let i = 0; i < recs.length; i += 1) {
      const r = recs[i];
      if (many) steps.label(`Moving files to Drive trash (${i + 1} of ${recs.length})`);
      await Promise.all([r.pdfId, r.signId, r.photoId, r.thumbId].map((id) => trashFile(id)));
      done.push(r.id);
    }
    steps.next();
    await mutateCatalog((c) => { for (const id of done) delete c.plants[id]; });
    await discardWaiting(done.filter((id) => S.pending.has(id)));
    steps.next();
    steps.done();
    S.busy = false;
    S.dirty = false;
    for (const id of done) S.selected.delete(id);
    after();
    renderList();
    toast(many
      ? `${done.length} plants deleted. Their files stay in Drive trash for 30 days.`
      : `${plantLabel(recs[0])} deleted. Its files stay in Drive trash for 30 days.`, 6000);
  } catch (e) {
    if (done.length) {
      try { await mutateCatalog((c) => { for (const id of done) delete c.plants[id]; }); } catch { /* keep the original error */ }
    }
    reportError(`delete: ${steps.current()}`, e, { count: recs.length });
    steps.fail(new Error(done.length && many
      ? `${e.message} (${done.length} of ${recs.length} deleted; tap Delete again for the rest).`
      : e.message), 'Close');
    renderList();
  } finally {
    S.busy = false;
  }
}

// After deleting from the card or the form, go back to the list.
function backToList() {
  clearFormDraft();
  if (!popNav()) { hideSheet(); showList(); }
}

// Selecting several plants (to delete or print them together)
function startSelecting() {
  if (S.selecting) return;
  S.selecting = true;
  S.selected.clear();
  pushNav();
  renderList();
}

function stopSelecting() {
  if (!S.selecting) return;
  if (!popNav()) { S.selecting = false; S.selected.clear(); renderList(); }
}

function renderSelectBar() {
  const on = S.selecting && S.view === 'list';
  $('#select-bar').hidden = !on;
  $('#fab').classList.toggle('away', on);
  document.querySelector('main').classList.toggle('selecting', on);
  document.body.classList.toggle('has-select-bar', on);
  $('.register-tools').hidden = on;
  if (!on) return;
  const n = S.selected.size;
  $('#select-count').textContent = n ? `${n} selected` : 'Tap plants to select them';
  $('#select-delete').disabled = n === 0;
  $('#select-print').disabled = n === 0;
  $('#select-delete').textContent = n ? `Delete ${n}` : 'Delete';
  const visible = filteredPlants();
  const allOn = visible.length > 0 && visible.every((p) => S.selected.has(p.id));
  $('#select-all').textContent = allOn ? 'Clear' : 'Select all';
}

function toggleSelected(id, btn) {
  if (S.selected.has(id)) S.selected.delete(id); else S.selected.add(id);
  const on = S.selected.has(id);
  btn.closest('.tag-item').classList.toggle('is-selected', on);
  btn.setAttribute('aria-pressed', String(on));
  renderSelectBar();
}

function selectedPlants() {
  return plantsSorted().filter((p) => S.selected.has(p.id));
}

// Leftover files: files the app made whose plant is no longer in the register
async function listAppFiles() {
  const q = `(${['photo', 'thumb', 'pdf', 'sign'].map((r) => `appProperties has { key='nqr' and value='${r}' }`).join(' or ')}) and trashed=false`;
  let files = [];
  let page = '';
  do {
    const r = await driveJson(`/files?q=${encodeURIComponent(q)}&fields=nextPageToken,files(id,name,modifiedTime)&pageSize=1000&spaces=drive${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`);
    files = files.concat(r.files || []);
    page = r.nextPageToken || '';
  } while (page);
  return files;
}

function onCleanupTap() {
  if (S.busy || needsSignal('Cleaning up Drive')) return;
  findLeftovers(ensureToken());
}

async function findLeftovers(tokenP) {
  S.busy = true;
  const steps = progress(['Checking Google sign-in', 'Looking through the Drive folder'], 'Looking for leftover files…');
  try {
    await tokenP;
    steps.next();
    const [files, cat] = await Promise.all([listAppFiles(), fetchCatalog()]);
    S.catalog = cat;
    const used = new Set();
    for (const p of Object.values(cat.plants)) for (const k of ['photoId', 'thumbId', 'pdfId', 'signId']) if (p[k]) used.add(p[k]);
    const cutoff = Date.now() - 15 * 60 * 1000; // leave anything a save on another phone may still be using
    const left = files.filter((f) => !used.has(f.id) && Date.parse(f.modifiedTime) < cutoff);
    steps.next();
    steps.done();
    S.busy = false;
    if (!left.length) {
      toast('No leftover files. Every file in the folder belongs to a plant in the register.', 6000);
      return;
    }
    const names = left.slice(0, 6).map((f) => `• ${f.name}`).join('\n') + (left.length > 6 ? `\n…and ${left.length - 6} more` : '');
    askConfirm({
      title: `Move ${left.length} leftover file${left.length === 1 ? '' : 's'} to Drive trash?`,
      body: `No plant in the register uses ${left.length === 1 ? 'this file' : 'these files'}:\n${names}\nYou can restore them from Drive trash for 30 days.`,
      ok: 'Move to trash',
      onConfirm: () => trashLeftovers(ensureToken(), left),
    });
  } catch (e) {
    reportError('cleanup: find', e);
    steps.fail(e, 'Close');
  } finally {
    S.busy = false;
  }
}

async function trashLeftovers(tokenP, files) {
  S.busy = true;
  const steps = progress(['Checking Google sign-in', `Moving 0 of ${files.length} to Drive trash`], 'Cleaning up…');
  try {
    await tokenP;
    steps.next();
    for (let i = 0; i < files.length; i += 1) {
      steps.label(`Moving ${i + 1} of ${files.length} to Drive trash`);
      await trashFile(files[i].id);
    }
    steps.next();
    steps.done();
    toast(`${files.length} leftover file${files.length === 1 ? '' : 's'} moved to Drive trash.`, 6000);
  } catch (e) {
    reportError('cleanup: trash', e);
    steps.fail(e, 'Close');
  } finally {
    S.busy = false;
  }
}

// --------------------------------------------------------------------------
// Settings
// --------------------------------------------------------------------------
function openSettings() {
  closeMenu();
  const form = $('#settings-form');
  const st = settings();
  for (const k of ['org_pa', 'org_en', 'nursery_pa', 'nursery_en']) form.elements[k].value = st[k] ?? DEFAULT_SETTINGS[k];
  const size = form.querySelector(`input[name="sign_size"][value="${st.sign_size || 'A5'}"]`);
  if (size) size.checked = true;
  renderTemplatePicker();
  pushNav();
  show('settings');
  requestAnimationFrame(() => document.querySelectorAll('#templates .board').forEach(fitBoard));
}

// Each design is shown with a sample plant, using the names typed above.
function renderTemplatePicker() {
  const form = $('#settings-form');
  const chosen = form.querySelector('input[name="sign_template"]:checked')?.value || currentTemplate();
  const sample = S.catalog && Object.keys(S.catalog.plants).length
    ? plantsSorted()[0]
    : EXAMPLE_PLANT;
  const qr = qrSrc(plantUrl(sample) || 'https://drive.google.com/file/d/sample/view');
  const st = {};
  for (const k of ['org_pa', 'org_en', 'nursery_pa', 'nursery_en']) st[k] = form.elements[k].value.trim();
  const option = ([id, en, pa, about]) => `
    <label class="tpl-option">
      <input type="radio" name="sign_template" value="${id}" ${id === chosen ? 'checked' : ''}>
      <div class="board">${boardHtml(sample, { qr, template: id, st })}</div>
      <span class="tpl-name">${esc(en)} <span lang="pa">${esc(pa)}</span></span>
      <span class="hint">${esc(about)}</span>
    </label>`;
  $('#templates').innerHTML = THEMES.map(([theme, title, about]) => `
    <div class="tpl-group">
      <h3 class="tpl-group-title">${esc(title)} <span>${esc(about)}</span></h3>
      <div class="templates">${TEMPLATES.filter((t) => t[4] === theme).map(option).join('')}</div>
    </div>`).join('');
}

function onSubmitSettings(ev) {
  ev.preventDefault();
  if (needsSignal('Saving settings')) return;
  const form = $('#settings-form');
  const next = {};
  for (const k of ['org_pa', 'org_en', 'nursery_pa', 'nursery_en']) next[k] = form.elements[k].value.trim();
  next.sign_size = form.querySelector('input[name="sign_size"]:checked')?.value || 'A5';
  next.sign_template = form.querySelector('input[name="sign_template"]:checked')?.value || 'classic';
  const looksChanged = next.sign_size !== currentSize() || next.sign_template !== currentTemplate();
  const namesChanged = ['org_pa', 'org_en', 'nursery_pa', 'nursery_en'].some((k) => next[k] !== (settings()[k] ?? ''));
  const tokenP = ensureToken();
  (async () => {
    const steps = progress(['Checking Google sign-in', 'Saving settings'], 'Saving settings…');
    try {
      await tokenP;
      steps.next();
      await mutateCatalog((c) => { c.settings = { ...c.settings, ...next }; });
      steps.next();
      steps.done();
      S.lastSign = null;
      if (!popNav()) showList();
      const n = Object.keys(S.catalog.plants).length;
      let msg = 'Settings saved.';
      if (n && namesChanged) msg = 'Settings saved. To put the new names on existing PDFs and signboards, use “Rebuild all files” in Settings.';
      else if (n && looksChanged) msg = 'Settings saved. New signboards use this design. Tap “Update them” above the list to change the ones already made.';
      toast(msg, 8000);
    } catch (e) {
      reportError('settings', e);
      steps.fail(e, 'Back to settings');
    }
  })();
}

function onRebuildTap() {
  if (S.busy || needsSignal('Rebuilding files')) return;
  const items = uploadedOnly(plantsSorted());
  if (!items.length) { toast('There are no plants yet.'); return; }
  const tokenP = ensureToken();
  rebuildAll(tokenP, items);
}

async function rebuildAll(tokenP, items) {
  S.busy = true;
  const steps = progress(['Checking Google sign-in', `Rebuilding 0 of ${items.length}`, 'Updating the plant register'], 'Rebuilding all files…');
  const updated = [];
  const notes = [];
  try {
    await tokenP;
    steps.next();
    for (let i = 0; i < items.length; i += 1) {
      steps.label(`Rebuilding ${i + 1} of ${items.length}: ${items[i].name_en}`);
      const rec = { ...items[i] };
      let photoBlob = null;
      if (rec.photoId) {
        try { photoBlob = await driveBlob(rec.photoId); } catch (e) { if (e instanceof AuthError) throw e; }
      }
      const res = await buildAndUpload(rec, { photoBlob, photoChanged: false });
      updated.push(res.rec);
      res.notes.forEach((n) => notes.push(`${rec.name_en}: ${n}`));
    }
    steps.next();
    await mutateCatalog((c) => {
      for (const r of updated) {
        if (!c.plants[r.id]) continue;
        const { pdfId, signId, photoId, thumbId, url, signSize, signTemplate, layout } = r;
        Object.assign(c.plants[r.id], { pdfId, signId, photoId, thumbId, url, signSize, signTemplate, layout, rebuiltAt: nowIso() });
      }
    });
    steps.next();
    steps.done();
    S.busy = false;
    if (!popNav()) showList();
    toast(notes.length ? `Rebuilt, with ${notes.length} warning(s): ${notes.join(' | ')}` : `All ${items.length} plants rebuilt.`, 9000);
  } catch (e) {
    if (updated.length) {
      try {
        await mutateCatalog((c) => {
          for (const r of updated) {
            if (c.plants[r.id]) Object.assign(c.plants[r.id], { pdfId: r.pdfId, signId: r.signId, photoId: r.photoId, thumbId: r.thumbId, url: r.url, signSize: r.signSize, signTemplate: r.signTemplate, layout: r.layout });
          }
        });
      } catch { /* keep the original error */ }
    }
    reportError(`rebuild: ${steps.current()}`, e);
    steps.fail(new Error(`${e.message} (${updated.length} of ${items.length} done; you can run it again).`), 'Close');
  } finally {
    S.busy = false;
  }
}

// Only the signboards change with a new design or size, so this skips the
// photos and plant PDFs: one small request per plant, links stay the same.
async function rebuildSigns(tokenP, items) {
  S.busy = true;
  const steps = progress(['Checking Google sign-in', `Updating 0 of ${items.length}`, 'Updating the plant register'], 'Updating signboards…');
  const updated = [];
  const size = currentSize();
  const template = currentTemplate();
  const st = settings();
  const save = () => mutateCatalog((c) => {
    for (const r of updated) {
      if (c.plants[r.id]) Object.assign(c.plants[r.id], { signId: r.signId, signSize: r.signSize, signTemplate: r.signTemplate });
    }
  });
  try {
    await tokenP;
    steps.next();
    for (let i = 0; i < items.length; i += 1) {
      const rec = { ...items[i] };
      steps.label(`Updating ${i + 1} of ${items.length}: ${rec.name_en}`);
      const blob = await apiPdf('/api/signboards', {
        plants: [{ ...pickPlant(rec, false), url: plantUrl(rec) }], settings: pickSettings(st), size, template,
      });
      const sign = await upsertFile(rec.signId, {
        name: `${fileBase(rec)} - signboard.pdf`, mimeType: 'application/pdf', folder: S.folders.signs, role: 'sign', plantId: rec.id, blob,
      });
      updated.push({ id: rec.id, signId: sign.id, signSize: size, signTemplate: template });
    }
    steps.next();
    await save();
    steps.next();
    steps.done();
    S.lastSign = null;
    renderList();
    toast(`${items.length} signboard${items.length === 1 ? '' : 's'} updated. Printed boards keep working; reprint them only if you want the new look.`, 8000);
  } catch (e) {
    if (updated.length) { try { await save(); } catch { /* keep the original error */ } }
    reportError(`update signboards: ${steps.current()}`, e);
    steps.fail(new Error(`${e.message} (${updated.length} of ${items.length} done; tap Update them again to finish).`), 'Close');
  } finally {
    S.busy = false;
  }
}

// --------------------------------------------------------------------------
// Account menu
// --------------------------------------------------------------------------
function openMenu() {
  $('#account-menu').hidden = false;
  $('#btn-account').setAttribute('aria-expanded', 'true');
}
function closeMenu() {
  $('#account-menu').hidden = true;
  $('#btn-account').setAttribute('aria-expanded', 'false');
}

// --------------------------------------------------------------------------
// Start-up and wiring
// --------------------------------------------------------------------------
function setAccountUi() {
  $('#account-email').textContent = S.email ? `Signed in as ${S.email}` : 'Signed in';
  $('#account-initial').textContent = (S.email || 'U').charAt(0).toUpperCase();
  if (S.folders.root) $('#menu-drive').href = `https://drive.google.com/drive/folders/${S.folders.root}`;
  $('#account').hidden = false;
}

// Show the register straight away from the copy kept on this phone.
function openFromCopy(copy) {
  S.catalog = normalizeCatalog(copy.catalog);
  S.catalogId = copy.catalogId;
  S.folders = copy.folders || {};
  if (!S.email) S.email = copy.email || '';
  setAccountUi();
  showList();
  if (!S.draftChecked) { S.draftChecked = true; restoreFormDraft(); }
}

async function afterSignIn() {
  const copy = loadOfflineCopy(S.email);
  const shownFromCopy = Boolean(copy) && S.view !== 'list';
  if (copy && S.view !== 'list') openFromCopy(copy); else if (!copy) loading('Opening your Google Drive folder…');
  try {
    try {
      const info = await (await gfetch('https://www.googleapis.com/oauth2/v3/userinfo')).json();
      S.email = info.email || '';
      saveSession();
    } catch (e) { if (e instanceof AuthError || isNetworkError(e)) throw e; }
    await setupDrive();
    S.offline = false;
    saveOfflineCopy();
    setAccountUi();
    if (S.view === 'list' || !shownFromCopy) showList(); else renderOutboxBar();
    if (!S.draftChecked) { S.draftChecked = true; restoreFormDraft(); }
    await syncOutbox();
    setTimeout(keepAllThumbs, 4000);
  } catch (e) {
    if (e instanceof AuthError) {
      // A remembered sign-in that Google no longer accepts.
      // Google answered, so there is signal: one tap signs back in. Someone in
      // the middle of typing a plant keeps going; Save asks them to sign in.
      forgetToken();
      if (S.catalog && S.view === 'form') { renderOutboxBar(); return; }
      showSignin();
      return;
    }
    if (isNetworkError(e) && S.catalog) {
      S.offline = true;
      renderOutboxBar();
      return;
    }
    reportError('sign in / open Drive folder', e);
    showSignin();
    toast(e.message, 8000);
  }
}

// Google's sign-in script can't load without signal; load it once there is.
function loadGoogle() {
  if (window.google?.accounts?.oauth2) { initGoogle(); return; }
  if (document.querySelector('script[data-gsi]')) return;
  const el = document.createElement('script');
  el.src = 'https://accounts.google.com/gsi/client';
  el.async = true;
  el.dataset.gsi = '1';
  el.onload = initGoogle;
  el.onerror = () => el.remove();
  document.head.append(el);
}

function initGoogle() {
  if (S.tokenClient || !window.google?.accounts?.oauth2 || !S.clientId) return;
  S.tokenClient = google.accounts.oauth2.initTokenClient({ client_id: S.clientId, scope: SCOPES, callback: () => {} });
}

function onConnectionChange() {
  if (navigator.onLine === false) {
    S.offline = true;
    renderOutboxBar();
    return;
  }
  S.offline = false;
  loadGoogle();
  renderOutboxBar();
  // Give a fresh connection a moment, then refresh the register and send what is waiting.
  setTimeout(() => {
    if (navigator.onLine === false || !S.catalog) return;
    if (tokenFresh()) reconnect();
    if (S.view === 'list') renderList();
  }, 1500);
}

function showSignin() {
  const email = S.email || loadSession().email;
  $('#signin-as').hidden = !email;
  $('#signin-as').textContent = email ? `Last signed in as ${email}` : '';
  show('signin');
}

function signOut() {
  closeMenu();
  try { if (S.token) google.accounts.oauth2.revoke(S.token, () => {}); } catch { /* ignore */ }
  for (const u of S.thumbs.values()) URL.revokeObjectURL(u);
  for (const u of S.photos.values()) URL.revokeObjectURL(u);
  S.thumbs.clear();
  S.photos.clear();
  if ('caches' in window) caches.delete(THUMB_CACHE).catch(() => {});
  Object.assign(S, { email: '', folders: {}, catalogId: '', catalog: null, editing: null });
  forgetToken();
  clearFormDraft();
  // The register copy goes; plants still waiting to upload stay, and upload
  // when the same account signs in again.
  try { localStorage.removeItem(EMAIL_KEY); localStorage.removeItem(OFFLINE_KEY); } catch { /* ignore */ }
  $('#account').hidden = true;
  renderBrand();
  showSignin();
}

function wire() {
  renderTypeChips();
  renderUseChips();

  document.addEventListener('click', renewOnTap, true);
  $('#outbox-upload').onclick = onUploadTap;
  $('#btn-signin').onclick = () => {
    ensureToken().then(afterSignIn).catch((e) => toast(e.message, 7000));
  };

  // Account menu
  $('#btn-account').onclick = (e) => {
    e.stopPropagation();
    if ($('#account-menu').hidden) openMenu(); else closeMenu();
  };
  document.addEventListener('click', (e) => {
    if (!$('#account-menu').hidden && !e.target.closest('#account')) closeMenu();
  });
  $('#menu-settings').onclick = openSettings;
  $('#nudge-settings').onclick = () => {
    openSettings();
    setTimeout(() => $('#settings-form').elements.nursery_en.focus(), 50);
  };
  $('#menu-drive').onclick = closeMenu;
  $('#menu-signout').onclick = signOut;

  // Register
  $('#fab').onclick = () => openForm(null);
  $('#empty-add').onclick = () => openForm(null);
  $('#empty-example').onclick = () => { openForm(null); fillExample(); };
  $('#search').oninput = renderList;
  $('#filters').onclick = (e) => {
    const b = e.target.closest('[data-filter]');
    if (!b) return;
    S.filter = b.dataset.filter;
    renderList();
  };
  $('#plant-list').onclick = (e) => {
    const b = e.target.closest('.tag[data-id]');
    if (!b) return;
    if (S.selecting) toggleSelected(b.dataset.id, b);
    else openSheet(b.dataset.id);
  };
  $('#btn-select').onclick = startSelecting;
  $('#select-cancel').onclick = stopSelecting;
  $('#select-all').onclick = () => {
    const visible = filteredPlants();
    const allOn = visible.length > 0 && visible.every((p) => S.selected.has(p.id));
    for (const p of visible) { if (allOn) S.selected.delete(p.id); else S.selected.add(p.id); }
    renderList();
  };
  $('#select-delete').onclick = () => {
    const recs = selectedPlants();
    if (recs.length) confirmDelete(recs, () => stopSelecting());
  };
  $('#select-print').onclick = () => {
    if (needsSignal('Printing signboards')) return;
    const recs = selectedPlants();
    if (recs.length) printSignboards(ensureToken(), recs);
  };
  $('#layout-update').onclick = () => {
    if (S.busy || needsSignal('Updating signboards')) return;
    const all = uploadedOnly(plantsSorted());
    const old = all.filter((p) => (p.layout || 1) < LAYOUT_VERSION);
    if (old.length) { rebuildAll(ensureToken(), old); return; }
    const stale = all.filter(signIsStale);
    if (stale.length) rebuildSigns(ensureToken(), stale);
  };
  $('#btn-print').onclick = () => {
    if (needsSignal('Printing signboards')) return;
    const items = filteredPlants().sort((a, b) => (a.number || 0) - (b.number || 0)); // in the order they were added
    printSignboards(ensureToken(), items);
  };
  $('#sort').onchange = (e) => {
    S.sort = e.target.value;
    try { localStorage.setItem('nqr-sort', S.sort); } catch { /* private mode */ }
    renderList();
  };
  $('#btn-csv').onclick = exportCsv;

  // Sheet
  $('#sheet').addEventListener('click', (e) => { if (e.target.closest('[data-close]')) closeSheet(); });
  $('#sheet-sign').onclick = () => {
    const p = getPlant(S.sheetId);
    if (!p || needsSignal('Downloading the signboard')) return;
    downloadSignboard(ensureToken(), p);
  };
  $('#sheet-share').onclick = () => {
    const p = getPlant(S.sheetId);
    if (p) shareLink(p);
  };
  $('#sheet-delete').onclick = () => {
    const p = getPlant(S.sheetId);
    if (p) confirmDelete([p], backToList);
  };
  $('#sheet-edit').onclick = () => {
    const p = getPlant(S.sheetId);
    if (!p) return;
    S.pendingStamp = null;
    hideSheet();
    openForm(p, { noPush: true });
  };

  // Form
  const form = $('#plant-form');
  form.addEventListener('input', () => { S.dirty = true; updatePreview(); });
  form.addEventListener('change', () => { S.dirty = true; updatePreview(); });
  form.onsubmit = onSubmitPlant;
  $('#photo-empty').onclick = () => $('#in-camera').click();
  $('#btn-camera').onclick = () => $('#in-camera').click();
  $('#btn-gallery').onclick = () => $('#in-gallery').click();
  $('#in-camera').onchange = (e) => onPhotoChosen(e.target);
  $('#in-gallery').onchange = (e) => onPhotoChosen(e.target);
  $('#btn-back').onclick = leaveForm;
  $('#btn-cancel').onclick = leaveForm;
  $('#btn-example').onclick = fillExample;
  document.querySelectorAll('[data-ai]').forEach((b) => { b.onclick = () => askAi(b.dataset.ai); });
  $('#ai-copy').onclick = async () => {
    if (!aiReady()) return;
    toast(await copyText(aiQuestion()) ? 'Question copied. Paste it into any AI chat.' : 'Could not copy. Your browser blocked it.', 5000);
  };
  $('#ai-fill').onclick = fillFromAi;
  if (navigator.clipboard && navigator.clipboard.readText) {
    $('#ai-paste').hidden = false;
    $('#ai-paste').onclick = async () => {
      try {
        $('#ai-answer').value = await navigator.clipboard.readText();
        fillFromAi();
      } catch {
        toast('The browser did not allow reading the clipboard. Long-press the box and choose Paste.', 6000);
      }
    };
  }
  $('#btn-delete').onclick = () => {
    const rec = S.editing && (getPlant(S.editing.id) || S.editing);
    if (rec) confirmDelete([rec], backToList);
  };

  // Settings
  $('#settings-form').onsubmit = onSubmitSettings;
  let pickTimer = 0;
  $('#settings-form').addEventListener('input', (e) => {
    if (!['org_pa', 'org_en', 'nursery_pa', 'nursery_en'].includes(e.target.name)) return;
    clearTimeout(pickTimer);
    pickTimer = setTimeout(() => { renderTemplatePicker(); document.querySelectorAll('#templates .board').forEach(fitBoard); }, 250);
  });
  $('#settings-back').onclick = () => { if (!popNav()) showList(); };
  $('#btn-rebuild').onclick = onRebuildTap;
  $('#btn-cleanup').onclick = onCleanupTap;
  $('#btn-import').onclick = () => { if (!S.busy && !needsSignal('Adding plants from a spreadsheet')) $('#in-import').click(); };
  $('#in-import').onchange = (e) => onImportFile(e.target);

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!$('#confirm').hidden) $('#confirm-cancel').click();
    else if (!$('#account-menu').hidden) closeMenu();
    else if (!$('#sheet').hidden) closeSheet();
  });
  let resizeTimer = 0;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => document.querySelectorAll('.board').forEach(fitBoard), 150);
  });
  window.addEventListener('beforeunload', (e) => {
    if (S.busy || (S.view === 'form' && S.dirty)) { e.preventDefault(); e.returnValue = ''; }
  });
}

function renderHeroBoard() {
  renderBoard($('#hero-board'), {
    name_pa: EXAMPLE_PLANT.name_pa, name_en: EXAMPLE_PLANT.name_en, scientific: EXAMPLE_PLANT.scientific,
    family: EXAMPLE_PLANT.family, type: EXAMPLE_PLANT.type,
  }, { qr: qrSrc('https://drive.google.com/file/d/example-areca-palm/view') });
}

async function init() {
  wire();
  renderHeroBoard();
  loading('Loading…');
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  await loadOutbox();
  let cfg = null;
  try {
    cfg = await (await fetch('/api/config', { cache: 'no-store' })).json();
    try { localStorage.setItem(CONFIG_KEY, JSON.stringify(cfg)); } catch { /* private mode */ }
  } catch {
    try { cfg = JSON.parse(localStorage.getItem(CONFIG_KEY) || 'null'); } catch { cfg = null; }
  }
  if (!cfg) {
    $('#setup-text').textContent = 'Could not reach the app server. Check the internet connection and reload the page. (Open the app once with internet; after that it also opens without signal.)';
    show('setup');
    return;
  }
  S.clientId = cfg.googleClientId;
  if (!S.clientId) { show('setup'); return; }
  const googleReady = await waitForGoogle(navigator.onLine === false ? 300 : 12000).then(() => true, () => false);
  if (googleReady) initGoogle();
  window.addEventListener('online', onConnectionChange);
  window.addEventListener('offline', onConnectionChange);
  setInterval(probeConnection, 45000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || navigator.onLine === false || !tokenFresh()) return;
    if (S.pending.size) syncOutbox();
    // Finish saving small photos if switching away interrupted it.
    setTimeout(keepAllThumbs, 3000);
  });
  renderHeroBoard();
  const saved = loadSession();
  S.email = saved.email;
  const copy = loadOfflineCopy(S.email);
  if (saved.token && saved.exp - Date.now() > 2 * 60 * 1000) {
    S.token = saved.token;
    S.tokenExp = saved.exp;
    if (navigator.onLine === false && copy) { S.offline = true; openFromCopy(copy); return; }
    afterSignIn();
    return;
  }
  // No valid sign-in. Without signal (or without Google's script), work from the copy on this phone.
  if (copy && (navigator.onLine === false || !googleReady)) {
    S.offline = true;
    openFromCopy(copy);
    return;
  }
  showSignin();
}

init();
