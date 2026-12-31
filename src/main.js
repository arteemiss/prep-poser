import 'leaflet/dist/leaflet.css';
import './style.css';
import L from 'leaflet';
import { parseCoord, fmtDM, toL93, fromL93, inMetropole, azName, COORD_FORMATS, fmtCoords } from './geo.js';
import { geocode, loadGrid, loadLines, loadWind, loadBuildingAt, loadWater, loadBands, loadLamps } from './data.js';
import { analyse } from './analysis.js';
import { saveDZ, listDZ, getDZ, deleteDZ } from './store.js';
import { decodeRoof, findPoles } from './roof.js';
import { pinHooks } from './pinhooks.js';
import { linesWarning, reliefWarning, reliefWarningHtml } from './relief.js';
import { icon, btn, hydrateIcons } from './icons.js';
import { roseSvg } from './rose.js';
import { FIELDS, QUALITY, DEFAULT_PROFILES, loadState, saveState, currentSettings } from './settings.js';

const $ = (id) => document.getElementById(id);
hydrateIcons();
/** Nombre à la française (virgule). */
const fr = (x, d = 1) => x.toFixed(d).replace('.', ',');
/** Bouton à pictogramme : libellé + état actif. */
const setBtn = (id, ic, text, on) => { $(id).innerHTML = btn(ic, text); $(id).setAttribute('aria-label', text); if (on !== undefined) { $(id).classList.toggle('on', on); $(id).setAttribute('aria-pressed', on); } };
/** Ouvre une fenêtre : la réponse précédente est oubliée (fermer avec Retour ou Échap = annuler). */
const openDlg = (id) => { $(id).returnValue = ''; $(id).showModal(); };
document.addEventListener('click', (e) => { const b = e.target.closest('[data-close]'); if (b) b.closest('dialog').close(b.dataset.close); });
/** Demande un nom. Renvoie le texte, ou null si annulé. */
function askName(title, label, value = '') {
  $('nameTitle').textContent = title; $('nameLbl').textContent = label; $('nameVal').value = value;
  openDlg('nameDlg'); $('nameVal').select();
  return new Promise((ok) => { $('nameDlg').addEventListener('close', () => ok($('nameDlg').returnValue === 'ok' ? $('nameVal').value.trim() || null : null), { once: true }); });
}
const DEMO = new URLSearchParams(location.search).has('demo');
let state = loadState();
if (!state.ring) state.ring = { on: false, value: 5, unit: 'km' }; // cercle autour de la DZ, désactivé par défaut
if (!Array.isArray(state.pins)) state.pins = []; // épingles de l'utilisateur (nom, couleur, hauteur), gardées sur l'appareil
if (!state.lamps) state.lamps = { on: false, diameter: 300 }; // option lampadaires, désactivée par défaut
if (!Array.isArray(state.coordFormats) || !state.coordFormats.length) state.coordFormats = ['dm'];
const coords = (la, lo) => fmtCoords(la, lo, state.coordFormats);
let last = null;
let lastLabel = null; // libellé de l'adresse cherchée (nom proposé à l'enregistrement) // { lat, lon, grid, lines, wind, result, linesInfo }

/* ---------------- Carte ---------------- */
const map = L.map('map', { zoomControl: false, attributionControl: true }).setView([46.6, 2.4], 6);
const bases = {
  topo: L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', {
    maxNativeZoom: 17, maxZoom: 20, subdomains: 'abc',
    attribution: '© OpenStreetMap, SRTM | style © OpenTopoMap (CC-BY-SA)' }),
  sat: L.tileLayer('https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=ORTHOIMAGERY.ORTHOPHOTOS&STYLE=normal&TILEMATRIXSET=PM&FORMAT=image/jpeg&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}', {
    maxNativeZoom: 19, maxZoom: 20, attribution: '© IGN Géoplateforme' }),
};
let base = state.base === 'sat' ? 'sat' : 'topo';
bases[base].addTo(map);
const setBaseLabel = () => setBtn('baseToggle', 'couches', base === 'topo' ? 'Satellite' : 'Topo');
setBaseLabel();
$('baseToggle').onclick = () => {
  map.removeLayer(bases[base]); base = base === 'topo' ? 'sat' : 'topo'; bases[base].addTo(map);
  state.base = base; saveState(state); setBaseLabel();
};
const overlay = L.layerGroup().addTo(map);

/* ---------------- Place libre de la carte (hors en-tête, fiche, outils) ---------------- */
const wideMq = window.matchMedia('(min-width: 760px)');
function freeRect() {
  const W = window.innerWidth, H = window.innerHeight, sh = $('sheet').hidden ? null : $('sheet').getBoundingClientRect();
  const top = $('top').getBoundingClientRect(), right = $('rail').getBoundingClientRect().left - 8;
  return wideMq.matches ? { l: top.right + 8, t: 8, r: right, b: H - 8 }
    : { l: 8, t: top.bottom + 8, r: right, b: (sh ? sh.top : $('dock').getBoundingClientRect().top) - 8 };
}
const freePadding = () => { const f = freeRect(); return { paddingTopLeft: [f.l, f.t], paddingBottomRight: [window.innerWidth - f.r, window.innerHeight - f.b], animate: false }; };
/** Ramène le point au milieu de la place libre s'il est caché (ou toujours, si force). */
function reveal(lat, lon, force) {
  const f = freeRect(), p = map.latLngToContainerPoint([lat, lon]), m = 45;
  if (!force && p.x > f.l + m && p.x < f.r - m && p.y > f.t + m && p.y < f.b - m) return;
  map.panBy([p.x - (f.l + f.r) / 2, p.y - (f.t + f.b) / 2], { animate: !window.matchMedia('(prefers-reduced-motion: reduce)').matches, duration: 0.25 });
}
let centerNext = false; // adresse, GPS, proposition : la DZ se place au milieu de la carte visible
const layoutObs = new ResizeObserver(() => {
  const css = document.documentElement.style, sh = $('sheet').hidden ? 0 : $('sheet').offsetHeight;
  css.setProperty('--toph', $('top').offsetHeight + 'px');
  if (!wideMq.matches) css.setProperty('--railtop', $('top').offsetHeight + 16 + 'px'); else css.removeProperty('--railtop');
  css.setProperty('--cover', $('dock').offsetHeight + sh + 'px');
});
layoutObs.observe($('sheet')); layoutObs.observe($('top'));
let gpsMarker = null;

let pickMode = null; // placement d'un point pour l'infiltration (observateur, départ) : la carte ne lance pas d'analyse
map.on('click', (e) => {
  if (pickMode) return pickMode(e.latlng);
  if (pinning) { editPin({ lat: e.latlng.lat, lon: e.latlng.lng }); return; }
  if (!measuring) lastLabel = null;
  if (measuring) addMeasure(e.latlng); else runAnalysis(e.latlng.lat, e.latlng.lng);
});

/* ---------------- Épingles (nom + couleur, carte et 3D) ---------------- */
const PIN_COLORS = ['#ff8c1a', '#e5484d', '#f0d000', '#2fbf6b', '#3b8eea', '#b36bff', '#ffffff', '#111111'];
let pinning = false;
const pinLayer = L.layerGroup().addTo(map);
function drawPins() {
  pinLayer.clearLayers();
  for (const p of state.pins) {
    const icon = L.divIcon({ className: '', iconSize: [0, 0], iconAnchor: [0, 0],
      html: `<div class="pin-icon" style="transform:translate(-50%,-22px)"><div class="dot" style="background:${p.color}"></div>${p.name ? `<div class="lbl">${esc(p.name)}${Number.isFinite(p.h) ? ' · ' + p.h + ' m' : ''}</div>` : ''}</div>` });
    L.marker([p.lat, p.lon], { icon, zIndexOffset: 500 }).on('click', (ev) => { L.DomEvent.stop(ev); editPin(p); }).addTo(pinLayer);
  }
}
/** Crée ou modifie une épingle. Renvoie l'épingle, 'del' si supprimée, ou null. */
function editPin(pin) {
  const isNew = !pin.id;
  $('pinTitle').textContent = isNew ? 'Nouvelle épingle' : 'Modifier l\'épingle';
  $('pinName').value = pin.name || '';
  $('pinH').value = Number.isFinite(pin.h) ? pin.h : '';
  const col = pin.color || state.lastPinColor || PIN_COLORS[0];
  $('pinColors').innerHTML = PIN_COLORS.map((c) => `<label style="background:${c}"><input type="radio" name="pinCol" value="${c}" ${c === col ? 'checked' : ''}></label>`).join('');
  $('pinCoords').textContent = coords(pin.lat, pin.lon).join('  ');
  $('pinDel').hidden = isNew;
  openDlg('pinDlg'); setTimeout(() => $('pinName').focus(), 50);
  return new Promise((resolve) => {
    $('pinDlg').addEventListener('close', () => {
      const v = $('pinDlg').returnValue;
      if (v === 'del') { state.pins = state.pins.filter((p) => p !== pin); saveState(state); drawPins(); return resolve('del'); }
      if (v !== 'ok') return resolve(null);
      const h = parseFloat(String($('pinH').value).replace(',', '.'));
      Object.assign(pin, { name: $('pinName').value.trim(), color: (document.querySelector('input[name="pinCol"]:checked') || {}).value || col, h: Number.isFinite(h) && h >= 0 ? h : undefined });
      if (isNew) { pin.id = Date.now().toString(36) + Math.random().toString(36).slice(2, 5); state.pins.push(pin); }
      state.lastPinColor = pin.color; saveState(state); drawPins(); resolve(pin);
    }, { once: true });
  });
}
/** Outils repliés : un seul bouton « Outils », l'outil en cours reste visible. */
function foldTools(open) { const o = $('rail').classList.toggle('open', open); setBtn('toolsBtn', o ? 'fermer' : 'outils', o ? 'Fermer' : 'Outils'); $('toolsBtn').setAttribute('aria-expanded', o); }
$('toolsBtn').onclick = () => foldTools();
for (const id of ['measureBtn', 'pinBtn', 'ringBtn']) $(id).addEventListener('click', () => foldTools(false)); // outil choisi : le reste se replie
setBtn('toolsBtn', 'outils', 'Outils'); $('toolsBtn').setAttribute('aria-expanded', 'false');
$('pinBtn').onclick = () => {
  pinning = !pinning; setBtn('pinBtn', pinning ? 'fermer' : 'epingle', pinning ? 'Terminer' : 'Épingle', pinning);
  if (pinning && measuring) $('measureBtn').onclick();
  if (pinning) toast('Touchez la carte pour planter une épingle (ou une épingle pour la modifier).');
};
setBtn('pinBtn', 'epingle', 'Épingle', false);
pinHooks.list = () => state.pins; pinHooks.edit = editPin;
const RING_UNITS = { m: 1, km: 1000, NM: 1852 };
const ringMeters = () => (state.ring.on && state.ring.value > 0 ? state.ring.value * (RING_UNITS[state.ring.unit] || 1) : null);
const ringLabel = () => `${String(state.ring.value).replace('.', ',')} ${state.ring.unit}`;
pinHooks.ring = ringMeters; pinHooks.ringLabel = ringLabel;
/** Outil cercle (comme Épingle / Mesurer) : rayon + unité, ou masquer. Renvoie une promesse résolue à la fermeture. */
function editRing() {
  $('ringVal').value = state.ring.value; $('ringUnit').value = state.ring.unit; $('ringOff').hidden = !state.ring.on;
  openDlg('ringDlg');
  return new Promise((resolve) => {
    $('ringDlg').addEventListener('close', () => {
      const v = $('ringDlg').returnValue;
      if (v === 'off') state.ring.on = false;
      else if (v === 'ok') { const x = parseFloat(String($('ringVal').value).replace(',', '.')); state.ring = { on: true, value: x > 0 ? x : state.ring.value, unit: $('ringUnit').value }; }
      else return resolve(false);
      saveState(state); updateRingBtn(); if (last) draw(last); resolve(true);
    }, { once: true });
  });
}
const updateRingBtn = () => setBtn('ringBtn', 'cercle', state.ring.on ? ringLabel() : 'Cercle', !!state.ring.on);
$('ringBtn').onclick = () => { if (!last) return toast('Choisissez d\'abord une DZ (touchez la carte).'); editRing(); };
pinHooks.editRing = editRing;
updateRingBtn();

