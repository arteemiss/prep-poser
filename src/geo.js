import proj4 from 'proj4';
import * as mgrsNs from 'mgrs';
const mgrs = mgrsNs.toPoint ? mgrsNs : mgrsNs.default; // ESM (navigateur) ou CommonJS (tests node)

proj4.defs('EPSG:2154',
  '+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs');

const L93 = proj4('EPSG:4326', 'EPSG:2154');

export const toL93 = (lat, lon) => L93.forward([lon, lat]);           // -> [x, y]
export const fromL93 = (x, y) => { const [lon, lat] = L93.inverse([x, y]); return [lat, lon]; };

/** Lambert-93 est valide pour la métropole + Corse. */
export const inMetropole = (lat, lon) => lat > 41 && lat < 51.5 && lon > -5.5 && lon < 10;

/**
 * Lit une saisie de coordonnée. Formats acceptés :
 *  48.8566, 2.3522 | 48,8566 2,3522 (virgules décimales)
 *  48°51'24"N 2°21'08"E | N48°51.40' E002°21.13' | N 48 51.4 E 2 21.13
 * Renvoie [lat, lon] ou null si ce n'est pas une coordonnée.
 */
export function parseCoord(input) {
  // MGRS : 31U DQ 52482 11717 / 31UDQ5248211717
  const mg = input.trim().toUpperCase().replace(/\s+/g, '');
  if (/^\d{1,2}[C-HJ-NP-X][A-HJ-NP-Z]{2}(\d{2}){1,5}$/.test(mg)) {
    try { const [lo, la] = mgrs.toPoint(mg); return check(la, lo); } catch { /* pas du MGRS */ }
  }
  let s = input.trim().toUpperCase().replace(/[″”]/g, '"').replace(/[′’]/g, "'");
  // décimal simple "lat, lon" (point décimal) ou "lat lon"
  let m = s.match(/^([+-]?\d{1,2}(?:\.\d+)?)\s*[,; ]\s*([+-]?\d{1,3}(?:\.\d+)?)$/);
  if (m) return check(+m[1], +m[2]);
  // décimal à virgule "48,85 2,35" ou "48,85; 2,35"
  m = s.match(/^([+-]?\d{1,2},\d+)\s*[; ]\s*([+-]?\d{1,3},\d+)$/);
  if (m) return check(+m[1].replace(',', '.'), +m[2].replace(',', '.'));
  // formes sexagésimales avec hémisphères : on découpe en jetons (lettres N/S/E/W/O, nombres)
  const toks = s.replace(/(\d),(\d)/g, '$1.$2').match(/[NSEWO]|\d+(?:\.\d+)?/g);
  if (!toks || /[A-DF-MPQRT-VX-Z]{2,}/.test(s.replace(/[NSEWO]/g, ''))) return null;
  const groups = []; let cur = null;
  for (const t of toks) {
    if (/[NSEWO]/.test(t)) {
      if (cur && cur.nums.length && !cur.hemi) { cur.hemi = t; cur = null; }
      else { cur = { hemi: t, nums: [] }; groups.push(cur); }
    } else {
      if (!cur) { cur = { hemi: null, nums: [] }; groups.push(cur); }
      if (cur.nums.length >= 3) return null;
      cur.nums.push(+t);
    }
  }
  if (groups.length !== 2 || groups.some(g => !g.hemi || !g.nums.length)) return null;
  const val = (g) => { const [d, m = 0, sec = 0] = g.nums; const v = d + m / 60 + sec / 3600; return 'SWO'.includes(g.hemi) ? -v : v; };
  let [a, b] = groups;
  if ('EWO'.includes(a.hemi)) [a, b] = [b, a];
  if (!'NS'.includes(a.hemi) || !'EWO'.includes(b.hemi)) return null;
  return check(val(a), val(b));
}
function check(lat, lon) {
  if (!isFinite(lat) || !isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return [lat, lon];
}

const hemi = (v, pos, neg) => (v >= 0 ? pos : neg);
function dm(v, pos, neg, w, dec) {
  const h = hemi(v, pos, neg); v = Math.abs(v);
  let d = Math.floor(v), m = +((v - d) * 60).toFixed(dec);
  if (m >= 60) { d += 1; m = 0; }
  return `${h}${String(d).padStart(w, '0')}°${m.toFixed(dec).padStart(3 + dec, '0')}'`;
}
function dms(v, pos, neg, w) {
  const h = hemi(v, pos, neg); v = Math.abs(v);
  let d = Math.floor(v), mf = (v - d) * 60, m = Math.floor(mf), sec = +((mf - m) * 60).toFixed(1);
  if (sec >= 60) { sec = 0; m += 1; } if (m >= 60) { m = 0; d += 1; }
  return `${h}${String(d).padStart(w, '0')}°${String(m).padStart(2, '0')}'${sec.toFixed(1).padStart(4, '0')}"`;
}

/** Formats de coordonnées proposés (réglage). */
export const COORD_FORMATS = {
  dm: { label: "Degrés minutes millièmes (N48°51.396')", fmt: (la, lo) => `${dm(la, 'N', 'S', 2, 3)} ${dm(lo, 'E', 'W', 3, 3)}` },
  dms: { label: 'Degrés minutes secondes', fmt: (la, lo) => `${dms(la, 'N', 'S', 2)} ${dms(lo, 'E', 'W', 3)}` },
  dec: { label: 'Degrés décimaux (type Maps)', fmt: (la, lo) => `${la.toFixed(5)}, ${lo.toFixed(5)}` },
  mgrs: { label: 'MGRS', fmt: (la, lo) => { try { return mgrs.forward([lo, la], 5).replace(/^(\d+[A-Z])([A-Z]{2})(\d{5})(\d{5})$/, '$1 $2 $3 $4'); } catch { return '—'; } } },
};
export const fmtCoords = (lat, lon, formats) => (formats && formats.length ? formats : ['dm']).filter((f) => COORD_FORMATS[f]).map((f) => COORD_FORMATS[f].fmt(lat, lon));

/** Format aéro court : N48°51.40' E002°21.13' (2 décimales, utilisé dans les tests et noms par défaut) */
export function fmtDM(lat, lon) { return `${dm(lat, 'N', 'S', 2, 2)} ${dm(lon, 'E', 'W', 3, 2)}`; }

export const AZ_NAMES = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
export const azName = (az) => AZ_NAMES[Math.round(((az % 360) + 360) % 360 / 22.5) % 16];
