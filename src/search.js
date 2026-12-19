/**
 * Mode 2 : recherche de zones de poser dans un rayon. Fonctions pures (testables sans navigateur).
 *
 * Principe (rapide, une seule grille grossière, puis vérification fine des meilleures seulement) :
 *  1. masque des obstacles : sursol > tolérance, eau, lignes électriques, ruptures de pente (talus, murets), trous de données ;
 *  2. transformée de distance : pour chaque point, distance au plus proche obstacle = rayon libre ;
 *  3. dévers du plan moyen (sommes cumulées, coût constant par point) ;
 *  4. classement, puis on garde des zones bien séparées les unes des autres.
 * Le résultat est ensuite vérifié point par point avec l'analyse complète du mode 1 (relief fin).
 */
import { cellXY } from './analysis.js';

const INF = 1e20;
/** Distance euclidienne au carré (Felzenszwalb & Huttenlocher), sur une ligne. */
function edt1d(f, n, d, v, z) {
  let k = 0; v[0] = 0; z[0] = -INF; z[1] = INF;
  for (let q = 1; q < n; q++) {
    let s;
    do { const p = v[k]; s = ((f[q] + q * q) - (f[p] + p * p)) / (2 * q - 2 * p); if (s <= z[k]) k--; else break; } while (k >= 0);
    k++; v[k] = q; z[k] = s; z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < n; q++) { while (z[k + 1] < q) k++; const p = v[k]; d[q] = (q - p) * (q - p) + f[p]; }
}
/** Distance (en cellules) de chaque cellule à la plus proche cellule marquée. Les bords de la grille ne comptent pas. */
export function distanceMap(mask, n) {
  const g = new Float64Array(n * n);
  for (let k = 0; k < n * n; k++) g[k] = mask[k] ? 0 : INF;
  const f = new Float64Array(n), d = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
  for (let j = 0; j < n; j++) { // colonnes
    for (let i = 0; i < n; i++) f[i] = g[i * n + j];
    edt1d(f, n, d, v, z);
    for (let i = 0; i < n; i++) g[i * n + j] = d[i];
  }
  const out = new Float32Array(n * n);
  for (let i = 0; i < n; i++) { // lignes
    for (let j = 0; j < n; j++) f[j] = g[i * n + j];
    edt1d(f, n, d, v, z);
    for (let j = 0; j < n; j++) out[i * n + j] = Math.sqrt(d[j]);
  }
  return out;
}

/** Marque les cellules traversées par un segment (repère local). */
function rasterSeg(mask, g, ax, ay, bx, by) {
  const L = Math.hypot(bx - ax, by - ay), steps = Math.max(1, Math.ceil(L / (g.res / 2)));
  for (let s = 0; s <= steps; s++) {
    const x = ax + (bx - ax) * s / steps, y = ay + (by - ay) * s / steps;
    const j = Math.floor((x + g.half) / g.res), i = Math.floor((g.half - y) / g.res);
    if (i >= 0 && j >= 0 && i < g.n && j < g.n) mask[i * g.n + j] = 1;
  }
}
/** Marque les cellules à moins de w mètres d'une polyligne (routes, voies ferrées). */
export function rasterBand(mask, g, pts, w) {
  const r = Math.ceil(w / g.res), r2 = (w / g.res) ** 2;
  const mark = (x, y) => {
    const jc = Math.floor((x + g.half) / g.res), ic = Math.floor((g.half - y) / g.res);
    if (ic < -r || jc < -r || ic >= g.n + r || jc >= g.n + r) return;
    for (let di = -r; di <= r; di++) for (let dj = -r; dj <= r; dj++) {
      if (di * di + dj * dj > r2) continue;
      const i = ic + di, j = jc + dj;
      if (i >= 0 && j >= 0 && i < g.n && j < g.n) mask[i * g.n + j] = 1;
    }
  };
  const step = Math.max(g.res, w / 2);
  for (let p = 0; p < pts.length; p++) {
    if (p === 0) { mark(...pts[0]); continue; }
    const [ax, ay] = pts[p - 1], [bx, by] = pts[p], k = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / step));
    for (let t = 1; t <= k; t++) mark(ax + (bx - ax) * t / k, ay + (by - ay) * t / k);
  }
}

