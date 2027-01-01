/**
 * Vérification de l'appli sur de vraies DZ (voir CLAUDE.md).
 *   npm run verif                         sources + appli construite (dist), captures dans verif/
 *   npm run verif -- --sources            sources de données seulement (rapide, sans navigateur)
 *   npm run verif -- --avant-apres        + même chose sur la version publiée, images avant/après à montrer
 *   npm run verif -- --dz=48.85,2.29      captures sur cette DZ au lieu des DZ de référence
 * Sort en erreur (code 1) si l'appli casse ou si une source indispensable manque. « AVIS » n'est pas bloquant.
 */
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, readFileSync, symlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';

const arg = (n) => { const a = process.argv.find((x) => x === `--${n}` || x.startsWith(`--${n}=`)); return a && (a.split('=')[1] || true); };
const PUBLIEE = 'origin/claude/project-thread-enegun', PORT = 4178, OUT = 'verif'; // branche publiée = « avant » (faire git fetch d'abord)
// Derrière un proxy (conteneur Claude), le fetch de Node ne le suit que si on le demande.
if (process.env.HTTPS_PROXY && !process.env.NODE_USE_ENV_PROXY) {
  const p = spawn(process.execPath, ['--no-warnings', ...process.argv.slice(1)], { stdio: 'inherit', env: { ...process.env, NODE_USE_ENV_PROXY: '1' } });
  p.on('exit', (c) => process.exit(c ?? 1)); await new Promise(() => {});
}

