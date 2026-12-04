// Puts a cover image into a slot once its short-lived link arrives. isCurrent() stops a late answer from landing on the wrong cover.
async function fillCover(slot, endpoint, isCurrent) {
  try {
    const response = await fetch(endpoint, { cache: 'no-store', credentials: 'same-origin' });
    if (!response.ok) return;
    const { url } = await response.json();
    if (!isCurrent()) return;
    const img = document.createElement('img');
    img.className = 'mp-art-img';
    img.alt = '';
    img.decoding = 'async';
    img.src = url;
    slot.replaceChildren(img);
  } catch (err) { /* the note mark stays when the cover cannot load */ }
}

document.body.classList.toggle('is-apply', location.pathname.replace(/\/$/, '') === '/form');
document.body.classList.toggle('is-consent', location.pathname.replace(/\/$/, '') === '/oauth/consent');
document.body.classList.toggle('is-callback', location.pathname.replace(/\/$/, '') === '/auth/callback');
if (document.body.classList.contains('is-apply')) document.title = 'Join the crew · Monocross Studios';

document.documentElement.classList.replace('no-js', 'js');

const $ = selector => document.querySelector(selector);
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const finePointer = matchMedia('(hover: hover) and (pointer: fine)').matches;
const PLATFORMS = {
  windows: { label: 'Windows (.exe)', icon: 'monitor' },
  android: { label: 'Android (.apk)', icon: 'smartphone' },
  web: { label: 'Play in browser', icon: 'globe', isWeb: true },
};
const AGE_RATING_LABELS = { L: 'L', '10': '10', '12': '12', '14': '14', '16': '16', '18': '18' };
const MAX_HOME_UPDATES = 2;
const TERMINAL_STATES = ['building updates', 'compiling media', 'optimizing previews'];

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// Lucide icon placeholder; refreshIcons() swaps it for the SVG
function iconEl(name) {
  const node = document.createElement('i');
  node.dataset.lucide = name;
  node.setAttribute('aria-hidden', 'true');
  return node;
}

function refreshIcons() {
  if (window.lucide && typeof window.lucide.createIcons === 'function') window.lucide.createIcons();
}

function formatDate(iso) {
  return new Date(iso + 'T00:00:00').toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

// Newest first: date, then version. Works whatever order the data arrives in.
function byNewest(a, b) {
  return b.date.localeCompare(a.date) || b.version.localeCompare(a.version, undefined, { numeric: true });
}

// Header and mobile menu
const header = $('#siteHeader');
const menuToggle = $('#menuToggle');
const mobileMenu = $('#mobileMenu');

function setMenu(open) {
  menuToggle.setAttribute('aria-expanded', String(open));
  menuToggle.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
  mobileMenu.classList.toggle('open', open);
  document.body.style.overflow = open ? 'hidden' : '';
  if (open) setHeaderHidden(false);
}
menuToggle.addEventListener('click', () => setMenu(menuToggle.getAttribute('aria-expanded') !== 'true'));
mobileMenu.querySelectorAll('a').forEach(link => link.addEventListener('click', () => setMenu(false)));
document.addEventListener('keydown', event => { if (event.key === 'Escape') setMenu(false); });

// Headroom: the bar leaves while the visitor reads downwards and comes straight back on the
// smallest upward move. It never leaves near the top of the page, with the menu open, while a
// dialog is up, or while the keyboard focus is inside it.
const progress = $('#progress');
const HIDE_AFTER = 640;
let lastY = scrollY;
let direction = 0;
let ticking = false;

function setHeaderHidden(hidden) {
  header.classList.toggle('hide', hidden);
  if (hidden) header.removeAttribute('data-visible');
  else header.setAttribute('data-visible', '');
}

function onScroll() {
  ticking = false;
  const y = Math.max(0, scrollY);
  const max = document.documentElement.scrollHeight - innerHeight;
  progress.style.transform = `scaleX(${max > 0 ? y / max : 0})`;
  header.classList.toggle('scrolled', y > 24);

  const moved = y - lastY;
  if (Math.abs(moved) > 4) {
    direction = moved > 0 ? 1 : -1;
    lastY = y;
  }
  const busy = mobileMenu.classList.contains('open')
    || Boolean(document.querySelector('dialog[open]'))
    || header.contains(document.activeElement);
  setHeaderHidden(direction > 0 && y > HIDE_AFTER && !busy);
}
window.addEventListener('scroll', () => {
  if (!ticking) { ticking = true; requestAnimationFrame(onScroll); }
}, { passive: true });
// Keyboard users get the bar back the moment focus reaches it.
header.addEventListener('focusin', () => setHeaderHidden(false));
onScroll();

// Reveal on scroll: one observer for every [data-reveal] on the page, set up in the page-motion
// section below. Elements added later are picked up by a mutation watcher there.

// Game cards: a soft light that follows the pointer across the panel (fine pointers only).
function bindCard(card) {
  if (!finePointer || reduce) return;
  card.addEventListener('pointermove', event => {
    const rect = card.getBoundingClientRect();
    card.style.setProperty('--mx', `${(((event.clientX - rect.left) / rect.width) * 100).toFixed(1)}%`);
    card.style.setProperty('--my', `${(((event.clientY - rect.top) / rect.height) * 100).toFixed(1)}%`);
  }, { passive: true });
}

// Game cards: status, description and download buttons come from the API
function gameState(game) {
  if (game.status === 'in_development') return { label: 'In development', icon: 'hammer', live: true };
  const live = Object.values(game.platforms).some(platform => platform.available && platform.url);
  return live
    ? { label: 'Available', icon: 'badge-check', live: true }
    : { label: 'Unavailable', icon: 'ban', live: false };
}

function setChip(chip, state) {
  chip.className = 'chip' + (state.live ? ' live' : '');
  chip.replaceChildren(iconEl(state.icon), el('span', '', state.label));
}

function disabledButton(text, icon) {
  const node = el('span', 'btn btn-secondary btn-sm');
  node.replaceChildren(iconEl(icon), el('span', '', text));
  node.setAttribute('aria-disabled', 'true');
  return node;
}

function downloadButtons(game) {
  if (game.status === 'in_development') return [disabledButton('Coming soon', 'clock')];
  const buttons = [];
  // Web / browser play first — opens in a new tab
  const web = game.platforms && game.platforms.web;
  if (web && web.available && web.url) {
    const link = el('a', 'btn btn-primary btn-play-web');
    link.href = web.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.append(iconEl('globe'), el('span', '', 'Play in browser'));
    if (web.version) link.append(el('small', '', 'v' + web.version));
    buttons.push(link);
  }
  for (const [key, meta] of Object.entries(PLATFORMS)) {
    if (key === 'web') continue;
    const platform = game.platforms && game.platforms[key];
    if (platform && platform.available && platform.url) {
      const link = el('a', 'btn btn-secondary');
      link.href = platform.url;
      link.target = '_blank';
      link.rel = 'noopener';
      link.append(iconEl(meta.icon), el('span', '', meta.label));
      if (platform.version) link.append(el('small', '', 'v' + platform.version));
      buttons.push(link);
    }
  }
  if (!buttons.length) {
    return [disabledButton('Unavailable', 'ban')];
  }
  return buttons;
}

function gameMediaItems(game) {
  if (Array.isArray(game.media) && game.media.length) return game.media;
  return game.banner && game.banner.src ? [game.banner] : [];
}

function mountGameMedia(container, game, index) {
  const items = gameMediaItems(game);
  const item = items[index] || items[0];
  container.dataset.mediaIndex = String(index);
  // Remove only the slide and placeholder. The control bar lives in the same container,
  // and replaceChildren() would delete it after the first click, leaving the carousel stuck.
  Array.from(container.children).forEach(child => {
    if (!child.classList.contains('media-nav')) child.remove();
  });
  container.classList.remove('is-loading', 'is-broken');
  if (!item) {
    const placeholder = el('div', 'game-placeholder');
    placeholder.append(iconEl('gamepad-2'));
    container.append(placeholder);
  } else if (item.type === 'video') {
    const video = document.createElement('video');
    video.className = 'slide-img on';
    video.src = item.src;
    if (item.poster) video.poster = item.poster;
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.preload = 'metadata';
    video.controls = !finePointer;
    video.setAttribute('aria-label', item.alt || game.name + ' trailer');
    container.classList.add('is-loading');
    video.addEventListener('loadeddata', () => container.classList.remove('is-loading'), { once: true });
    video.addEventListener('error', () => { container.classList.remove('is-loading'); container.classList.add('is-broken'); }, { once: true });
    if (container.dataset.direction) video.classList.add('slide-in-' + container.dataset.direction);
    container.append(video);

  } else {
    const img = document.createElement('img');
    img.className = 'slide-img on';
    img.alt = item.alt || game.name + ' artwork';
    img.loading = 'lazy';
    img.decoding = 'async';
    container.classList.add('is-loading');
    img.addEventListener('load', () => container.classList.remove('is-loading'), { once: true });
    img.addEventListener('error', () => { container.classList.remove('is-loading'); container.classList.add('is-broken'); img.remove(); }, { once: true });
    img.src = item.src;
    if (container.dataset.direction) img.classList.add('slide-in-' + container.dataset.direction);
    container.append(img);
  }
}

function gameCard(game) {
  const state = gameState(game);
  const card = el('article', 'game-card');
  card.dataset.slug = game.slug;
  if (!state.live) card.classList.add('is-unavailable');
  bindCard(card);

  const media = el('div', 'game-media');
  const items = gameMediaItems(game);
  mountGameMedia(media, game, mediaPositions.get(game.slug) || 0);
  card.addEventListener('pointerenter', () => { const video = media.querySelector('video'); if (video) video.play().catch(() => {}); });
  card.addEventListener('pointerleave', () => { const video = media.querySelector('video'); if (video) video.pause(); });
  if (items.length > 1) {
    const nav = el('div', 'media-nav');
    const prev = el('button', 'media-step', '‹');
    prev.type = 'button'; prev.setAttribute('aria-label', 'Previous ' + game.name + ' media');
    const count = el('span', 'media-count', '01 / ' + String(items.length).padStart(2, '0'));
    count.setAttribute('aria-live', 'polite');
    const next = el('button', 'media-step', '›');
    attachIcon(prev, 'chevronLeft', 18, { iconOnly: true });
    attachIcon(next, 'chevronRight', 18, { iconOnly: true });
    next.type = 'button'; next.setAttribute('aria-label', 'Next ' + game.name + ' media');
    const lastIndex = items.length - 1;
    const currentIndex = () => Number(media.dataset.mediaIndex || 0);

    // The carousel stops at both ends. The arrow at an end is disabled, never wrapped around.
    const showIndex = index => {
      const hadFocus = nav.contains(document.activeElement);
      media.dataset.direction = index > Number(media.dataset.mediaIndex || 0) ? 'next' : 'prev';
      mountGameMedia(media, game, index);
      mediaPositions.set(game.slug, index);
      count.textContent = String(index + 1).padStart(2, '0') + ' / ' + String(items.length).padStart(2, '0');
      prev.disabled = index === 0;
      next.disabled = index === lastIndex;
      // A button that just became disabled drops focus, so move focus to the other arrow.
      if (hadFocus && (prev.disabled || next.disabled)) {
        (prev.disabled ? next : prev).focus({ preventScroll: true });
      }
    };
    const goTo = target => {
      const index = Math.min(Math.max(target, 0), lastIndex);
      if (index !== currentIndex()) showIndex(index);
    };

    prev.addEventListener('click', () => goTo(currentIndex() - 1));
    next.addEventListener('click', () => goTo(currentIndex() + 1));
    nav.addEventListener('keydown', event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      goTo(currentIndex() + (event.key === 'ArrowLeft' ? -1 : 1));
    });

    prev.disabled = Number(media.dataset.mediaIndex || 0) === 0;
    next.disabled = Number(media.dataset.mediaIndex || 0) === lastIndex;
    nav.append(prev, count, next);
    media.append(nav);
  }

  const body = el('div', 'game-body');
  const head = el('div', 'game-head');
  const titleWrap = el('div');
  const desc = el('p', 'game-desc', game.description || '');
  titleWrap.append(el('h3', 'game-name', game.name), desc);
  head.append(titleWrap);
  const meta = el('div', 'game-meta');
  const chip = el('span');
  setChip(chip, state);
  meta.append(chip);
  if (game.ageRating && AGE_RATING_LABELS[game.ageRating]) {
    const rating = el('span', 'chip age-rating age-rating-' + game.ageRating.toLowerCase());
    rating.title = game.ageRating === 'L' ? 'Classificação: Livre' : 'Classificação: ' + game.ageRating + ' anos';
    rating.textContent = game.ageRating === 'L' ? 'L' : game.ageRating;
    meta.append(rating);
  }
  const release = game.release || { type: 'tba' };
  const releaseMeta = el('span', 'game-release', releaseLabel(release));
  meta.append(releaseMeta);
  const dl = el('div', 'dl');
  const editions = Array.isArray(game.editions) ? game.editions : [];
  if (editions.length) {
    body.append(head, editionPicker(game, state, dl, desc), meta, dl);
  } else {
    dl.replaceChildren(...downloadButtons(game));
    body.append(head, meta, dl);
  }
  card.append(media, body);
  return card;
}

