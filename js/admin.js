// ===== Helpers =====
const $ = id => document.getElementById(id);
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const MAX_FILES = 30;
const MAX_BYTES = 500 * 1024 * 1024;
const REFRESH_MS = 15000;
const DRAFT_KEY = 'monocross.admin.draft';
const STATUS_LABELS = { released: 'Released', in_development: 'In development' };
const PLATFORM_LABELS = { windows: 'Windows (.exe)', android: 'Android (.apk)' };
const PLATFORM_ICONS = { windows: 'monitor', android: 'smartphone' };
const ACTIVITY = {
  'update.published': { label: 'Published update', icon: 'send' },
  'update.deleted': { label: 'Deleted update', icon: 'trash-2' },
  'game.updated': { label: 'Saved game', icon: 'gamepad-2' },
};
const FILE_STATUS = { ready: 'Ready', uploading: 'Uploading', done: 'Uploaded', failed: 'Failed' };

let rows = [];
let selected = [];
let mediaFiles = [];
let mediaLoaded = false;
let formDirty = false;
let lastGamesJson = '';
let lastListJson = '';
let draftTimer = null;
let draftGame = '';
let fieldCounter = 0;
let devSort = 'newest';
let mediaType = '';

function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function iconEl(name) {
  const node = document.createElement('i');
  node.dataset.lucide = name;
  node.setAttribute('aria-hidden', 'true');
  return node;
}

function refreshIcons() {
  if (window.lucide && typeof window.lucide.createIcons === 'function') window.lucide.createIcons();
}

function pad(n) { return String(n).padStart(2, '0'); }

function today() {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 10);
}

function formatBytes(bytes) {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return value.toFixed(unit === 0 ? 0 : 1) + ' ' + units[unit];
}

