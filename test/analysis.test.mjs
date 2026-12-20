import { analyse, fitPlane } from '../src/analysis.js';
import assert from 'node:assert';
import { findEdicules, decodeRoof } from '../src/roof.js';
const S = { diameter: 50, maxSlope: 10, groundTol: 0.5, gabaritHeight: 10, approachAngle: 8, approachLength: 100, lineBuffer: 30, rope: { enabled: true, maxHover: 15, margin: 3 } };
function grid(f, fh = () => 0, half = 150, res = 1) {
  const n = Math.round(2 * half / res), mnt = new Float32Array(n * n), mnh = new Float32Array(n * n);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const x = -half + (j + .5) * res, y = half - (i + .5) * res; mnt[i * n + j] = f(x, y); mnh[i * n + j] = fh(x, y); }
  return { n, res, half, mnt, mnh };
}
// 1. terrain plat dégagé
let r = analyse(grid(() => 100), S, [], { fromDeg: 270 });
assert.equal(r.verdict, 'favorable'); assert.ok(r.slope < 0.01); assert.equal(r.bestAxis.heading, 270);
// 2. pente 15° vers l'est (descend vers l'est)
const t15 = Math.tan(15 * Math.PI / 180);
r = analyse(grid((x) => 100 - x * t15), S);
assert.ok(Math.abs(r.slope - 15) < 0.1, r.slope); assert.ok(Math.abs(r.plane.downAz - 90) < 1, r.plane.downAz);
assert.notEqual(r.verdict, 'favorable');
// 3. muret 1 m dans la zone -> corde lisse ok
r = analyse(grid(() => 100, (x, y) => (Math.abs(x - 5) < 0.6 && Math.abs(y) < 15 ? 1.2 : 0)), S);
assert.ok(r.obstacleInZone); assert.equal(r.verdict, 'corde'); assert.ok(r.rope.hover >= 4 && r.rope.hover <= 5, r.rope.hover);
// 4. arbre de 20 m dans la zone -> défavorable même en corde lisse (15 m max)
r = analyse(grid(() => 100, (x, y) => (Math.hypot(x, y - 10) < 4 ? 20 : 0)), S);
assert.equal(r.verdict, 'defavorable');
// 5. ligne qui traverse la zone
r = analyse(grid(() => 100), S, [{ pts: [[-200, 5], [200, 5]], kind: 'BT' }]);
assert.ok(r.lineInZone); assert.equal(r.verdict, 'defavorable');
// 6. forêt de 20 m au nord à 40 m du bord -> couloir N bloqué, S dégagé, vent du nord -> axe E/W ou S
r = analyse(grid(() => 100, (x, y) => (y > 65 ? 20 : 0)), S, [], { fromDeg: 0 });
assert.equal(r.sectors[0].clear, false); assert.equal(r.sectors[8].clear, true);
assert.equal(r.verdict, 'favorable'); assert.ok(r.bestAxis.both); assert.notEqual(r.bestAxis.heading, 0);
// 7. toit plat de 30 x 80 m à 12 m : au sol défavorable, sur toit avec zone 50 m -> vide ; zone 25 m -> favorable
const bld = (x, y) => (Math.abs(x) < 15 && Math.abs(y) < 40 ? 12 : 0);
r = analyse(grid(() => 100, bld), S);
assert.equal(r.verdict === 'favorable', false); assert.ok(r.warnings.some((w) => /toit/.test(w)));
r = analyse(grid(() => 100, bld), { ...S, roof: true, rope: { enabled: false } });
assert.ok(Math.abs(r.plane.z(0, 0) - 112) < 0.1, r.plane.z(0, 0)); assert.ok(r.voidArea > 100); assert.equal(r.verdict, 'defavorable');
assert.ok(r.freeDiameter >= 28 && r.freeDiameter <= 31, r.freeDiameter);
r = analyse(grid(() => 100, bld), { ...S, diameter: 25, roof: true, rope: { enabled: false } });
assert.equal(r.verdict, 'favorable', JSON.stringify(r.reasons));
// 8. cuvette : forêt haute tout autour à 30 m du bord -> aucun couloir ; favorable sans contrainte, défavorable avec
const bowl = (x, y) => (Math.hypot(x, y) > 55 ? 25 : 0);
r = analyse(grid(() => 100, bowl), { ...S, rope: { enabled: false } });
assert.equal(r.anyClearSector, false); assert.equal(r.verdict, 'favorable');
r = analyse(grid(() => 100, bowl), { ...S, requireCorridor: true, rope: { enabled: false } });
assert.equal(r.verdict, 'defavorable');
// 9. édicule 3 x 4 m, +3 m sur le toit -> repéré ; matériaux
const bld2 = (x, y) => (Math.abs(x - 6) < 1.5 && Math.abs(y - 10) < 2 ? 15 : bld(x, y));
r = analyse(grid(() => 100, bld2), { ...S, diameter: 20, roof: true, rope: { enabled: false } });
const ed = findEdicules(grid(() => 100, bld2), r.plane, [[-15, -40], [15, -40], [15, 40], [-15, 40]]);
assert.equal(ed.length, 1); assert.ok(Math.abs(ed[0].x - 6) < 1 && Math.abs(ed[0].y - 10) < 1);
assert.equal(decodeRoof('10'), 'tuiles'); assert.equal(decodeRoof('24'), 'ardoises + béton'); assert.equal(decodeRoof('00'), null);
{ // mâts LiDAR : un lampadaire isolé détecté, un arbre (houppier large) ignoré
  const { findPoles } = await import('../src/roof.js');
  const n = 100, res = 1, half = 50, mnh = new Float32Array(n * n);
  const set = (x, y, h) => { const j = Math.floor((x + half) / res), i = Math.floor((half - y) / res); mnh[i * n + j] = h; };
  set(10, 10, 8);
  for (let dx = -3; dx <= 3; dx++) for (let dy = -3; dy <= 3; dy++) set(-20 + dx, -15 + dy, 9 - Math.hypot(dx, dy));
  const p = findPoles({ n, res, half, mnh });
  assert.equal(p.length, 1); assert.ok(Math.abs(p[0].x - 10.5) < 1 && Math.abs(p[0].h - 8) < 0.01);
}
console.log('analysis OK', r.bestAxis, r.freeDiameter);
