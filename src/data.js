/** Accès aux données en ligne (toutes gratuites, sans clé). */
import { toL93, fromL93 } from './geo.js';

const GPF = 'https://data.geopf.fr';
const LAYERS = {
  lidarMNT: 'IGNF_LIDAR-HD_MNT_ELEVATION.ELEVATIONGRIDCOVERAGE.LAMB93',
  lidarMNH: 'IGNF_LIDAR-HD_MNH_ELEVATION.ELEVATIONGRIDCOVERAGE.LAMB93',
  lidarMNS: 'IGNF_LIDAR-HD_MNS_ELEVATION.ELEVATIONGRIDCOVERAGE.LAMB93',
  rgeMNT: 'ELEVATION.ELEVATIONGRIDCOVERAGE.HIGHRES',
  rgeMNS: 'ELEVATION.ELEVATIONGRIDCOVERAGE.HIGHRES.MNS',
};

async function fetchT(url, ms = 15000, opts = {}) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
  try { const r = await fetch(url, { ...opts, signal: ctl.signal }); if (!r.ok) throw new Error('HTTP ' + r.status); return r; }
  finally { clearTimeout(t); }
}

/* ---------------- Géocodage (IGN) ---------------- */
export async function geocode(q) {
  const r = await fetchT(`${GPF}/geocodage/search?q=${encodeURIComponent(q)}&limit=6`, 8000);
  const j = await r.json();
  return (j.features || []).map((f) => ({ label: f.properties.label, lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0] }));
}

/* ---------------- Relief (WMS-R, valeurs brutes BIL float32) ---------------- */
function bbox(x, y, half) { return [x - half, y - half, x + half, y + half]; }

async function getBil(layer, bb, n) {
  const url = `${GPF}/wms-r?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=${layer}&STYLES=&CRS=EPSG:2154`
    + `&BBOX=${bb.map((v) => v.toFixed(2)).join(',')}&WIDTH=${n}&HEIGHT=${n}&FORMAT=image/x-bil;bits=32`;
  let r;
  try { r = await fetchT(url, 20000); } catch (e) { if (/HTTP 4/.test(e.message)) throw e; r = await fetchT(url, 25000); } // 1 nouvel essai si réseau instable
  const buf = await r.arrayBuffer();
  if (buf.byteLength !== n * n * 4) throw new Error('réponse inattendue');
  const dv = new DataView(buf), out = new Float32Array(n * n);
  let valid = 0;
  for (let k = 0; k < n * n; k++) {
    const v = dv.getFloat32(k * 4, true);
    if (v < -1000 || v > 9000 || Number.isNaN(v)) out[k] = NaN; else { out[k] = v; valid++; }
  }
  if (valid < n * n * 0.5) throw new Error('hors couverture');
  return out;
}

/**
 * Grille de relief centrée sur (lat, lon). Essaie LiDAR HD (50 cm, rééchantillonné à `res`),
 * sinon RGE ALTI. Renvoie { n, res, half, mnt, mnh|null, source }.
 */
export async function loadGrid(lat, lon, half, res = 1) {
  const [x, y] = toL93(lat, lon), n = Math.round(2 * half / res), bb = bbox(x, y, half);
  const tryL = (k) => getBil(LAYERS[k], bb, n).catch(() => null);
  // LiDAR d'abord (sol + sursol en parallèle) ; RGE ALTI seulement si le LiDAR manque : moins de données à télécharger
  const [lMNT, lMNH] = await Promise.all([tryL('lidarMNT'), tryL('lidarMNH')]);
  const rMNT = lMNT ? null : await tryL('rgeMNT');
  let mnt = lMNT || rMNT, mnh = lMNH, source = lMNT ? 'LiDAR HD' : 'RGE ALTI';
  if (!mnt) throw new Error('Relief indisponible ici (hors France métropolitaine ou serveur IGN injoignable).');
  if (!mnh) {
    // MNH absent : on essaie MNS − MNT
    const mns = lMNT ? await tryL('lidarMNS') : await tryL('rgeMNS');
    if (mns) { mnh = new Float32Array(n * n); for (let k = 0; k < n * n; k++) mnh[k] = mns[k] - mnt[k]; source += lMNT ? '' : ' (sursol grossier)'; }
  }
  if (mnh) for (let k = 0; k < n * n; k++) if (!(mnh[k] > 0)) mnh[k] = 0; // NaN ou négatif -> 0
  return { n, res, half, mnt, mnh, source, centerL93: [x, y] };
}

