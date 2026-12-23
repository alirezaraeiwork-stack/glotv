'use strict';
// Channel metadata comes live from the public iptv-org API. Streams play only
// from verified.json (permission on record) or from a link the user pastes.
// verified.json item:
// { "channel": "<iptv-org id>", "url": "https://….m3u8", "evidence": "https://<page granting permission>" }
const API = 'https://iptv-org.github.io/api/';
const PAGE_SIZE = 60;
const FAVS_KEY = 'glotv.favorites';

const $ = (id) => document.getElementById(id);
const video = $('video');

let channels = [];
let countries = new Map();
let verified = new Map();
let favorites = new Set(readFavorites());
let favoritesOnly = false;
let visible = PAGE_SIZE;
let hls = null;
let lastPlayed = null;

function readFavorites() {
  try { return JSON.parse(localStorage.getItem(FAVS_KEY)) || []; } catch { return []; }
}
function writeFavorites() {
  try { localStorage.setItem(FAVS_KEY, JSON.stringify([...favorites])); } catch { /* storage blocked */ }
}
const isWebUrl = (u) => typeof u === 'string' && /^https?:\/\//i.test(u);

async function getList(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  const data = await res.json();
  if (!Array.isArray(data)) throw new Error(`${url}: unexpected format`);
  return data;
}

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function fillSelect(select, allLabel, pairs) {
  pairs.sort((a, b) => a[1].localeCompare(b[1]));
  select.replaceChildren(new Option(allLabel, ''), ...pairs.map(([value, text]) => new Option(text, value)));
}

async function init() {
  $('info').textContent = 'در حال دریافت فهرست کانال‌ها…';
  try {
    const [all, countryList, categoryList, blocklist, approved] = await Promise.all([
      getList(`${API}channels.json`),
      getList(`${API}countries.json`),
      getList(`${API}categories.json`),
      getList(`${API}blocklist.json`),
      getList('verified.json').catch(() => []),
    ]);
    const blocked = new Set(blocklist.map((b) => b.channel));
    countries = new Map(countryList.map((c) => [c.code, c]));
    verified = new Map(approved.filter((v) => isWebUrl(v.url) && isWebUrl(v.evidence)).map((v) => [v.channel, v]));
    channels = all
      .filter((c) => c.id && c.name && !c.closed && !c.is_nsfw && !blocked.has(c.id) && !(c.categories || []).includes('xxx'))
      .sort((a, b) => verified.has(b.id) - verified.has(a.id) || a.name.localeCompare(b.name));
    fillSelect($('country'), 'همهٔ کشورها', countryList.map((c) => [c.code, `${c.name} ${c.flag || ''}`]));
    fillSelect($('category'), 'همهٔ دسته‌ها', categoryList.filter((c) => c.id !== 'xxx').map((c) => [c.id, c.name]));
    render();
  } catch (err) {
    console.error(err);
    const retry = el('button', 'تلاش دوباره');
    retry.onclick = init;
    $('info').replaceChildren('دریافت فهرست ناموفق بود. اینترنت را بررسی کنید. ', retry);
  }
}

function matches() {
  const query = $('q').value.trim().toLowerCase();
  const country = $('country').value;
  const category = $('category').value;
  return channels.filter((c) =>
    (!country || c.country === country) &&
    (!category || (c.categories || []).includes(category)) &&
    (!favoritesOnly || favorites.has(c.id)) &&
    (!query || [c.name, ...(c.alt_names || []), countries.get(c.country)?.name, ...(c.categories || [])]
      .some((s) => s && s.toLowerCase().includes(query))));
}

function card(c) {
  const li = el('li');
  const meta = el('div', '', 'meta');
  meta.append(
    el('b', c.name),
    el('small', [countries.get(c.country)?.name, ...(c.categories || [])].filter(Boolean).join('، ')),
  );
  li.append(el('span', [...c.name][0], 'tile'), meta);

  const entry = verified.get(c.id);
  if (entry) {
    const btn = el('button', 'پخش');
    btn.onclick = () => play(entry.url, c.name);
    li.append(btn);
  } else if (isWebUrl(c.website)) {
    const link = el('a', 'سایت رسمی');
    Object.assign(link, { href: c.website, target: '_blank', rel: 'noopener noreferrer' });
    li.append(link);
  }

  const star = el('button', favorites.has(c.id) ? '★' : '☆');
  star.setAttribute('aria-label', 'علاقه‌مندی');
  star.onclick = () => {
    if (!favorites.delete(c.id)) favorites.add(c.id);
    writeFavorites();
    render();
  };
  li.append(star);
  return li;
}

function render() {
  const found = matches();
  $('info').textContent = found.length
    ? `${found.length.toLocaleString('fa')} کانال`
    : 'کانالی پیدا نشد. فیلترها را تغییر دهید.';
  $('list').replaceChildren(...found.slice(0, visible).map(card));
  $('more').hidden = found.length <= visible;
}

function resetAndRender() {
  visible = PAGE_SIZE;
  render();
}

function setState(text) { $('state').textContent = text; }

function stopPlayback() {
  if (hls) { hls.destroy(); hls = null; }
  video.removeAttribute('src');
  video.load();
}

function play(url, title) {
  stopPlayback();
  lastPlayed = [url, title];
  $('player').hidden = false;
  $('now').textContent = title;
  setState('در حال اتصال…');
  if (window.Hls && Hls.isSupported()) {
    hls = new Hls();
    hls.on(Hls.Events.ERROR, (_event, data) => {
      if (!data.fatal) return;
      setState('پخش نشد: لینک خراب، مسدود یا ناسازگار است.');
      hls.destroy();
      hls = null;
    });
    hls.loadSource(url);
    hls.attachMedia(video);
  } else {
    video.src = url;
  }
  video.play().catch((e) => { if (e.name === 'NotAllowedError') setState('دکمهٔ پخش را بزنید.'); });
}

video.onplaying = () => setState('در حال پخش');
video.onwaiting = () => setState('در حال بارگذاری…');
video.onerror = () => { if (video.getAttribute('src')) setState('پخش نشد: لینک خراب یا ناسازگار است.'); };

let searchTimer;
$('q').oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(resetAndRender, 250); };
$('country').onchange = resetAndRender;
$('category').onchange = resetAndRender;
$('favOnly').onclick = () => {
  favoritesOnly = !favoritesOnly;
  $('favOnly').setAttribute('aria-pressed', String(favoritesOnly));
  resetAndRender();
};
$('more').onclick = () => { visible += PAGE_SIZE; render(); };
$('retry').onclick = () => lastPlayed && play(...lastPlayed);
$('closePlayer').onclick = () => { stopPlayback(); $('player').hidden = true; };
$('playUrl').onclick = () => {
  const url = $('url').value.trim();
  if (/^https:\/\//i.test(url)) play(url, 'لینک دستی');
  else alert('فقط لینک https پذیرفته می‌شود.');
};
$('clear').onclick = () => {
  if (!confirm('همهٔ علاقه‌مندی‌ها پاک شود؟')) return;
  favorites.clear();
  writeFavorites();
  resetAndRender();
};

init();
