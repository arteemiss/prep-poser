/**
 * Intervisibilité et itinéraire d'infiltration. Fonctions pures (testables sans navigateur).
 *
 * Grille identique à analysis.js (ligne 0 = nord, x vers l'est, y vers le nord, en mètres).
 * Masques : sol + sursol LiDAR (relief, bâtiments, arbres).
 *
 * viewshed() calcule pour chaque cellule la « hauteur de masquage » : la hauteur maximale
 * au-dessus du sursol (MNS) à laquelle on reste caché de l'observateur. On est vu à la hauteur
 * de vol H si H > hauteur de masquage. Changer H ne demande donc aucun nouveau calcul de visibilité.
 */

const RE = 6371000, REFR = 0.13; // rayon terrestre, coefficient de réfraction standard

const idxOf = (g, x, y) => {
  const j = Math.floor((x + g.half) / g.res), i = Math.floor((g.half - y) / g.res);
  return i < 0 || j < 0 || i >= g.n || j >= g.n ? -1 : i * g.n + j;
};
const xyOf = (g, k) => [-g.half + ((k % g.n) + 0.5) * g.res, g.half - (Math.floor(k / g.n) + 0.5) * g.res];

/** Surface masquante (sol + sursol). NaN si inconnue. */
export function surfaceOf(g) {
  const N = g.n * g.n, s = new Float32Array(N);
  for (let k = 0; k < N; k++) s[k] = g.mnt[k] + (g.mnh ? (g.mnh[k] || 0) : 0);
  return s;
}

/**
 * Hauteur de masquage vue depuis un observateur en (ox, oy).
 * eyeH : hauteur des yeux au-dessus du sol (ou du sursol si onTop). baseZ : altitude du point d'appui si connue.
 * Renvoie { hide: Float32Array, obsZ } ou null si l'observateur est hors de la grille.
 */
export function viewshed(g, ox, oy, eyeH = 2, onTop = false, baseZ = null, block = null) {
  const n = g.n, res = g.res, mns = g.mns || surfaceOf(g), blk = block || mns; // blk : surface qui masque (peut être « ouverte »)
  const ko = idxOf(g, ox, oy); if (ko < 0) return null;
  let base = Number.isFinite(baseZ) ? baseZ : onTop ? mns[ko] : g.mnt[ko]; // baseZ : altitude mesurée finement sous l'observateur
  if (!Number.isFinite(base)) base = g.mnt[ko];
  if (!Number.isFinite(base)) return null;
  const obsZ = base + eyeH;
  const hide = new Float32Array(n * n).fill(Infinity);
  hide[ko] = -Infinity;
  const far = Math.max(...[[-1, -1], [-1, 1], [1, -1], [1, 1]].map(([a, b]) => Math.hypot(a * g.half - ox, b * g.half - oy)));
  const step = res * 0.5, nRays = Math.ceil(2 * Math.PI * far / (res * 0.7));
  const curv = (1 - REFR) / (2 * RE);
  for (let r = 0; r < nRays; r++) {
    const t = 2 * Math.PI * r / nRays, dx = Math.sin(t), dy = Math.cos(t);
    let maxTan = -Infinity;
    for (let d = step; d <= far; d += step) {
      const x = ox + dx * d, y = oy + dy * d;
      const j = Math.floor((x + g.half) / res), i = Math.floor((g.half - y) / res);
      if (i < 0 || j < 0 || i >= n || j >= n) break;
      const k = i * n + j; if (k === ko) continue;
      const s = mns[k];
      if (!Number.isFinite(s)) { hide[k] = -Infinity; continue; } // inconnu : considéré comme vu (prudence)
      const drop = d * d * curv, se = s - drop;
      const h = obsZ + maxTan * d - se;
      if (h < hide[k]) hide[k] = h;
      const b = Number.isFinite(blk[k]) ? blk[k] - drop : se;
      const tn = (b - obsZ) / d; if (tn > maxTan) maxTan = tn;
    }
  }
  for (let k = 0; k < hide.length; k++) if (hide[k] === Infinity) hide[k] = -Infinity; // jamais atteinte : vue (prudence)
  return { hide, obsZ };
}

