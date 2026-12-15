import proj4 from 'proj4';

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

/** Format aéro : N48°51.40' E002°21.13' */
export function fmtDM(lat, lon) {
  const f = (v, pos, neg, w) => {
    const h = v >= 0 ? pos : neg; v = Math.abs(v);
    let d = Math.floor(v), m = (v - d) * 60;
    if (m >= 59.995) { d += 1; m = 0; }
    return `${h}${String(d).padStart(w, '0')}°${m.toFixed(2).padStart(5, '0')}'`;
  };
  return `${f(lat, 'N', 'S', 2)} ${f(lon, 'E', 'W', 3)}`;
}

export const AZ_NAMES = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
export const azName = (az) => AZ_NAMES[Math.round(((az % 360) + 360) % 360 / 22.5) % 16];