function formatDay(iso) {
  return new Date(iso + 'T00:00:00').toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

function formatMoment(value) {
  return new Date(value).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
}

function byNewest(a, b) {
  return b.date.localeCompare(a.date) || b.version.localeCompare(a.version, undefined, { numeric: true });
}

function setBusy(button, busy) {
  button.disabled = busy;
  if (busy) button.setAttribute('aria-busy', 'true');
  else button.removeAttribute('aria-busy');
}

function setButton(button, icon, text) {
  button.replaceChildren(iconEl(icon), document.createTextNode(text));
  refreshIcons();
}

// Briefly shows a success state on a button, then restores its original content.
function flash(button, icon, text, restore) {
  const original = [...button.childNodes];
  setButton(button, icon, text);
  button.classList.add('flash');
  setTimeout(() => {
    button.classList.remove('flash');
    button.replaceChildren(...original);
    refreshIcons();
    if (restore) restore();
  }, 1800);
}

function showMessage(target, text, type = '') {
  const node = typeof target === 'string' ? $(target) : target;
  node.hidden = !text;
  node.textContent = text;
  node.className = 'msg' + (type ? ' ' + type : '');
}

function toast(text, type = 'ok') {
  const node = make('div', 'toast ' + type);
  node.append(iconEl(type === 'err' ? 'triangle-alert' : 'circle-check'), make('span', '', text));
  $('toasts').append(node);
  refreshIcons();
  setTimeout(() => {
    node.classList.add('out');
    setTimeout(() => node.remove(), 350);
  }, 4200);
}

// Promise-based confirmation dialog. Resolves true only when the confirm button is pressed.
function confirmAction({ title, text, label = 'Delete', icon = 'trash-2' }) {
  const dialog = $('confirmDialog');
  const ok = $('confirmOk');
  const cancel = $('confirmCancel');
  $('confirmTitle').textContent = title;
  $('confirmText').textContent = text;
  ok.textContent = label;
  $('confirmIcon').replaceChildren(iconEl(icon));
  refreshIcons();
  return new Promise(resolve => {
    let settled = false;
    const finish = value => {
      if (settled) return;
      settled = true;
      resolve(value);
      if (dialog.open) dialog.close();
    };
    ok.onclick = () => finish(true);
    cancel.onclick = () => finish(false);
    dialog.onclick = event => { if (event.target === dialog) finish(false); };
    dialog.addEventListener('close', () => finish(false), { once: true });
    dialog.showModal();
    cancel.focus();
  });
}

function countUp(node, to) {
  const from = Number(node.dataset.value || 0);
  node.dataset.value = String(to);
  if (reduce || from === to) { node.textContent = String(to); return; }
  const start = performance.now();
  const duration = 700;
  const step = now => {
    const t = Math.min(1, (now - start) / duration);
    const eased = 1 - Math.pow(1 - t, 3);
    node.textContent = String(Math.round(from + (to - from) * eased));
    if (t < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function skeletons(count) {
  return Array.from({ length: count }, () => make('div', 'skel'));
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
  });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401 && path !== '/api/session') {
    showLogin();
    throw new Error('Your session has expired. Please sign in again.');
  }
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}

function field(labelText, control) {
  fieldCounter += 1;
  control.id = control.id || 'field-' + fieldCounter;
  const label = make('label', '', labelText);
  label.htmlFor = control.id;
  const wrap = make('div', 'field');
  wrap.append(label, control);
  return wrap;
}

function withIcon(name, control) {
  const wrap = make('div', 'input-wrap');
  const icon = iconEl(name);
  icon.classList.add('lead');
  wrap.append(icon, control);
  return wrap;
}

// ===== Sign in / out =====
function showLogin() {
  $('panelView').hidden = true;
  $('loginView').hidden = false;
  refreshIcons();
}

function showPanel() {
  showUpdateCode();
  $('loginView').hidden = true;
  $('panelView').hidden = false;
  if (!$('date').value) $('date').value = today();
  restoreDraft();
  placeIndicators();
  loadGames();
  loadAds();
  loadList();
  loadActivity();
  loadMedia();
  refreshIcons();
}

function shakeLogin() {
  const card = document.querySelector('.login-card');
  card.classList.remove('shake');
  void card.offsetWidth;
  card.classList.add('shake');
}

// ===== Games =====
function readPlatform(block) {
  return {
    available: block.querySelector('[data-field="available"]').checked,
    url: block.querySelector('[data-field="url"]').value.trim(),
    version: block.querySelector('[data-field="version"]').value.trim(),
  };
}

// ===== Games and ads =====
const BANNER_LIMIT = 50 * 1024 * 1024;
const AD_LIMIT = 10 * 1024 * 1024;
let games = [];
let editingGame = null;
let gameMediaDraft = [];
let gameBaseline = '';
let editingAd = null;
let adImageFile = null;

function assetSrc(src) {
  return src;
}

function statusLabel(status) {
  return status === 'in_development' ? 'In development' : 'Released';
}

function gameMedia(game) {
  const media = make('div', 'game-tile-media');
  const cover = (game.media && game.media[0]) || game.banner;
  if (cover && cover.src) {
    if (cover.type === 'video') {
      const video = document.createElement('video'); video.src = assetSrc(cover.src); if (cover.poster) video.poster = cover.poster;
      video.muted = true; video.loop = true; video.playsInline = true; video.preload = 'metadata';
      media.append(video); media.addEventListener('pointerenter', () => video.play().catch(() => {})); media.addEventListener('pointerleave', () => video.pause());
    } else { const img = document.createElement('img'); img.src = assetSrc(cover.src); img.alt = ''; img.loading = 'lazy'; media.append(img); }
  } else media.append(iconEl('gamepad-2'));
  return media;
}
function gameTile(game, index) {
  const tile = make('article', 'game-tile');
  tile.style.setProperty('--delay', Math.min(index, 12) * 50 + 'ms');
  const body = make('div', 'game-tile-body');
  const head = make('div', 'game-tile-head');
  head.append(make('h3', '', game.name), make('span', 'pill code', game.id));
  const meta = make('div', 'entry-meta');
  meta.append(
    make('span', 'pill ' + (game.status === 'released' ? 'ok' : 'accent'), statusLabel(game.status)),
    make('span', '', game.updates.length + (game.updates.length === 1 ? ' update' : ' updates')),
  );
  if (game.ageRating) meta.append(make('span', 'pill', game.ageRating === 'L' ? 'L' : game.ageRating + '+'));
  if (game.platforms && game.platforms.web && game.platforms.web.available) meta.append(make('span', 'pill accent', 'Web'));
  if (game.archived) meta.append(make('span', 'pill warn', 'Archived'));
  body.append(head, meta, make('p', 'game-tile-desc', game.description || 'No description yet.'));

  const actions = make('div', 'game-tile-actions');
  const edit = make('button', 'btn btn-secondary btn-sm');
  edit.type = 'button';
  edit.append(iconEl('pencil'), document.createTextNode('Edit'));
  edit.addEventListener('click', () => openGameDialog(game));
  const archive = make('button', 'btn btn-secondary btn-sm');
  archive.type = 'button';
  archive.append(iconEl(game.archived ? 'rotate-ccw' : 'archive'), document.createTextNode(game.archived ? 'Restore' : 'Archive'));
  archive.addEventListener('click', () => toggleArchive(game));
  actions.append(edit, archive);
  body.append(actions);
  tile.append(gameMedia(game), body);
  return tile;
}

function renderGameTiles() {
  const box = $('gamesBox');
  const query = ($('gamesSearch') ? $('gamesSearch').value : '').trim().toLowerCase();
  const status = $('gamesStatusFilter') ? $('gamesStatusFilter').value : 'all';
  const sort = $('gamesSort') ? $('gamesSort').value : 'name';
  const visible = games.filter(game => (!query || (game.name + ' ' + (game.description || '')).toLowerCase().includes(query)) && (status === 'all' || game.status === status));
  if (!visible.length) { box.replaceChildren(emptyState('search', games.length ? 'No games match these filters.' : 'No games yet. Use New game to add the first one.')); return; }
  const rank = { confirmed:0, estimated:1, custom:2, tba:3 };
  visible.sort((a,b) => sort === 'release' ? rank[(a.release || {}).type || 'tba'] - rank[(b.release || {}).type || 'tba'] || a.name.localeCompare(b.name) : sort === 'development' ? (a.status === b.status ? a.name.localeCompare(b.name) : a.status === 'in_development' ? -1 : 1) : a.name.localeCompare(b.name));
  box.replaceChildren(...visible.map(gameTile)); refreshIcons();
}

function adminReleaseText(release) {
  const r = release || { type: 'tba' };
  const fmt = value => value ? new Intl.DateTimeFormat('en-US', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(value + 'T00:00:00Z')).toUpperCase() : '';
  if (r.type === 'confirmed' && r.date) return 'CONFIRMED · ' + fmt(r.date);
  if (r.type === 'estimated' && r.date) return 'ESTIMATED · ' + fmt(r.date);
  if (r.type === 'estimated' && r.start && r.end) return 'ESTIMATED · ' + fmt(r.start) + ' TO ' + fmt(r.end);
  if (r.type === 'estimated' && r.quarter) return 'ESTIMATED · Q' + r.quarter + ' ' + r.year;
  if (r.type === 'estimated' && r.year) return 'ESTIMATED · ' + r.year;
  return r.type === 'custom' ? (r.label || 'TBA') : 'TBA';
}
function renderReleaseAdmin() {
  const list = $('releaseAdminList'); if (!list) return;
  const filter = $('releaseFilter') ? $('releaseFilter').value : 'all';
  const sorted = [...games].filter(game => filter === 'all' || (filter === 'upcoming' ? game.status === 'in_development' : ((game.release || { type: 'tba' }).type === filter)));
  const rank = { confirmed: 0, estimated: 1, custom: 2, tba: 3 };
  sorted.sort((a,b) => (rank[(a.release || {}).type || 'tba'] - rank[(b.release || {}).type || 'tba']) || a.name.localeCompare(b.name));
  if (!sorted.length) { list.replaceChildren(make('li', 'hint', 'No releases match this filter.')); return; }
  list.replaceChildren(...sorted.map(game => {
    const row = make('li', 'release-admin-row'); const info = make('div', 'release-admin-info');
    info.append(make('strong', '', game.name), make('span', 'pill ' + (((game.release || {}).type === 'confirmed') ? 'ok' : 'accent'), adminReleaseText(game.release)));
    const edit = make('button', 'btn btn-secondary btn-sm', 'Edit release'); edit.type = 'button'; edit.addEventListener('click', () => openGameDialog(game));
    row.append(info, edit); return row;
  })); refreshIcons();
}

async function loadGames() {
  const box = $('gamesBox');
  if (!box.children.length) box.replaceChildren(...skeletons(2));
  try {
    const response = await fetch('/api/devlog?t=' + Date.now(), { cache: 'no-store' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Could not load games');
    const json = JSON.stringify(data.games || []);
    if (json === lastGamesJson && box.children.length) return;
    lastGamesJson = json;
    games = data.games || [];
    renderGameTiles();
    renderReleaseAdmin();
    const current = $('game').value || draftGame;
    $('game').replaceChildren(...games.map(game => new Option(game.name, game.id)));
    if (current) $('game').value = current;
    fillGameFilter();
    updateSummary();
    refreshIcons();
  } catch (err) {
    if (!box.children.length) box.replaceChildren(emptyState('triangle-alert', err.message));
    refreshIcons();
  }
}

function openGameDialog(game) {
  editingGame = game || null;
  gameMediaDraft = (game && (game.media || (game.banner ? [game.banner] : [])) || []).map(item => ({ ...item, poster: item.posterPath || '', posterSrc: item.poster || '', existing: true }));
  $('gameTitle').textContent = game ? 'Edit ' + game.name : 'New game';
  $('gName').value = game ? game.name : ''; $('gDescription').value = game ? game.description : '';
  $('gStatus').value = game ? game.status : 'in_development';
  $('gAgeRating').value = game && game.ageRating ? game.ageRating : '';
  const platforms = (game && game.platforms) || {};
  $('gWindowsOn').checked = Boolean(platforms.windows && platforms.windows.available); $('gWindowsUrl').value = platforms.windows ? platforms.windows.url : ''; $('gWindowsVersion').value = platforms.windows ? platforms.windows.version : '';
  $('gAndroidOn').checked = Boolean(platforms.android && platforms.android.available); $('gAndroidUrl').value = platforms.android ? platforms.android.url : ''; $('gAndroidVersion').value = platforms.android ? platforms.android.version : '';
  $('gWebOn').checked = Boolean(platforms.web && platforms.web.available); $('gWebUrl').value = platforms.web ? platforms.web.url : ''; $('gWebVersion').value = platforms.web ? platforms.web.version : '';
  const release = game && game.release ? game.release : { type: 'tba' };
  $('gReleaseType').value = release.type || 'tba'; $('gReleaseDate').value = release.date || ''; $('gReleaseStart').value = release.start || ''; $('gReleaseEnd').value = release.end || '';
  $('gReleaseQuarter').value = release.quarter ? String(release.quarter) : ''; $('gReleaseYear').value = release.year || ''; $('gReleaseLabel').value = release.label || '';
  $('gEditions').value = editionsToText(game);
  fillLauncher(game);
  $('gMediaFile').value = ''; $('gMediaFileName').textContent = 'Add images or videos'; renderGameMediaEditor(); updateReleaseFields();
  $('gDelete').hidden = !game; showMessage('gStatusMsg', ''); $('gameDialog').showModal(); gameBaseline = gameFormSnapshot(); refreshIcons();
}
function gameFormSnapshot() {
  const ids = ['gName','gDescription','gStatus','gAgeRating','gWindowsOn','gWindowsUrl','gWindowsVersion','gAndroidOn','gAndroidUrl','gAndroidVersion','gWebOn','gWebUrl','gWebVersion','gReleaseType','gReleaseDate','gReleaseStart','gReleaseEnd','gReleaseQuarter','gReleaseYear','gReleaseLabel','gEditions','lSupported','lRequirements','lInstallSize','lDownloadSize','lManifest'];
  return JSON.stringify({ launcherPlatforms: [...document.querySelectorAll('input[name="launcherPlatform"]:checked')].map(input => input.value), fields: ids.map(id => { const node = $(id); return node.type === 'checkbox' ? node.checked : node.value; }), media: gameMediaDraft.map(item => ({ path: item.path || '', name: item.file && item.file.name || '', alt: item.alt || '', poster: item.poster || '', posterName: item.posterFile && item.posterFile.name || '' })) });
}
function renderGameMediaEditor() {
  const list = $('gMediaItems');
  list.replaceChildren(...gameMediaDraft.map((item, index) => {
    const row = make('li', 'game-media-row'); const preview = make('div', 'game-media-thumb');
    const src = item.file ? item.previewUrl : item.src;
    if (src && item.type === 'video') { const video = document.createElement('video'); video.src = src; if (item.posterFile) { if (!item.posterPreviewUrl) item.posterPreviewUrl = URL.createObjectURL(item.posterFile); video.poster = item.posterPreviewUrl; } else if (item.posterSrc) video.poster = item.posterSrc; video.muted = true; video.playsInline = true; video.preload = 'metadata'; preview.append(video); }
    else if (src) { const img = document.createElement('img'); img.src = src; img.alt = ''; preview.append(img); } else preview.append(iconEl(item.type === 'video' ? 'film' : 'image'));
    const details = make('div', 'game-media-details'); const label = make('div', 'game-media-label');
    label.append(make('strong', '', item.file ? item.file.name : (item.type === 'video' ? 'Video' : 'Image')), make('span', 'pill ' + (index === 0 ? 'accent' : ''), index === 0 ? 'Featured' : String(index + 1).padStart(2, '0')));
    const altWrap = make('label', 'field game-media-alt'); altWrap.append(document.createTextNode('Alt text')); const alt = document.createElement('input'); alt.type = 'text'; alt.maxLength = 180; alt.value = item.alt || ''; alt.placeholder = item.type === 'image' ? 'Describe this image' : 'Optional accessible label'; alt.setAttribute('aria-label', 'Alt text for media ' + (index + 1)); alt.addEventListener('input', () => { gameMediaDraft[index].alt = alt.value; }); altWrap.append(alt); details.append(label, altWrap);
    if (item.type === 'video') {
      const posterLabel = make('label', 'poster-pick', item.poster || item.posterFile ? 'Poster attached' : 'Add video poster');
      const posterInput = document.createElement('input'); posterInput.type = 'file'; posterInput.accept = 'image/png,image/jpeg,image/webp,image/gif'; posterInput.setAttribute('aria-label', 'Choose poster image for video ' + (index + 1));
      posterInput.addEventListener('change', () => { const file = posterInput.files[0]; if (!file) return; if (!file.type.startsWith('image/') || file.size > BANNER_LIMIT) { showMessage('gStatusMsg', 'Posters must be a supported image under 50 MB.', 'err'); return; } gameMediaDraft[index].posterFile = file; gameMediaDraft[index].poster = ''; gameMediaDraft[index].posterSrc = ''; gameMediaDraft[index].posterPreviewUrl = URL.createObjectURL(file); renderGameMediaEditor(); });
      posterLabel.append(posterInput); details.append(posterLabel);
    }
    const actions = make('div', 'game-media-actions');
    [['↑','Move up','up'],['↓','Move down','down'],['×','Remove media','remove']].forEach(([text,labelText,action]) => { const button=make('button','icon-btn',text); button.type='button'; button.setAttribute('aria-label',labelText); button.disabled=(action==='up'&&index===0)||(action==='down'&&index===gameMediaDraft.length-1); button.dataset.mediaAction=action; button.dataset.mediaIndex=String(index); actions.append(button); });
    row.append(preview, details, actions); return row;
  })); refreshIcons();
}
function updateReleaseFields() {
  const type = $('gReleaseType').value;
  document.querySelectorAll('.release-date-field').forEach(node => node.hidden = type !== 'confirmed' && type !== 'estimated');
  document.querySelectorAll('.release-window-field,.release-period-field').forEach(node => node.hidden = type !== 'estimated');
  document.querySelectorAll('.release-label-field').forEach(node => node.hidden = type !== 'custom');
  $('releaseHelp').textContent = type === 'confirmed' ? 'Only use this state when the date is officially locked.' : type === 'estimated' ? 'Every date or window in this state is explicitly labelled ESTIMATED.' : type === 'custom' ? 'Use a short, clear label. It will be shown exactly as entered.' : 'TBA is safe by default. No countdown is shown.';
}
$('gReleaseType').addEventListener('change', updateReleaseFields);
$('gMediaFile').addEventListener('change', event => {
  const files = [...event.target.files]; const remaining = Math.max(0, 20 - gameMediaDraft.length);
  for (const file of files.slice(0, remaining)) {
    if (!BANNER_TYPES.includes(file.type)) { showMessage('gStatusMsg', file.name + ' is not a supported image or video.', 'err'); continue; }
    if (file.size > BANNER_LIMIT) { showMessage('gStatusMsg', file.name + ' is larger than 50 MB.', 'err'); continue; }
    gameMediaDraft.push({ file, previewUrl: URL.createObjectURL(file), type: file.type.startsWith('video/') ? 'video' : 'image', alt: file.type.startsWith('image/') ? file.name.replace(/\.[^.]+$/, '') : '' });
  }
  if (files.length > remaining) showMessage('gStatusMsg', 'A game can have up to 20 media items.', 'err');
  $('gMediaFileName').textContent = gameMediaDraft.length ? gameMediaDraft.length + ' media item' + (gameMediaDraft.length === 1 ? '' : 's') : 'Add images or videos'; renderGameMediaEditor();
});
$('gMediaItems').addEventListener('click', event => {
  const button = event.target.closest('[data-media-action]'); if (!button) return;
  const index = Number(button.dataset.mediaIndex), action = button.dataset.mediaAction;
  if (action === 'remove') { const [removed] = gameMediaDraft.splice(index, 1); if (removed && removed.previewUrl) URL.revokeObjectURL(removed.previewUrl); }
  else { const target = index + (action === 'up' ? -1 : 1); if (target >= 0 && target < gameMediaDraft.length) [gameMediaDraft[index], gameMediaDraft[target]] = [gameMediaDraft[target], gameMediaDraft[index]]; }
  renderGameMediaEditor(); $('gMediaFileName').textContent = gameMediaDraft.length + ' media item' + (gameMediaDraft.length === 1 ? '' : 's');
});
$('gCancel').addEventListener('click', async () => {
  if (gameFormSnapshot() !== gameBaseline && !(await confirmAction({ title: 'Discard game changes?', text: 'Your unsaved game, release and media edits will be lost.' }))) return;
  $('gameDialog').close();
});
$('gameDialog').addEventListener('cancel', event => {
  if (gameFormSnapshot() !== gameBaseline) { event.preventDefault(); confirmAction({ title: 'Discard game changes?', text: 'Your unsaved game, release and media edits will be lost.' }).then(ok => { if (ok) $('gameDialog').close(); }); }
});
$('gameDialog').addEventListener('input', () => { if (gameFormSnapshot() !== gameBaseline) $('gSave').dataset.dirty = 'true'; else delete $('gSave').dataset.dirty; });
$('gameDialog').addEventListener('change', () => { if (gameFormSnapshot() !== gameBaseline) $('gSave').dataset.dirty = 'true'; else delete $('gSave').dataset.dirty; });

const BANNER_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'video/mp4', 'video/webm'];
const AD_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

// Uploads straight to storage when possible; small files fall back through the server.
async function uploadAsset(file, purpose, params) {
  const target = await api('/api/upload-url', {
    method: 'POST',
    body: JSON.stringify({ purpose, name: file.name, ...params }),
  });
  try {
    await sendToStorage(target, file, () => {});
    return target.fileName;
  } catch (err) {
    if (!(err instanceof TypeError) || file.size > PROXY_MAX_BYTES) throw err;
    const query = new URLSearchParams({ purpose, name: file.name, ...params });
    const response = await fetch('/api/upload-file?' + query.toString(), {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': file.type },
      body: file,
    });
    if (response.status === 401) {
      showLogin();
      throw new Error('Your session has expired. Please sign in again.');
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'The file could not be stored (' + response.status + ').');
    return data.fileName;
  }
}

function platformBody(on, url, version) {
  return { available: on.checked, url: url.value.trim(), version: version.value.trim() };
}

$('gameForm').addEventListener('submit', async event => {
  event.preventDefault(); const save = $('gSave'); setBusy(save, true); showMessage('gStatusMsg', '');
  const type = $('gReleaseType').value;
  const release = type === 'tba' ? { type } : type === 'custom' ? { type, label: $('gReleaseLabel').value.trim() } : type === 'confirmed' ? { type, date: $('gReleaseDate').value } : (() => {
    const date = $('gReleaseDate').value, start = $('gReleaseStart').value, end = $('gReleaseEnd').value, quarter = $('gReleaseQuarter').value, year = $('gReleaseYear').value;
    if (date) return { type, date }; if (start || end) return { type, start, end };
    return { type, ...(quarter ? { quarter: Number(quarter) } : {}), year: Number(year) };
  })();
  const body = {
    editions: parseEditions($('gEditions').value),
    launcher: launcherBody(),
    name: $('gName').value.trim(),
    description: $('gDescription').value.trim(),
    status: $('gStatus').value,
    ageRating: $('gAgeRating').value,
    release,
    platforms: {
      windows: platformBody($('gWindowsOn'), $('gWindowsUrl'), $('gWindowsVersion')),
      android: platformBody($('gAndroidOn'), $('gAndroidUrl'), $('gAndroidVersion')),
      web: platformBody($('gWebOn'), $('gWebUrl'), $('gWebVersion')),
    },
  };
  let game = editingGame;
  try {
    if (editingGame) game = await api('/api/games?id=' + encodeURIComponent(editingGame.id), { method: 'PATCH', body: JSON.stringify(body) });
    else game = await api('/api/games', { method: 'POST', body: JSON.stringify(body) });
    const uploaded = [];
    for (const item of gameMediaDraft) {
      let path = item.path;
      if (item.file) path = await uploadAsset(item.file, 'banner', { game: game.id });
      let poster = item.poster || '';
      if (item.posterFile) poster = await uploadAsset(item.posterFile, 'banner', { game: game.id });
      if (path) uploaded.push({ path, type: item.type, alt: item.alt || '', ...(poster ? { poster } : {}) });
    }
    await api('/api/games?id=' + encodeURIComponent(game.id), { method: 'PATCH', body: JSON.stringify({ media: uploaded }) });
    gameMediaDraft.forEach(item => { if (item.previewUrl) URL.revokeObjectURL(item.previewUrl); if (item.posterPreviewUrl) URL.revokeObjectURL(item.posterPreviewUrl); });
    $('gameDialog').close(); toast(body.name + ' saved.'); delete $('gSave').dataset.dirty;
    lastGamesJson = ''; lastListJson = ''; loadGames(); loadList(); loadAds(); loadActivity();
  } catch (err) {
    const note = game && !editingGame ? 'The game was created, but: ' : '';
    showMessage('gStatusMsg', note + err.message, 'err');
    if (game && !editingGame) { editingGame = game; lastGamesJson = ''; loadGames(); }
  } finally { setBusy(save, false); }
});

$('releaseFilter').addEventListener('change', renderReleaseAdmin);
$('gamesSearch').addEventListener('input', renderGameTiles);
$('gamesStatusFilter').addEventListener('change', renderGameTiles);
$('gamesSort').addEventListener('change', renderGameTiles);
$('newGame').addEventListener('click', () => openGameDialog(null));

$('gDelete').addEventListener('click', async () => {
  if (!editingGame) return;
  const game = editingGame;
  const ok = await confirmAction({
    title: 'Delete ' + game.name + '?',
    text: 'The game, its banner and all of its updates and files will be deleted. This cannot be undone.',
  });
  if (!ok) return;
  setBusy($('gDelete'), true);
  try {
    await api('/api/games?id=' + encodeURIComponent(game.id), { method: 'DELETE' });
    $('gameDialog').close();
    toast(game.name + ' deleted.');
    lastGamesJson = '';
    lastListJson = '';
    loadGames();
    loadList();
    loadMedia();
    loadActivity();
  } catch (err) {
    showMessage('gStatusMsg', err.message, 'err');
  } finally {
    setBusy($('gDelete'), false);
  }
});

// ----- Ads -----
function adStatus(ad) {
  const now = today();
  if (!ad.enabled) return { label: 'Off', cls: '' };
  if (ad.starts && ad.starts > now) return { label: 'Scheduled', cls: 'accent' };
  if (ad.ends && ad.ends < now) return { label: 'Ended', cls: '' };
  return { label: 'Live', cls: 'ok' };
}

function adRow(ad, index) {
  const row = make('article', 'entry ad-row');
  row.style.setProperty('--delay', Math.min(index, 12) * 40 + 'ms');
  const thumb = make('div', 'ad-thumb');
  const img = document.createElement('img');
  img.src = ad.image.src;
  img.alt = '';
  img.loading = 'lazy';
  thumb.append(img);
  const main = make('div', 'entry-main');
  const meta = make('div', 'entry-meta');
  const status = adStatus(ad);
  meta.append(
    make('span', 'pill', ad.kind === 'popup' ? 'Popup' : 'Banner'),
    make('span', 'pill ' + status.cls, status.label),
    make('span', '', ad.kind === 'popup' ? 'after ' + ad.delaySeconds + 's · ' + (ad.frequency === 'day' ? 'once a day' : 'once a visit') : (ad.placement === 'top' ? 'top of site' : 'between games')),
  );
  main.append(meta, make('h3', '', ad.title));
  if (ad.link) main.append(make('p', '', ad.link));
  const edit = make('button', 'btn btn-secondary btn-sm');
  edit.type = 'button';
  edit.append(iconEl('pencil'), document.createTextNode('Edit'));
  edit.addEventListener('click', () => openAdDialog(ad));
  row.append(thumb, main, edit);
  return row;
}

async function loadAds() {
  const box = $('adsBox');
  try {
    const data = await api('/api/ads');
    ads = data.ads;
    box.replaceChildren(...(ads.length ? ads.map(adRow) : [emptyState('megaphone', 'No ads yet. Add a banner or a popup.')]));
    refreshIcons();
  } catch (err) {
    box.replaceChildren(emptyState('triangle-alert', err.message));
    refreshIcons();
  }
}

function syncAdFields() {
  const popup = $('adKind').value === 'popup';
  $('adPlacementWrap').hidden = popup;
  $('adDelayWrap').hidden = !popup;
  $('adFrequencyWrap').hidden = !popup;
}

function openAdDialog(ad) {
  editingAd = ad || null;
  adImageFile = null;
  $('adTitleHeading').textContent = ad ? 'Edit ad' : 'New ad';
  $('adKind').value = ad ? ad.kind : 'banner';
  $('adKind').disabled = Boolean(ad);
  $('adPlacement').value = ad && ad.placement ? ad.placement : 'games';
  $('adTitleInput').value = ad ? ad.title : '';
  $('adLink').value = ad ? ad.link : '';
  $('adImageFile').value = '';
  $('adImageName').textContent = ad ? 'Keep current image (choose to replace)' : 'Choose an image';
  $('adDelay').value = ad && ad.delaySeconds != null ? ad.delaySeconds : 3;
  $('adFrequency').value = ad && ad.frequency ? ad.frequency : 'session';
  $('adStarts').value = ad && ad.starts ? ad.starts : '';
  $('adEnds').value = ad && ad.ends ? ad.ends : '';
  $('adEnabled').checked = ad ? ad.enabled : true;
  $('adDelete').hidden = !ad;
  syncAdFields();
  showMessage('adStatusMsg', '');
  $('adDialog').showModal();
  refreshIcons();
}

$('newAd').addEventListener('click', () => openAdDialog(null));
$('adKind').addEventListener('change', syncAdFields);
$('adCancel').addEventListener('click', () => $('adDialog').close());
$('adImageFile').addEventListener('change', event => {
  const file = event.target.files[0];
  if (!file) return;
  if (!AD_TYPES.includes(file.type) || file.size > AD_LIMIT) {
    showMessage('adStatusMsg', 'Ad images must be PNG, JPG, WEBP or GIF, up to 10 MB.', 'err');
    event.target.value = '';
    return;
  }
  adImageFile = file;
  $('adImageName').textContent = file.name;
});

$('adForm').addEventListener('submit', async event => {
  event.preventDefault();
  const save = $('adSave');
  setBusy(save, true);
  showMessage('adStatusMsg', '');
  const kind = $('adKind').value;
  const body = {
    kind,
    title: $('adTitleInput').value.trim(),
    link: $('adLink').value.trim(),
    starts: $('adStarts').value || '',
    ends: $('adEnds').value || '',
    enabled: $('adEnabled').checked,
    placement: $('adPlacement').value,
    delaySeconds: Number($('adDelay').value || 0),
    frequency: $('adFrequency').value,
  };
  try {
    if (!editingAd && !adImageFile) throw new Error('Choose an image for the ad.');
    if (adImageFile) body.image = { path: await uploadAsset(adImageFile, 'ad', {}) };
    if (editingAd) {
      await api('/api/ads?id=' + encodeURIComponent(editingAd.id), { method: 'PATCH', body: JSON.stringify(body) });
    } else {
      await api('/api/ads', { method: 'POST', body: JSON.stringify(body) });
    }
    $('adDialog').close();
    toast('Ad saved.');
    loadAds();
    loadActivity();
  } catch (err) {
    showMessage('adStatusMsg', err.message, 'err');
  } finally {
    setBusy(save, false);
  }
});

$('adDelete').addEventListener('click', async () => {
  if (!editingAd) return;
  const ad = editingAd;
  const ok = await confirmAction({ title: 'Delete this ad?', text: '"' + ad.title + '" and its image will be removed.' });
  if (!ok) return;
  try {
    await api('/api/ads?id=' + encodeURIComponent(ad.id), { method: 'DELETE' });
    $('adDialog').close();
    toast('Ad deleted.');
    loadAds();
    loadActivity();
  } catch (err) {
    showMessage('adStatusMsg', err.message, 'err');
  }
});

function emptyState(icon, text) {
  const node = make('div', 'empty-state');
  const ico = make('span', 'empty-ico');
  ico.append(iconEl(icon));
  node.append(ico, make('p', '', text));
  return node;
}

// ===== Publishing =====
// "My Photo (1).PNG" becomes "01-my-photo-1.png". The number keeps the order.
function cleanName(name, index) {
  const dot = name.lastIndexOf('.');
  const base = (dot > 0 ? name.slice(0, dot) : name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'file';
  const ext = dot > 0 ? name.slice(dot).toLowerCase().replace(/[^.a-z0-9]/g, '') : '';
  return pad(index + 1) + '-' + base + ext;
}

// Largest file that can go through the server fallback (Vercel request limit is about 4.5 MB).
const PROXY_MAX_BYTES = 4 * 1024 * 1024;

// Fallback used only when the browser cannot reach storage directly.
async function sendThroughServer(file, game, version, name) {
  const query = new URLSearchParams({ game, version, updateId, name });
  const response = await fetch('/api/upload-file?' + query.toString(), {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': file.type },
    body: file,
  });
  if (response.status === 401) {
    showLogin();
    throw new Error('Your session has expired. Please sign in again.');
  }
  if (response.status === 404) {
    throw new Error('The server fallback is not deployed (api/upload-file.js is missing on the live site). Add that file to the repository and redeploy.');
  }
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || 'The server could not store this file (' + response.status + ').');
  }
}

// Sends one file straight to storage and reports progress as a fraction from 0 to 1.
function sendToStorage(target, file, onProgress) {
  return new Promise((resolve, reject) => {
    // The link from the server already carries the signature, so no other credentials are needed here.
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', target.uploadUrl);
    xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
    xhr.upload.onprogress = event => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else reject(Object.assign(new Error('storage'), { status: xhr.status }));
    };
    xhr.onerror = () => reject(new TypeError('network'));
    xhr.send(file);
  });
}

