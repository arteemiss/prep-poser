/**
 * Surface de la vue 3D « nette » (calcul pur, testé dans test/mesh3d.test.mjs) : arbres adoucis, bâtiments à arêtes franches,
 * sol à 50 cm sur la DZ. Ne sert qu'à dessiner : verdict, obstacles et mesures lisent toujours la grille brute.
 * Repère : x est, y nord, cellule (i, j) centrée en -half + (j + 0.5) res, half - (i + 0.5) res.
 */
const cell = (g, x, y) => [Math.floor((g.half - y) / g.res), Math.floor((x + g.half) / g.res)];

/** Valeur interpolée d'un champ (Float32Array n × n) au point (x, y), bords prolongés. */
export function bilinear(g, f, x, y) {
  const u = Math.min(g.n - 1, Math.max(0, (x + g.half) / g.res - 0.5)), v = Math.min(g.n - 1, Math.max(0, (g.half - y) / g.res - 0.5));
  const j = Math.min(g.n - 2, Math.floor(u)), i = Math.min(g.n - 2, Math.floor(v)), a = u - j, b = v - i, k = i * g.n + j;
  return (f[k] * (1 - a) + f[k + 1] * a) * (1 - b) + (f[k + g.n] * (1 - a) + f[k + g.n + 1] * a) * b;
}

/** Plus grande hauteur brute à moins de r m : la mesure au toucher ne doit pas perdre un obstacle adouci au dessin. */
export function rawMaxNear(g, x, y, r) {
  if (!g.mnh) return 0;
  const [ci, cj] = cell(g, x, y), w = Math.ceil(r / g.res); let m = 0;
  for (let i = Math.max(0, ci - w); i <= Math.min(g.n - 1, ci + w); i++) for (let j = Math.max(0, cj - w); j <= Math.min(g.n - 1, cj + w); j++) {
    if (Math.hypot(i - ci, j - cj) * g.res <= r && g.mnh[i * g.n + j] > m) m = g.mnh[i * g.n + j];
  }
  return m;
}

function sweep(src, n, r, pick) { // filtre max ou min, carré de rayon r, lignes puis colonnes
  const a = new Float32Array(n * n), b = new Float32Array(n * n);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { let v = src[i * n + j]; for (let q = Math.max(0, j - r); q <= Math.min(n - 1, j + r); q++) v = pick(v, src[i * n + q]); a[i * n + j] = v; }
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { let v = a[i * n + j]; for (let q = Math.max(0, i - r); q <= Math.min(n - 1, i + r); q++) v = pick(v, a[q * n + j]); b[i * n + j] = v; }
  return b;
}
const TREE = 2.5; // en dessous : herbe, muret, véhicule, jamais modifié

/**
 * Hauteurs dessinées : les creux entre les cimes sont comblés puis le dessus du feuillage est adouci.
 * mnh : hauteurs de départ, bâtiments déjà retirés (sinon les ruelles et les cours seraient comblées).
 * Les bords (lisière, mât, arbre isolé étroit) gardent au moins leur hauteur.
 */
export function smoothCanopy(g, mnh = g.mnh) {
  const { n, res } = g, r = Math.max(1, Math.round(1.5 / res));
  const c = sweep(sweep(mnh, n, r, Math.max), n, r, Math.min), out = Float32Array.from(mnh);
  let a = c; const inner = new Uint8Array(n * n);
  for (let i = 1; i < n - 1; i++) for (let j = 1; j < n - 1; j++) {
    const k = i * n + j; inner[k] = c[k] > TREE && c[k - 1] > TREE && c[k + 1] > TREE && c[k - n] > TREE && c[k + n] > TREE ? 1 : 0;
  }
  for (let p = Math.min(12, Math.ceil(3 / (res * res))); p > 0; p--) { // même étendue réelle à toute maille
    const b = Float32Array.from(a);
    for (let k = n; k < n * n - n; k++) if (inner[k]) b[k] = (4 * a[k] + a[k - 1] + a[k + 1] + a[k - n] + a[k + n]) / 8;
    a = b;
  }
  for (let k = 0; k < n * n; k++) if (c[k] > TREE) out[k] = inner[k] ? a[k] : Math.max(mnh[k], c[k]);
  return out;
}

