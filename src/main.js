import 'leaflet/dist/leaflet.css';
import './style.css';
import L from 'leaflet';
import { parseCoord, fmtDM, toL93, fromL93, inMetropole, azName, COORD_FORMATS, fmtCoords } from './geo.js';
import { geocode, loadGrid, loadLines, loadWind, loadBuildingAt, loadWater, loadLamps } from './data.js';
import { analyse } from './analysis.js';
import { saveDZ, listDZ, getDZ, deleteDZ } from './store.js';
import { decodeRoof, findPoles } from './roof.js';
import { FIELDS, QUALITY, DEFAULT_PROFILES, loadState, saveState, currentSettings } from './settings.js';

const $ = (id) => document.getElementById(id);
const DEMO = new URLSearchParams(location.search).has('demo');
let state = loadState();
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
const setBaseLabel = () => { $('baseToggle').textContent = base === 'topo' ? 'Satellite' : 'Carte topo'; };
setBaseLabel();
$('baseToggle').onclick = () => {
  map.removeLayer(bases[base]); base = base === 'topo' ? 'sat' : 'topo'; bases[base].addTo(map);
  state.base = base; saveState(state); setBaseLabel();
};
const overlay = L.layerGroup().addTo(map);
let gpsMarker = null;

map.on('click', (e) => { if (!measuring) lastLabel = null; });
map.on('click', (e) => (measuring ? addMeasure(e.latlng) : runAnalysis(e.latlng.lat, e.latlng.lng)));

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
  measuring = !measuring; mPts = []; mLayer.clearLayers();
  $('measureBtn').classList.toggle('on', measuring);
  $('measureBtn').textContent = measuring ? '✕ Fin mesure' : '📏 Mesurer';
  if (measuring) toast('Touchez le point de départ, puis les points à mesurer.');
  updateCoordBar();
};

/* ---------------- Coordonnées affichées en haut ---------------- */
function updateCoordBar(pt) {
  let lbl, la, lo;
  if (pt) { lbl = 'Point'; la = pt.lat; lo = pt.lng; }
  else if (last) { lbl = 'DZ'; la = last.lat; lo = last.lon; }
  else { const c = map.getCenter(); lbl = 'Centre'; la = c.lat; lo = c.lng; }
  $('coordBar').innerHTML = coords(la, lo).map((t, k) => (k ? '<br>' : `<b>${lbl}</b>`) + t).join('');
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
function goTo(lat, lon) { $('suggest').hidden = true; map.setView([lat, lon], 17); runAnalysis(lat, lon); }

$('gps').onclick = () => {
  if (!navigator.geolocation) return toast('GPS non disponible.');
  busy('Recherche GPS…');
  navigator.geolocation.getCurrentPosition((p) => {
    busy(false);
    const { latitude: la, longitude: lo, accuracy } = p.coords;
    if (gpsMarker) map.removeLayer(gpsMarker);
    gpsMarker = L.circleMarker([la, lo], { radius: 7, color: '#fff', weight: 2, fillColor: '#3b8eea', fillOpacity: 1 }).addTo(map)
      .bindTooltip(`Vous (±${Math.round(accuracy)} m)`);
    goTo(la, lo);
  }, (err) => { busy(false); toast('Position GPS indisponible : ' + err.message); }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 });
};