/**
 * Enveloppe de vol : sursol (MNS) élargi de `radius` mètres (max glissant) puis lissé (moyenne glissante).
 * Un hélico tient une hauteur au-dessus de cette enveloppe, sans monter et descendre sur chaque arbre ou toit.
 */
export function flightEnvelope(g, radius = 20) {
  const n = g.n, mns = g.mns || surfaceOf(g), w = Math.max(1, Math.round(radius / g.res));
  const src = new Float32Array(n * n);
  for (let k = 0; k < n * n; k++) src[k] = Number.isFinite(mns[k]) ? mns[k] : (Number.isFinite(g.mnt[k]) ? g.mnt[k] : 0);
  const pass = (a, horiz, op) => { // filtre 1D séparable (max ou moyenne) sur ±w cellules
    const out = new Float32Array(n * n);
    for (let r = 0; r < n; r++) {
      const at = (c) => (horiz ? a[r * n + c] : a[c * n + r]);
      if (op === 'max') {
        for (let c = 0; c < n; c++) { let m = -Infinity; for (let q = Math.max(0, c - w); q <= Math.min(n - 1, c + w); q++) { const v = at(q); if (v > m) m = v; } out[horiz ? r * n + c : c * n + r] = m; }
      } else {
        let sum = 0, cnt = 0;
        for (let q = 0; q <= Math.min(n - 1, w); q++) { sum += at(q); cnt++; }
        for (let c = 0; c < n; c++) {
          out[horiz ? r * n + c : c * n + r] = sum / cnt;
          const add = c + w + 1, rem = c - w; if (add < n) { sum += at(add); cnt++; } if (rem >= 0) { sum -= at(rem); cnt--; }
        }
      }
    }
    return out;
  };
  const env = pass(pass(pass(pass(src, true, 'max'), false, 'max'), true, 'mean'), false, 'mean');
  for (let k = 0; k < n * n; k++) if (env[k] < src[k]) env[k] = src[k];
  return env;
}

/** Hauteur de masquage rapportée à l'enveloppe de vol : vu à la hauteur H au-dessus de l'enveloppe si H > valeur. */
export function hideOverEnvelope(hide, mns, env) {
  const out = new Float32Array(hide.length);
  for (let k = 0; k < hide.length; k++) out[k] = Number.isFinite(mns[k]) ? hide[k] + mns[k] - env[k] : hide[k];
  return out;
}

/**
 * Surface « ouverte » : les obstacles plus étroits que `width` mètres (arbre isolé, poteau, cheminée)
 * disparaissent, les bois, haies épaisses, bâtiments et le relief restent (min glissant puis max glissant).
 */
export function openSurface(g, mns, width = 8) {
  const n = g.n, w = Math.floor(width / 2 / g.res); if (w < 1) return mns;
  const filt = (a, horiz, isMax) => {
    const out = new Float32Array(n * n);
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
      let m = isMax ? -Infinity : Infinity;
      for (let q = Math.max(0, c - w); q <= Math.min(n - 1, c + w); q++) {
        const v = horiz ? a[r * n + q] : a[q * n + r]; if (!Number.isFinite(v)) continue;
        if (isMax ? v > m : v < m) m = v;
      }
      out[horiz ? r * n + c : c * n + r] = Number.isFinite(m) ? m : NaN;
    }
    return out;
  };
  const opened = filt(filt(filt(filt(mns, true, false), false, false), true, true), false, true);
  for (let k = 0; k < n * n; k++) if (Number.isFinite(g.mnt[k]) && !(opened[k] >= g.mnt[k])) opened[k] = g.mnt[k];
  return opened;
}

/**
 * Visibilité « prudente » : l'observateur peut se déplacer de `move` mètres et tourner la tête ; on est vu
 * si on l'est depuis l'une de ces positions (centre + 6 autour). Les masques plus fins que minWidth sont ignorés.
 */
