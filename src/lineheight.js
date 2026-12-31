/** Hauteur des lignes électriques en 3D (calcul pur, testé dans test/lineheight.test.mjs). */

/** Hauteur supposée au-dessus du sol (m) quand la source n'en donne pas (Enedis). */
export const LINE_H = { BT: 8, HTA: 12, HTB: 30, '?': 10 };

/** Altitudes (m) aux sommets d'un tracé IGN [[x, y, z], …], ou null si une seule manque ou n'est qu'un remplissage (0, -1000). */
export function lineAlts(coords) {
  const zs = coords.map((c) => c[2]);
  return zs.length && zs.every((z) => Number.isFinite(z) && z > 1 && z < 5000) ? zs : null;
}

/**
 * Portions d'une ligne dans la fenêtre 3D, un point tous les 4 m au plus.
 * groundAlt(x, y) = altitude du sol (m), même référence que l.alt.
 * Renvoie [{ pts: [[x, y, hauteur au-dessus du sol]], supports: [[x, y, hauteur]], real }].
 * real : altitude IGN, relevée aux pylônes. Le câble est tracé tendu entre eux, donc au plus haut : en vrai il pend plus bas.
 * Une altitude incohérente avec le sol fait retomber toute la portion sur la hauteur supposée.
 */
export function lineRuns(l, inside, groundAlt) {
  const runs = []; let cur = null;
  const push = (x, y, z, vertex) => {
    if (!inside(x, y)) { cur = null; return; }
    if (!cur) { cur = { pts: [], supports: [] }; runs.push(cur); }
    const p = [x, y, z == null ? NaN : z - groundAlt(x, y)];
    cur.pts.push(p); if (vertex) cur.supports.push(p);
  };
  const alt = l.alt && l.alt.length === l.pts.length ? l.alt : null;
  l.pts.forEach(([x1, y1], k) => {
    if (k) {
      const [x0, y0] = l.pts[k - 1], n = Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 4);
      for (let q = 1; q < n; q++) { const t = q / n; push(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, alt && alt[k - 1] + (alt[k] - alt[k - 1]) * t); }
    }
    push(x1, y1, alt && alt[k], true);
  });
  for (const r of runs) {
    r.real = !!alt && r.pts.every((p) => p[2] > 2 && p[2] < 300);
    if (!r.real) for (const p of r.pts) p[2] = LINE_H[l.kind] || 10; // supports : mêmes points
  }
  return runs.filter((r) => r.pts.length > 1);
}

/**
 * Retire les doublons entre sources, par priorité : distributeurs (Enedis, régies), puis IGN, puis OSM (une ligne à moins de 8 m d'une source prioritaire).
 * Jamais entre lignes d'une même source (deux tronçons se touchent au même pylône), ni pour la haute tension IGN (les distributeurs n'en ont pas).
 */
export function mergeLines(lines) {
  const near = (a, b) => a.pts.some(([x, y]) => b.pts.some(([u, v]) => Math.hypot(x - u, y - v) < 8));
  let merged = [];
  const rank = (l) => (l.src === 'OSM' ? 2 : l.src === 'IGN' ? 1 : 0);
  for (const p of [0, 1, 2]) {
    const before = merged;
    merged = before.concat(lines.filter((l) => rank(l) === p && (p === 0 || (l.src === 'IGN' && l.kind === 'HTB') || !before.some((o) => near(l, o)))));
  }
  return merged;
}