const CODE_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
// 12 random letters and numbers. Bytes at 248 or above are skipped so every character is equally likely.
function newUpdateCode() {
  const out = [];
  const bytes = new Uint8Array(32);
  while (out.length < 12) {
    crypto.getRandomValues(bytes);
    for (const byte of bytes) {
      if (byte < 248 && out.length < 12) out.push(CODE_CHARS[byte % 62]);
    }
  }
  return out.join('');
}

let updateId = newUpdateCode();

function showUpdateCode() {
  $('updateCode').textContent = updateId;
}

async function uploadItem(item, game, version, index) {
  item.state = 'uploading';
  item.progress = 0;
  item.error = '';
  renderFiles();
  try {
    const name = cleanName(item.file.name, index);
    const target = await api('/api/upload-url', { method: 'POST', body: JSON.stringify({ game, version, updateId, name }) });
    try {
      await sendToStorage(target, item.file, fraction => {
        item.progress = fraction;
        if (item.fill) item.fill.style.width = Math.round(fraction * 100) + '%';
      });
    } catch (err) {
      // The browser could not reach storage directly. Small files can still go through the server.
      if (!(err instanceof TypeError) || item.file.size > PROXY_MAX_BYTES) throw err;
      item.via = 'server';
      renderFiles();
      await sendThroughServer(item.file, game, version, name);
    }
    item.state = 'done';
    item.updateId = updateId;
    item.result = { name, type: item.file.type.startsWith('video/') ? 'video' : 'image' };
  } catch (err) {
    item.state = 'failed';
    if (err instanceof TypeError) item.error = 'Storage blocked this upload. For files over 4 MB, check the CORS settings for the bucket (see README).';
    else if (err.status) item.error = 'Storage responded ' + err.status + '. Check the file type and size, then try again.';
    else item.error = err.message || 'Upload failed. Try again.';
  }
  renderFiles();
}

function retryItem(item) {
  const version = $('version').value.trim();
  if (!version) {
    showMessage('status', 'Enter a version before retrying.', 'err');
    $('version').focus();
    return;
  }
  uploadItem(item, $('game').value, version, selected.indexOf(item));
}

function removeItem(item) {
  URL.revokeObjectURL(item.url);
  selected = selected.filter(other => other !== item);
  formDirty = true;
  renderFiles();
}

function fileCard(item, index) {
  const card = make('li', 'file-card is-' + item.state);
  const thumb = make('div', 'file-thumb');
  if (item.file.type.startsWith('image/')) {
    const img = make('img');
    img.src = item.url;
    img.alt = '';
    thumb.append(img);
  } else {
    thumb.append(iconEl('film'));
  }
  thumb.append(make('span', 'file-index', pad(index + 1)));

  const body = make('div', 'file-body');
  const status = make('span', 'file-status');
  if (item.state === 'uploading' && item.via === 'server') status.append(make('span', 'spin'), document.createTextNode(' Sending via server'));
  else if (item.state === 'uploading') status.append(make('span', 'spin'), document.createTextNode(' Uploading ' + Math.round(item.progress * 100) + '%'));
  else if (item.state === 'done') status.append(iconEl('circle-check'), document.createTextNode(' ' + FILE_STATUS.done));
  else if (item.state === 'failed') status.append(iconEl('triangle-alert'), document.createTextNode(' ' + FILE_STATUS.failed));
  else status.textContent = FILE_STATUS.ready;

  body.append(
    status,
    make('span', 'file-name', item.file.name),
    make('span', 'file-meta', formatBytes(item.file.size) + ' · ' + (item.file.type || 'unknown type')),
  );
  if (item.state === 'uploading') {
    const track = make('div', 'track');
    item.fill = make('i');
    item.fill.style.width = Math.round(item.progress * 100) + '%';
    track.append(item.fill);
    body.append(track);
  }
  if (item.state === 'failed') body.append(make('span', 'file-error', item.error));

  const actions = make('div', 'file-actions');
  if (item.state === 'failed') {
    const retry = make('button', 'icon-btn');
    retry.type = 'button';
    retry.setAttribute('aria-label', 'Retry upload');
    retry.title = 'Retry';
    retry.append(iconEl('rotate-cw'));
    retry.addEventListener('click', () => retryItem(item));
    actions.append(retry);
  }
  if (item.state !== 'uploading') {
    const remove = make('button', 'icon-btn danger');
    remove.type = 'button';
    remove.setAttribute('aria-label', 'Remove file');
    remove.title = 'Remove';
    remove.append(iconEl('x'));
    remove.addEventListener('click', () => removeItem(item));
    actions.append(remove);
  }
  card.append(thumb, body, actions);
  return card;
}

function renderFiles() {
  const list = $('fileList');
  list.replaceChildren(...selected.map(fileCard));
  $('fileCount').textContent = selected.length ? selected.length + ' of ' + MAX_FILES + ' files' : '';
  refreshIcons();
  updateSummary();
}

function updateSummary() {
  const select = $('game');
  const hasContent = $('version').value.trim() || selected.length;
  const parts = !hasContent ? [] : [
    select.selectedOptions[0] ? select.selectedOptions[0].textContent : '',
    $('version').value.trim() ? 'v' + $('version').value.trim() : '',
    selected.length ? selected.length + ' file' + (selected.length === 1 ? '' : 's') : '',
  ].filter(Boolean);
  $('summary').textContent = parts.length ? parts.join(' · ') : 'Nothing to publish yet';
}

function addFiles(fileList) {
  const rejected = [];
  for (const file of [...fileList]) {
    if (selected.length >= MAX_FILES) {
      rejected.push(file.name + ' (limit of ' + MAX_FILES + ' files)');
      break;
    }
    const allowed = file.type.startsWith('image/') || file.type === 'video/mp4' || file.type === 'video/webm';
    if (!allowed) {
      rejected.push(file.name + ' (unsupported type)');
      continue;
    }
    if (file.size > MAX_BYTES) {
      rejected.push(file.name + ' (larger than ' + formatBytes(MAX_BYTES) + ')');
      continue;
    }
    selected.push({ file, url: URL.createObjectURL(file), state: 'ready', progress: 0, error: '', result: null, version: '', fill: null });
  }
  if (rejected.length) showMessage('status', 'Not added: ' + rejected.join(', ') + '.', 'err');
  if (selected.length) formDirty = true;
  renderFiles();
}

function draftFields() {
  return { game: $('game').value, version: $('version').value, date: $('date').value, title: $('title').value, body: $('body').value };
}

function saveDraft() {
  const fields = draftFields();
  if (!fields.version && !fields.title && !fields.body) {
    clearDraft();
    return;
  }
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify(fields));
  } catch (err) {
    // Storage is unavailable (private mode, for example). The draft simply is not kept.
  }
}

function scheduleDraftSave() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(saveDraft, 500);
}

function clearDraft() {
  clearTimeout(draftTimer);
  try { localStorage.removeItem(DRAFT_KEY); } catch (err) { /* nothing to clear */ }
}

function restoreDraft() {
  if ($('version').value || $('title').value || $('body').value) return;
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null');
  } catch (err) {
    saved = null;
  }
  if (!saved) return;
  draftGame = saved.game || '';
  if (draftGame) $('game').value = draftGame;
  $('version').value = saved.version || '';
  $('title').value = saved.title || '';
  $('body').value = saved.body || '';
  $('date').value = saved.date || today();
  formDirty = true;
  updateSummary();
  toast('Draft restored. Files need to be added again.');
}

function resetForm() {
  $('updateForm').reset();
  updateId = newUpdateCode();
  showUpdateCode();
  selected.forEach(item => URL.revokeObjectURL(item.url));
  selected = [];
  formDirty = false;
  clearDraft();
  renderFiles();
  $('date').value = today();
  updateSummary();
}

// ===== Overview =====
function setCounts(list) {
  const total = list.reduce((sum, game) => sum + game.updates.length, 0);
  document.querySelectorAll('[data-count="updates"]').forEach(node => { node.textContent = String(total); });
}

function renderOverview(list) {
  countUp($('statGames'), list.length);
  countUp($('statUpdates'), list.reduce((sum, game) => sum + game.updates.length, 0));
  countUp($('statDev'), list.filter(game => game.status === 'in_development').length);
  const releaseTypes = list.map(game => (game.release || { type: 'tba' }).type);
  countUp($('statUpcoming'), list.filter(game => game.status === 'in_development').length);
  countUp($('statConfirmed'), releaseTypes.filter(type => type === 'confirmed').length);
  countUp($('statEstimated'), releaseTypes.filter(type => type === 'estimated').length);

  const all = list.flatMap(game => game.updates.map(update => ({ game, update })));
  const latestEntry = all.sort((a, b) => byNewest(a.update, b.update))[0];
  const latest = $('latest');
  if (latestEntry) {
    const { game, update } = latestEntry;
    const meta = make('div', 'latest-meta');
    meta.append(make('span', 'pill accent', game.name), make('span', 'pill', 'v' + update.version), make('span', 'pill', formatDay(update.date)));
    const text = make('p', 'latest-text', (update.paragraphs && update.paragraphs[0]) || '');
    latest.replaceChildren(make('h3', 'latest-title', update.title), meta, text);
    latest.lastElementChild.style.display = text.textContent ? '' : 'none';
  } else {
    latest.replaceChildren(make('p', 'latest-text', 'No updates published yet. Your first update will show up here.'));
  }

  const attention = [];
  list.forEach(game => {
    const hasLink = Object.values(game.platforms).some(platform => platform.available && platform.url);
    if (game.status === 'released' && !hasLink) attention.push(game.name + ' is marked as released, but no download link is available.');
    if (!game.updates.length) attention.push(game.name + ' has no updates yet.');
  });
  const attentionItems = attention.map(text => {
    const li = make('li');
    li.append(iconEl('triangle-alert'), make('span', '', text));
    return li;
  });
  if (!attentionItems.length) {
    const li = make('li', 'ok');
    li.append(iconEl('circle-check'), make('span', '', 'Nothing needs attention right now.'));
    attentionItems.push(li);
  }
  $('attention').replaceChildren(...attentionItems);
  refreshIcons();
}

async function loadActivity() {
  const box = $('activity');
  try {
    const data = await api('/api/activity');
    if (!data.activity.length) {
      box.replaceChildren(make('li', 'empty-state', 'No activity yet. Publishing, deleting and saving games will appear here.'));
      return;
    }
    box.replaceChildren(...data.activity.slice(0, 8).map(entry => {
      const info = ACTIVITY[entry.action] || { label: 'Change', icon: 'activity' };
      const item = make('li', 'tl-item');
      const dot = make('span', 'tl-dot');
      dot.append(iconEl(info.icon));
      const text = make('div', 'tl-text');
      const time = make('time', '', formatMoment(entry.at));
      time.dateTime = entry.at;
      text.append(make('strong', '', info.label), make('span', '', entry.detail), time);
      item.append(dot, text);
      return item;
    }));
    refreshIcons();
  } catch (err) {
    if (!box.children.length) box.replaceChildren(make('li', 'empty-state', err.message));
  }
}

// ===== Devlog =====
function fillGameFilter() {
  const select = $('filterGame');
  const current = select.value;
  if (select.options.length === games.length + 1) return;
  select.replaceChildren(new Option('All games', ''), ...games.map(game => new Option(game.name, game.id)));
  select.value = current;
}