/** URL d'une orthophoto (texture 3D) couvrant la fenêtre. */
export function orthoUrl(lat, lon, half, px = 768) {
  const [x, y] = toL93(lat, lon), bb = bbox(x, y, half);
  return `${GPF}/wms-r?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=ORTHOIMAGERY.ORTHOPHOTOS&STYLES=&CRS=EPSG:2154`
    + `&BBOX=${bb.map((v) => v.toFixed(2)).join(',')}&WIDTH=${px}&HEIGHT=${px}&FORMAT=image/jpeg`;
}

/* ---------------- Lignes électriques ---------------- */
// Projection en repère local (m) autour du point étudié, via Lambert-93.
function localizer(lat, lon) {
  const [x0, y0] = toL93(lat, lon);
  return ([lo, la]) => { const [x, y] = toL93(la, lo); return [x - x0, y - y0]; };
}
function geomToLines(geom, loc) {
  if (!geom) return [];
  if (geom.type === 'LineString') return [geom.coordinates.map(loc)];
  if (geom.type === 'MultiLineString') return geom.coordinates.map((c) => c.map(loc));
  if (geom.type === 'Point') return [[loc(geom.coordinates)]];
  return [];
}
async function ods(base, dataset, lat, lon, radius, kind, src) {
  const dLat = radius / 111320, dLon = radius / (111320 * Math.cos(lat * Math.PI / 180));
  const poly = `POLYGON((${lon - dLon} ${lat - dLat}, ${lon + dLon} ${lat - dLat}, ${lon + dLon} ${lat + dLat}, ${lon - dLon} ${lat + dLat}, ${lon - dLon} ${lat - dLat}))`;
  const wheres = [`intersects(geo_shape, geom'${poly}')`, `within_distance(geo_point_2d, geom'POINT(${lon} ${lat})', ${Math.round(radius * 1.5)}m)`];
  let j, err;
  for (const where of wheres) {
    try {
      const url = `${base}/api/explore/v2.1/catalog/datasets/${dataset}/records?limit=100&select=geo_shape&where=${encodeURIComponent(where)}`;
      j = await (await fetchT(url, 10000)).json();
      // au-delà de 100 tronçons (ville, 1 km) : 2 pages de plus maximum
      for (let off = 100; off < Math.min(j.total_count || 0, 300); off += 100) {
        const more = await (await fetchT(url + `&offset=${off}`, 10000)).json();
        j.results = j.results.concat(more.results || []);
      }
      break;
    } catch (e) { err = e; }
  }
  if (!j) throw err;
  const loc = localizer(lat, lon);
  return (j.results || []).flatMap((rec) => geomToLines(rec.geo_shape && (rec.geo_shape.geometry || rec.geo_shape), loc).map((pts) => ({ pts, kind, src })));
}
/** Enedis a quitté Opendatasoft (data.enedis.fr redirige) pour Data Fair (opendata.enedis.fr). */
async function enedis(dataset, lat, lon, radius, kind) {
  const dLat = radius / 111320, dLon = radius / (111320 * Math.cos(lat * Math.PI / 180));
  const bbox = [lon - dLon, lat - dLat, lon + dLon, lat + dLat].map((v) => v.toFixed(5)).join(',');
  const url = `https://opendata.enedis.fr/data-fair/api/v1/datasets/${dataset}/lines?bbox=${bbox}&size=2000&format=geojson&select=_id`;
  const j = await (await fetchT(url, 15000)).json(); const loc = localizer(lat, lon);
  return (j.features || []).flatMap((f) => geomToLines(f.geometry, loc).map((pts) => ({ pts, kind, src: 'Enedis' })));
}
async function overpass(lat, lon, radius) {
  const q = `[out:json][timeout:10];(way(around:${Math.round(radius)},${lat},${lon})[power~"^(line|minor_line|cable)$"];);out geom;`;
  let j;
  for (const host of ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter']) {
    try { j = await (await fetchT(`${host}?data=${encodeURIComponent(q)}`, 20000)).json(); break; } catch (e) { if (host.includes('kumi')) throw e; }
  } const loc = localizer(lat, lon);
  return (j.elements || []).filter((e) => e.geometry && !(e.tags && e.tags.location === 'underground'))
    .map((e) => {
      const v = +(e.tags && e.tags.voltage || '').split(';')[0];
      const kind = v >= 50000 ? 'HTB' : v >= 1000 ? 'HTA' : (e.tags.power === 'minor_line' ? 'BT' : (v ? 'BT' : '?'));
      return { pts: e.geometry.map((p) => loc([p.lon, p.lat])), kind, src: 'OSM' };
    });
}
/** Toutes les lignes aériennes connues dans le rayon. Chaque source peut échouer sans bloquer. */
export async function loadLines(lat, lon, radius) {
  const names = ['Enedis BT', 'Enedis HTA', 'RTE', 'OpenStreetMap'];
  const jobs = [
    enedis('reseau-bt', lat, lon, radius, 'BT'),
    enedis('reseau-hta', lat, lon, radius, 'HTA'),
    ods('https://odre.opendatasoft.com', 'lignes-aeriennes-rte-nv', lat, lon, radius, 'HTB', 'RTE'),
    overpass(lat, lon, radius),
  ];
  const out = await Promise.allSettled(jobs);
  const status = out.map((o, k) => ({ name: names[k], ok: o.status === 'fulfilled', n: o.status === 'fulfilled' ? o.value.length : 0 }));
  const lines = out.flatMap((o) => (o.status === 'fulfilled' ? o.value : []));
  const failed = out.filter((o) => o.status === 'rejected').length;
  // OSM duplique souvent Enedis/RTE : on garde OSM seulement s'il n'y a rien d'officiel à < 5 m
  const official = lines.filter((l) => l.src !== 'OSM');
  const near = (a, b) => a.pts.some(([x, y]) => b.pts.some(([u, v]) => Math.hypot(x - u, y - v) < 8));
  const merged = official.concat(lines.filter((l) => l.src === 'OSM' && !official.some((o) => near(l, o))));
  return { lines: merged, failed, total: jobs.length, status };
}

