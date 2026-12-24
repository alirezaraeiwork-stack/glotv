'use strict';
const API = 'https://iptv-org.github.io/api/';
const PLACES = 'https://cdn.jsdelivr.net/npm/world-countries@5.1.0/countries.json';
const EARTH = 'https://cdn.jsdelivr.net/npm/three-globe@2.45/example/img/earth-night.jpg';
// Community streams are NOT rights-verified. Set to false to play only verified.json.
const COMMUNITY_STREAMS = true;
const FAVS_KEY = 'glotv.favorites';

const $ = (id) => document.getElementById(id);
const video = $('video');
const places = new Map();
let channels = [];
let favorites = new Set(readFavorites());
let favoritesOnly = false;
let selected = null;
let globe = null;
let current = null;
let queue = [];
let hls = null;
let stallTimer = null;
let searchTimer = null;

function readFavorites() {
  try { return JSON.parse(localStorage.getItem(FAVS_KEY)) || []; } catch { return []; }
}
function writeFavorites() {
  try { localStorage.setItem(FAVS_KEY, JSON.stringify([...favorites])); } catch { /* storage blocked */ }
}

async function getList(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  const data = await res.json();
  if (!Array.isArray(data)) throw new Error(`${url}: unexpected format`);
  return data;
}

// Only HTTPS HLS links that need no special headers: no spoofing, no geo-block workarounds.
function collectLinks(streams, approved) {
  const links = new Map();
  const add = (id, url) => {
    if (!id || !/^https:\/\/[^?#]+\.m3u8([?#]|$)/i.test(url || '')) return;
    if (!links.has(id)) links.set(id, []);
    links.get(id).push(url);
  };
  approved.filter((v) => v.evidence).forEach((v) => add(v.channel, v.url));
  if (COMMUNITY_STREAMS) {
    streams
      .filter((s) => !s.referrer && !s.http_referrer && !s.user_agent && !/geo/i.test([s.label, s.labels].join(' ')))
      .forEach((s) => add(s.channel, s.url));
  }
  return links;
}

async function init() {
  $('title').textContent = 'در حال دریافت کانال‌ها… بار اول کمی طول می‌کشد.';
  try {
    const [all, streams, blocklist, countries, approved] = await Promise.all([
      getList(`${API}channels.json`),
      getList(`${API}streams.json`),
      getList(`${API}blocklist.json`),
      getList(PLACES),
      getList('verified.json').catch(() => []),
    ]);
    const links = collectLinks(streams, approved);
    const blocked = new Set(blocklist.map((b) => b.channel));
    countries.forEach((c) => places.set(c.cca2, c));
    channels = all
      .filter((c) => links.has(c.id) && !c.closed && !c.is_nsfw && !blocked.has(c.id) && !(c.categories || []).includes('xxx'))
      .map((c) => ({
        id: c.id,
        name: c.name,
        country: c.country === 'UK' ? 'GB' : c.country,
        categories: c.categories || [],
        links: links.get(c.id),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const categories = [...new Set(channels.flatMap((c) => c.categories))].sort();
    $('category').replaceChildren(new Option('همه', ''), ...categories.map((c) => new Option(c, c)));
  } catch (err) {
    console.error(err);
    const again = document.createElement('button');
    again.textContent = 'تلاش دوباره';
    again.onclick = init;
    $('title').replaceChildren('دریافت فهرست ناموفق بود. ', again);
    return;
  }
  try { startGlobe(); } catch (err) { console.error(err); }
  if (!globe) $('globe').hidden = true;
  refresh();
}

const countryName = (code) => places.get(code)?.name.common || code || '';

function filtered() {
  const category = $('category').value;
  return channels.filter((c) =>
    (!category || c.categories.includes(category)) && (!favoritesOnly || favorites.has(c.id)));
}

// Channels have no coordinates, so names spiral around their country (approximate by design).
function spot(code, i) {
  const [lat, lng] = places.get(code).latlng;
  const angle = i * 2.4;
  const radius = 1.4 * Math.sqrt(i);
  return { lat: lat + radius * Math.sin(angle), lng: lng + radius * Math.cos(angle) };
}

function startGlobe() {
  if (globe || !window.Globe) return;
  const box = $('globe');
  globe = new Globe(box)
    .width(box.clientWidth)
    .height(box.clientHeight)
    .globeImageUrl(EARTH)
    .labelText((d) => d.channel.name)
    .labelSize(0.7)
    .labelDotRadius(0.35)
    .labelColor((d) => (favorites.has(d.channel.id) ? '#ffd166' : d.channel.country === selected ? '#ffffff' : '#8fd3ff'))
    .labelsTransitionDuration(0)
    .onLabelClick((d) => { select(d.channel.country); play(d.channel); })
    .onGlobeClick(({ lat, lng }) => select(nearestCountry(lat, lng)));
  globe.pointOfView({ lat: 25, lng: 30, altitude: 2.3 });
  window.addEventListener('resize', () => globe.width(box.clientWidth).height(box.clientHeight));
}

function nearestCountry(lat, lng) {
  let best = null;
  let bestDistance = Infinity;
  for (const code of new Set(filtered().map((c) => c.country))) {
    const place = places.get(code);
    if (!place?.latlng?.length) continue;
    const dLng = ((place.latlng[1] - lng + 540) % 360) - 180;
    const distance = (place.latlng[0] - lat) ** 2 + (dLng * Math.cos((lat * Math.PI) / 180)) ** 2;
    if (distance < bestDistance) { best = code; bestDistance = distance; }
  }
  return best;
}

// Two names per country on the world view, up to 40 for the selected country.
function drawLabels() {
  if (!globe) return;
  const counts = new Map();
  const labels = [];
  for (const channel of filtered()) {
    const code = channel.country;
    if (!places.get(code)?.latlng?.length) continue;
    const i = counts.get(code) || 0;
    if (i >= (code === selected ? 40 : 2)) continue;
    counts.set(code, i + 1);
    labels.push({ ...spot(code, i), channel });
  }
  globe.labelsData(labels);
}

function drawList() {
  const query = $('q').value.trim().toLowerCase();
  let list = [];
  let title = `${channels.length.toLocaleString('fa')} کانال دارای لینک. ${globe ? 'روی یک نام یا کشور در کره بزنید.' : 'کره بارگذاری نشد؛ جست‌وجو کنید.'}`;
  if (query) {
    list = filtered().filter((c) => `${c.name} ${countryName(c.country)} ${c.categories.join(' ')}`.toLowerCase().includes(query));
    title = `نتایج: ${list.length.toLocaleString('fa')}`;
  } else if (selected) {
    list = filtered().filter((c) => c.country === selected);
    title = `${places.get(selected)?.flag || ''} ${countryName(selected)}: ${list.length.toLocaleString('fa')} کانال`;
  } else if (favoritesOnly || $('category').value) {
    list = filtered();
    title = `${list.length.toLocaleString('fa')} کانال`;
  }
  $('title').textContent = title;
  $('list').replaceChildren(...list.slice(0, 200).map((channel) => {
    const button = document.createElement('button');
    button.textContent = channel.name;
    button.dir = 'auto';
    button.onclick = () => play(channel);
    return button;
  }));
}

function refresh() {
  drawLabels();
  drawList();
}

function select(code) {
  if (!code) return;
  selected = code;
  $('q').value = '';
  refresh();
  const place = places.get(code);
  if (globe && place) globe.pointOfView({ lat: place.latlng[0], lng: place.latlng[1], altitude: 1.3 }, 800);
}

const setState = (text) => { $('state').textContent = text; };
const drawStar = () => { $('fav').textContent = favorites.has(current?.id) ? '★' : '☆'; };

function stopPlayback() {
  clearTimeout(stallTimer);
  video.onerror = null;
  if (hls) { hls.destroy(); hls = null; }
  video.removeAttribute('src');
  video.load();
}

function play(channel) {
  current = channel;
  queue = [...channel.links];
  $('player').hidden = false;
  $('now').textContent = channel.name;
  drawStar();
  tryNext();
}

// Each link: native HLS first, then hls.js; a 15 s stall moves on to the next link.
function tryNext() {
  stopPlayback();
  const url = queue.shift();
  if (!url) { setState('این کانال الان در مرورگر پخش نمی‌شود.'); return; }
  setState('در حال اتصال…');
  stallTimer = setTimeout(tryNext, 15000);
  if (video.canPlayType('application/vnd.apple.mpegurl')) {
    video.onerror = () => playWithHls(url);
    video.src = url;
    start();
  } else {
    playWithHls(url);
  }
}

function playWithHls(url) {
  video.onerror = null;
  video.removeAttribute('src');
  if (!window.Hls || !Hls.isSupported()) { tryNext(); return; }
  hls = new Hls();
  hls.on(Hls.Events.ERROR, (_event, data) => { if (data.fatal) tryNext(); });
  hls.loadSource(url);
  hls.attachMedia(video);
  start();
}

function start() {
  video.play().catch((e) => {
    if (e.name !== 'NotAllowedError') return;
    clearTimeout(stallTimer);
    setState('دکمهٔ پخش را بزنید.');
  });
}

video.onplaying = () => { clearTimeout(stallTimer); setState('پخش زنده'); };
video.onloadeddata = () => clearTimeout(stallTimer);
video.onwaiting = () => setState('در حال بارگذاری…');

$('q').oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(drawList, 250); };
$('category').onchange = refresh;
$('favOnly').onclick = () => {
  favoritesOnly = !favoritesOnly;
  selected = null;
  $('favOnly').setAttribute('aria-pressed', String(favoritesOnly));
  refresh();
};
$('fav').onclick = () => {
  if (!current?.id) return;
  if (!favorites.delete(current.id)) favorites.add(current.id);
  writeFavorites();
  drawStar();
  refresh();
};
$('retry').onclick = () => current && play(current);
$('closePlayer').onclick = () => { stopPlayback(); $('player').hidden = true; };
$('playUrl').onclick = () => {
  const url = $('url').value.trim();
  if (/^https:\/\//i.test(url)) play({ name: 'لینک دستی', links: [url] });
  else alert('فقط لینک https پذیرفته می‌شود.');
};

const clearButton = document.createElement('button');
clearButton.textContent = 'پاک کردن علاقه‌مندی‌ها';
clearButton.onclick = () => {
  if (!confirm('همهٔ علاقه‌مندی‌ها پاک شود؟')) return;
  favorites.clear();
  writeFavorites();
  refresh();
};
document.querySelector('footer').append(' ', clearButton);

init();