function entryCard(game, update, index) {
  const row = make('article', 'entry');
  row.style.setProperty('--delay', Math.min(index, 12) * 40 + 'ms');
  const main = make('div', 'entry-main');
  const meta = make('div', 'entry-meta');
  const date = make('span');
  date.append(iconEl('calendar'), document.createTextNode(formatDay(update.date)));
  meta.append(make('span', 'pill code', update.id), date);
  if (update.media && update.media.length) {
    const media = make('span');
    media.append(iconEl('images'), document.createTextNode(update.media.length + ' file' + (update.media.length === 1 ? '' : 's')));
    meta.append(media);
  }
  main.append(meta, make('h3', '', update.title));
  if (update.paragraphs && update.paragraphs[0]) {
    const preview = update.paragraphs[0];
    main.append(make('p', '', preview.length > 140 ? preview.slice(0, 137) + '...' : preview));
  }

  const actions = make('div', 'entry-actions');
  const edit = make('button', 'icon-btn');
  edit.type = 'button';
  edit.setAttribute('aria-label', 'Edit ' + update.title);
  edit.title = 'Edit update';
  edit.append(iconEl('pencil'));
  edit.addEventListener('click', () => openEdit(game, update));

  const remove = make('button', 'icon-btn danger');
  remove.type = 'button';
  remove.setAttribute('aria-label', 'Delete ' + update.title);
  remove.title = 'Delete update';
  remove.append(iconEl('trash-2'));
  remove.addEventListener('click', async () => {
    const ok = await confirmAction({
      title: 'Delete update?',
      text: game.name + ' v' + update.version + ' (' + update.id + ') will be removed from the website and its files will be deleted from storage. This cannot be undone.',
    });
    if (!ok) return;
    setBusy(remove, true);
    try {
      await api('/api/updates?game=' + encodeURIComponent(game.id) + '&id=' + encodeURIComponent(update.id), { method: 'DELETE' });
      toast('Update ' + update.id + ' deleted.');
      lastListJson = '';
      loadList();
      loadMedia();
      loadActivity();
    } catch (err) {
      toast(err.message, 'err');
      setBusy(remove, false);
    }
  });

  actions.append(edit, remove);
  row.append(main, actions);
  return row;
}

// Updates that share a version are shown together under one heading.
function versionGroup(group, groupIndex) {
  const { game, update } = group[0];
  const wrap = make('section', 'version-group');
  const head = make('header', 'version-head');
  head.append(
    make('span', 'pill accent', game.name),
    make('h3', '', 'v' + update.version),
    make('span', 'count', group.length === 1 ? '1 update' : group.length + ' updates'),
  );
  wrap.append(head, ...group.map((row, index) => entryCard(row.game, row.update, groupIndex * 4 + index)));
  return wrap;
}

let editing = null;

function openEdit(game, update) {
  editing = { game, update };
  $('editVersion').value = update.version;
  $('editDate').value = update.date;
  $('editTitleInput').value = update.title;
  $('editBody').value = update.paragraphs.join('\n\n');
  showMessage('editStatus', '');
  $('editDialog').showModal();
}

$('editCancel').addEventListener('click', () => $('editDialog').close());
$('editForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (!editing) return;
  const save = $('editSave');
  setBusy(save, true);
  showMessage('editStatus', '');
  try {
    await api('/api/updates?game=' + encodeURIComponent(editing.game.id) + '&id=' + encodeURIComponent(editing.update.id), {
      method: 'PATCH',
      body: JSON.stringify({
        version: $('editVersion').value.trim(),
        date: $('editDate').value,
        title: $('editTitleInput').value.trim(),
        body: $('editBody').value,
      }),
    });
    $('editDialog').close();
    toast('Update saved.');
    lastListJson = '';
    loadList();
    loadActivity();
  } catch (err) {
    showMessage('editStatus', err.message, 'err');
  } finally {
    setBusy(save, false);
  }
});

function renderPublished() {
  const box = $('list');
  const query = $('search').value.trim().toLowerCase();
  const gameFilter = $('filterGame').value;
  const newest = devSort === 'newest';
  const filtered = rows
    .filter(({ game }) => !gameFilter || game.id === gameFilter)
    .filter(({ game, update }) => !query || [game.name, update.version, update.id, update.title, update.date].join(' ').toLowerCase().includes(query))
    .sort((a, b) => {
      const order = byNewest(a.update, b.update);
      return newest ? order : -order;
    });

  $('listCount').textContent = rows.length ? filtered.length + ' of ' + rows.length + ' updates' : '';
  if (!rows.length) {
    box.replaceChildren(emptyState('scroll-text', 'No updates yet. Publish your first one from the Publish tab.'));
    return;
  }
  if (!filtered.length) {
    box.replaceChildren(emptyState('search', 'No updates match these filters.'));
    return;
  }

  const groups = new Map();
  filtered.forEach(row => {
    const key = row.game.id + '/' + row.update.version;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  });
  box.replaceChildren(...[...groups.values()].map(versionGroup));
  refreshIcons();
}

async function loadList() {
  const box = $('list');
  if (!box.children.length) box.replaceChildren(...skeletons(2));
  try {
    const response = await fetch('/api/devlog?t=' + Date.now(), { cache: 'no-store' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Could not load updates.');
    games = data.games;
    fillGameFilter();
    renderOverview(data.games);
    setCounts(data.games);
    const json = JSON.stringify(data.games);
    if (json === lastListJson && box.children.length) return;
    lastListJson = json;
    rows = data.games.flatMap(game => game.updates.map(update => ({ game, update })));
    renderPublished();
    markSynced();
  } catch (err) {
    box.replaceChildren(emptyState('triangle-alert', err.message));
    refreshIcons();
  }
}

function markSynced() {
  $('syncText').textContent = 'Synced ' + new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
}

// ===== Media =====
function mediaCard(file, index) {
  const card = make('article', 'media-card');
  card.style.setProperty('--delay', Math.min(index, 12) * 30 + 'ms');
  const isImage = file.type.startsWith('image/');

  const thumb = make('div', 'media-thumb');
  if (isImage) {
    const img = make('img');
    img.loading = 'lazy';
    img.alt = file.name;
    img.src = file.url;
    const open = make('button');
    open.type = 'button';
    open.setAttribute('aria-label', 'Preview ' + file.name);
    open.addEventListener('click', () => {
      $('lbImg').src = file.url;
      $('lbImg').alt = file.name;
      $('lightbox').showModal();
      refreshIcons();
    });
    thumb.append(img, open);
  } else {
    thumb.append(iconEl('film'));
  }
  const badge = make('span', 'type-badge');
  badge.append(iconEl(isImage ? 'image' : 'film'), document.createTextNode(isImage ? 'Image' : 'Video'));
  thumb.append(badge);

  const info = make('div', 'media-info');
  info.append(
    make('strong', '', file.name),
    make('small', '', [file.game, 'v' + file.version, file.code, formatBytes(file.size)].filter(Boolean).join(' · ')),
    make('small', '', file.uploadedAt ? formatMoment(file.uploadedAt) : 'Upload date unknown'),
  );

  const foot = make('div', 'media-foot');
  const usage = make('span', 'pill' + (file.usedBy ? ' ok' : ''));
  usage.textContent = file.usedBy ? 'Used ' + file.usedBy + '×' : 'Unused';
  const open = make('a', 'btn btn-secondary btn-sm');
  open.href = file.url;
  open.target = '_blank';
  open.rel = 'noopener';
  open.append(iconEl('external-link'), document.createTextNode('Open'));
  foot.append(usage, open);

  card.append(thumb, info, foot);
  return card;
}

function renderMedia() {
  const grid = $('mediaGrid');
  const query = $('mediaSearch').value.trim().toLowerCase();
  const sort = $('mediaSort').value;
  const files = mediaFiles
    .filter(file => !mediaType || file.type.startsWith(mediaType))
    .filter(file => !query || [file.name, file.game, file.version].join(' ').toLowerCase().includes(query))
    .sort((a, b) => {
      if (sort === 'largest') return b.size - a.size;
      if (sort === 'smallest') return a.size - b.size;
      const diff = (b.uploadedAt || 0) - (a.uploadedAt || 0);
      return sort === 'oldest' ? -diff : diff;
    });

  $('mediaCount').textContent = mediaLoaded && mediaFiles.length ? files.length + ' of ' + mediaFiles.length + ' files' : '';
  if (!mediaFiles.length) {
    grid.replaceChildren(emptyState('images', mediaLoaded ? 'No media yet. Add images or videos to an update and they will appear here.' : 'Loading media...'));
    refreshIcons();
    return;
  }
  if (!files.length) {
    grid.replaceChildren(emptyState('search', 'No files match these filters.'));
    refreshIcons();
    return;
  }
  grid.replaceChildren(...files.map(mediaCard));
  refreshIcons();
}

async function loadMedia() {
  const grid = $('mediaGrid');
  if (!mediaLoaded && !grid.querySelector('.media-card')) grid.replaceChildren(...skeletons(3));
  try {
    const data = await api('/api/media');
    mediaFiles = data.files;
    mediaLoaded = true;
    document.querySelector('[data-count="media"]').textContent = String(mediaFiles.length);
    countUp($('statMedia'), mediaFiles.length);
    renderMedia();
  } catch (err) {
    grid.replaceChildren(emptyState('triangle-alert', err.message));
    refreshIcons();
  }
}

// ===== Session refresh =====
function refreshPanel() {
  if (document.hidden || $('panelView').hidden) return;
  loadGames();
  loadAds();
  loadList();
  loadActivity();
}

function onFormChange() {
  formDirty = true;
  updateSummary();
  scheduleDraftSave();
}

// ===== Wiring =====
$('eye').addEventListener('click', () => {
  const input = $('password');
  const showing = input.type === 'text';
  input.type = showing ? 'password' : 'text';
  $('eye').setAttribute('aria-pressed', String(!showing));
  $('eye').setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
  $('eye').replaceChildren(iconEl(showing ? 'eye' : 'eye-off'));
  refreshIcons();
});

$('loginForm').addEventListener('submit', async event => {
  event.preventDefault();
  showMessage('loginError', '');
  const password = $('password').value;
  if (!password) {
    showMessage('loginError', 'Enter the admin password.', 'err');
    shakeLogin();
    return;
  }
  setBusy($('loginBtn'), true);
  try {
    await api('/api/session', { method: 'POST', body: JSON.stringify({ password }) });
    $('password').value = '';
    showPanel();
  } catch (err) {
    showMessage('loginError', err.message, 'err');
    shakeLogin();
  } finally {
    setBusy($('loginBtn'), false);
  }
});

async function signOut() {
  await api('/api/session', { method: 'DELETE' }).catch(() => {});
  showLogin();
}
$('logout').addEventListener('click', signOut);
$('topLogout').addEventListener('click', signOut);

$('files').addEventListener('change', event => {
  addFiles(event.target.files);
  event.target.value = '';
});

const dropZone = $('dropZone');
['dragenter', 'dragover'].forEach(type => dropZone.addEventListener(type, event => {
  event.preventDefault();
  dropZone.classList.add('over');
}));
['dragleave', 'drop'].forEach(type => dropZone.addEventListener(type, event => {
  event.preventDefault();
  dropZone.classList.remove('over');
}));
dropZone.addEventListener('drop', event => {
  if (event.dataTransfer && event.dataTransfer.files.length) addFiles(event.dataTransfer.files);
});

['input', 'change'].forEach(type => $('updateForm').addEventListener(type, onFormChange));

$('discardDraft').addEventListener('click', async () => {
  const ok = await confirmAction({
    title: 'Discard draft?',
    text: 'The text and selected files will be cleared. Files already uploaded stay in storage until you delete them.',
    label: 'Discard',
    icon: 'trash-2',
  });
  if (!ok) return;
  resetForm();
  toast('Draft discarded.');
});

$('updateForm').addEventListener('submit', async event => {
  event.preventDefault();
  const game = $('game').value;
  const version = $('version').value.trim();
  const publish = $('publish');
  if (!version) {
    showMessage('status', 'Enter a version, for example 0.0.2.', 'err');
    $('version').focus();
    return;
  }
  setBusy(publish, true);
  showMessage('status', '');
  const bar = $('progressBar');
  bar.hidden = false;
  $('progress').style.width = '0%';
  try {
    // Files already uploaded for this version are reused. Everything else is uploaded now.
    const pending = selected.map((item, index) => ({ item, index }))
      .filter(({ item }) => item.state !== 'done' || item.updateId !== updateId);
    let finished = 0;
    for (const { item, index } of pending) {
      showMessage('status', 'Uploading ' + (finished + 1) + ' of ' + pending.length + ': ' + item.file.name);
      await uploadItem(item, game, version, index);
      finished += 1;
      $('progress').style.width = Math.round((finished / (pending.length + 1)) * 100) + '%';
    }
    const failed = selected.filter(item => item.state === 'failed');
    if (failed.length) {
      throw new Error(failed.length + ' file(s) could not be uploaded. Retry or remove them, then publish again.');
    }
    showMessage('status', 'Saving update...');
    await api('/api/updates', {
      method: 'POST',
      body: JSON.stringify({
        game,
        version,
        id: updateId,
        title: $('title').value,
        date: $('date').value,
        body: $('body').value,
        media: selected.map(item => item.result),
      }),
    });
    $('progress').style.width = '100%';
    showMessage('status', 'Update published. The website is updated.', 'ok');
    toast('Update published.');
    resetForm();
    lastListJson = '';
    loadList();
    loadActivity();
    loadMedia();
    setTimeout(() => showMessage('status', ''), 4000);
  } catch (err) {
    showMessage('status', 'Could not publish. Your text and files are still here, so you can try again. (' + err.message + ')', 'err');
    toast('Could not publish the update.', 'err');
  } finally {
    setBusy(publish, false);
    setTimeout(() => { bar.hidden = true; }, 1200);
  }
});

// Devlog controls
$('search').addEventListener('input', renderPublished);
$('filterGame').addEventListener('change', renderPublished);
$('sortSeg').addEventListener('click', event => {
  const button = event.target.closest('button[data-sort]');
  if (!button) return;
  devSort = button.dataset.sort;
  $('sortSeg').querySelectorAll('button').forEach(node => node.setAttribute('aria-pressed', String(node === button)));
  renderPublished();
});

// Media controls
$('mediaSearch').addEventListener('input', renderMedia);
$('mediaSort').addEventListener('change', renderMedia);
$('mediaTypeSeg').addEventListener('click', event => {
  const button = event.target.closest('button[data-type]');
  if (!button) return;
  mediaType = button.dataset.type;
  $('mediaTypeSeg').querySelectorAll('button').forEach(node => node.setAttribute('aria-pressed', String(node === button)));
  renderMedia();
});
$('mediaRefresh').addEventListener('click', () => { mediaLoaded = false; loadMedia(); });
$('lbClose').addEventListener('click', () => $('lightbox').close());
$('lightbox').addEventListener('click', event => { if (event.target === $('lightbox')) $('lightbox').close(); });

$('game').addEventListener('change', updateSummary);
$('version').addEventListener('input', updateSummary);

window.addEventListener('beforeunload', event => {
  const gamesChanged = false;
  const uploading = selected.some(item => item.state === 'uploading');
  if (formDirty || gamesChanged || uploading) {
    event.preventDefault();
    event.returnValue = '';
  }
});

setInterval(refreshPanel, REFRESH_MS);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshPanel(); });

// ===== Navigation =====
const VIEWS = ['overview', 'games', 'devlog', 'media', 'applications', 'popups', 'site', 'team', 'employees', 'soundtrack'];
// Old tab names still work: Team lives inside Site, Publish lives inside Devlog.
const VIEW_ALIAS = { 'new-update': 'devlog' };

function placeIndicators() {
  document.querySelectorAll('.nav, .tabbar').forEach(nav => {
    const ind = nav.querySelector('.nav-ind');
    const active = nav.querySelector('a[aria-current="page"]');
    if (!ind) return;
    if (!active || !active.offsetParent) {
      ind.classList.remove('ready');
      return;
    }
    if (nav.dataset.axis === 'x') {
      ind.style.width = active.offsetWidth + 'px';
      ind.style.height = active.offsetHeight + 'px';
      ind.style.transform = `translateX(${active.offsetLeft}px)`;
    } else {
      ind.style.width = '100%';
      ind.style.height = active.offsetHeight + 'px';
      ind.style.transform = `translateY(${active.offsetTop}px)`;
    }
    ind.classList.add('ready');
  });
}

