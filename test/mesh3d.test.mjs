import assert from 'node:assert';
import { axisLines, bilinear, buildRoof, rawMaxNear, smoothCanopy } from '../src/mesh3d.js';
const n = 60, res = 1, half = 30;
const grid = (f, ground = () => 100) => {
  const g = { n, res, half, mnt: new Float32Array(n * n), mnh: new Float32Array(n * n) };
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const x = -half + j + 0.5, y = half - i - 0.5; g.mnt[i * n + j] = ground(x, y); g.mnh[i * n + j] = f(x, y, i, j); }
  return g;
};
const area = (P) => Math.abs(P.reduce((s, p, k) => { const q = P[(k + 1) % P.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;

// forêt hérissée : dessus adouci, jamais très en dessous de la cime ; muret, mât et sol inchangés
let g = grid((x, y, i, j) => (x > 5 ? 12 + ((i * 7 + j * 13) % 5) : x === -20.5 && y === 0.5 ? 18 : y > 20 ? 0.8 : 0));
let s = smoothCanopy(g);
const rough = (f) => { let t = 0; for (let i = 20; i < 40; i++) for (let j = 45; j < 55; j++) t += Math.abs(f[i * n + j] - f[i * n + j + 1]); return t; };
assert.ok(rough(s) < rough(g.mnh) / 5);
for (let i = 5; i < 55; i++) for (let j = 40; j < 55; j++) assert.ok(s[i * n + j] > 12);
for (let k = 0; k < n * n; k++) if (k % n < 33) assert.equal(s[k], g.mnh[k]);
assert.equal(rawMaxNear(g, -19.5, 0.5, 2), 18);

// bâtiment oblique sur pente, toit à deux pans, avec cour et cheminée ; un arbre dépasse à côté
const sq = [[0, -15], [15, 0], [0, 15], [-15, 0]], hole = [[-3, -3], [3, -3], [3, 3], [-3, 3]], slope = (x) => 100 + x * 0.1;
const inside = (x, y) => Math.abs(x) + Math.abs(y) < 15 && !(Math.abs(x) < 3 && Math.abs(y) < 3);
g = grid((x, y) => (x === 7.5 && y === 0.5 ? 11 : inside(x, y) ? 8 - Math.abs(x - y) * 0.1 : x > 11 && x < 13 && y > 5 ? 20 : 0), slope);
const b = buildRoof(g, [sq, hole]);
const A = b.roof.reduce((t, p) => t + area(p), 0); assert.ok(Math.abs(A - (450 - 36)) < 14, 'surface ' + A);
for (const p of b.roof.flat()) assert.ok(p[2] - slope(p[0]) > 5 && p[2] - slope(p[0]) < 11.6);
assert.ok(Math.max(...b.roof.flat().map((p) => p[2] - slope(p[0]))) > 10.5, 'la cheminée reste');
for (const w of b.walls) assert.ok(w[2] - w[3] > 5 && w[6] - w[7] > 5);
const per = b.walls.reduce((t, w) => t + Math.hypot(w[4] - w[0], w[5] - w[1]), 0); assert.ok(Math.abs(per - (4 * Math.hypot(15, 15) + 24)) < 1e-3);
for (const k of b.cells) assert.ok(g.mnh[k] < 15, 'un arbre plus haut que le toit reste');
// toit et murs se touchent exactement
const key = (p) => p.map((v) => Math.round(v * 100) + 0).join(), edge = new Set(b.roof.flat().map(key));
assert.ok(b.walls.filter((w) => Math.abs(w[0]) + Math.abs(w[1]) > 14.9).every((w) => edge.has(key([w[0], w[1], w[2]]))));
assert.equal(buildRoof(grid(() => 0), [sq]), null); // démoli
assert.equal(buildRoof(g, [sq.map(([x, y]) => [x + 20, y])]), null); // coupé par le bord

// maillage : plus fin au centre, strictement croissant
const ax = axisLines(g, 2, { n: 40, res: 0.5, half: 10 });
assert.ok(ax.every((v, k) => !k || v > ax[k - 1])); assert.ok(ax.length > 55); assert.equal(axisLines(g, 1, null).length, n);
assert.ok(Math.abs(bilinear(g, g.mnt, 3.2, 1) - 100.32) < 1e-3);
console.log('mesh3d ok');