const inRing = (x, y, r) => { let o = false; for (let a = 0, b = r.length - 1; a < r.length; b = a++) if ((r[a][1] > y) !== (r[b][1] > y) && x < (r[b][0] - r[a][0]) * (y - r[a][1]) / (r[b][1] - r[a][1]) + r[a][0]) o = !o; return o; };
const inPoly = (x, y, rings) => inRing(x, y, rings[0]) && !rings.slice(1).some((h) => inRing(x, y, h));

/** Partie d'un contour dans la bande [lo, hi] de l'axe d (0 : x, 1 : y). */
function clipBand(ring, d, lo, hi) {
  for (const [lim, s] of [[lo, 1], [hi, -1]]) {
    const out = [];
    for (let k = 0; k < ring.length; k++) {
      const a = ring[k], b = ring[(k + 1) % ring.length], da = s * (a[d] - lim), db = s * (b[d] - lim);
      if (da >= 0) out.push(a);
      if ((da >= 0) !== (db >= 0)) { const t = da / (da - db), p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; p[d] = lim; out.push(p); }
    }
    ring = out; if (ring.length < 3) return [];
  }
  return ring;
}

/**
 * Un bâtiment : toit mesuré par le LiDAR, découpé net au contour BD TOPO, et murs verticaux.
 * Renvoie { roof: [polygones [[x, y, alt], …]], walls: [[x0, y0, haut0, bas0, x1, y1, haut1, bas1], …], cells: cellules à ramener au sol },
 * ou null si le LiDAR ne montre pas de bâtiment là (démoli, projet, décalé) : la surface brute reste alors affichée.
 */