export function robustViewshed(g, ox, oy, o = {}) {
  const { eyeH = 2, onTop = false, baseZ = null, move = 5, minWidth = 8 } = o;
  const mns = g.mns || surfaceOf(g), block = minWidth > 0 ? openSurface(g, mns, minWidth) : mns;
  const first = viewshed(g, ox, oy, eyeH, onTop, baseZ, block); if (!first) return null;
  const hide = first.hide, pos = [[ox, oy]];
  // les autres positions gardent l'altitude des yeux de l'observateur (toit, muret)
  const nb = move > 0 ? 6 : 0;
  for (let q = 0; q < nb; q++) {
    const t = q * Math.PI / 3, px = ox + move * Math.sin(t), py = oy + move * Math.cos(t);
    const v = viewshed(g, px, py, 0, false, first.obsZ, block); if (!v) continue;
    pos.push([px, py]);
    for (let k = 0; k < hide.length; k++) if (v.hide[k] < hide[k]) hide[k] = v.hide[k];
  }
  return { hide, obsZ: first.obsZ, positions: pos, block };
}

/* ---------------- Itinéraire ---------------- */

/** Tas binaire minimal (clé flottante, valeur entière). */
class Heap {
  constructor() { this.k = []; this.v = []; }
  get size() { return this.v.length; }
  push(key, val) {
    const K = this.k, V = this.v; let i = V.length; K.push(key); V.push(val);
    while (i > 0) { const p = (i - 1) >> 1; if (K[p] <= key) break; K[i] = K[p]; V[i] = V[p]; i = p; }
    K[i] = key; V[i] = val;
  }
  pop() {
    const K = this.k, V = this.v, top = V[0], topK = K[0], lk = K.pop(), lv = V.pop(), n = V.length;
    if (n) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1; if (c >= n) break;
        if (c + 1 < n && K[c + 1] < K[c]) c++;
        if (K[c] >= lk) break;
        K[i] = K[c]; V[i] = V[c]; i = c;
      }
      K[i] = lk; V[i] = lv;
    }
    this.lastKey = topK; return top;
  }
}

/** Cellules traversées par les lignes électriques (repère local). */
export function lineMask(g, lines) {
  const m = new Uint8Array(g.n * g.n);
  for (const l of lines || []) for (let q = 1; q < l.pts.length; q++) {
    const [x0, y0] = l.pts[q - 1], [x1, y1] = l.pts[q], len = Math.hypot(x1 - x0, y1 - y0), ns = Math.ceil(len / (g.res * 0.5));
    for (let s = 0; s <= ns; s++) { const k = idxOf(g, x0 + (x1 - x0) * s / ns, y0 + (y1 - y0) * s / ns); if (k >= 0) m[k] = 1; }
  }
  return m;
}

/**
 * Champ de coût depuis la DZ (Dijkstra 8 voisins) à la hauteur de vol H.
 * Coût d'un pas = longueur × (1 si masqué, sinon 1 + exposeK × (0,5 + 0,5 × distance DZ / rayon)) :
 * être vu loin de la DZ coûte plus cher que près d'elle (on se dévoile le plus tard possible).
 * Traverser une ligne électrique ajoute linePen mètres équivalents.
 */
export function costField(g, hide, H, dz, opts = {}) {
  const n = g.n, N = n * n, res = g.res;
  const maxR = opts.maxR || g.half, K = opts.exposeK ?? 25, linePen = opts.linePen ?? 150, lm = opts.mask || null, extra = opts.extra || null;
  const dist = new Float64Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1);
  const k0 = idxOf(g, dz[0], dz[1]); if (k0 < 0) return null;
  const fac = new Float32Array(N), inside = new Uint8Array(N);
  for (let k = 0; k < N; k++) {
    const [x, y] = xyOf(g, k), r = Math.hypot(x - dz[0], y - dz[1]);
    inside[k] = r <= maxR ? 1 : 0;
    fac[k] = (hide[k] < H ? 1 + K * (0.5 + 0.5 * Math.min(1, r / maxR)) : 1) * (extra ? extra[k] : 1);
  }
  const D = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]].map(([di, dj]) => [di, dj, Math.hypot(di, dj) * res]);
  const heap = new Heap(); dist[k0] = 0; heap.push(0, k0);
  while (heap.size) {
    const a = heap.pop(); const da = heap.lastKey; if (da > dist[a]) continue;
    const ia = Math.floor(a / n), ja = a % n;
    for (const [di, dj, len] of D) {
      const i = ia + di, j = ja + dj; if (i < 0 || j < 0 || i >= n || j >= n) continue;
      const b = i * n + j; if (!inside[b]) continue;
      let c = da + len * 0.5 * (fac[a] + fac[b]);
      if (lm && lm[b] && !lm[a]) c += linePen;
      if (c < dist[b]) { dist[b] = c; prev[b] = a; heap.push(c, b); }
    }
  }
  return { dist, prev, k0, H, maxR };
}

