/**
 * Vue « Google 3D » (option) : maillages photoréalistes Google (comme Google Earth) autour de la DZ,
 * diffusés par Cesium ion (offre gratuite Community, sans carte bancaire, usage perso),
 * avec le gabarit machine posé dessus. Chargée seulement à la demande.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { TilesRenderer } from '3d-tiles-renderer';
import { CesiumIonAuthPlugin, GLTFExtensionsPlugin, TileCompressionPlugin, ReorientationPlugin, TilesFadePlugin } from '3d-tiles-renderer/plugins';

const VCOL = { favorable: 0x2fbf6b, corde: 0xf0a32b, defavorable: 0xe5484d };

export function createGoogleView(el, attrEl, d, apiKey, onError, testURL) {
  const { result: r, settings: s, grid: g } = d;
  const W = el.clientWidth, H = el.clientHeight;
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(1.5, window.devicePixelRatio)); renderer.setSize(W, H);
  el.appendChild(renderer.domElement);
  const scene = new THREE.Scene(); scene.background = new THREE.Color(0x9cc3e6);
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
  scene.add(tiles.group);
  let failed = false, lastErr = '';
  tiles.addEventListener('load-error', (e) => {
    const msg = String(e?.error?.message || e?.error || '');
    lastErr = msg.slice(0, 90) + (e?.url ? ' @' + String(e.url).replace(/^https?:\/\//, '').replace(/[?#].*/, '').slice(0, 45) : '');
    if (failed) return; failed = true;
    onError(/40[013]|token|unauthor/i.test(msg) ? 'Google 3D refusé : vérifiez le jeton Cesium ion (réglages ⚙), ou quota du mois atteint.' : 'Google 3D : erreur de chargement (' + msg.slice(0, 80) + ')');
  });

  // gabarit : posé sur la surface Google trouvée au centre (sol ou toit), dès que les tuiles sont là
  const cyl = new THREE.Mesh(new THREE.CylinderGeometry(r.R, r.R, s.gabaritHeight, 64, 1, true),
    new THREE.MeshBasicMaterial({ color: VCOL[r.verdict], transparent: true, opacity: 0.25, side: THREE.DoubleSide, depthWrite: false }));
  const edges = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.CylinderGeometry(r.R, r.R, s.gabaritHeight, 32)), new THREE.LineBasicMaterial({ color: VCOL[r.verdict] }));
  const gab = new THREE.Group(); gab.add(cyl, edges); gab.visible = false; scene.add(gab);
  if (d.wind) {
    const to = (d.wind.fromDeg + 180) * Math.PI / 180, dir = new THREE.Vector3(Math.sin(to), 0, -Math.cos(to)), len = Math.max(30, r.R * 1.2);
    gab.add(new THREE.ArrowHelper(dir, dir.clone().multiplyScalar(-len / 2).add(new THREE.Vector3(0, s.gabaritHeight + 25, 0)), len, 0x1d6fe0, len * 0.3, len * 0.18));
  }
  // Les tuiles grossières arrivent d'abord (surface approximative), puis les fines : on recale le gabarit
  // et la caméra (même décalage) pendant la première minute.
  const y0 = r.roof && Number.isFinite(g.mnh?.[k * g.n + k]) ? g.mnh[k * g.n + k] : 0; // sol, ou toit en mode toit (LiDAR)
  gab.position.y = y0 + s.gabaritHeight / 2 + 0.2; gab.visible = true;
  controls.target.y = y0; camera.position.y += y0;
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
    gab.visible = true; placed = true;
  };

  const diag = document.createElement('div');
  diag.style.cssText = 'position:absolute;left:8px;right:8px;bottom:calc(26px + env(safe-area-inset-bottom));font-size:11px;color:#fff;background:rgba(0,0,0,.55);padding:3px 6px;border-radius:6px;pointer-events:none';
  el.appendChild(diag);
  let raf = 0, alive = true;
  const loop = (t) => {
    if (!alive) return;
    controls.update(); camera.updateMatrixWorld(); tiles.update(); place(t || 0);
    renderer.render(scene, camera);
    if (attrEl) { const a = tiles.getAttributions().map((x) => x.value).filter((v) => typeof v === 'string'); attrEl.textContent = 'Google' + (a.length ? ' · ' + [...new Set(a)].join(' · ') : '') + ` · tuiles ${tiles.visibleTiles.size}`;
      const st = tiles.stats, root = String(tiles.rootURL || '').replace(/^https?:\/\//, '').replace(/[?#].*/, '').slice(0, 40);
      if (diag) diag.textContent = `Diagnostic : source ${root || '?'} · chargées ${st.loaded} · en cours ${st.queued + st.downloading + st.parsing} · échecs ${st.failed} · champ ${st.inFrustum}/${st.used} · sol ${placed ? Math.round(controls.target.y) + ' m' : '?'} · cam ${Math.round(camera.position.y)} m` + (lastErr ? ` · erreur : ${lastErr}` : ''); }
    raf = requestAnimationFrame(loop);
  };
  loop();
  const onResize = () => { const w = el.clientWidth, h = el.clientHeight; camera.aspect = w / h; camera.updateProjectionMatrix(); renderer.setSize(w, h); tiles.setResolutionFromRenderer(camera, renderer); };
  window.addEventListener('resize', onResize);
  return {
    _debug: () => ({ visible: tiles.visibleTiles.size, active: tiles.activeTiles.size, placed, gabY: gab.position.y, stats: tiles.stats, group: tiles.group.children.length }),
    dispose() {
      alive = false; cancelAnimationFrame(raf); window.removeEventListener('resize', onResize);
      controls.dispose(); tiles.dispose(); draco.dispose(); renderer.dispose(); el.innerHTML = '';
    },
  };
}