/* ---------------- Mesure sur la carte ---------------- */
let measuring = false, mPts = [];
const mLayer = L.layerGroup().addTo(map);
const bearing = (a, b) => {
  const f1 = a.lat * Math.PI / 180, f2 = b.lat * Math.PI / 180, dl = (b.lng - a.lng) * Math.PI / 180;
  return (Math.atan2(Math.sin(dl) * Math.cos(f2), Math.cos(f1) * Math.sin(f2) - Math.sin(f1) * Math.cos(f2) * Math.cos(dl)) * 180 / Math.PI + 360) % 360;
};
const fmtDist = (m) => (m >= 1000 ? (m / 1000).toFixed(2) + ' km' : Math.round(m) + ' m');
function addMeasure(ll) {
  // 1er point touché = départ ; chaque point suivant est mesuré depuis le précédent
  const prev = mPts[mPts.length - 1]; mPts.push(ll);
  L.circleMarker(ll, { radius: prev ? 5 : 7, color: '#000', weight: 1, fillColor: prev ? '#f0d000' : '#3fd07a', fillOpacity: 1 }).addTo(mLayer);
  const tip = (html) => L.tooltip({ permanent: true, direction: 'top', className: 'measure-tip', offset: [0, -6] }).setLatLng(ll).setContent(html).addTo(mLayer);
  updateCoordBar(ll);
  if (!prev) { tip('Départ'); return; }
  L.polyline([prev, ll], { color: '#f0d000', weight: 3, dashArray: '6 4' }).addTo(mLayer);
  let total = 0; for (let k = 1; k < mPts.length; k++) total += mPts[k - 1].distanceTo(mPts[k]);
  tip(`${fmtDist(prev.distanceTo(ll))} · ${String(Math.round(bearing(prev, ll))).padStart(3, '0')}°` + (mPts.length > 2 ? `<br>total ${fmtDist(total)}` : ''));
}
$('measureBtn').onclick = () => {
  if (!measuring && pinning) $('pinBtn').onclick();
  measuring = !measuring; mPts = []; mLayer.clearLayers();
  setBtn('measureBtn', measuring ? 'fermer' : 'regle', measuring ? 'Terminer' : 'Mesurer', measuring);
  if (measuring) toast('Touchez le point de départ, puis les points à mesurer.');
  updateCoordBar();
};

setBtn('measureBtn', 'regle', 'Mesurer', false);

/* ---------------- Coordonnées affichées en haut ---------------- */
function updateCoordBar(pt) {
  let lbl, la, lo;
  if (pt) { lbl = 'Point'; la = pt.lat; lo = pt.lng; }
  else if (last) { lbl = 'DZ'; la = last.lat; lo = last.lon; }
  else { const c = map.getCenter(); lbl = 'Centre'; la = c.lat; lo = c.lng; }
  $('coordBar').innerHTML = `<b>${lbl}</b><span>${coords(la, lo).join('<br>')}</span>`;
  $('crosshair').hidden = !!last;
}
map.on('move', () => { if (!last) updateCoordBar(); });
$('coordBar').onclick = async () => { try { await navigator.clipboard.writeText($('coordBar').innerText.replace(/^(DZ|Centre|Point)/, '').trim()); toast('Coordonnées copiées'); } catch { /* rien */ } };

/* ---------------- Recherche ---------------- */
let suggestTimer = null;
$('q').addEventListener('input', () => {
  clearTimeout(suggestTimer);
  const v = $('q').value.trim();
  if (v.length < 4 || parseCoord(v) || DEMO) { $('suggest').hidden = true; return; }
  suggestTimer = setTimeout(async () => {
    try { showSuggest(await geocode(v)); } catch { /* hors ligne : on attend la validation */ }
  }, 350);
});
$('search').addEventListener('submit', async (e) => {
  e.preventDefault();
  const v = $('q').value.trim(); if (!v) return;
  $('q').blur();
  const c = parseCoord(v);
  if (c) return goTo(c[0], c[1]);
  if (DEMO) return goTo(45.9, 6.1);
  try {
    busy('Recherche de l\'adresse…');
    const res = await geocode(v); busy(false);
    if (!res.length) return toast('Adresse introuvable.');
    if (res.length === 1) { lastLabel = res[0].label; return goTo(res[0].lat, res[0].lon); }
    showSuggest(res);
  } catch { busy(false); toast('Recherche impossible (réseau ?). Essayez une coordonnée GPS.'); }
});
function showSuggest(list) {
  const ul = $('suggest'); ul.innerHTML = '';
  for (const s of list) {
    const li = document.createElement('li'); li.textContent = s.label;
    li.onclick = () => { ul.hidden = true; $('q').value = s.label; lastLabel = s.label; goTo(s.lat, s.lon); };
    ul.appendChild(li);
  }
  ul.hidden = !list.length;
}
function goTo(lat, lon) { $('suggest').hidden = true; map.setView([lat, lon], 17, { animate: false }); centerNext = true; runAnalysis(lat, lon); }

$('gps').onclick = () => {
  if (!navigator.geolocation) return toast('GPS non disponible.');
  busy('Recherche GPS…');
  navigator.geolocation.getCurrentPosition((p) => {
    busy(false);
    const { latitude: la, longitude: lo, accuracy } = p.coords;
    if (gpsMarker) map.removeLayer(gpsMarker);
    gpsMarker = L.circleMarker([la, lo], { radius: 7, color: '#fff', weight: 2, fillColor: '#2f6b82', fillOpacity: 1 }).addTo(map)
      .bindTooltip(`Vous (±${Math.round(accuracy)} m)`);
    goTo(la, lo);
  }, (err) => { busy(false); toast('Position GPS indisponible : ' + err.message); }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 });
};

/* ---------------- Analyse ---------------- */
let runId = 0;
async function runAnalysis(lat, lon) {
  const id = ++runId, force = centerNext; centerNext = false;
  $('hint').hidden = true;
  if (infil && (Math.abs(infil.lat - lat) > 1e-7 || Math.abs(infil.lon - lon) > 1e-7)) clearInfil(); // nouvelle DZ : l'ancien itinéraire n'a plus de sens
  if (!DEMO && !inMetropole(lat, lon)) return toast('Seule la France métropolitaine est couverte (données IGN).');
  const s = currentSettings(state);
  const half = Math.max(Math.ceil(s.diameter / 2 + 10), Math.round(s.window3d / 2)); // fenêtre relief/3D limitée (fluidité)
  // au plus 1000 × 1000 points : au-delà, la maille grossit (téléchargement et calculs restent raisonnables)
  const gridRes = Math.max(s.quality.res, Math.ceil(2 * half / 1000 * 2) / 2);
  showSheetPending();
  drawPending(lat, lon, s);
  busy('Téléchargement du relief…');
  try {
    let grid, linesInfo, wind, lamps = null, pLines = null, pWind = null, pLamps = null;
    const lampR = state.lamps.diameter / 2, t0 = performance.now(), times = {};
    const timed = (k, pr) => pr.finally(() => { times[k] = Math.round(performance.now() - t0); });
    if (DEMO) {
      const demo = await import('./demo.js');
      let dl; ({ grid, linesInfo, wind, lamps: dl } = demo.demoData(half, gridRes, /demo=toit/.test(location.search)));
      if (state.lamps.on) lamps = { ok: true, radius: lampR, list: dl.filter((l) => Math.hypot(l.x, l.y) <= lampR) };
    } else {
      // tout part en même temps ; seul le relief est attendu avant le premier affichage
      pLamps = state.lamps.on ? timed('lampadaires', loadLamps(lat, lon, lampR)).then((list) => ({ ok: true, radius: lampR, list }), (e) => ({ ok: false, err: String(e && e.message || e).slice(0, 60), radius: lampR, list: [] })) : null;
      let windV, linesV;
      pWind = timed('vent', loadWind(lat, lon)).catch(() => null).then((v) => (windV = v));
      pLines = timed('lignes', loadLines(lat, lon, Math.max(half, s.mapDiameter / 2))).catch(() => ({ lines: [], failed: 3, total: 3 })).then((v) => (linesV = v));
      grid = await timed('relief', loadGrid(lat, lon, half, gridRes));
      await new Promise((r) => setTimeout(r, 0)); // laisse passer ce qui est déjà arrivé
      linesInfo = linesV || { lines: [], pending: true, status: null };
      wind = windV ?? null;
    }
    if (id !== runId) return;
    const show = (li, wi, la) => {
      let lp = la;
      if (lp) { // + mâts repérés au LiDAR (sans réseau), sans doublon avec OSM
        const poles = findPoles(grid, lampR).filter((p) => !lp.list.some((l) => Math.hypot(l.x - p.x, l.y - p.y) < 3));
        lp = { ...lp, osm: lp.list.length, lidar: poles.length, list: lp.list.concat(poles) };
      }
      const result = analyse(grid, s, li.lines, wi);
      if (li.pending) result.warnings.unshift('Lignes électriques en cours de chargement… le verdict peut encore changer.');
      const prev = last && last.lat === lat && last.lon === lon ? last : null;
      last = { lat, lon, grid, lines: li.lines, linesInfo: li, wind: wi, lamps: lp, result, settings: s, half, times,
        building: prev ? prev.building : undefined };
      if (!result.ok) return false;
      if (prev && prev.result.roofInfo && !result.roofInfo) result.roofInfo = prev.result.roofInfo;
      draw(last); showSheet(last); reveal(lat, lon, force && !prev); return true;
    };
    busy(linesInfo.pending ? 'Lignes électriques…' : false);
    if (!show(linesInfo, wind, lamps && !pLamps ? lamps : null)) { busy(false); toast(last.result.error); return; }
    updateCoordBar();
    if (wantsAutoRoof(last)) { const d = last; attachRoofInfo(d, true).then(() => { if (d === last && id === runId) { draw(last); showSheet(last); } }); }
    if (!DEMO) {
      // compléments au fil de l'eau : lignes + vent, puis lampadaires (n'empêchent jamais l'affichage)
      if (linesInfo.pending || !wind) { const [li, wi] = await Promise.all([pLines, pWind]); if (id !== runId) return; linesInfo = li; wind = wi; busy(false); show(linesInfo, wind, null); }
      busy(false);
      if (pLamps) { const la = await pLamps; if (id !== runId) return; show(linesInfo, wind, la); }
    }
    // précharge discrètement le module 3D pour qu'il s'ouvre vite
    (window.requestIdleCallback || setTimeout)(() => import('./view3d.js').catch(() => {}));
  } catch (e) {
    if (id !== runId) return;
    busy(false); showSheetError(e.message || String(e));
  }
}

/* ---------------- Dessin sur la carte ---------------- */
const COLORS = { favorable: '#62c07f', corde: '#e9b04a', defavorable: '#e0705c' };
const LINE_COLORS = { HTB: '#d61f69', HTA: '#ff7a00', BT: '#ffd400', '?': '#ffd400' };
const localToLL = (lat, lon) => { const [x0, y0] = toL93(lat, lon); return (x, y) => fromL93(x0 + x, y0 + y); };

function drawPending(lat, lon, s) {
  overlay.clearLayers();
  L.circle([lat, lon], { radius: s.diameter / 2, color: '#fff', weight: 2, dashArray: '6 6', fill: false }).addTo(overlay);
}

function windIcon(fromDeg, kt) {
  // la flèche pointe là où va le vent (fromDeg + 180)
  const rot = (fromDeg + 180) % 360;
  const html = `<svg width="90" height="90" viewBox="-45 -45 90 90" style="transform:rotate(${rot}deg)">
    <g stroke="#fff" stroke-width="2.5" stroke-linejoin="round" fill="#2f6b82"><path d="M-6,30 L-6,-8 L-16,-8 L0,-34 L16,-8 L6,-8 L6,30 Z"/></g></svg>
    <div>${String(Math.round(fromDeg)).padStart(3, '0')}° / ${Math.round(kt)} kt</div>`;
  return L.divIcon({ className: 'wind-icon', html, iconSize: [90, 90], iconAnchor: [45, 45] });
}