/* ---------------- Analyse ---------------- */
let runId = 0;
async function runAnalysis(lat, lon) {
  const id = ++runId;
  $('hint').hidden = true;
  if (!DEMO && !inMetropole(lat, lon)) return toast('Seule la France métropolitaine est couverte (données IGN).');
  const s = currentSettings(state);
  const half = Math.max(Math.ceil(s.diameter / 2 + 10), Math.round(s.window3d / 2)); // fenêtre relief/3D limitée (fluidité)
  // au plus 1000 × 1000 points : au-delà, la maille grossit (téléchargement et calculs restent raisonnables)
  const gridRes = Math.max(s.quality.res, Math.ceil(2 * half / 1000 * 2) / 2);
  showSheetPending(lat, lon);
  drawPending(lat, lon, s);
  busy('Téléchargement du relief…');
  try {
    let grid, linesInfo, wind, lamps = null;
    const lampR = state.lamps.diameter / 2;
    if (DEMO) {
      const demo = await import('./demo.js');
      let dl; ({ grid, linesInfo, wind, lamps: dl } = demo.demoData(half, gridRes, /demo=toit/.test(location.search)));
      if (state.lamps.on) lamps = { ok: true, radius: lampR, list: dl.filter((l) => Math.hypot(l.x, l.y) <= lampR) };
    } else {
      const pLamps = state.lamps.on ? loadLamps(lat, lon, lampR).then((list) => ({ ok: true, radius: lampR, list }), (e) => ({ ok: false, err: String(e && e.message || e).slice(0, 60), radius: lampR, list: [] })) : null;
      const pWind = loadWind(lat, lon).catch(() => null);
      const pLines = loadLines(lat, lon, Math.max(half, s.mapDiameter / 2)).catch(() => ({ lines: [], failed: 3, total: 3 }));
      grid = await loadGrid(lat, lon, half, gridRes);
      busy('Lignes électriques et vent…');
      [linesInfo, wind, lamps] = await Promise.all([pLines, pWind, pLamps]);
    }
    if (id !== runId) return;
    if (lamps) { // + mâts repérés au LiDAR (sans réseau), sans doublon avec OSM
      const poles = findPoles(grid, lampR).filter((p) => !lamps.list.some((l) => Math.hypot(l.x - p.x, l.y - p.y) < 3));
      lamps = { ...lamps, osm: lamps.list.length, lidar: poles.length, list: lamps.list.concat(poles) };
    }
    const result = analyse(grid, s, linesInfo.lines, wind);
    last = { lat, lon, grid, lines: linesInfo.lines, linesInfo, wind, lamps, result, settings: s, half };
    busy(false);
    if (!result.ok) { toast(result.error); return; }
    draw(last); showSheet(last); updateCoordBar();
    if (wantsAutoRoof(last)) { const d = last; await attachRoofInfo(d, true); if (d === last && id === runId) { draw(last); showSheet(last); } }
    // précharge discrètement le module 3D pour qu'il s'ouvre vite
    (window.requestIdleCallback || setTimeout)(() => import('./view3d.js').catch(() => {}));
  } catch (e) {
    if (id !== runId) return;
    busy(false); showSheetError(e.message || String(e));
  }
}

