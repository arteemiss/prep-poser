import assert from 'node:assert/strict';
import { obstacleQuality, reliefWarning } from '../src/relief.js';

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
console.log('relief : OK');