function showView(name) {
  const id = VIEWS.includes(name) ? name : (VIEW_ALIAS[name] || 'overview');
  document.querySelectorAll('.view').forEach(view => {
    const active = view.id === id;
    if (view.hidden === active) {
      view.hidden = !active;
      if (active) {
        view.classList.remove('enter');
        void view.offsetWidth;
        view.classList.add('enter');
      }
    }
  });
  document.querySelectorAll('[data-view]').forEach(link => {
    if (link.dataset.view === id) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  const titleNode = document.getElementById(id);
  const title = titleNode ? titleNode.dataset.title : id;
  $('topbarTitle').textContent = title || id;
  document.title = (title || id) + ' · Monocross admin';
  placeIndicators();
  window.scrollTo(0, 0);
  if (id === 'team' && typeof loadTeamAdmin === 'function') loadTeamAdmin();
  if (id === 'applications' && typeof loadApplications === 'function') loadApplications();
  if (id === 'employees' && typeof loadEmployeesAdmin === 'function') loadEmployeesAdmin();
  // The player follows the admin around: it stays up once a track is loaded, and stays out of the way until then.
  const dock = document.getElementById('stDock');
  if (dock && !dock.dataset.loaded) dock.hidden = true;
  if (id === 'soundtrack') stBindDockOnce();
}

// ---------- Editions text: one edition per line ----------
function parseEditions(text) {
  return text.split('\n').map(line => line.trim()).filter(Boolean).map(line => {
    const [label = '', url = '', ...rest] = line.split('|').map(part => part.trim());
    return { label, url, description: rest.join(' | ') };
  });
}
function editionsToText(game) {
  return (game && game.editions ? game.editions : []).map(edition => [edition.label, edition.url || '', edition.description || ''].join(' | ')).join('\n');
}

// ---------- Applications ----------
const appEl = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
const applicationFields = [['Name', 'name'], ['Email', 'email'], ['Roles', 'roles'], ['Languages', 'languages'], ['Tools', 'tools'], ['Other tools', 'otherTools'], ['Portfolio', 'portfolio'], ['Availability', 'availability'], ['Experience', 'experience'], ['Notes', 'notes'], ['Terms version', 'termsVersion'], ['Accepted at', 'acceptedAt'], ['Submitted', 'submittedAt']];
let applicationRows = [];
const applicationValue = (app, key) => {
  if (key === 'termsVersion') return (app.terms && app.terms.version) || '';
  if (key === 'acceptedAt') return (app.terms && app.terms.acceptedAt) || '';
  const value = app[key];
  return Array.isArray(value) ? value.join(', ') : (value || '');
};
function applicationStatusLabel(status) {
  const s = status || 'pending';
  if (s === 'accepted') return 'Accepted';
  if (s === 'rejected') return 'Rejected';
  return 'Pending';
}
function renderApplicationList() {
  const list = $('applicationList');
  if (!applicationRows.length) {
    list.replaceChildren(appEl('li', 'hint', 'No applications yet.'));
    return;
  }
  list.replaceChildren(...applicationRows.map(app => {
    const item = appEl('li');
    const button = appEl('button', 'application-open');
    button.type = 'button';
    const date = app.submittedAt ? new Date(app.submittedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '';
    const status = applicationStatusLabel(app.status);
    const pill = appEl('span', 'pill ' + (app.status === 'accepted' ? 'ok' : app.status === 'rejected' ? 'warn' : 'accent'), status);
    button.append(appEl('strong', '', app.name || 'Unnamed'), appEl('span', 'hint', [(app.roles || []).join(', '), date].filter(Boolean).join(' · ')), pill);
    button.addEventListener('click', () => openApplication(app.id));
    item.append(button);
    return item;
  }));
}
async function loadApplications() {
  showMessage('applicationsMsg', 'Loading…');
  try {
    const data = await api('/api/applications');
    applicationRows = data.applications || [];
    renderApplicationList();
    showMessage('applicationsMsg', data.total > applicationRows.length ? `Showing the newest ${applicationRows.length} of ${data.total}.` : '');
  } catch (err) {
    showMessage('applicationsMsg', err.message, 'err');
  }
}
function openApplication(id) {
  const app = applicationRows.find(row => row.id === id);
  if (!app) return;
  $('applicationTitle').textContent = app.name || 'Application';
  const extra = [
    ['Status', applicationStatusLabel(app.status)],
    ['Reviewed', app.reviewedAt ? new Date(app.reviewedAt).toLocaleString() : '—'],
    ['Review note', app.reviewNote || '—'],
    ['Linked member', app.memberId || '—'],
  ];
  $('applicationDetail').replaceChildren(
    ...extra.flatMap(([label, value]) => [appEl('dt', '', label), appEl('dd', '', value)]),
    ...applicationFields.flatMap(([label, key]) => [
      appEl('dt', '', label),
      appEl('dd', '', applicationValue(app, key) || '—'),
    ]),
  );
  $('applicationDelete').dataset.id = id;
  const noteField = $('applicationReviewNote');
  if (noteField) noteField.value = app.reviewNote || '';
  ['applicationAccept', 'applicationReject', 'applicationPending'].forEach(btnId => {
    const btn = $(btnId);
    if (btn) btn.dataset.id = id;
  });
  $('applicationDialog').showModal();
}

async function reviewApplication(id, status) {
  const note = ($('applicationReviewNote') && $('applicationReviewNote').value.trim()) || '';
  const label = status === 'accepted' ? 'Accept' : status === 'rejected' ? 'Reject' : 'Reset';
  if (status === 'rejected' && !(await confirmAction({ title: 'Reject this application?', text: 'The applicant will see the rejection (and your note) if they open the form again.' }))) return;
  if (status === 'accepted' && !(await confirmAction({ title: 'Accept and add to the team?', text: 'A team card will be created from this application.' }))) return;
  try {
    showMessage('applicationDialogMsg', label + 'ing…');
    const data = await api('/api/applications?id=' + encodeURIComponent(id), {
      method: 'PATCH',
      body: JSON.stringify({ status, note }),
    });
    const idx = applicationRows.findIndex(row => row.id === id);
    if (idx !== -1) applicationRows[idx] = data.application;
    renderApplicationList();
    openApplication(id);
    showMessage('applicationDialogMsg', status === 'accepted' ? 'Accepted. Team card created.' : status === 'rejected' ? 'Rejected.' : 'Back to pending.', 'ok');
    if (status === 'accepted') loadTeamAdmin().catch(() => {});
  } catch (err) {
    showMessage('applicationDialogMsg', err.message, 'err');
  }
}
$('refreshApplications').addEventListener('click', loadApplications);
['applicationAccept', 'applicationReject', 'applicationPending'].forEach(btnId => {
  const btn = $(btnId);
  if (!btn) return;
  btn.addEventListener('click', () => {
    const id = btn.dataset.id;
    if (!id) return;
    const status = btnId === 'applicationAccept' ? 'accepted' : btnId === 'applicationReject' ? 'rejected' : 'pending';
    reviewApplication(id, status);
  });
});
$('applicationDelete').addEventListener('click', async () => {
  const button = $('applicationDelete');
  const id = button.dataset.id;
  if (!id || !(await confirmAction({ title: 'Delete this application?', text: 'The application file is removed from storage. This cannot be undone.' }))) return;
  button.disabled = true;
  button.textContent = 'Deleting…';
  showMessage('applicationDialogMsg', '');
  try {
    await api('/api/applications?id=' + encodeURIComponent(id), { method: 'DELETE' });
    applicationRows = applicationRows.filter(row => row.id !== id);
    renderApplicationList();
    $('applicationDialog').close();
    await loadApplications();
  } catch (err) {
    showMessage('applicationDialogMsg', 'Not deleted: ' + err.message, 'err');
  } finally {
    button.disabled = false;
    button.textContent = 'Delete';
  }
});
document.querySelectorAll('[data-close-dialog]').forEach(button => button.addEventListener('click', () => button.closest('dialog').close()));
window.addEventListener('hashchange', () => { if (location.hash === '#applications') loadApplications(); });
if (location.hash === '#applications') loadApplications();

// ---------- Launcher fields ----------
function fillLauncher(game) {
  const launcher = (game && game.launcher) || {};
  const selected = launcher.platforms || [];
  $('lSupported').checked = Boolean(launcher.supported);
  document.querySelectorAll('input[name="launcherPlatform"]').forEach(input => { input.checked = selected.includes(input.value); });
  $('lRequirements').value = launcher.minimumRequirements || '';
  $('lInstallSize').value = launcher.installSizeMb ?? '';
  $('lDownloadSize').value = launcher.downloadSizeMb ?? '';
  $('lManifest').value = launcher.manifestUrl || '';
}
function launcherBody() {
  const size = id => { const value = $(id).value.trim(); return value === '' ? null : Number(value); };
  return {
    supported: $('lSupported').checked,
    platforms: [...document.querySelectorAll('input[name="launcherPlatform"]:checked')].map(input => input.value),
    minimumRequirements: $('lRequirements').value.trim(),
    installSizeMb: size('lInstallSize'),
    downloadSizeMb: size('lDownloadSize'),
    manifestUrl: $('lManifest').value.trim(),
  };
}

// ---------- Popups ----------
async function loadPopupSettings() {
  try {
    const response = await fetch('/api/devlog?t=' + Date.now(), { cache: 'no-store' });
    const data = await response.json();
    const settings = data.popups || {};
    $('pGap').value = settings.gapSeconds ?? 8;
    $('pSocialOn').checked = Boolean(settings.social && settings.social.enabled);
    $('pSocialDelay').value = settings.social?.delaySeconds ?? 4;
    $('pSocialFreq').value = settings.social?.frequency || 'day';
    $('pApplyOn').checked = Boolean(settings.apply && settings.apply.enabled);
    $('pApplyDelay').value = settings.apply?.delaySeconds ?? 0;
    $('pApplyFreq').value = settings.apply?.frequency || 'day';
    showMessage('popupsMsg', '');
  } catch (err) {
    showMessage('popupsMsg', 'Could not load the popup settings.', 'err');
  }
}
$('popupsForm').addEventListener('submit', async event => {
  event.preventDefault();
  const body = {
    gapSeconds: Number($('pGap').value),
    social: { enabled: $('pSocialOn').checked, delaySeconds: Number($('pSocialDelay').value), frequency: $('pSocialFreq').value },
    apply: { enabled: $('pApplyOn').checked, delaySeconds: Number($('pApplyDelay').value), frequency: $('pApplyFreq').value },
  };
  try {
    await api('/api/popups', { method: 'PATCH', body: JSON.stringify(body) });
    showMessage('popupsMsg', 'Saved. Visitors see the new timing from their next page load.');
  } catch (err) {
    showMessage('popupsMsg', err.message, 'err');
  }
});
window.addEventListener('hashchange', () => { if (location.hash === '#popups') loadPopupSettings(); });
if (location.hash === '#popups') loadPopupSettings();

// ---------- Team ----------
let teamRows = [];
let teamEditing = null;
const readDevlog = async () => (await fetch('/api/devlog?t=' + Date.now(), { cache: 'no-store' })).json();
function teamButton(label, onClick, disabled = false) {
  const button = appEl('button', 'btn btn-secondary', label);
  button.type = 'button';
  button.disabled = disabled;
  button.addEventListener('click', onClick);
  return button;
}
const TEAM_FOLDER_OPTIONS = [
  { value: 'leaders', label: 'leaders/' },
  { value: 'programming', label: 'programming/' },
  { value: 'artists', label: 'artists/' },
  { value: 'artists/2d', label: 'artists/2d/' },
  { value: 'artists/3d', label: 'artists/3d/' },
  { value: 'artists/vfx', label: 'artists/vfx/' },
  { value: 'animation', label: 'animation/' },
  { value: 'design', label: 'design/' },
  { value: 'audio', label: 'audio/' },
  { value: 'production', label: 'production/' },
  { value: 'ai-assisted', label: 'ai-assisted/' },
  { value: 'other', label: 'other/' },
];

function fillFolderSelect(selected) {
  const select = $('tFolder');
  if (!select) return;
  select.replaceChildren();
  TEAM_FOLDER_OPTIONS.forEach(opt => {
    const node = appEl('option', '', opt.label);
    node.value = opt.value;
    select.append(node);
  });
  if (selected && ![...select.options].some(o => o.value === selected)) {
    const custom = appEl('option', '', selected + '/');
    custom.value = selected;
    select.append(custom);
  }
  select.value = selected || 'other';
}

function renderTeamTree() {
  const root = $('teamTree');
  if (!root) return;
  if (!teamRows.length) { root.textContent = 'Empty team.'; return; }
  // Build a nested object from folder paths, then print like a compact folder tree.
  const tree = {};
  const ensure = (parts) => {
    let node = tree;
    parts.forEach(part => {
      if (!node[part]) node[part] = { __members: [], __kids: {} };
      // migrate if we accidentally stored members at this level as object keys - keep structure
      if (!node[part].__kids) node[part] = { __members: node[part].__members || [], __kids: {} };
      node = node[part].__kids;
    });
    return node;
  };
  // Actually store members on the leaf folder node
  const folderNode = (path) => {
    const parts = String(path || 'other').split('/').filter(Boolean);
    let node = tree;
    parts.forEach((part, index) => {
      if (!node[part]) node[part] = { members: [], children: {} };
      if (index === parts.length - 1) return;
      node = node[part].children;
    });
    const leafName = parts[parts.length - 1];
    // walk again to leaf
    let cur = tree;
    for (let i = 0; i < parts.length; i++) {
      if (!cur[parts[i]]) cur[parts[i]] = { members: [], children: {} };
      if (i === parts.length - 1) return cur[parts[i]];
      cur = cur[parts[i]].children;
    }
    return null;
  };
  teamRows.forEach(member => {
    const path = member.folder || 'other';
    const node = folderNode(path);
    if (node) node.members.push(member);
  });
  const lines = [];
  const walk = (nodeMap, prefix) => {
    const keys = Object.keys(nodeMap).sort((a, b) => {
      // leaders first, then alpha
      if (a === 'leaders') return -1;
      if (b === 'leaders') return 1;
      return a.localeCompare(b);
    });
    keys.forEach((key, index) => {
      const entry = nodeMap[key];
      const last = index === keys.length - 1 && (!entry.members || entry.members.length === 0) && Object.keys(entry.children || {}).length === 0
        ? true
        : index === keys.length - 1;
      // folder line
      const branch = prefix + (index === keys.length - 1 && (!entry.members || !entry.members.length) && !Object.keys(entry.children || {}).length ? '└─ ' : (index === keys.length - 1 ? '└─ ' : '├─ '));
      const isLastFolder = index === keys.length - 1;
      const folderBranch = prefix + (isLastFolder ? '└─ ' : '├─ ');
      lines.push({ type: 'folder', branch: folderBranch, label: key + '/' });
      const childPrefix = prefix + (isLastFolder ? '   ' : '│  ');
      // members under this folder
      const members = entry.members || [];
      const childKeys = Object.keys(entry.children || {});
      members.forEach((member, mi) => {
        const memberLast = mi === members.length - 1 && childKeys.length === 0;
        lines.push({
          type: 'member',
          branch: childPrefix + (memberLast ? '└─ ' : '├─ '),
          label: member.name,
          role: member.role || '',
        });
      });
      walk(entry.children || {}, childPrefix);
    });
  };
  walk(tree, '');
  root.replaceChildren(...lines.map(line => {
    const row = appEl('div', 'tt-row');
    if (line.type === 'folder') {
      row.append(appEl('span', 'tt-branch', line.branch), appEl('span', 'tt-folder', line.label));
    } else {
      row.append(
        appEl('span', 'tt-branch', line.branch),
        appEl('span', 'tt-name', line.label),
        appEl('span', 'tt-role', line.role ? '— ' + line.role : ''),
      );
    }
    return row;
  }));
}

function renderTeamAdmin() {
  const list = $('teamList');
  if (!teamRows.length) {
    list.replaceChildren(appEl('li', 'hint', 'No one in the team yet.'));
    renderTeamTree();
    fillFolderSelect('other');
    return;
  }
  list.replaceChildren(...teamRows.map((member, index) => {
    const item = appEl('li');
    const row = appEl('div');
    row.style.cssText = 'display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap;padding:12px 16px;border:1px solid #2a2a2a;border-radius:12px;background:#111';
    const info = appEl('div');
    info.append(
      appEl('strong', '', member.name),
      appEl('span', 'hint', (member.role || '') + ' · ' + (member.folder || 'other') + '/'),
    );
    const actions = appEl('div');
    actions.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap';
    actions.append(
      teamButton('Edit', () => editTeam(member)),
      teamButton('Up', () => moveTeam(index, -1), index === 0),
      teamButton('Down', () => moveTeam(index, 1), index === teamRows.length - 1),
      teamButton('Delete', () => deleteTeam(member)),
    );
    row.append(info, actions);
    item.append(row);
    return item;
  }));
  renderTeamTree();
  fillFolderSelect(teamEditing ? (teamRows.find(m => m.id === teamEditing) || {}).folder : 'other');
}

function teamBody() {
  return {
    name: $('tName').value.trim(),
    role: $('tRole').value.trim(),
    description: $('tDesc').value.trim(),
    folder: $('tFolder') ? $('tFolder').value : 'other',
  };
}

function editTeam(member) {
  teamEditing = member.id;
  $('tName').value = member.name;
  $('tRole').value = member.role || '';
  $('tDesc').value = member.description || '';
  fillFolderSelect(member.folder || 'other');
  $('teamFormTitle').textContent = 'EDIT ' + member.name.toUpperCase();
  $('teamSave').textContent = 'Save changes';
}

function resetTeamForm() {
  teamEditing = null;
  $('teamForm').reset();
  fillFolderSelect('other');
  $('teamFormTitle').textContent = 'ADD A MEMBER';
  $('teamSave').textContent = 'Add member';
}

async function loadTeamAdmin() {
  try {
    const data = await readDevlog();
    teamRows = data.team || [];
    renderTeamAdmin();
    showMessage('teamMsg', '');
  } catch (err) {
    showMessage('teamMsg', 'Could not load the team.', 'err');
  }
}
$('teamForm').addEventListener('submit', async event => {
  event.preventDefault();
  try {
    if (teamEditing) await api('/api/team?id=' + encodeURIComponent(teamEditing), { method: 'PATCH', body: JSON.stringify(teamBody()) });
    else await api('/api/team', { method: 'POST', body: JSON.stringify(teamBody()) });
    resetTeamForm();
    await loadTeamAdmin();
    showMessage('teamMsg', 'Saved.');
  } catch (err) {
    showMessage('teamMsg', err.message, 'err');
  }
});
$('teamReset').addEventListener('click', resetTeamForm);
async function moveTeam(index, step) {
  const order = teamRows.map(member => member.id);
  const target = index + step;
  [order[index], order[target]] = [order[target], order[index]];
  try {
    await api('/api/team', { method: 'PUT', body: JSON.stringify({ order }) });
    await loadTeamAdmin();
  } catch (err) {
    showMessage('teamMsg', err.message, 'err');
  }
}
async function deleteTeam(member) {
  if (!(await confirmAction({ title: 'Remove ' + member.name + '?', text: 'They leave the team list on the home page.' }))) return;
  try {
    await api('/api/team?id=' + encodeURIComponent(member.id), { method: 'DELETE' });
    if (teamEditing === member.id) resetTeamForm();
    await loadTeamAdmin();
  } catch (err) {
    showMessage('teamMsg', err.message, 'err');
  }
}

// ---------- Employees: permanent 12-character IDs and per-employee folder tree ----------
let employeeRows = [];
let employeeEditing = null;
let employeeViewing = null;

function employeeBody() {
  return {
    name: $('eName').value.trim(),
    role: $('eRole').value.trim(),
    department: $('eDepartment').value.trim(),
    email: $('eEmail').value.trim(),
    phone: $('ePhone').value.trim(),
    hireDate: $('eHireDate').value.trim(),
    status: $('eStatus').value,
    permissions: String($('ePermissions').value || '').split(',').map(p => p.trim()).filter(Boolean),
  };
}

function resetEmployeeForm() {
  employeeEditing = null;
  employeeViewing = null;
  $('employeeForm').reset();
  $('employeeEditId').value = '';
  $('employeeFormTitle').textContent = 'Add employee';
  $('employeeSave').textContent = 'Create employee';
  $('employeeIdDisplay').textContent = '—';
  $('employeeIdHint').hidden = true;
  $('employeeFolderView').hidden = true;
  showMessage('employeesMsg', '');
}

function editEmployee(employee) {
  employeeEditing = employee.id;
  employeeViewing = null;
  $('employeeEditId').value = employee.id;
  $('eName').value = employee.name || '';
  $('eRole').value = employee.role || '';
  $('eDepartment').value = employee.department || '';
  $('eEmail').value = employee.email || '';
  $('ePhone').value = employee.phone || '';
  $('eHireDate').value = employee.hireDate || '';
  $('eStatus').value = employee.status || 'active';
  $('ePermissions').value = Array.isArray(employee.permissions) ? employee.permissions.join(', ') : '';
  $('employeeFormTitle').textContent = 'EDIT ' + (employee.name || '').toUpperCase();
  $('employeeSave').textContent = 'Save changes';
  $('employeeIdDisplay').textContent = employee.id;
  $('employeeIdHint').hidden = false;
  $('employeeFolderView').hidden = true;
  showMessage('employeesMsg', '');
}

function viewEmployeeFolders(employee) {
  employeeViewing = employee.id;
  employeeEditing = null;
  $('employeeEditId').value = '';
  $('employeeFolderView').hidden = false;
  $('folderEmployeeName').textContent = (employee.name || 'Unknown') + ' · ' + employee.id;
  $('folderEmployeeId').textContent = 'ID: ' + employee.id + '  ·  Root: ' + employeeRootPath(employee.id);
  $('folderGrid').replaceChildren();
  loadEmployeeFolders(employee.id);
  showMessage('employeesMsg', '');
}

function employeeRootPath(id) {
  return 'employees/' + id + '/';
}

async function loadEmployeesAdmin() {
  try {
    const data = await api('/api/employees');
    employeeRows = Array.isArray(data.employees) ? data.employees : [];
    renderEmployeesAdmin();
    showMessage('employeesMsg', '');
  } catch (err) {
    showMessage('employeesMsg', 'Could not load employees.', 'err');
  }
}

function renderEmployeesAdmin() {
  const table = $('employeeTable');
  const empty = $('employeesEmpty');
  const wrap = table.closest('.table-wrap') || table.parentElement;
  empty.hidden = employeeRows.length > 0;
  wrap.hidden = employeeRows.length === 0;
  table.replaceChildren(
    appEl('thead', null, appEl('tr', null,
      appEl('th', null, 'ID'),
      appEl('th', null, 'Name'),
      appEl('th', null, 'Role / title'),
      appEl('th', null, 'Department'),
      appEl('th', null, 'Email'),
      appEl('th', null, 'Status'),
      appEl('th', null, 'Created'),
      appEl('th', null, 'Actions'),
    )),
    appEl('tbody', null, ...employeeRows.map((employee, index) => {
      const row = appEl('tr');
      const idCell = appEl('td', 'id-cell', employee.id);
      const nameCell = appEl('td', null, employee.name || '—');
      const roleCell = appEl('td', null, employee.role || '—');
      const deptCell = appEl('td', null, employee.department || '—');
      const emailCell = appEl('td', null, employee.email || '—');
      const statusCell = appEl('td', null, appEl('span', 'badge ' + (employee.status === 'active' ? 'ok' : 'off'), employee.status === 'active' ? 'Active' : 'Inactive'));
      const createdCell = appEl('td', null, employee.createdAt ? new Date(employee.createdAt).toLocaleDateString() : '—');
      const actions = appEl('td');
      actions.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap';
      actions.append(
        empButton('Open folders', () => viewEmployeeFolders(employee)),
        empButton('Edit', () => editEmployee(employee)),
        empButton('Delete', () => deleteEmployee(employee), false, 'danger'),
      );
      row.append(idCell, nameCell, roleCell, deptCell, emailCell, statusCell, createdCell, actions);
      return row;
    })),
  );
  if (employeeViewing) {
    $('employeeForm').reset();
    $('employeeFormTitle').textContent = 'Add employee';
    $('employeeSave').textContent = 'Create employee';
    $('employeeIdDisplay').textContent = '—';
    $('employeeIdHint').hidden = true;
  }
}

function empButton(label, onClick, danger) {
  const button = appEl('button', 'btn btn-secondary btn-sm' + (danger ? ' btn-danger' : ''));
  button.type = 'button';
  button.textContent = label;
  button.addEventListener('click', onClick);
  return button;
}

async function deleteEmployee(employee) {
  if (!(await confirmAction({ title: 'Delete ' + (employee.name || employee.id) + '?', text: 'This removes the employee and all of their files from storage. The ID cannot be reused.' }))) return;
  try {
    await api('/api/employee?id=' + encodeURIComponent(employee.id), { method: 'DELETE' });
    if (employeeEditing === employee.id || employeeViewing === employee.id) resetEmployeeForm();
    await loadEmployeesAdmin();
  } catch (err) {
    showMessage('employeesMsg', err.message, 'err');
  }
}

$('employeeForm').addEventListener('submit', async event => {
  event.preventDefault();
  try {
    if (employeeEditing) {
      await api('/api/employee?id=' + encodeURIComponent(employeeEditing), { method: 'PATCH', body: JSON.stringify(employeeBody()) });
    } else {
      await api('/api/employees', { method: 'POST', body: JSON.stringify(employeeBody()) });
    }
    resetEmployeeForm();
    await loadEmployeesAdmin();
    showMessage('employeesMsg', 'Saved.');
  } catch (err) {
    showMessage('employeesMsg', err.message, 'err');
  }
});
$('employeeReset').addEventListener('click', resetEmployeeForm);
$('refreshEmployees').addEventListener('click', () => loadEmployeesAdmin());
$('folderBack').addEventListener('click', resetEmployeeForm);

// ---------- Employee folders and files ----------
async function loadEmployeeFolders(id) {
  const grid = $('folderGrid');
  grid.replaceChildren();
  try {
    const data = await api('/api/employee-files?id=' + encodeURIComponent(id) + (false ? '' : '&folder='));
    const folders = ['profile', 'documents', 'role', 'history', 'access', 'admin'];
    grid.replaceChildren(...folders.map(folder => {
      const card = appEl('article', 'folder-card');
      const head = appEl('div', 'folder-head');
      const icon = { profile: 'user', documents: 'file-text', role: 'briefcase', history: 'clock', access: 'key', admin: 'settings' }[folder] || 'folder';
      head.append(appEl('i'), appEl('span', null, folder.charAt(0).toUpperCase() + folder.slice(1)));
      head.firstElementChild.dataset.lucide = icon;
      const body = appEl('div', 'folder-body');
      const files = (data.files || []).filter(f => {
        const rel = f.path.slice(`employees/${id}/`.length);
        return rel.split('/')[0] === folder;
      });
      const upload = appEl('div', 'folder-upload');
      const upInput = appEl('input');
      upInput.type = 'file';
      upInput.hidden = true;
      const upBtn = appEl('button', 'btn btn-secondary btn-sm', 'Upload file');
      upBtn.type = 'button';
      const upMsg = appEl('span', 'hint', '');
      upBtn.addEventListener('click', () => upInput.click());
      upInput.addEventListener('change', async () => {
        const file = upInput.files[0];
        if (!file) return;
        upBtn.disabled = true;
        upMsg.textContent = 'Uploading…';
        try {
          const target = await api('/api/employee-file-url', {
            method: 'POST',
            body: JSON.stringify({ id, folder, name: file.name }),
          });
          await fetch(target.uploadUrl, { method: 'PUT', headers: { 'Content-Type': target.contentType || file.type }, body: file, credentials: 'same-origin' });
          upMsg.textContent = 'Uploaded.';
          upInput.value = '';
          loadEmployeeFolders(id);
        } catch (err) {
          upMsg.textContent = 'Upload failed: ' + err.message;
        } finally {
          upBtn.disabled = false;
          setTimeout(() => { upMsg.textContent = ''; }, 3000);
        }
      });
      upload.append(upBtn, upInput, upMsg);
      body.append(upload);
      if (!files.length) {
        body.append(appEl('p', 'folder-empty', 'No files yet.'));
      } else {
        body.replaceChildren(...files.map(file => {
          const row = appEl('div', 'file-row');
          const openLink = appEl('a', 'btn btn-secondary btn-sm', 'Open');
          openLink.href = file.url;
          openLink.target = '_blank';
          openLink.rel = 'noopener';
          const del = appEl('button', 'btn btn-secondary btn-sm btn-danger', 'Delete');
          del.type = 'button';
          del.addEventListener('click', () => deleteEmployeeFile(id, file.path));
          row.append(
            appEl('span', 'file-name', file.name),
            appEl('span', 'file-size', formatBytes(file.size)),
            appEl('div', 'file-actions', openLink, del),
          );
          return row;
        }));
      }
      card.append(head, body);
      return card;
    }));
    refreshIcons();
    showMessage('folderMsg', '');
  } catch (err) {
    showMessage('folderMsg', 'Could not load folders.', 'err');
  }
}

async function deleteEmployeeFile(id, path) {
  if (!(await confirmAction({ title: 'Delete file?', text: 'This file is removed from storage and cannot be undone.' }))) return;
  try {
    await api('/api/employee-file-delete?id=' + encodeURIComponent(id) + '&path=' + encodeURIComponent(path), { method: 'DELETE' });
    loadEmployeeFolders(id);
    toast('File deleted.', 'ok');
  } catch (err) {
    showMessage('folderMsg', err.message, 'err');
  }
}

// ---------- Site text ----------
async function loadSiteAdmin() {
  try {
    const data = await readDevlog();
    const site = data.site || {};
    $('sLine1').value = site.heroLine1 || '';
    $('sLine2').value = site.heroLine2 || '';
    $('sLead').value = site.heroLead || '';
    $('sDiscord').value = site.discordUrl || '';
    $('sTiktok').value = site.tiktokUrl || '';
    $('sFooter').value = site.footerTagline || '';
    showMessage('siteMsg', '');
  } catch (err) {
    showMessage('siteMsg', 'Could not load the site text.', 'err');
  }
}
$('siteForm').addEventListener('submit', async event => {
  event.preventDefault();
  const body = {
    heroLine1: $('sLine1').value.trim(), heroLine2: $('sLine2').value.trim(), heroLead: $('sLead').value.trim(),
    discordUrl: $('sDiscord').value.trim(), tiktokUrl: $('sTiktok').value.trim(), footerTagline: $('sFooter').value.trim(),
  };
  try {
    await api('/api/site', { method: 'PATCH', body: JSON.stringify(body) });
    showMessage('siteMsg', 'Saved. Visitors see the new text on their next page load.');
  } catch (err) {
    showMessage('siteMsg', err.message, 'err');
  }
});
window.addEventListener('hashchange', () => {
  if (location.hash === '#team') loadTeamAdmin();
  if (location.hash === '#site') loadSiteAdmin();
});
if (location.hash === '#team') loadTeamAdmin();
if (location.hash === '#site') loadSiteAdmin();

window.addEventListener('hashchange', () => showView(location.hash.slice(1)));
window.addEventListener('resize', () => requestAnimationFrame(placeIndicators));
$('todayLabel').textContent = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
showView(location.hash.slice(1));

// ===== Opening animation =====
// Shows once per browser session. It leaves when the sign-in check has finished, with a minimum time on screen.
const introStart = performance.now();
(() => {
  const intro = $('adminIntro');
  let seen = false;
  try {
    seen = sessionStorage.getItem('mc-admin-intro') === '1';
    sessionStorage.setItem('mc-admin-intro', '1');
  } catch (err) { /* storage unavailable: play the animation */ }
  if (reduce || seen) {
    intro.remove();
    return;
  }
  const word = $('adminIntroWord');
  [...'Monocross'].forEach((letter, i) => {
    const span = document.createElement('span');
    span.textContent = letter;
    span.style.setProperty('--i', i);
    if (i >= 5) span.className = 'accent';
    word.append(span);
  });
})();

function finishAdminIntro() {
  const intro = $('adminIntro');
  if (!intro) return;
  const wait = Math.max(0, 1300 - (performance.now() - introStart));
  setTimeout(() => {
    intro.classList.add('leave');
    setTimeout(() => intro.remove(), 950);
  }, wait);
}

// ===== Start =====
refreshIcons();
api('/api/session')
  .then(data => (data.admin ? showPanel() : showLogin()))
  .catch(err => {
    showLogin();
    showMessage('loginError', err.message, 'err');
  })
  .finally(finishAdminIntro);

// ---------- Soundtrack: folders, tracks and artwork through the v1 API ----------
const ST_AUDIO = { mp3: 'audio/mpeg', ogg: 'audio/ogg', opus: 'audio/ogg', aac: 'audio/aac', wav: 'audio/wav', flac: 'audio/flac', m4a: 'audio/mp4' };
const ST_IMAGES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
const st = { games: [], gameId: '', folderId: null, editing: null };

async function v1(method, path, body) {
  const response = await fetch('/api/v1/' + path, {
    method, cache: 'no-store',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = data.error && typeof data.error === 'object' ? data.error.message : data.error;
    throw new Error(message || 'Something went wrong');
  }
  return data;
}
const stGame = () => st.games.find(game => game.id === st.gameId);
const stFolders = () => (stGame() && stGame().soundtrack ? stGame().soundtrack.folders : []);
const stTracks = () => (stGame() && stGame().soundtrack ? stGame().soundtrack.tracks : []);
const stInFolder = folderId => stTracks().filter(track => (track.folderId || null) === folderId).sort((a, b) => a.order - b.order);
const stDepth = folder => { let depth = 0; let id = folder.parentId; while (id) { depth += 1; const parent = stFolders().find(item => item.id === id); id = parent ? parent.parentId : null; } return depth; };

async function loadSoundtrackAdmin() {
  try {
    const data = await readDevlog();
    st.games = data.games || [];
    const select = $('stGame');
    if (!st.gameId || !st.games.some(game => game.id === st.gameId)) st.gameId = st.games[0] ? st.games[0].id : '';
    select.replaceChildren(...st.games.map(game => appEl('option', '', game.name)));
    [...select.options].forEach((option, i) => { option.value = st.games[i].id; });
    select.value = st.gameId;
    renderSoundtrackAdmin();
    showMessage('stMsg', st.games.length ? '' : 'Add a game first. Soundtracks belong to games.');
  } catch (err) {
    showMessage('stMsg', 'Could not load the games: ' + err.message, 'err');
  }
}

function stButton(label, onClick, disabled = false) {
  const button = appEl('button', 'btn btn-secondary', label);
  button.type = 'button';
  button.disabled = disabled;
  button.addEventListener('click', onClick);
  return button;
}

// Folder tree and track list. Folders expand and collapse, rename in place, and move by dragging.
let stDrag = null;
const stCollapsed = new Set();

function stAncestors(folderId) {
  const chain = [];
  let id = folderId;
  while (id && chain.length < 20) {
    chain.push(id);
    const folder = stFolders().find(item => item.id === id);
    id = folder ? folder.parentId : null;
  }
  return chain;
}

function stCanDropOnFolder(folderId) {
  if (!stDrag) return false;
  if (stDrag.type === 'track') return true;
  return folderId !== stDrag.id && !stAncestors(folderId).includes(stDrag.id);
}

async function stDropOnFolder(folderId) {
  const drag = stDrag;
  stDrag = null;
  if (!drag) return;
  try {
    if (drag.type === 'folder') {
      if (folderId === drag.id || stAncestors(folderId).includes(drag.id)) return showMessage('stMsg', 'A folder cannot be moved inside itself.', 'err');
      await v1('PATCH', `games/${st.gameId}/soundtrack/folders/${drag.id}`, { parentId: folderId });
    } else {
      await v1('PATCH', `games/${st.gameId}/soundtrack/tracks/${drag.id}`, { folderId });
    }
    await loadSoundtrackAdmin();
  } catch (err) { showMessage('stMsg', err.message, 'err'); }
}

async function stDropOnTrack(target) {
  const drag = stDrag;
  stDrag = null;
  if (!drag || drag.type !== 'track' || drag.id === target.id) return;
  try {
    const folderId = target.folderId || null;
    const order = stInFolder(folderId).map(track => track.id).filter(id => id !== drag.id);
    const at = order.indexOf(target.id);
    order.splice(at < 0 ? order.length : at, 0, drag.id);
    const dragged = stTracks().find(track => track.id === drag.id);
    if ((dragged.folderId || null) !== folderId) {
      await v1('PATCH', `games/${st.gameId}/soundtrack/tracks/${drag.id}`, { folderId });
    }
    await v1('POST', `games/${st.gameId}/soundtrack/tracks/reorder`, { folderId, order });
    await loadSoundtrackAdmin();
  } catch (err) { showMessage('stMsg', err.message, 'err'); }
}

// Menus close when the click lands anywhere else.
document.addEventListener('click', event => {
  document.querySelectorAll('.st-menu[open]').forEach(menu => { if (!menu.contains(event.target)) menu.open = false; });
});

// "Move to…" for phones, where dragging does not work: a list of folders opens in the row.
function stMoveTo(row, kind, thing) {
  if (row.querySelector('.st-move')) return;
  const blocked = new Set();
  if (kind === 'folder') stFolders().forEach(folder => { if (folder.id === thing.id || stAncestors(folder.id).includes(thing.id)) blocked.add(folder.id); });
  const select = appEl('select', 'st-move');
  select.setAttribute('aria-label', 'Move to');
  const hint = new Option('Move to…', '__none', true, true);
  hint.disabled = true;
  select.append(hint, new Option('Main', ''));
  const add = parentId => stFolders().filter(folder => (folder.parentId || null) === parentId && !blocked.has(folder.id)).forEach(folder => {
    select.append(new Option('\u00a0\u00a0'.repeat(stDepth(folder)) + folder.name, folder.id));
    add(folder.id);
  });
  add(null);
  select.addEventListener('change', async () => {
    const target = select.value === '' ? null : select.value;
    try {
      if (kind === 'folder') await v1('PATCH', `games/${st.gameId}/soundtrack/folders/${thing.id}`, { parentId: target });
      else await v1('PATCH', `games/${st.gameId}/soundtrack/tracks/${thing.id}`, { folderId: target });
      await loadSoundtrackAdmin();
    } catch (err) {
      showMessage('stMsg', err.message, 'err');
      select.remove();
    }
  });
  select.addEventListener('keydown', event => { if (event.key === 'Escape') select.remove(); });
  row.append(select);
  select.focus();
}

// A "⋯" menu built from a native details element, so it opens and closes without extra code.
function stMenu(label, items) {
  const menu = appEl('details', 'st-menu');
  const trigger = appEl('summary', 'st-menu-trigger', '⋯');
  trigger.setAttribute('aria-label', label);
  const list = appEl('div', 'st-menu-list');
  for (const [text, action, danger, icon] of items) {
    const option = appEl('button', danger ? 'st-menu-item is-danger' : 'st-menu-item');
    option.type = 'button';
    if (icon) option.append(stIcon(icon));
    option.append(appEl('span', '', text));
    option.addEventListener('click', () => { menu.open = false; action(); });
    list.append(option);
  }
  menu.append(trigger, list);
  return menu;
}

// A Lucide icon. A text fallback can sit inside it: if the library does not load, the fallback stays visible.
function stIcon(name, fallback = '') {
  const icon = appEl('i', 'st-ico', fallback);
  icon.dataset.lucide = name;
  return icon;
}

// Renames a folder in place: Enter or leaving the field saves, Escape cancels.
function stStartRename(folder, label) {
  const input = appEl('input', 'st-rename');
  input.value = folder.name;
  input.maxLength = 60;
  input.setAttribute('aria-label', 'Folder name');
  let done = false;
  const finish = async save => {
    if (done) return;
    done = true;
    const name = input.value.trim();
    if (!save || !name || name === folder.name) return renderSoundtrackAdmin();
    try {
      await v1('PATCH', `games/${st.gameId}/soundtrack/folders/${folder.id}`, { name });
      await loadSoundtrackAdmin();
    } catch (err) {
      showMessage('stMsg', err.message, 'err');
      renderSoundtrackAdmin();
    }
  };
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); finish(true); }
    if (event.key === 'Escape') finish(false);
  });
  input.addEventListener('blur', () => finish(true));
  label.replaceWith(input);
  input.focus();
  input.select();
}