/* ---------------- Dessin sur la carte ---------------- */
const COLORS = { favorable: '#2fbf6b', corde: '#f0a32b', defavorable: '#e5484d' };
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
    <g stroke="#0b3d91" stroke-width="2" fill="#4fa3ff"><path d="M-6,30 L-6,-8 L-16,-8 L0,-34 L16,-8 L6,-8 L6,30 Z"/></g></svg>
    <div style="position:absolute;top:66px;left:0;width:90px;text-align:center;font:600 13px system-ui;color:#fff;text-shadow:0 0 3px #000,0 0 3px #000">${Math.round(kt)} kt / ${String(Math.round(fromDeg)).padStart(3, '0')}°</div>`;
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
      { color: sec.clear ? '#2fbf6b' : '#e5484d', weight: sec.clear ? 5 : 4, opacity: 0.9 })
      .bindTooltip(`${azName(sec.az)} : ${sec.clear ? 'dégagé' : 'bloqué (' + sec.blockedBy + ')'}`).addTo(overlay);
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

/* ---------------- Panneau résultat ---------------- */
function showSheetPending(lat, lon) {
  $('sheet').hidden = false; document.body.classList.add('sheet-open');
  $('verdict').className = 'pending'; $('verdict').textContent = 'Analyse…';
  $('coordTxt').textContent = coords(lat, lon)[0];
  $('details').innerHTML = ''; $('open3d').disabled = true;
}
function showSheetError(msg) {
  $('verdict').className = 'defavorable'; $('verdict').textContent = 'Erreur';
  $('details').innerHTML = `<p>${esc(msg)}</p><p class="small">Vérifiez le réseau puis touchez à nouveau la carte.</p>`;
  $('sheet').classList.remove('collapsed');
}
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const LABELS = { favorable: 'FAVORABLE', corde: 'CORDE LISSE', defavorable: 'DÉFAVORABLE' };

function showSheet(d) {
  const { result: r, settings: s, grid, wind, linesInfo } = d;
  $('verdict').className = r.verdict; $('verdict').textContent = LABELS[r.verdict] + (r.roof ? ' (TOIT)' : '');
  $('open3d').disabled = false;
  const cls = (ok) => (ok ? 'ok' : 'bad');
  const rows = [];
  rows.push(['Dévers', `<span class="${cls(r.slope <= s.maxSlope)}">${r.slope.toFixed(1)}° / ${s.maxSlope}°</span>` + (r.slope > 1 ? ` <span class="small">pente vers ${azName(r.plane.downAz)}</span>` : '')]);
  rows.push(['Obstacles dans la zone', r.obstacleInZone ? `<span class="bad">${Math.round(r.obstacleArea)} m², max ${r.obstacleMax.toFixed(1)} m</span>` : '<span class="ok">aucun</span>']);
  rows.push(['Ligne électrique la plus proche', Number.isFinite(r.nearestLine) ? `<span class="${r.lineInZone ? 'bad' : r.lineNear.length ? 'warn' : 'ok'}">${Math.round(r.nearestLine)} m</span>` : '<span class="ok">aucune connue</span>']);
  if (r.roofInfo && (r.roof || r.roofInfo.building)) {
    const ri = r.roofInfo;
    if (!r.roof) rows.push(['<b>Toit sous le point</b>', '<span class="small">pour la corde lisse</span>']);
    rows.push(['Toit', `pente ${ri.slope.toFixed(1)}° (${ri.slope < 5 ? 'toit-terrasse' : 'toit en pente'})`]);
    rows.push(['Matériau (cadastre, IGN)', ri.material ? esc(ri.material) : '<span class="small">non renseigné</span>']);
    if (ri.height || ri.floors) rows.push(['Bâtiment', [ri.height ? `${Math.round(ri.height)} m` : '', ri.floors ? `${ri.floors} étages` : '', ri.usage ? esc(ri.usage) : ''].filter(Boolean).join(' · ')]);
  }
  rows.push(['Diamètre dégagé autour du point', `${r.freeDiameter >= r.R * 6 - 1 ? '> ' : '≈ '}${Math.round(r.freeDiameter)} m`]);
  rows.push(['Lignes trouvées (Ø ' + fmtDist(s.mapDiameter) + ')', String(d.lines.length)]);
  if (d.lamps) {
    const ls = d.lamps.list, near = ls.length ? Math.min(...ls.map((l) => Math.hypot(l.x, l.y))) : Infinity;
    const inZone = ls.filter((l) => Math.hypot(l.x, l.y) <= r.R);
    const src = `<br><span class="small">OSM ${d.lamps.ok ? '✓ ' + (d.lamps.osm ?? ls.length) : '✗' + (d.lamps.err ? ' (' + esc(d.lamps.err) + ')' : '')} · LiDAR ${d.lamps.lidar ?? 0} (mâts isolés, à confirmer)</span>`;
    rows.push(['Lampadaires (Ø ' + fmtDist(d.lamps.radius * 2) + ')', (ls.length ? `${ls.length} · le plus proche <span class="${inZone.length ? 'bad' : near < r.R + 15 ? 'warn' : 'ok'}">${Math.round(near)} m</span>` : '<span class="small">aucun repéré</span>') + src]);
    if (inZone.length && !r.warnings.some((w) => w.startsWith('Lampadaire'))) r.warnings.push(`Lampadaire dans la zone (${inZone.length}, hauteur ${inZone[0].known ? inZone[0].h + ' m' : '≈ 8 m supposée'}) : à vérifier`);
  }
  const clear = r.sectors.filter((x) => x.clear).map((x) => azName(x.az));
  rows.push(['Couloirs dégagés', clear.length ? (clear.length === 16 ? 'tous' : clear.join(' ')) : '<span class="bad">aucun</span>']);
  if (r.bestAxis) rows.push(['Axe conseillé', `cap ${String(Math.round(r.bestAxis.heading)).padStart(3, '0')}°` + (r.bestAxis.both ? '' : ' <span class="warn">(un seul côté)</span>')]);
  if (wind) rows.push(['Vent 0-100 m', `${String(Math.round(wind.fromDeg)).padStart(3, '0')}° / ${Math.round(wind.speedKt)} kt <span class="small">(${wind.levels.map((l) => `${l.h} m : ${Math.round(l.dir)}°/${Math.round(l.speed)}`).join(', ')})</span>`]);
  else rows.push(['Vent', '<span class="warn">indisponible</span>']);
  if (r.rope) rows.push(['Corde lisse', r.rope.feasible ? `<span class="ok">stationnaire ≈ ${r.rope.hover} m</span>` : `<span class="bad">il faudrait ≈ ${Math.ceil(r.rope.needHover)} m (max ${s.rope.maxHover} m)</span>`]);
  let html = '<table>' + rows.map(([a, b]) => `<tr><td>${a}</td><td>${b}</td></tr>`).join('') + '</table>';
  if (r.reasons.length) html += '<ul class="bad">' + r.reasons.map((x) => `<li>${esc(x)}</li>`).join('') + '</ul>';
  if (s.diameter / 2 + s.approachLength > grid.half) r.warnings.push(`Couloirs analysés seulement jusqu'à ${Math.round(grid.half - s.diameter / 2)} m (diamètre étudié ${s.window3d} m)`);
  if (r.warnings.length) html += '<ul class="warn">' + r.warnings.map((x) => `<li>${esc(x)}</li>`).join('') + '</ul>';
  const lf = linesInfo.status ? ' · Lignes : ' + linesInfo.status.map((x) => `${x.name} ${x.ok ? '✓ ' + x.n : '✗'}`).join(', ') : (linesInfo.failed ? ` · ${linesInfo.failed}/${linesInfo.total} source(s) de lignes injoignable(s)` : '');
  html += `<p class="small">Relief : ${esc(grid.source)}${lf} (hauteur des câbles non connue). Aide à la préparation seulement : la reconnaissance visuelle reste obligatoire.</p>`;
  $('details').innerHTML = html;
  const tg = document.createElement('button'); tg.id = 'roofToggle';
  tg.textContent = r.roof ? '⛰ Étudier au sol' : '🏢 Étudier sur le toit';
  tg.onclick = () => toggleRoof(!r.roof);
  $('details').prepend(tg);
  $('sheetBtns').hidden = false;
  if (search && search.results.length) {
    const bk = document.createElement('button'); bk.id = 'backToList'; bk.textContent = `☰ Retour aux ${search.results.length} propositions`;
    bk.onclick = showSearchList; $('details').prepend(bk);
  }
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
  const name = prompt('Nom de la DZ :', lastLabel || fmtDM(last.lat, last.lon)); if (!name) return;
  busy('Enregistrement…');
  let photo = null;
  try { // photo aérienne pour la 3D hors ligne (déjà en cache du navigateur la plupart du temps)
    if (!DEMO) { const { orthoUrl } = await import('./data.js'); const r = await fetch(orthoUrl(last.lat, last.lon, last.grid.half, Math.min(2048, Math.max(last.settings.quality.photo, Math.round(2 * last.grid.half))))); if (r.ok) photo = await r.blob(); }
  } catch { /* sans photo : la 3D reste utilisable */ }
  try {
    const g = last.grid;
    await saveDZ({ id: Date.now().toString(36), name: name.trim(), lat: last.lat, lon: last.lon, savedAt: Date.now(),
      verdict: last.result.verdict, profile: state.current, settings: last.settings,
      grid: { n: g.n, res: g.res, half: g.half, mnt: g.mnt, mnh: g.mnh, source: g.source },
      linesInfo: last.linesInfo, wind: last.wind, lamps: last.lamps || null, photo, demo: DEMO });
    toast('DZ enregistrée sur cet appareil (★ en haut pour la retrouver).');
  } catch (e) { toast('Enregistrement impossible : ' + e.message); }
  busy(false);
};
const VERDICT_COL = { favorable: '#2fbf6b', corde: '#f0a32b', defavorable: '#e5484d' };
async function fillSaved() {
  const ul = $('savedList'); ul.innerHTML = '';
  let list = []; try { list = await listDZ(); } catch { /* navigation privée */ }
  if (!list.length) { ul.innerHTML = '<li class="small">Aucune DZ enregistrée. Après une analyse, touchez « ★ Enregistrer ».</li>'; return; }
  for (const z of list) {
    const li = document.createElement('li');
    const when = new Date(z.savedAt).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
    li.innerHTML = `<span class="dot" style="background:${VERDICT_COL[z.verdict] || '#888'}"></span><span class="nm"><b>${esc(z.name)}</b><span class="small">${when} · ${esc(z.profile || '')}</span></span>`;
    const op = document.createElement('button'); op.type = 'button'; op.textContent = 'Ouvrir'; op.className = 'primary';
    op.onclick = () => { $('savedDlg').close(); openSaved(z.id); };
    const del = document.createElement('button'); del.type = 'button'; del.textContent = '🗑'; del.setAttribute('aria-label', 'Supprimer');
    del.onclick = async () => { if (confirm(`Supprimer « ${z.name} » ?`)) { await deleteDZ(z.id); fillSaved(); } };
    li.append(op, del); ul.appendChild(li);
  }
}
$('openSaved').onclick = () => { fillSaved(); $('savedDlg').showModal(); };
async function openSaved(id) {
  const z = await getDZ(id); if (!z) return toast('DZ introuvable.');
  ++runId; // annule une analyse en cours
  const g = { ...z.grid }; const s = z.settings;
  const result = analyse(g, s, z.linesInfo.lines, z.wind);
  last = { lat: z.lat, lon: z.lon, grid: g, lines: z.linesInfo.lines, linesInfo: z.linesInfo, wind: z.wind, lamps: z.lamps || null, result, settings: s, half: g.half,
    saved: z, photoUrl: z.photo ? URL.createObjectURL(z.photo) : null };
  lastLabel = z.name;
  map.setView([z.lat, z.lon], 17);
  showSheetPending(z.lat, z.lon); draw(last); showSheet(last); updateCoordBar();
  const age = Math.round((Date.now() - z.savedAt) / 60000);
  const banner = document.createElement('p'); banner.id = 'savedBanner';
  banner.innerHTML = `★ « ${esc(z.name)} » enregistrée il y a ${age < 60 ? age + ' min' : Math.round(age / 60) + ' h'} (profil ${esc(z.profile)}). Vent de ce moment-là. `;
  const upd = document.createElement('button'); upd.textContent = 'Mettre à jour'; upd.style.minHeight = '34px';
  upd.onclick = () => runAnalysis(z.lat, z.lon);
  banner.appendChild(upd); $('details').prepend(banner);
}