export function buildRoof(g, rings) {
  const { n, res, half, mnt, mnh } = g, ring = rings[0];
  const xs = ring.map((p) => p[0]), ys = ring.map((p) => p[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  if (x0 < -half + 2 || y0 < -half + 2 || x1 > half - 2 || y1 > half - 2) return null; // coupé par le bord : surface brute
  const [i0, j0] = cell(g, x0 - 3, y1 + 3).map((v) => Math.max(0, v)), [i1, j1] = cell(g, x1 + 3, y0 - 3).map((v) => Math.min(n - 1, v));
  const W = j1 - j0 + 1, H = i1 - i0 + 1, inside = new Uint8Array(W * H), hs = [];
  for (let a = 0; a < H; a++) for (let b = 0; b < W; b++) {
    const x = -half + (b + j0 + 0.5) * res, y = half - (a + i0 + 0.5) * res;
    if (inPoly(x, y, rings)) { inside[a * W + b] = 1; hs.push(mnh[(a + i0) * n + b + j0]); }
  }
  if (hs.length * res * res < 6) return null;
  hs.sort((p, q) => p - q); const med = hs[hs.length >> 1]; if (!(med > 2)) return null;
  // altitude du toit : cellules sûres, prolongées jusqu'au contour (au bord, le LiDAR mélange toit et sol)
  const raw = new Float32Array(W * H).fill(NaN); let good = 0;
  for (let k = 0; k < W * H; k++) {
    const q = (Math.floor(k / W) + i0) * n + (k % W) + j0;
    if (inside[k] && mnh[q] > Math.max(2, med * 0.5) && Number.isFinite(mnt[q])) { raw[k] = mnt[q] + mnh[q]; good++; }
  }
  if (good < hs.length * 0.5) return null;
  // cœur du toit seulement (cellules entourées d'autres cellules du toit), sauf bâtiment trop étroit pour en avoir assez
  const core = (k) => raw[k] === raw[k] && [k - 1, k + 1, k - W, k + W].every((q) => raw[q] === raw[q]);
  let nCore = 0; for (let k = 0; k < W * H; k++) if (core(k)) nCore++;
  const useCore = nCore > hs.length * 0.3;
  // médiane 3 x 3 : arêtes propres ; ce qui dépasse franchement (cheminée, antenne, local technique) reste
  let alt = new Float32Array(W * H).fill(NaN), left = 0;
  for (let k = 0; k < W * H; k++) {
    if (raw[k] !== raw[k] || (useCore && !core(k))) { left++; continue; }
    const v = []; for (const p of [-W, 0, W]) for (const q of [-1, 0, 1]) if (raw[k + p + q] === raw[k + p + q]) v.push(raw[k + p + q]);
    v.sort((p, q) => p - q); const m = v[v.length >> 1]; alt[k] = raw[k] - m > 2.5 ? raw[k] : m;
  }
  while (left > 0) {
    const nx = Float32Array.from(alt); let done = 0;
    for (let k = 0; k < W * H; k++) if (Number.isNaN(alt[k])) {
      let s = 0, c = 0; const b = k % W;
      for (const q of [b ? k - 1 : -1, b < W - 1 ? k + 1 : -1, k - W, k + W]) if (q >= 0 && q < W * H && !Number.isNaN(alt[q])) { s += alt[q]; c++; }
      if (c) { nx[k] = s / c; done++; }
    }
    if (!done) return null;
    alt = nx; left -= done;
  }
  const at = (x, y) => {
    const u = Math.min(W - 1.001, Math.max(0, (x + half) / res - 0.5 - j0)), v = Math.min(H - 1.001, Math.max(0, (half - y) / res - 0.5 - i0));
    const b = Math.floor(u), a = Math.floor(v), p = u - b, q = v - a, k = a * W + b;
    return (alt[k] * (1 - p) + alt[k + 1] * p) * (1 - q) + (alt[k + W] * (1 - p) + alt[k + W + 1] * p) * q;
  };
  const gx = (j) => -half + (j + 0.5) * res, gy = (i) => half - (i + 0.5) * res;
  const roof = [], walls = [];
  for (let i = i0; i < i1; i++) {
    const row = clipBand(ring, 1, gy(i + 1), gy(i)); if (!row.length) continue;
    for (let j = j0; j < j1; j++) {
      const p = clipBand(row, 0, gx(j), gx(j + 1)); if (!p.length) continue;
      if (rings.slice(1).some((h) => inRing(gx(j) + res / 2, gy(i) - res / 2, h))) continue; // cour intérieure
      roof.push(p.map(([x, y]) => [x, y, at(x, y)]));
    }
  }
  const lo = (x, y) => { const z = bilinear(g, mnt, x, y); return (Number.isFinite(z) ? z : at(x, y) - med) - 0.5; };
  for (const r of rings) for (let k = 0; k < r.length; k++) {
    const a = r[k], b = r[(k + 1) % r.length], ts = [0, 1];
    for (const [d, off] of [[0, half], [1, -half]]) { // coupe aux mêmes endroits que le toit : pas de fente
      const u = (d ? -1 : 1) * (a[d] + off) / res - 0.5, v = (d ? -1 : 1) * (b[d] + off) / res - 0.5;
      for (let q = Math.ceil(Math.min(u, v)); q <= Math.max(u, v); q++) if (v !== u) ts.push((q - u) / (v - u));
    }
    ts.sort((p, q) => p - q);
    for (let q = 1; q < ts.length; q++) {
      if (ts[q] - ts[q - 1] < 1e-6) continue;
      const P = [ts[q - 1], ts[q]].map((t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      walls.push(P.flatMap(([x, y]) => [x, y, at(x, y), lo(x, y)]));
    }
  }
  // sous le toit et sur 2 m autour, la surface revient au sol, sauf ce qui dépasse du toit (arbre, antenne)
  const cells = [], w = Math.ceil(2 / res);
  for (let a = 0; a < H; a++) for (let b = 0; b < W; b++) {
    let near = inside[a * W + b];
    for (let p = Math.max(0, a - w); !near && p <= Math.min(H - 1, a + w); p++) for (let q = Math.max(0, b - w); q <= Math.min(W - 1, b + w); q++) if (inside[p * W + q]) { near = 1; break; }
    const k = (a + i0) * n + b + j0;
    if (near && mnt[k] + mnh[k] < alt[a * W + b] + 1.5) cells.push(k);
  }
  return { roof, walls, cells };
}

/** Lignes du maillage sur un axe : pas grossier partout, pas fin sur [-f, f] (0 : pas de partie fine). */
export function axisLines(g, step, fine) {
  const main = [], f = fine ? fine.half - fine.res / 2 : 0;
  for (let k = 0; k < g.n; k += step) main.push(-g.half + (k + 0.5) * g.res);
  if (main[main.length - 1] < g.half - g.res) main.push(g.half - g.res / 2);
  if (!fine) return main;
  const inner = Array.from({ length: fine.n }, (_, k) => -fine.half + (k + 0.5) * fine.res);
  return [...main.filter((x) => x < -f - 0.1), ...inner, ...main.filter((x) => x > f + 0.1)];
}