// Editions are options on one card. Choosing one swaps its description and button in place, with no reload.
function editionPicker(game, state, dl, desc) {
  const group = el('div', 'edition-picker');
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-label', game.name + ' editions');
  const groupName = 'edition-' + game.id;
  const options = game.editions.map((edition, index) => {
    const label = el('label', 'edition-option');
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = groupName;
    radio.value = edition.id;
    radio.checked = index === 0;
    radio.addEventListener('change', () => { if (radio.checked) show(edition); });
    label.append(radio, el('span', '', edition.label));
    group.append(label);
    return { label, edition };
  });
  const show = edition => {
    options.forEach(option => option.label.classList.toggle('is-on', option.edition === edition));
    desc.textContent = edition.description || game.description || '';
    dl.replaceChildren(editionButton(game, state, edition));
  };
  show(game.editions[0]);
  return group;
}
function editionButton(game, state, edition) {
  if (!state.live || !edition.url) return disabledButton(edition.url ? 'Unavailable' : 'Coming soon', 'clock');
  const link = el('a', 'btn btn-primary');
  link.href = edition.url;
  link.target = '_blank';
  link.rel = 'noopener';
  link.append(iconEl('download'), el('span', '', edition.cta || 'Download'));
  return link;
}

function releaseLabel(release) {
  const r = release || { type: 'tba' };
  const monthDay = value => {
    const date = new Date(value + 'T00:00:00Z');
    return new Intl.DateTimeFormat('en-US', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(date).toUpperCase();
  };
  if (r.type === 'confirmed' && r.date) return 'CONFIRMED · ' + monthDay(r.date);
  if (r.type === 'estimated' && r.date) return 'ESTIMATED · ' + monthDay(r.date);
  if (r.type === 'estimated' && r.start && r.end) return 'ESTIMATED · ' + monthDay(r.start) + ' — ' + monthDay(r.end);
  if (r.type === 'estimated' && r.quarter) return 'ESTIMATED · Q' + r.quarter + ' ' + r.year;
  if (r.type === 'estimated' && r.year) return 'ESTIMATED · ' + r.year;
  if (r.type === 'custom') return r.label || 'TBA';
  return 'TBA';
}

// The first game with a banner is shown in the hero, so the first screen already has something to look at.
function renderHeroFeature(list) {
  const feature = $('#heroFeature');
  const game = list.find(item => gameMediaItems(item).length);
  feature.hidden = !game;
  if (!game) return;
  const featured = gameMediaItems(game)[0];
  const media = $('#heroFeatureMedia');
  media.replaceChildren();
  if (featured.type === 'video') {
    const video = document.createElement('video');
    video.src = featured.src;
    if (featured.poster) video.poster = featured.poster;
    video.muted = true;
    video.loop = true;
    video.autoplay = finePointer && !reduce;
    video.playsInline = true;
    media.append(video);
  } else {
    const img = document.createElement('img'); img.loading = 'lazy'; img.decoding = 'async';
    img.src = featured.src;
    img.alt = '';
    media.append(img);
  }
  $('#heroFeatureName').textContent = game.name;
  feature.setAttribute('aria-label', 'Featured: ' + game.name);
}

// Archived projects leave the grid and appear below it, with the reason the team wrote.
function renderArchived(list) {
  const wrap = document.getElementById('archivedWrap');
  const items = document.getElementById('archivedList');
  if (!wrap || !items) return;
  wrap.hidden = !list.length;
  items.replaceChildren(...list.map(game => {
    const item = el('li', 'archived-item');
    item.append(el('strong', 'archived-name', game.name), el('span', 'archived-note', game.archiveNote || 'Development paused'));
    return item;
  }));
}

function renderGames(all) {
  const grid = $('#gameGrid');
  renderArchived(all.filter(game => game.archived));
  const list = all.filter(game => !game.archived);
  if (!list.length) {
    grid.replaceChildren(el('p', 'section-lead', 'New games will appear here.'));
    return;
  }
  const slots = list.map((game, index) => {
    const slot = el('div', 'game-slot');
    slot.dataset.reveal = '';
    slot.style.setProperty('--d', index * 0.12 + 's');
    slot.append(gameCard(game));
    return slot;
  });
  grid.replaceChildren(...slots);
  // Cards built after load are shown straight away, with the same entrance as the rest of the page.
  requestAnimationFrame(() => slots.forEach(slot => slot.classList.add('in')));
  refreshIcons();
}

// Ads: image links in fixed places. Popups: one at a time, after a delay, with a frequency limit.
function adElement(ad) {
  const wrap = el('div', 'ad-wrap');
  const link = el('a', 'ad');
  if (ad.link) {
    link.href = ad.link;
    link.target = '_blank';
    link.rel = 'noopener sponsored';
  } else {
    link.setAttribute('aria-disabled', 'true');
  }
  const img = document.createElement('img');
  img.alt = ad.title;
  img.loading = 'lazy';
  img.decoding = 'async';
  img.addEventListener('error', () => wrap.remove());
  img.src = ad.image.src;
  link.append(img);
  wrap.append(el('span', 'ad-label', 'Advertisement'), link);
  return wrap;
}

function renderAds(ads, settings) {
  const banners = ads.filter(ad => ad.kind === 'banner');
  [['adTop', 'top'], ['adGames', 'games']].forEach(([id, placement]) => {
    const slot = document.getElementById(id);
    const ad = banners.find(item => item.placement === placement);
    slot.replaceChildren(...(ad ? [adElement(ad)] : []));
    slot.hidden = !ad;
  });
  if (settings) startPopupQueue(popupSteps(ads.filter(ad => ad.kind === 'popup'), settings), settings.gapSeconds);
}

// Home popups: one at a time, in this order: Discord and TikTok, then sponsored popups, then the application.
// The first popup waits its own delay after the page loads. Each later one waits for the previous popup to close,
// then at least the gap set in the admin. Each popup follows its own frequency: once per visit or once per day.
const popupDay = () => new Date().toISOString().slice(0, 10);
const popupKey = id => 'mc-pop-' + id;
function popupSeen(step) {
  try {
    if (step.frequency === 'day') return localStorage.getItem(popupKey(step.id)) === popupDay();
    return sessionStorage.getItem(popupKey(step.id)) === '1';
  } catch (err) {
    return false;
  }
}
function markPopupSeen(step) {
  try {
    if (step.frequency === 'day') localStorage.setItem(popupKey(step.id), popupDay());
    else sessionStorage.setItem(popupKey(step.id), '1');
  } catch (err) { /* storage unavailable: the popup may show again */ }
}
function popupSteps(ads, settings) {
  const site = window.__site || {};
  const social = {
    id: 'social', kind: 'community', enabled: settings.social.enabled, frequency: settings.social.frequency, delaySeconds: settings.social.delaySeconds,
    badge: 'Community', caption: 'Monocross Studios', eyebrow: 'Discord & TikTok', title: 'Talk with the team',
    text: 'Ask questions and get news first.',
    points: [{ title: 'Discord', text: 'Follow the builds and talk with the team.' }, { title: 'TikTok', text: 'Short devlog clips every week.' }],
    actions: [
      { label: 'Open Discord', href: site.discordUrl || 'https://discord.gg/kGgzurahuG' },
      { label: 'TikTok', href: site.tiktokUrl || 'https://www.tiktok.com/@monocross_studios', secondary: true },
    ],
  };
  const sponsored = ads.map(ad => ({
    id: ad.id, kind: 'sponsored', enabled: true, frequency: ad.frequency, delaySeconds: ad.delaySeconds || 0,
    badge: 'Sponsored', eyebrow: 'Partner', title: ad.title, image: ad.image,
    actions: ad.link ? [{ label: 'Learn more', href: ad.link, sponsored: true }] : [],
  }));
  const apply = {
    id: 'apply', kind: 'hiring', enabled: settings.apply.enabled, frequency: settings.apply.frequency, delaySeconds: settings.apply.delaySeconds,
    badge: 'Hiring now', caption: 'Monocross Studios', eyebrow: 'Careers', title: 'Join the crew',
    text: 'We are looking for people who make games.',
    points: [
      { title: 'Programmers', text: 'Gameplay, tools and systems.' },
      { title: 'Artists & animators', text: '2D, 3D and motion.' },
      { title: 'Designers & testers', text: 'Levels, interfaces and quality.' },
    ],
    actions: [{ label: 'Apply', href: '/form' }],
  };
  return [social, ...sponsored, apply].filter(step => step.enabled);
}
function applySite(data) {
  const site = data.site || {};
  window.__site = site;
  const lines = document.querySelectorAll('.hero-line > span');
  if (lines[0] && site.heroLine1) lines[0].textContent = site.heroLine1;
  if (lines[1] && site.heroLine2) lines[1].textContent = site.heroLine2;
  const lead = document.querySelector('.hero-lead');
  if (lead && site.heroLead) lead.textContent = site.heroLead;
  if (site.discordUrl) document.querySelectorAll('a[href*="discord.gg"]').forEach(a => { a.href = site.discordUrl; });
  if (site.tiktokUrl) document.querySelectorAll('a[href*="tiktok.com"]').forEach(a => { a.href = site.tiktokUrl; });
  const tagline = document.querySelector('.footer-brand p');
  if (tagline && site.footerTagline) tagline.textContent = site.footerTagline;
  const list = $('#teamList');
  if (list && Array.isArray(data.team)) {
    list.className = 'team-tree-public';
    list.replaceChildren(buildPublicTeamTree(data.team));
  }
}

function buildPublicTeamTree(team) {
  const tree = {};
  const ensureLeaf = (path) => {
    const parts = String(path || 'other').split('/').filter(Boolean);
    let cur = tree;
    parts.forEach((part, i) => {
      if (!cur[part]) cur[part] = { members: [], children: {} };
      if (i < parts.length - 1) cur = cur[part].children;
    });
    let node = tree;
    for (let i = 0; i < parts.length; i++) {
      if (i === parts.length - 1) return node[parts[i]];
      node = node[parts[i]].children;
    }
    return null;
  };
  team.forEach(member => {
    const node = ensureLeaf(member.folder || 'other');
    if (node) node.members.push(member);
  });

  const root = el('div', 'tt-public');
  const memberCard = (member) => {
    const card = el('article', 'team-card team-card--tree');
    const initials = String(member.name || '?').trim().split(/\s+/).map(word => word[0]).join('').slice(0, 2).toUpperCase();
    const avatar = el('div', 'team-avatar', initials);
    avatar.setAttribute('aria-hidden', 'true');
    card.append(avatar, el('h3', 'team-name', member.name), el('p', 'team-role', member.role || ''), el('p', 'team-desc', member.description || ''));
    return card;
  };

  const renderLevel = (nodeMap, depth) => {
    const wrap = el('div', 'tt-level');
    wrap.dataset.depth = String(depth);
    const keys = Object.keys(nodeMap).sort((a, b) => (a === 'leaders' ? -1 : b === 'leaders' ? 1 : a.localeCompare(b)));
    keys.forEach(key => {
      const entry = nodeMap[key];
      const group = el('details', 'tt-folder');
      group.open = depth < 2; // leaders + first level open by default
      const summary = el('summary', 'tt-folder-head');
      const icon = el('i');
      icon.dataset.lucide = 'folder';
      summary.append(icon, el('span', 'tt-folder-name', key + '/'), el('span', 'tt-folder-count', String((entry.members || []).length + Object.keys(entry.children || {}).length)));
      group.append(summary);
      const body = el('div', 'tt-folder-body');
      if ((entry.members || []).length) {
        const grid = el('div', 'tt-members');
        entry.members.forEach(m => grid.append(memberCard(m)));
        body.append(grid);
      }
      if (entry.children && Object.keys(entry.children).length) {
        body.append(renderLevel(entry.children, depth + 1));
      }
      group.append(body);
      wrap.append(group);
    });
    return wrap;
  };

  root.append(renderLevel(tree, 0));
  // icons after paint
  setTimeout(() => { if (typeof refreshIcons === 'function') refreshIcons(); }, 0);
  return root;
}

function renderPopup(step, position) {
  const dialog = $('#popup');
  const image = $('#popupImg');
  dialog.dataset.kind = step.kind || 'default';
  const progress = $('#popupProgress');
  progress.hidden = !position || position.total < 2;
  progress.textContent = position ? `${position.index + 1} of ${position.total}` : '';
  $('#popupVisual').classList.toggle('has-image', Boolean(step.image));
  image.hidden = !step.image;
  if (step.image) { image.src = step.image.src; image.alt = step.image.alt || step.title; }
  $('#popupBadge').textContent = step.badge || '';
  $('#popupBadge').hidden = !step.badge;
  $('#popupCaption').textContent = step.caption || '';
  $('#popupEyebrow').textContent = step.eyebrow || '';
  $('#popupTitle').textContent = step.title;
  const text = $('#popupText');
  text.textContent = step.text || '';
  text.hidden = !step.text;
  const points = $('#popupPoints');
  points.hidden = !(step.points && step.points.length);
  points.replaceChildren(...(step.points || []).map(point => {
    const item = el('li');
    const copy = el('span');
    copy.append(el('strong', '', point.title), el('span', '', point.text));
    item.append(el('span', 'pt-icon'), copy);
    return item;
  }));
  const later = el('button', 'btn btn-secondary', 'Maybe later');
  later.type = 'button';
  later.addEventListener('click', () => dialog.close());
  const links = (step.actions || []).map(action => {
    const link = el('a', action.secondary ? 'btn btn-secondary' : 'btn btn-primary', action.label);
    link.href = action.href;
    if (/^https:\/\//.test(action.href)) attachIcon(link, 'externalLink', 16);
    if (/^https:\/\//.test(action.href)) {
      link.target = '_blank';
      link.rel = action.sponsored ? 'noopener sponsored' : 'noopener';
    }
    return link;
  });
  $('#popupActions').replaceChildren(later, ...links);
}
let popupQueueStarted = false;
function startPopupQueue(steps, gapSeconds) {
  if (popupQueueStarted || document.body.classList.contains('is-apply')) return;
  popupQueueStarted = true;
  const pending = steps.filter(step => !popupSeen(step));
  if (!pending.length) return;

  // Popups are exceptional. Wait for a quiet moment: tab visible, no open dialog,
  // user has scrolled or spent real time, and not mid-interaction with media controls.
  const MIN_GAP_MS = Math.max((Number(gapSeconds) || 0) * 1000, 35000);
  const engagementReady = () => new Promise(resolve => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      window.removeEventListener('scroll', onScroll, { passive: true });
      window.removeEventListener('pointerdown', onPointer, { passive: true });
      clearTimeout(timer);
      resolve();
    };
    const onScroll = () => { if (window.scrollY > 120) finish(); };
    const onPointer = () => { /* presence only; do not finish early */ };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('pointerdown', onPointer, { passive: true });
    // Hard floor so first popup never lands in the first seconds of a visit
    const timer = setTimeout(finish, 28000);
    onScroll();
  });

  const showAt = (index, wait) => setTimeout(async () => {
    if (index >= pending.length) return;
    if (document.hidden) return showAt(index, 4000);
    if (document.querySelector('dialog[open]')) return showAt(index, 4000);
    // Do not interrupt media navigation or focused controls
    const active = document.activeElement;
    if (active && (active.closest('.media-nav') || active.closest('.game-media') || active.closest('form'))) {
      return showAt(index, 5000);
    }
    const step = pending[index];
    const dialog = $('#popup');
    renderPopup(step, { index, total: pending.length });
    markPopupSeen(step);
    dialog.showModal();
    refreshIcons();
    dialog.addEventListener('close', () => {
      const next = pending[index + 1];
      if (next) {
        const nextWait = Math.max(MIN_GAP_MS, (next.delaySeconds || 0) * 1000);
        showAt(index + 1, nextWait);
      }
    }, { once: true });
  }, wait);

  engagementReady().then(() => {
    const firstWait = Math.max((pending[0].delaySeconds || 0) * 1000, 8000);
    showAt(0, firstWait);
  });
}