$('toggleDetails').onclick = () => $('sheet').classList.toggle('collapsed');
$('copyCoord') && ($('copyCoord').onclick = async () => {
  if (!last) return;
  const txt = fmtCoords(last.lat, last.lon, ['dm', 'dms', 'dec', 'mgrs']).join('\n');
  try { await navigator.clipboard.writeText(txt); toast('Position copiée'); } catch { toast(txt); }
});

/* ---------------- Vue 3D (chargée à la demande) ---------------- */
let view3d = null;
/* ---------------- Google 3D (option, chargée seulement à la demande) ---------------- */
let g3d = null;
if (/^AIza/.test(state.googleKey || '')) { state.googleKey = ''; saveState(state); } // ancienne clé Google payante : abandonnée
const G3D_CAP = 30; // ouvertures par jour : ~900/mois, sous les 1000 gratuites de Cesium ion (Community)
const g3dCount = () => { const t = new Date().toISOString().slice(0, 10); return state.g3d && state.g3d.day === t ? state.g3d.n : 0; };
$('google3d').onclick = async () => {
  if (!last) return;
  if (!state.googleKey) { toast('Ajoutez d\'abord votre jeton Cesium ion gratuit dans ⚙ (réglages).'); return; }
  const used = g3dCount();
  if (used >= G3D_CAP) { toast(`Limite du jour atteinte (${G3D_CAP} ouvertures) pour rester gratuit. Retour demain.`); return; }
  busy('Chargement Google 3D…');
  try {
    const mod = await import('./google3d.js');
    const t = new Date().toISOString().slice(0, 10); state.g3d = { day: t, n: used + 1 }; saveState(state);
    $('g3d').hidden = false;
    $('g3dInfo').innerHTML = `<b>DZ</b> ${coords(last.lat, last.lon).join(' · ')} · Google 3D ${used + 1}/${G3D_CAP} aujourd'hui`;
    try { g3d?.dispose(); } catch { /* rien */ }
    g3d = mod.createGoogleView($('g3dCanvas'), $('g3dAttr'), last, state.googleKey, (msg) => toast(msg), state.coordFormats);
  } catch (e) { toast('Google 3D impossible : ' + e.message); $('g3d').hidden = true; }
  busy(false);
};
$('g3dClose').onclick = () => { $('g3d').hidden = true; try { g3d?.dispose(); } catch { /* rien */ } g3d = null; };
$('open3d').onclick = async () => {
  if (!last || !last.result.ok) return;
  $('view3d').hidden = false;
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
    view3d = mod.createView($("v3dCanvas"), $("v3dLegend"), last, DEMO || !!(last.saved && last.saved.demo), state.coordFormats);
  } catch (e) { toast('3D impossible : ' + e.message); $('view3d').hidden = true; }
  busy(false);
};
$('close3d').onclick = () => { $('g3dClose').onclick(); $('view3d').hidden = true; try { view3d?.dispose(); } catch { /* rien */ } view3d = null; };

