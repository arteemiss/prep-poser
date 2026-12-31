/** Outils communs aux deux vues 3D (IGN et Google) : lignes électriques, étiquettes, toucher/mesurer. */
import * as THREE from 'three';
import { toL93, fromL93, fmtCoords } from './geo.js';

import { pinHooks } from './pinhooks.js';
import { btn } from './icons.js';
import { lineRuns } from './lineheight.js';

function pinMesh(pin, x, y, z) {
  const g = new THREE.Group(); const col = new THREE.Color(pin.color || '#ff8c1a');
  const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 4, 6), new THREE.MeshBasicMaterial({ color: 0xffffff }));
  stem.position.set(0, 2, 0);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.9, 12, 8), new THREE.MeshBasicMaterial({ color: col }));
  head.position.set(0, 4.3, 0);
  g.add(stem, head);
  if (pin.name) g.add(label(pin.name, new THREE.Vector3(0, 7.5, 0), col.getHex()));
  g.position.set(x, z, -y);
  g.traverse((o) => { o.userData.pin = pin; });
  return g;
}

const LINE_C = { HTB: 0xd61f69, HTA: 0xff7a00, BT: 0xffd400, '?': 0xffd400 };

/**
 * Boucle d'affichage « à la demande » : une image n'est calculée que si quelque chose a changé (batterie).
 * Toute modification de la scène hors mouvement de caméra doit appeler invalidate().
 * onFrame(t), facultatif, renvoie true pour demander une image de plus (animation ou chargement en cours).
 */
export function renderLoop({ el, renderer, scene, camera, controls, onFrame, onResize }) {
  let raf = 0, alive = true;
  const invalidate = () => { if (alive && !raf) raf = requestAnimationFrame(frame); };
  function frame(t) {
    raf = 0; if (!alive) return;
    controls.update(); // tant que l'inertie fait bouger la caméra, 'change' redemande une image
    const more = onFrame?.(t);
    renderer.render(scene, camera);
    if (more) invalidate();
  }
  const resize = () => {
    const w = el.clientWidth, h = el.clientHeight; if (!w || !h) return;
    camera.aspect = w / h; camera.updateProjectionMatrix(); renderer.setSize(w, h); onResize?.(); invalidate();
  };
  const cv = renderer.domElement;
  controls.addEventListener('change', invalidate);
  cv.addEventListener('webglcontextrestored', invalidate);
  document.addEventListener('visibilitychange', invalidate); // l'image peut être perdue en arrière-plan
  window.addEventListener('resize', resize);
  invalidate();
  return {
    invalidate,
    stop() {
      alive = false; cancelAnimationFrame(raf); controls.removeEventListener('change', invalidate);
      cv.removeEventListener('webglcontextrestored', invalidate);
      document.removeEventListener('visibilitychange', invalidate); window.removeEventListener('resize', resize);
    },
  };
}

/** Libère la mémoire graphique de tout ce qui est dans la scène. */
export function disposeScene(scene) {
  scene.traverse((o) => {
    o.geometry?.dispose(); if (o.isInstancedMesh) o.dispose();
    for (const m of [].concat(o.material || [])) { m.map?.dispose?.(); m.dispose?.(); }
  });
}

/** Un même objet répété, dessiné en une seule fois. items : [x, y (haut), z, échelle verticale]. */
function repeated(geo, mat, items) {
  const im = new THREE.InstancedMesh(geo, mat, items.length), mx = new THREE.Matrix4();
  items.forEach(([x, y, z, sy], k) => im.setMatrixAt(k, mx.makeScale(1, sy, 1).setPosition(x, y, z)));
  return im;
}

/** Étiquette texte toujours face caméra. */
export function label(text, position, color) {
  const c = document.createElement('canvas'), ctx = c.getContext('2d'); c.width = 512; c.height = 96;
  ctx.font = 'bold 52px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.lineWidth = 10; ctx.strokeStyle = '#000a'; ctx.strokeText(text, 256, 48);
  ctx.fillStyle = '#' + color.toString(16).padStart(6, '0'); ctx.fillText(text, 256, 48);
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false }));
  sp.position.copy(position); sp.scale.set(28, 5.25, 1); return sp;
}

/**
 * Lignes électriques, avec trace au sol et supports : altitude IGN quand elle existe (haute tension), sinon hauteur supposée.
 * ground(x, y) = altitude du sol dans le repère de la vue ; zc = altitude (m) du zéro de la vue.
 * Renvoie { n : tronçons dessinés, real : dont à l'altitude IGN }.
 */