$('#popupClose').addEventListener('click', () => $('#popup').close());
$('#popup').addEventListener('click', event => { if (event.target === $('#popup')) $('#popup').close(); });

// Swipe the grip down to dismiss a pop-up on touch screens.
(() => {
  const dialog = $('#popup');
  const grip = dialog.querySelector('.popup-grip');
  let startY = null;
  const reset = () => { startY = null; dialog.classList.remove('is-dragging'); dialog.style.setProperty('--drag', '0px'); };
  grip.addEventListener('pointerdown', event => {
    startY = event.clientY;
    grip.setPointerCapture(event.pointerId);
    dialog.classList.add('is-dragging');
  });
  grip.addEventListener('pointermove', event => {
    if (startY === null) return;
    dialog.style.setProperty('--drag', Math.max(0, event.clientY - startY) + 'px');
  });
  grip.addEventListener('pointerup', event => {
    if (startY === null) return;
    const distance = event.clientY - startY;
    reset();
    if (distance > 90) dialog.close();
  });
  grip.addEventListener('pointercancel', reset);
})();

// Updates: at most two on the page, the rest in a dialog
const tabs = $('#devTabs');
const terminal = $('#terminal');
const terminalText = $('#terminalText');
const listEl = $('#updateList');
const errorState = $('#updatesError');
const moreWrap = $('#updatesMore');
const viewAllButton = $('#viewAll');
const allDialog = $('#allUpdates');
const allList = $('#allList');
const lightbox = $('#lightbox');
const lightboxImg = $('#lightboxImg');
const spinner = $('#devSpinner');

let games = [];
let activeSlug = '';
let snapshot = '';
let loaded = false;
let terminalTimer = null;

// Terminal loader: cosmetic progress while the data loads. It stops as soon as the data is in.
function showTerminal(text, ready = false) {
  terminalText.replaceChildren();
  const prompt = el('span', 'prompt', '$ ');
  const label = el('span', ready ? 'ok' : '', text);
  terminalText.append(prompt, label);
  if (!ready) terminalText.append(el('span', 'terminal-caret'));
}

function startTerminal() {
  clearInterval(terminalTimer);
  let index = 0;
  showTerminal(TERMINAL_STATES[0]);
  if (reduce) return;
  terminalTimer = setInterval(() => {
    index = Math.min(index + 1, TERMINAL_STATES.length - 1);
    showTerminal(TERMINAL_STATES[index]);
  }, 700);
}

function finishLoading() {
  if (loaded) return;
  loaded = true;
  clearInterval(terminalTimer);
  showTerminal('ready', true);
  setTimeout(() => { terminal.hidden = true; }, 350);
  errorState.hidden = true;
  listEl.hidden = false;
}

function showError() {
  clearInterval(terminalTimer);
  terminal.hidden = true;
  listEl.hidden = true;
  moreWrap.hidden = true;
  errorState.hidden = false;
  refreshIcons();
}

function buildMedia(media, title) {
  const figure = el('figure');
  if (media.type === 'video') {
    const video = document.createElement('video');
    video.controls = true;
    video.preload = 'metadata';
    video.playsInline = true;
    video.src = media.src;
    if (media.poster) video.poster = media.poster;
    figure.append(video);
  } else {
    const img = document.createElement('img');
    img.alt = media.alt || title;
    img.loading = 'lazy';
    img.decoding = 'async';
    img.src = media.src;
    figure.append(img);
  }
  return figure;
}

function buildUpdate(update) {
  const item = el('li', 'update');
  const copy = el('div', 'update-copy');
  const meta = el('div', 'update-meta');
  const time = el('time', '', formatDate(update.date));
  time.dateTime = update.date;
  const dateGroup = el('span');
  dateGroup.append(iconEl('calendar'), time);
  const versionGroup = el('span');
  versionGroup.append(iconEl('tag'), el('span', '', 'v' + update.version));
  meta.append(dateGroup, versionGroup);
  copy.append(meta, el('h3', 'update-title', update.title));
  update.paragraphs.forEach(text => copy.append(el('p', 'update-text', text)));
  item.append(copy);
  if (update.media.length) {
    const grid = el('div', 'update-media');
    update.media.forEach(media => grid.append(buildMedia(media, update.title)));
    item.append(grid);
  }
  return item;
}

function renderTabs() {
  tabs.replaceChildren(...games.map(game => {
    const tab = el('button', 'tab', game.name);
    tab.type = 'button';
    tab.setAttribute('aria-pressed', String(game.slug === activeSlug));
    tab.addEventListener('click', () => {
      activeSlug = game.slug;
      renderTabs();
      renderUpdates();
    });
    return tab;
  }));
}

function renderUpdates() {
  const game = games.find(entry => entry.slug === activeSlug);
  const all = game ? [...game.updates].sort(byNewest) : [];
  const shown = all.slice(0, MAX_HOME_UPDATES);

  listEl.replaceChildren(...(all.length ? shown.map(buildUpdate) : [el('li', 'empty', 'No updates for this game yet.')]));
  allList.replaceChildren(...all.map(buildUpdate));
  moreWrap.hidden = all.length <= MAX_HOME_UPDATES;
  viewAllButton.replaceChildren(document.createTextNode(`View all updates (${all.length}) `), iconEl('arrow-right'));
  refreshIcons();
}

// Placeholder rows that keep the final shape of an update while the data loads.
function showUpdateSkeleton() {
  const rows = [0, 1].map(() => {
    const row = el('li', 'update-skel');
    row.setAttribute('aria-hidden', 'true');
    row.append(el('span', 'skel-line short'), el('span', 'skel-line'), el('span', 'skel-line long'), el('span', 'skel-block'));
    return row;
  });
  listEl.replaceChildren(...rows);
  listEl.hidden = false;
}

