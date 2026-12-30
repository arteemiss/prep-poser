/**
 * Rose de poser : la DZ vue de dessus, nord en haut. Tout ce qui a une direction s'y lit d'un coup d'œil :
 * 16 couloirs (plein = dégagé, court = bloqué), axe conseillé, vent, sens de la pente, ligne la plus proche.
 * Module pur (chaîne SVG), sans DOM ni réseau.
 */
const pt = (az, r) => { const a = az * Math.PI / 180; return `${(r * Math.sin(a)).toFixed(1)} ${(-r * Math.cos(a)).toFixed(1)}`; };
const arc = (a0, a1, r0, r1) => `M${pt(a0, r1)}A${r1} ${r1} 0 0 1 ${pt(a1, r1)}L${pt(a1, r0)}A${r0} ${r0} 0 0 0 ${pt(a0, r0)}Z`;

/** Azimut du point le plus proche sur les lignes (repère local x est, y nord), ou null. */
export function nearestLineAz(lines) {
  let best = Infinity, az = null;
  for (const l of lines || []) for (let k = 0; k < l.pts.length; k++) {
    const [ax, ay] = l.pts[Math.max(0, k - 1)], [bx, by] = l.pts[k], dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
    const t = L2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L2)) : 0, x = ax + t * dx, y = ay + t * dy, d = Math.hypot(x, y);
    if (d < best) { best = d; az = (Math.atan2(x, y) * 180 / Math.PI + 360) % 360; }
  }
  return az;
}

export function roseSvg(r, wind, lines) {
  const s = r.settings;
  let g = r.sectors.map((c) => `<path class="${c.clear ? 'cl' : 'bl'}" d="${arc(c.az - 9.5, c.az + 9.5, c.clear ? 68 : 70, c.clear ? 86 : 73)}"/>`).join('');
  g += '<circle class="zone" r="38"/><path class="h" d="M-11 -16V16M11 -16V16M-11 0H11"/>';
  if (r.bestAxis) g += `<g class="axe" transform="rotate(${r.bestAxis.heading})"><path d="M0 64V42" stroke-dasharray="6 4"/><path d="M0 -42V-54"/><path class="tip" d="M0 -66 8 -51H-8Z"/></g>`;
  if (r.slope > 1) g += `<path class="pente" transform="rotate(${r.plane.downAz.toFixed(0)})" d="M0 -36 7 -25H-7Z"/>`;
  const la = r.nearestLine <= r.R + s.approachLength ? nearestLineAz(lines) : null;
  if (la != null) g += `<g transform="rotate(${la.toFixed(0)}) translate(0 -94)"><path class="ligne" transform="rotate(${(-la).toFixed(0)}) scale(.8) translate(-12 -12)" d="M13 2 5 13.5h6L10 22l8.5-12h-6z"/></g>`;
  if (wind) g += `<path class="vent" transform="rotate(${wind.fromDeg.toFixed(0)})" d="M0 -80 11 -95H4.5V-107H-4.5V-95H-11Z"/>`;
  const n = r.sectors.filter((c) => c.clear).length;
  const alt = `Vue de dessus, nord en haut : ${n} couloirs dégagés sur 16`;
  return `<svg class="rose" data-v="${r.verdict}" viewBox="-106 -106 212 212" role="img" aria-label="${alt}">${g}<text class="n" y="-50">N</text></svg>`;
}
