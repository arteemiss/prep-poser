/** Vue 3D : relief + sursol (MNS), gabarit machine, couloirs, lignes, vent. Repère three : X est, Y haut, -Z nord. */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { orthoUrl } from './data.js';
import { cellXY } from './analysis.js';

const VCOL = { favorable: 0x2fbf6b, corde: 0xf0a32b, defavorable: 0xe5484d };
const LINE_H = { BT: 8, HTA: 12, HTB: 30, '?': 10 };
const LINE_C = { HTB: 0xd61f69, HTA: 0xff7a00, BT: 0xffd400, '?': 0xffd400 };

export function createView(el, legend, d, demo) {
  const { grid: g, result: r, settings: s } = d;
  const zc = r.plane.z(0, 0);
  const W = el.clientWidth, H = el.clientHeight;
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(1.5, window.devicePixelRatio));
  renderer.setSize(W, H);
  el.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x9cc3e6);
  scene.fog = new THREE.Fog(0x9cc3e6, g.half * 2.5, g.half * 5);
  const camera = new THREE.PerspectiveCamera(50, W / H, 1, 5000);
  const dist = Math.max(140, r.R * 3, g.half * 1.3);
  camera.position.set(dist * 0.45, dist * 0.75, dist * 0.6);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 5, 0); controls.maxPolarAngle = Math.PI * 0.49; controls.enableDamping = true;
  scene.add(new THREE.HemisphereLight(0xffffff, 0x445533, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 1.4); sun.position.set(-100, 200, -60); scene.add(sun);

  const ground = (x, y) => { // altitude MNT relative au centre de la zone
    const j = Math.min(g.n - 1, Math.max(0, Math.floor((x + g.half) / g.res))), i = Math.min(g.n - 1, Math.max(0, Math.floor((g.half - y) / g.res)));
    const v = g.mnt[i * g.n + j]; return Number.isFinite(v) ? v - zc : 0;
  };

  // --- surface : MNS (sol + sursol), sous-échantillonnée à ≤ 160 segments (fluide sur appareils lents) ---
  const step = Math.max(1, Math.ceil(g.n / 160)), m = Math.floor((g.n - 1) / step) + 1;
  const geo = new THREE.PlaneGeometry(2 * g.half, 2 * g.half, m - 1, m - 1);
  geo.rotateX(-Math.PI / 2); // plan XZ, la ligne 0 de la géométrie est au nord (-Z)
  const pos = geo.attributes.position, colors = new Float32Array(pos.count * 3);
  for (let a = 0; a < m; a++) for (let b = 0; b < m; b++) {
    const i = Math.min(g.n - 1, a * step), j = Math.min(g.n - 1, b * step), k = a * m + b;
    const t = g.mnt[i * g.n + j], h = g.mnh ? g.mnh[i * g.n + j] : 0;
    const z = (Number.isFinite(t) ? t - zc : 0) + (h > 0 ? h : 0);
    pos.setY(k, z);
    const [x, y] = cellXY(g, i, j);
    pos.setX(k, x); pos.setZ(k, -y);
    // couleur de secours si pas de photo : sol beige, sursol vert/gris selon la hauteur, rouge si gênant dans la zone
    let c = h > 0.5 ? new THREE.Color().setHSL(0.28 - Math.min(h, 25) / 120, 0.35, 0.42 - Math.min(h, 25) / 120) : new THREE.Color(0xc9b98f);
    if (x * x + y * y <= r.R * r.R && (t + (h > 0 ? h : 0) - r.plane.z(x, y)) > s.groundTol) c = new THREE.Color(0xe5484d);
    colors.set([c.r, c.g, c.b], k * 3);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  const terrain = new THREE.Mesh(geo, mat); scene.add(terrain);
  // photo aérienne IGN drapée (si le serveur la donne)
  if (!demo) {
    new THREE.TextureLoader().setCrossOrigin('anonymous').load(orthoUrl(d.lat, d.lon, g.half), (tex) => {
      tex.colorSpace = THREE.SRGBColorSpace; mat.map = tex; mat.vertexColors = false; mat.needsUpdate = true;
      // zone d'obstacles : on ajoute un calque rouge transparent par-dessus la photo
      addObstacleOverlay();
    });
  }
  function addObstacleOverlay() {
    const pts = [];
    for (let i = 0; i < g.n; i += 1) for (let j = 0; j < g.n; j += 1) {
      const [x, y] = cellXY(g, i, j); if (x * x + y * y > r.R * r.R) continue;
      const t = g.mnt[i * g.n + j], h = g.mnh ? g.mnh[i * g.n + j] : 0;
      if (t + h - r.plane.z(x, y) > s.groundTol) pts.push(x, t + h - zc + 0.3, -y);
    }
    if (!pts.length) return;
    const pg = new THREE.BufferGeometry(); pg.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    scene.add(new THREE.Points(pg, new THREE.PointsMaterial({ color: 0xff2222, size: 1.2 })));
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

  // --- lignes électriques (hauteur supposée : non fournie par les données) ---
  for (const l of d.lines) {
    const pts = [];
    for (let k = 0; k < l.pts.length; k++) {
      const [x1, y1] = l.pts[k];
      if (k > 0) { // densifie pour suivre le relief
        const [x0, y0] = l.pts[k - 1], n = Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 5);
        for (let q = 1; q < n; q++) { const x = x0 + (x1 - x0) * q / n, y = y0 + (y1 - y0) * q / n; if (Math.abs(x) < g.half && Math.abs(y) < g.half) pts.push(new THREE.Vector3(x, ground(x, y) + LINE_H[l.kind], -y)); }
      }
      if (Math.abs(x1) < g.half && Math.abs(y1) < g.half) pts.push(new THREE.Vector3(x1, ground(x1, y1) + LINE_H[l.kind], -y1));
    }
    if (pts.length < 2) continue;
    const curve = new THREE.CatmullRomCurve3(pts);
    scene.add(new THREE.Mesh(new THREE.TubeGeometry(curve, pts.length * 2, l.kind === 'HTB' ? 0.6 : 0.35, 6), new THREE.MeshBasicMaterial({ color: LINE_C[l.kind] })));
    // pylônes / poteaux schématiques aux sommets d'origine
    for (const [x, y] of l.pts) {
      if (Math.abs(x) >= g.half || Math.abs(y) >= g.half) continue;
      const hh = LINE_H[l.kind], pole = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.35, hh, 6), new THREE.MeshLambertMaterial({ color: 0x555555 }));
      pole.position.set(x, ground(x, y) + hh / 2, -y); scene.add(pole);
    }
  }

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

  legend.innerHTML = `<div><i style="background:#${VCOL[r.verdict].toString(16).padStart(6, '0')}"></i>Gabarit Ø ${s.diameter} m × ${s.gabaritHeight} m${hover ? ` à ${hover} m (corde lisse)` : ''}</div>`
    + (r.bestAxis ? '<div><i style="background:#5ad0ff"></i>Couloirs de l\'axe conseillé</div>' : '')
    + '<div><i style="background:#ff2222"></i>Obstacle dans la zone</div>'
    + (d.lines.length ? '<div><i style="background:#ffd400"></i>Ligne BT · <i style="background:#ff7a00"></i>HTA · <i style="background:#d61f69"></i>HTB (hauteur supposée)</div>' : '')
    + '<div class="small">1 doigt : tourner · 2 doigts : zoom/déplacer</div>';

  let raf = 0, alive = true;
  const loop = () => { if (!alive) return; controls.update(); renderer.render(scene, camera); raf = requestAnimationFrame(loop); };
  loop();
  const onResize = () => { const w = el.clientWidth, h = el.clientHeight; camera.aspect = w / h; camera.updateProjectionMatrix(); renderer.setSize(w, h); };
  window.addEventListener('resize', onResize);
  return {
    dispose() {
      alive = false; cancelAnimationFrame(raf); window.removeEventListener('resize', onResize); controls.dispose();
      scene.traverse((o) => { o.geometry?.dispose(); if (o.material) { o.material.map?.dispose(); o.material.dispose(); } });
      renderer.dispose(); el.innerHTML = '';
    },
  };
}

function label(text, position, color) {
  const c = document.createElement('canvas'), ctx = c.getContext('2d'); c.width = 512; c.height = 96;
  ctx.font = 'bold 54px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.lineWidth = 10; ctx.strokeStyle = '#000a'; ctx.strokeText(text, 256, 48);
  ctx.fillStyle = '#' + color.toString(16).padStart(6, '0'); ctx.fillText(text, 256, 48);
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false }));
  sp.position.copy(position); sp.scale.set(28, 5.25, 1); return sp;
}