/** Cellules (uniques) traversées par le segment [a, b]. */
function segCells(g, a, b) {
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]), ns = Math.max(1, Math.ceil(L / (g.res * 0.5))), out = [];
  let prev = -2;
  for (let s = 0; s <= ns; s++) { const k = idxOf(g, a[0] + (b[0] - a[0]) * s / ns, a[1] + (b[1] - a[1]) * s / ns); if (k !== prev) { out.push(k); prev = k; } }
  return out;
}

/**
 * Tire le chemin de la grille en branches droites (« ficelle tendue ») : une branche n'est acceptée que si elle
 * n'expose pas plus de cellules et ne coupe pas plus de lignes que le chemin brut qu'elle remplace.
 */
export function pullString(g, cells, seenOf, mask) {
  const pts = cells.map((k) => xyOf(g, k)), N = cells.length;
  const seenPre = [0], linePre = [0];
  for (let q = 0; q < N; q++) { seenPre.push(seenPre[q] + (seenOf(cells[q]) ? 1 : 0)); linePre.push(linePre[q] + (mask && mask[cells[q]] ? 1 : 0)); }
  const ok = (i, j) => {
    const sc = segCells(g, pts[i], pts[j]); let se = 0, li = 0;
    for (const k of sc) { if (k < 0) return false; if (seenOf(k)) se++; if (mask && mask[k]) li++; }
    // tolérance : l'échantillonnage du segment est plus fin que les pas en diagonale de la grille
    return se <= (seenPre[j + 1] - seenPre[i]) * 1.15 + 1 && li <= linePre[j + 1] - linePre[i];
  };
  const keep = [0]; let i = 0;
  while (i < N - 1) {
    // recherche exponentielle puis dichotomique du point le plus lointain joignable en ligne droite
    let good = i + 1, step = 1;
    for (;;) {
      const j = Math.min(N - 1, i + step * 2); if (j <= good) break;
      if (ok(i, j)) { good = j; step *= 2; if (j === N - 1) break; continue; }
      let lo = good, hi = j;
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (ok(i, mid)) lo = mid; else hi = mid; }
      good = lo; break;
    }
    keep.push(good); i = good;
  }
  // supprime les points tournants presque alignés (< 8°)
  let w = keep.map((q) => pts[q]);
  // 2e passe : retire un point tournant si le raccourci n'expose pas plus (petites branches tolérées un peu plus)
  const cnt = (p1, p2) => { let se = 0, li = 0, bad = false; for (const k of segCells(g, p1, p2)) { if (k < 0) { bad = true; break; } if (seenOf(k)) se++; if (mask && mask[k]) li++; } return { se, li, bad }; };
  for (let changed = true; changed && w.length > 2;) {
    changed = false;
    let bestQ = -1, bestLen = Infinity;
    for (let q = 1; q < w.length - 1; q++) {
      const A = cnt(w[q - 1], w[q]), B = cnt(w[q], w[q + 1]), C = cnt(w[q - 1], w[q + 1]); if (C.bad) continue;
      const shortLeg = Math.min(Math.hypot(w[q][0] - w[q - 1][0], w[q][1] - w[q - 1][1]), Math.hypot(w[q + 1][0] - w[q][0], w[q + 1][1] - w[q][1]));
      const tol = shortLeg < 60 ? 3 : 1;
      if (C.se <= (A.se + B.se) * 1.05 + tol && C.li <= A.li + B.li && shortLeg < bestLen) { bestQ = q; bestLen = shortLeg; }
    }
    if (bestQ > 0) { w.splice(bestQ, 1); changed = true; }
  }
  for (let changed = true; changed && w.length > 2;) {
    changed = false;
    for (let q = 1; q < w.length - 1; q++) {
      const a1 = Math.atan2(w[q][0] - w[q - 1][0], w[q][1] - w[q - 1][1]), a2 = Math.atan2(w[q + 1][0] - w[q][0], w[q + 1][1] - w[q][1]);
      let d = Math.abs(a1 - a2) * 180 / Math.PI; if (d > 180) d = 360 - d;
      if (d < 8) { w.splice(q, 1); changed = true; break; }
    }
  }
  return w;
}

