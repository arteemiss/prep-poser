import assert from 'node:assert';
import { findCandidates, distanceMap } from '../src/search.js';
import { analyse } from '../src/analysis.js';
const S = { diameter: 50, maxSlope: 10, groundTol: 0.5, gabaritHeight: 10, approachAngle: 8, approachLength: 100, lineBuffer: 30, rope: { enabled: false, maxHover: 15, margin: 3 } };
function grid(f, fh = () => 0, half = 300, res = 2) {
  const n = Math.round(2 * half / res), mnt = new Float32Array(n * n), mnh = new Float32Array(n * n);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const x = -half + (j + .5) * res, y = half - (i + .5) * res; mnt[i * n + j] = f(x, y); mnh[i * n + j] = fh(x, y); }
  return { n, res, half, mnt, mnh };
}
// distance
const m = new Uint8Array(25); m[12] = 1; const d = distanceMap(m, 5);
assert.equal(d[12], 0); assert.ok(Math.abs(d[0] - Math.SQRT2 * 2) < 1e-5); assert.equal(d[14], 2);
// forêt partout sauf une clairière de 45 m de rayon centrée (120, -80) : une seule proposition, au centre de la clairière
const forest = (x, y) => (Math.hypot(x - 120, y + 80) < 45 ? 0 : 18);
let r = findCandidates(grid(() => 100, forest), S, [], [], 280);
assert.equal(r.candidates.length, 1, JSON.stringify(r.stats));
let c = r.candidates[0]; assert.ok(Math.hypot(c.x - 120, c.y + 80) < 6, JSON.stringify(c)); assert.equal(c.kind, 'poser');
// une ligne qui traverse la clairière : plus rien
r = findCandidates(grid(() => 100, forest), S, [{ pts: [[0, -80], [300, -80]], kind: 'BT' }], [], 280);
assert.equal(r.candidates.length, 0);
// un lac dans la clairière : plus rien
const lake = [[[90, -110], [150, -110], [150, -50], [90, -50]]];
r = findCandidates(grid(() => 100, forest), S, [], lake, 280);
assert.equal(r.candidates.length, 0);
// pente 15° partout : rien au sol
const t15 = Math.tan(15 * Math.PI / 180);
r = findCandidates(grid((x) => 100 - x * t15), S, [], [], 200);
assert.equal(r.candidates.length, 0);
// pente 8° : dévers bien estimé, plusieurs zones séparées
const t8 = Math.tan(8 * Math.PI / 180);
r = findCandidates(grid((x, y) => 100 - y * t8), S, [], [], 200);
assert.ok(r.candidates.length >= 5); assert.ok(Math.abs(r.candidates[0].slope - 8) < 0.2, r.candidates[0].slope);
for (const a of r.candidates) for (const b of r.candidates) if (a !== b) assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= 75);
// muret / haies de 1,5 m partout (tous les 30 m) : rien au sol ; corde lisse cochée -> propositions corde
const hedges = (x, y) => (Math.abs(((x + 1000) % 30) - 15) < 1 ? 1.5 : 0);
r = findCandidates(grid(() => 100, hedges), S, [], [], 200);
assert.equal(r.candidates.length, 0);
r = findCandidates(grid(() => 100, hedges), { ...S, rope: { enabled: true, maxHover: 15, margin: 3 } }, [], [], 200);
assert.ok(r.candidates.length > 0 && r.candidates.every((k) => k.kind === 'corde'));
// cohérence avec le mode 1 sur la clairière
c = findCandidates(grid(() => 100, forest), S, [], [], 280).candidates[0];
const g2 = grid((x, y) => 100, (x, y) => forest(x + c.x, y + c.y), 40, 1);
assert.equal(analyse(g2, S).verdict, 'favorable');
console.log('search OK');
// autoroute (bande de 16 m de demi-largeur) au milieu d'une grande prairie : pas de proposition sur ou près de l'axe
{
  const g = grid(() => 100, () => 0, 300, 2);
  const free = findCandidates(g, S, [], [], 250, 20).candidates;
  assert.ok(free.some((k) => Math.abs(k.y) < 25));
  const r2 = findCandidates(g, S, [], [], 250, 20, [{ pts: [[-400, 0], [400, 0]], w: 16 }]).candidates;
  assert.ok(r2.length > 0 && r2.every((k) => Math.abs(k.y) > 25 + 16 - 2), JSON.stringify(r2.map((k) => k.y)));
  console.log('bandes OK');
}