/* ---------------- Réglages ---------------- */
function fillSettings() {
  const sel = $('profileSel'); sel.innerHTML = '';
  for (const name of Object.keys(state.profiles)) { const o = new Option(name, name); o.selected = name === state.current; sel.add(o); }
  const s = currentSettings(state);
  $('fields').innerHTML = FIELDS.map((f) => `<label class="row">${f.label} <span><input type="number" data-k="${f.key}" min="${f.min}" max="${f.max}" step="${f.step}" value="${s[f.key]}"/> ${f.unit}</span></label>`).join('');
  $('qualitySel').innerHTML = Object.entries(QUALITY).map(([k, q]) => `<option value="${k}" ${k === s.qualityKey ? 'selected' : ''}>${q.label}</option>`).join('');
  $('fmtList').innerHTML = Object.entries(COORD_FORMATS).map(([k, f]) => `<label class="fmtchk"><input type="checkbox" data-fmt="${k}" ${state.coordFormats.includes(k) ? 'checked' : ''}/> ${f.label}</label>`).join('');
  $('corrOn').checked = !!s.requireCorridor;
  $('lampsOn').checked = !!state.lamps.on; $('lampDia').value = state.lamps.diameter;
  $('googleKey').value = state.googleKey || '';
  $('ropeOn').checked = s.rope.enabled; $('ropeMax').value = s.rope.maxHover; $('ropeMargin').value = s.rope.margin;
  $('delProfile').disabled = Object.keys(state.profiles).length < 2;
}
function readSettings() {
  const p = {};
  for (const inp of $('fields').querySelectorAll('input')) {
    const f = FIELDS.find((x) => x.key === inp.dataset.k); let v = parseFloat(inp.value);
    if (!Number.isFinite(v)) v = DEFAULT_PROFILES['Super Puma'][f.key];
    p[f.key] = Math.min(f.max, Math.max(f.min, v));
  }
  p.requireCorridor = $('corrOn').checked;
  p.rope = { enabled: $('ropeOn').checked, maxHover: Math.min(15, Math.max(0, +$('ropeMax').value || 0)), margin: Math.max(0, +$('ropeMargin').value || 0) };
  return p;
}
const updateTag = () => { const s = currentSettings(state); $('profileTag').textContent = `${state.current} · Ø ${s.diameter} m · dévers ${s.maxSlope}°${s.rope.enabled ? ` · corde lisse ≤ ${s.rope.maxHover} m` : ''}`; };
$('openSettings').onclick = () => { fillSettings(); $('settings').showModal(); };
$('profileSel').onchange = () => { state.current = $('profileSel').value; fillSettings(); };
$('saveAs').onclick = () => {
  const name = prompt('Nom du profil (ex. : EC145, Écureuil) :'); if (!name) return;
  state.profiles[name.trim()] = readSettings(); state.current = name.trim(); saveState(state); fillSettings();
};
$('delProfile').onclick = () => {
  if (Object.keys(state.profiles).length < 2) return;
  delete state.profiles[state.current]; state.current = Object.keys(state.profiles)[0]; saveState(state); fillSettings();
};
$('settings').addEventListener('close', () => {
  if ($('settings').returnValue !== 'ok') return;
  state.profiles[state.current] = readSettings(); state.quality = $('qualitySel').value;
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
  if (!t) { t = document.createElement('div'); t.id = 'toast'; Object.assign(t.style, { position: 'absolute', zIndex: 3000, left: '50%', top: '40%', transform: 'translateX(-50%)', background: '#000d', padding: '10px 14px', borderRadius: '10px', maxWidth: '90%' }); document.body.appendChild(t); }
  t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 4000);
}
if ('serviceWorker' in navigator && !import.meta.env.DEV) navigator.serviceWorker.register('./sw.js').catch(() => {});
/* ---------------- Street View : simple lien externe, rien n'est chargé dans l'app ---------------- */
$('streetView').onclick = () => {
  if (!last) return;
  // ouvre l'appli Google Maps (ou le site) sur la vue Street View la plus proche du point, si elle existe
  window.open(`https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${last.lat.toFixed(6)},${last.lon.toFixed(6)}`, '_blank', 'noopener');
};

