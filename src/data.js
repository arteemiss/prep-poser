/** Accès aux données en ligne (toutes gratuites, sans clé). */
import { toL93, fromL93 } from './geo.js';
import { obstacleQuality } from './relief.js';
import { lineAlts, mergeLines } from './lineheight.js';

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
 * sinon RGE ALTI. Renvoie { n, res, half, mnt, mnh|null, source, obst } (obst : fiabilité des hauteurs d'obstacles, voir relief.js).
 */
export async function loadGrid(lat, lon, half, res = 1) {
  const [x, y] = toL93(lat, lon), n = Math.round(2 * half / res), bb = bbox(x, y, half);
  let down = false; // LiDAR manquant parce que le serveur ne répond pas (et non faute de couverture)
  const tryL = (k) => getBil(LAYERS[k], bb, n).catch((e) => { if (k.startsWith('lidar') && e.message !== 'hors couverture') down = true; return null; });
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
  const obst = obstacleQuality(!!(lMNH || lMNT), mnh, down); // avant de remplacer les trous par 0
  if (mnh) for (let k = 0; k < n * n; k++) if (!(mnh[k] > 0)) mnh[k] = 0; // NaN ou négatif -> 0
  return { n, res, half, mnt, mnh, source, obst, centerL93: [x, y] };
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
  const wheres = [`intersects(geo_shape, geom'${poly}')`, `within_distance(geo_point_2d, geom'POINT(${lon} ${lat})', ${Math.round(radius * 3)}m)`, `in_bbox(geo_point_2d, ${lat - 3 * dLat}, ${lon - 3 * dLon}, ${lat + 3 * dLat}, ${lon + 3 * dLon})`];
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
/**
 * Lignes aériennes basse (BT) et moyenne tension (HTA), mêmes données chez deux fournisseurs (service Data Fair) :
 * Agence ORE d'abord (Enedis et régies locales), Enedis seul en secours. Une réponse tronquée compte comme un échec.
 */
const DISTRIB = {
  BT: [['opendata.agenceore.fr', 'reseau-aerien-basse-tension-bt', 'nom_grd'], ['opendata.enedis.fr', 'reseau-bt']],
  HTA: [['opendata.agenceore.fr', 'reseau-aerien-moyenne-tension-hta', 'nom_grd'], ['opendata.enedis.fr', 'reseau-hta']],
};
async function distrib(kind, lat, lon, radius) {
  const dLat = radius / 111320, dLon = radius / (111320 * Math.cos(lat * Math.PI / 180)), loc = localizer(lat, lon);
  const bbox = [lon - dLon, lat - dLat, lon + dLon, lat + dLat].map((v) => v.toFixed(5)).join(',');
  let err;
  for (const [host, set, owner] of DISTRIB[kind]) {
    try {
      const j = await (await fetchT(`https://${host}/data-fair/api/v1/datasets/${set}/lines?bbox=${bbox}&size=10000&format=geojson&select=_id${owner ? ',' + owner : ''}`, 12000)).json();
      if (!Array.isArray(j.features) || j.total > j.features.length) throw new Error('réponse incomplète');
      return j.features.flatMap((f) => geomToLines(f.geometry, loc).map((pts) => ({ pts, kind, src: String((owner && f.properties?.[owner]) || 'Enedis').replace(/[<>&"]/g, '') })));
    } catch (e) { err = e; }
  }
  throw err;
}
/** IGN BD TOPO (lignes électriques HTB/HTA cartographiées par l'IGN) : même serveur que le relief, donc fiable. */
async function bdtopo(lat, lon, radius) {
  const [x0, y0] = toL93(lat, lon);
  const bb = [x0 - radius, y0 - radius, x0 + radius, y0 + radius].map((v) => v.toFixed(1)).join(',');
  const url = `${GPF}/wfs/ows?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature&TYPENAMES=BDTOPO_V3:ligne_electrique`
    + `&SRSNAME=EPSG:2154&BBOX=${bb},urn:ogc:def:crs:EPSG::2154&OUTPUTFORMAT=application/json&COUNT=500`;
  const j = await (await fetchT(url, 15000)).json();
  const toLoc = ([x, y]) => [x - x0, y - y0];
  return (j.features || []).filter((f) => !/souterrain/i.test(JSON.stringify(f.properties || {}))).flatMap((f) => {
    const v = String((f.properties && (f.properties.voltage || f.properties.tension)) || '');
    const kind = /(400|225|150|90|63)/.test(v) ? 'HTB' : (v ? 'HTA' : 'HTB');
    const gm = f.geometry; if (!gm) return [];
    const parts = gm.type === 'LineString' ? [gm.coordinates] : gm.type === 'MultiLineString' ? gm.coordinates : [];
    return parts.map((c) => ({ pts: c.map(toLoc), alt: lineAlts(c), kind, src: 'IGN' })) // alt : altitude du câble aux pylônes;
  });
}
async function overpass(lat, lon, radius) {
  const q = `[out:json][timeout:10];(way(around:${Math.round(radius)},${lat},${lon})[power~"^(line|minor_line|cable)$"];);out geom;`;
  let j;
  const hosts = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
  let err;
  for (const host of hosts) {
    try {
      j = await (await fetchT(host, 15000, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } })).json();
      break;
    } catch (e) { err = e; }
  }
  if (!j) throw err; const loc = localizer(lat, lon);
  return (j.elements || []).filter((e) => e.geometry && !(e.tags && e.tags.location === 'underground'))
    .map((e) => {
      const v = +(e.tags && e.tags.voltage || '').split(';')[0];
      const kind = v >= 50000 ? 'HTB' : v >= 1000 ? 'HTA' : (e.tags.power === 'minor_line' ? 'BT' : (v ? 'BT' : '?'));
      return { pts: e.geometry.map((p) => loc([p.lon, p.lat])), kind, src: 'OSM' };
    });
}
/**
 * Lampadaires (option) : OpenStreetMap highway=street_lamp autour du point. Pas de base nationale :
 * bien rempli dans certaines villes, rare à la campagne. Hauteur = étiquette « height » si présente, sinon 8 m supposés.
 */
export async function loadLamps(lat, lon, radius) {
  const q = `[out:json][timeout:10];node(around:${Math.round(radius)},${lat},${lon})[highway=street_lamp];out;`;
  // requête GET simple (pas de pré-vérification CORS), plusieurs serveurs miroirs
  const hosts = ['https://overpass-api.de/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];
  let j, err;
  for (const host of hosts) {
    try {
      const r = await fetchT(host + '?data=' + encodeURIComponent(q), 5000);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      j = await r.json(); break;
    } catch (e) { err = e; }
  }
  if (!j) throw err || new Error('OSM injoignable');
  const loc = localizer(lat, lon);
  return (j.elements || []).filter((e) => e.type === 'node').map((e) => {
    const h = parseFloat(String(e.tags?.height || '').replace(',', '.'));
    const [x, y] = loc([e.lon, e.lat]);
    return { x, y, h: h > 1 && h < 40 ? h : 8, known: h > 1 && h < 40 };
  });
}
/** Toutes les lignes aériennes connues dans le rayon. Chaque source peut échouer sans bloquer. */
/**
 * Cache des lignes (30 min) : on télécharge un peu plus large (+250 m) ; un nouveau point proche
 * réutilise ce qui est déjà là, sans réseau. Les tracés sont recentrés sur le nouveau point.
 */
let linesCache = null;
export async function loadLines(lat, lon, radius) {
  const [px, py] = toL93(lat, lon);
  const c = linesCache;
  if (c && Date.now() - c.t < 30 * 60e3) {
    const dx = c.x0 - px, dy = c.y0 - py;
    if (Math.hypot(dx, dy) + radius <= c.radius) {
      const res = await c.p;
      return { ...res, cached: true, lines: res.lines.map((l) => ({ ...l, pts: l.pts.map(([x, y]) => [x + dx, y + dy]) })) };
    }
  }
  const R = radius + 250;
  const p = loadLinesNet(lat, lon, R);
  linesCache = { x0: px, y0: py, radius: R, t: Date.now(), p };
  p.then((r) => { if (r.failed && linesCache && linesCache.p === p) linesCache = null; }, () => { if (linesCache && linesCache.p === p) linesCache = null; });
  return p;
}
async function loadLinesNet(lat, lon, radius) {
  // RTE (ODRE) et OpenStreetMap ne répondent pas depuis la tablette (15/12) : retirés pour ne pas ralentir.
  // La haute tension vient de la BD TOPO IGN.
  const names = ['BT', 'HTA', 'HTB IGN'];
  const jobs = [
    distrib('BT', lat, lon, radius),
    distrib('HTA', lat, lon, radius),
    bdtopo(lat, lon, radius),
  ];
  const out = await Promise.allSettled(jobs);
  const status = out.map((o, k) => ({ name: names[k], ok: o.status === 'fulfilled', n: o.status === 'fulfilled' ? o.value.length : 0 }));
  const lines = out.flatMap((o) => (o.status === 'fulfilled' ? o.value : []));
  const failed = out.filter((o) => o.status === 'rejected').length;
  return { lines: mergeLines(lines), failed, total: jobs.length, status };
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

/** Bâtiment IGN sous le point (emprise locale + attributs). null si aucun. */
export async function loadBuildingAt(lat, lon) {
  const [x0, y0] = toL93(lat, lon);
  const bb = [x0 - 1, y0 - 1, x0 + 1, y0 + 1].map((v) => v.toFixed(1)).join(',');
  const url = `${GPF}/wfs/ows?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature&TYPENAMES=BDTOPO_V3:batiment`
    + `&SRSNAME=EPSG:2154&BBOX=${bb},urn:ogc:def:crs:EPSG::2154&OUTPUTFORMAT=application/json&COUNT=5`;
  const j = await (await fetchT(url, 10000)).json();
  const f = (j.features || [])[0]; if (!f) return null;
  const gm = f.geometry, poly = gm.type === 'Polygon' ? gm.coordinates : gm.coordinates[0];
  return { ring: poly[0].map(([x, y]) => [x - x0, y - y0]), props: f.properties || {} };
}

/** Contours des bâtiments IGN de la fenêtre, en repère local : [[contour, cours intérieures…], …]. */
export async function loadBuildings(lat, lon, half) {
  const [x0, y0] = toL93(lat, lon), bb = bbox(x0, y0, half).map((v) => v.toFixed(1)).join(',');
  const url = `${GPF}/wfs/ows?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature&TYPENAMES=BDTOPO_V3:batiment&PROPERTYNAME=geometrie`
    + `&SRSNAME=EPSG:2154&BBOX=${bb},urn:ogc:def:crs:EPSG::2154&OUTPUTFORMAT=application/json&COUNT=2000`;
  const j = await (await fetchT(url, 12000)).json();
  return (j.features || []).flatMap(({ geometry: gm }) => (!gm ? [] : gm.type === 'Polygon' ? [gm.coordinates] : gm.type === 'MultiPolygon' ? gm.coordinates : []))
    .map((rings) => rings.map((r) => r.slice(0, -1).map(([x, y]) => [x - x0, y - y0])).filter((r) => r.length > 2)).filter((rings) => rings.length);
}

/** Surfaces d'eau IGN (BD TOPO) dans la fenêtre, en repère local : le LiDAR rend un lac parfaitement plat. */
export async function loadWater(lat, lon, half) {
  const [x0, y0] = toL93(lat, lon);
  const bb = [x0 - half, y0 - half, x0 + half, y0 + half].map((v) => v.toFixed(1)).join(',');
  const url = `${GPF}/wfs/ows?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature&TYPENAMES=BDTOPO_V3:surface_hydrographique`
    + `&SRSNAME=EPSG:2154&BBOX=${bb},urn:ogc:def:crs:EPSG::2154&OUTPUTFORMAT=application/json&COUNT=1000`;
  const j = await (await fetchT(url, 15000)).json();
  const rings = [];
  for (const f of j.features || []) {
    const gm = f.geometry; if (!gm) continue;
    const polys = gm.type === 'Polygon' ? [gm.coordinates] : gm.type === 'MultiPolygon' ? gm.coordinates : [];
    for (const p of polys) rings.push(p[0].map(([x, y]) => [x - x0, y - y0]));
  }
  return rings;
}

/**
 * Gros axes (option de recherche) : autoroutes et routes à 2 chaussées, voies ferrées (BD TOPO).
 * Renvoie des bandes interdites [{pts, w, kind}] en repère local, w = demi-largeur + marge (m).
 */
export async function loadBands(lat, lon, half, { roads = true, rails = true } = {}) {
  const [x0, y0] = toL93(lat, lon);
  const bb = [x0 - half, y0 - half, x0 + half, y0 + half].map((v) => v.toFixed(1));
  const toLoc = ([x, y]) => [x - x0, y - y0];
  const get = async (type, cql, keep) => {
    const base = `${GPF}/wfs/ows?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature&TYPENAMES=${type}&SRSNAME=EPSG:2154&OUTPUTFORMAT=application/json`;
    let j;
    // filtre côté serveur (léger) ; à défaut, emprise seule et tri ici
    try { j = await (await fetchT(`${base}&COUNT=3000&CQL_FILTER=${encodeURIComponent(`${cql} AND BBOX(geometrie,${bb.join(',')},'EPSG:2154')`)}`, 15000)).json(); if (!j.features) throw 0; }
    catch { j = await (await fetchT(`${base}&COUNT=5000&BBOX=${bb.join(',')},urn:ogc:def:crs:EPSG::2154`, 20000)).json(); }
    return (j.features || []).filter((f) => keep(f.properties || {}));
  };
  const lines = (f) => { const gm = f.geometry; if (!gm) return []; return (gm.type === 'LineString' ? [gm.coordinates] : gm.type === 'MultiLineString' ? gm.coordinates : []).map((c) => c.map(toLoc)); };
  const jobs = [];
  if (roads) jobs.push(get('BDTOPO_V3:troncon_de_route', "nature IN ('Type autoroutier','Route à 2 chaussées','Bretelle')",
    (p) => /autoroutier|2 chauss|bretelle/i.test(p.nature || '') && !/souterrain|tunnel/i.test(String(p.position_par_rapport_au_sol || '')) && String(p.position_par_rapport_au_sol ?? '0') !== '-1')
    .then((fs) => fs.flatMap((f) => lines(f).map((pts) => ({ pts, kind: 'route', w: Math.max(4, (+f.properties.largeur_de_chaussee || 8) / 2) + 4 })))));
  if (rails) jobs.push(get('BDTOPO_V3:troncon_de_voie_ferree', "position_par_rapport_au_sol <> '-1'",
    (p) => String(p.position_par_rapport_au_sol ?? '0') !== '-1')
    .then((fs) => fs.flatMap((f) => lines(f).map((pts) => ({ pts, kind: 'rail', w: 8 * Math.max(1, +f.properties.nombre_de_voies || 1) / 2 + 4 })))));
  const out = await Promise.allSettled(jobs);
  return { bands: out.flatMap((o) => (o.status === 'fulfilled' ? o.value : [])), failed: out.filter((o) => o.status === 'rejected').length };
}