export function addLines(target, d, half, ground, pickables, zc, scale = 1) {
  let n3d = 0, nReal = 0;
  const traces = new Map(), poles = []; // regroupés par couleur : un seul dessin chacun
  const into = (map, key) => { if (!map.has(key)) map.set(key, []); return map.get(key); };
  const inside = (x, y) => Math.abs(x) < half && Math.abs(y) < half;
  for (const l of d.lines || []) {
    const color = LINE_C[l.kind] || 0xffd400;
    for (const run of lineRuns(l, inside, (x, y) => ground(x, y) + zc)) {
      n3d++; if (run.real) nReal++;
      const air = run.pts.map(([x, y, h]) => new THREE.Vector3(x, ground(x, y) + h, -y));
      const curve = new THREE.CatmullRomCurve3(air, false, 'centripetal');
      const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, Math.min(400, air.length * 2), (l.kind === 'HTB' ? 0.5 : 0.3) * scale, 6), new THREE.MeshBasicMaterial({ color }));
      tube.userData.line = l; tube.userData.real = run.real; target.add(tube); pickables.push(tube);
      const tr = into(traces, color); let dist = 0;
      run.pts.forEach(([x, y], q) => {
        const p = new THREE.Vector3(x, ground(x, y) + 0.5, -y);
        if (q) { const a = tr.last, d1 = dist + a.distanceTo(p); tr.push({ p: a, d: dist }, { p, d: d1 }); dist = d1; }
        tr.last = p;
      });
      for (const [x, y, h] of run.supports) poles.push([x, ground(x, y) + h / 2, -y, h]); // poteaux / pylônes schématiques
    }
  }
  for (const [color, tr] of traces) { // traces au sol en pointillé
    const geo = new THREE.BufferGeometry().setFromPoints(tr.map((v) => v.p));
    geo.setAttribute('lineDistance', new THREE.Float32BufferAttribute(tr.map((v) => v.d), 1));
    target.add(new THREE.LineSegments(geo, new THREE.LineDashedMaterial({ color, dashSize: 3, gapSize: 2 })));
  }
  if (poles.length) target.add(repeated(new THREE.CylinderGeometry(0.2 * scale, 0.3 * scale, 1, 6), new THREE.MeshLambertMaterial({ color: 0x444444 }), poles));
  return { n: n3d, real: nReal };
}

/** Légende des lignes : dit d'où vient la hauteur. */
export const linesLegend = (r) => '<div><i style="background:#ffd400"></i>Ligne BT · <i style="background:#ff7a00"></i>HTA · <i style="background:#d61f69"></i>HTB'
  + (r.real ? '</div><div class="small">Hauteur ' + (r.real < r.n ? 'HTB : ' : ': ') + 'IGN aux pylônes, le câble pend plus bas entre deux' + (r.real < r.n ? '. Autres : supposée' : '') + '</div>' : ' (hauteur supposée)</div>');

/** Lampadaires : mât gris + tête jaune, à leur hauteur (connue ou 8 m supposés). */
export function addLamps(target, lamps, half, ground, pickables) {
  const kept = [], masts = [], heads = [];
  for (const l of lamps || []) {
    if (Math.abs(l.x) >= half || Math.abs(l.y) >= half) continue;
    const gz = ground(l.x, l.y);
    kept.push(l); masts.push([l.x, gz + l.h / 2, -l.y, l.h]); heads.push([l.x, gz + l.h, -l.y, 1]);
  }
  if (!kept.length) return 0;
  const mast = repeated(new THREE.CylinderGeometry(0.12, 0.18, 1, 6), new THREE.MeshLambertMaterial({ color: 0x555555 }), masts);
  const head = repeated(new THREE.SphereGeometry(0.6, 10, 6), new THREE.MeshBasicMaterial({ color: 0xffe14d }), heads);
  mast.userData.lamps = head.userData.lamps = kept; // retrouvés par instanceId au toucher
  target.add(mast, head); pickables.push(mast, head);
  return kept.length;
}

/**
 * Coordonnées de la DZ en haut + toucher un point (coordonnées, hauteur au-dessus du sol, distance à la DZ)
 * + bouton « Mesurer » (1er point = départ, les suivants mesurés depuis le précédent).
 * pick(ray) renvoie l'intersection la plus proche ; ground(x, y) l'altitude du sol dans le repère de la vue.
 */
