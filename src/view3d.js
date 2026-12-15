/** Vue 3D : relief + sursol (MNS), gabarit machine, couloirs, lignes, vent. Repère three : X est, Y haut, -Z nord. */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { orthoUrl } from './data.js';
import { cellXY } from './analysis.js';
import { toL93, fromL93, fmtCoords } from './geo.js';

const VCOL = { favorable: 0x2fbf6b, corde: 0xf0a32b, defavorable: 0xe5484d };
const LINE_H = { BT: 8, HTA: 12, HTB: 30, '?': 10 };
const LINE_C = { HTB: 0xd61f69, HTA: 0xff7a00, BT: 0xffd400, '?': 0xffd400 };

export function createView(el, legend, d, demo, formats = ['dm'], style = 'nappe') {
  const nappe = style !== 'colonnes';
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

  // --- surface ---
  // « nappe » (défaut) : sol + sursol en une surface lissée drapée de la photo, rendu naturel.
  // « colonnes » : sol nu + colonnes à la hauteur LiDAR, plus exact mais en blocs.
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
  const tintForPhoto = () => {
    for (let k = 0; k < pos.count; k++) {
      const isRed = colors[k * 3] === red.r && colors[k * 3 + 1] === red.g && colors[k * 3 + 2] === red.b;
      colors.set(isRed ? [1, 0.45, 0.45] : [1, 1, 1], k * 3);
    }
    geo.attributes.color.needsUpdate = true;
  };
  const terrain = new THREE.Mesh(geo, mat); scene.add(terrain);
  const pickables = [terrain];

  // --- sursol (arbres, bâti, murets) : colonnes de la hauteur réelle mesurée par le LiDAR ---
  // Plus fidèle qu'une nappe lissée (qui transforme les arbres en dômes) : bords nets, hauteurs exactes.
  let cols = null; const colCells = [];
  if (g.mnh && !nappe) {
    let k = Math.max(1, Math.round(Math.max(s.quality.res, 1) / g.res));
    const MAXI = 60000;
    for (;;) {
      colCells.length = 0;
      for (let i0 = 0; i0 + k <= g.n; i0 += k) for (let j0 = 0; j0 + k <= g.n; j0 += k) {
        let hMax = 0, tMin = Infinity;
        for (let i = i0; i < i0 + k; i++) for (let j = j0; j < j0 + k; j++) {
          const h = g.mnh[i * g.n + j], t = g.mnt[i * g.n + j];
          if (h > hMax) hMax = h; if (t < tMin) tMin = t;
        }
        if (hMax < 1 || !Number.isFinite(tMin)) continue;
        const x = -g.half + (j0 + k / 2) * g.res, y = g.half - (i0 + k / 2) * g.res;
        colCells.push([x, y, tMin - zc, hMax]);
      }
      if (colCells.length <= MAXI) break;
      k *= 2; // trop dense pour l'appareil : on grossit les colonnes
    }
    const size = k * g.res;
    if (colCells.length) {
      cols = new THREE.InstancedMesh(new THREE.BoxGeometry(size, 1, size), new THREE.MeshLambertMaterial(), colCells.length);
      const M = new THREE.Matrix4(), c = new THREE.Color();
      colCells.forEach(([x, y, base, h], n) => {
        M.makeScale(1, h + 0.3, 1).setPosition(x, base + (h + 0.3) / 2 - 0.3, -y);
        cols.setMatrixAt(n, M);
        const inZone = x * x + y * y <= r.R * r.R && base + zc + h - r.plane.z(x, y) > s.groundTol;
        c.set(inZone ? 0xe5484d : 0x000000);
        if (!inZone) c.setHSL(0.28 - Math.min(h, 25) / 140, 0.35, 0.36 - Math.min(h, 25) / 150);
        cols.setColorAt(n, c);
      });
      scene.add(cols); pickables.push(cols);
    }
  }
  // photo aérienne IGN : drapée au sol, et sa couleur reprise sur le haut des colonnes (toit rouge, arbre vert…)
  if (!demo || d.photoUrl) {
    new THREE.TextureLoader().setCrossOrigin('anonymous').load(d.photoUrl || orthoUrl(d.lat, d.lon, g.half, Math.min(2048, Math.max(s.quality.photo, Math.round(2 * g.half)))), (tex) => {
      tex.colorSpace = THREE.SRGBColorSpace; mat.map = tex; tintForPhoto(); mat.needsUpdate = true;
      if (!cols) return;
      try {
        const img = tex.image, W = img.width, H = img.height, cv = document.createElement('canvas'); cv.width = W; cv.height = H;
        const ctx = cv.getContext('2d', { willReadFrequently: true }); ctx.drawImage(img, 0, 0);
        const px = ctx.getImageData(0, 0, W, H).data, c = new THREE.Color();
        colCells.forEach(([x, y, base, h], n) => {
          const inZone = x * x + y * y <= r.R * r.R && base + zc + h - r.plane.z(x, y) > s.groundTol;
          if (inZone) return;
          const u = Math.min(W - 1, Math.max(0, Math.floor((x + g.half) / (2 * g.half) * W)));
          const v = Math.min(H - 1, Math.max(0, Math.floor((g.half - y) / (2 * g.half) * H)));
          const o = (v * W + u) * 4; c.setRGB(px[o] / 255, px[o + 1] / 255, px[o + 2] / 255, THREE.SRGBColorSpace);
          cols.setColorAt(n, c);
        });
        cols.instanceColor.needsUpdate = true;
      } catch { /* photo non lisible (sécurité navigateur) : couleurs par hauteur conservées */ }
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

  // --- lignes électriques (hauteur supposée : non fournie par les données) ---
  // Tracées épaisses pour rester visibles de loin, avec leur trace au sol en pointillés.
  let lines3d = 0;
  const inside = (x, y) => Math.abs(x) < g.half && Math.abs(y) < g.half;
  for (const l of d.lines) {
    const runs = []; let cur = [];
    const push = (x, y) => { if (inside(x, y)) cur.push([x, y]); else if (cur.length) { runs.push(cur); cur = []; } };
    for (let k = 0; k < l.pts.length; k++) {
      const [x1, y1] = l.pts[k];
      if (k > 0) { // densifie pour suivre le relief
        const [x0, y0] = l.pts[k - 1], n = Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 4);
        for (let q = 1; q < n; q++) push(x0 + (x1 - x0) * q / n, y0 + (y1 - y0) * q / n);
      }
      push(x1, y1);
    }
    if (cur.length) runs.push(cur);
    const hh = LINE_H[l.kind] || 10, color = LINE_C[l.kind] || 0xffd400;
    for (const run of runs) {
      if (run.length < 2) continue;
      lines3d++;
      const air = run.map(([x, y]) => new THREE.Vector3(x, ground(x, y) + hh, -y));
      const curve = new THREE.CatmullRomCurve3(air, false, 'centripetal');
      const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, Math.min(400, run.length * 2), l.kind === 'HTB' ? 1.4 : 0.9, 6), new THREE.MeshBasicMaterial({ color }));
      tube.userData.line = l; scene.add(tube); pickables.push(tube);
      const gl = new THREE.Line(new THREE.BufferGeometry().setFromPoints(run.map(([x, y]) => new THREE.Vector3(x, ground(x, y) + 0.5, -y))), new THREE.LineDashedMaterial({ color, dashSize: 3, gapSize: 2 }));
      gl.computeLineDistances(); scene.add(gl);
    }
    // poteaux / pylônes schématiques aux sommets d'origine
    for (const [x, y] of l.pts) {
      if (!inside(x, y)) continue;
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.7, hh, 6), new THREE.MeshLambertMaterial({ color: 0x444444 }));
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

  legend.innerHTML = `<div class="small">Relief : ${g.source} · maille ${g.res * step} m</div>` + `<div><i style="background:#${VCOL[r.verdict].toString(16).padStart(6, '0')}"></i>Gabarit Ø ${s.diameter} m × ${s.gabaritHeight} m${hover ? ` à ${hover} m (corde lisse)` : ''}</div>`
    + (r.bestAxis ? '<div><i style="background:#5ad0ff"></i>Couloirs de l\'axe conseillé</div>' : '')
    + '<div><i style="background:#e5484d"></i>Obstacle dans la zone</div>'
    + (lines3d ? '<div><i style="background:#ffd400"></i>Ligne BT · <i style="background:#ff7a00"></i>HTA · <i style="background:#d61f69"></i>HTB (hauteur supposée)</div>'
      : `<div>Aucune ligne électrique connue dans ce cadre 3D${d.lines.length ? ` (${d.lines.length} plus loin, visibles sur la carte)` : ''}</div>`)
    + '<div class="small">1 doigt : tourner · 2 doigts : zoom/déplacer · toucher un point : ses infos</div>';

  // --- coordonnées en haut + outil de mesure ---
  // Toucher un point (sol, arbre, toit, ligne) affiche ses coordonnées, sa hauteur et sa distance à la DZ.
  // Bouton « Mesurer » : le 1er point touché est le départ, les suivants sont mesurés depuis le point précédent.
  const [cx, cy] = toL93(d.lat, d.lon);
  const coordsAt = (x, y) => { const [la, lo] = fromL93(cx + x, cy + y); return fmtCoords(la, lo, formats); };
  const stack = document.createElement('div'); stack.className = 'v3d-stack'; el.appendChild(stack);
  const top = document.createElement('div'); top.className = 'v3d-coords';
  top.innerHTML = `<b>DZ</b> ${coordsAt(0, 0).join(' · ')}`; stack.appendChild(top);
  const measures = new THREE.Group(); scene.add(measures);
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  let downAt = null, lastPt = null, total = 0, measuring = false;
  const info = document.createElement('div'); info.className = 'measure-info'; info.hidden = true; stack.appendChild(info);
  const mBtn = document.createElement('button'); mBtn.className = 'fab measure-3d'; mBtn.textContent = '📏 Mesurer'; el.appendChild(mBtn);
  const clearAll = () => { measures.children.slice().forEach((o) => { measures.remove(o); o.geometry?.dispose(); o.material?.map?.dispose(); o.material?.dispose(); }); lastPt = null; total = 0; info.hidden = true; };
  mBtn.onclick = (e) => {
    e.stopPropagation(); measuring = !measuring; clearAll();
    mBtn.classList.toggle('on', measuring); mBtn.textContent = measuring ? '✕ Fin mesure' : '📏 Mesurer';
    if (measuring) { info.innerHTML = 'Touchez le <b>point de départ</b>, puis les points à mesurer.'; info.hidden = false; }
  };
  const disposeObj = (o) => { o.geometry?.dispose(); o.material?.map?.dispose(); o.material?.dispose(); };
  const onDown = (e) => { downAt = { x: e.clientX, y: e.clientY, t: performance.now() }; };
  const onUp = (e) => {
    if (!downAt || Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 8 || performance.now() - downAt.t > 400) return;
    const rect = renderer.domElement.getBoundingClientRect();
    ndc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const hit = ray.intersectObjects(pickables, false)[0]; if (!hit) return;
    const p = hit.point, x = p.x, y = -p.z;
    const horiz = Math.hypot(x, y), fromEdge = horiz - r.R, aboveGround = p.y - ground(x, y);
    if (!measuring) measures.children.slice().forEach((o) => { measures.remove(o); disposeObj(o); }); // hors mesure : un seul point à la fois
    const dot = new THREE.Mesh(new THREE.SphereGeometry(1.2, 12, 8), new THREE.MeshBasicMaterial({ color: measuring && !lastPt ? 0x3fd07a : 0xffffff, depthTest: false }));
    dot.position.copy(p); dot.renderOrder = 10; measures.add(dot);
    if (aboveGround > 1) measures.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([p, new THREE.Vector3(p.x, ground(x, y), p.z)]), new THREE.LineBasicMaterial({ color: 0xffffff })));
    const az = (a) => String(Math.round((a + 360) % 360)).padStart(3, '0');
    let html = `<span class="small">${coordsAt(x, y).join(' · ')}</span><br>Hauteur au-dessus du sol : <b>${aboveGround.toFixed(1)} m</b> · DZ : ${Math.round(horiz)} m (${fromEdge > 0 ? Math.round(fromEdge) + ' m du bord' : 'dans la zone'}), az. ${az(Math.atan2(x, y) * 180 / Math.PI)}°`;
    if (hit.object.userData.line) html += `<br>Ligne ${hit.object.userData.line.kind} (${hit.object.userData.line.src}), hauteur supposée`;
    if (measuring) {
      if (!lastPt) { html = '<b>Départ</b> · ' + html; measures.add(label('Départ', p.clone().add(new THREE.Vector3(0, 6, 0)), 0x3fd07a)); }
      else {
        const dh = Math.hypot(p.x - lastPt.x, p.z - lastPt.z), dz = p.y - lastPt.y, d3 = Math.hypot(dh, dz); total += dh;
        const seg = new THREE.Line(new THREE.BufferGeometry().setFromPoints([lastPt, p]), new THREE.LineDashedMaterial({ color: 0xffff00, dashSize: 2, gapSize: 1, depthTest: false }));
        seg.computeLineDistances(); measures.add(seg);
        measures.add(label(`${Math.round(dh)} m`, lastPt.clone().lerp(p, 0.5).add(new THREE.Vector3(0, 5, 0)), 0xffff00));
        html = `<b>${Math.round(dh)} m</b> à plat · ${Math.round(d3)} m en direct · dénivelé ${dz >= 0 ? '+' : ''}${dz.toFixed(1)} m · az. ${az(Math.atan2(p.x - lastPt.x, -(p.z - lastPt.z)) * 180 / Math.PI)}°`
          + (total > dh + 0.5 ? ` · total ${Math.round(total)} m` : '') + '<br>' + html;
      }
      lastPt = p.clone();
    }
    info.innerHTML = html; info.hidden = false;
  };
  renderer.domElement.addEventListener('pointerdown', onDown);
  renderer.domElement.addEventListener('pointerup', onUp);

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
