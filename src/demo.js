/** Données fictives (?demo dans l'adresse) : permet d'essayer l'app sans réseau. */
export function demoData(half, res = 1, roof = false) {
  const n = Math.round(2 * half / res), mnt = new Float32Array(n * n), mnh = new Float32Array(n * n);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const x = -half + (j + .5) * res, y = half - (i + .5) * res;
    mnt[i * n + j] = 600 + 0.06 * x + 0.03 * y + 4 * Math.sin(x / 60) * Math.cos(y / 70);
    let h = 0;
    if (y > 70 && x > -40) h = 14 + 4 * Math.sin(x / 7) * Math.cos(y / 5);           // bois au nord
    if (Math.abs(x + 75) < 9 && Math.abs(y + 20) < 6) h = 7;                          // maison
    if (Math.abs(x - 60) < 6 && Math.abs(y - 35) < 6) h = 9;                          // grange
    if (roof && Math.abs(x) < 30 && Math.abs(y) < 22) h = (Math.abs(x - 18) < 2 && Math.abs(y - 10) < 2.5) ? 15.5 : 12; // immeuble à toit plat + cage d'escalier
    mnh[i * n + j] = Math.max(0, h);
  }
  const lines = [{ pts: [[-half, -60], [half, -45]], kind: 'HTA', src: 'démo' }];
  const wind = { fromDeg: 300, speedKt: 12, levels: [{ h: 10, dir: 290, speed: 9 }, { h: 100, dir: 305, speed: 16 }] };
  const lamps = [[-60, -35], [-30, -38], [0, -41], [30, -44], [60, -47], [-20, 10]].map(([x, y], k) => ({ x, y, h: k === 5 ? 10 : 8, known: k === 5 }));
  return { grid: { n, res, half, mnt, mnh, source: 'démo (fictif)' }, linesInfo: { lines, failed: 0, total: 1 }, wind, lamps };
}
