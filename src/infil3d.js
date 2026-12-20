/** Vue 3D de l'infiltration : relief + sursol LiDAR, zones vues (rouge), itinéraires à la hauteur de vol, observateur, lignes. */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { orthoUrl } from './data.js';
import { addLines, attachMeasure, label } from './tools3d.js';

const ROUTE_C = [0x3b8eea, 0xb05cff, 0x00c2a8];

export function createInfilView(el, legend, f, demo, formats = ['dm'], R = 25) {
  const g = f.grid, n = g.n, mns = g.mns, hide = f.vis.hide, H = f.H;
  const at = (arr, x, y) => {
    const j = Math.min(n - 1, Math.max(0, Math.floor((x + g.half) / g.res))), i = Math.min(n - 1, Math.max(0, Math.floor((g.half - y) / g.res)));
    return arr[i * n + j];
  };
  const zc = Number.isFinite(at(g.mnt, 0, 0)) ? at(g.mnt, 0, 0) : 0;
  const ground = (x, y) => { const v = at(g.mnt, x, y); return Number.isFinite(v) ? v - zc : 0; };
  const top = (x, y) => { const v = at(mns, x, y); return Number.isFinite(v) ? v - zc : ground(x, y); };
  const k = Math.max(1, g.half / 160); // échelle des étiquettes et des tubes

  const W = el.clientWidth, Hh = el.clientHeight;
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(1.5, window.devicePixelRatio)); renderer.setSize(W, Hh); el.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x9cc3e6); scene.fog = new THREE.Fog(0x9cc3e6, g.half * 3, g.half * 7);
  const camera = new THREE.PerspectiveCamera(50, W / Hh, 2, g.half * 12);
  const d0 = g.half * 1.1; camera.position.set(d0 * 0.4, d0 * 0.7, d0 * 0.75);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 0, 0); controls.maxPolarAngle = Math.PI * 0.49; controls.enableDamping = true;
  scene.add(new THREE.HemisphereLight(0xffffff, 0x445533, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 1.4); sun.position.set(-100, 200, -60); scene.add(sun);

  // --- surface : sol LiDAR (MNT) lissé + photo ; bâtiments et arbres restent visibles sur la photo.
  // Le sursol rééchantillonné à la maille d'étude (≈ 5 m) donnait des « montagnes » illisibles : il sert au calcul, pas au dessin.
  const step = Math.max(1, Math.ceil(n / 450)), m = Math.floor((n - 1) / step) + 1;
  const geo = new THREE.PlaneGeometry(2 * g.half, 2 * g.half, m - 1, m - 1); geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position, col = new Float32Array(pos.count * 3), seenV = new Uint8Array(pos.count);
  for (let a = 0; a < m; a++) for (let b = 0; b < m; b++) {
    const i = Math.min(n - 1, a * step), j = Math.min(n - 1, b * step), q = a * m + b;
    const x = -g.half + (j + 0.5) * g.res, y = g.half - (i + 0.5) * g.res, s = g.mnt[i * n + j];
    pos.setXYZ(q, x, Number.isFinite(s) ? s - zc : 0, -y);
    seenV[q] = hide[i * n + j] < H && x * x + y * y <= f.radius * f.radius ? 1 : 0;
    col.set(seenV[q] ? [0.95, 0.45, 0.42] : [0.79, 0.73, 0.56], q * 3);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3)); geo.computeVertexNormals();
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  const terrain = new THREE.Mesh(geo, mat); scene.add(terrain);
  const pickables = [terrain];
  if (!demo) {
    new THREE.TextureLoader().setCrossOrigin('anonymous').load(orthoUrl(f.lat, f.lon, g.half, 2048), (tex) => {
      tex.colorSpace = THREE.SRGBColorSpace; mat.map = tex;
      for (let q = 0; q < pos.count; q++) col.set(seenV[q] ? [1, 0.5, 0.5] : [1, 1, 1], q * 3);
      geo.attributes.color.needsUpdate = true; mat.needsUpdate = true;
    });
  }

  // --- itinéraires à la hauteur de vol : fil fin semi-transparent (Leon), avec rideau très léger jusqu'au sol pour lire le relief ---
  const routes = (f.routes || []).map((r, idx) => ({ r, idx })).filter(({ idx }) => f.sel == null || f.sel === idx);
  for (const { r, idx } of routes) {
    for (const run of r.runs) {
      const pts = [];
      for (let q = 0; q < run.pts.length; q++) {
        const [x1, y1] = run.pts[q];
        if (q) { const [x0, y0] = run.pts[q - 1], ns = Math.ceil(Math.hypot(x1 - x0, y1 - y0) / g.res); for (let s = 1; s < ns; s++) pts.push([x0 + (x1 - x0) * s / ns, y0 + (y1 - y0) * s / ns]); }
        pts.push([x1, y1]);
      }
      if (pts.length < 2) continue;
      // altitude de vol : H au-dessus du point le plus haut à ±15 m le long du tracé (pas de dents de scie sur chaque arbre)
      const tz = pts.map(([x, y]) => top(x, y)), w = Math.max(1, Math.round(15 / g.res));
      const zmax = tz.map((_, q) => Math.max(...tz.slice(Math.max(0, q - w), q + w + 1)));
      const air = pts.map(([x, y], q) => new THREE.Vector3(x, zmax[q] + H, -y));
      const c = run.seen ? 0xc0001a : ROUTE_C[idx % 3];
      scene.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(air, false, 'centripetal'), Math.min(800, air.length * 3), 0.6, 6), new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0.8, depthWrite: false })));
      const wall = [];
      for (let q = 1; q < pts.length; q++) {
        const [xa, ya] = pts[q - 1], [xb, yb] = pts[q];
        const A = air[q - 1], B = air[q], a0 = new THREE.Vector3(xa, ground(xa, ya), -ya), b0 = new THREE.Vector3(xb, ground(xb, yb), -yb);
        wall.push(a0, A, B, a0, B, b0);
      }
      scene.add(new THREE.Mesh(new THREE.BufferGeometry().setFromPoints(wall), new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0.1, side: THREE.DoubleSide, depthWrite: false })));
    }
    const [sx, sy] = r.start;
    scene.add(scaled(label(`${idx + 1}`, new THREE.Vector3(sx, top(sx, sy) + H + 12 * k, -sy), ROUTE_C[idx % 3])));
  }

  // --- observateur et lignes de visée vers les points où l'on est dévoilé ---
  const [ox, oy] = f.obs, oz = f.vis.obsZ - zc;
  const om = new THREE.Mesh(new THREE.SphereGeometry(2, 16, 12), new THREE.MeshBasicMaterial({ color: 0xffd400, transparent: true, opacity: 0.5, depthWrite: false }));
  om.position.set(ox, oz, -oy); scene.add(om);
  scene.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(ox, oz, -oy), new THREE.Vector3(ox, ground(ox, oy), -oy)]), new THREE.LineBasicMaterial({ color: 0xffd400 })));
  scene.add(scaled(label('Observateur', new THREE.Vector3(ox, oz + 10 * k, -oy), 0xffd400)));
  for (const { r } of routes) {
    const fs = r.runs.find((x) => x.seen); if (!fs || !(r.revealAt > 0)) continue;
    const [x, y] = fs.pts[0], p = new THREE.Vector3(x, top(x, y) + H, -y);
    const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(ox, oz, -oy), p]), new THREE.LineDashedMaterial({ color: 0xffd400, dashSize: 4 * k, gapSize: 3 * k }));
    l.computeLineDistances(); scene.add(l);
    scene.add(scaled(label(`vu à ${Math.round(r.revealAt)} m`, p.clone().add(new THREE.Vector3(0, 8 * k, 0)), 0xffffff)));
  }

  // --- DZ ---
  const ring = [];
  for (let a = 0; a <= 64; a++) { const t = a / 64 * Math.PI * 2, x = R * Math.sin(t), y = R * Math.cos(t); ring.push(new THREE.Vector3(x, ground(x, y) + 0.5, -y)); }
  scene.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(ring), new THREE.LineBasicMaterial({ color: 0x2fbf6b })));
  scene.add(scaled(label('DZ', new THREE.Vector3(0, ground(0, 0) + 14 * k, 0), 0x2fbf6b)));
  scene.add(scaled(label('N', new THREE.Vector3(0, ground(0, g.half * 0.9) + 20 * k, -g.half * 0.9), 0xffffff)));

  // --- lignes électriques (hauteur supposée) ---
  const n3d = addLines(scene, f, g.half, ground, pickables, Math.min(4, k));
  for (const { r } of routes) for (const c of r.crossings || []) {
    scene.add(scaled(label(`⚡ ${c.kind}`, new THREE.Vector3(c.x, top(c.x, c.y) + H + 8 * k, -c.y), 0xff7a00)));
  }

  legend.innerHTML = `<div class="small">Relief : ${g.source || 'LiDAR'} · relief affiché maille ${g.res * step} m (calcul ${g.res} m), sol + photo · vol à ${H} m au-dessus du LiDAR</div>`
    + '<div><i style="background:#e5484d"></i>Vu par l\'observateur (sol et itinéraire)</div>'
    + (routes.length ? '<div>' + routes.map(({ idx }) => `<i style="background:#${ROUTE_C[idx % 3].toString(16).padStart(6, '0')}"></i>Itinéraire ${idx + 1} masqué `).join(' ') + '</div>' : '')
    + '<div><i style="background:#ffd400"></i>Observateur, lignes de visée</div>'
    + (n3d ? '<div><i style="background:#ffd400"></i>BT · <i style="background:#ff7a00"></i>HTA · <i style="background:#d61f69"></i>HTB (hauteur supposée)</div>' : '')
    + '<div class="small">1 doigt : tourner · 2 doigts : zoom/déplacer · toucher un point : ses infos</div>';

  attachMeasure({ el, renderer, camera, scene, d: f, R, ground, pick: (ray) => ray.intersectObjects(pickables, false)[0], formats });

  // étiquettes à taille constante à l'écran (lisibles de loin, pas géantes de près)
  function scaled(sp) { sp.material.sizeAttenuation = false; sp.scale.set(0.2, 0.0375, 1); return sp; }
  let raf = 0, alive = true;
  const loop = () => { if (!alive) return; controls.update(); renderer.render(scene, camera); raf = requestAnimationFrame(loop); };
  loop();
  const onResize = () => { const w = el.clientWidth, h = el.clientHeight; camera.aspect = w / h; camera.updateProjectionMatrix(); renderer.setSize(w, h); };
  window.addEventListener('resize', onResize);
  return {
    dispose() {
      alive = false; cancelAnimationFrame(raf); window.removeEventListener('resize', onResize); controls.dispose();
      scene.traverse((o) => { o.geometry?.dispose(); for (const mt of [].concat(o.material || [])) { mt.map?.dispose?.(); mt.dispose?.(); } });
      renderer.dispose(); el.innerHTML = '';
    },
  };
}