// The data is compared without the changing query string of media links (signed URLs change on every request).
function stableSnapshot(data) {
  return JSON.stringify(data, (key, value) => (typeof value === 'string' && /^https?:\/\//.test(value) ? value.split('?')[0] : value));
}
// Each game remembers the image the visitor is on, so a rebuilt card continues from there.
const mediaPositions = new Map();

async function loadUpdates(first = false, fresh = false) {
  if (!loaded) showUpdateSkeleton();
  spinner.hidden = false;
  try {
    const response = await fetch(fresh ? '/api/devlog?t=' + Date.now() : '/api/devlog', { cache: 'no-store' });
    const data = await response.json().catch(() => ({}));
    data.games = Array.isArray(data.games) ? data.games : [];
    data.ads = Array.isArray(data.ads) ? data.ads : [];
    data.team = Array.isArray(data.team) ? data.team : [];
    if (!response.ok) throw new Error(data.error || 'Could not load updates.');

    const next = stableSnapshot(data);
    games = data.games;
    if (next !== snapshot) {
      snapshot = next;
      games = data.games;
      if (!games.some(game => game.slug === activeSlug)) activeSlug = games.length ? games[0].slug : '';
      renderTabs();
      renderUpdates();
      renderGames(games);
      applySite(data);
      renderAds(data.ads || [], data.popups);
      renderHeroFeature(games);
    }
    finishLoading();
  } catch (err) {
    console.error('Updates could not be loaded:', err);
    if (!loaded) showError();
  } finally {
    spinner.hidden = true;
  }
}

viewAllButton.addEventListener('click', () => allDialog.showModal());
$('#closeAll').addEventListener('click', () => allDialog.close());
allDialog.addEventListener('click', event => { if (event.target === allDialog) allDialog.close(); });
lightbox.addEventListener('click', event => { if (event.target === lightbox) lightbox.close(); });
document.addEventListener('click', event => {
  const img = event.target.closest && event.target.closest('.update-media img');
  if (!img) return;
  lightboxImg.src = img.src;
  lightboxImg.alt = img.alt;
  lightbox.showModal();
});

$('#retryUpdates').addEventListener('click', () => {
  errorState.hidden = true;
  terminal.hidden = false;
  loaded = false;
  startTerminal();
  loadUpdates(true);
});

refreshIcons();
startTerminal();
loadUpdates(true);
document.addEventListener('visibilitychange', () => { if (!document.hidden) loadUpdates(false, true); });

// Check for new updates every 15 seconds, and again when the tab comes back into view.
setInterval(() => { if (!document.hidden) loadUpdates(false, true); }, 15000);


// Public studio telemetry, cached by the server.
(async () => {
  try {
    const response = await fetch('/api/studio', { cache: 'no-store' }); if (!response.ok) throw new Error('telemetry');
    const data = await response.json();
    document.querySelectorAll('[data-metric]').forEach(node => { const key=node.dataset.metric; node.textContent = Number(data.metrics?.[key] || 0).toString().padStart(2,'0'); });
  } catch (err) { document.querySelectorAll('[data-metric]').forEach(node=>{node.textContent='00';}); }
})();

// Command deck: keyboard-first navigation without adding a heavy framework.
(() => {
  const dialog = $('#commandDeck'), trigger = $('#commandTrigger'), input = $('#commandInput'), list = $('#commandList');
  if (!dialog) return;
  const links = [...list.querySelectorAll('a')];
  const open = () => {
    dialog.showModal();
    input.value = '';
    links.forEach(link => { link.hidden = false; });
    input.focus();
  };
  const close = () => { if (dialog.open) dialog.close(); };
  trigger?.addEventListener('click', open);
  // Single-key shortcuts, as printed on the right of each row. Ignored while typing or with a modifier held.
  const shortcuts = { g: '#games', u: '#updates', t: '#team', d: 'discord', k: 'tiktok' };
  document.addEventListener('keydown', event => {
    const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName);
    const plain = !event.metaKey && !event.ctrlKey && !event.altKey;
    if ((event.key === '/' && !typing) || (event.key.toLowerCase() === 'k' && (event.metaKey || event.ctrlKey))) {
      event.preventDefault();
      return open();
    }
    if (event.key === 'Escape') return close();
    if (typing || !plain || document.querySelector('dialog[open]')) return;
    const target = shortcuts[event.key.toLowerCase()];
    if (!target) return;
    const link = target.startsWith('#')
      ? links.find(node => node.getAttribute('href') === target)
      : links.find(node => node.getAttribute('href')?.includes(target));
    if (!link) return;
    event.preventDefault();
    link.click();
  });
  input.addEventListener('input', () => {
    const query = input.value.toLowerCase().trim();
    links.forEach(link => { link.hidden = Boolean(query) && !link.textContent.toLowerCase().includes(query); });
  });
  links.forEach(link => link.addEventListener('click', close));
})();




// Cinema layer: letterbox opens after the boot screen, timecode follows scroll at 24 fps, the lens follows the pointer.
(() => {
  const lens = document.getElementById('lens');
  const tcValue = document.getElementById('tcValue');
  const tcChapter = document.getElementById('tcChapter');
  if (!lens || !tcValue) return;
  const chapters = [...document.querySelectorAll('main section[id]')].map(section => ({ id: section.id, el: section, name: (section.querySelector('.section-title, h1') || section).textContent.trim().slice(0, 18) }));
  const pad = n => String(n).padStart(2, '0');
  let frame = 0;
  function update() {
    frame = 0;
    const max = Math.max(1, document.documentElement.scrollHeight - innerHeight);
    const frames = Math.floor((scrollY / max) * 24 * 60 * 60);
    const f = frames % 24, s = Math.floor(frames / 24) % 60, m = Math.floor(frames / 1440) % 60, h = Math.floor(frames / 86400);
    tcValue.textContent = `${pad(h)}:${pad(m)}:${pad(s)}:${pad(f)}`;
    const mid = scrollY + innerHeight * 0.45;
    let current = chapters[0];
    chapters.forEach(c => { if (c.el.offsetTop <= mid) current = c; });
    if (current && tcChapter.textContent !== current.name) tcChapter.textContent = current.name;
  }
  addEventListener('scroll', () => { if (!frame) frame = requestAnimationFrame(update); }, { passive: true });
  update();

  if (finePointer && !reduce) {
    addEventListener('pointermove', event => {
      lens.style.setProperty('--lx', (event.clientX / innerWidth * 100).toFixed(1) + '%');
      lens.style.setProperty('--ly', (event.clientY / innerHeight * 100).toFixed(1) + '%');
    }, { passive: true });
  }
  // Letterbox opens once the boot screen is gone
  const open = () => document.documentElement.classList.add('cinema-ready');
  if (window.MC_BOOT && MC_BOOT.done) open(); else addEventListener('mc:booted', open, { once: true });
  setTimeout(open, 4200);
})();
/* Loader: leaves when the page and fonts are ready. Short minimum so it never flickers,
   and a hard limit so a slow network can never trap the visitor. */
(function () {
  var loader = document.getElementById('siteLoader');
  if (!loader) return;
  var started = Date.now();
  var leaving = false;
  function leave() {
    if (leaving) return;
    leaving = true;
    var wait = Math.max(0, 500 - (Date.now() - started));
    setTimeout(function () {
      loader.classList.add('done');
      setTimeout(function () { loader.remove(); }, 700);
    }, wait);
  }
  var fontsReady = (document.fonts && document.fonts.ready) ? document.fonts.ready : Promise.resolve();
  var pageReady = document.readyState === 'complete'
    ? Promise.resolve()
    : new Promise(function (resolve) { window.addEventListener('load', resolve, { once: true }); });
  Promise.all([pageReady, fontsReady]).then(leave, leave);
  setTimeout(leave, 4000);
})();
(() => {
  if (!document.body.classList.contains('is-apply')) return;
  const form = $('#applyForm');
  const status = $('#applyStatus');
  const submitButton = $('#applySubmit');
  const dialog = $('#termsDialog');
  const agree = $('#termsAgree');
  const confirmButton = $('#termsSubmit');
  let termsVersion = '';

  async function showApplicationStatusBanner() {
    let stored = null;
    try { stored = JSON.parse(localStorage.getItem('mc_last_application') || 'null'); } catch (err) { stored = null; }
    if (!stored || !stored.id) return;
    let banner = document.getElementById('applyHistoryBanner');
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'applyHistoryBanner';
      banner.className = 'apply-history';
      banner.setAttribute('role', 'status');
      const host = form.parentElement || form;
      host.insertBefore(banner, form);
    }
    banner.textContent = 'Checking your last application…';
    try {
      const response = await fetch('/api/apply?statusId=' + encodeURIComponent(stored.id), { headers: { Accept: 'application/json' }, cache: 'no-store' });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Could not load status');
      const when = data.submittedAt ? new Date(data.submittedAt).toLocaleDateString() : '';
      if (data.status === 'rejected') {
        banner.className = 'apply-history is-rejected';
        banner.innerHTML = '<strong>Last application: rejected</strong>'
          + (when ? ' <span>· ' + when + '</span>' : '')
          + (data.reviewNote ? '<p>' + String(data.reviewNote).replace(/[<>&]/g, c => ({'<':'&lt;','>':'&gt;','&':'&amp;'}[c])) + '</p>' : '<p>No extra note was left.</p>')
          + '<p class="hint">You can submit a new application below if you want.</p>';
      } else if (data.status === 'accepted') {
        banner.className = 'apply-history is-accepted';
        banner.innerHTML = '<strong>Last application: accepted</strong>'
          + (when ? ' <span>· ' + when + '</span>' : '')
          + '<p>Welcome aboard. Your card is on the team page.</p>';
      } else {
        banner.className = 'apply-history is-pending';
        banner.innerHTML = '<strong>Last application: pending review</strong>'
          + (when ? ' <span>· ' + when + '</span>' : '')
          + '<p>We still have your submission. Submitting again is allowed, but wait if you can.</p>';
      }
    } catch (err) {
      banner.className = 'apply-history';
      banner.textContent = 'Could not load the status of your last application.';
    }
  }
  showApplicationStatusBanner();

  const setStatus = (message, isError = false) => {
    status.textContent = message;
    status.classList.toggle('is-error', isError);
  };
  const fieldFor = key => form.querySelector(`[data-field="${key}"]`);
  const setError = (key, message) => {
    const wrap = fieldFor(key);
    if (!wrap) return;
    const error = wrap.querySelector('.field-error');
    if (error) { error.textContent = message; error.hidden = false; }
    const control = wrap.querySelector('.dd-trigger, input, textarea');
    if (control) control.setAttribute('aria-invalid', 'true');
    wrap.classList.add('is-invalid');
    const details = wrap.closest('details');
    if (details) details.open = true; // open optional sections that hold an error
  };
  const clearError = key => {
    const wrap = fieldFor(key);
    if (!wrap) return;
    const error = wrap.querySelector('.field-error');
    if (error) { error.textContent = ''; error.hidden = true; }
    const control = wrap.querySelector('.dd-trigger, input, textarea');
    if (control) control.removeAttribute('aria-invalid');
    wrap.classList.remove('is-invalid');
  };

  // A dropdown of checkboxes. Every option is a real checkbox, so keyboard and screen readers work. Picked items show as tags that remove with one tap.
  const dropdowns = [];
  const buildPicker = (root, name, groups, label, max = 40) => {
    const wrap = el('div', 'dd');
    const lower = label.toLowerCase();
    const trigger = el('button', 'dd-trigger');
    trigger.type = 'button';
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-controls', `dd-${name}`);
    const value = el('span', 'dd-value is-empty', `Select ${lower}`);
    const count = el('span', 'dd-count', `0/${max}`);
    const caret = el('span', 'dd-caret');
    caret.setAttribute('aria-hidden', 'true');
    const caretIcon = el('i', '', '▾');
    caretIcon.dataset.lucide = 'chevron-down';
    caret.append(caretIcon);
    trigger.append(value, count, caret);

    const panel = el('div', 'dd-panel');
    panel.id = `dd-${name}`;
    panel.setAttribute('inert', '');
    const inner = el('div', 'dd-panel-inner');
    const box = el('div', 'dd-box');
    const search = el('input', 'dd-search');
    search.type = 'search';
    search.placeholder = `Search ${lower}`;
    search.setAttribute('aria-label', `Search ${lower}`);
    const scroll = el('div', 'dd-scroll');
    scroll.setAttribute('role', 'group');
    scroll.setAttribute('aria-label', label);
    const note = el('p', 'dd-note');
    const tags = el('div', 'dd-tags');
    const boxes = [];
    const sections = [];
    groups.forEach(group => {
      const section = el('div', 'dd-section');
      if (group.group) section.append(el('h4', 'dd-group', group.group));
      const options = group.items.map(item => {
        const option = el('label', 'dd-option');
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.name = name;
        input.value = item;
        input.addEventListener('change', refresh);
        option.append(input, el('span', 'dd-tick'), el('span', '', item));
        section.append(option);
        boxes.push(input);
        return { option, text: item };
      });
      scroll.append(section);
      sections.push({ section, options });
    });
    box.append(search, scroll, note);
    inner.append(box);
    panel.append(inner);
    wrap.append(trigger, panel, tags);
    root.append(wrap);

    function refresh() {
      const picked = boxes.filter(input => input.checked);
      value.textContent = picked.length ? picked.map(input => input.value).join(', ') : `Select ${lower}`;
      value.classList.toggle('is-empty', !picked.length);
      count.textContent = `${picked.length}/${max}`;
      boxes.forEach(input => {
        const locked = !input.checked && picked.length >= max;
        input.disabled = locked;
        input.parentElement.classList.toggle('is-locked', locked);
      });
      note.textContent = picked.length >= max ? `Limit reached (${max}). Remove one to pick another.` : '';
      tags.replaceChildren(...picked.map(input => {
        const tag = el('button', 'dd-tag');
        tag.type = 'button';
        tag.setAttribute('aria-label', `Remove ${input.value}`);
        tag.append(el('span', '', input.value), el('span', 'dd-x', '✕'));
        tag.addEventListener('click', () => {
          input.checked = false;
          input.dispatchEvent(new Event('change', { bubbles: true }));
          trigger.focus(); // the tag is gone, so focus goes back to the dropdown instead of being lost
        });
        return tag;
      }));
    }
    const setOpen = open => {
      wrap.classList.toggle('is-open', open);
      trigger.setAttribute('aria-expanded', String(open));
      panel.toggleAttribute('inert', !open);
      // On phones the keyboard would cover the list, so the search field is only focused with a mouse or keyboard.
      if (open && window.matchMedia('(hover: hover)').matches) setTimeout(() => search.focus({ preventScroll: true }), 160);
    };
    trigger.addEventListener('click', () => setOpen(!wrap.classList.contains('is-open')));
    search.addEventListener('input', () => {
      const query = search.value.trim().toLowerCase();
      sections.forEach(({ section, options }) => {
        options.forEach(({ option, text }) => { option.hidden = Boolean(query) && !text.toLowerCase().includes(query); });
        section.hidden = options.every(({ option }) => option.hidden);
      });
    });
    wrap.addEventListener('keydown', event => {
      if (event.key === 'Escape' && wrap.classList.contains('is-open')) {
        setOpen(false);
        trigger.focus();
      }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      const visible = boxes.filter(input => !input.disabled && !input.parentElement.hidden && !input.closest('.dd-section').hidden);
      const at = visible.indexOf(document.activeElement);
      if (document.activeElement === trigger && !wrap.classList.contains('is-open')) return;
      event.preventDefault();
      if (event.key === 'ArrowDown') (visible[at + 1] || visible[0] || search).focus();
      else if (at <= 0) search.focus();
      else visible[at - 1].focus();
    });
    document.addEventListener('pointerdown', event => { if (!wrap.contains(event.target)) setOpen(false); });
    wrap.refresh = refresh;
    dropdowns.push(wrap);
    refresh();
  };

  const syncChips = () => dropdowns.forEach(wrap => wrap.refresh());
  const progressBar = document.getElementById('applyProgress');
  const updateProgress = () => {
    const data = new FormData(form);
    const text = key => String(data.get(key) || '').trim();
    const done = [text('name'), /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text('email')), data.getAll('roles').length, data.getAll('languages').length, text('availability')].filter(Boolean).length;
    if (progressBar) {
      if (window.MCUI) window.MCUI.progress.set(progressBar, done / 5);
      else progressBar.value = done / 5;
    }
  };
  form.addEventListener('input', updateProgress);
  form.addEventListener('change', updateProgress);
  form.addEventListener('reset', () => setTimeout(() => { syncChips(); updateProgress(); }, 0));
  const isHttps = value => {
    try { return new URL(value).protocol === 'https:'; } catch (err) { return false; }
  };

  // Returns the first invalid control so the page can focus it. Checks run in the same order as the form.
  const validate = () => {
    const data = new FormData(form);
    const text = key => String(data.get(key) || '').trim();
    const portfolio = text('portfolio');
    const checks = [
      ['name', !text('name'), 'Enter your name.'],
      ['email', !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text('email')), 'Enter a valid email address.'],
      ['roles', !data.getAll('roles').length, 'Pick at least one role.'],
      ['languages', !data.getAll('languages').length, 'Pick at least one language.'],
      ['availability', !text('availability'), 'Tell us when and how much you can work.'],
      ['portfolio', Boolean(portfolio) && !isHttps(portfolio), 'Use a full https:// link.'],
    ];
    let firstInvalid = null;
    checks.forEach(([key, failed, message]) => {
      if (failed) {
        setError(key, message);
        firstInvalid = firstInvalid || fieldFor(key).querySelector('.dd-trigger, input, textarea');
      } else {
        clearError(key);
      }
    });
    return firstInvalid;
  };

  const loadOptions = async () => {
    try {
      const response = await fetch('/api/apply', { headers: { Accept: 'application/json' } });
      if (!response.ok) throw new Error('options unavailable');
      const data = await response.json();
      termsVersion = data.termsVersion;
      const limits = data.limits || { roles: 8, languages: 4, tools: 40 };
      buildPicker($('#rolesPicker'), 'roles', data.options.roles, 'Roles', limits.roles);
      buildPicker($('#languagesPicker'), 'languages', data.options.languages, 'Languages', limits.languages);
      buildPicker($('#toolsPicker'), 'tools', data.options.tools, 'Tools', limits.tools);
      refreshIcons();
      submitButton.disabled = false;
    } catch (err) {
      setStatus('The form could not load. Refresh the page to try again.', true);
    }
  };

  form.addEventListener('input', event => {
    const wrap = event.target.closest('[data-field]');
    if (wrap) clearError(wrap.dataset.field);
  });
  form.addEventListener('change', event => {
    const wrap = event.target.closest('[data-field]');
    if (wrap) clearError(wrap.dataset.field);
  });
  form.addEventListener('reset', () => {
    // form.reset() runs after this event, so the reset work waits one tick.
    setTimeout(() => {
      syncChips();
      form.querySelectorAll('[data-field]').forEach(wrap => clearError(wrap.dataset.field));
    }, 0);
  });

  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!termsVersion) return;
    const firstInvalid = validate();
    if (firstInvalid) {
      setStatus('Check the highlighted fields.', true);
      firstInvalid.focus();
      return;
    }
    setStatus('');
    // The box starts unchecked every time. Nothing is sent until the person agrees in the dialog.
    agree.checked = false;
    confirmButton.disabled = true;
    dialog.showModal();
    agree.focus();
  });

  agree.addEventListener('change', () => { confirmButton.disabled = !agree.checked; });
  agree.closest('.terms-check')?.addEventListener('click', event => {
    if (event.target instanceof Element && event.target.closest('md-checkbox')) return;
    if (window.MCUI) window.MCUI.toggle(agree);
    else agree.click();
  });
  confirmButton.addEventListener('click', async () => {
    if (!agree.checked) return;
    const setSending = busy => {
      if (busy) {
        confirmButton.textContent = 'Sending…';
        if (window.MCUI) window.MCUI.busy(confirmButton, true);
        else confirmButton.disabled = true;
      } else {
        if (window.MCUI) window.MCUI.busy(confirmButton, false);
        else confirmButton.disabled = false;
        confirmButton.textContent = 'I Agree & Submit';
      }
    };
    setSending(true);
    const data = new FormData(form);
    const text = key => String(data.get(key) || '');
    const payload = {
      name: text('name'),
      email: text('email'),
      roles: data.getAll('roles'),
      languages: data.getAll('languages'),
      tools: data.getAll('tools'),
      otherTools: text('otherTools'),
      portfolio: text('portfolio'),
      experience: text('experience'),
      availability: [text('hours'), text('zone'), text('availability').trim()].filter(Boolean).join(' · '),
      notes: text('notes'),
      website: text('website'),
      terms: { accepted: agree.checked === true, version: termsVersion },
    };
    try {
      const response = await fetch('/api/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || 'The application could not be sent.');
      dialog.close();
      form.reset();
      try {
        localStorage.setItem('mc_last_application', JSON.stringify({
          id: result.id,
          submittedAt: new Date().toISOString(),
          name: payload.name,
          email: payload.email,
        }));
      } catch (err) {}
      setStatus('Thanks. Your application is in. We will reply by email.');
      showApplicationStatusBanner();
    } catch (err) {
      dialog.close();
      setStatus(err.message, true);
    } finally {
      setSending(false);
    }
  });

  loadOptions();
})();
// ---------- Animated icons (useAnimations, Lottie JSON played by lottie-web) ----------
// The static icon already on the page stays until the animation has drawn its first frame,
// so a failed download leaves the original icon in place and no space is left empty.
const ANIM_ICONS = {
  menu: { id: 'menu', interaction: 'click-toggle' },
  chevronLeft: { id: 'chevron-left', interaction: 'click-replay' },
  chevronRight: { id: 'chevron-right', interaction: 'click-replay' },
  externalLink: { id: 'external-link', interaction: 'hover-replay' },
  loading: { id: 'loading', interaction: 'loop' },
};
const ANIM_LOTTIE_SRC = 'https://cdn.jsdelivr.net/npm/lottie-web@5.13.0/build/player/lottie_light.min.js';
const ANIM_ICON_BASE = 'https://useanimations.com/icons/';
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const animIcons = new Set();
let lottieLoading = null;