function draw(d) {
  overlay.clearLayers();
  const { lat, lon, result: r, settings: s } = d;
  const ll = localToLL(lat, lon), col = COLORS[r.verdict];
  // lignes électriques
  for (const l of d.lines) {
    L.polyline(l.pts.map(([x, y]) => ll(x, y)), { color: LINE_COLORS[l.kind] || '#ffd400', weight: 4, opacity: 0.95 })
      .bindTooltip(`Ligne ${l.kind} (${l.src}) à ${Math.round(l.dist)} m`).addTo(overlay);
  }
  // couloirs dégagés / bloqués : petites marques autour de la zone
  for (const sec of r.sectors) {
    const rad = sec.az * Math.PI / 180, r1 = r.R + 4, r2 = r.R + (sec.clear ? 22 : 12);
    L.polyline([ll(r1 * Math.sin(rad), r1 * Math.cos(rad)), ll(r2 * Math.sin(rad), r2 * Math.cos(rad))],
      sec.clear ? { color: '#62c07f', weight: 5, opacity: 1 } : { color: '#f3dcd3', weight: 2, opacity: 0.75 })
      .bindTooltip(`${azName(sec.az)} : ${sec.clear ? 'dégagé' : 'bloqué (' + sec.blockedBy + ')'}`).addTo(overlay);
  }
  // cercle autour de la DZ (option)
  const rm = ringMeters();
  if (rm) {
    L.circle([lat, lon], { radius: rm, color: '#ff3df5', weight: 2.5, dashArray: '8 6', fill: false, interactive: false }).addTo(overlay);
    L.tooltip({ permanent: true, direction: 'center', className: 'measure-tip' }).setLatLng(ll(0, rm)).setContent(ringLabel()).addTo(overlay);
  }
  // zone
  L.circle([lat, lon], { radius: r.R, color: col, weight: 3, fillColor: col, fillOpacity: 0.18 }).addTo(overlay);
  // axe conseillé : flèche d'approche (arrive de l'opposé du cap)
  if (r.bestAxis) {
    const h = r.bestAxis.heading * Math.PI / 180, L1 = r.R + s.approachLength * 0.6;
    const from = ll(-L1 * Math.sin(h), -L1 * Math.cos(h)), to = ll(r.R * 0.3 * Math.sin(h), r.R * 0.3 * Math.cos(h));
    L.polyline([from, to], { color: '#fff', weight: 3, dashArray: '10 6' }).addTo(overlay)
      .bindTooltip(`Axe conseillé : cap ${String(Math.round(r.bestAxis.heading)).padStart(3, '0')}°`);
  }
  // lampadaires (option)
  if (d.lamps) for (const l of d.lamps.list) {
    L.circleMarker(ll(l.x, l.y), { radius: 4, color: '#000', weight: 1, fillColor: '#ffe14d', fillOpacity: 1 })
      .bindTooltip(`${l.lidar ? 'Mât repéré au LiDAR' : 'Lampadaire (OSM)'} ${l.known ? l.h + ' m' : '≈ 8 m (supposé)'}`).addTo(overlay);
  }
  // vent
  if (d.wind) {
    const off = r.R + 45; L.marker(ll(-off * 0.7, off * 0.7), { icon: windIcon(d.wind.fromDeg, d.wind.speedKt), interactive: false }).addTo(overlay);
  }
}

/* ---------------- Avertissement LiDAR HD manquant ---------------- */
/** Bandeau en tête de la fiche, visible même repliée (masqué si aucun avertissement). */
function showReliefWarn(...ws) { ws = ws.filter(Boolean); $('reliefWarn').hidden = !ws.length; $('reliefWarn').innerHTML = ws.length ? icon('alerte') + `<div>${ws.map(reliefWarningHtml).join('')}</div>` : ''; }
/** Même bandeau en haut de la vue 3D. */
function addReliefWarn3d(grid, li) {
  const ws = [reliefWarning(grid), linesWarning(li)].filter(Boolean), stack = $('v3dCanvas').querySelector('.v3d-stack'); if (!ws.length || !stack) return;
  const el = document.createElement('div'); el.className = 'relief-warn'; el.innerHTML = icon('alerte') + `<div>${ws.map(reliefWarningHtml).join('')}</div>`; stack.prepend(el);
}

/* ---------------- Fiche de résultat ---------------- */
/** Bandeau de la fiche : couleur (data-v), mot, explication. */
const VERDICT_ICON = { favorable: 'oui', corde: 'corde', defavorable: 'non', infil: 'itineraire', list: 'dz' };
function setVerdict(v, text, sub = '') { $('sheet').dataset.v = v; $('verdictIcon').innerHTML = VERDICT_ICON[v] ? icon(VERDICT_ICON[v]) : '<span class="spinner"></span>'; $('verdict').textContent = text; $('coordTxt').textContent = sub; }
function openSheet() { $('sheet').hidden = false; document.body.classList.add('sheet-open'); $('hint').hidden = true; }
function closeSheet() { $('sheet').hidden = true; $('sheetBtns').hidden = false; document.body.classList.remove('sheet-open'); }
function showSheetPending() {
  openSheet(); setVerdict('pending', 'Analyse en cours'); showReliefWarn(null);
  $('details').innerHTML = ''; $('details').hidden = true; $('open3d').disabled = true;
}
function showSheetError(msg) {
  showReliefWarn(null);
  setVerdict('defavorable', 'Analyse impossible');
  $('details').hidden = false;
  $('details').innerHTML = `<p>${esc(msg)}</p><p class="small">Vérifiez le réseau puis touchez à nouveau la carte.</p>`;
  $('sheet').classList.remove('collapsed');
}
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const LABELS = { favorable: 'Favorable', corde: 'Corde lisse', defavorable: 'Défavorable' };
const deg3 = (a) => String(Math.round(a) % 360).padStart(3, '0') + '°';
/** Petits repères des chiffres clés : les mêmes formes que sur la rose. */
const KEY = {
  pente: '<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M7 12 1 2h12z" fill="var(--mut)"/></svg>',
  obst: '<svg viewBox="0 0 14 14" aria-hidden="true"><circle cx="7" cy="7" r="5.5" fill="none" stroke="var(--mut)" stroke-width="2"/></svg>',
  ligne: '<svg viewBox="4 1 15 22" aria-hidden="true"><path d="M13 2 5 13.5h6L10 22l8.5-12h-6z" fill="var(--warn)"/></svg>',
  axe: '<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M7 14V6" stroke="var(--ink)" stroke-width="2.5"/><path d="M7 0l4.5 7h-9z" fill="var(--ink)"/></svg>',
  vent: '<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M5 0h4v6h4l-6 8-6-8h4z" fill="var(--wind)"/></svg>',
};

function verdictSub(r, li, rw) {
  if (li.pending) return 'Provisoire : lignes électriques en cours de chargement';
  const why = r.reasons.map((x) => x.replace(/(\d)\.(\d)/g, '$1,$2').replace(/(\d) m/g, '$1\u00a0m'));
  if (r.verdict === 'corde') return `Stationnaire à environ ${String(r.rope.hover).replace('.', ',')} m. Poser impossible : ${why.join(', ').replace(/^./, (c) => c.toLowerCase())}`;
  if (r.verdict === 'defavorable') return why.join('. ');
  if (rw) return 'À confirmer : obstacles mal connus ici'; // jamais « zone dégagée » sans LiDAR HD complet
  return r.roof ? 'Poser sur le toit, zone dégagée' : 'Zone dégagée, dévers acceptable';
}

