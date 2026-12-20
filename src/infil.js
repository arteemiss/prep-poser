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
export function viewshed(g, ox, oy, eyeH = 2, onTop = false, baseZ = null) {
  const n = g.n, res = g.res, mns = g.mns || surfaceOf(g);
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
      const se = s - d * d * curv;
      const h = obsZ + maxTan * d - se;
      if (h < hide[k]) hide[k] = h;
      const tn = (se - obsZ) / d; if (tn > maxTan) maxTan = tn;
    }
  }
  for (let k = 0; k < hide.length; k++) if (hide[k] === Infinity) hide[k] = -Infinity; // jamais atteinte : vue (prudence)
  return { hide, obsZ };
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
  const maxR = opts.maxR || g.half, K = opts.exposeK ?? 25, linePen = opts.linePen ?? 150, lm = opts.mask || null;
  const dist = new Float64Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1);
  const k0 = idxOf(g, dz[0], dz[1]); if (k0 < 0) return null;
  const fac = new Float32Array(N), inside = new Uint8Array(N);
  for (let k = 0; k < N; k++) {
    const [x, y] = xyOf(g, k), r = Math.hypot(x - dz[0], y - dz[1]);
    inside[k] = r <= maxR ? 1 : 0;
    fac[k] = hide[k] < H ? 1 + K * (0.5 + 0.5 * Math.min(1, r / maxR)) : 1;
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

/** Simplification Douglas-Peucker. */
function simplify(pts, tol) {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const st = [[0, pts.length - 1]];
  while (st.length) {
    const [a, b] = st.pop(); let md = 0, mi = -1;
    const [ax, ay] = pts[a], [bx, by] = pts[b], L = Math.hypot(bx - ax, by - ay) || 1e-9;
    for (let k = a + 1; k < b; k++) { const d = Math.abs((bx - ax) * (ay - pts[k][1]) - (ax - pts[k][0]) * (by - ay)) / L; if (d > md) { md = d; mi = k; } }
    if (md > tol) { keep[mi] = 1; st.push([a, mi], [mi, b]); }
  }
  return pts.filter((_, k) => keep[k]);
}

/** Chemin du point (cellule k) jusqu'à la DZ, avec statistiques d'exposition. */
export function tracePath(g, field, hide, kStart) {
  const { prev, k0, H } = field;
  if (!Number.isFinite(field.dist[kStart])) return null;
  const cells = []; for (let k = kStart; k >= 0; k = k === k0 ? -1 : prev[k]) cells.push(k);
  if (cells[cells.length - 1] !== k0) return null;
  const pts = cells.map((k) => xyOf(g, k)), seen = cells.map((k) => hide[k] < H);
  let total = 0; const cum = [0];
  for (let q = 1; q < pts.length; q++) { total += Math.hypot(pts[q][0] - pts[q - 1][0], pts[q][1] - pts[q - 1][1]); cum.push(total); }
  let exposed = 0;
  for (let q = 1; q < pts.length; q++) if (seen[q] || seen[q - 1]) exposed += (cum[q] - cum[q - 1]) * ((seen[q] ? 0.5 : 0) + (seen[q - 1] ? 0.5 : 0));
  const first = seen.indexOf(true);
  const revealAt = first < 0 ? 0 : total - cum[first]; // distance restante jusqu'à la DZ quand on est vu pour la 1re fois
  let lastHidden = seen.length - 1; while (lastHidden >= 0 && seen[lastHidden]) lastHidden--;
  const finalExposed = lastHidden < 0 ? total : total - cum[lastHidden]; // exposé sans interruption jusqu'à la DZ
  // tronçons masqué / vu, simplifiés séparément
  const runs = []; let cur = null;
  for (let q = 0; q < pts.length; q++) {
    if (!cur || cur.seen !== seen[q]) { const p = cur ? [cur.pts[cur.pts.length - 1]] : []; cur = { seen: seen[q], pts: p }; runs.push(cur); }
    cur.pts.push(pts[q]);
  }
  for (const r of runs) r.pts = simplify(r.pts, g.res * 1.2);
  // cap d'arrivée sur les 150 derniers mètres
  let qa = pts.length - 1; while (qa > 0 && total - cum[qa] < 150) qa--;
  const [ax, ay] = pts[qa], [bx, by] = pts[pts.length - 1];
  const arrival = (Math.atan2(bx - ax, by - ay) * 180 / Math.PI + 360) % 360;
  return { cells, pts: simplify(pts, g.res * 1.2), runs, length: total, exposed, revealAt, finalExposed, arrival, start: pts[0], cost: field.dist[kStart] };
}

/**
 * Propositions d'itinéraires depuis le cercle de rayon startR autour de la DZ :
 * meilleur départ par secteur de 30°, puis les moins coûteux bien séparés (≥ 50°) et pas en double.
 */
export function autoRoutes(g, field, hide, startR, count = 3) {
  const [dx, dy] = xyOf(g, field.k0);
  const best = new Array(12).fill(null), nA = Math.max(72, Math.ceil(2 * Math.PI * startR / g.res));
  for (let a = 0; a < nA; a++) {
    const t = 2 * Math.PI * a / nA, k = idxOf(g, dx + startR * Math.sin(t), dy + startR * Math.cos(t));
    if (k < 0 || !Number.isFinite(field.dist[k])) continue;
    const sec = Math.floor(a * 12 / nA), c = field.dist[k];
    if (!best[sec] || c < best[sec].c) best[sec] = { k, c, az: t * 180 / Math.PI };
  }
  const cand = best.filter(Boolean).sort((p, q) => p.c - q.c), out = [];
  const angDiff = (p, q) => { const d = Math.abs(p - q) % 360; return d > 180 ? 360 - d : d; };
  for (const c of cand) {
    if (out.length >= count) break;
    if (out.some((o) => angDiff(o.az, c.az) < 50)) continue;
    const r = tracePath(g, field, hide, c.k); if (!r) continue;
    // même chemin qu'une proposition déjà retenue sur plus de 70 % : on l'écarte
    const dup = out.some((o) => { const s = new Set(o.route.cells); let k = 0; for (const x of r.cells) if (s.has(x)) k++; return k > 0.7 * r.cells.length; });
    if (dup) continue;
    out.push({ az: c.az, route: r });
  }
  return out.map((o) => ({ ...o.route, fromAz: o.az }));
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