/** Remplit des polygones (eau) : balayage ligne par ligne. rings = [[[x,y],…], …] en repère local. */
export function rasterPolys(mask, g, rings) {
  for (const ring of rings) {
    let y0 = Infinity, y1 = -Infinity;
    for (const p of ring) { if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; }
    const iMin = Math.max(0, Math.floor((g.half - y1) / g.res)), iMax = Math.min(g.n - 1, Math.floor((g.half - y0) / g.res));
    for (let i = iMin; i <= iMax; i++) {
      const y = g.half - (i + 0.5) * g.res, xs = [];
      for (let a = 0, b = ring.length - 1; a < ring.length; b = a++) {
        const [xa, ya] = ring[a], [xb, yb] = ring[b];
        if ((ya > y) !== (yb > y)) xs.push(xa + (y - ya) * (xb - xa) / (yb - ya));
      }
      xs.sort((p, q) => p - q);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const j0 = Math.max(0, Math.ceil((xs[k] + g.half) / g.res - 0.5)), j1 = Math.min(g.n - 1, Math.floor((xs[k + 1] + g.half) / g.res - 0.5));
        for (let j = j0; j <= j1; j++) mask[i * g.n + j] = 1;
      }
    }
  }
}

/**
 * Zones candidates dans le rayon `radius` autour du centre de la grille.
 * @param g grille {n,res,half,mnt,mnh}
 * @param s réglages du profil (diameter, maxSlope, groundTol, rope…)
 * @param lines lignes électriques en repère local
 * @param water polygones d'eau en repère local (anneaux)
 * @param bands bandes interdites [{pts, w}] (autoroutes, 4 voies, voies ferrées), w = demi-largeur (m)
 * @returns {candidates:[{x,y,dist,az,kind:'poser'|'corde',slope,freeR,score}], stats}
 */