export function attachMeasure({ el, renderer, camera, scene, d, R, ground, pick, formats, showDz = true, stackTop = null, surface = null, rawTop = null, half = 3000, invalidate = () => {} }) {
  const [cx, cy] = toL93(d.lat, d.lon);
  const coordsAt = (x, y) => { const [la, lo] = fromL93(cx + x, cy + y); return fmtCoords(la, lo, formats); };
  const stack = document.createElement('div'); stack.className = 'v3d-stack'; if (stackTop) stack.style.top = stackTop; el.appendChild(stack);
  if (showDz) { const top = document.createElement('div'); top.className = 'v3d-coords'; top.innerHTML = `<b>DZ</b> ${coordsAt(0, 0).join('<br>')}`; stack.appendChild(top); }
  const measures = new THREE.Group(); scene.add(measures);
  // épingles : posées à hauteur choisie au-dessus du sol, sinon sur la surface (toit, arbre…)
  const pinsG = new THREE.Group(); scene.add(pinsG);
  const pinXY = (p) => { const [px, py] = toL93(p.lat, p.lon); return [px - cx, py - cy]; };
  const drawPins = () => {
    invalidate();
    pinsG.children.slice().forEach((o) => { pinsG.remove(o); o.traverse((c) => { c.geometry?.dispose(); c.material?.map?.dispose(); c.material?.dispose(); }); });
    for (const p of pinHooks.list()) {
      const [x, y] = pinXY(p); if (Math.abs(x) > half || Math.abs(y) > half) continue;
      const z = Number.isFinite(p.h) ? ground(x, y) + p.h : (surface || ground)(x, y);
      pinsG.add(pinMesh(p, x, y, z));
    }
    // cercle autour de la DZ (option) : suit le sol, coupé au bord de la zone 3D
    const ringM = pinHooks.ring();
    if (ringM) {
      const segs = [], n = Math.min(720, Math.max(96, Math.round(ringM / 3)));
      let cur = [];
      for (let k = 0; k <= n; k++) {
        const t = k / n * Math.PI * 2, x = ringM * Math.sin(t), y = ringM * Math.cos(t);
        if (Math.abs(x) < half && Math.abs(y) < half) cur.push(new THREE.Vector3(x, ground(x, y) + 1, -y));
        else if (cur.length) { segs.push(cur); cur = []; }
      }
      if (cur.length) segs.push(cur);
      for (const sg of segs) if (sg.length > 1) {
        const ln = new THREE.Line(new THREE.BufferGeometry().setFromPoints(sg), new THREE.LineDashedMaterial({ color: 0xff3df5, dashSize: 6, gapSize: 3 }));
        ln.computeLineDistances(); pinsG.add(ln);
      }
      const lbl = pinHooks.ringLabel ? pinHooks.ringLabel() : Math.round(ringM) + ' m';
      for (const [x, y] of [[0, ringM], [ringM, 0], [0, -ringM], [-ringM, 0]]) if (Math.abs(x) < half && Math.abs(y) < half) { pinsG.add(label(lbl, new THREE.Vector3(x, ground(x, y) + 8, -y), 0xff3df5)); break; }
    }
  };
  drawPins();
  const rail = document.createElement('div'); rail.className = 'rail'; el.appendChild(rail); // mêmes outils que sur la carte
  const tool = (ic, text) => { const b = document.createElement('button'); b.innerHTML = btn(ic, text); b.setAttribute('aria-label', text); rail.appendChild(b); return b; };
  const setTool = (b, ic, text, on) => { b.innerHTML = btn(ic, text); b.setAttribute('aria-label', text); b.classList.toggle('on', on); };
  const mBtn = tool('regle', 'Mesurer'), pBtn = tool('epingle', 'Épingle'), rBtn = tool('cercle', 'Cercle');
  const updR = () => { const on = !!pinHooks.ring(); setTool(rBtn, 'cercle', on && pinHooks.ringLabel ? pinHooks.ringLabel() : 'Cercle', on); };
  updR();
  rBtn.onclick = (e) => { e.stopPropagation(); pinHooks.editRing().then(() => { drawPins(); updR(); }); };
  let pinning = false;
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  let downAt = null, lastPt = null, total = 0, measuring = false;
  const info = document.createElement('div'); info.className = 'measure-info'; info.hidden = true; stack.appendChild(info);
  const disposeObj = (o) => { o.geometry?.dispose(); o.material?.map?.dispose(); o.material?.dispose(); };
  const clearAll = () => { measures.children.slice().forEach((o) => { measures.remove(o); disposeObj(o); }); lastPt = null; total = 0; info.hidden = true; invalidate(); };
  pBtn.onclick = (e) => {
    e.stopPropagation(); pinning = !pinning; setTool(pBtn, pinning ? 'fermer' : 'epingle', pinning ? 'Terminer' : 'Épingle', pinning);
    if (pinning && measuring) mBtn.onclick(e);
    if (pinning) { info.innerHTML = 'Touchez l\'endroit où planter l\'épingle (ou une épingle pour la modifier).'; info.hidden = false; } else info.hidden = true;
  };
  mBtn.onclick = (e) => {
    e.stopPropagation(); measuring = !measuring; clearAll();
    if (measuring && pinning) pBtn.onclick(e);
    setTool(mBtn, measuring ? 'fermer' : 'regle', measuring ? 'Terminer' : 'Mesurer', measuring);
    if (measuring) { info.innerHTML = 'Touchez le <b>point de départ</b>, puis les points à mesurer.'; info.hidden = false; }
  };
  const onDown = (e) => { downAt = { x: e.clientX, y: e.clientY, t: performance.now() }; };
  const onUp = (e) => {
    if (!downAt || Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 8 || performance.now() - downAt.t > 400) return;
    const rect = renderer.domElement.getBoundingClientRect();
    ndc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const pinHit = ray.intersectObjects(pinsG.children, true).find((h) => h.object.userData.pin);
    if (pinHit && (pinning || !measuring)) {
      const old = pinHit.object.userData.pin;
      if (pinning) { pinHooks.edit(old).then(() => drawPins()); return; }
      const [px, py] = pinXY(old);
      info.innerHTML = `<b>${old.name ? old.name.replace(/[<>&]/g, '') : 'Épingle'}</b>${Number.isFinite(old.h) ? ` · ${old.h} m au-dessus du sol` : ''}<br><span class="small">${coordsAt(px, py).join(' · ')} · DZ : ${Math.round(Math.hypot(px, py))} m</span>`;
      info.hidden = false; return;
    }
    const hit = pick(ray); if (!hit) return;
    if (pinning) {
      const px = hit.point.x, py = -hit.point.z, [la, lo] = fromL93(cx + px, cy + py);
      const hh = Math.max(0, Math.round((hit.point.y - ground(px, py)) * 2) / 2);
      pinHooks.edit({ lat: la, lon: lo, h: hh > 0.5 ? hh : undefined }).then(() => drawPins());
      return;
    }
    const p = hit.point.clone(), x = p.x, y = -p.z;
    const horiz = Math.hypot(x, y), fromEdge = horiz - R;
    // surface adoucie au dessin (3D nette) : la hauteur annoncée ne descend jamais sous la mesure LiDAR
    const onSurface = !hit.object?.userData?.line && !hit.object?.userData?.lamps, drawn = p.y - ground(x, y);
    const aboveGround = rawTop && onSurface && drawn > 1 ? Math.max(drawn, rawTop(x, y) - ground(x, y)) : drawn;
    if (!measuring) measures.children.slice().forEach((o) => { measures.remove(o); disposeObj(o); });
    const dot = new THREE.Mesh(new THREE.SphereGeometry(1.2, 12, 8), new THREE.MeshBasicMaterial({ color: measuring && !lastPt ? 0x3fd07a : 0xffffff, depthTest: false }));
    dot.position.copy(p); dot.renderOrder = 10; measures.add(dot);
    if (aboveGround > 1) measures.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([p, new THREE.Vector3(p.x, ground(x, y), p.z)]), new THREE.LineBasicMaterial({ color: 0xffffff })));
    const az = (a) => String(Math.round((a + 360) % 360)).padStart(3, '0');
    let html = `<span class="small">${coordsAt(x, y).join(' · ')}</span><br>Hauteur au-dessus du sol : <b>${aboveGround.toFixed(1)} m</b> · DZ : ${Math.round(horiz)} m (${fromEdge > 0 ? Math.round(fromEdge) + ' m du bord' : 'dans la zone'}), az. ${az(Math.atan2(x, y) * 180 / Math.PI)}°`;
    const ln = hit.object?.userData?.line;
    if (ln) html += `<br>Ligne ${ln.kind} (${ln.src}), ${hit.object.userData.real ? 'altitude IGN aux pylônes : le câble pend plus bas entre deux' : 'hauteur supposée'}`;
    const lp = hit.object?.userData?.lamps?.[hit.instanceId];
    if (lp) html += `<br>${lp.lidar ? 'Mât repéré au LiDAR (lampadaire/poteau ?)' : 'Lampadaire (OSM)'}, hauteur ${lp.known ? lp.h + ' m' : '≈ 8 m supposée'}`;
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
    info.innerHTML = html; info.hidden = false; invalidate();
  };
  renderer.domElement.addEventListener('pointerdown', onDown);
  renderer.domElement.addEventListener('pointerup', onUp);
  return { measures, drawPins };
}
