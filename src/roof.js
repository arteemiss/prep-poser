/** Infos toit (mode « Poser sur toit ») : matériau BD TOPO, pente LiDAR, édicules = accès probable. */
import { cellXY } from './analysis.js';

const MAT = { 1: 'tuiles', 2: 'ardoises', 3: 'zinc/alu', 4: 'béton', 9: 'autre' };
export function decodeRoof(code) {
  const s = String(code ?? '').replace(/0/g, '');
  const names = [...new Set([...s].map((c) => MAT[c]).filter(Boolean))];
  return names.length ? names.join(' + ') : null;
}

export const inPoly = (x, y, ring) => {
  let ins = false;
  for (let a = 0, b = ring.length - 1; a < ring.length; b = a++) {
    const [xa, ya] = ring[a], [xb, yb] = ring[b];
    if ((ya > y) !== (yb > y) && x < (xb - xa) * (y - ya) / (yb - ya) + xa) ins = !ins;
  }
  return ins;
};

/**
 * Édicules sur le toit : amas de 3 à 40 m² qui dépassent le toit de 1,8 à 6 m (cage d'escalier, local technique).
 * Limité à l'emprise du bâtiment si on la connaît, sinon à 40 m autour du point.
 */
export function findEdicules(g, plane, ring) {
  const n = g.n, mask = new Uint8Array(n * n);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const [x, y] = cellXY(g, i, j);
    if (ring ? !inPoly(x, y, ring) : x * x + y * y > 1600) continue;
    const z = g.mnt[i * n + j] + (g.mnh ? Math.max(0, g.mnh[i * n + j] || 0) : 0) - plane.z(x, y);
    if (z > 1.8 && z < 6) mask[i * n + j] = 1;
  }
  const out = [], seen = new Uint8Array(n * n), area = g.res * g.res;
  for (let k = 0; k < n * n; k++) {
    if (!mask[k] || seen[k]) continue;
    const stack = [k]; seen[k] = 1; let cnt = 0, sx = 0, sy = 0;
    while (stack.length) {
      const c = stack.pop(), i = Math.floor(c / n), j = c % n; cnt++;
      const [x, y] = cellXY(g, i, j); sx += x; sy += y;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const ii = i + di, jj = j + dj, q = ii * n + jj;
        if (ii >= 0 && jj >= 0 && ii < n && jj < n && mask[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
      }
    }
    const a = cnt * area;
    if (a >= 3 && a <= 40) out.push({ x: sx / cnt, y: sy / cnt, area: a });
  }
  return out.sort((p, q) => Math.hypot(p.x, p.y) - Math.hypot(q.x, q.y)).slice(0, 6);
}
