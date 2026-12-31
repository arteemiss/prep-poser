import assert from 'node:assert';
import { lineAlts, lineRuns, mergeLines, LINE_H } from '../src/lineheight.js';
const inside = (x, y) => Math.abs(x) < 100 && Math.abs(y) < 100, flat = () => 150;

assert.deepEqual(lineAlts([[0, 0, 172], [1, 1, 180.5]]), [172, 180.5]);
assert.equal(lineAlts([[0, 0, 172], [1, 1]]), null);
assert.equal(lineAlts([[0, 0, 172], [1, 1, -1000]]), null);
assert.equal(lineAlts([[0, 0, 0], [1, 1, 0]]), null);

// pylônes hors fenêtre : la hauteur dans la fenêtre vient quand même des altitudes
const l = { pts: [[-300, 0], [300, 0]], alt: [170, 180], kind: 'HTB' };
let [r] = lineRuns(l, inside, flat);
assert.ok(r.real); assert.equal(r.supports.length, 0);
const mid = r.pts.reduce((a, b) => (Math.abs(b[0]) < Math.abs(a[0]) ? b : a));
assert.ok(Math.abs(mid[2] - 25) < 0.1);
// le câble reste droit au-dessus d'un creux du terrain
[r] = lineRuns(l, inside, (x) => (Math.abs(x) < 20 ? 120 : 150));
assert.ok(r.real && Math.max(...r.pts.map((p) => p[2])) > 50);
// altitude incohérente avec le sol, ou absente : hauteur supposée
[r] = lineRuns(l, inside, () => 400); assert.ok(!r.real); assert.ok(r.pts.every((p) => p[2] === LINE_H.HTB));
[r] = lineRuns({ pts: [[-50, 0], [50, 0]], kind: 'HTA' }, inside, flat);
assert.ok(!r.real); assert.deepEqual(r.supports.map((p) => p[2]), [12, 12]);
// une ligne qui sort puis rentre donne deux portions
assert.equal(lineRuns({ pts: [[-50, 0], [0, 300], [50, 0]], kind: 'BT' }, inside, flat).length, 2);
// doublons : deux tronçons IGN qui partent du même pylône restent, comme une HTB qui frôle un poteau Enedis
const L = (src, kind, ...pts) => ({ src, kind, pts });
const e = L('Enedis', 'HTA', [0, 0], [50, 0]), a = L('IGN', 'HTB', [2, 2], [300, 0]), b = L('IGN', 'HTB', [2, 2], [-300, 0]);
assert.deepEqual(mergeLines([a, e, b]), [e, a, b]);
assert.deepEqual(mergeLines([L('IGN', 'HTA', [1, 1], [50, 1]), e]), [e]);
console.log('lineheight ok');
