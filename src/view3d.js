/** Vue 3D : relief + sursol (MNS), gabarit machine, couloirs, lignes, vent. Repère three : X est, Y haut, -Z nord. */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { loadBuildings, loadGrid, orthoUrl } from './data.js';
import { cellXY } from './analysis.js';
import { axisLines, bilinear, buildRoof, rawMaxNear, smoothCanopy } from './mesh3d.js';
import { addLines, addLamps, attachMeasure, disposeScene, label, linesLegend, renderLoop } from './tools3d.js';

const VCOL = { favorable: 0x62c07f, corde: 0xe9b04a, defavorable: 0xe0705c };

/** sharp : 3D nette (arbres adoucis, bâtiments à arêtes franches, sol à 50 cm sur la DZ) ; false : surface LiDAR brute d'origine. */
export function createView(el, legend, d, demo, formats = ['dm'], sharp = false) {
  const nappe = true;
  const { grid: g, result: r, settings: s } = d;
  const zc = r.plane.z(0, 0);
  const W = el.clientWidth, H = el.clientHeight;
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(1.5, window.devicePixelRatio));
  renderer.setSize(W, H);
  el.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xd5dfd8);
  scene.fog = new THREE.Fog(0xd5dfd8, g.half * 2.5, g.half * 5);
  const camera = new THREE.PerspectiveCamera(50, W / H, 1, 5000);
  const dist = Math.max(140, r.R * 3, g.half * 1.3);
  camera.position.set(dist * 0.45, dist * 0.75, dist * 0.6);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 5, 0); controls.maxPolarAngle = Math.PI * 0.49; controls.enableDamping = true;
  scene.add(new THREE.HemisphereLight(0xffffff, 0x445533, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 1.4); sun.position.set(-100, 200, -60); scene.add(sun);
  const loop = renderLoop({ el, renderer, scene, camera, controls });

  const ground = (x, y) => { // altitude MNT relative au centre de la zone
    const j = Math.min(g.n - 1, Math.max(0, Math.floor((x + g.half) / g.res))), i = Math.min(g.n - 1, Math.max(0, Math.floor((g.half - y) / g.res)));
    const v = g.mnt[i * g.n + j]; return Number.isFinite(v) ? v - zc : 0;
  };
  const sampleTop = (x, y) => { // sol + sursol (toit, arbre)
    const j = Math.min(g.n - 1, Math.max(0, Math.floor((x + g.half) / g.res))), i = Math.min(g.n - 1, Math.max(0, Math.floor((g.half - y) / g.res)));
    const h = g.mnh ? g.mnh[i * g.n + j] : 0; return ground(x, y) + (Number.isFinite(h) ? h : 0);
  };

  // --- surface ---
  // sol + sursol (LiDAR) en une surface lissée, drapée de la photo aérienne.
  const step = Math.max(1, Math.ceil(g.n / Math.min(600, s.quality.seg * Math.max(1, g.half / 150)))), m = Math.floor((g.n - 1) / step) + 1;
  const geo = new THREE.PlaneGeometry(2 * g.half, 2 * g.half, m - 1, m - 1);
  geo.rotateX(-Math.PI / 2); // plan XZ, la ligne 0 de la géométrie est au nord (-Z)
  const pos = geo.attributes.position, colors = new Float32Array(pos.count * 3);
  const sand = new THREE.Color(0xc9b98f), red = new THREE.Color(0xe5484d), c = new THREE.Color();
  for (let a = 0; a < m; a++) for (let b = 0; b < m; b++) {
    const i = Math.min(g.n - 1, a * step), j = Math.min(g.n - 1, b * step), k = a * m + b;
    const t = g.mnt[i * g.n + j], h = nappe && g.mnh ? Math.max(0, g.mnh[i * g.n + j] || 0) : 0, [x, y] = cellXY(g, i, j);
    const z = (Number.isFinite(t) ? t - zc : 0) + h;
    pos.setXYZ(k, x, z, -y);
    const inZone = nappe && x * x + y * y <= r.R * r.R && z + zc - r.plane.z(x, y) > s.groundTol;
    if (inZone) c.copy(red);
    else if (h > 0.5) c.setHSL(0.28 - Math.min(h, 25) / 120, 0.35, 0.42 - Math.min(h, 25) / 120);
    else c.copy(sand);
    colors.set([c.r, c.g, c.b], k * 3);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  // avec la photo : couleurs neutres (blanc) sauf obstacles de la zone teintés en rouge
  let photoOn = false;
  const tintForPhoto = () => {
    photoOn = true; if (sharpOn) { sharpBuild(); return; }
    for (let k = 0; k < pos.count; k++) {
      const isRed = colors[k * 3] === red.r && colors[k * 3 + 1] === red.g && colors[k * 3 + 2] === red.b;
      colors.set(isRed ? [1, 0.45, 0.45] : [1, 1, 1], k * 3);
    }
    geo.attributes.color.needsUpdate = true;
  };
  const terrain = new THREE.Mesh(geo, mat); scene.add(terrain);
  const pickables = [terrain];

  // --- 3D nette : remplace la surface brute, puis s'affine quand le sol à 50 cm et les bâtiments arrivent ---
  const sharpOn = sharp && !!g.mnh && !r.roof;
  let fine = null, polys = [], roofs = null, alive = true;
  const inR = (x, y) => x * x + y * y <= r.R * r.R;
  const tooHigh = (x, y, alt) => inR(x, y) && alt - r.plane.z(x, y) > s.groundTol;
  const paint = (x, y, alt, h) => {
    if (tooHigh(x, y, alt)) return photoOn ? [1, 0.45, 0.45] : [red.r, red.g, red.b];
    if (photoOn) return [1, 1, 1];
    if (h > 0.5) c.setHSL(0.28 - Math.min(h, 25) / 120, 0.35, 0.42 - Math.min(h, 25) / 120); else c.copy(sand);
    return [c.r, c.g, c.b];
  };
  function sharpBuild() {
    const grids = [fine, g].filter(Boolean).map((q) => ({ g: q, h: Float32Array.from(q.mnh) }));
    const rp = [], rc = [], ruv = [];
    // les façades prennent la couleur du bord du toit au-dessus d'elles (top) : la photo aérienne ne les voit pas
    const vert = (x, y, alt, top = alt) => { rp.push(x, alt - zc, -y); rc.push(...paint(x, y, top, 5)); ruv.push((x + g.half) / (2 * g.half), (y + g.half) / (2 * g.half)); };
    for (const rings of polys) {
      let b = null;
      for (const q of grids) { // toit pris sur la grille la plus fine qui contient tout le bâtiment
        const one = buildRoof(q.g, rings); if (!one) continue;
        b ||= one; for (const k of one.cells) q.h[k] = 0;
      }
      if (!b) continue;
      for (const p of b.roof) for (let q = 1; q < p.length - 1; q++) { vert(...p[0]); vert(...p[q]); vert(...p[q + 1]); }
      for (const [x0, y0, t0, b0, x1, y1, t1, b1] of b.walls) { vert(x0, y0, b0, t0); vert(x1, y1, b1, t1); vert(x1, y1, t1); vert(x0, y0, b0, t0); vert(x1, y1, t1); vert(x0, y0, t0); }
    }
    for (const q of grids) q.h = smoothCanopy(q.g, q.h);
    const ax = axisLines(g, step, fine), M = ax.length, f = fine ? fine.half - fine.res / 2 : 0;
    const P = new Float32Array(M * M * 3), C = new Float32Array(M * M * 3), U = new Float32Array(M * M * 2), I = new Uint32Array((M - 1) * (M - 1) * 6);
    for (let a = 0, k = 0; a < M; a++) for (let b = 0; b < M; b++, k++) {
      const x = ax[b], y = -ax[a], q = grids[fine && Math.abs(x) <= f && Math.abs(y) <= f ? 0 : grids.length - 1];
      const t = bilinear(q.g, q.g.mnt, x, y), h = Math.max(0, bilinear(q.g, q.h, x, y) || 0), alt = (Number.isFinite(t) ? t : zc) + h;
      P.set([x, alt - zc, -y], k * 3); C.set(paint(x, y, alt, h), k * 3); U.set([(x + g.half) / (2 * g.half), (y + g.half) / (2 * g.half)], k * 2);
    }
    for (let a = 0, k = 0; a < M - 1; a++) for (let b = 0; b < M - 1; b++, k += 6) { const o = a * M + b; I.set([o, o + M, o + 1, o + 1, o + M, o + M + 1], k); }
    const G = (p, col, uv, idx) => {
      const q = new THREE.BufferGeometry(); q.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(p), 3));
      if (col) q.setAttribute('color', new THREE.BufferAttribute(Float32Array.from(col), 3)); if (uv) q.setAttribute('uv', new THREE.BufferAttribute(Float32Array.from(uv), 2));
      if (idx) q.setIndex(new THREE.BufferAttribute(idx, 1)); q.computeVertexNormals(); return q;
    };
    terrain.geometry.dispose(); terrain.geometry = G(P, C, U, I);
    if (roofs) for (const m of roofs) { scene.remove(m); m.geometry.dispose(); pickables.splice(pickables.indexOf(m), 1); }
    roofs = [];
    if (rp.length) {
      roofs = [new THREE.Mesh(G(rp, rc, ruv), mat)];
      scene.add(...roofs); pickables.push(...roofs);
    }
    loop.invalidate();
  }
  if (sharpOn) {
    sharpBuild();
    const lidar = /^LiDAR/.test(g.source), fh = Math.min(60, Math.ceil(r.R + 15));
    const wantFine = !demo && lidar && g.res > 0.5 && s.qualityKey !== 'rapide' && fh < g.half;
    Promise.all([
      wantFine ? loadGrid(d.lat, d.lon, fh, 0.5).catch(() => null) : null,
      demo || g.res > 2 ? [] : loadBuildings(d.lat, d.lon, g.half).catch(() => []), // maille trop grosse : murs inutiles
    ]).then(([fg, bs]) => {
      if (!alive) return;
      if (fg && fg.mnh && /^LiDAR/.test(fg.source)) { fine = fg; const t = legend.querySelector('.small'); if (t) t.textContent += ' · DZ 0,5 m'; }
      polys = bs; if (fine || polys.length) sharpBuild();
    });
  }

  // photo aérienne IGN drapée sur la surface
  if (!demo || d.photoUrl) {
    new THREE.TextureLoader().setCrossOrigin('anonymous').load(d.photoUrl || orthoUrl(d.lat, d.lon, g.half, Math.min(2048, Math.max(s.quality.photo, Math.round(2 * g.half)))), (tex) => {
      tex.colorSpace = THREE.SRGBColorSpace; mat.map = tex; tintForPhoto(); mat.needsUpdate = true; loop.invalidate();
    });
  }

  // --- gabarit machine : cylindre (au sol, ou en stationnaire si corde lisse) ---
  const hover = r.verdict === 'corde' ? r.rope.hover : 0;
  const cylG = new THREE.CylinderGeometry(r.R, r.R, s.gabaritHeight, 64, 1, true);
  const cyl = new THREE.Mesh(cylG, new THREE.MeshBasicMaterial({ color: VCOL[r.verdict], transparent: true, opacity: 0.28, side: THREE.DoubleSide, depthWrite: false }));
  cyl.position.y = hover + s.gabaritHeight / 2 + 0.2; scene.add(cyl);
  const edges = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.CylinderGeometry(r.R, r.R, s.gabaritHeight, 32, 1, false)), new THREE.LineBasicMaterial({ color: VCOL[r.verdict] }));
  edges.position.copy(cyl.position); scene.add(edges);
  // contour de la zone au sol (suit le relief)
  const ring = [];
  for (let a = 0; a <= 128; a++) { const t = a / 128 * Math.PI * 2, x = r.R * Math.sin(t), y = r.R * Math.cos(t); ring.push(new THREE.Vector3(x, ground(x, y) + 0.4, -y)); }
  scene.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(ring), new THREE.LineBasicMaterial({ color: VCOL[r.verdict] })));
  if (hover) { // fil de corde lisse
    scene.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, hover, 0), new THREE.Vector3(0, ground(0, 0), 0)]), new THREE.LineDashedMaterial({ color: 0xffffff })));
  }

  // --- couloirs de l'axe conseillé (surfaces inclinées) ---
  if (r.bestAxis) {
    const tanA = Math.tan(s.approachAngle * Math.PI / 180);
    for (const az of [r.bestAxis.heading, (r.bestAxis.heading + 180) % 360]) {
      const sec = r.sectors[Math.round(az / 22.5) % 16];
      const rad = az * Math.PI / 180, ux = Math.sin(rad), uy = Math.cos(rad), px = -uy, py = ux;
      const L0 = r.R, L1 = r.R + s.approachLength, h0 = hover + s.groundTol, h1 = hover + s.approachLength * tanA;
      const P = (al, ac, h) => new THREE.Vector3(al * ux + ac * px, h, -(al * uy + ac * py));
      const quad = [P(L0, -r.R, h0), P(L1, -r.R, h1), P(L1, r.R, h1), P(L0, r.R, h0)];
      const qg = new THREE.BufferGeometry().setFromPoints([quad[0], quad[1], quad[2], quad[0], quad[2], quad[3]]);
      scene.add(new THREE.Mesh(qg, new THREE.MeshBasicMaterial({ color: sec.clear ? 0x5ad0ff : 0xe5484d, transparent: true, opacity: 0.25, side: THREE.DoubleSide, depthWrite: false })));
      scene.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(quad), new THREE.LineBasicMaterial({ color: sec.clear ? 0x5ad0ff : 0xe5484d })));
    }
  }

  // --- lignes électriques ---
  const lines3d = addLines(scene, d, g.half, ground, pickables, zc);
  const lamps3d = d.lamps ? addLamps(scene, d.lamps.list, g.half, ground, pickables) : 0;

  // --- vent : flèche au-dessus de la zone ---
  if (d.wind) {
    const to = (d.wind.fromDeg + 180) * Math.PI / 180, dir = new THREE.Vector3(Math.sin(to), 0, -Math.cos(to));
    const len = Math.max(30, r.R * 1.2), start = dir.clone().multiplyScalar(-len / 2).add(new THREE.Vector3(0, s.gabaritHeight + hover + 25, 0));
    const arrow = new THREE.ArrowHelper(dir, start, len, 0x1d6fe0, len * 0.3, len * 0.18);
    arrow.line.material.linewidth = 3; scene.add(arrow);
    scene.add(label(`Vent ${String(Math.round(d.wind.fromDeg)).padStart(3, '0')}° ${Math.round(d.wind.speedKt)} kt`, start.clone().add(new THREE.Vector3(0, 8, 0)), 0x1d6fe0));
  }
  // nord
  scene.add(label('N', new THREE.Vector3(0, ground(0, g.half * 0.9) + 15, -g.half * 0.9), 0xffffff));
  // toit sous le point (mode toit ou corde lisse) : étiquette pente + matériau
  const ri = r.roofInfo;
  if (ri && (r.roof || ri.building)) {
    const hc = sampleTop(0, 0);
    scene.add(label(`Toit ${ri.slope.toFixed(0)}°${ri.material ? ' · ' + ri.material : ''}`, new THREE.Vector3(0, hc + s.gabaritHeight + (hover || 0) + 10, 0), 0xffffff));
  }

  legend.innerHTML = `<div class="small">Relief : ${g.source} · maille ${g.res * step} m</div>` + `<div><i style="background:#${VCOL[r.verdict].toString(16).padStart(6, '0')}"></i>Gabarit Ø ${s.diameter} m × ${s.gabaritHeight} m${hover ? ` à ${hover} m (corde lisse)` : ''}</div>`
    + (r.bestAxis ? '<div><i style="background:#5ad0ff"></i>Couloirs de l\'axe conseillé</div>' : '')
    + '<div><i style="background:#e5484d"></i>Obstacle dans la zone</div>'
    + (lines3d.n ? linesLegend(lines3d)
      : d.linesInfo?.failed ? '<div><b>Lignes électriques non chargées : service injoignable</b></div>' : `<div>Aucune ligne électrique connue dans ce cadre 3D${d.lines.length ? ` (${d.lines.length} plus loin, visibles sur la carte)` : ''}</div>`)
    + (lamps3d ? `<div><i style="background:#ffe14d"></i>Lampadaires / mâts (${lamps3d})</div>` : '')
    + '<div class="small">1 doigt : tourner · 2 doigts : zoom/déplacer · toucher un point : ses infos</div>';

  // --- coordonnées en haut + outil de mesure ---
  attachMeasure({ invalidate: loop.invalidate, el, renderer, camera, scene, d, R: r.R, ground, surface: sampleTop, rawTop: sharpOn ? (x, y) => ground(x, y) + rawMaxNear(g, x, y, 1.5) : null, half: g.half, pick: (ray) => ray.intersectObjects(pickables, false)[0], formats });

  return {
    dispose() {
      alive = false; loop.stop(); controls.dispose(); disposeScene(scene); renderer.dispose(); el.innerHTML = '';
    },
  };
}