function loadLottie() {
  if (window.lottie) return Promise.resolve(window.lottie);
  if (!lottieLoading) {
    lottieLoading = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = ANIM_LOTTIE_SRC;
      script.crossOrigin = 'anonymous';
      script.onload = () => (window.lottie ? resolve(window.lottie) : reject(new Error('lottie-web did not register')));
      script.onerror = () => reject(new Error('lottie-web failed to load'));
      document.head.append(script);
    });
  }
  return lottieLoading;
}

// One listener for the whole page: every icon follows the reduced-motion setting.
reduceMotion.addEventListener('change', () => animIcons.forEach(icon => icon.sync()));
function sweepAnimIcons() {
  // Only icons that were in the page before are swept: a host that is still being built is not gone.
  animIcons.forEach(icon => { if (icon.seenConnected && !icon.host.isConnected) icon.destroy(); });
}

// attachIcon(host, name, size, options): adds the animated icon inside host.
// options.iconOnly: host has no text, so the text glyph is hidden while the icon plays.
// options.syncAria: host is a toggle; the animation follows its aria-expanded attribute.
function attachIcon(host, name, size = 24, options = {}) {
  const config = ANIM_ICONS[name];
  if (!host || !config || host.dataset.animIcon) return null;
  sweepAnimIcons();
  host.dataset.animIcon = name;

  const interactive = host.closest('button, a') || host;
  const cleanups = [];
  const listen = (target, type, fn) => {
    target.addEventListener(type, fn);
    cleanups.push(() => target.removeEventListener(type, fn));
  };
  let anim = null, slot = null, observer = null, mutation = null, timer = 0, pending = false, active = false, visible = false;
  const icon = { host, destroyed: false, failed: false, seenConnected: host.isConnected, sync: null, destroy: null, setActive: null };
  const motionOff = () => reduceMotion.matches;
  const playFull = () => { if (anim) anim.playSegments([0, anim.totalFrames], true); };

  icon.setActive = value => {
    active = Boolean(value);
    if (!anim) return;
    if (motionOff()) return anim.goToAndStop(active ? anim.totalFrames - 1 : 0, true);
    anim.setDirection(active ? 1 : -1);
    anim.play();
  };
  icon.sync = () => {
    if (!anim) return;
    if (motionOff()) return anim.goToAndStop(config.interaction === 'click-toggle' && active ? anim.totalFrames - 1 : 0, true);
    if (config.interaction === 'loop') (visible ? anim.play() : anim.pause());
  };

  const fail = () => {
    clearTimeout(timer);
    icon.failed = true;
    try { if (anim) anim.destroy(); } catch (err) { /* already released */ }
    if (slot) slot.remove();
    anim = null; slot = null;
    host.classList.remove('is-animated');
  };

  const start = lottie => {
    slot = document.createElement('span');
    slot.className = 'anim-icon';
    slot.setAttribute('aria-hidden', 'true');
    slot.style.width = size + 'px';
    slot.style.height = size + 'px';
    slot.hidden = true;
    host.append(slot);
    anim = lottie.loadAnimation({
      container: slot, renderer: 'svg', loop: config.interaction === 'loop', autoplay: false,
      path: ANIM_ICON_BASE + config.id + '.json',
    });
    timer = setTimeout(fail, 6000);
    anim.addEventListener('data_failed', fail);
    anim.addEventListener('DOMLoaded', () => {
      clearTimeout(timer);
      if (icon.destroyed || !anim) return;
      anim.goToAndStop(0, true);
      slot.hidden = false;
      host.classList.add('is-animated');
      if (config.interaction !== 'loop' && observer) observer.disconnect();
      icon.sync();
    });
  };

  const load = () => {
    if (anim || pending || icon.failed || icon.destroyed) return;
    pending = true;
    loadLottie()
      .then(lottie => { pending = false; if (!icon.destroyed && host.isConnected) start(lottie); })
      .catch(() => { pending = false; icon.failed = true; });
  };

  // Load only when the icon is near the screen; loops play only while visible.
  if ('IntersectionObserver' in window) {
    observer = new IntersectionObserver(entries => {
      entries.forEach(entry => { icon.seenConnected = icon.seenConnected || entry.target.isConnected; visible = entry.isIntersecting; if (visible) load(); icon.sync(); });
    }, { rootMargin: '120px' });
    observer.observe(host);
  } else {
    visible = true;
    load();
  }

  if (config.interaction === 'click-toggle' && !options.syncAria) {
    listen(interactive, 'click', () => icon.setActive(!active));
  }
  if (config.interaction === 'click-replay') listen(interactive, 'click', () => { if (anim && !motionOff()) playFull(); });
  if (config.interaction === 'hover-replay') {
    listen(interactive, 'mouseenter', () => { if (anim && anim.isPaused && !motionOff()) playFull(); });
  }
  if (options.syncAria) {
    mutation = new MutationObserver(() => icon.setActive(host.getAttribute('aria-expanded') === 'true'));
    mutation.observe(host, { attributes: true, attributeFilter: ['aria-expanded'] });
  }

  icon.destroy = () => {
    if (icon.destroyed) return;
    icon.destroyed = true;
    clearTimeout(timer);
    cleanups.forEach(fn => fn());
    if (observer) observer.disconnect();
    if (mutation) mutation.disconnect();
    try { if (anim) anim.destroy(); } catch (err) { /* already released */ }
    if (slot) slot.remove();
    host.classList.remove('is-animated');
    delete host.dataset.animIcon;
    animIcons.delete(icon);
  };
  if (options.iconOnly) host.classList.add('icon-only');
  animIcons.add(icon);
  return icon;
}
attachIcon($('#menuToggle'), 'menu', 24, { syncAria: true, iconOnly: true });
attachIcon($('#devSpinner'), 'loading', 16, { iconOnly: true });
// ---------- Page motion: reveals on scroll, scroll-spy in the navigation ----------
document.documentElement.classList.add('js');
const REVEAL_SELECTOR = '.section-head, .game-card, .release-row, .update, .team-row, .team-card, .ad-slot, .apply-block';
// threshold 0 with a bottom inset: a reveal fires as soon as its top edge enters the band,
// so a section taller than the screen reveals exactly like a short one.
const revealObserver = 'IntersectionObserver' in window ? new IntersectionObserver((entries, observer) => {
  entries.forEach(entry => {
    if (entry.isIntersecting) { entry.target.classList.add('in'); observer.unobserve(entry.target); }
  });
}, { rootMargin: '0px 0px -10% 0px', threshold: 0 }) : null;
function watchReveals(root) {
  const nodes = root.matches && root.matches(REVEAL_SELECTOR) ? [root, ...root.querySelectorAll(REVEAL_SELECTOR)] : root.querySelectorAll ? [...root.querySelectorAll(REVEAL_SELECTOR)] : [];
  nodes.forEach((node, index) => {
    if (node.dataset.revealed) return;
    node.dataset.revealed = '1';
    node.dataset.reveal = '';
    node.style.setProperty('--d', Math.min(index, 4) * 70 + 'ms');
    // Anything already on screen, or already scrolled past, is shown at once. Elements that
    // arrive after load (game and team cards) must never be left invisible above the viewport.
    if (reduce || !revealObserver || node.getBoundingClientRect().top < innerHeight * 0.9) node.classList.add('in');
    else revealObserver.observe(node);
  });
}
watchReveals(document.body);
// Sections reveal as a block too: one observer covers both the section and the pieces inside it.
document.querySelectorAll('section[data-reveal], .wordmark-wrap[data-reveal]').forEach(node => {
  if (reduce || !revealObserver || node.getBoundingClientRect().top < innerHeight * 0.9) node.classList.add('in');
  else revealObserver.observe(node);
});
new MutationObserver(records => records.forEach(record => record.addedNodes.forEach(node => {
  if (node.nodeType === 1) watchReveals(node);
}))).observe(document.body, { childList: true, subtree: true });

