import assert from 'node:assert/strict';
import { linesWarning, obstacleQuality, reliefWarning } from '../src/relief.js';

const full = new Float32Array(100), holes = new Float32Array(100); holes.fill(NaN, 0, 20);
const warn = (...a) => reliefWarning({ mnh: a[1], source: '', obst: obstacleQuality(...a) });

assert.equal(warn(true, full), null, 'LiDAR complet : pas d\'avertissement');
assert.equal(warn(false, full).kind, 'coarse');
assert.equal(warn(false, null).kind, 'none');
assert.equal(warn(true, holes).kind, 'partial');
assert.match(warn(true, holes).title, /20 %/);
assert.match(warn(false, holes).text, /20 %/);
assert.match(warn(false, full, true).text, /serveur IGN/);
assert.doesNotMatch(warn(false, full).text, /serveur IGN/);
// DZ enregistrées par une ancienne version (sans `obst`)
assert.equal(reliefWarning({ mnh: full, source: 'RGE ALTI (sursol grossier)' }).kind, 'coarse');
assert.equal(reliefWarning({ mnh: null, source: 'RGE ALTI' }).kind, 'none');
assert.equal(reliefWarning({ mnh: full, source: 'LiDAR HD' }), null);
assert.equal(reliefWarning({ mnh: full, source: 'LiDAR HD (maille grossière)' }), null);
// lignes : jamais de silence quand une source n'a pas répondu
const st = (...ok) => ['BT', 'HTA', 'HTB IGN'].map((name, k) => ({ name, ok: ok[k] }));
assert.equal(linesWarning(null), null); assert.equal(linesWarning({ pending: true, failed: 1 }), null);
assert.equal(linesWarning({ failed: 0, status: st(true, true, true) }), null);
assert.match(linesWarning({ failed: 2, status: st(false, false, true) }).text, /les lignes basse tension \(BT\) et moyenne tension \(HTA\) manquent/);
assert.match(linesWarning({ failed: 1, status: st(false, true, true) }).text, /les lignes basse tension \(BT\) manquent/);
assert.match(linesWarning({ failed: 3 }).text, /toutes les lignes manquent/);
console.log('relief : OK');