/** DZ de référence, lieux publics. min : nombre minimal de tronçons attendus (environ la moitié du relevé du 01/01/2027, rayon 500 m). */
const DZS = [
  { id: 'creys', nom: 'Creys (BT, HTA et HTB)', lat: 45.75, lon: 5.48, min: { BT: 4, HTA: 6, 'HTB IGN': 1 }, relief: 'ok' },
  { id: 'regie', nom: 'Près de Grenoble (régie locale)', lat: 45.0775, lon: 5.848, min: { BT: 35, HTA: 9, 'HTB IGN': 1 }, relief: 'ok' },
  { id: 'ville', nom: 'Tour Eiffel (obstacle haut)', lat: 48.8584, lon: 2.2945, min: {}, relief: 'ok', haut: 250 },
  { id: 'sans-lidar', nom: 'Finistère (LiDAR HD absent)', lat: 48.11346, lon: -3.72002, min: { BT: 12, HTA: 6 }, relief: 'coarse', avis: true },
];
const errors = [], notes = [];
const ok = (m) => console.log('  ok     ' + m), ko = (m) => { errors.push(m); console.log('  ERREUR ' + m); }, avis = (m) => { notes.push(m); console.log('  AVIS   ' + m); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const retry = async (f) => { try { return await f(); } catch { await wait(8000); return f(); } }; // une coupure passagère n'est pas une panne

/* ---------------- Sources de données (le code de l'appli, sans navigateur) ---------------- */
async function sources() {
  const d = await import('../src/data.js');
  const hosts = {}, net = globalThis.fetch;
  globalThis.fetch = async (u, o) => { // un échec rattrapé par la source de secours doit quand même se voir
    const h = new URL(u).host, s = (hosts[h] ??= { ok: 0, ko: 0 });
    try { const r = await net(u, o); s[r.ok ? 'ok' : 'ko']++; return r; } catch (e) { s.ko++; throw e; }
  };
  // les lignes ont un cache partagé : une DZ après l'autre ; le relief en parallèle
  const lines = (async () => {
    for (const z of DZS) {
      const li = await retry(async () => { const r = await d.loadLines(z.lat, z.lon, 500); if (r.failed) throw r; return r; }).catch((e) => e);
      for (const s of li.status || []) {
        const m = `${z.nom} : lignes ${s.name}, ${s.n} tronçons`;
        if (!s.ok) ko(`${z.nom} : lignes ${s.name} injoignables`); else if (s.n < (z.min[s.name] || 0)) ko(`${m} (au moins ${z.min[s.name]} attendus)`); else ok(m);
      }
      if (!li.status) ko(`${z.nom} : lignes, ${li.message}`);
    }
  })();
  const relief = DZS.map((z) => retry(() => d.loadGrid(z.lat, z.lon, 150, 1).then((g) => { if (g.obst.unreachable) throw new Error('LiDAR injoignable'); return g; })).then((g) => {
    const top = g.mnh ? Math.round(g.mnh.reduce((a, v) => Math.max(a, v), 0)) : null, m = `${z.nom} : relief ${g.source}, plus haut obstacle ${top} m`;
    if (z.haut && !(top >= z.haut)) ko(`${m} (au moins ${z.haut} m attendus)`); else if (g.obst.kind !== z.relief) avis(`${m} (qualité « ${g.obst.kind} » au lieu de « ${z.relief} » : couverture changée ?)`); else ok(m);
  }, (e) => ko(`${z.nom} : relief, ${e.message}`)));
  const geo = retry(() => d.geocode('place Bellecour Lyon')).then((r) => (r[0] && Math.abs(r[0].lat - 45.757) < 0.01 ? ok('recherche d\'adresse') : ko('recherche d\'adresse : résultat inattendu')), (e) => ko('recherche d\'adresse : ' + e.message));
  const vent = retry(() => d.loadWind(45.75, 5.48)).then((w) => ok(`vent ${Math.round(w.fromDeg)}° ${Math.round(w.speedKt)} kt`), (e) => avis('vent indisponible : ' + e.message));
  const secours = net('https://opendata.enedis.fr/data-fair/api/v1/datasets/reseau-bt/lines?size=1', { signal: AbortSignal.timeout(12000) })
    .then((r) => (r.ok ? ok('Enedis (secours des lignes)') : avis(`Enedis (secours des lignes) : HTTP ${r.status}`)), (e) => avis('Enedis (secours des lignes) : ' + e.message));
  await Promise.all([lines, ...relief, geo, vent, secours]);
  globalThis.fetch = net;
  const ore = hosts['opendata.agenceore.fr'];
  if (!ore?.ok) ko('Agence ORE (source principale des lignes) ne répond pas'); else if (ore.ko) avis(`Agence ORE : ${ore.ko} appel(s) en échec sur ${ore.ok + ore.ko}`);
}

/* ---------------- L'appli dans un navigateur ---------------- */
async function launch() {
  const need = createRequire(import.meta.url); let pw;
  for (const m of ['playwright', 'playwright-core', '/opt/node-tools/node_modules/playwright']) { try { pw = need(m); break; } catch { /* suivant */ } }
  if (!pw) throw new Error('Playwright introuvable : npm i --no-save playwright-core');
  const args = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
  return pw.chromium.launch({ args, ...(process.env.CI ? { channel: 'chrome' } : {}) });
}
const PHONE = { viewport: { width: 412, height: 880 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, TABLET = { viewport: { width: 1180, height: 820 }, deviceScaleFactor: 1, hasTouch: true };

/** Ouvre une DZ comme un lien partagé : fiche, 3D, puis recherche de DZ si demandé. tag : préfixe des captures ; strict : compter les erreurs. */
async function visit(browser, base, z, dir, { strict = true, ecran = PHONE, chercher = false } = {}) {
  const ctx = await browser.newContext({ ...ecran, serviceWorkers: 'block', locale: 'fr-FR', timezoneId: 'Europe/Paris' });
  const page = await ctx.newPage(), bad = strict ? ko : avis, lbl = `${z.nom}${dir.endsWith('avant') ? ' (version publiée)' : ''}`;
  page.on('pageerror', (e) => bad(`${lbl} : erreur dans la page, ${e.message}`));
  try {
    await page.goto(`${base}?dz=${z.lat},${z.lon}`);
    await page.waitForFunction(() => { const t = document.getElementById('details'); return t && !t.hidden && t.textContent.trim() && document.getElementById('busy').hidden; }, null, { timeout: 45000 });
    await wait(1500);
    const st = await page.evaluate(() => ({ v: document.getElementById('verdict').textContent, w: document.getElementById('reliefWarn').hidden ? '' : document.getElementById('reliefWarn').textContent }));
    if (!st.v.trim()) bad(`${lbl} : pas de verdict`);
    else if (/Lignes électriques non chargées/.test(st.w)) bad(`${lbl} : lignes non chargées dans l'appli`);
    else if (z.avis !== undefined && !st.w) bad(`${lbl} : l'avertissement LiDAR absent ne s'affiche pas`);
    else ok(`${lbl} : ${st.v}`);
    await page.screenshot({ path: `${dir}/${z.id}-fiche.png` });
    await page.click('#open3d');
    await page.waitForFunction(() => document.querySelector('#v3dCanvas canvas') && document.getElementById('busy').hidden, null, { timeout: 30000 });
    await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
    await wait(1500);
    const shot = await page.locator('#v3dCanvas').screenshot({ path: `${dir}/${z.id}-3d.png` });
    if (shot.length < 30000) bad(`${lbl} : 3D vide`); else ok(`${lbl} : 3D affichée`);
    if (chercher) {
      await page.click('#close3d'); await page.click('#searchBtn'); await page.click('#searchForm button.primary');
      await page.waitForFunction(() => document.getElementById('busy').hidden && /proposition|trouvée|Aucune/i.test(document.getElementById('sheet').textContent), null, { timeout: 45000 });
      ok(`${lbl} : recherche de DZ terminée`); await page.screenshot({ path: `${dir}/${z.id}-recherche.png` });
    }
  } catch (e) { bad(`${lbl} : ${e.message.split('\n')[0]}`); await page.screenshot({ path: `${dir}/${z.id}-echec.png` }).catch(() => {}); }
  await ctx.close();
}

/** Une image « avant | après » par vue, à envoyer telle quelle. */
async function compare(browser, zones) {
  const b64 = (f) => `data:image/png;base64,${readFileSync(f).toString('base64')}`;
  for (const z of zones) for (const v of ['fiche', '3d']) {
    try {
      const imgs = ['avant', 'apres'].map((d) => b64(`${OUT}/${d}/${z.id}-${v}.png`));
      const p = await browser.newPage({ viewport: { width: 1240, height: 900 }, deviceScaleFactor: 2 });
      await p.setContent(`<body style="margin:0;padding:16px;background:#efecd9;font:600 24px sans-serif;display:flex;gap:16px">${imgs.map((s, k) => `<div style="flex:1">${k ? 'Après' : 'Avant'}<img src="${s}" style="width:100%;margin-top:8px"></div>`).join('')}`);
      await p.screenshot({ path: `${OUT}/avant-apres-${z.id}-${v}.png`, fullPage: true }); await p.close();
      console.log(`  image  ${OUT}/avant-apres-${z.id}-${v}.png`);
    } catch (e) { avis(`comparaison ${z.id} ${v} : ${e.message.split('\n')[0]}`); }
  }
}

/** Sert le dossier dist d'un projet (un serveur par projet : Vite en refuse deux dans le même). Renvoie le processus, une fois prêt. */
async function serve(port, cwd) {
  const srv = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--port', port, '--strictPort'], { cwd, stdio: 'ignore' });
  for (let k = 0; ; k++) {
    try { await fetch(`http://localhost:${port}/`); return srv; }
    catch { if (k > 40 || srv.exitCode !== null) { srv.kill(); throw new Error(`serveur local non démarré dans ${cwd} (npm run build fait ?)`); } await wait(150); }
  }
}
/** Construit la version publiée dans verif/publiee/dist, sans toucher au dossier de travail. */
function buildPubliee() {
  const dir = resolve(OUT, 'publiee'); mkdirSync(dir, { recursive: true });
  execFileSync('tar', ['-x', '-C', dir], { input: execFileSync('git', ['archive', PUBLIEE], { maxBuffer: 1e9 }) });
  symlinkSync(resolve('node_modules'), `${dir}/node_modules`);
  execFileSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build'], { cwd: dir, stdio: 'ignore' });
  return dir;
}

async function app() {
  const dz = typeof arg('dz') === 'string' && arg('dz').split(',').map(Number), zones = dz ? [{ id: 'dz', nom: 'DZ demandée', lat: dz[0], lon: dz[1] }] : DZS;
  rmSync(OUT, { recursive: true, force: true }); for (const d of ['avant', 'apres']) mkdirSync(`${OUT}/${d}`, { recursive: true });
  const srvs = []; let browser;
  try {
    const base = `http://localhost:${PORT}/`, avant = `http://localhost:${PORT + 1}/`;
    srvs.push(await serve(PORT, '.'));
    if (arg('avant-apres')) srvs.push(await serve(PORT + 1, buildPubliee()));
    browser = await launch();
    const jobs = zones.map((z, k) => () => visit(browser, base, z, `${OUT}/apres`, { chercher: !dz && k === 0, ecran: !dz && k === 1 ? TABLET : PHONE }));
    if (arg('avant-apres')) jobs.push(...zones.map((z, k) => () => visit(browser, avant, z, `${OUT}/avant`, { strict: false, ecran: !dz && k === 1 ? TABLET : PHONE })));
    await Promise.all([0, 1].map(async () => { while (jobs.length) await jobs.shift()(); })); // 2 à la fois : la 3D logicielle charge le processeur
    if (arg('avant-apres')) await compare(browser, zones);
  } catch (e) { ko(e.message.split('\n')[0]); } finally { await browser?.close(); for (const s of srvs) s.kill(); }
}

await Promise.all([arg('dz') ? null : sources(), arg('sources') ? null : app()]);
const txt = [...errors.map((m) => `- ERREUR : ${m}`), ...notes.map((m) => `- Avis : ${m}`)].join('\n') || '- Tout va bien.';
mkdirSync(OUT, { recursive: true }); writeFileSync(`${OUT}/rapport.md`, txt + '\n');
console.log(`\n${errors.length} erreur(s), ${notes.length} avis`);
process.exit(errors.length ? 1 : 0);