const spyLinks = [...document.querySelectorAll('.site-nav a[href^="#"]')];
if ('IntersectionObserver' in window) {
  const spy = new IntersectionObserver(entries => entries.forEach(entry => {
    const link = spyLinks.find(a => a.getAttribute('href') === '#' + entry.target.id);
    if (!link) return;
    link.classList.toggle('active', entry.isIntersecting);
    if (entry.isIntersecting) link.setAttribute('aria-current', 'true'); else link.removeAttribute('aria-current');
  }), { rootMargin: '-45% 0px -50% 0px' });
  ['games', 'updates', 'team'].forEach(id => { const section = document.getElementById(id); if (section) spy.observe(section); });
}
// Scroll parallax for the hero: the cross drifts and fades, the featured card lags a little.
// One rAF loop, paused while the hero is off screen.
(() => {
  const hero = document.querySelector('.hero');
  if (!hero || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const HERO_FADE = 640;
  let frame = 0, visible = true;
  const update = () => {
    frame = 0;
    if (!visible) return;
    const y = Math.min(window.scrollY, 1200);
    hero.style.setProperty('--py', String(y));
    hero.style.setProperty('--pf', String(Math.min(1, y / HERO_FADE).toFixed(3)));
  };
  window.addEventListener('scroll', () => { if (!frame) frame = requestAnimationFrame(update); }, { passive: true });
  if ('IntersectionObserver' in window) new IntersectionObserver(entries => {
    visible = entries[0].isIntersecting;
    if (visible) update();
  }).observe(hero);
})();
// Footer wordmark: its size is measured from the font actually loaded, so the text always fits the screen.
function fitWordmark() {
  const wrap = document.querySelector('.wordmark-wrap');
  const word = document.querySelector('.wordmark');
  if (!wrap || !word) return;
  word.style.fontSize = '100px';
  const range = document.createRange();
  range.selectNodeContents(word);
  const measured = range.getBoundingClientRect().width;
  if (!measured) return;
  const style = getComputedStyle(wrap);
  const available = wrap.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  word.style.fontSize = Math.min(240, (available * 0.98 / measured) * 100) + 'px';
}
fitWordmark();
if (document.fonts && document.fonts.ready) document.fonts.ready.then(fitWordmark);
let wordmarkFrame = 0;
window.addEventListener('resize', () => { cancelAnimationFrame(wordmarkFrame); wordmarkFrame = requestAnimationFrame(fitWordmark); }, { passive: true });

// Soundtrack mini-player. Nothing plays until a visitor chooses a track. The player lives in the page,
// so it keeps playing while the visitor moves around the site. Media comes from short-lived links.
(() => {
  const audio = new Audio();
  audio.preload = 'metadata';
  const state = { gameId: '', gameName: '', queue: [], index: -1, request: 0 };

  const make = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  // Each icon is a Lucide icon with a text fallback inside it: if the library cannot load, the fallback stays visible.
  const button = (label, className, ...icons) => {
    const node = make('button', className);
    node.type = 'button';
    node.setAttribute('aria-label', label);
    node.title = label;
    icons.forEach(([name, fallback]) => {
      const icon = make('i', 'mp-ico ico-' + name, fallback);
      icon.dataset.lucide = name;
      node.append(icon);
    });
    return node;
  };
  const clock = seconds => {
    if (!Number.isFinite(seconds) || seconds < 0) return '--:--';
    return Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
  };

  // ---- the bar ----
  const bar = make('aside', 'mini-player');
  bar.id = 'miniPlayer';
  bar.hidden = true;
  bar.setAttribute('aria-label', 'Soundtrack player');
  const head = make('div', 'mp-head');
  const art = make('div', 'mp-art');
  art.setAttribute('aria-hidden', 'true');
  const titles = make('div', 'mp-titles');
  const title = make('p', 'mp-title', '');
  const subtitle = make('p', 'mp-sub', '');
  titles.append(title, subtitle);
  const minimize = button('Minimize player', 'mp-min', ['chevron-down', '▾']);
  minimize.setAttribute('aria-expanded', 'true');
  head.append(art, titles, minimize);

  const body = make('div', 'mp-body');
  const transport = make('div', 'mp-transport');
  const prev = button('Previous track', 'mp-btn', ['skip-back', '⏮']);
  const play = button('Play', 'mp-btn mp-play', ['play', '▶'], ['pause', '⏸']);
  const next = button('Next track', 'mp-btn', ['skip-forward', '⏭']);
  transport.append(prev, play, next);
  const seekRow = make('div', 'mp-seek');
  const now = make('span', 'mp-time', '0:00');
  const seek = make('input', 'mp-range');
  seek.type = 'range'; seek.min = '0'; seek.max = '100'; seek.step = 'any'; seek.value = '0';
  seek.setAttribute('aria-label', 'Seek');
  const total = make('span', 'mp-time', '--:--');
  seekRow.append(now, seek, total);
  const extras = make('div', 'mp-extras');
  const mute = button('Mute', 'mp-btn mp-small', ['volume-2', '🔊'], ['volume-x', '🔇']);
  const volume = make('input', 'mp-range mp-vol');
  volume.type = 'range'; volume.min = '0'; volume.max = '1'; volume.step = '0.01'; volume.value = '0.8';
  volume.setAttribute('aria-label', 'Volume');
  audio.volume = 0.8;
  const queueToggle = button('Show queue', 'mp-btn mp-small', ['list', '☰']);
  queueToggle.setAttribute('aria-expanded', 'false');
  extras.append(mute, volume, queueToggle);
  const status = make('p', 'mp-status');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  const retry = make('button', 'mp-retry', 'Try again');
  retry.type = 'button';
  retry.hidden = true;
  const list = make('ol', 'mp-queue');
  list.hidden = true;
  list.setAttribute('aria-label', 'Queue');
  body.append(transport, seekRow, extras, status, retry, list);
  bar.append(head, body);
  document.body.append(bar);
  refreshIcons();
  // Tap title/art on mobile to expand the compact bar.
  const expandIfMin = () => {
    if (!bar.classList.contains('is-min')) return;
    bar.classList.remove('is-min');
    document.documentElement.classList.add('mp-expanded');
    minimize.setAttribute('aria-expanded', 'true');
    minimize.setAttribute('aria-label', 'Minimize player');
  };
  art.addEventListener('click', expandIfMin);
  titles.addEventListener('click', expandIfMin);


  // ---- state shown on screen ----
  const setStatus = (text, isError = false) => {
    status.textContent = text;
    status.classList.toggle('is-error', isError);
    retry.hidden = !isError;
  };
  let artToken = 0;
  const showTrack = track => {
    title.textContent = track ? track.title : '';
    subtitle.textContent = track ? [state.gameName, track.artist].filter(Boolean).join(' · ') : '';
    art.replaceChildren();
    art.append(make('span', 'mp-art-mark', '♪'));
    if (track && track.hasArtwork) {
      const token = ++artToken;
      fillCover(art, `/api/v1/games/${encodeURIComponent(state.gameId)}/soundtrack/tracks/${encodeURIComponent(track.id)}/artwork`, () => token === artToken);
    }
    if (track && navigator.mediaSession && window.MediaMetadata) {
      navigator.mediaSession.metadata = new MediaMetadata({ title: track.title, artist: track.artist || '', album: state.gameName });
    }
  };
  const renderQueue = () => {
    list.replaceChildren(...state.queue.map((track, i) => {
      const item = make('li');
      const choose = make('button', 'mp-queue-item' + (i === state.index ? ' is-current' : ''));
      choose.type = 'button';
      choose.setAttribute('aria-label', `Play ${track.title}`);
      if (i === state.index) choose.setAttribute('aria-current', 'true');
      choose.append(make('span', 'mp-q-no', String(i + 1)), make('span', 'mp-q-title', track.title));
      choose.addEventListener('click', () => playAt(i));
      item.append(choose);
      return item;
    }));
  };

  // ---- playback ----
  const markCurrentInPanels = () => {
    document.querySelectorAll('.st-track.is-current').forEach(node => node.classList.remove('is-current'));
    if (!state.queue[state.index]) return;
    const currentId = state.queue[state.index].id;
    document.querySelectorAll('.st-track').forEach(row => {
      if (row.dataset.trackId === currentId) row.classList.add('is-current');
    });
  };
  const playAt = async index => {
    if (index < 0 || index >= state.queue.length) return;
    const track = state.queue[index];
    state.index = index;
    const request = ++state.request;
    bar.hidden = false;
    document.documentElement.classList.add('has-mini-player');
    if (window.matchMedia('(max-width: 759px)').matches) {
      bar.classList.add('is-min');
      document.documentElement.classList.remove('mp-expanded');
    } else {
      document.documentElement.classList.add('mp-expanded');
    }
    showTrack(track);
    renderQueue();
    markCurrentInPanels();
    setStatus('Loading…');
    try {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      const response = await fetch(`/api/v1/games/${encodeURIComponent(state.gameId)}/soundtrack/tracks/${encodeURIComponent(track.id)}/stream`, { cache: 'no-store', credentials: 'same-origin' });
      const data = await response.json().catch(() => ({}));
      if (request !== state.request) return;
      if (!response.ok) {
        const msg = (data.error && (data.error.message || data.error)) || data.message || 'This track is not available right now.';
        throw new Error(typeof msg === 'string' ? msg : 'This track is not available right now.');
      }
      if (!data.url) throw new Error('No stream URL returned.');
      // Same-origin proxy — no crossOrigin needed; avoids DBByte CORS failures.
      audio.src = data.url;
      audio.load();
      await audio.play();
      setStatus('');
    } catch (err) {
      if (request !== state.request) return;
      const blocked = err && (err.name === 'NotAllowedError' || /play\(\)/i.test(String(err.message || '')));
      setStatus(blocked ? 'Press play to start the track.' : (err.message || 'This track could not be played.'), !blocked);
      play.classList.remove('is-playing');
    }
  };
  const togglePlay = () => {
    if (!audio.src) return playAt(Math.max(0, state.index));
    if (audio.paused) audio.play().then(() => setStatus('')).catch(() => setStatus('Press play to start the track.'));
    else audio.pause();
  };

  play.addEventListener('click', togglePlay);
  next.addEventListener('click', () => playAt(state.index + 1));
  prev.addEventListener('click', () => {
    if (audio.currentTime > 3) audio.currentTime = 0;
    else playAt(state.index - 1);
  });
  retry.addEventListener('click', () => playAt(state.index));
  seek.addEventListener('input', () => {
    if (Number.isFinite(audio.duration)) audio.currentTime = (Number(seek.value) / 100) * audio.duration;
  });
  volume.addEventListener('input', () => {
    audio.volume = Number(volume.value);
    audio.muted = audio.volume === 0;
    mute.classList.toggle('is-muted', audio.muted);
  });
  mute.addEventListener('click', () => {
    audio.muted = !audio.muted;
    mute.setAttribute('aria-label', audio.muted ? 'Unmute' : 'Mute');
    mute.classList.toggle('is-muted', audio.muted);
  });
  queueToggle.addEventListener('click', () => {
    list.hidden = !list.hidden;
    queueToggle.setAttribute('aria-expanded', String(!list.hidden));
    queueToggle.setAttribute('aria-label', list.hidden ? 'Show queue' : 'Hide queue');
  });
  minimize.addEventListener('click', () => {
    const minimized = !bar.classList.contains('is-min');
    bar.classList.toggle('is-min', minimized);
    document.documentElement.classList.toggle('mp-expanded', !minimized);
    minimize.setAttribute('aria-expanded', String(!minimized));
    minimize.setAttribute('aria-label', minimized ? 'Expand player' : 'Minimize player');
  });

  audio.addEventListener('play', () => { play.classList.add('is-playing'); play.setAttribute('aria-label', 'Pause'); setStatus(''); });
  audio.addEventListener('pause', () => { play.classList.remove('is-playing'); play.setAttribute('aria-label', 'Play'); });
  audio.addEventListener('waiting', () => setStatus('Buffering…'));
  audio.addEventListener('canplay', () => setStatus(''));
  audio.addEventListener('loadedmetadata', () => { total.textContent = clock(audio.duration); });
  audio.addEventListener('timeupdate', () => {
    now.textContent = clock(audio.currentTime);
    if (Number.isFinite(audio.duration) && audio.duration > 0) seek.value = String((audio.currentTime / audio.duration) * 100);
  });
  audio.addEventListener('ended', () => playAt(state.index + 1));
  audio.addEventListener('error', () => {
    const code = audio.error && audio.error.code;
    const hints = { 1: 'Playback was aborted.', 2: 'Network error while loading the track.', 3: 'This audio format could not be decoded.', 4: 'This track source is missing or blocked.' };
    setStatus(hints[code] || 'This track could not be played.', true);
  });

  // ---- the game cards: a soundtrack panel with the game's folders ----
  const orderFor = (tracks, folders) => {
    const out = [];
    const walk = parentId => {
      tracks.filter(track => (track.folderId || null) === parentId).sort((a, b) => a.order - b.order).forEach(track => out.push({ track, folder: parentId }));
      folders.filter(folder => (folder.parentId || null) === parentId).forEach(folder => walk(folder.id));
    };
    walk(null);
    return out;
  };
  const decorate = () => {
    const known = typeof games !== 'undefined' ? games : [];
    document.querySelectorAll('.game-card').forEach(card => {
      if (card.dataset.soundtrack) return;
      const game = known.find(item => item.slug === card.dataset.slug);
      if (!game || !game.soundtrack || !game.soundtrack.tracks || !game.soundtrack.tracks.length) return;
      card.dataset.soundtrack = '1';
      const sequence = orderFor(game.soundtrack.tracks, game.soundtrack.folders || []);
      const toggle = make('button', 'btn btn-secondary st-toggle', `Soundtrack · ${game.soundtrack.tracks.length}`);
      toggle.type = 'button';
      toggle.setAttribute('aria-expanded', 'false');
      const musicIcon = make('i', 'st-toggle-ico');
      musicIcon.dataset.lucide = 'music';
      toggle.prepend(musicIcon);
      const panel = make('section', 'st-panel');
      panel.hidden = true;
      panel.setAttribute('aria-label', game.name + ' soundtrack');
      const positionOf = new Map(sequence.map((entry, index) => [entry.track.id, index]));
      const tracksIn = folderId => game.soundtrack.tracks.filter(track => (track.folderId || null) === folderId).sort((a, b) => a.order - b.order);
      const foldersIn = parentId => (game.soundtrack.folders || []).filter(folder => (folder.parentId || null) === parentId);
      const countTracks = folderId => tracksIn(folderId).length + foldersIn(folderId).reduce((sum, child) => sum + countTracks(child.id), 0);
      const rowFor = track => {
        const position = positionOf.get(track.id);
        const row = make('button', 'st-track');
        row.type = 'button';
        row.dataset.trackId = track.id;
        row.append(make('span', 'st-no', track.trackNumber != null ? String(track.trackNumber) : String(position + 1)), make('span', 'st-name', track.title), make('span', 'st-meta', [track.artist, clock(track.durationSeconds)].filter(part => part && part !== '--:--').join(' · ')));
        row.setAttribute('aria-label', `Play ${track.title}`);
        row.addEventListener('click', () => {
          state.gameId = game.id;
          state.gameName = game.name;
          state.queue = sequence.map(entry => entry.track);
          playAt(position);
        });
        return row;
      };
      // A folder is a group that opens and closes with a height animation (a class change, no rebuild).
      const groupFor = folder => {
        const group = make('div', 'st-group');
        const head = make('button', 'st-group-head');
        head.type = 'button';
        head.setAttribute('aria-expanded', 'true');
        const icons = [['chevron-right', 'st-g-caret', '▸'], ['folder', 'st-g-closed', ''], ['folder-open', 'st-g-opened', '']].map(([name, cls, fallback]) => {
          const icon = make('i', 'st-g-ico ' + cls, fallback);
          icon.dataset.lucide = name;
          return icon;
        });
        head.append(...icons, make('span', 'st-group-name', folder.name), make('span', 'st-group-count', String(countTracks(folder.id))));
        if (folder.hasArtwork) {
          const cover = make('span', 'st-group-cover');
          head.prepend(cover);
          fillCover(cover, `/api/v1/games/${encodeURIComponent(game.id || game.slug)}/soundtrack/folders/${encodeURIComponent(folder.id)}/artwork`, () => cover.isConnected);
        }
        const body = make('div', 'st-group-body');
        const inner = make('div', 'st-group-inner');
        tracksIn(folder.id).forEach(track => inner.append(rowFor(track)));
        foldersIn(folder.id).filter(child => countTracks(child.id) > 0).forEach(child => inner.append(groupFor(child)));
        body.append(inner);
        head.addEventListener('click', () => {
          const collapsed = group.classList.toggle('is-collapsed');
          head.setAttribute('aria-expanded', String(!collapsed));
          body.toggleAttribute('inert', collapsed);
        });
        group.append(head, body);
        return group;
      };
      tracksIn(null).forEach(track => panel.append(rowFor(track)));
      foldersIn(null).filter(folder => countTracks(folder.id) > 0).forEach(folder => panel.append(groupFor(folder)));
      toggle.addEventListener('click', () => {
        const open = panel.hidden;
        panel.hidden = !open;
        toggle.setAttribute('aria-expanded', String(open));
      });
      const bodyEl = card.querySelector('.game-body');
      if (bodyEl) bodyEl.append(toggle, panel);
      refreshIcons();
    });
  };
  let frame = 0;
  new MutationObserver(() => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(decorate);
  }).observe(document.body, { childList: true, subtree: true });
  decorate();
})();

