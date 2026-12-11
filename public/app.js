/* Nursery QR Signboards: admin web app.
 *
 * Runs in the browser. Google Drive work is done here with the admin's own
 * Google sign-in (scope: drive.file, so the app only sees files it created).
 * The server (/api/*) only turns plant details into PDFs.
 *
 * Drive layout (created on first sign-in):
 *   Nursery QR Signboards/
 *     nursery-catalog.json          list of plants + settings (do not edit by hand)
 *     Plant PDFs (public via QR)/   one PDF per plant, "anyone with the link" can view
 *     Signboards (for printing)/    one signboard PDF per plant
 *     Photos/                       the photo used in each PDF
 */
'use strict';

const DRIVE = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const SCOPES = `${DRIVE_SCOPE} https://www.googleapis.com/auth/userinfo.email`;
const ROOT_NAME = 'Nursery QR Signboards';
const MAX_BOARDS_PER_FILE = 400;
const DEFAULT_SETTINGS = {
  org_en: 'Forest Department',
  org_pa: 'ਜੰਗਲਾਤ ਵਿਭਾਗ',
  nursery_en: 'Forest Nursery',
  nursery_pa: 'ਨਰਸਰੀ',
  sign_size: 'A5',
};
const PLANT_FIELDS = ['name_pa', 'name_en', 'scientific', 'family', 'type', 'desc_pa', 'desc_en'];

const S = {
  clientId: '',
  tokenClient: null,
  token: '',
  tokenExp: 0,
  email: '',
  folders: {},
  catalogId: '',
  catalog: null,
  editing: null,        // plant record being edited, or null for a new plant
  photo: null,          // { blob, changed }
  photoLoading: null,   // Promise while an existing photo downloads
  lastSign: null,       // { blob, name } of the signboard just made
  busy: false,
  warnedNoPhoto: false,
};

// --------------------------------------------------------------------------
// Small helpers
// --------------------------------------------------------------------------
const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad3 = (n) => (n == null || n === '' ? '' : String(n).padStart(3, '0'));
const nowIso = () => new Date().toISOString();
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2));
const pdfUrl = (id) => `https://drive.google.com/file/d/${id}/view`;
const safeName = (s) => String(s || '').replace(/[\\/:*?"<>|\n\r\t]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 150);

class AuthError extends Error {}

function show(view) {
  document.querySelectorAll('.view').forEach((v) => { v.hidden = v.id !== `view-${view}`; });
  window.scrollTo(0, 0);
}

let toastTimer = 0;
function toast(msg, ms = 4000) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  if (ms) toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

function loading(text) {
  $('#loading-text').textContent = text || 'Loading…';
  show('loading');
}

function fileBase(rec) {
  return safeName(`${pad3(rec.number)} - ${rec.name_en}${rec.name_pa ? ' - ' + rec.name_pa : ''}`);
}

function pickPlant(rec, withDescriptions = true) {
  const p = { number: rec.number ?? null };
  for (const f of PLANT_FIELDS) {
    if (!withDescriptions && f.startsWith('desc_')) continue;
    p[f] = rec[f] || '';
  }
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

// Resize a camera photo in the browser so uploads stay small (Vercel accepts up to 4.5 MB).
function compressImage(file, maxDim = 1600, quality = 0.82) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const encode = (dim, q) => {
        const s = Math.min(1, dim / Math.max(img.naturalWidth, img.naturalHeight));
        const w = Math.max(1, Math.round(img.naturalWidth * s));
        const h = Math.max(1, Math.round(img.naturalHeight * s));
        const c = document.createElement('canvas');
        c.width = w; c.height = h;
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        c.toBlob((b) => {
          if (!b) return reject(new Error('The photo could not be processed.'));
          if (b.size > 1_800_000 && dim > 900) return encode(Math.round(dim * 0.8), Math.max(0.6, q - 0.08));
          resolve(b);
        }, 'image/jpeg', q);
      };
      encode(maxDim, quality);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('This photo format is not supported. Please use a JPEG photo.')); };
    img.src = url;
  });
}

