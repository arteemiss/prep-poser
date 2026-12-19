/**
 * Calculs de la zone de poser. Fonctions pures (testables sans navigateur).
 *
 * Grille : carré de n x n cellules de `res` mètres, centré sur le point étudié.
 * Ligne 0 = nord. Repère local : x vers l'est, y vers le nord, en mètres.
 *   mnt : altitude du sol (m)            mnh : hauteur du sursol (bâti, arbres…) au-dessus du sol (m)
 * Valeurs manquantes = NaN.
 */

function centerHeight(g) { const k = Math.floor(g.n / 2); return g.mnh[k * g.n + k] || 0; }
function medianAround(g, r) {
  const v = [];
  for (let i = 0; i < g.n; i++) for (let j = 0; j < g.n; j++) {
    const [x, y] = cellXY(g, i, j); if (x * x + y * y > r * r) continue;
    const z = g.mnt[i * g.n + j]; if (Number.isFinite(z)) v.push(z);
  }
  v.sort((a, b) => a - b); return v.length ? v[v.length >> 1] : NaN;
}

export const cellXY = (g, i, j) => [-g.half + (j + 0.5) * g.res, g.half - (i + 0.5) * g.res];
export const sample = (g, arr, x, y) => {
  const j = Math.floor((x + g.half) / g.res), i = Math.floor((g.half - y) / g.res);
  if (i < 0 || j < 0 || i >= g.n || j >= g.n) return NaN;
  return arr[i * g.n + j];
};

/** Plan des moindres carrés z = a·x + b·y + c sur le disque de rayon r. */
export function fitPlane(g, r, keep = null) {
  let sx = 0, sy = 0, sz = 0, sxx = 0, syy = 0, sxy = 0, sxz = 0, syz = 0, k = 0;
  for (let i = 0; i < g.n; i++) for (let j = 0; j < g.n; j++) {
    const [x, y] = cellXY(g, i, j);
    if (x * x + y * y > r * r) continue;
    const z = g.mnt[i * g.n + j];
    if (!Number.isFinite(z) || (keep && !keep(z))) continue;
    sx += x; sy += y; sz += z; sxx += x * x; syy += y * y; sxy += x * y; sxz += x * z; syz += y * z; k++;
  }
  if (k < 10) return null;
  // centré : on résout le système 3x3 par Cramer
  const M = [[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, k]], V = [sxz, syz, sz];
  const det = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const D = det(M);
  if (Math.abs(D) < 1e-9) return null;
  const col = (c) => M.map((row, idx) => row.map((v, jdx) => (jdx === c ? V[idx] : v)));
  const a = det(col(0)) / D, b = det(col(1)) / D, c = det(col(2)) / D;
  const slopeDeg = Math.atan(Math.hypot(a, b)) * 180 / Math.PI;
  // azimut de la descente (vers où ça penche), 0 = nord, sens horaire
  const downAz = (Math.atan2(-a, -b) * 180 / Math.PI + 360) % 360;
  return { a, b, c, slopeDeg, downAz, z: (x, y) => a * x + b * y + c, count: k };
}

/** Pente locale max (sur ~2 m) dans le disque, en degrés : repère murets, talus, fossés. */
export function maxLocalSlope(g, r) {
  let max = 0; const step = Math.max(1, Math.round(2 / g.res)), d = step * g.res;
  for (let i = step; i < g.n - step; i++) for (let j = step; j < g.n - step; j++) {
    const [x, y] = cellXY(g, i, j);
    if (x * x + y * y > r * r) continue;
    const zx = (g.mnt[i * g.n + j + step] - g.mnt[i * g.n + j - step]) / (2 * d);
    const zy = (g.mnt[(i - step) * g.n + j] - g.mnt[(i + step) * g.n + j]) / (2 * d);
    const s = Math.atan(Math.hypot(zx, zy)) * 180 / Math.PI;
    if (s > max) max = s;
  }
  return max;
}