// Accounts: sign-in and sign-up from the header, the page that finishes a sign-in (/auth/callback),
// and the game connection page (/oauth/consent). The Supabase library loads from jsDelivr on first use.
let supabaseClient = null;
const SUPABASE_SDK = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.116.0/dist/umd/supabase.js';
const CALLBACK_PATH = '/auth/callback';

function loadSupabase() {
  if (supabaseClient) return Promise.resolve(supabaseClient);
  return (async () => {
    const response = await fetch('/api/v1/config', { cache: 'no-store' });
    const config = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error((config.error && config.error.message) || 'Sign-in is not available right now.');
    if (!window.supabase) {
      await new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = SUPABASE_SDK;
        script.onload = resolve;
        script.onerror = () => reject(new Error('Sign-in could not be loaded. Check your connection and try again.'));
        document.head.append(script);
      });
    }
    supabaseClient = window.supabase.createClient(config.supabaseUrl, config.publishableKey);
    return supabaseClient;
  })();
}

// After Google, Discord or e-mail confirmation the browser comes back to /auth/callback, which then returns the player where they were.
// The return address is kept in the browser (valid for one hour), so the address Supabase must allow is just /auth/callback, with no query string.
function redirectAfterLogin() {
  try {
    localStorage.setItem('mc-next', JSON.stringify({ path: location.pathname + location.search, at: Date.now() }));
  } catch (err) { /* private mode: the player is sent to the home page */ }
  return location.origin + CALLBACK_PATH;
}
function takeNext() {
  try {
    const saved = JSON.parse(localStorage.getItem('mc-next') || 'null');
    localStorage.removeItem('mc-next');
    if (saved && Date.now() - saved.at < 3600000) return saved.path;
  } catch (err) { /* no saved address */ }
  return new URLSearchParams(location.search).get('next');
}
function safeNext(value) {
  return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') ? value : '/';
}

function showOverlay(title, sub = '') {
  const overlay = document.getElementById('routeOverlay');
  overlay.querySelector('.route-title').textContent = title;
  overlay.querySelector('.route-sub').textContent = sub;
  overlay.hidden = false;
}
function hideOverlay() {
  document.getElementById('routeOverlay').hidden = true;
}

// Tells the server who is signed in. Only accounts with a staff role get a staff session.
async function syncSession(client) {
  const { data } = await client.auth.getSession();
  if (!data.session) return null;
  const response = await fetch('/api/v1/auth/session', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
    body: JSON.stringify({ accessToken: data.session.access_token }),
  });
  return response.ok ? response.json() : null;
}