let moreOpen = false; // « Plus de détails » reste ouvert d'une analyse à l'autre
function showSheet(d) {
  const { result: r, settings: s, grid, wind, linesInfo } = d;
  openSheet(); $('details').hidden = false;
  const rw = reliefWarning(grid); showReliefWarn(rw, linesWarning(linesInfo));
  setVerdict(r.verdict, LABELS[r.verdict] + (r.roof ? ' (toit)' : ''), verdictSub(r, linesInfo, rw));
  $('open3d').disabled = false;
  const cls = (ok) => (ok ? 'ok' : 'bad');
  const srcKo = linesInfo.failed || (linesInfo.status && linesInfo.status.some((x) => !x.ok)); // « aucune ligne » n'est sûr que si toutes les sources ont répondu

  // --- d'un coup d'œil : rose + chiffres clés ---
  const figs = [
    ['pente', 'Dévers', `<span class="${cls(r.slope <= s.maxSlope)}">${fr(r.slope)}°</span><small>max ${String(s.maxSlope).replace('.', ',')}°${r.slope > 1 ? `, vers ${azName(r.plane.downAz)}` : ''}</small>`],
    ['obst', 'Obstacles', r.obstacleInZone ? `<span class="bad">${fr(r.obstacleMax)} m</span><small>sur ${Math.round(r.obstacleArea)} m²</small>` : rw ? '<span class="warn">à vérifier</span>' : '<span class="ok">aucun</span>'],
    ['ligne', 'Ligne', Number.isFinite(r.nearestLine) ? `<span class="${r.lineInZone ? 'bad' : r.lineNear.length ? 'warn' : srcKo ? 'warn' : 'ok'}">${fmtDist(r.nearestLine).replace('.', ',')}</span>${srcKo ? '<small>à vérifier</small>' : ''}`
      : linesInfo.pending ? '<span class="small">chargement</span>' : srcKo ? '<span class="warn">à vérifier</span><small>source injoignable</small>' : '<span class="ok">aucune</span>'],
    ['axe', 'Axe', r.bestAxis ? `${deg3(r.bestAxis.heading)}${r.bestAxis.both ? '' : '<small class="warn">un seul côté</small>'}` : '<span class="bad">aucun</span>'],
    ['vent', 'Vent', wind ? `${deg3(wind.fromDeg)} / ${Math.round(wind.speedKt)} kt` : linesInfo.pending ? '<span class="small">chargement</span>' : '<span class="warn">indisponible</span>'],
  ];
  let html = `<div class="glance">${roseSvg(r, wind, d.lines)}<dl class="figs">${figs.map(([k, a, b]) => `<div>${KEY[k]}<dt>${a}</dt><dd>${b}</dd></div>`).join('')}</dl></div>`;

  // --- le reste, en défilant ---
  const rows = [];
  if (r.roofInfo && (r.roof || r.roofInfo.building)) {
    const ri = r.roofInfo;
    rows.push([r.roof ? 'Toit' : 'Toit sous le point', `pente ${fr(ri.slope)}° <span class="small">${ri.slope < 5 ? 'toit-terrasse' : 'toit en pente'}</span>`]);
    rows.push(['Matériau (cadastre, IGN)', ri.material ? esc(ri.material) : '<span class="small">non renseigné</span>']);
    if (ri.height || ri.floors) rows.push(['Bâtiment', [ri.height ? `${Math.round(ri.height)} m` : '', ri.floors ? `${ri.floors} étages` : '', ri.usage ? esc(ri.usage) : ''].filter(Boolean).join(', ')]);
  }
  if (r.rope) rows.push(['Corde lisse', r.rope.feasible ? `<span class="ok">stationnaire ≈ ${String(r.rope.hover).replace('.', ',')} m</span>` : `<span class="bad">il faudrait ≈ ${Math.ceil(r.rope.needHover)} m (max ${s.rope.maxHover} m)</span>`]);
  rows.push(['Diamètre dégagé autour du point', `${r.freeDiameter >= r.R * 6 - 1 ? '> ' : '≈ '}${Math.round(r.freeDiameter)} m`]);
  const clear = r.sectors.filter((x) => x.clear).map((x) => azName(x.az));
  rows.push(['Couloirs dégagés', clear.length ? (clear.length === 16 ? 'tous' : clear.join(' ')) : '<span class="bad">aucun</span>']);
  if (wind) rows.push(['Vent par hauteur', wind.levels.map((l) => `<span style="white-space:nowrap">${l.h} m : ${deg3(l.dir)} / ${Math.round(l.speed)} kt</span>`).join('<br>')]);
  rows.push(['Lignes électriques sur Ø ' + fmtDist(s.mapDiameter).replace('.00', ''), String(d.lines.length)]);
  if (d.lamps) {
    const ls = d.lamps.list, near = ls.length ? Math.min(...ls.map((l) => Math.hypot(l.x, l.y))) : Infinity;
    const inZone = ls.filter((l) => Math.hypot(l.x, l.y) <= r.R);
    const src = `<br><span class="small">OSM ${d.lamps.ok ? '✓ ' + (d.lamps.osm ?? ls.length) : '✗' + (d.lamps.err ? ' (' + esc(d.lamps.err) + ')' : '')}, LiDAR ${d.lamps.lidar ?? 0} (mâts isolés, à confirmer)</span>`;
    rows.push(['Lampadaires sur Ø ' + fmtDist(d.lamps.radius * 2), (ls.length ? `${ls.length}, le plus proche à <span class="${inZone.length ? 'bad' : near < r.R + 15 ? 'warn' : 'ok'}">${Math.round(near)} m</span>` : '<span class="small">aucun repéré</span>') + src]);
    if (inZone.length && !r.warnings.some((w) => w.startsWith('Lampadaire'))) r.warnings.push(`Lampadaire dans la zone (${inZone.length}, hauteur ${inZone[0].known ? inZone[0].h + ' m' : '≈ 8 m supposée'}) : à vérifier`);
  }
  const reach = `Couloirs analysés seulement jusqu'à ${Math.round(grid.half - s.diameter / 2)} m (diamètre étudié ${s.window3d} m)`;
  if (s.diameter / 2 + s.approachLength > grid.half && !r.warnings.includes(reach)) r.warnings.push(reach);
  // zone refusée : l'étape suivante est de chercher mieux à côté
  if (r.verdict === 'defavorable' && !(search && search.results.length)) html += `<button type="button" id="findNear" class="primary">${btn('dz', 'Trouver une DZ favorable autour')}</button>`;
  // déjà lisibles dans les chiffres clés : rappelés seulement dans les détails
  const known = (x) => x.startsWith('Ligne électrique à') || x.startsWith('Pas d\'axe dégagé');
  const list = (l) => (l.length ? `<ul class="notes">${l.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '');
  html += list(r.warnings.filter((x) => !known(x)));
  const seg = `<div class="seg" role="group" aria-label="Surface étudiée"><button type="button" id="onGround" aria-pressed="${!r.roof}">Au sol</button><button type="button" id="onRoof" aria-pressed="${!!r.roof}">Sur le toit</button></div>`;
  const nearRoof = r.roof || r.onBuilding > 3; // choix sol / toit en avant seulement quand il est utile
  if (nearRoof) html += seg;
  html += '<p class="small">Aide à la préparation : la reconnaissance visuelle reste obligatoire.</p>';
  html += `<details class="more" id="moreInfo" ${moreOpen ? 'open' : ''}><summary>Plus de détails${icon('bas')}</summary>${nearRoof ? '' : seg}${list(r.warnings.filter(known))}`;
  html += '<table>' + rows.map(([a, b]) => `<tr><td>${a}</td><td>${b}</td></tr>`).join('') + '</table>';
  html += `<div class="links"><button type="button" id="streetView">${btn('externe', 'Street View')}</button><button type="button" id="googleEarth">${btn('externe', 'Google Earth')}</button></div>`;
  const lf = linesInfo.status ? `<br>Lignes : ${linesInfo.status.map((x) => `${x.name} ${x.ok ? '✓ ' + x.n : '✗'}`).join(', ')}.` : (linesInfo.failed ? `<br>${linesInfo.failed}/${linesInfo.total} source(s) de lignes injoignable(s).` : '');
  const tt = d.times && Object.keys(d.times).length ? `<br>Temps : ${Object.entries(d.times).map(([k, v]) => `${k} ${fr(v / 1000)} s`).join(', ')}${linesInfo.cached ? ' (lignes en mémoire)' : ''}.` : '';
  html += `<p class="small">Profil ${esc(state.current)}, Ø ${s.diameter} m. Hauteur des câbles non connue.<br>Relief : ${esc(grid.source)}.${lf}${tt}</p></details>`;
  $('details').innerHTML = html;
  $('moreInfo').ontoggle = () => { moreOpen = $('moreInfo').open; };
  if ($('findNear')) $('findNear').onclick = openSearchDlg;
  $('onGround').onclick = () => { if (r.roof) toggleRoof(false); };
  $('onRoof').onclick = () => { if (!r.roof) toggleRoof(true); };
  $('streetView').onclick = openStreetView; $('googleEarth').onclick = openEarth;
  $('sheetBtns').hidden = false;
  const back = (ic, text, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'backBtn'; b.innerHTML = btn(ic, text); b.onclick = fn; $('details').prepend(b); };
  if (infil) back('retour', infil.routes ? 'Retour à l\'itinéraire' : 'Retour à la visibilité', showInfilPanel);
  if (search && search.results.length) back('retour', `Retour aux ${search.results.length} propositions`, showSearchList);
}
/** Infos toit (matériau IGN, pente LiDAR, édicules) : bouton toit, ou automatique en corde lisse si le point est sur un bâtiment. */
async function attachRoofInfo(d, quiet) {
  const r = d.result;
  const rr = r.roof ? r : analyse(d.grid, { ...d.settings, roof: true }, d.lines, d.wind); // calcul local, sans réseau
  if (!rr.ok) return;
  let bld = d.building;
  if (bld === undefined && !DEMO) { if (!quiet) busy('Infos du toit…'); try { bld = await loadBuildingAt(d.lat, d.lon); } catch { bld = null; } if (!quiet) busy(false); }
  d.building = bld ?? null;
  r.roofInfo = {
    slope: rr.slope,
    material: bld ? decodeRoof(bld.props.materiaux_de_la_toiture) : null,
    floors: bld ? bld.props.nombre_d_etages : null,
    height: bld ? bld.props.hauteur : null,
    usage: bld ? bld.props.usage_1 : null,
    building: !!bld || DEMO,
  };
}
const wantsAutoRoof = (d) => d.result.ok && !d.result.roof && d.settings.rope && d.settings.rope.enabled && d.result.onBuilding > 3;
async function toggleRoof(on) {
  if (!last) return;
  const s = { ...last.settings, roof: on };
  const result = analyse(last.grid, s, last.lines, last.wind);
  if (!result.ok) return toast(result.error);
  last = { ...last, settings: s, result };
  if (on) await attachRoofInfo(last);
  draw(last); showSheet(last);
}
/* ---------------- DZ enregistrées ---------------- */
$('saveDz').onclick = async () => {
  if (!last || !last.result.ok) return;
  const name = await askName('Garder cette DZ', 'Nom de la DZ', lastLabel || fmtDM(last.lat, last.lon)); if (!name) return;
  busy('Enregistrement…');
  let photo = null;
  try { // photo aérienne pour la 3D hors ligne (déjà en cache du navigateur la plupart du temps)
    if (!DEMO) { const { orthoUrl } = await import('./data.js'); const r = await fetch(orthoUrl(last.lat, last.lon, last.grid.half, Math.min(2048, Math.max(last.settings.quality.photo, Math.round(2 * last.grid.half))))); if (r.ok) photo = await r.blob(); }
  } catch { /* sans photo : la 3D reste utilisable */ }
  try {
    const g = last.grid;
    await saveDZ({ id: Date.now().toString(36), name: name.trim(), lat: last.lat, lon: last.lon, savedAt: Date.now(),
      verdict: last.result.verdict, profile: state.current, settings: last.settings,
      grid: { n: g.n, res: g.res, half: g.half, mnt: g.mnt, mnh: g.mnh, source: g.source, obst: g.obst },
      linesInfo: last.linesInfo, wind: last.wind, lamps: last.lamps || null, photo, demo: DEMO });
    toast('DZ gardée sur cet appareil, à retrouver dans Mes DZ.');
  } catch (e) { toast('Enregistrement impossible : ' + e.message); }
  busy(false);
};
const VERDICT_COL = { favorable: '#62c07f', corde: '#e9b04a', defavorable: '#e0705c' };
async function fillSaved() {
  const ul = $('savedList'); ul.innerHTML = '';
  let list = []; try { list = await listDZ(); } catch { /* navigation privée */ }
  if (!list.length) { ul.innerHTML = '<li class="small">Aucune DZ gardée pour l\'instant. Après une analyse, touchez le signet en bas de la fiche.</li>'; return; }
  for (const z of list) {
    const li = document.createElement('li');
    const when = new Date(z.savedAt).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
    li.innerHTML = `<span class="dot" style="background:${VERDICT_COL[z.verdict] || '#888'}"></span><span class="nm"><b>${esc(z.name)}</b><span class="small">${when}, ${esc(z.profile || '')}</span></span>`;
    const op = document.createElement('button'); op.type = 'button'; op.textContent = 'Ouvrir'; op.className = 'primary';
    op.onclick = () => { $('savedDlg').close(); openSaved(z.id); };
    const del = document.createElement('button'); del.type = 'button'; del.innerHTML = icon('corbeille'); del.className = 'danger'; del.setAttribute('aria-label', 'Supprimer');
    del.onclick = async () => { if (confirm(`Supprimer « ${z.name} » ?`)) { await deleteDZ(z.id); fillSaved(); } };
    li.append(op, del); ul.appendChild(li);
  }
}
$('openSaved').onclick = () => { fillSaved(); openDlg('savedDlg'); };
async function openSaved(id) {
  const z = await getDZ(id); if (!z) return toast('DZ introuvable.');
  ++runId; // annule une analyse en cours
  const g = { ...z.grid }; const s = z.settings;
  const result = analyse(g, s, z.linesInfo.lines, z.wind);
  last = { lat: z.lat, lon: z.lon, grid: g, lines: z.linesInfo.lines, linesInfo: z.linesInfo, wind: z.wind, lamps: z.lamps || null, result, settings: s, half: g.half,
    saved: z, photoUrl: z.photo ? URL.createObjectURL(z.photo) : null };
  lastLabel = z.name;
  map.setView([z.lat, z.lon], 17, { animate: false });
  draw(last); showSheet(last); updateCoordBar(); reveal(z.lat, z.lon, true);
  const age = Math.round((Date.now() - z.savedAt) / 60000);
  const banner = document.createElement('p'); banner.id = 'savedBanner';
  banner.innerHTML = `« ${esc(z.name)} » enregistrée il y a ${age < 60 ? age + ' min' : Math.round(age / 60) + ' h'} (profil ${esc(z.profile)}). Vent de ce moment-là. `;
  const upd = document.createElement('button'); upd.textContent = 'Mettre à jour'; 
  upd.onclick = () => runAnalysis(z.lat, z.lon);
  banner.appendChild(upd); $('details').prepend(banner);
}

$('sheetHead').onclick = () => { const c = $('sheet').classList.toggle('collapsed'); $('toggleDetails').setAttribute('aria-expanded', !c); };
$('copyCoord') && ($('copyCoord').onclick = async () => {
  if (!last) return;
  const txt = fmtCoords(last.lat, last.lon, ['dm', 'dms', 'dec', 'mgrs']).join('\n');
  try { await navigator.clipboard.writeText(txt); toast('Position copiée'); } catch { toast(txt); }
});

/* ---------------- Vue 3D (chargée à la demande) ---------------- */
let view3d = null;
function show3d(on) { $('view3d').hidden = !on; document.body.classList.toggle('v3d', on); if (on) $('legendBox').open = window.innerWidth >= 760 && window.innerHeight >= 600; }
/* ---------------- Google 3D (option, chargée seulement à la demande) ---------------- */
let g3d = null;
if (/^AIza/.test(state.googleKey || '')) { state.googleKey = ''; saveState(state); } // ancienne clé Google payante : abandonnée
const G3D_CAP = 30; // ouvertures par jour : ~900/mois, sous les 1000 gratuites de Cesium ion (Community)
const g3dCount = () => { const t = new Date().toISOString().slice(0, 10); return state.g3d && state.g3d.day === t ? state.g3d.n : 0; };
$('google3d').onclick = async () => {
  if (!last) return;
  if (!state.googleKey) { toast('Ajoutez d\'abord votre jeton Cesium ion gratuit dans Réglages.'); return; }
  const used = g3dCount();
  if (used >= G3D_CAP) { toast(`Limite du jour atteinte (${G3D_CAP} ouvertures) pour rester gratuit. Retour demain.`); return; }
  busy('Chargement Google 3D…');
  try {
    const mod = await import('./google3d.js');
    const t = new Date().toISOString().slice(0, 10); state.g3d = { day: t, n: used + 1 }; saveState(state);
    $('g3d').hidden = false;
    $('g3dInfo').innerHTML = `<b>DZ</b> ${coords(last.lat, last.lon).join('<br>')}<br><span class="small">Ouverture ${used + 1} sur ${G3D_CAP} aujourd'hui</span>`;
    try { g3d?.dispose(); } catch { /* rien */ }
    g3d = mod.createGoogleView($('g3dCanvas'), $('g3dAttr'), last, state.googleKey, (msg) => toast(msg), state.coordFormats);
  } catch (e) { toast('Google 3D impossible : ' + e.message); $('g3d').hidden = true; }
  busy(false);
};
$('g3dClose').onclick = () => { $('g3d').hidden = true; try { g3d?.dispose(); } catch { /* rien */ } g3d = null; };
$('open3d').onclick = async () => {
  if (!last || !last.result.ok) return;
  show3d(true);
  busy('Préparation 3D…');
  try {
    let mod;
    try { mod = await import('./view3d.js'); }
    catch (err) { // version de l'app changée entre-temps : on recharge une fois pour prendre la nouvelle
      if (!sessionStorage.getItem('pp-reloaded')) { sessionStorage.setItem('pp-reloaded', '1'); toast('Nouvelle version : rechargement…'); setTimeout(() => location.reload(), 600); busy(false); return; }
      throw err;
    }
    sessionStorage.removeItem('pp-reloaded');
    try { view3d?.dispose(); } catch { /* rien */ } view3d = null;
    view3d = mod.createView($("v3dCanvas"), $("v3dLegend"), last, DEMO || !!(last.saved && last.saved.demo), state.coordFormats, !!state.view3dNette);
    addReliefWarn3d(last.grid, last.linesInfo);
  } catch (e) { toast('3D impossible : ' + e.message); show3d(false); }
  busy(false);
};
$('close3d').onclick = () => { $('g3dClose').onclick(); show3d(false); try { view3d?.dispose(); } catch { /* rien */ } view3d = null; };