/* ---------------- Vent (Open-Meteo, modèle Météo-France) ---------------- */
const LEVELS = [10, 20, 50, 100];
export async function loadWind(lat, lon) {
  const vars = LEVELS.flatMap((h) => [`wind_speed_${h}m`, `wind_direction_${h}m`]).join(',');
  const q = `latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}&hourly=${vars}&wind_speed_unit=kn&timezone=auto&forecast_days=2`;
  let j;
  try { j = await (await fetchT(`https://api.open-meteo.com/v1/meteofrance?${q}`, 8000)).json(); if (!j.hourly) throw 0; }
  catch { j = await (await fetchT(`https://api.open-meteo.com/v1/forecast?${q}`, 8000)).json(); }
  const h = j.hourly, now = Date.now();
  // heure la plus proche (les heures sont locales, décalage fourni)
  let idx = 0, best = Infinity;
  h.time.forEach((t, k) => { const d = Math.abs(Date.parse(t + 'Z') - j.utc_offset_seconds * 1000 - now); if (d < best) { best = d; idx = k; } });
  const levels = LEVELS.map((m) => ({ h: m, speed: h[`wind_speed_${m}m`]?.[idx], dir: h[`wind_direction_${m}m`]?.[idx] }))
    .filter((l) => l.speed != null && l.dir != null);
  if (!levels.length) throw new Error('vent indisponible');
  // moyenne vectorielle 0-100 m
  let u = 0, v = 0;
  for (const l of levels) { const r = l.dir * Math.PI / 180; u += l.speed * Math.sin(r); v += l.speed * Math.cos(r); }
  u /= levels.length; v /= levels.length;
  return { fromDeg: (Math.atan2(u, v) * 180 / Math.PI + 360) % 360, speedKt: Math.hypot(u, v), levels, time: h.time[idx] };
}

export { fromL93 };