function renderTrackList() {
  const tracks = stInFolder(st.folderId);
  const trackList = $('stTrackList');
  if (!tracks.length) {
    trackList.replaceChildren(appEl('li', 'hint', 'No tracks here yet. Upload one above, or drag a track in.'));
    return;
  }
  trackList.replaceChildren(...tracks.map((track, index) => {
    const item = appEl('li', 'st-track-row');
    item.draggable = true;
    item.addEventListener('dragstart', event => {
      stDrag = { type: 'track', id: track.id };
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', track.id);
    });
    item.addEventListener('dragend', () => { stDrag = null; });
    item.addEventListener('dragover', event => {
      if (!stDrag || stDrag.type !== 'track') return;
      event.preventDefault();
      item.classList.add('is-drop');
    });
    item.addEventListener('dragleave', () => item.classList.remove('is-drop'));
    item.addEventListener('drop', event => {
      event.preventDefault();
      item.classList.remove('is-drop');
      stDropOnTrack(track);
    });
    const info = appEl('div', 'st-track-info');
    const meta = [track.artist, track.durationSeconds ? Math.round(track.durationSeconds) + 's' : '', (track.size / 1048576).toFixed(1) + ' MB', track.hasArtwork ? 'artwork' : ''].filter(Boolean).join(' · ');
    info.append(appEl('strong', '', (index + 1) + '. ' + track.title), appEl('span', 'hint', meta));
    const play = appEl('button', 'st-icon-btn');
    play.append(stIcon('play', '▶'));
    play.type = 'button';
    play.setAttribute('aria-label', 'Play ' + track.title);
    play.addEventListener('click', () => previewTrack(track));
    const menu = stMenu('Track actions', [
      ['Edit details', () => openEditor(track), false, 'pencil'],
      ['Move to…', () => stMoveTo(item, 'track', track), false, 'move'],
      ['Move up', () => moveTrack(index, -1), false, 'arrow-up'],
      ['Move down', () => moveTrack(index, 1), false, 'arrow-down'],
      ['Replace audio file', () => pickFile(ST_AUDIO, file => replaceTrack(track, file)), false, 'upload'],
      ['Set artwork', () => pickFile(ST_IMAGES, file => setArtwork(track, file)), false, 'image'],
      ['Delete track', () => deleteTrack(track), true, 'trash-2'],
    ]);
    const grip = appEl('span', 'st-grip');
    grip.setAttribute('aria-hidden', 'true');
    grip.append(stIcon('grip-vertical'));
    item.append(grip, info, play, menu);
    return item;
  }));
  refreshIcons();
}