/* ---------------- Réglages ---------------- */
function fillSettings() {
  const sel = $('profileSel'); sel.innerHTML = '';
  for (const name of Object.keys(state.profiles)) { const o = new Option(name, name); o.selected = name === state.current; sel.add(o); }
  const s = currentSettings(state);
  for (const box of document.querySelectorAll('[data-fields]')) box.innerHTML = box.dataset.fields.split(',').map((k) => FIELDS.find((f) => f.key === k)).map((f) => `<label class="row">${f.label} <span><input type="number" data-k="${f.key}" min="${f.min}" max="${f.max}" step="${f.step}" value="${s[f.key]}"/> ${f.unit}</span></label>`).join('');
  $('qualitySel').innerHTML = Object.entries(QUALITY).map(([k, q]) => `<option value="${k}" ${k === s.qualityKey ? 'selected' : ''}>${q.label}</option>`).join('');
  $('fmtList').innerHTML = Object.entries(COORD_FORMATS).map(([k, f]) => `<label class="fmtchk"><span>${f.label}</span><input type="checkbox" data-fmt="${k}" ${state.coordFormats.includes(k) ? 'checked' : ''}/></label>`).join('');
  $('corrOn').checked = !!s.requireCorridor; $('themeSel').value = ['nuit', 'appareil'].includes(state.theme) ? state.theme : 'jour';
  $('sharpOn').checked = !!state.view3dNette; $('lampsOn').checked = !!state.lamps.on; $('lampDia').value = state.lamps.diameter;
  $('googleKey').value = state.googleKey || '';
  $('ropeOn').checked = s.rope.enabled; $('ropeMax').value = s.rope.maxHover; $('ropeMargin').value = s.rope.margin;
  $('delProfile').disabled = Object.keys(state.profiles).length < 2;
}
function readSettings() {
  const p = {};
  for (const inp of document.querySelectorAll('[data-fields] input')) {
    const f = FIELDS.find((x) => x.key === inp.dataset.k); let v = parseFloat(inp.value);
    if (!Number.isFinite(v)) v = DEFAULT_PROFILES['Super Puma'][f.key];
    p[f.key] = Math.min(f.max, Math.max(f.min, v));
  }
  p.requireCorridor = $('corrOn').checked;
  p.rope = { enabled: $('ropeOn').checked, maxHover: Math.min(15, Math.max(0, +$('ropeMax').value || 0)), margin: Math.max(0, +$('ropeMargin').value || 0) };
  return p;
}
const updateTag = () => { const s = currentSettings(state); $('profileTag').innerHTML = `<span>${esc(state.current)}<span class="ext">, Ø ${s.diameter} m</span>${s.rope.enabled ? ' + corde' : ''}</span>`; };
/** Jour (beige) par défaut ; nuit, ou comme l'appareil, si l'utilisateur le choisit dans les réglages. */
const nightMq = window.matchMedia('(prefers-color-scheme: dark)');
const applyTheme = () => { document.documentElement.dataset.theme = state.theme === 'nuit' || (state.theme === 'appareil' && nightMq.matches) ? 'nuit' : 'jour'; document.querySelector('meta[name=theme-color]').content = getComputedStyle(document.documentElement).getPropertyValue('--paper').trim(); };
nightMq.addEventListener?.('change', applyTheme); applyTheme();
$('openSettings').onclick = $('profileTag').onclick = () => { fillSettings(); openDlg('settings'); };
$('profileSel').onchange = () => { state.current = $('profileSel').value; fillSettings(); };
$('saveAs').onclick = async () => {
  const name = await askName('Nouveau profil', 'Nom du profil (ex. EC145, Écureuil)'); if (!name) return;
  state.profiles[name] = readSettings(); state.current = name; saveState(state); fillSettings();
};
$('delProfile').onclick = () => {
  if (Object.keys(state.profiles).length < 2) return;
  delete state.profiles[state.current]; state.current = Object.keys(state.profiles)[0]; saveState(state); fillSettings();
};
$('settings').addEventListener('close', () => {
  if ($('settings').returnValue !== 'ok') return;
  state.profiles[state.current] = readSettings(); state.quality = $('qualitySel').value; state.view3dNette = $('sharpOn').checked; delete state.sharp3d; state.theme = $('themeSel').value; applyTheme();
  state.lamps = { on: $('lampsOn').checked, diameter: Math.min(1000, Math.max(100, +$('lampDia').value || 300)) };
  state.googleKey = $('googleKey').value.trim();
  const fm = [...$('fmtList').querySelectorAll('input:checked')].map((i) => i.dataset.fmt); state.coordFormats = fm.length ? fm : ['dm'];
  saveState(state); updateTag(); updateCoordBar();
  if (last) runAnalysis(last.lat, last.lon);
});
updateTag();
updateCoordBar();
$('appVersion').textContent = 'Version du ' + __APP_VERSION__ + ' · si elle ne change pas après une mise à jour, fermez et rouvrez l\'app.';

/* ---------------- Divers ---------------- */
function busy(msg) { $('busy').hidden = !msg; if (msg) $('busyTxt').textContent = msg; }
let toastTimer;
function toast(msg) {
  let t = document.getElementById('toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; t.setAttribute('role', 'status'); document.body.appendChild(t); }
  t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 4000);
}
if ('serviceWorker' in navigator && !import.meta.env.DEV) navigator.serviceWorker.register('./sw.js').catch(() => {});
/* ---------------- Street View : simple lien externe, rien n'est chargé dans l'app ---------------- */
function openStreetView() {
  if (!last) return;
  // ouvre l'appli Google Maps (ou le site) sur la vue Street View la plus proche du point, si elle existe
  window.open(`https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${last.lat.toFixed(6)},${last.lon.toFixed(6)}`, '_blank', 'noopener');
}

$('earth3d').onclick = openEarth;
function openEarth() {
  if (!last) return;
  // vue 3D Google Earth centrée sur le point : ~400 m de distance, inclinée à 45°
  window.open(`https://earth.google.com/web/search/${last.lat.toFixed(6)},+${last.lon.toFixed(6)}`, '_blank', 'noopener');
}

