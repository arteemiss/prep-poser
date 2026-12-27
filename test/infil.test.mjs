import assert from 'node:assert';
import { viewshed, robustViewshed, openSurface, flightEnvelope, hideOverEnvelope, surfaceOf, costField, autoRoutes, tracePath, lineCrossings, lineMask } from '../src/infil.js';

function grid(f, fh = () => 0, half = 400, res = 4) {
  const n = Math.round(2 * half / res), mnt = new Float32Array(n * n), mnh = new Float32Array(n * n);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const x = -half + (j + .5) * res, y = half - (i + .5) * res; mnt[i * n + j] = f(x, y); mnh[i * n + j] = fh(x, y); }
  return { n, res, half, mnt, mnh };
}
const at = (g, a, x, y) => a[Math.floor((g.half - y) / g.res) * g.n + Math.floor((x + g.half) / g.res)];

// plaine : tout est vu ; la hauteur de masquage est négative partout
let g = grid(() => 100);
let v = viewshed(g, 0, 0, 2);
assert.ok(at(g, v.hide, 300, 0) < 0 && at(g, v.hide, -200, 250) < 0);

// mur de 30 m à x = 100 (de y=-400 à 400) : derrière, on est caché jusqu'à ~ une hauteur qui croît avec la distance
const wall = (x) => (x > 100 && x < 110 ? 30 : 0);
g = grid(() => 100, wall);
v = viewshed(g, 0, 0, 2);
assert.ok(at(g, v.hide, 50, 0) < 0, 'devant le mur : vu');
const h200 = at(g, v.hide, 200, 0), h350 = at(g, v.hide, 350, 0);
// théorie : yeux à 102 m, sommet du mur 130 m à 100 m → tangente 0,28 ; à 200 m caché sous 102 + 0,28 × 200 − 100 = 58 m
assert.ok(Math.abs(h200 - 58) < 4, 'h200=' + h200);
assert.ok(h350 > h200 && h350 > 60, 'h350=' + h350);

// itinéraire : observateur sur la DZ (0,0) ; un mur de 25 m à x≈150 qui laisse une brèche (vue) en y∈[-20,20]
const wallGap = (x, y) => (x > 150 && x < 160 && Math.abs(y) > 20 ? 25 : 0);
g = grid(() => 100, wallGap);
v = viewshed(g, 0, 0, 2);
const f = costField(g, v.hide, 15, [0, 0], { maxR: 380 });
// départ à l'est, caché derrière le mur : le chemin reste derrière le mur, évite la brèche et n'est vu qu'en le franchissant
const k = Math.floor((g.half - 100) / g.res) * g.n + Math.floor((350 + g.half) / g.res);
const r = tracePath(g, f, v.hide, k);
assert.ok(r.legs.length <= 6, 'branches droites, pas d\'escalier : ' + r.legs.length);
for (const l of r.legs) assert.ok(l.heading >= 0 && l.heading < 360 && l.length > 0);
assert.ok(r && r.length > 340, 'longueur ' + (r && r.length));
assert.ok(r.revealAt < 175, 'vu seulement près de la DZ : ' + r.revealAt);
const direct = 350 * 1; // une ligne droite serait vue sur toute la longueur
assert.ok(r.exposed < direct * 0.75, 'exposition ' + r.exposed);

// propositions automatiques : plusieurs directions, séparées
const routes = autoRoutes(g, v.hide, 15, 360, 3, { maxR: 380 });
assert.ok(routes.length >= 2, 'routes ' + routes.length);
for (let a = 0; a < routes.length; a++) for (let b = a + 1; b < routes.length; b++) {
  const d = Math.abs(routes[a].fromAz - routes[b].fromAz) % 360; assert.ok(Math.min(d, 360 - d) >= 50);
}
// la meilleure arrive par derrière le mur (est) : elle n'est vue qu'à la fin
assert.ok(routes[0].revealAt <= routes[routes.length - 1].revealAt + 1);

// arbre fin isolé (1 cellule) entre l'observateur et la cible : ignoré par la visibilité prudente ; un bois large masque toujours
const tree = (x, y) => (Math.abs(x - 102) < 1 && Math.abs(y - 2) < 1 ? 20 : 0); // une seule cellule de 4 m
g = grid(() => 100, tree);
assert.ok(at(g, viewshed(g, 0, 0, 2).hide, 202, 2) > 10, 'sans prudence, l\'arbre masque');
let rv = robustViewshed(g, 0, 0, { eyeH: 2, move: 5, minWidth: 8 });
assert.ok(at(g, rv.hide, 202, 2) < 0, 'arbre fin ignoré : ' + at(g, rv.hide, 202, 2));
const wood = (x, y) => (x > 100 && x < 160 ? 20 : 0);
g = grid(() => 100, wood);
rv = robustViewshed(g, 0, 0, { eyeH: 2, move: 5, minWidth: 8 });
assert.ok(at(g, rv.hide, 250, 0) > 15, 'bois large : masque ' + at(g, rv.hide, 250, 0));
// un pas de côté de 5 m révèle ce qui était juste caché par le coin d'un mur
const corner = (x, y) => (x > 50 && x < 70 && y > 2 && y < 60 ? 30 : 0);
g = grid(() => 100, corner);
const strict = at(g, viewshed(g, 0, 0, 2).hide, 302, 30), prud = at(g, robustViewshed(g, 0, 0, { move: 5, minWidth: 0 }).hide, 302, 30);
assert.ok(strict > 10 && prud < 0, `coin de mur : strict ${strict}, prudent ${prud}`);

// enveloppe de vol : jamais sous le sursol, lisse au-dessus d'un arbre isolé
g = grid(() => 100, tree); g.mns = surfaceOf(g);
const env = flightEnvelope(g, 20);
for (let q = 0; q < env.length; q++) assert.ok(env[q] >= g.mns[q] - 1e-3);
assert.ok(at(g, env, 114, 2) > 108, 'enveloppe élargie autour de l\'arbre');
const he = hideOverEnvelope(new Float32Array(env.length).fill(5), g.mns, env);
assert.ok(at(g, he, 102, 2) <= 5 && at(g, he, 300, 300) === 5);

// croisement de ligne
const cr = lineCrossings([[0, -100], [0, 100]], [{ pts: [[-50, 20], [50, 20]], kind: 'HTA', src: 't' }]);
assert.equal(cr.length, 1); assert.ok(Math.abs(cr[0].y - 20) < 1e-6 && Math.abs(cr[0].toDz - 80) < 1e-6);
assert.equal(lineMask(g, [{ pts: [[-50, 20], [50, 20]] }]).reduce((s, x) => s + x, 0) >= 25, true);

// performance : 800 × 800 cellules en un temps raisonnable
g = grid((x, y) => 100 + 20 * Math.sin(x / 90) * Math.cos(y / 120), (x, y) => ((x * 7 + y * 13) % 97 > 80 ? 12 : 0), 1600, 4);
let t0 = performance.now(); v = viewshed(g, 300, -200, 2); const tv = performance.now() - t0;
t0 = performance.now(); g.mns = surfaceOf(g); v = robustViewshed(g, 300, -200, {}); const tr = performance.now() - t0;
t0 = performance.now(); const rr = autoRoutes(g, v.hide, 20, 1500, 3, { maxR: 1580 }); const ta = performance.now() - t0;
console.log(`infil ok · 800² : visibilité ${tv.toFixed(0)} ms, prudente ${tr.toFixed(0)} ms, ${rr.length} itinéraires ${ta.toFixed(0)} ms (branches ${rr.map((r) => r.legs.length).join('/')})`);
