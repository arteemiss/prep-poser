/**
 * Vue « Google 3D » (option) : maillages photoréalistes Google (comme Google Earth) autour de la DZ,
 * diffusés par Cesium ion (offre gratuite Community, sans carte bancaire, usage perso),
 * avec le gabarit machine posé dessus. Chargée seulement à la demande.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { TilesRenderer } from '3d-tiles-renderer';
import { addLines, addLamps, attachMeasure, label, renderLoop } from './tools3d.js';
import { CesiumIonAuthPlugin, GLTFExtensionsPlugin, TileCompressionPlugin, ReorientationPlugin, TilesFadePlugin } from '3d-tiles-renderer/plugins';

const VCOL = { favorable: 0x62c07f, corde: 0xe9b04a, defavorable: 0xe0705c };

export function createGoogleView(el, attrEl, d, apiKey, onError, formats = ['dm'], testURL) {
  const { result: r, settings: s, grid: g } = d;
  const W = el.clientWidth, H = el.clientHeight;
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(1.5, window.devicePixelRatio)); renderer.setSize(W, H);
  el.appendChild(renderer.domElement);
  const scene = new THREE.Scene(); scene.background = new THREE.Color(0xd5dfd8);
  const camera = new THREE.PerspectiveCamera(50, W / H, 1, 20000);
  const dist = Math.max(150, r.R * 4);
  camera.position.set(dist * 0.45, dist * 0.75, dist * 0.6);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 0, 0); controls.maxPolarAngle = Math.PI * 0.49; controls.enableDamping = true;
  controls.minDistance = 15; controls.maxDistance = 1500;
  scene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 2));

  // hauteur du sol au-dessus de l'ellipsoïde ≈ altitude IGN + ondulation du géoïde (~45-50 m en France)
  const k = Math.floor(g.n / 2), alt = (g.mnt[k * g.n + k] || 0) + 47;
  const draco = new DRACOLoader().setDecoderPath('./draco/');
  const tiles = new TilesRenderer(testURL);
  if (!testURL) tiles.registerPlugin(new CesiumIonAuthPlugin({ apiToken: apiKey, assetId: '2275207', autoRefreshToken: true })); // 2275207 = Google Photorealistic 3D Tiles dans ion
  tiles.registerPlugin(new GLTFExtensionsPlugin({ dracoLoader: draco }));
  tiles.registerPlugin(new TileCompressionPlugin());
  tiles.registerPlugin(new TilesFadePlugin());
  tiles.registerPlugin(new ReorientationPlugin({ lat: d.lat * Math.PI / 180, lon: d.lon * Math.PI / 180, height: alt }));
  tiles.errorTarget = 6; // détail un peu supérieur au réglage par défaut, autour du point regardé
  tiles.setCamera(camera); tiles.setResolutionFromRenderer(camera, renderer);
  // ReorientationPlugin : Z vers le nord, X vers l'ouest. Nos vues : X vers l'est, -Z vers le nord -> demi-tour autour de la verticale.
  const geoFrame = new THREE.Group(); geoFrame.rotation.y = Math.PI; geoFrame.add(tiles.group); scene.add(geoFrame);
  let failed = false, lastErr = '', loop = null;
  tiles.addEventListener('load-error', (e) => {
    const msg = String(e?.error?.message || e?.error || '');
    lastErr = msg.slice(0, 90) + (e?.url ? ' @' + String(e.url).replace(/^https?:\/\//, '').replace(/[?#].*/, '').slice(0, 45) : '');
    if (failed) return; failed = true;
    onError(/40[013]|token|unauthor/i.test(msg) ? 'Google 3D refusé : vérifiez le jeton Cesium ion (Réglages), ou quota du mois atteint.' : 'Google 3D : erreur de chargement (' + msg.slice(0, 80) + ')');
  });

  // gabarit : posé sur la surface Google trouvée au centre (sol ou toit), dès que les tuiles sont là
  const cyl = new THREE.Mesh(new THREE.CylinderGeometry(r.R, r.R, s.gabaritHeight, 64, 1, true),
    new THREE.MeshBasicMaterial({ color: VCOL[r.verdict], transparent: true, opacity: 0.25, side: THREE.DoubleSide, depthWrite: false }));
  const edges = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.CylinderGeometry(r.R, r.R, s.gabaritHeight, 32)), new THREE.LineBasicMaterial({ color: VCOL[r.verdict] }));
  const gab = new THREE.Group(); gab.add(cyl, edges); gab.visible = false; scene.add(gab);
  gab.add(label('N', new THREE.Vector3(0, 15, -Math.max(60, r.R * 2.5)), 0xffffff));
  if (d.wind) {
    const to = (d.wind.fromDeg + 180) * Math.PI / 180, dir = new THREE.Vector3(Math.sin(to), 0, -Math.cos(to)), len = Math.max(30, r.R * 1.2);
    const start = dir.clone().multiplyScalar(-len / 2).add(new THREE.Vector3(0, s.gabaritHeight + 25, 0));
    gab.add(new THREE.ArrowHelper(dir, start, len, 0x1d6fe0, len * 0.3, len * 0.18));
    gab.add(label(`Vent ${String(Math.round(d.wind.fromDeg)).padStart(3, '0')}° ${Math.round(d.wind.speedKt)} kt`, start.clone().add(new THREE.Vector3(0, 8, 0)), 0x1d6fe0));
  }
  // Les tuiles grossières arrivent d'abord (surface approximative), puis les fines : on recale le gabarit
  // et la caméra (même décalage) pendant la première minute.
  const y0 = r.roof && Number.isFinite(g.mnh?.[k * g.n + k]) ? g.mnh[k * g.n + k] : 0; // sol, ou toit en mode toit (LiDAR)
  gab.position.y = y0 + s.gabaritHeight / 2 + 0.2; gab.visible = true;
  controls.target.y = y0; camera.position.y += y0;
  // lignes électriques et mesure : sol = relief IGN, recalé sur la surface Google (décalage « off »)
  let off = 0;
  const zc = g.mnt[k * g.n + k] || 0;
  const ground = (x, y) => {
    const j = Math.min(g.n - 1, Math.max(0, Math.floor((x + g.half) / g.res))), i = Math.min(g.n - 1, Math.max(0, Math.floor((g.half - y) / g.res)));
    const v = g.mnt[i * g.n + j]; return (Number.isFinite(v) ? v - zc : 0) + off;
  };
  const linesGroup = new THREE.Group(); scene.add(linesGroup);
  const linePicks = [];
  if (g.half && d.lines) { const o = off; off = 0; addLines(linesGroup, d, g.half, ground, linePicks, zc); if (d.lamps) addLamps(linesGroup, d.lamps.list, g.half, ground, linePicks); off = o; }
  const tools = attachMeasure({ invalidate: () => loop?.invalidate(), el, renderer, camera, scene, d, R: r.R, ground, formats, half: g.half || 3000, showDz: false, stackTop: 'calc(136px + env(safe-area-inset-top))',
    pick: (rc) => rc.intersectObjects([tiles.group, linesGroup], true)[0] });
  const ray = new THREE.Raycaster(); let placed = false, lastTry = 0, t0 = -1;
  const place = (t) => {
    if (t0 < 0) t0 = t;
    if (t - lastTry < 700 || t - t0 > 60000) return; lastTry = t;
    ray.set(new THREE.Vector3(0, y0 + 40, 0), new THREE.Vector3(0, -1, 0));
    const hit = ray.intersectObject(tiles.group, true)[0];
    if (!hit) return;
    const y = hit.point.y, dy = y - controls.target.y;
    // le repère est déjà calé sur l'altitude IGN du point (y ≈ 0 au sol, ou hauteur du toit) : on ignore
    // les tuiles grossières du globe (surface fausse de plusieurs km) et on n'accepte qu'un recalage fin
    if (Math.abs(y - y0) > 80) return;
    if (placed && Math.abs(dy) < 0.3) return;
    gab.position.y = y + s.gabaritHeight / 2 + 0.2;
    controls.target.y += dy; camera.position.y += dy;
    off = y - y0; linesGroup.position.y = off; tools.drawPins();
    gab.visible = true; placed = true;
  };

  const diag = document.createElement('div');
  diag.style.cssText = 'position:absolute;left:8px;right:8px;bottom:calc(26px + env(safe-area-inset-bottom));font-size:11px;color:#fff;background:rgba(0,0,0,.55);padding:3px 6px;border-radius:6px;pointer-events:none';
  el.appendChild(diag);
  // tant que des tuiles arrivent ou se fondent (et un peu après), on continue ; ensuite, image seulement si la caméra bouge
  let until = 0;
  const wake = () => { until = performance.now() + 1500; loop?.invalidate(); };
  const loading = () => { const st = tiles.stats; return st.queued + st.downloading + st.parsing > 0 || (!failed && !tiles.visibleTiles.size); };
  loop = renderLoop({
    el, renderer, scene, camera, controls, onResize: () => tiles.setResolutionFromRenderer(camera, renderer),
    onFrame: (t) => {
      camera.updateMatrixWorld(); tiles.update(); place(t); showInfo();
      return performance.now() < until || loading();
    },
  });
  for (const ev of ['needs-update', 'needs-render', 'load-tileset', 'load-model', 'load-error', 'tile-visibility-change']) tiles.addEventListener(ev, wake);
  controls.addEventListener('change', wake);
  wake();
  function showInfo() {
    if (attrEl) { const a = tiles.getAttributions().map((x) => x.value).filter((v) => typeof v === 'string'); attrEl.textContent = 'Google' + (a.length ? ' · ' + [...new Set(a)].join(' · ') : '') + ` · tuiles ${tiles.visibleTiles.size}`;
      const st = tiles.stats, root = String(tiles.rootURL || '').replace(/^https?:\/\//, '').replace(/[?#].*/, '').slice(0, 40);
      diag.hidden = tiles.visibleTiles.size > 0 && !lastErr;
      if (diag) diag.textContent = `Diagnostic : source ${root || '?'} · chargées ${st.loaded} · en cours ${st.queued + st.downloading + st.parsing} · échecs ${st.failed} · champ ${st.inFrustum}/${st.used} · sol ${placed ? Math.round(controls.target.y) + ' m' : '?'} · cam ${Math.round(camera.position.y)} m` + (lastErr ? ` · erreur : ${lastErr}` : ''); }
  }
  return {
    _debug: () => ({ visible: tiles.visibleTiles.size, active: tiles.activeTiles.size, placed, gabY: gab.position.y, stats: tiles.stats, group: tiles.group.children.length }),
    dispose() {
      loop.stop(); controls.dispose(); tiles.dispose(); draco.dispose(); renderer.dispose(); el.innerHTML = '';
    },
  };
}