// --------------------------------------------------------------------------
// Google sign-in
// --------------------------------------------------------------------------
function waitForGoogle(timeout = 15000) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    (function poll() {
      if (window.google?.accounts?.oauth2) return resolve();
      if (Date.now() - t0 > timeout) return reject(new Error('Google sign-in could not load. Check the internet connection and reload.'));
      setTimeout(poll, 100);
    })();
  });
}

function requestToken() {
  return new Promise((resolve, reject) => {
    S.tokenClient.callback = (resp) => {
      if (resp.error) return reject(new Error(resp.error_description || resp.error));
      if (!google.accounts.oauth2.hasGrantedAllScopes(resp, DRIVE_SCOPE)) {
        return reject(new Error('Please allow access to Google Drive (tick the Drive box on the Google screen) and try again.'));
      }
      S.token = resp.access_token;
      S.tokenExp = Date.now() + (Number(resp.expires_in || 3600) - 60) * 1000;
      resolve(S.token);
    };
    S.tokenClient.error_callback = (err) => {
      const map = {
        popup_closed: 'The Google sign-in window was closed.',
        popup_failed_to_open: 'The browser blocked the Google sign-in window. Allow pop-ups for this site and tap again.',
      };
      reject(new Error(map[err?.type] || err?.message || 'Google sign-in failed.'));
    };
    const opts = { prompt: '' };
    if (S.email) opts.login_hint = S.email;
    S.tokenClient.requestAccessToken(opts);
  });
}

// Call this synchronously at the very start of a tap handler, so a sign-in
// pop-up (if one is needed) is allowed by the browser.
function ensureToken() {
  if (S.token && Date.now() < S.tokenExp - 5 * 60 * 1000) return Promise.resolve(S.token);
  return requestToken();
}

// --------------------------------------------------------------------------
// Google Drive (REST v3)
// --------------------------------------------------------------------------
async function gfetch(url, opts = {}) {
  const headers = Object.assign({ Authorization: `Bearer ${S.token}` }, opts.headers || {});
  const r = await fetch(url, { ...opts, headers });
  if (r.status === 401) {
    S.token = '';
    throw new AuthError('Your Google sign-in has expired. Tap the button again to sign in.');
  }
  if (!r.ok) {
    let msg = '';
    try { const j = await r.json(); msg = j.error?.message || j.detail || ''; } catch { /* not JSON */ }
    const e = new Error(msg || `Google Drive error (${r.status})`);
    e.status = r.status;
    throw e;
  }
  return r;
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
  });
  return r.json();
}