$('earth3d').onclick = () => $('googleEarth').onclick();
$('googleEarth').onclick = () => {
  if (!last) return;
  // vue 3D Google Earth centrée sur le point : ~400 m de distance, inclinée à 45°
  window.open(`https://earth.google.com/web/search/${last.lat.toFixed(6)},+${last.lon.toFixed(6)}`, '_blank', 'noopener');
};

/* ---------------- Partage d'une DZ (lien + résumé texte) ---------------- */
const b64u = (o) => btoa(unescape(encodeURIComponent(JSON.stringify(o)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (t) => JSON.parse(decodeURIComponent(escape(atob(t.replace(/-/g, '+').replace(/_/g, '/')))));
$('shareDz').onclick = async () => {
  if (!last || !last.result.ok) return;
  const { result: r, settings: s, wind } = last;
  const name = lastLabel || 'DZ';
  const cfg = {}; for (const f of FIELDS) cfg[f.key] = s[f.key]; cfg.rope = s.rope; cfg.requireCorridor = !!s.requireCorridor; cfg.roof = !!s.roof;
  const url = `${location.origin}${location.pathname}?dz=${last.lat.toFixed(6)},${last.lon.toFixed(6)}&n=${encodeURIComponent(name)}&pn=${encodeURIComponent(state.current)}&c=${b64u(cfg)}`;
  const lines = [
    `🚁 ${name} : ${LABELS[r.verdict]}`,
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
$('searchBtn').onclick = () => {
  const s = currentSettings(state), sel = $('searchCenter'); sel.innerHTML = '';
  if (last) sel.add(new Option('Ma DZ' + (lastLabel ? ` (${lastLabel.slice(0, 36)})` : ' (point analysé)'), 'last'));
  sel.add(new Option('Centre de la carte (croix)', 'map'));
  $('searchRadius').value = String(state.searchRadius || 500);
  $('searchCount').value = String(state.searchCount || 5);
  $('searchProfile').textContent = `Profil ${state.current} : Ø ${s.diameter} m, dévers ≤ ${s.maxSlope}°` + (s.rope.enabled ? `, corde lisse ≤ ${s.rope.maxHover} m` : ', poser au sol uniquement') + (s.requireCorridor ? ', couloir d\'approche exigé' : '');
  $('searchDlg').showModal();
};
$('searchDlg').addEventListener('close', () => {
  if ($('searchDlg').returnValue !== 'ok') return;
  state.searchRadius = Math.min(3000, Math.max(100, Math.round(+$('searchRadius').value || 500))); state.searchCount = +$('searchCount').value; saveState(state);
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
  return { n, res: g.res, half, mnt, mnh, source: g.source };
}

async function runSearch(lat, lon, radius, count) {
  const id = ++searchId; ++runId;
  if (!DEMO && !inMetropole(lat, lon)) return toast('Seule la France métropolitaine est couverte (données IGN).');
  const s = currentSettings(state), R = s.diameter / 2;
  const half = radius + R + 10, res = Math.max(2, Math.ceil(2 * half / 1000 * 2) / 2);
  $('hint').hidden = true; overlay.clearLayers(); searchLayer.clearLayers(); last = null; updateCoordBar();
  L.circle([lat, lon], { radius, color: '#3b8eea', weight: 2, dashArray: '8 6', fill: false, interactive: false }).addTo(searchLayer);
  L.circleMarker([lat, lon], { radius: 5, color: '#fff', weight: 2, fillColor: '#3b8eea', fillOpacity: 1, interactive: false }).addTo(searchLayer);
  map.fitBounds(L.latLng(lat, lon).toBounds(radius * 2.2), { animate: false });
  const t0 = performance.now();
  try {
    let grid, lines = [], water = [], linesInfo = null, waterOk = true;
    busy(`Relief sur ${fmtDist(2 * radius)} (maille ${res} m)…`);
    if (DEMO) {
      const demo = await import('./demo.js'); const d = demo.demoData(half, res); grid = d.grid; lines = d.linesInfo.lines;
    } else {
      const pLines = loadLines(lat, lon, half).catch(() => ({ lines: [], failed: 3, total: 3 }));
      const pWater = loadWater(lat, lon, half).catch(() => { waterOk = false; return []; });
      grid = await loadGrid(lat, lon, half, res);
      busy('Lignes électriques et plans d\'eau…');
      [linesInfo, water] = await Promise.all([pLines, pWater]); lines = linesInfo.lines;
    }
    if (id !== searchId) return;
    busy('Recherche des zones dégagées…');
    await new Promise((r) => setTimeout(r, 30)); // laisse l'écran se mettre à jour
    const { findCandidates, VERDICT_RANK } = await import('./search.js');
    const { candidates, stats } = findCandidates(grid, s, lines, water, radius, count * 2 + 2);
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
      if (r.ok && r.verdict !== 'defavorable') results.push({ lat: cla, lon: clo, c, r });
    };
    for (let k = 0; k < candidates.length && results.length < count; k += 3) {
      await Promise.all(candidates.slice(k, k + 3).map(verify));
      if (id !== searchId) return;
    }
    results.sort((a, b) => VERDICT_RANK[a.r.verdict] - VERDICT_RANK[b.r.verdict] || b.c.score - a.c.score);
    results.splice(count);
    results.forEach((x, k) => { x.num = k + 1; });
    search = { lat, lon, radius, results, stats, grid, waterOk, linesInfo, secs: (performance.now() - t0) / 1000, settings: s };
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
  L.circle([lat, lon], { radius, color: '#3b8eea', weight: 2, dashArray: '8 6', fill: false, interactive: false }).addTo(searchLayer);
  L.circleMarker([lat, lon], { radius: 5, color: '#fff', weight: 2, fillColor: '#3b8eea', fillOpacity: 1, interactive: false }).addTo(searchLayer);
  for (const x of results) {
    const col = COLORS[x.r.verdict];
    L.circle([x.lat, x.lon], { radius: s.diameter / 2, color: col, weight: 2, fillColor: col, fillOpacity: 0.15, interactive: false }).addTo(searchLayer);
    L.marker([x.lat, x.lon], { icon: L.divIcon({ className: '', html: `<div class="dz-num" style="background:${col}">${x.num}</div>`, iconSize: [28, 28], iconAnchor: [14, 14] }) })
      .on('click', () => openResult(x)).addTo(searchLayer);
  }
}
function openResult(x) { lastLabel = `Proposition ${x.num}`; map.setView([x.lat, x.lon], 18); runAnalysis(x.lat, x.lon); }

function showSearchList() {
  if (!search) return;
  ++runId; overlay.clearLayers(); last = null; updateCoordBar(); drawSearch();
  const { results, radius, stats, settings: s } = search;
  $('sheet').hidden = false; $('sheet').classList.remove('collapsed'); document.body.classList.add('sheet-open');
  $('verdict').className = results.length ? 'favorable' : 'defavorable';
  $('verdict').textContent = results.length ? `${results.length} DZ PROPOSÉE${results.length > 1 ? 'S' : ''}` : 'AUCUNE DZ';
  $('coordTxt').textContent = `dans ${fmtDist(radius)} · ${state.current}`;
  $('sheetBtns').hidden = true;
  let html = '';
  if (results.length) {
    html += '<ul id="searchList">' + results.map((x) => {
      const r = x.r, az = String(Math.round(x.c.az)).padStart(3, '0');
      const bits = [`${fmtDist(x.c.dist)} au ${az}° (${azName(x.c.az)})`, `dévers ${r.slope.toFixed(1)}°`, `Ø dégagé ≈ ${Math.round(2 * x.c.freeR)} m`];
      if (Number.isFinite(r.nearestLine)) bits.push(`ligne à ${Math.round(r.nearestLine)} m`);
      if (r.verdict === 'corde') bits.push(`stationnaire ≈ ${r.rope.hover} m`);
      return `<li data-k="${x.num - 1}"><span class="num" style="background:${COLORS[r.verdict]}">${x.num}</span><span class="nm"><b>${LABELS[r.verdict]}</b> · ${bits.join(' · ')}</span><span>›</span></li>`;
    }).join('') + '</ul>';
  } else {
    html += `<p>Aucune zone de Ø ${s.diameter} m dégagée avec un dévers ≤ ${s.maxSlope}° dans ce rayon.</p><p class="small">Essayez un rayon plus grand${s.rope.enabled ? '' : ', l\'option corde lisse'} ou un profil avec une zone plus petite.</p>`;
  }
  const notes = [`Recherche en ${search.secs.toFixed(0)} s, relief maille ${stats.res} m (${esc(search.grid.source)}), vérification fine de chaque proposition.`];
  if (!search.waterOk) notes.push('Plans d\'eau IGN non chargés : vérifier qu\'aucune proposition n\'est sur l\'eau.');
  if (search.linesInfo && search.linesInfo.status) notes.push('Lignes : ' + search.linesInfo.status.map((x) => `${x.name} ${x.ok ? '✓ ' + x.n : '✗'}`).join(', ') + '.');
  if (!s.rope.enabled) notes.push('Poser au sol uniquement (corde lisse désactivée dans les réglages).');
  html += `<p class="small">${notes.join(' ')} Touchez une proposition pour l'analyse complète et la 3D. Reconnaissance visuelle obligatoire.</p>`;
  $('details').innerHTML = html;
  const clr = document.createElement('button'); clr.id = 'backToList'; clr.textContent = '✕ Effacer la recherche';
  clr.onclick = () => { search = null; searchLayer.clearLayers(); $('sheet').hidden = true; $('sheetBtns').hidden = false; document.body.classList.remove('sheet-open'); };
  $('details').append(clr);
  for (const li of $('details').querySelectorAll('#searchList li')) li.onclick = () => openResult(results[+li.dataset.k]);
  // cadrage : tout le rayon visible au-dessus du panneau (téléphone) ou à gauche (tablette)
  const wide = window.innerWidth >= 900, sh = $('sheet');
  map.fitBounds(L.latLng(search.lat, search.lon).toBounds(radius * 2.1), { paddingTopLeft: [0, 110], paddingBottomRight: wide ? [sh.offsetWidth + 20, 0] : [0, sh.offsetHeight], animate: false });
}