/** Profil le long d'une polyligne (du départ vers la DZ) : tronçons vus/masqués, branches, statistiques. */
export function profileAlong(g, wps, seenOf) {
  const samples = []; let total = 0;
  const legs = [];
  for (let q = 1; q < wps.length; q++) {
    const [ax, ay] = wps[q - 1], [bx, by] = wps[q], L = Math.hypot(bx - ax, by - ay), ns = Math.max(1, Math.ceil(L / g.res));
    let seenLen = 0;
    for (let s = q === 1 ? 0 : 1; s <= ns; s++) {
      const x = ax + (bx - ax) * s / ns, y = ay + (by - ay) * s / ns, k = idxOf(g, x, y), sn = k >= 0 && seenOf(k);
      if (samples.length) { const p = samples[samples.length - 1], dl = Math.hypot(x - p.x, y - p.y); total += dl; if (sn || p.seen) seenLen += dl * ((sn ? 0.5 : 0) + (p.seen ? 0.5 : 0)); }
      samples.push({ x, y, seen: sn, cum: total });
    }
    legs.push({ from: wps[q - 1], to: wps[q], length: L, heading: (Math.atan2(bx - ax, by - ay) * 180 / Math.PI + 360) % 360, seen: seenLen });
  }
  let exposed = 0; for (const l of legs) exposed += l.seen;
  const first = samples.findIndex((p) => p.seen);
  const revealAt = first < 0 ? 0 : total - samples[first].cum;
  let lh = samples.length - 1; while (lh >= 0 && samples[lh].seen) lh--;
  const finalExposed = lh < 0 ? total : total - samples[lh].cum;
  const runs = []; let cur = null;
  for (const p of samples) {
    if (!cur || cur.seen !== p.seen) { const st = cur ? [cur.pts[cur.pts.length - 1]] : []; cur = { seen: p.seen, pts: st }; runs.push(cur); }
    cur.pts.push([p.x, p.y]);
  }
  let toDz = total; for (const l of legs) { l.toDzStart = toDz; toDz -= l.length; }
  const last = legs[legs.length - 1];
  return { pts: wps, legs, runs, length: total, exposed, revealAt, finalExposed, arrival: last ? last.heading : 0, start: wps[0] };
}

/** Chemin du point (cellule k) jusqu'à la DZ : branches droites + statistiques d'exposition. */
export function tracePath(g, field, hide, kStart, mask = null) {
  const { prev, k0, H } = field;
  if (!Number.isFinite(field.dist[kStart])) return null;
  const cells = []; for (let k = kStart; k >= 0; k = k === k0 ? -1 : prev[k]) cells.push(k);
  if (cells[cells.length - 1] !== k0) return null;
  const seenOf = (k) => hide[k] < H;
  const wps = pullString(g, cells, seenOf, mask);
  return { ...profileAlong(g, wps, seenOf), cells, cost: field.dist[kStart] };
}

/**
 * Propositions d'itinéraires depuis le cercle de rayon startR autour de la DZ, vraiment différentes :
 * après chaque itinéraire retenu, ses abords (± 60 m, hors des 300 derniers mètres) coûtent 4 fois plus
 * pour le calcul du suivant, qui doit aussi partir à ≥ 50° des précédents.
 */