// Update a file in place (keeps its ID and link) or create it if it is missing.
async function upsertFile(id, { name, mimeType, folder, role, plantId, blob }) {
  if (id) {
    try {
      return { ...(await driveUpload({ id, name, mimeType, blob })), replaced: false };
    } catch (e) {
      if (e.status !== 404) throw e;
    }
  }
  const created = await driveUpload({
    name, mimeType, blob, parents: [folder], appProperties: { nqr: role, plant: plantId },
  });
  return { ...created, replaced: Boolean(id) };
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
function normalizeCatalog(c) {
  c = c && typeof c === 'object' ? c : {};
  return {
    version: 1,
    settings: { ...DEFAULT_SETTINGS, ...(c.settings || {}) },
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
  const r = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${S.token}` },
    body: JSON.stringify(payload),
  });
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
async function buildAndUpload(rec, { photoBlob, photoChanged, step = () => {} }) {
  const settings = S.catalog.settings;
  const size = settings.sign_size || 'A5';
  const notes = [];
  const base = fileBase(rec);

  const photo = photoBlob ? await blobToDataUrl(photoBlob) : null;
  const pdfBlob = await apiPdf('/api/plant-pdf', { plant: pickPlant(rec), settings: pickSettings(settings), photo });
  step();

  if (photoBlob && (photoChanged || !rec.photoId)) {
    const ph = await upsertFile(rec.photoId, {
      name: `${base}.jpg`, mimeType: 'image/jpeg', folder: S.folders.photos, role: 'photo', plantId: rec.id, blob: photoBlob,
    });
    rec.photoId = ph.id;
  }
  const pdf = await upsertFile(rec.pdfId, {
    name: `${base}.pdf`, mimeType: 'application/pdf', folder: S.folders.pdfs, role: 'pdf', plantId: rec.id, blob: pdfBlob,
  });
  if (pdf.replaced) {
    notes.push('The old PDF had been deleted from Drive, so a new one was made with a new link. Print a new signboard for this plant.');
  }
  rec.pdfId = pdf.id;
  rec.url = pdfUrl(pdf.id);
  try {
    await makePublic(pdf.id);
  } catch (e) {
    notes.push(`Could not make the PDF public (${e.message}). Visitors will not be able to open it. If this is an office Google account, the administrator may have blocked link sharing.`);
  }
  step();

  const signBlob = await apiPdf('/api/signboards', {
    plants: [{ ...pickPlant(rec, false), url: rec.url }], settings: pickSettings(settings), size,
  });
  const sign = await upsertFile(rec.signId, {
    name: `${base} - signboard.pdf`, mimeType: 'application/pdf', folder: S.folders.signs, role: 'sign', plantId: rec.id, blob: signBlob,
  });
  rec.signId = sign.id;
  rec.signSize = size;
  step();

  return { rec, signBlob, notes };
}

// --------------------------------------------------------------------------
// Progress view
// --------------------------------------------------------------------------
function progress(labels, title = 'Saving…') {
  $('#progress-title').textContent = title;
  $('#steps').innerHTML = labels.map((l) => `<li>${esc(l)}</li>`).join('');
  $('#progress-error').hidden = true;
  $('#progress-actions').hidden = true;
  $('#progress-keep').hidden = false;
  show('progress');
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
    fail(err, backTo = 'form') {
      if (lis[i]) { lis[i].classList.remove('active'); lis[i].classList.add('bad'); }
      $('#progress-error').textContent = err?.message || String(err);
      $('#progress-error').hidden = false;
      $('#progress-actions').hidden = false;
      $('#progress-keep').hidden = true;
      $('#btn-progress-back').onclick = () => show(backTo);
    },
  };
}

// --------------------------------------------------------------------------
// Plant list
// --------------------------------------------------------------------------
function plantsSorted() {
  return Object.values(S.catalog.plants).sort((a, b) => (a.number || 0) - (b.number || 0));
}

function filteredPlants() {
  const q = $('#search').value.trim().toLowerCase();
  if (!q) return plantsSorted();
  return plantsSorted().filter((p) =>
    [p.name_en, p.name_pa, p.scientific, p.family, pad3(p.number)].some((v) => String(v || '').toLowerCase().includes(q)));
}

function renderList() {
  const items = filteredPlants();
  const total = Object.keys(S.catalog.plants).length;
  const q = $('#search').value.trim();
  $('#count').textContent = q ? `${items.length} of ${total} plants` : `${total} plant${total === 1 ? '' : 's'}`;
  $('#btn-print').textContent = `Print signboards (${items.length})`;
  $('#btn-print').disabled = items.length === 0;
  $('#btn-csv').disabled = total === 0;
  $('#empty').hidden = total !== 0;
  $('#plant-list').innerHTML = items.map((p) => `
    <li class="plant">
      <div class="num">${esc(pad3(p.number))}</div>
      <div class="names">
        ${p.name_pa ? `<div class="pa" lang="pa">${esc(p.name_pa)}</div>` : ''}
        <div class="en">${esc(p.name_en)}</div>
        ${p.scientific ? `<div class="sci">${esc(p.scientific)}</div>` : ''}
      </div>
      <div class="acts">
        <a class="btn small" href="${esc(p.url || pdfUrl(p.pdfId))}" target="_blank" rel="noopener">Open PDF</a>
        <button class="btn small" type="button" data-act="sign" data-id="${esc(p.id)}">Signboard</button>
        <button class="btn small ghost" type="button" data-act="edit" data-id="${esc(p.id)}">Edit</button>
      </div>
    </li>`).join('');
}

async function downloadSignboard(tokenP, rec) {
  try {
    await tokenP;
    toast('Getting the signboard…', 0);
    let blob;
    try {
      if (!rec.signId) throw Object.assign(new Error('missing'), { status: 404 });
      blob = await driveBlob(rec.signId);
    } catch (e) {
      if (e.status !== 404) throw e;
      blob = await apiPdf('/api/signboards', {
        plants: [{ ...pickPlant(rec, false), url: rec.url || pdfUrl(rec.pdfId) }],
        settings: pickSettings(S.catalog.settings),
        size: S.catalog.settings.sign_size || 'A5',
      });
    }
    downloadBlob(blob, `${fileBase(rec)} - signboard.pdf`);
    toast('Signboard downloaded.');
  } catch (e) {
    toast(e.message, 7000);
  }
}

async function printSignboards(tokenP, items) {
  try {
    await tokenP;
    const size = S.catalog.settings.sign_size || 'A5';
    for (let i = 0; i < items.length; i += MAX_BOARDS_PER_FILE) {
      const chunk = items.slice(i, i + MAX_BOARDS_PER_FILE);
      toast(`Making ${chunk.length} signboard${chunk.length === 1 ? '' : 's'}…`, 0);
      const blob = await apiPdf('/api/signboards', {
        plants: chunk.map((p) => ({ ...pickPlant(p, false), url: p.url || pdfUrl(p.pdfId) })),
        settings: pickSettings(S.catalog.settings),
        size,
      });
      const from = pad3(chunk[0].number);
      const to = pad3(chunk[chunk.length - 1].number);
      downloadBlob(blob, `Signboards ${size} - ${from} to ${to}.pdf`);
    }
    toast('Done. Each page is one signboard at actual size.');
  } catch (e) {
    toast(e.message, 7000);
  }
}

function exportCsv() {
  const cols = [
    ['Number', (p) => pad3(p.number)], ['Punjabi name', (p) => p.name_pa], ['English name', (p) => p.name_en],
    ['Scientific name', (p) => p.scientific], ['Family', (p) => p.family], ['Type', (p) => p.type],
    ['Plant PDF link (QR)', (p) => p.url || pdfUrl(p.pdfId)],
    ['Signboard file', (p) => (p.signId ? pdfUrl(p.signId) : '')],
    ['Last updated', (p) => (p.updatedAt || '').slice(0, 10)],
  ];
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [cols.map((c) => cell(c[0])).join(',')];
  for (const p of plantsSorted()) lines.push(cols.map((c) => cell(c[1](p))).join(','));
  // BOM so Excel shows Punjabi correctly
  downloadBlob(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }), 'Nursery plants.csv');
}

// --------------------------------------------------------------------------
// Add / edit form
// --------------------------------------------------------------------------
function setPhotoPreview(blob) {
  const img = $('#photo-preview');
  if (img.dataset.url) URL.revokeObjectURL(img.dataset.url);
  if (!blob) {
    img.hidden = true;
    img.removeAttribute('src');
    $('#photo-empty').hidden = false;
    $('#photo-empty').textContent = 'No photo yet';
    return;
  }
  const url = URL.createObjectURL(blob);
  img.dataset.url = url;
  img.src = url;
  img.hidden = false;
  $('#photo-empty').hidden = true;
}

function openForm(rec) {
  S.editing = rec || null;
  S.photo = null;
  S.photoLoading = null;
  S.warnedNoPhoto = false;
  const form = $('#plant-form');
  form.reset();
  for (const f of PLANT_FIELDS) form.elements[f].value = rec ? rec[f] || '' : '';
  $('#form-title').textContent = rec ? 'Edit plant' : 'Add plant';
  $('#form-number').hidden = !rec;
  $('#form-number').textContent = rec ? `No. ${pad3(rec.number)}` : '';
  $('#danger').hidden = !rec;
  $('#btn-delete').classList.remove('armed');
  $('#btn-delete').textContent = 'Delete this plant';
  $('#form-warning').hidden = true;
  setPhotoPreview(null);

  if (rec?.photoId) {
    $('#photo-empty').hidden = false;
    $('#photo-empty').textContent = 'Loading photo…';
    const id = rec.photoId;
    S.photoLoading = driveBlob(id)
      .then((blob) => {
        if (S.editing?.photoId === id && !S.photo) {
          S.photo = { blob, changed: false };
          setPhotoPreview(blob);
        }
      })
      .catch(() => { if (!S.photo) $('#photo-empty').textContent = 'Photo not found in Drive. Take a new one.'; })
      .finally(() => { S.photoLoading = null; });
  }
  show('form');
}

async function onPhotoChosen(input) {
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  $('#photo-empty').hidden = false;
  $('#photo-empty').textContent = 'Preparing photo…';
  try {
    const blob = await compressImage(file);
    S.photo = { blob, changed: true };
    setPhotoPreview(blob);
    $('#form-warning').hidden = true;
  } catch (e) {
    $('#photo-empty').textContent = 'No photo yet';
    toast(e.message, 6000);
  }
}

function readForm() {
  const form = $('#plant-form');
  const data = {};
  for (const f of PLANT_FIELDS) data[f] = form.elements[f].value.trim();
  return data;
}

function onSubmitPlant(ev) {
  ev.preventDefault();
  if (S.busy) return;
  const data = readForm();
  if (!data.name_en) {
    toast('Please type the English name.');
    $('#plant-form').elements.name_en.focus();
    return;
  }
  if (!S.photo && !S.photoLoading && !S.warnedNoPhoto) {
    S.warnedNoPhoto = true;
    $('#form-warning').textContent = 'No photo added. Tap "Save & make PDF" again to save without a photo.';
    $('#form-warning').hidden = false;
    return;
  }
  const tokenP = ensureToken(); // must run inside the tap
  savePlant(tokenP, data);
}

async function savePlant(tokenP, data) {
  S.busy = true;
  const steps = progress(['Checking Google sign-in', 'Making the plant PDF', 'Saving to Google Drive', 'Making the signboard', 'Updating the plant list']);
  try {
    await tokenP;
    steps.next();

    const existing = S.editing;
    let number = existing?.number;
    if (number == null) number = (await fetchCatalog()).nextNumber;
    const rec = {
      ...(existing || {}),
      ...data,
      id: existing?.id || newId(),
      number,
      createdAt: existing?.createdAt || nowIso(),
      updatedAt: nowIso(),
    };
    if (S.photoLoading) await S.photoLoading;

    const result = await buildAndUpload(rec, {
      photoBlob: S.photo?.blob || null,
      photoChanged: Boolean(S.photo?.changed),
      step: () => steps.next(),
    });

    await mutateCatalog((c) => {
      c.plants[result.rec.id] = result.rec;
      c.nextNumber = Math.max(c.nextNumber, number + 1);
    });
    steps.next();
    S.editing = result.rec;
    showDone(result);
  } catch (e) {
    console.error(e);
    steps.fail(e, 'form');
  } finally {
    S.busy = false;
  }
}

function showDone({ rec, signBlob, notes }) {
  $('#done-name').innerHTML = `${esc(pad3(rec.number))} · ${rec.name_pa ? `<span lang="pa">${esc(rec.name_pa)}</span> · ` : ''}${esc(rec.name_en)}`;
  $('#done-pdf').href = rec.url;
  $('#done-notes').innerHTML = notes.map((n) => `<li>${esc(n)}</li>`).join('');
  S.lastSign = { blob: signBlob, name: `${fileBase(rec)} - signboard.pdf` };
  show('done');
}

function onDeleteTap() {
  const btn = $('#btn-delete');
  if (!btn.classList.contains('armed')) {
    btn.classList.add('armed');
    btn.textContent = 'Tap again to delete';
    setTimeout(() => { btn.classList.remove('armed'); btn.textContent = 'Delete this plant'; }, 5000);
    return;
  }
  const rec = S.editing;
  if (!rec || S.busy) return;
  const tokenP = ensureToken();
  deletePlant(tokenP, rec);
}

async function deletePlant(tokenP, rec) {
  S.busy = true;
  const steps = progress(['Checking Google sign-in', 'Moving files to Drive trash', 'Updating the plant list'], 'Deleting…');
  try {
    await tokenP;
    steps.next();
    await Promise.all([trashFile(rec.pdfId), trashFile(rec.signId), trashFile(rec.photoId)]);
    steps.next();
    await mutateCatalog((c) => { delete c.plants[rec.id]; });
    steps.next();
    renderList();
    show('list');
    toast('Deleted. The files stay in Drive trash for 30 days if you need them back.', 6000);
  } catch (e) {
    steps.fail(e, 'form');
  } finally {
    S.busy = false;
  }
}

// --------------------------------------------------------------------------
// Settings
// --------------------------------------------------------------------------
function openSettings() {
  const form = $('#settings-form');
  const st = S.catalog.settings;
  for (const k of Object.keys(DEFAULT_SETTINGS)) form.elements[k].value = st[k] ?? DEFAULT_SETTINGS[k];
  $('#drive-folder-link').href = `https://drive.google.com/drive/folders/${S.folders.root}`;
  show('settings');
}

function onSubmitSettings(ev) {
  ev.preventDefault();
  const form = $('#settings-form');
  const next = {};
  for (const k of Object.keys(DEFAULT_SETTINGS)) next[k] = form.elements[k].value.trim();
  const tokenP = ensureToken();
  (async () => {
    try {
      await tokenP;
      loading('Saving settings…');
      await mutateCatalog((c) => { c.settings = { ...c.settings, ...next }; });
      renderList();
      show('list');
      const n = Object.keys(S.catalog.plants).length;
      toast(n ? 'Settings saved. New plants use them now. Use Settings → Rebuild all to update existing files.' : 'Settings saved.', 7000);
    } catch (e) {
      show('settings');
      toast(e.message, 7000);
    }
  })();
}

function onRebuildTap() {
  if (S.busy) return;
  const items = plantsSorted();
  if (!items.length) { toast('No plants yet.'); return; }
  const tokenP = ensureToken();
  rebuildAll(tokenP, items);
}

async function rebuildAll(tokenP, items) {
  S.busy = true;
  const steps = progress(['Checking Google sign-in', `Rebuilding 0 of ${items.length}`, 'Updating the plant list'], 'Rebuilding all files…');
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
      res.notes.forEach((n) => notes.push(`${pad3(rec.number)} ${rec.name_en}: ${n}`));
    }
    steps.next();
    await mutateCatalog((c) => {
      for (const r of updated) {
        if (!c.plants[r.id]) continue;
        const { pdfId, signId, photoId, url, signSize } = r;
        Object.assign(c.plants[r.id], { pdfId, signId, photoId, url, signSize, rebuiltAt: nowIso() });
      }
    });
    steps.next();
    renderList();
    show('list');
    toast(notes.length ? `Rebuilt, with ${notes.length} warning(s): ${notes.join(' | ')}` : `All ${items.length} plants rebuilt.`, 9000);
  } catch (e) {
    if (updated.length) {
      try {
        await mutateCatalog((c) => {
          for (const r of updated) if (c.plants[r.id]) Object.assign(c.plants[r.id], { pdfId: r.pdfId, signId: r.signId, photoId: r.photoId, url: r.url });
        });
      } catch { /* keep the original error */ }
    }
    steps.fail(new Error(`${e.message} (${updated.length} of ${items.length} done; you can run Rebuild all again).`), 'settings');
  } finally {
    S.busy = false;
  }
}