export function findCandidates(g, s, lines = [], water = [], radius = 500, maxN = 8, bands = []) {
  const { n, res } = g, R = s.diameter / 2, N = n * n;
  const soft = new Uint8Array(N), hard = new Uint8Array(N);
  // ruptures de pente nettes (talus, murets, fossés) : gradient sur ~2 mailles
  const stepLim = Math.tan(Math.max(25, s.maxSlope + 15) * Math.PI / 180);
  const ropeH = s.rope && s.rope.enabled ? s.rope.maxHover - s.rope.margin : -1;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const k = i * n + j, z = g.mnt[k];
    if (!Number.isFinite(z)) { soft[k] = hard[k] = 1; continue; }
    const h = g.mnh ? g.mnh[k] : 0;
    if (h > s.groundTol) soft[k] = 1;
    if (h > ropeH) hard[k] = 1;
    if (i > 0 && j > 0 && i < n - 1 && j < n - 1) {
      const gx = (g.mnt[k + 1] - g.mnt[k - 1]) / (2 * res), gy = (g.mnt[k - n] - g.mnt[k + n]) / (2 * res);
      if (Math.hypot(gx, gy) > stepLim) soft[k] = 1;
    }
  }
  for (const l of lines) {
    if (l.pts.length === 1) { rasterSeg(soft, g, ...l.pts[0], ...l.pts[0]); rasterSeg(hard, g, ...l.pts[0], ...l.pts[0]); }
    for (let p = 1; p < l.pts.length; p++) { rasterSeg(soft, g, ...l.pts[p - 1], ...l.pts[p]); rasterSeg(hard, g, ...l.pts[p - 1], ...l.pts[p]); }
  }
  if (water.length) { rasterPolys(soft, g, water); rasterPolys(hard, g, water); }
  for (const b of bands) { rasterBand(soft, g, b.pts, b.w); rasterBand(hard, g, b.pts, b.w); }

  const dSoft = distanceMap(soft, n), dHard = ropeH >= 0 ? distanceMap(hard, n) : null;

  // sommes cumulées de z, j·z, i·z (NaN -> 0 : les carrés concernés sont déjà exclus par la distance aux trous)
  const W = n + 1, S0 = new Float64Array(W * W), SJ = new Float64Array(W * W), SI = new Float64Array(W * W);
  for (let i = 0; i < n; i++) {
    let r0 = 0, rj = 0, ri = 0;
    for (let j = 0; j < n; j++) {
      const z = g.mnt[i * n + j], v = Number.isFinite(z) ? z : 0;
      r0 += v; rj += j * v; ri += i * v;
      const o = (i + 1) * W + j + 1;
      S0[o] = S0[o - W] + r0; SJ[o] = SJ[o - W] + rj; SI[o] = SI[o - W] + ri;
    }
  }
  const box = (S, i0, j0, i1, j1) => S[(i1 + 1) * W + j1 + 1] - S[i0 * W + j1 + 1] - S[(i1 + 1) * W + j0] + S[i0 * W + j0];
  const kh = Math.max(1, Math.floor(R / Math.SQRT2 / res)); // carré inscrit dans le disque
  const m = 2 * kh + 1, sumSq = m * (kh * (kh + 1) * (2 * kh + 1) / 3); // Σ (j-j0)² sur le carré
  const slopeAt = (i, j) => {
    const i0 = i - kh, i1 = i + kh, j0 = j - kh, j1 = j + kh;
    const s0 = box(S0, i0, j0, i1, j1);
    const a = (box(SJ, i0, j0, i1, j1) - j * s0) / sumSq / res;   // dz/dx (est)
    const b = -(box(SI, i0, j0, i1, j1) - i * s0) / sumSq / res;  // dz/dy (nord)
    return Math.atan(Math.hypot(a, b)) * 180 / Math.PI;
  };

  const Rc = R / res, edge = Math.max(kh, Math.ceil(Rc)), pool = [];
  let nPoser = 0, nCorde = 0;
  for (let i = edge; i < n - edge; i++) for (let j = edge; j < n - edge; j++) {
    const [x, y] = cellXY(g, i, j), dist = Math.hypot(x, y);
    if (dist > radius) continue;
    const k = i * n + j, free = dSoft[k] > Rc, freeHard = dHard ? dHard[k] > Rc : false;
    if (!free && !freeHard) continue;
    const slope = slopeAt(i, j);
    let kind = null;
    if (free && slope <= s.maxSlope) kind = 'poser';
    else if (freeHard && Math.tan(slope * Math.PI / 180) * R + s.rope.margin <= s.rope.maxHover) kind = 'corde';
    if (!kind) continue;
    const freeR = (kind === 'poser' ? dSoft[k] : dHard[k]) * res;
    // plus large, plus plat, plus près du point demandé = mieux ; la corde lisse passe après le poser
    const score = (kind === 'poser' ? 100 : 40) + 25 * Math.min(freeR / R, 2.5) - 20 * slope / Math.max(1, s.maxSlope) - 15 * dist / radius;
    if (kind === 'poser') nPoser++; else nCorde++;
    pool.push({ i, j, x, y, dist, kind, slope, freeR, score });
  }
  pool.sort((p, q) => q.score - p.score);
  // zones bien séparées : au moins 1,5 diamètre entre deux propositions
  const sep2 = (3 * R) ** 2, picked = [];
  for (const c of pool) {
    if (picked.length >= maxN) break;
    if (picked.some((p) => (p.x - c.x) ** 2 + (p.y - c.y) ** 2 < sep2)) continue;
    c.az = (Math.atan2(c.x, c.y) * 180 / Math.PI + 360) % 360;
    picked.push(c);
  }
  return { candidates: picked, stats: { cells: pool.length, nPoser, nCorde, res } };
}

/** Rang d'un verdict pour le classement final. */
export const VERDICT_RANK = { favorable: 0, corde: 1, defavorable: 2 };