export function autoRoutes(g, hide, H, startR, count = 3, opts = {}) {
  const n = g.n, out = [], extra = new Float32Array(n * n).fill(1);
  const angDiff = (p, q) => { const d = Math.abs(p - q) % 360; return d > 180 ? 360 - d : d; };
  for (let it = 0; it < count; it++) {
    const field = costField(g, hide, H, [0, 0], { ...opts, extra: it ? extra : null });
    if (!field) break;
    const nA = Math.max(72, Math.ceil(2 * Math.PI * startR / g.res)), best = new Array(12).fill(null);
    for (let a = 0; a < nA; a++) {
      const t = 2 * Math.PI * a / nA, az = t * 180 / Math.PI;
      if (out.some((o) => angDiff(o.fromAz, az) < 50)) continue;
      const k = idxOf(g, startR * Math.sin(t), startR * Math.cos(t));
      if (k < 0 || !Number.isFinite(field.dist[k])) continue;
      const sec = Math.floor(a * 12 / nA), c = field.dist[k];
      if (!best[sec] || c < best[sec].c) best[sec] = { k, c, az };
    }
    const c = best.filter(Boolean).sort((p, q) => p.c - q.c)[0]; if (!c) break;
    const r = tracePath(g, field, hide, c.k, opts.mask); if (!r) break;
    out.push({ ...r, fromAz: c.az });
    // pénalise les abords de ce tracé pour le suivant
    const rad = Math.ceil(60 / g.res);
    for (const p of profileSamples(r.pts, g.res * 2)) {
      if (Math.hypot(p[0], p[1]) < 300) continue;
      const ci = Math.floor((g.half - p[1]) / g.res), cj = Math.floor((p[0] + g.half) / g.res);
      for (let di = -rad; di <= rad; di++) for (let dj = -rad; dj <= rad; dj++) {
        const i = ci + di, j = cj + dj; if (i < 0 || j < 0 || i >= n || j >= n || di * di + dj * dj > rad * rad) continue;
        extra[i * n + j] = 4;
      }
    }
  }
  return out;
}
function profileSamples(pts, step) {
  const out = [];
  for (let q = 1; q < pts.length; q++) {
    const [ax, ay] = pts[q - 1], [bx, by] = pts[q], ns = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / step));
    for (let s = 0; s <= ns; s++) out.push([ax + (bx - ax) * s / ns, ay + (by - ay) * s / ns]);
  }
  return out;
}

/** Croisements entre un tracé (pts du départ vers la DZ) et les lignes électriques. */
export function lineCrossings(pts, lines) {
  const out = []; let along = 0; const total = pts.reduce((s, p, q) => s + (q ? Math.hypot(p[0] - pts[q - 1][0], p[1] - pts[q - 1][1]) : 0), 0);
  for (let q = 1; q < pts.length; q++) {
    const [ax, ay] = pts[q - 1], [bx, by] = pts[q], seg = Math.hypot(bx - ax, by - ay);
    for (const l of lines || []) for (let m = 1; m < l.pts.length; m++) {
      const [cx, cy] = l.pts[m - 1], [ex, ey] = l.pts[m];
      const den = (bx - ax) * (ey - cy) - (by - ay) * (ex - cx); if (Math.abs(den) < 1e-9) continue;
      const t = ((cx - ax) * (ey - cy) - (cy - ay) * (ex - cx)) / den, u = ((cx - ax) * (by - ay) - (cy - ay) * (bx - ax)) / den;
      if (t >= 0 && t <= 1 && u >= 0 && u <= 1) out.push({ x: ax + t * (bx - ax), y: ay + t * (by - ay), kind: l.kind, src: l.src, toDz: total - (along + t * seg) });
    }
    along += seg;
  }
  // une même ligne peut être coupée par 2 segments voisins : on regroupe à < 10 m
  return out.sort((a, b) => b.toDz - a.toDz).filter((c, k, arr) => !arr.slice(0, k).some((o) => Math.hypot(o.x - c.x, o.y - c.y) < 10));
}