// Selecting a folder only changes the highlight and the track list, so a double click on a name still reaches it.
function stSelect(folderId) {
  st.folderId = folderId;
  document.querySelectorAll('#stFolderList .st-name').forEach(node => node.classList.toggle('is-selected', node.dataset.folder === (folderId || '')));
  renderTrackList();
}

// Opening and closing a branch only changes a class, so the height animates in CSS and the tree is not rebuilt.
function stToggleBranch(wrap, folderId) {
  const collapsing = !wrap.classList.contains('is-collapsed');
  wrap.classList.add('is-animating');
  wrap.classList.toggle('is-collapsed', collapsing);
  const holder = wrap.querySelector(':scope > .st-children');
  if (holder) holder.toggleAttribute('inert', collapsing);
  if (collapsing) stCollapsed.add(folderId);
  else stCollapsed.delete(folderId);
  wrap.setAttribute('aria-expanded', String(!collapsing));
  const caret = wrap.querySelector(':scope > .st-node .st-caret');
  if (caret) {
    caret.setAttribute('aria-expanded', String(!collapsing));
    caret.setAttribute('aria-label', collapsing ? 'Expand folder' : 'Collapse folder');
  }
  clearTimeout(wrap.stTimer);
  wrap.stTimer = setTimeout(() => wrap.classList.remove('is-animating'), 340);
}

function renderSoundtrackAdmin() {
  const folders = stFolders();
  const childrenOf = parentId => folders.filter(folder => (folder.parentId || null) === parentId);
  const dropZone = (node, folderId) => {
    node.addEventListener('dragover', event => {
      if (!stCanDropOnFolder(folderId)) return;
      event.preventDefault();
      node.classList.add('is-drop');
    });
    node.addEventListener('dragleave', () => node.classList.remove('is-drop'));
    node.addEventListener('dragenter', () => {
      if (stDrag && !stCanDropOnFolder(folderId)) showMessage('stMsg', 'A folder cannot be moved inside itself.', 'err');
    });
    node.addEventListener('drop', event => {
      event.preventDefault();
      node.classList.remove('is-drop');
      stDropOnFolder(folderId);
    });
  };

  // One branch per folder; null is "Main", the top of the tree.
  const buildBranch = folder => {
    const folderId = folder ? folder.id : null;
    const kids = childrenOf(folderId);
    const open = folder ? !stCollapsed.has(folder.id) : true;
    const wrap = appEl('div', 'st-branch' + (open ? '' : ' is-collapsed') + (kids.length ? '' : ' is-leaf'));
    wrap.setAttribute('role', 'treeitem');
    wrap.setAttribute('aria-expanded', String(open));

    const node = appEl('div', 'st-node');
    dropZone(node, folderId);
    if (folder) {
      node.draggable = true;
      node.addEventListener('dragstart', event => {
        stDrag = { type: 'folder', id: folder.id };
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', folder.id);
      });
      node.addEventListener('dragend', () => { stDrag = null; });
    }

    if (folder && kids.length) {
      const caret = appEl('button', 'st-caret');
      caret.type = 'button';
      caret.setAttribute('aria-expanded', String(open));
      caret.setAttribute('aria-label', open ? 'Collapse folder' : 'Expand folder');
      caret.append(stIcon('chevron-right', '▸'));
      caret.addEventListener('click', () => stToggleBranch(wrap, folder.id));
      node.append(caret);
    } else {
      node.append(appEl('span', 'st-caret-space'));
    }

    const glyph = appEl('span', 'st-glyph');
    glyph.setAttribute('aria-hidden', 'true');
    if (folder) glyph.append(stIcon('folder'), stIcon('folder-open'));
    else glyph.append(stIcon('music'));
    const name = appEl('button', 'st-name' + (folderId === st.folderId ? ' is-selected' : ''), folder ? folder.name : 'Main');
    name.type = 'button';
    name.dataset.folder = folderId || '';
    name.addEventListener('click', () => stSelect(folderId));
    if (folder) name.addEventListener('dblclick', () => stStartRename(folder, name));
    node.append(glyph, name, appEl('span', 'st-count', String(stInFolder(folderId).length)));
    if (folder) {
      node.append(stMenu('Folder actions', [
        ['New subfolder', () => createFolder(folder.id), false, 'folder-plus'],
        ['Rename', () => stStartRename(folder, name), false, 'pencil'],
        ['Set cover', () => pickFile(ST_IMAGES, file => setFolderArtwork(folder, file)), false, 'image'],
        ['Move to…', () => stMoveTo(node, 'folder', folder), false, 'move'],
        ['Delete folder', () => deleteFolder(folder), true, 'trash-2'],
      ]));
    }
    wrap.append(node);

    if (kids.length) {
      const holder = appEl('div', 'st-children');
      const inner = appEl('div', 'st-children-inner');
      kids.forEach(child => inner.append(buildBranch(child)));
      holder.append(inner);
      if (!open) holder.setAttribute('inert', '');
      wrap.append(holder);
    }
    return wrap;
  };

  $('stFolderList').replaceChildren(buildBranch(null));
  renderTrackList();
  refreshIcons();
}