/* ---------------- Partage d'une DZ (lien + résumé texte) ---------------- */
const b64u = (o) => btoa(unescape(encodeURIComponent(JSON.stringify(o)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (t) => JSON.parse(decodeURIComponent(escape(atob(t.replace(/-/g, '+').replace(/_/g, '/')))));
$('shareDz').onclick = async () => {
  if (!last || !last.result.ok) return;
  const { result: r, settings: s, wind } = last;
  const name = lastLabel || 'DZ';
  const cfg = {}; for (const f of FIELDS) cfg[f.key] = s[f.key]; cfg.rope = s.rope; cfg.requireCorridor = !!s.requireCorridor; cfg.roof = !!s.roof;
  const near = state.pins.filter((p) => map.distance([p.lat, p.lon], [last.lat, last.lon]) < 1500).slice(0, 30)
    .map((p) => [+p.lat.toFixed(6), +p.lon.toFixed(6), p.name || '', p.color, Number.isFinite(p.h) ? p.h : null]);
  if (near.length) cfg.pins = near;
  const url = `${location.origin}${location.pathname}?dz=${last.lat.toFixed(6)},${last.lon.toFixed(6)}&n=${encodeURIComponent(name)}&pn=${encodeURIComponent(state.current)}&c=${b64u(cfg)}`;
  const lines = [
    `${name} : ${LABELS[r.verdict].toUpperCase()}`,
    ...fmtCoords(last.lat, last.lon, ['dm', 'mgrs', 'dec']),
    `Dévers ${r.slope.toFixed(1)}° · ${r.obstacleInZone ? 'obstacles dans la zone' : 'zone dégagée'}` + (r.bestAxis ? ` · axe conseillé ${String(Math.round(r.bestAxis.heading)).padStart(3, '0')}°` : ''),
    wind ? `Vent 0-100 m : ${String(Math.round(wind.fromDeg)).padStart(3, '0')}°/${Math.round(wind.speedKt)} kt (${new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })})` : '',
    `Profil ${state.current} : Ø ${s.diameter} m, dévers max ${s.maxSlope}°${s.rope.enabled ? `, corde lisse ≤ ${s.rope.maxHover} m` : ''}`,
    `Ouvrir dans Prep Poser : ${url}`,
  ].filter(Boolean);
  const text = lines.join('\n');
  try {
    if (navigator.share) await navigator.share({ title: `DZ ${name}`, text });
    else { await navigator.clipboard.writeText(text); toast('Texte copié : collez-le dans WhatsApp, Signal…'); }
  } catch (e) { if (e.name !== 'AbortError') { try { await navigator.clipboard.writeText(text); toast('Texte copié'); } catch { toast(text); } } }
};
// ouverture d'un lien partagé : on reprend la configuration de l'expéditeur et on relance l'analyse
(function openSharedLink() {
  const q = new URLSearchParams(location.search); const dz = q.get('dz'); if (!dz) return;
  const [la, lo] = dz.split(',').map(Number); if (!Number.isFinite(la) || !Number.isFinite(lo)) return;
  try {
    const cfg = q.get('c') ? unb64u(q.get('c')) : null;
    if (cfg) {
      const pname = `${q.get('pn') || 'Profil'} (partagé)`;
      if (Array.isArray(cfg.pins)) { // épingles partagées : ajoutées si pas déjà présentes
        for (const [la, lo, nm, co, h] of cfg.pins) if (!state.pins.some((p) => Math.abs(p.lat - la) < 1e-6 && Math.abs(p.lon - lo) < 1e-6))
          state.pins.push({ id: Math.random().toString(36).slice(2, 10), lat: la, lon: lo, name: nm, color: co, h: h ?? undefined });
        delete cfg.pins; drawPins();
      }
      state.profiles[pname] = cfg; state.current = pname; saveState(state); updateTag();
    }
  } catch { toast('Configuration du lien illisible : réglages actuels utilisés.'); }
  lastLabel = q.get('n') || null;
  if (lastLabel) $('q').value = lastLabel;
  history.replaceState(null, '', location.pathname);
  setTimeout(() => goTo(la, lo), 200);
})();

if (DEMO) { toast('Mode démo : données fictives'); setTimeout(() => goTo(45.9, 6.1), 300); }

/* ---------------- Mode 2 : proposer des DZ dans un rayon ---------------- */
const searchLayer = L.layerGroup().addTo(map);
let search = null, searchId = 0;
$('searchBtn').onclick = $('hintSearch').onclick = openSearchDlg;
function openSearchDlg() {
  const s = currentSettings(state), sel = $('searchCenter'); sel.innerHTML = '';
  if (last) sel.add(new Option('Ma DZ' + (lastLabel ? ` (${lastLabel.slice(0, 36)})` : ' (point analysé)'), 'last'));
  sel.add(new Option('Centre de la carte (croix)', 'map'));
  $('searchRadius').value = String(state.searchRadius || 500);
  $('searchCount').value = String(state.searchCount || 5);
  const so = state.searchOpts || {}; $('allowRoads').checked = !!so.allowRoads; $('allowRails').checked = !!so.allowRails;
  $('searchProfile').textContent = `Profil ${state.current} : Ø ${s.diameter} m, dévers ≤ ${s.maxSlope}°` + (s.rope.enabled ? `, corde lisse ≤ ${s.rope.maxHover} m` : ', poser au sol uniquement') + (s.requireCorridor ? ', couloir d\'approche exigé' : '');
  openDlg('searchDlg');
}
$('searchDlg').addEventListener('close', () => {
  if ($('searchDlg').returnValue !== 'ok') return;
  state.searchRadius = Math.min(3000, Math.max(100, Math.round(+$('searchRadius').value || 500))); state.searchCount = +$('searchCount').value;
  state.searchOpts = { allowRoads: $('allowRoads').checked, allowRails: $('allowRails').checked }; saveState(state);
  let lat, lon;
  if ($('searchCenter').value === 'last' && last) ({ lat, lon } = last);
  else { const c = map.getCenter(); lat = c.lat; lon = c.lng; }
  runSearch(lat, lon, state.searchRadius, state.searchCount);
});

/** Extrait d'une grille autour de (cx, cy), repère local recentré (démo, ou secours si le relief fin ne charge pas). */
function subGrid(g, cx, cy, half) {
  const n = Math.round(2 * half / g.res), mnt = new Float32Array(n * n), mnh = g.mnh ? new Float32Array(n * n) : null;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const x = cx - half + (j + 0.5) * g.res, y = cy + half - (i + 0.5) * g.res;
    const jj = Math.floor((x + g.half) / g.res), ii = Math.floor((g.half - y) / g.res), ok = ii >= 0 && jj >= 0 && ii < g.n && jj < g.n;
    mnt[i * n + j] = ok ? g.mnt[ii * g.n + jj] : NaN; if (mnh) mnh[i * n + j] = ok ? g.mnh[ii * g.n + jj] : 0;
  }
  return { n, res: g.res, half, mnt, mnh, source: g.source, obst: g.obst };
}

async function runSearch(lat, lon, radius, count) {
  const id = ++searchId; ++runId;
  if (!DEMO && !inMetropole(lat, lon)) return toast('Seule la France métropolitaine est couverte (données IGN).');
  const s = currentSettings(state), R = s.diameter / 2;
  const half = radius + R + 10, res = Math.max(2, Math.ceil(2 * half / 1000 * 2) / 2);
  $('hint').hidden = true; overlay.clearLayers(); searchLayer.clearLayers(); last = null; updateCoordBar();
  L.circle([lat, lon], { radius, color: '#efecd9', weight: 2, dashArray: '8 6', fill: false, interactive: false }).addTo(searchLayer);
  L.circleMarker([lat, lon], { radius: 5, color: '#fff', weight: 2, fillColor: '#2f6b82', fillOpacity: 1, interactive: false }).addTo(searchLayer);
  map.fitBounds(L.latLng(lat, lon).toBounds(radius * 2.2), freePadding());
  const t0 = performance.now();
  try {
    let grid, lines = [], water = [], bands = [], bandsFailed = 0, linesInfo = null, waterOk = true;
    busy(`Relief sur ${fmtDist(2 * radius)} (maille ${res} m)…`);
    if (DEMO) {
      const demo = await import('./demo.js'); const d = demo.demoData(half, res); grid = d.grid; lines = d.linesInfo.lines;
    } else {
      const pLines = loadLines(lat, lon, half).catch(() => ({ lines: [], failed: 3, total: 3 }));
      const pWater = loadWater(lat, lon, half).catch(() => { waterOk = false; return []; });
      const so = state.searchOpts || {}, wantRoads = !so.allowRoads, wantRails = !so.allowRails;
      const pBands = wantRoads || wantRails ? loadBands(lat, lon, half, { roads: wantRoads, rails: wantRails }).catch(() => ({ bands: [], failed: 1 })) : Promise.resolve({ bands: [], failed: 0 });
      grid = await loadGrid(lat, lon, half, res);
      busy('Lignes électriques et plans d\'eau…');
      let bi; [linesInfo, water, bi] = await Promise.all([pLines, pWater, pBands]); lines = linesInfo.lines; bands = bi.bands; bandsFailed = bi.failed;
    }
    if (id !== searchId) return;
    busy('Recherche des zones dégagées…');
    await new Promise((r) => setTimeout(r, 30)); // laisse l'écran se mettre à jour
    const { findCandidates, VERDICT_RANK } = await import('./search.js');
    const { candidates, stats } = findCandidates(grid, s, lines, water, radius, count * 2 + 2, bands);
    if (id !== searchId) return;
    // vérification fine (relief à la qualité choisie, petite fenêtre) des meilleures candidates, 3 à la fois
    const vHalf = Math.ceil(R + (s.requireCorridor ? s.approachLength : 15));
    const results = []; let done = 0;
    const verify = async (c) => {
      const loc = localToLL(lat, lon), [cla, clo] = loc(c.x, c.y);
      let g;
      if (DEMO) g = subGrid(grid, c.x, c.y, vHalf);
      else { try { g = await loadGrid(cla, clo, vHalf, s.quality.res); } catch { g = subGrid(grid, c.x, c.y, vHalf); g.source += ' (maille grossière)'; } }
      const ls = lines.map((l) => ({ ...l, pts: l.pts.map(([x, y]) => [x - c.x, y - c.y]) }));
      const r = analyse(g, s, ls, null);
      busy(`Vérification fine ${++done}/${candidates.length}…`);
      if (r.ok && r.verdict !== 'defavorable') results.push({ lat: cla, lon: clo, c, r, rw: reliefWarning(g) });
    };
    for (let k = 0; k < candidates.length && results.length < count; k += 3) {
      await Promise.all(candidates.slice(k, k + 3).map(verify));
      if (id !== searchId) return;
    }
    results.sort((a, b) => VERDICT_RANK[a.r.verdict] - VERDICT_RANK[b.r.verdict] || b.c.score - a.c.score);
    results.splice(count);
    results.forEach((x, k) => { x.num = k + 1; });
    search = { lat, lon, radius, results, stats, grid, waterOk, linesInfo, bands, bandsFailed, opts: { ...(state.searchOpts || {}) }, secs: (performance.now() - t0) / 1000, settings: s };
    busy(false);
    drawSearch(); showSearchList();
  } catch (e) {
    if (id !== searchId) return;
    busy(false); toast('Recherche impossible : ' + (e.message || e));
  }
}

function drawSearch() {
  searchLayer.clearLayers(); if (!search) return;
  const { lat, lon, radius, results, settings: s } = search;
  L.circle([lat, lon], { radius, color: '#efecd9', weight: 2, dashArray: '8 6', fill: false, interactive: false }).addTo(searchLayer);
  L.circleMarker([lat, lon], { radius: 5, color: '#fff', weight: 2, fillColor: '#2f6b82', fillOpacity: 1, interactive: false }).addTo(searchLayer);
  for (const x of results) {
    const col = COLORS[x.r.verdict];
    L.circle([x.lat, x.lon], { radius: s.diameter / 2, color: col, weight: 2, fillColor: col, fillOpacity: 0.15, interactive: false }).addTo(searchLayer);
    L.marker([x.lat, x.lon], { icon: L.divIcon({ className: '', html: `<div class="dz-num" style="background:${col}">${x.num}</div>`, iconSize: [28, 28], iconAnchor: [14, 14] }) })
      .on('click', () => openResult(x)).addTo(searchLayer);
  }
}
function openResult(x) { lastLabel = `Proposition ${x.num}`; map.setView([x.lat, x.lon], 18, { animate: false }); centerNext = true; runAnalysis(x.lat, x.lon); }

function showSearchList() {
  if (!search) return;
  ++runId; overlay.clearLayers(); last = null; updateCoordBar(); drawSearch();
  const { results, radius, stats, settings: s } = search;
  showReliefWarn(reliefWarning(search.grid) || (results.find((x) => x.rw) || {}).rw, linesWarning(search.linesInfo));
  openSheet(); $('details').hidden = false; $('sheet').classList.remove('collapsed');
  setVerdict('list', results.length ? `${results.length} DZ proposée${results.length > 1 ? 's' : ''}` : 'Aucune DZ trouvée', `Dans un rayon de ${fmtDist(radius).replace('.', ',')}, profil ${state.current}`);
  $('sheetBtns').hidden = true;
  let html = '';
  if (results.length) {
    html += '<ul id="searchList" class="picks">' + results.map((x) => {
      const r = x.r, bits = [`dévers ${fr(r.slope)}°`, `Ø dégagé ≈ ${Math.round(2 * x.c.freeR)} m`];
      if (Number.isFinite(r.nearestLine)) bits.push(`ligne à ${Math.round(r.nearestLine)} m`);
      if (r.verdict === 'corde') bits.push(`stationnaire ≈ ${String(r.rope.hover).replace('.', ',')} m`);
      if (x.rw) bits.push(`<span class="warn">${x.rw.title}</span>`);
      return `<li data-k="${x.num - 1}"><span class="num" style="background:${COLORS[r.verdict]}">${x.num}</span><span class="nm"><b>${LABELS[r.verdict]}</b>, à ${fmtDist(x.c.dist)} au ${deg3(x.c.az)} (${azName(x.c.az)})<span class="bits">${bits.map((q) => `<span>${q}</span>`).join('')}</span></span>${icon('droite')}</li>`;
    }).join('') + '</ul>';
  } else {
    html += `<p>Aucune zone de Ø ${s.diameter} m dégagée avec un dévers ≤ ${s.maxSlope}° dans ce rayon.</p><p class="small">Essayez un rayon plus grand${s.rope.enabled ? '' : ', l\'option corde lisse'} ou un profil avec une zone plus petite.</p>`;
  }
  const notes = [`Recherche en ${search.secs.toFixed(0)} s, relief maille ${stats.res} m (${esc(search.grid.source)}), vérification fine de chaque proposition.`];
  const o = search.opts || {};
  const excl = [!o.allowRoads && 'autoroutes et 4 voies', !o.allowRails && 'voies ferrées'].filter(Boolean);
  if (excl.length) notes.push(search.bandsFailed ? `<span class="warn">Gros axes IGN non chargés : vérifier qu'aucune proposition n'est sur une ${excl.join(' ou ')}.</span>` : `Exclus : ${excl.join(', ')} (${search.bands.length} tronçons dans la zone).`);
  if (!search.waterOk) notes.push('Plans d\'eau IGN non chargés : vérifier qu\'aucune proposition n\'est sur l\'eau.');
  if (search.linesInfo && search.linesInfo.status) notes.push('Lignes : ' + search.linesInfo.status.map((x) => `${x.name} ${x.ok ? '✓ ' + x.n : '✗'}`).join(', ') + '.');
  if (!s.rope.enabled) notes.push('Poser au sol uniquement (corde lisse désactivée dans les réglages).');
  html += `<p class="small">${notes.join(' ')} Touchez une proposition pour l'analyse complète et la 3D. Reconnaissance visuelle obligatoire.</p>`;
  $('details').innerHTML = html;
  const clr = document.createElement('button'); clr.type = 'button'; clr.className = 'backBtn'; clr.innerHTML = btn('fermer', 'Effacer la recherche');
  clr.onclick = () => { search = null; searchLayer.clearLayers(); closeSheet(); };
  $('details').append(clr);
  for (const li of $('details').querySelectorAll('#searchList li')) li.onclick = () => openResult(results[+li.dataset.k]);
  // cadrage : tout le rayon visible au-dessus du panneau (téléphone) ou à gauche (tablette)
  map.fitBounds(L.latLng(search.lat, search.lon).toBounds(radius * 2.1), freePadding());
}

/* ---------------- Infiltration masquée et intervisibilité (option, calcul à la demande) ---------------- */
const infLayer = L.layerGroup().addTo(map);
let infil = null; // { lat, lon, radius, half, grid, lines, vis, field, routes, H, obsLL, startLL, layerOn, want, sel }
let infObsLL = null; // observateur placé (gardé d'une DZ à l'autre)
let infStartLL = null;
const ROUTE_COLORS = ['#3b8eea', '#b05cff', '#00c2a8'];
const infPrefs = () => ({ eyeH: 2, onGround: false, H: 20, radius: 2000, obs: 'dz', start: 'auto', move: 5, thin: 8, ...(state.infil || {}) });
const fmtAz = (a) => String(Math.round(((a % 360) + 360) % 360)).padStart(3, '0');

function infCenter() {
  if (last) return { lat: last.lat, lon: last.lon, label: 'la DZ' + (lastLabel ? ` (${lastLabel.slice(0, 40)})` : '') };
  const c = map.getCenter(); return { lat: c.lat, lon: c.lng, label: 'le centre de la carte (pas de DZ choisie)' };
}
function openInfilDlg() {
  const p = infPrefs(), c = infCenter();
  $('infilCenter').textContent = `Centré sur ${c.label}.`;
  const keep = $('infObs').querySelector('option[value=keep]'); keep.disabled = !infObsLL; keep.hidden = !infObsLL;
  $('infObs').value = p.obs === 'keep' && !infObsLL ? 'dz' : p.obs;
  $('infEye').value = p.eyeH; $('infGround').checked = !!p.onGround; $('infH').value = p.H; $('infR').value = p.radius; $('infStart').value = p.start; $('infMove').value = p.move; $('infThin').value = p.thin;
  openDlg('infilDlg');
}
$('infilBtn').onclick = openInfilDlg;
$('visBtn').onclick = () => { if (infil) { infil.layerOn = !infil.layerOn; drawInfil(); if (infil.layerOn || infil.routes) showInfilPanel(); return; } openInfilDlg(); };
$('infilDlg').addEventListener('close', async () => {
  const want = $('infilDlg').returnValue; if (want !== 'route' && want !== 'layer') return;
  const num = (id, d, lo, hi) => { const v = parseFloat($(id).value); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };
  const p = { eyeH: num('infEye', 2, 0, 100), onGround: $('infGround').checked, H: Math.round(num('infH', 20, 0, 500)), radius: Math.round(num('infR', 2000, 300, 4000)), obs: $('infObs').value, start: $('infStart').value, move: num('infMove', 5, 0, 30), thin: num('infThin', 8, 0, 30) };
  state.infil = p; saveState(state);
  const c = infCenter();
  if (p.obs === 'dz') infObsLL = { lat: c.lat, lng: c.lon };
  if (p.obs === 'pick') { const ll = await pickPoint('Touchez la position de l\'observateur'); if (!ll) return; infObsLL = ll; }
  if (want === 'route' && p.start === 'pick') { const ll = await pickPoint('Touchez le point de départ de l\'itinéraire'); if (!ll) return; infStartLL = ll; }
  else if (want === 'route') infStartLL = null;
  runInfil(c.lat, c.lon, p, want);
});

/** Attend que l'utilisateur touche la carte. Renvoie le point, ou null si annulé. */
function pickPoint(msg) {
  return new Promise((resolve) => {
    $('pickTxt').textContent = msg; if ($('toast')) $('toast').hidden = true; $('pickBar').hidden = false; $('sheet').classList.add('collapsed');
    const done = (ll) => { pickMode = null; $('pickBar').hidden = true; resolve(ll); };
    pickMode = (ll) => done(ll);
    $('pickCancel').onclick = () => done(null);
  });
}

function clearInfil() {
  infil = null; infLayer.clearLayers(); $('visBtn').classList.remove('on'); 
}
/**
 * Appui de l'observateur mesuré finement (LiDAR 50 cm sur 6 m × 6 m) : point haut à moins de 1,5 m
 * (toit, muret) ou sol. null si indisponible (la grille d'étude, plus grossière, sert alors).
 */
async function obsSupport(ll, onGround) {
  if (DEMO) return null;
  try {
    const g = await loadGrid(ll.lat, ll.lng, 3, 0.5);
    let top = -Infinity, gr = Infinity;
    for (let i = 0; i < g.n; i++) for (let j = 0; j < g.n; j++) {
      const x = -g.half + (j + 0.5) * g.res, y = g.half - (i + 0.5) * g.res; if (x * x + y * y > 1.5 * 1.5) continue;
      const t = g.mnt[i * g.n + j], h = g.mnh ? g.mnh[i * g.n + j] || 0 : 0;
      if (Number.isFinite(t)) { gr = Math.min(gr, t); top = Math.max(top, t + h); }
    }
    if (!Number.isFinite(gr)) return null;
    return { z: onGround ? gr : top, above: onGround ? 0 : top - gr };
  } catch { return null; }
}
/**
 * Visibilité prudente (observateur mobile de quelques mètres, masques fins ignorés), puis rapportée à
 * l'enveloppe de vol lissée : hideF < H  <=>  vu à H mètres au-dessus des obstacles.
 */
function computeVis(mod, grid, ox, oy, p, support) {
  const vis = mod.robustViewshed(grid, ox, oy, { eyeH: p.eyeH, onTop: !p.onGround, baseZ: support && support.z, move: p.move ?? 5, minWidth: p.thin ?? 8 });
  if (!vis) return null;
  if (!grid.env) grid.env = mod.flightEnvelope(grid, 20);
  vis.hideF = mod.hideOverEnvelope(vis.hide, grid.mns, grid.env);
  vis.support = support;
  return vis;
}
const toLocal = (lat, lon, ll) => { const [x0, y0] = toL93(lat, lon), [x, y] = toL93(ll.lat, ll.lng); return [x - x0, y - y0]; };

let infId = 0;
async function runInfil(lat, lon, p, want) {
  const id = ++infId;
  const half = p.radius + 30, res = Math.max(2, Math.ceil(2 * half / 1000 * 2) / 2); // 1000 × 1000 cellules au plus
  if (!DEMO && !inMetropole(lat, lon)) return toast('Seule la France métropolitaine est couverte (données IGN).');
  const [ox, oy] = toLocal(lat, lon, infObsLL);
  if (Math.abs(ox) > half - res || Math.abs(oy) > half - res) return toast('Observateur hors de la zone d\'étude : augmentez le rayon ou rapprochez-le.');
  try {
    let grid, lines, linesInfo = null;
    const reuse = infil && infil.lat === lat && infil.lon === lon && infil.half === half && infil.grid.res === res;
    if (reuse) ({ grid, lines, linesInfo } = infil);
    else {
      busy(`Relief sur ${fmtDist(2 * half)} (maille ${res} m)…`);
      if (DEMO) { const demo = await import('./demo.js'); const d = demo.demoData(half, res); grid = d.grid; lines = d.linesInfo.lines; }
      else {
        const pLines = loadLines(lat, lon, half).catch(() => ({ lines: [], failed: 3, total: 3 }));
        grid = await loadGrid(lat, lon, half, res);
        busy('Lignes électriques…'); linesInfo = await pLines; lines = linesInfo.lines;
      }
    }
    if (id !== infId) return;
    busy('Calcul de l\'intervisibilité…'); await new Promise((r) => setTimeout(r, 30));
    const mod = await import('./infil.js');
    if (!grid.mns) grid.mns = mod.surfaceOf(grid);
    busy('Hauteur de l\'observateur…');
    const support = await obsSupport(infObsLL, p.onGround);
    const vis = computeVis(mod, grid, ox, oy, p, support);
    if (!vis) { busy(false); return toast('Observateur hors du relief disponible.'); }
    infil = { lat, lon, radius: p.radius, half, grid, lines, linesInfo, vis, obs: [ox, oy], p, H: p.H, routes: null, layerOn: want === 'layer' || !!(infil && infil.layerOn), want, sel: null, mod };
    if (want === 'route') { busy('Recherche des cheminements masqués…'); await new Promise((r) => setTimeout(r, 30)); computeRoutes(); }
    busy(false);
    drawInfil(); showInfilPanel();
    const b = L.latLng(lat, lon).toBounds(p.radius * 2.1);
    map.fitBounds(b, freePadding());
  } catch (e) {
    if (id !== infId) return;
    busy(false); toast('Calcul impossible : ' + (e.message || e));
  }
}

function computeRoutes() {
  const f = infil, m = f.mod, g = f.grid;
  if (!f.mask) f.mask = m.lineMask(g, f.lines);
  const hide = f.vis.hideF, opts = { maxR: f.radius, mask: f.mask };
  let routes;
  if (infStartLL) {
    const [sx, sy] = toLocal(f.lat, f.lon, infStartLL);
    if (Math.hypot(sx, sy) > f.radius) { toast('Départ hors du rayon d\'étude : directions automatiques à la place.'); infStartLL = null; }
    else {
      const k = Math.floor((g.half - sy) / g.res) * g.n + Math.floor((sx + g.half) / g.res);
      const field = m.costField(g, hide, f.H, [0, 0], opts);
      const r = m.tracePath(g, field, hide, k, f.mask); routes = r ? [{ ...r, fromAz: Math.atan2(sx, sy) * 180 / Math.PI }] : [];
    }
  }
  if (!routes) routes = m.autoRoutes(g, hide, f.H, f.radius - 2 * g.res, 3, opts);
  for (const r of routes) r.crossings = m.lineCrossings(r.pts, f.lines);
  f.routes = routes; f.sel = null;
}

/** Calque : rouge = vu par l'observateur à la hauteur de vol. Reprojeté en lat/lon (pas de décalage avec la carte). */
function visOverlay(f) {
  const g = f.grid, [cx, cy] = toL93(f.lat, f.lon);
  const corners = [[-1, -1], [-1, 1], [1, -1], [1, 1]].map(([a, b]) => fromL93(cx + a * g.half, cy + b * g.half));
  const S = Math.min(...corners.map((c) => c[0])), N = Math.max(...corners.map((c) => c[0])), W = Math.min(...corners.map((c) => c[1])), E = Math.max(...corners.map((c) => c[1]));
  // transformation affine lat/lon -> Lambert-93 (exacte à quelques cm sur quelques km)
  const p0 = toL93(S, W), pE = toL93(S, E), pN = toL93(N, W);
  const size = Math.min(1000, g.n), cv = document.createElement('canvas'); cv.width = cv.height = size;
  const ctx = cv.getContext('2d'), img = ctx.createImageData(size, size), px = img.data, hide = f.vis.hideF, H = f.H;
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) {
    const u = (c + 0.5) / size, v = 1 - (r + 0.5) / size;
    const X = p0[0] + u * (pE[0] - p0[0]) + v * (pN[0] - p0[0]) - cx, Y = p0[1] + u * (pE[1] - p0[1]) + v * (pN[1] - p0[1]) - cy;
    if (X * X + Y * Y > f.radius * f.radius) continue;
    const j = Math.floor((X + g.half) / g.res), i = Math.floor((g.half - Y) / g.res);
    if (i < 0 || j < 0 || i >= g.n || j >= g.n) continue;
    const o = (r * size + c) * 4;
    if (hide[i * g.n + j] < H) { px[o] = 229; px[o + 1] = 40; px[o + 2] = 50; px[o + 3] = 120; }
  }
  ctx.putImageData(img, 0, 0);
  return L.imageOverlay(cv.toDataURL(), [[S, W], [N, E]], { interactive: false, opacity: 1 });
}

function drawInfil() {
  infLayer.clearLayers(); const f = infil; if (!f) return;
  $('visBtn').classList.toggle('on', !!f.layerOn);
  const ll = localToLL(f.lat, f.lon);
  L.circle([f.lat, f.lon], { radius: f.radius, color: '#5a5f9a', weight: 2, dashArray: '8 6', fill: false, interactive: false }).addTo(infLayer);
  if (f.layerOn) visOverlay(f).addTo(infLayer);
  for (const l of f.lines) L.polyline(l.pts.map(([x, y]) => ll(x, y)), { color: LINE_COLORS[l.kind] || '#ffd400', weight: 3, opacity: 0.9 }).bindTooltip(`Ligne ${l.kind} (${l.src})`).addTo(infLayer);
  (f.routes || []).forEach((r, k) => {
    if (f.sel != null && f.sel !== k) return;
    const col = ROUTE_COLORS[k % 3];
    L.polyline(r.pts.map(([x, y]) => ll(x, y)), { color: '#000', weight: 9, opacity: 0.55, interactive: false }).addTo(infLayer);
    for (const run of r.runs) {
      L.polyline(run.pts.map(([x, y]) => ll(x, y)), run.seen ? { color: '#e5484d', weight: 6, dashArray: '10 6' } : { color: col, weight: 6 })
        .bindTooltip(run.seen ? 'Vu par l\'observateur' : 'Masqué').addTo(infLayer);
    }
    L.marker(ll(...r.start), { icon: L.divIcon({ className: '', html: `<div class="dz-num lt" style="background:${col}">${k + 1}</div>`, iconSize: [28, 28], iconAnchor: [14, 14] }) })
      .on('click', () => selectRoute(k)).addTo(infLayer);
    const firstSeen = r.runs.find((x) => x.seen);
    if (firstSeen && r.revealAt > 0) L.tooltip({ permanent: true, direction: 'right', className: 'inf-tag', offset: [8, 0] }).setLatLng(ll(...firstSeen.pts[0])).setContent(`Vu à ${fmtDist(r.revealAt)}`).addTo(infLayer);
    for (const c of r.crossings) L.marker(ll(c.x, c.y), { icon: L.divIcon({ className: 'obs-icon bolt', html: icon('eclair'), iconSize: [30, 30], iconAnchor: [15, 15] }) })
      .bindTooltip(`Ligne ${c.kind} croisée à ${fmtDist(c.toDz)} de la DZ (hauteur du câble inconnue)`).addTo(infLayer);
  });
  if (infStartLL && f.routes) L.circleMarker(infStartLL, { radius: 6, color: '#000', weight: 2, fillColor: '#fff', fillOpacity: 1, interactive: false }).addTo(infLayer);
  // observateur : déplaçable au doigt, recalcul immédiat (sans téléchargement)
  const om = L.marker(ll(...f.obs), { draggable: true, icon: L.divIcon({ className: 'obs-icon', html: icon('oeil'), iconSize: [30, 30], iconAnchor: [15, 15] }) })
    .bindTooltip('Observateur (glissez pour le déplacer)').addTo(infLayer);
  om.on('dragend', () => moveObserver(om.getLatLng()));
}

async function moveObserver(llNew) {
  const f = infil; if (!f) return;
  infObsLL = llNew;
  const [ox, oy] = toLocal(f.lat, f.lon, llNew);
  if (Math.abs(ox) > f.half - f.grid.res || Math.abs(oy) > f.half - f.grid.res) { toast('Observateur hors de la zone d\'étude.'); drawInfil(); return; }
  busy('Calcul de l\'intervisibilité…'); await new Promise((r) => setTimeout(r, 30));
  const support = await obsSupport(llNew, f.p.onGround);
  const vis = computeVis(f.mod, f.grid, ox, oy, f.p, support);
  if (vis) { f.vis = vis; f.obs = [ox, oy]; if (f.routes) computeRoutes(); }
  busy(false); drawInfil(); showInfilPanel();
}
function selectRoute(k) { if (!infil) return; infil.sel = infil.sel === k ? null : k; drawInfil(); showInfilPanel(); }

function showInfilPanel() {
  const f = infil; if (!f) return;
  const g = f.grid, R2 = f.radius * f.radius;
  let seen = 0, tot = 0;
  for (let k = 0; k < g.n * g.n; k++) { const x = -g.half + ((k % g.n) + 0.5) * g.res, y = g.half - (Math.floor(k / g.n) + 0.5) * g.res; if (x * x + y * y > R2) continue; tot++; if (f.vis.hideF[k] < f.H) seen++; }
  openSheet(); $('details').hidden = false; $('sheet').classList.remove('collapsed'); $('sheetBtns').hidden = true;
  showReliefWarn(reliefWarning(g), linesWarning(f.linesInfo));
  const od = Math.hypot(...f.obs);
  const sup = f.vis.support, perch = sup && sup.above > 0.5 ? ` perché à ${sup.above.toFixed(1)} m` : '';
  setVerdict('infil', f.routes ? 'Infiltration' : 'Visibilité', `Observateur${perch} ${od < 5 ? 'sur la DZ' : `à ${fmtDist(od)} au ${fmtAz(Math.atan2(f.obs[0], f.obs[1]) * 180 / Math.PI)}°`}, vol à ${f.H} m`);
  let html = `<div class="infRow">Hauteur de vol <input type="number" id="infHq" min="0" max="500" step="1" value="${f.H}" inputmode="numeric"/> m <button type="button" id="infHgo">Recalculer</button></div>`;
  html += `<label class="fmtchk"><span>Colorer en rouge ce que l'observateur voit<small>${Math.round(100 * seen / Math.max(1, tot))} % du rayon est vu à ${f.H} m de hauteur de vol</small></span><input type="checkbox" id="infLayerOn" ${f.layerOn ? 'checked' : ''}/></label>`;
  html += '<div class="infBtns">'
    + '<button type="button" id="inf3d" class="primary">' + btn('cube', 'Vue 3D') + '</button>'
    + '<button type="button" id="infObsMove">' + btn('oeil', 'Observateur') + '</button>'
    + `<button type="button" id="infStartPick">${btn('epingle', f.routes ? 'Autre départ' : 'Partir d\'un point')}</button>`
    + `<button type="button" id="infAuto">${btn('itineraire', f.routes ? 'Départs auto' : 'Itinéraires')}</button>`
    + (last ? '<button type="button" id="infBack">' + btn('retour', 'Fiche DZ') + '</button>' : '')
    + '<button type="button" id="infClear">' + btn('fermer', 'Effacer') + '</button></div>';
  if (f.routes) {
    if (!f.routes.length) html += '<p class="bad">Aucun cheminement trouvé.</p>';
    html += '<ul id="infList" class="picks">' + f.routes.map((r, k) => {
      const bits = [`depuis le ${fmtAz(r.fromAz)}° (${azName(r.fromAz)})`, fmtDist(r.length)];
      bits.push(r.exposed < 1 ? '<span class="ok">jamais vu</span>' : `vu sur ${fmtDist(r.exposed)}`);
      if (r.revealAt > 0) bits.push(`<b>dévoilé à ${fmtDist(r.revealAt)} de la DZ</b>` + (r.finalExposed < r.revealAt - 20 ? ` (puis à découvert sur les ${fmtDist(r.finalExposed)} finaux)` : ''));
      bits.push(`arrivée cap ${fmtAz(r.arrival)}°`);
      const cr = r.crossings.length ? `<br><span class="warn">${r.crossings.length} ligne${r.crossings.length > 1 ? 's' : ''} croisée${r.crossings.length > 1 ? 's' : ''} : ${r.crossings.map((c) => `${c.kind} à ${fmtDist(c.toDz)}`).join(', ')} de la DZ</span>` : '<br><span class="small">aucune ligne connue croisée</span>';
      // carnet de route (itinéraire sélectionné) : une ligne par branche droite, du départ vers la DZ
      const log = f.sel === k && r.legs ? '<ol class="infLog">' + r.legs.map((l) => `<li>cap <b>${fmtAz(l.heading)}°</b>, ${fmtDist(l.length)}, ${l.seen < 1 ? '<span class="ok">masqué</span>' : l.seen > l.length - 1 ? '<span class="bad">vu</span>' : `<span class="warn">vu sur ${fmtDist(l.seen)}</span>`} <span class="small">(à ${fmtDist(l.toDzStart)} de la DZ)</span></li>`).join('') + '<li>DZ</li></ol>' : (r.legs ? `<br><span class="small">${r.legs.length} branche${r.legs.length > 1 ? 's' : ''} droite${r.legs.length > 1 ? 's' : ''}, touchez pour le carnet de route</span>` : '');
      return `<li data-k="${k}" class="${f.sel === k ? 'sel' : ''}"><span class="num lt" style="background:${ROUTE_COLORS[k % 3]}">${k + 1}</span><span class="nm">${bits.join(', ')}${cr}${log}</span></li>`;
    }).join('') + '</ul>';
  }
  html += `<p class="small">Rouge pointillé = vu par l'observateur (yeux à ${f.p.eyeH} m au-dessus de ${f.p.onGround ? 'son sol' : 'son appui'}). Masques : relief, bâtiments et arbres du LiDAR (feuillage compté opaque) ; masques de moins de ${f.p.thin ?? 8} m de large ignorés, observateur mobile sur ${f.p.move ?? 5} m ; maille ${g.res} m, ${esc(g.source || '')}. Les câbles ne sont pas dans le LiDAR : vérifiez les lignes signalées. Aide à la préparation, reconnaissance obligatoire.</p>`;
  $('details').innerHTML = html;
  const reH = async () => {
    const v = Math.round(parseFloat($('infHq').value)); if (!Number.isFinite(v)) return;
    f.H = Math.min(500, Math.max(0, v)); state.infil = { ...infPrefs(), H: f.H }; saveState(state);
    if (f.routes) { busy('Recherche des cheminements masqués…'); await new Promise((r) => setTimeout(r, 30)); computeRoutes(); busy(false); }
    drawInfil(); showInfilPanel();
  };
  $('infHgo').onclick = reH; $('infHq').onchange = reH;
  $('infLayerOn').onchange = () => { f.layerOn = $('infLayerOn').checked; drawInfil(); };
  for (const li of $('details').querySelectorAll('#infList li')) li.onclick = () => selectRoute(+li.dataset.k);
  $('inf3d').onclick = openInfil3d;
  $('infObsMove').onclick = async () => { const ll = await pickPoint('Touchez la nouvelle position de l\'observateur'); $('sheet').classList.remove('collapsed'); if (ll) moveObserver(ll); };
  $('infStartPick').onclick = async () => {
    const ll = await pickPoint('Touchez le point de départ de l\'itinéraire'); $('sheet').classList.remove('collapsed'); if (!ll) return;
    infStartLL = ll; busy('Recherche du cheminement masqué…'); await new Promise((r) => setTimeout(r, 30)); computeRoutes(); busy(false); drawInfil(); showInfilPanel();
  };
  $('infAuto').onclick = async () => { infStartLL = null; busy('Recherche des cheminements masqués…'); await new Promise((r) => setTimeout(r, 30)); computeRoutes(); busy(false); drawInfil(); showInfilPanel(); };
  if ($('infBack')) $('infBack').onclick = () => { draw(last); showSheet(last); };
  $('infClear').onclick = () => { clearInfil(); if (last) { draw(last); showSheet(last); } else closeSheet(); };
}

async function openInfil3d() {
  const f = infil; if (!f) return;
  show3d(true); busy('Préparation 3D…');
  try {
    const mod = await import('./infil3d.js');
    try { view3d?.dispose(); } catch { /* rien */ } view3d = null;
    view3d = mod.createInfilView($('v3dCanvas'), $('v3dLegend'), f, DEMO, state.coordFormats, last ? last.settings.diameter / 2 : 25);
    addReliefWarn3d(f.grid, f.linesInfo);
  } catch (e) { toast('3D impossible : ' + e.message); show3d(false); }
  busy(false);
}

drawPins(); // épingles gardées sur l'appareil