/** Hauteur du point le plus haut (sol + sursol) au-dessus du plan, à la cellule. */
const surfaceAbovePlane = (g, plane, i, j) => {
  const t = g.mnt[i * g.n + j]; if (!Number.isFinite(t)) return NaN;
  const h = g.mnh ? g.mnh[i * g.n + j] : 0;
  const [x, y] = cellXY(g, i, j);
  return t + (Number.isFinite(h) ? Math.max(0, h) : 0) - plane.z(x, y);
};

/** Distance d'un point à un segment (repère local). */
export function distPointSeg(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
  let t = L2 ? ((px - ax) * dx + (py - ay) * dy) / L2 : 0; t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Le segment AB coupe-t-il le rectangle-couloir (azimut az, de r0 à r1, demi-largeur w) ? */
function segHitsCorridor(ax, ay, bx, by, az, r0, r1, w) {
  const rad = az * Math.PI / 180, ux = Math.sin(rad), uy = Math.cos(rad); // axe du couloir
  // on échantillonne le segment (assez fin pour des couloirs de quelques dizaines de mètres)
  const L = Math.hypot(bx - ax, by - ay), steps = Math.max(2, Math.ceil(L / 2));
  for (let s = 0; s <= steps; s++) {
    const x = ax + (bx - ax) * s / steps, y = ay + (by - ay) * s / steps;
    const along = x * ux + y * uy, across = -x * uy + y * ux;
    if (along >= r0 && along <= r1 && Math.abs(across) <= w) return true;
  }
  return false;
}

/**
 * Analyse complète.
 * @param g grille (mnt obligatoire, mnh optionnel)
 * @param s réglages : diameter, maxSlope, groundTol, gabaritHeight, approachAngle, approachLength,
 *                     lineBuffer, rope:{enabled, maxHover, margin}
 * @param lines [{pts:[[x,y],…], kind:'BT'|'HTA'|'HTB'|'?' , src}]
 * @param wind {fromDeg, speedKt} ou null
 */
export function analyse(g, s, lines = [], wind = null) {
  const R = s.diameter / 2;
  // Poser sur toit : la « surface » devient le MNS (sol + bâti), le plan est ajusté sur le toit seulement
  // (points proches de la hauteur du toit au point touché), et ce qui est nettement plus bas = vide (bord du toit).
  const roof = !!s.roof;
  const onBuilding = g.mnh ? centerHeight(g) : 0;
  if (roof) {
    if (!g.mnh) return { ok: false, error: 'Hauteur des bâtiments indisponible ici : poser sur toit impossible à étudier.' };
    const mns = new Float32Array(g.n * g.n);
    for (let k = 0; k < mns.length; k++) mns[k] = g.mnt[k] + (g.mnh[k] > 0 ? g.mnh[k] : 0);
    g = { ...g, mnt: mns, mnh: null };
  }
  let keep = null;
  if (roof) {
    const ref = medianAround(g, 4);
    keep = (z) => Math.abs(z - ref) < 2.5;
  }
  const plane = fitPlane(g, R, keep) || (roof ? fitPlane(g, Math.min(R, 6), keep) : null);
  if (!plane) return { ok: false, error: 'Pas de données de relief exploitables à cet endroit.' };
  const res = { ok: true, plane, R, settings: s, reasons: [], warnings: [], roof, onBuilding };

  res.slope = plane.slopeDeg;
  res.localSlope = maxLocalSlope(g, R);

  // --- obstacles dans la zone (au-dessus du plan) ---
  let obstCells = 0, obstMax = 0, ropeMax = 0, roughness = 0;
  const zc = plane.z(0, 0);
  for (let i = 0; i < g.n; i++) for (let j = 0; j < g.n; j++) {
    const [x, y] = cellXY(g, i, j); if (x * x + y * y > R * R) continue;
    const h = surfaceAbovePlane(g, plane, i, j); if (!Number.isFinite(h)) continue;
    const dz = Math.abs(g.mnt[i * g.n + j] - plane.z(x, y)); if (dz > roughness) roughness = dz;
    if (h > s.groundTol) { obstCells++; if (h > obstMax) obstMax = h; }
    // pour la corde lisse : hauteur au-dessus du sol au centre de la zone
    const hc = h + plane.z(x, y) - zc; if (hc > ropeMax) ropeMax = hc;
  }
  const cellArea = g.res * g.res;
  res.obstacleArea = obstCells * cellArea;
  res.obstacleMax = obstMax;
  res.roughness = roughness;
  // on ignore 1 m² isolé (bruit LiDAR, piquet)
  res.obstacleInZone = res.obstacleArea > 1.0;

  // vide sous la zone (bord du toit) et diamètre réellement dégagé autour du centre
  let voidCells = 0, freeR = R * 3;
  const lim = Math.min(g.half, R * 3);
  for (let i = 0; i < g.n; i++) for (let j = 0; j < g.n; j++) {
    const [x, y] = cellXY(g, i, j); const d = Math.hypot(x, y); if (d > lim || (d >= freeR && d > R)) continue;
    const h = surfaceAbovePlane(g, plane, i, j); if (!Number.isFinite(h)) continue;
    const isVoid = roof && h < -1.5;
    if (isVoid && d <= R) voidCells++;
    if ((isVoid || h > s.groundTol) && d < freeR) freeR = d;
  }
  res.voidArea = voidCells * cellArea;
  res.freeDiameter = 2 * Math.max(0, freeR - g.res / 2);

  // --- lignes électriques ---
  res.lines = lines.map((l) => {
    let d = Infinity;
    for (let k = 1; k < l.pts.length; k++) d = Math.min(d, distPointSeg(0, 0, ...l.pts[k - 1], ...l.pts[k]));
    if (l.pts.length === 1) d = Math.hypot(...l.pts[0]);
    return { ...l, dist: d };
  });
  res.lineInZone = res.lines.some((l) => l.dist <= R);
  res.lineNear = res.lines.filter((l) => l.dist > R && l.dist <= R + s.lineBuffer);
  res.nearestLine = res.lines.reduce((m, l) => Math.min(m, l.dist), Infinity);

  // --- couloirs d'approche / départ : 16 directions ---
  const tanA = Math.tan(s.approachAngle * Math.PI / 180);
  const sectors = [];
  for (let k = 0; k < 16; k++) {
    const az = k * 22.5, rad = az * Math.PI / 180, ux = Math.sin(rad), uy = Math.cos(rad);
    let worst = -Infinity, blockedBy = null;
    // échantillonnage du couloir : largeur = diamètre de la zone, de R à R + longueur
    for (let along = R; along <= R + s.approachLength; along += g.res) {
      for (let across = -R; across <= R; across += g.res) {
        const x = along * ux - across * uy, y = along * uy + across * ux;
        const j = Math.floor((x + g.half) / g.res), i = Math.floor((g.half - y) / g.res);
        if (i < 0 || j < 0 || i >= g.n || j >= g.n) continue;
        const h = surfaceAbovePlane(g, plane, i, j); if (!Number.isFinite(h)) continue;
        // hauteur relative au centre de la zone (le plan peut pencher)
        const hRel = h + plane.z(x, y) - zc;
        const allowed = (along - R) * tanA + s.groundTol;
        const pen = hRel - allowed;
        if (pen > worst) { worst = pen; }
      }
    }
    if (worst > 0) blockedBy = 'obstacle';
    for (const l of res.lines) {
      for (let p = 1; p < l.pts.length && !blockedBy; p++) {
        if (segHitsCorridor(...l.pts[p - 1], ...l.pts[p], az, R * 0.5, R + s.approachLength, R)) blockedBy = 'ligne';
      }
    }
    sectors.push({ az, clear: !blockedBy, blockedBy, penetration: Math.max(0, worst) });
  }
  res.sectors = sectors;

  // --- axe conseillé : approche face au vent ---
  // un axe = départ vers az, approche depuis az+180 : les deux couloirs doivent être dégagés
  const axes = [];
  for (let k = 0; k < 16; k++) {
    const dep = sectors[k], app = sectors[(k + 8) % 16];
    axes.push({ heading: dep.az, both: dep.clear && app.clear, depClear: dep.clear, appClear: app.clear });
  }
  res.axes = axes;
  const angDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
  const pick = (list) => {
    if (!list.length) return null;
    if (!wind) return list[0];
    return list.slice().sort((p, q) => angDiff(p.heading, wind.fromDeg) - angDiff(q.heading, wind.fromDeg))[0];
  };
  res.bestAxis = pick(axes.filter((a) => a.both)) || pick(axes.filter((a) => a.depClear || a.appClear));
  if (res.bestAxis && wind) res.bestAxis.windOffset = angDiff(res.bestAxis.heading, wind.fromDeg);
  res.anyClearSector = sectors.some((x) => x.clear);

  // --- verdict poser ---
  const okSlope = res.slope <= s.maxSlope;
  if (!okSlope) res.reasons.push(`Dévers ${res.slope.toFixed(1)}° > ${s.maxSlope}° max`);
  if (res.obstacleInZone) res.reasons.push(`Obstacle dans la zone (≈${Math.round(res.obstacleArea)} m², jusqu'à ${res.obstacleMax.toFixed(1)} m)`);
  if (res.lineInZone) res.reasons.push('Ligne électrique au-dessus de la zone');
  if (roof && res.voidArea > 2) res.reasons.push(`Zone plus grande que le toit (≈${Math.round(res.voidArea)} m² dans le vide)`);
  if (!roof && onBuilding > 3) res.warnings.push(`Point touché sur un bâtiment ou un arbre (${onBuilding.toFixed(0)} m) : essayer « Poser sur le toit »`);
  // contrainte de couloir optionnelle (réglage) : sans elle, approche/départ vertical supposé possible
  if (!res.anyClearSector) (s.requireCorridor ? res.reasons : res.warnings).push(s.requireCorridor ? 'Aucun couloir d\'approche dégagé' : 'Aucun couloir d\'approche dégagé : approche et départ verticaux');
  if (res.localSlope > s.maxSlope + 15 && okSlope && !res.obstacleInZone) res.warnings.push(`Rupture de pente locale (${res.localSlope.toFixed(0)}°) : talus, fossé ou muret possible`);
  if (res.lineNear.length) res.warnings.push(`Ligne électrique à ${Math.round(res.nearestLine)} m du centre`);
  if (!g.mnh) res.warnings.push('Hauteur des obstacles (bâti, arbres) indisponible ici : vérifier visuellement');
  if (res.bestAxis && !res.bestAxis.both) res.warnings.push('Pas d\'axe dégagé des deux côtés : approche et départ par des directions différentes');
  if (res.bestAxis && wind && res.bestAxis.windOffset > 45) res.warnings.push(`Meilleur axe dégagé à ${Math.round(res.bestAxis.windOffset)}° du vent`);
  const canLand = res.reasons.length === 0;

  // --- corde lisse ---
  res.rope = null;
  if (s.rope && s.rope.enabled) {
    const need = ropeMax + s.rope.margin;
    const hover = Math.max(0, Math.round(need * 2) / 2);
    const feasible = !res.lineInZone && (res.anyClearSector || !s.requireCorridor) && need <= s.rope.maxHover;
    res.rope = { needHover: need, hover, feasible };
  }

  res.verdict = canLand ? 'favorable' : (res.rope && res.rope.feasible ? 'corde' : 'defavorable');
  return res;
}