async function createFolder(parentId) {
  const name = window.prompt('Folder name (60 characters or fewer)');
  if (!name || !name.trim()) return;
  try {
    await v1('POST', `games/${st.gameId}/soundtrack/folders`, { name: name.trim(), parentId: parentId || null });
    showMessage('stMsg', 'Folder created.');
    await loadSoundtrackAdmin();
  } catch (err) { showMessage('stMsg', err.message, 'err'); }
}

async function deleteFolder(folder) {
  if (!(await confirmAction({ title: 'Delete folder “' + folder.name + '”?', text: 'Only empty folders can be deleted.' }))) return;
  try {
    await v1('DELETE', `games/${st.gameId}/soundtrack/folders/${folder.id}`);
    if (st.folderId === folder.id) st.folderId = folder.parentId || null;
    await loadSoundtrackAdmin();
  } catch (err) { showMessage('stMsg', err.message, 'err'); }
}

async function moveTrack(index, step) {
  const tracks = stInFolder(st.folderId);
  const target = index + step;
  if (target < 0 || target >= tracks.length) return;
  const order = tracks.map(track => track.id);
  [order[index], order[target]] = [order[target], order[index]];
  try {
    await v1('POST', `games/${st.gameId}/soundtrack/tracks/reorder`, { folderId: st.folderId, order });
    await loadSoundtrackAdmin();
  } catch (err) { showMessage('stMsg', err.message, 'err'); }
}

let stPreviewIndex = -1;
const stClock = seconds => {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  return Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
};
// A function declaration, not a const: showView() can reach this before the file below it has run.
function stDockParts() {
  return {
    dock: $('stDock'), audio: $('stPreview'), play: $('stDockPlay'),
    prev: $('stDockPrev'), next: $('stDockNext'), seek: $('stDockSeek'),
    elapsed: $('stDockTime'), duration: $('stDockDuration'),
  };
}

function stSetDockState(state) {
  const { dock, play } = stDockParts();
  if (!dock) return;
  dock.dataset.state = state;
  if (play) play.setAttribute('aria-label', state === 'playing' ? 'Pause' : state === 'loading' ? 'Loading the track' : 'Play');
}

// Keeps the play button, the skip buttons and the seek bar in step with the audio element.
function stDockSync() {
  const { audio, seek, elapsed, duration, prev, next } = stDockParts();
  if (!audio) return;
  const list = stInFolder(st.folderId);
  if (prev) prev.disabled = stPreviewIndex <= 0;
  if (next) next.disabled = stPreviewIndex < 0 || stPreviewIndex >= list.length - 1;
  const known = Number.isFinite(audio.duration) && audio.duration > 0;
  const progress = known ? (audio.currentTime / audio.duration) * 100 : 0;
  if (seek) {
    seek.value = String(progress);
    seek.style.setProperty('--p', progress.toFixed(2));
    seek.disabled = !known;
  }
  if (elapsed) elapsed.textContent = stClock(audio.currentTime);
  if (duration) duration.textContent = known ? stClock(audio.duration) : '0:00';
}

function stShowDock() {
  const { dock } = stDockParts();
  if (!dock) return;
  dock.hidden = false;
  dock.dataset.loaded = '1';
  document.body.classList.add('has-dock');
  if (dock.querySelector('i[data-lucide]')) refreshIcons();
}

function stHideDock() {
  const { dock, audio } = stDockParts();
  if (audio) {
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
  }
  if (dock) {
    dock.hidden = true;
    delete dock.dataset.loaded;
  }
  document.body.classList.remove('has-dock');
  stPreviewIndex = -1;
}

function stBindDockOnce() {
  if (stBindDockOnce.done) return;
  stBindDockOnce.done = true;
  const { audio, dock, play, seek, prev, next } = stDockParts();
  if (!audio || !dock || !play) return;
  play.addEventListener('click', () => {
    if (!audio.src) return;
    if (audio.paused) audio.play().catch(() => showMessage('stMsg', 'This browser could not play the preview.', 'err'));
    else audio.pause();
  });
  if (prev) prev.addEventListener('click', () => {
    const list = stInFolder(st.folderId);
    if (stPreviewIndex > 0) previewTrack(list[stPreviewIndex - 1]);
  });
  if (next) next.addEventListener('click', () => {
    const list = stInFolder(st.folderId);
    if (stPreviewIndex >= 0 && stPreviewIndex < list.length - 1) previewTrack(list[stPreviewIndex + 1]);
  });
  const close = $('stDockClose');
  if (close) close.addEventListener('click', stHideDock);
  if (seek) seek.addEventListener('input', () => {
    if (!Number.isFinite(audio.duration)) return;
    audio.currentTime = (Number(seek.value) / 100) * audio.duration;
    seek.style.setProperty('--p', Number(seek.value).toFixed(2));
  });
  audio.addEventListener('play', () => stSetDockState('playing'));
  audio.addEventListener('pause', () => stSetDockState('paused'));
  audio.addEventListener('waiting', () => { if (!audio.paused) stSetDockState('loading'); });
  audio.addEventListener('loadedmetadata', stDockSync);
  audio.addEventListener('timeupdate', stDockSync);
  audio.addEventListener('ended', () => {
    const list = stInFolder(st.folderId);
    if (stPreviewIndex >= 0 && stPreviewIndex < list.length - 1) previewTrack(list[stPreviewIndex + 1]);
    else stSetDockState('paused');
  });
}

async function previewTrack(track) {
  try {
    stBindDockOnce();
    const { audio } = stDockParts();
    const list = stInFolder(st.folderId);
    stPreviewIndex = list.findIndex(item => item.id === track.id);
    stShowDock();
    stSetDockState('loading');
    if ($('stDockTitle')) $('stDockTitle').textContent = track.title || 'Track';
    if ($('stDockSub')) $('stDockSub').textContent = [track.artist, track.album].filter(Boolean).join(' · ') || 'Preview';
    stDockSync();
    const data = await v1('GET', `games/${st.gameId}/soundtrack/tracks/${track.id}/stream`);
    // The player may have been closed while the stream URL was loading.
    const dockNode = $('stDock');
    if (!audio || !dockNode || !dockNode.dataset.loaded) return;
    audio.hidden = true;
    audio.src = data.url;
    audio.load();
    await audio.play().catch(() => stSetDockState('paused'));
  } catch (err) {
    stSetDockState('paused');
    showMessage('stMsg', err.message, 'err');
  }
}

function openEditor(track) {
  st.editing = track.id;
  $('stTitle').value = track.title;
  $('stArtist').value = track.artist || '';
  $('stComposer').value = track.composer || '';
  $('stAlbum').value = track.album || '';
  $('stNumber').value = track.trackNumber ?? '';
  $('stDescription').value = track.description || '';
  $('stEditorTitle').textContent = 'EDIT ' + track.title.toUpperCase();
  $('stEditor').hidden = false;
  $('stEditor').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

$('stEditor').addEventListener('submit', async event => {
  event.preventDefault();
  try {
    const number = $('stNumber').value.trim();
    await v1('PATCH', `games/${st.gameId}/soundtrack/tracks/${st.editing}`, {
      title: $('stTitle').value.trim(), artist: $('stArtist').value.trim(), composer: $('stComposer').value.trim(),
      album: $('stAlbum').value.trim(), description: $('stDescription').value.trim(), trackNumber: number === '' ? null : Number(number),
    });
    $('stEditor').hidden = true;
    showMessage('stMsg', 'Track saved.');
    await loadSoundtrackAdmin();
  } catch (err) { showMessage('stMsg', err.message, 'err'); }
});
$('stCancel').addEventListener('click', () => { $('stEditor').hidden = true; });

function pickFile(types, onFile) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = Object.keys(types).map(ext => '.' + ext).join(',');
  input.addEventListener('change', () => { if (input.files[0]) onFile(input.files[0]); });
  input.click();
}

function typeFor(file, types) {
  const ext = file.name.split('.').pop().toLowerCase();
  if (!types[ext]) throw new Error('This file type is not allowed here: .' + ext);
  return { ext, type: types[ext] };
}

// Sends the bytes straight to storage, with progress, then returns the server's token.
async function sendFile(file, kind, trackId, folderId) {
  const { ext, type } = typeFor(file, kind === 'track' ? ST_AUDIO : ST_IMAGES);
  const init = await v1('POST', `games/${st.gameId}/soundtrack/uploads`, { kind, name: 'upload.' + ext, contentType: type, size: file.size, trackId: trackId || null, folderId: folderId || null });
  const progress = $('stProgress');
  progress.hidden = false;
  progress.value = 0;
  await new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open(init.method, init.uploadUrl);
    request.setRequestHeader('Content-Type', type);
    request.upload.onprogress = event => { if (event.lengthComputable) progress.value = event.loaded / event.total; };
    request.onload = () => (request.status >= 200 && request.status < 300 ? resolve() : reject(new Error('Upload failed (' + request.status + ')')));
    request.onerror = () => {
      loadStorageStatus();
      reject(new Error('The upload was blocked before it reached storage. This is usually the bucket CORS rules: see the Storage line above.'));
    };
    request.send(file);
  });
  progress.hidden = true;
  return init.uploadToken;
}

$('stUploadForm').addEventListener('submit', async event => {
  event.preventDefault();
  const file = $('stFile').files[0];
  if (!file) return showMessage('stMsg', 'Choose an audio file first.', 'err');
  try {
    const token = await sendFile(file, 'track');
    const title = file.name.replace(/\.[^.]+$/, '').slice(0, 120) || 'Untitled';
    await v1('POST', `games/${st.gameId}/soundtrack/tracks`, { uploadToken: token, folderId: st.folderId, title });
    $('stFile').value = '';
    showMessage('stMsg', 'Track added. Its title can be edited below.');
    await loadSoundtrackAdmin();
  } catch (err) { showMessage('stMsg', err.message, 'err'); }
});

async function replaceTrack(track, file) {
  try {
    const token = await sendFile(file, 'track', track.id);
    await v1('POST', `games/${st.gameId}/soundtrack/tracks/${track.id}/replace`, { uploadToken: token });
    showMessage('stMsg', 'File replaced. The old file was removed.');
    await loadSoundtrackAdmin();
  } catch (err) { showMessage('stMsg', err.message, 'err'); }
}

async function setArtwork(track, file) {
  try {
    const token = await sendFile(file, 'artwork', track.id);
    await v1('POST', `games/${st.gameId}/soundtrack/tracks/${track.id}/artwork`, { uploadToken: token });
    await loadSoundtrackAdmin();
  } catch (err) { showMessage('stMsg', err.message, 'err'); }
}

async function setFolderArtwork(folder, file) {
  try {
    const token = await sendFile(file, 'artwork', null, folder.id);
    await v1('POST', `games/${st.gameId}/soundtrack/folders/${folder.id}/artwork`, { uploadToken: token });
    await loadSoundtrackAdmin();
  } catch (err) { showMessage('stMsg', err.message, 'err'); }
}

async function deleteTrack(track) {
  if (!(await confirmAction({ title: 'Delete “' + track.title + '”?', text: 'The file and its artwork are removed from storage. This cannot be undone.' }))) return;
  try {
    await v1('DELETE', `games/${st.gameId}/soundtrack/tracks/${track.id}`);
    showMessage('stMsg', 'Track deleted.');
    await loadSoundtrackAdmin();
  } catch (err) { showMessage('stMsg', err.message, 'err'); }
}

$('stGame').addEventListener('change', event => { st.gameId = event.target.value; st.folderId = null; renderSoundtrackAdmin(); });
$('stNewFolder').addEventListener('click', () => createFolder(st.folderId));
window.addEventListener('hashchange', () => { if (location.hash === '#soundtrack') loadSoundtrackAdmin(); });
if (location.hash === '#soundtrack') loadSoundtrackAdmin();

// Storage status: whether the server can reach the bucket, and why not.
async function loadStorageStatus() {
  const line = $('stStorage');
  if (!line) return;
  line.classList.remove('is-error');
  line.textContent = 'Checking storage…';
  try {
    const result = await v1('GET', 'admin/storage');
    const blocked = result.ok && result.cors && result.cors.ok === false;
    line.classList.toggle('is-error', !result.ok || blocked);
    line.textContent = blocked
      ? 'Storage: connected to the bucket ' + result.config.bucket + ', but uploads from this site are blocked. ' + result.cors.message
      : result.ok
      ? 'Storage: connected to the bucket ' + result.config.bucket + '.' + (result.cors && result.cors.ok ? ' Browser uploads are allowed.' : '')
      : 'Storage: ' + result.message + (result.config.note ? ' ' + result.config.note : '') + (result.config.keyIdPreview ? ' Key ID in use: ' + result.config.keyIdPreview + ' from ' + (result.config.keyIdSource || 'unknown') + ' (' + (result.config.environment || 'unknown') + ' environment).' : '');
  } catch (err) {
    line.classList.add('is-error');
    line.textContent = 'Storage: could not check. ' + err.message;
  }
}
window.addEventListener('hashchange', () => { if (location.hash === '#soundtrack') loadStorageStatus(); });
if (location.hash === '#soundtrack') loadStorageStatus();

// Archiving hides a game from the site's list and shows it under "Archived projects" with a note. Restoring puts it back.
async function toggleArchive(game) {
  const archiving = !game.archived;
  if (archiving && !(await confirmAction({ title: 'Archive ' + game.name + '?', text: 'It leaves the games list and appears under Archived projects with the note you write. You can restore it at any time.' }))) return;
  const note = archiving ? (window.prompt('Note shown on the site', game.archiveNote || 'Development paused') || '') : '';
  try {
    await v1('POST', `games/${game.id}/archive`, { archived: archiving, note: note.trim() });
    await loadGames();
  } catch (err) {
    window.alert(err.message);
  }
}

// An icon in front of each page's small heading.
(() => {
  const icons = { overview: 'layout-dashboard', games: 'gamepad-2', devlog: 'newspaper', media: 'images', applications: 'inbox', popups: 'message-square', site: 'layout', team: 'users', soundtrack: 'music' };
  Object.entries(icons).forEach(([id, name]) => {
    const eyebrow = document.querySelector(`#${id} .page-head .eyebrow`);
    if (!eyebrow || eyebrow.querySelector('[data-lucide], svg')) return;
    const icon = document.createElement('i');
    icon.dataset.lucide = name;
    eyebrow.prepend(icon);
  });
  refreshIcons();
})();


// ---------- Visitors and accounts (overview) ----------
async function loadVisits() {
  const overview = document.getElementById('overview');
  if (!overview) return;
  let stats;
  try { stats = await (await fetch('/api/v1/stats', { cache: 'no-store' })).json(); } catch (err) { return; }
  if (!stats || !Array.isArray(stats.days)) return;
  let card = document.getElementById('visitsCard');
  if (!card) {
    card = document.createElement('section');
    card.className = 'card visits-card';
    card.id = 'visitsCard';
    overview.append(card);
  }
  const tile = (label, value) => {
    const box = document.createElement('div');
    box.className = 'visits-tile';
    box.append(appEl('strong', '', String(value)), appEl('span', '', label));
    return box;
  };
  const peak = Math.max(1, ...stats.days.map(day => day.visits));
  const bars = appEl('div', 'visits-bars');
  bars.setAttribute('role', 'img');
  bars.setAttribute('aria-label', 'Visits per day, last 30 days');
  stats.days.forEach(day => {
    const bar = appEl('span', 'visits-bar');
    bar.style.height = Math.max(4, Math.round((day.visits / peak) * 100)) + '%';
    bar.title = day.date + ': ' + day.visits;
    bars.append(bar);
  });
  const tiles = appEl('div', 'visits-tiles');
  tiles.append(tile('Visits (total)', stats.visits), tile('Accounts created', stats.accounts), tile('Today', stats.today), tile('Last 7 days', stats.last7Days), tile('Last 30 days', stats.last30Days));
  card.replaceChildren(appEl('h3', '', 'Visitors and accounts'), tiles, bars, appEl('p', 'visits-note', 'One visit per browser per day. Bots are not counted. An account is counted once, the first time its owner signs in.'));
}
loadVisits();
window.addEventListener('hashchange', () => { if (!location.hash || location.hash === '#overview') loadVisits(); });