// On the game connection page the page reloads and continues by itself; elsewhere the visitor sees the redirect message.
function finishSignIn() {
  if (document.body.classList.contains('is-consent')) return location.reload();
  showOverlay('Redirecting to the main website...', 'Please wait...');
  setTimeout(() => location.reload(), 900);
}

function makeButton(label, className, type = 'button') {
  const node = document.createElement('button');
  node.type = type;
  node.className = className;
  node.textContent = label;
  return node;
}

function makeField(labelText, type, autocomplete) {
  const wrap = document.createElement('label');
  wrap.className = 'auth-field';
  const text = document.createElement('span');
  text.textContent = labelText;
  const input = document.createElement('input');
  input.type = type;
  input.name = autocomplete;
  input.autocomplete = autocomplete;
  wrap.append(text, input);
  return { wrap, input };
}

function openAuthDialog() {
  const dialog = document.createElement('dialog');
  dialog.className = 'auth-dialog';
  dialog.setAttribute('aria-labelledby', 'authTitle');
  const form = document.createElement('form');
  form.className = 'auth-form';
  form.noValidate = true;

  const title = document.createElement('h2');
  title.id = 'authTitle';
  title.textContent = 'Sign in';
  const copy = document.createElement('p');
  copy.className = 'auth-copy';
  copy.textContent = 'Use your account to link games and open the staff tools.';
  const email = makeField('Email', 'email', 'email');
  const password = makeField('Password', 'password', 'current-password');
  const status = document.createElement('p');
  status.className = 'apply-status';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');

  const signIn = makeButton('Sign in', 'btn btn-primary', 'submit');
  const create = makeButton('Create account', 'btn btn-secondary');
  const separator = document.createElement('p');
  separator.className = 'auth-sep';
  separator.textContent = 'or continue with';
  const social = document.createElement('div');
  social.className = 'auth-social';
  const providers = [['google', 'Google'], ['discord', 'Discord']].map(([id, label]) => {
    const button = makeButton('Continue with ' + label, 'btn btn-secondary');
    button.addEventListener('click', async () => {
      try {
        const client = await loadSupabase();
        const { error } = await client.auth.signInWithOAuth({ provider: id, options: { redirectTo: redirectAfterLogin() } });
        if (error) throw error;
      } catch (err) { showError(err.message); }
    });
    return button;
  });
  social.append(...providers);
  const close = makeButton('Close', 'auth-close');
  form.append(title, copy, email.wrap, password.wrap, status, signIn, create, separator, social, close);
  dialog.append(form);
  document.body.append(dialog);
  dialog.addEventListener('close', () => dialog.remove());

  const showError = message => {
    status.textContent = message;
    status.classList.add('is-error');
    signIn.disabled = create.disabled = false;
  };
  const showInfo = message => {
    status.textContent = message;
    status.classList.remove('is-error');
  };
  // Checks the fields before anything is sent, and gives the next step.
  const credentials = () => {
    const address = email.input.value.trim();
    const secret = password.input.value;
    if (!address || !secret) {
      showError('Enter your email and password, or continue with Google or Discord.');
      return null;
    }
    if (secret.length < 8) {
      showError('Your password needs at least 8 characters.');
      return null;
    }
    return { email: address, password: secret };
  };

  form.addEventListener('submit', async event => {
    event.preventDefault();
    status.classList.remove('is-error');
    const values = credentials();
    if (!values) return;
    signIn.disabled = create.disabled = true;
    showInfo('Signing in…');
    try {
      const client = await loadSupabase();
      const { error } = await client.auth.signInWithPassword(values);
      if (error) {
        const notConfirmed = /not confirmed/i.test(error.message || '');
        return showError(notConfirmed ? 'Confirm your email first. Check your inbox for the link.' : 'That email and password did not match. Try again.');
      }
      await syncSession(client);
      dialog.close();
      finishSignIn();
    } catch (err) { showError(err.message); }
  });
  create.addEventListener('click', async () => {
    status.classList.remove('is-error');
    const values = credentials();
    if (!values) return;
    signIn.disabled = create.disabled = true;
    showInfo('Creating your account…');
    try {
      const client = await loadSupabase();
      const { data, error } = await client.auth.signUp({ ...values, options: { emailRedirectTo: redirectAfterLogin() } });
      if (error) return showError(error.message);
      if (data && data.session) {
        await syncSession(client);
        dialog.close();
        return finishSignIn();
      }
      signIn.disabled = create.disabled = false;
      showInfo('Account created. Check your email for the confirmation link, then sign in.');
    } catch (err) { showError(err.message); }
  });
  close.addEventListener('click', () => dialog.close());
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
  email.input.focus();
}

function hasStoredSession() {
  try {
    return Object.keys(localStorage).some(key => key.startsWith('sb-') && key.endsWith('-auth-token'));
  } catch (err) {
    return false;
  }
}

function markSignedIn(button) {
  loadSupabase().then(client => client.auth.getSession()).then(({ data }) => {
    if (!data.session) return;
    button.textContent = 'Sign out';
    button.dataset.state = 'in';
  }).catch(() => {});
}

async function signOut() {
  try {
    const client = await loadSupabase();
    await client.auth.signOut();
    await fetch('/api/v1/auth/session', { method: 'DELETE', cache: 'no-store' });
  } finally {
    location.reload();
  }
}

function addAccountButton() {
  const bar = document.querySelector('.header-inner');
  if (!bar || document.querySelector('.account-btn')) return;
  const button = makeButton('Sign in', 'btn btn-secondary btn-sm account-btn');
  button.addEventListener('click', () => (button.dataset.state === 'in' ? signOut() : openAuthDialog()));
  bar.insertBefore(button, bar.querySelector('.command-trigger') || null);
  if (hasStoredSession()) markSignedIn(button);
}

// The page that finishes sign-in: wait for the session, then return the visitor to where they were.
async function runCallback() {
  showOverlay('Redirecting to the main website...', 'Please wait...');
  const next = safeNext(takeNext());
  try {
    const client = await loadSupabase();
    // Google / Discord / email magic link land here with ?code= — exchange before counting the account.
    try {
      if (typeof client.auth.exchangeCodeForSession === 'function') {
        const href = window.location.href;
        if (/[?&#]code=/.test(href) || /[?&#]access_token=/.test(href)) {
          await client.auth.exchangeCodeForSession(href);
        }
      }
    } catch (err) {
      console.warn('exchangeCodeForSession', err);
    }
    // Wait briefly for the session to settle after OAuth redirect.
    let session = null;
    for (let i = 0; i < 8; i++) {
      const { data } = await client.auth.getSession();
      session = data.session;
      if (session) break;
      await new Promise(r => setTimeout(r, 150));
    }
    if (!session) throw new Error('No session');
    await syncSession(client);
    location.replace(next);
  } catch (err) {
    showOverlay('We could not finish signing in.', 'Taking you back to the home page...');
    setTimeout(() => location.replace('/'), 2500);
  }
}

// The game connection page. A signed-in visitor is connected straight away; others sign in first.
function consentParams() {
  return Object.fromEntries(new URLSearchParams(location.search).entries());
}

async function decideConsent(approve, status) {
  const client = await loadSupabase();
  const { data } = await client.auth.getSession();
  if (!data.session) return location.reload();
  const response = await fetch('/api/v1/oauth/consent', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
    body: JSON.stringify({ ...consentParams(), approve, accessToken: data.session.access_token }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((result.error && result.error.message) || 'The connection could not be completed.');
  if (status) status.textContent = approve ? 'Connected. Returning to the game…' : 'Request declined. Returning to the game…';
  location.replace(result.redirect);
}

async function runConsent() {
  const title = document.getElementById('consentTitle');
  const lead = document.getElementById('consentLead');
  const scopeList = document.getElementById('consentScope');
  const actions = document.getElementById('consentActions');
  const status = document.getElementById('consentStatus');
  showOverlay('Connecting...', 'Please wait...');
  try {
    const response = await fetch('/api/v1/oauth/request?' + new URLSearchParams(consentParams()).toString(), { cache: 'no-store' });
    const request = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error((request.error && request.error.message) || 'This connection request is not valid.');
    const client = await loadSupabase();
    const { data } = await client.auth.getSession();
    if (data.session) {
      showOverlay('Connecting to ' + request.client.name + '...', 'Please wait...');
      return await decideConsent(true, status);
    }
    hideOverlay();
    title.textContent = 'Connect your account to ' + request.client.name;
    lead.textContent = 'Sign in to continue. The game gets a short-lived link to your account, and your password is never shared with it.';
    scopeList.hidden = false;
    const item = document.createElement('li');
    item.textContent = request.scopeLabel;
    scopeList.replaceChildren(item);
    actions.replaceChildren(makeButton('Sign in to continue', 'btn btn-primary'));
    actions.firstChild.addEventListener('click', () => openAuthDialog());
  } catch (err) {
    hideOverlay();
    lead.textContent = err.message;
    actions.replaceChildren();
    const retry = makeButton('Try again', 'btn btn-primary');
    retry.addEventListener('click', () => location.reload());
    actions.append(retry);
  }
}

if (document.body.classList.contains('is-consent')) runConsent();
else if (document.body.classList.contains('is-callback')) runCallback();
else if (!document.body.classList.contains('is-apply')) addAccountButton();

// Icons for headings, form sections and the send button, added once. A missing icon library only hides them.
(function decorateIcons() {
  const add = (target, name) => {
    if (!target || target.querySelector(':scope > i[data-lucide], :scope > svg.lucide')) return;
    const icon = document.createElement('i');
    icon.dataset.lucide = name;
    target.prepend(icon);
  };
  Object.entries({ games: 'gamepad-2', updates: 'newspaper', team: 'users', community: 'messages-square' }).forEach(([id, name]) => {
    const eyebrow = document.querySelector(`#${id} .eyebrow`);
    if (eyebrow && !eyebrow.querySelector('.eyebrow-dot')) add(eyebrow, name);
  });
  const legends = [[/about|basic|you/i, 'user'], [/role/i, 'briefcase'], [/language/i, 'languages'], [/tool/i, 'wrench'], [/availab/i, 'clock'], [/portfolio|link/i, 'link'], [/experience/i, 'award'], [/note|else|anything/i, 'message-square']];
  document.querySelectorAll('.apply-block legend').forEach(legend => {
    const hit = legends.find(([pattern]) => pattern.test(legend.textContent));
    add(legend, hit ? hit[1] : 'sparkles');
  });
  add(document.getElementById('applySubmit'), 'send');
  refreshIcons();
})();



// Visits + public counters (home page).
(function visitsAndCounters() {
  if (document.body.classList.contains('is-apply') || document.body.classList.contains('is-consent') || document.body.classList.contains('is-callback')) return;
  const cards = document.querySelectorAll('[data-people]');
  const countUp = (node, target) => {
    if (!node) return;
    const end = Math.max(0, Number(target) || 0);
    if (reduce) { node.textContent = String(end); return; }
    const start = performance.now();
    const from = Number(node.textContent.replace(/\D/g, '')) || 0;
    const tick = now => {
      const t = Math.min(1, (now - start) / 900);
      const eased = 1 - Math.pow(1 - t, 3);
      node.textContent = String(Math.round(from + (end - from) * eased));
      if (t < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  };
  const paint = stats => {
    if (!stats) return;
    cards.forEach(card => countUp(card.querySelector('.people-value'), Number(stats[card.dataset.people]) || 0));
    if (typeof refreshIcons === 'function') refreshIcons();
  };
  const today = new Date().toISOString().slice(0, 10);
  let seen = '';
  try { seen = localStorage.getItem('mc-visit') || ''; } catch (err) { seen = ''; }
  const record = () => fetch('/api/visit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: '{}',
    keepalive: true,
    cache: 'no-store',
  }).then(r => r.json()).then(stats => {
    if (stats && typeof stats.visits === 'number') {
      try { localStorage.setItem('mc-visit', today); } catch (err) {}
      paint(stats);
    }
    return stats;
  }).catch(() => null);

  if (seen !== today) {
    record().then(stats => {
      if (!stats) fetch('/api/v1/stats', { cache: 'no-store' }).then(r => r.json()).then(paint).catch(() => {});
    });
  } else {
    fetch('/api/v1/stats', { cache: 'no-store' }).then(r => r.json()).then(paint).catch(() => {});
  }
})();