// --------------------------------------------------------------------------
// Start-up and wiring
// --------------------------------------------------------------------------
async function afterSignIn() {
  loading('Opening your Google Drive folder…');
  try {
    try {
      const info = await (await gfetch('https://www.googleapis.com/oauth2/v3/userinfo')).json();
      S.email = info.email || '';
    } catch (e) { if (e instanceof AuthError) throw e; }
    await setupDrive();
    $('#who-email').textContent = S.email || 'Signed in';
    $('#who').hidden = false;
    renderList();
    show('list');
  } catch (e) {
    console.error(e);
    show('signin');
    toast(e.message, 8000);
  }
}

function signOut() {
  try { if (S.token) google.accounts.oauth2.revoke(S.token, () => {}); } catch { /* ignore */ }
  Object.assign(S, { token: '', tokenExp: 0, email: '', folders: {}, catalogId: '', catalog: null, editing: null });
  $('#who').hidden = true;
  show('signin');
}

function wire() {
  $('#btn-signin').onclick = () => {
    ensureToken().then(afterSignIn).catch((e) => toast(e.message, 7000));
  };
  $('#btn-signout').onclick = signOut;

  $('#btn-add').onclick = () => openForm(null);
  $('#search').oninput = renderList;
  $('#btn-print').onclick = () => printSignboards(ensureToken(), filteredPlants());
  $('#btn-csv').onclick = exportCsv;
  $('#btn-settings').onclick = openSettings;
  $('#plant-list').onclick = (ev) => {
    const btn = ev.target.closest('button[data-act]');
    if (!btn) return;
    const rec = S.catalog.plants[btn.dataset.id];
    if (!rec) return;
    if (btn.dataset.act === 'edit') openForm(rec);
    if (btn.dataset.act === 'sign') downloadSignboard(ensureToken(), rec);
  };

  $('#btn-camera').onclick = () => $('#in-camera').click();
  $('#btn-gallery').onclick = () => $('#in-gallery').click();
  $('#in-camera').onchange = (e) => onPhotoChosen(e.target);
  $('#in-gallery').onchange = (e) => onPhotoChosen(e.target);
  $('#plant-form').onsubmit = onSubmitPlant;
  $('#btn-cancel').onclick = () => { renderList(); show('list'); };
  $('#btn-delete').onclick = onDeleteTap;

  $('#done-sign').onclick = () => { if (S.lastSign) downloadBlob(S.lastSign.blob, S.lastSign.name); };
  $('#done-next').onclick = () => openForm(null);
  $('#done-list').onclick = () => { renderList(); show('list'); };

  $('#settings-form').onsubmit = onSubmitSettings;
  $('#settings-cancel').onclick = () => show('list');
  $('#btn-rebuild').onclick = onRebuildTap;

  window.addEventListener('beforeunload', (e) => {
    if (S.busy) { e.preventDefault(); e.returnValue = ''; }
  });
}

async function init() {
  wire();
  loading('Loading…');
  let cfg;
  try {
    cfg = await (await fetch('/api/config', { cache: 'no-store' })).json();
  } catch {
    $('#setup-text').textContent = 'Could not reach the app server. Check the internet connection and reload the page.';
    show('setup');
    return;
  }
  S.clientId = cfg.googleClientId;
  if (!S.clientId) { show('setup'); return; }
  try {
    await waitForGoogle();
  } catch (e) {
    $('#setup-text').textContent = e.message;
    show('setup');
    return;
  }
  S.tokenClient = google.accounts.oauth2.initTokenClient({
    client_id: S.clientId,
    scope: SCOPES,
    callback: () => {},
  });
  show('signin');
}

init();
