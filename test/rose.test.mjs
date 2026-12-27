import assert from 'node:assert';
import { nearestLineAz, roseSvg } from '../src/rose.js';
assert.equal(Math.round(nearestLineAz([{ pts: [[-100, -50], [100, -50]] }])), 180); // ligne est-ouest au sud
assert.equal(Math.round(nearestLineAz([{ pts: [[-100, -50], [100, -50]] }, { pts: [[30, -100], [30, 100]] }])), 90); // la plus proche gagne
assert.equal(nearestLineAz([]), null);
const sectors = Array.from({ length: 16 }, (_, k) => ({ az: k * 22.5, clear: k < 4 }));
const r = { settings: { approachLength: 100 }, sectors, R: 25, slope: 5, plane: { downAz: 90 }, bestAxis: { heading: 45 }, nearestLine: 50, verdict: 'favorable' };
const svg = roseSvg(r, { fromDeg: 300 }, [{ pts: [[-100, -50], [100, -50]] }]);
assert.equal(svg.match(/class="cl"/g).length, 4); assert.equal(svg.match(/class="bl"/g).length, 12);
assert.ok(/class="ligne"/.test(svg) && /class="vent"/.test(svg) && !/NaN|undefined/.test(svg));
assert.ok(!/class="ligne"/.test(roseSvg({ ...r, nearestLine: 900 }, null, [])));
console.log('rose OK');
