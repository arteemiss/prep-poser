/** Fiabilité des hauteurs d'obstacles : avertissement quand le LiDAR HD manque (fonctions pures, testables sans navigateur). */

/** Part de mailles sans donnée tolérée avant d'avertir (bords d'arrondi). */
const MISSING_MIN = 0.001;

/**
 * Qualité des hauteurs d'obstacles d'une grille.
 * @param lidar true si le sursol vient du LiDAR HD
 * @param raw sursol brut, avant remplacement des trous par 0 (null si aucune source)
 * @param unreachable true si le LiDAR manque parce que le serveur n'a pas répondu (et non faute de couverture)
 * @returns {kind:'ok'|'partial'|'coarse'|'none', missing, unreachable}
 */
export function obstacleQuality(lidar, raw, unreachable = false) {
  if (!raw) return { kind: 'none', missing: 1, unreachable };
  let holes = 0;
  for (let k = 0; k < raw.length; k++) if (!Number.isFinite(raw[k])) holes++;
  const missing = holes / raw.length;
  if (!lidar) return { kind: 'coarse', missing, unreachable };
  return { kind: missing > MISSING_MIN ? 'partial' : 'ok', missing, unreachable: false };
}

/** Avertissement à afficher pour une grille, ou null si le LiDAR HD la couvre entièrement. */
export function reliefWarning(grid) {
  if (!grid) return null;
  // DZ enregistrées avant l'ajout de `obst` : on se rabat sur le libellé de la source
  const q = grid.obst || { kind: !grid.mnh ? 'none' : /grossier\)/.test(grid.source || '') ? 'coarse' : 'ok', missing: 0 };
  if (q.kind === 'ok') return null;
  const holes = `${Math.max(1, Math.round(q.missing * 100))} %`;
  const w = {
    coarse: { title: 'LiDAR HD absent : obstacles sous-estimés', text: 'Hauteurs tirées d\'un modèle grossier : pylônes, antennes et arbres isolés peuvent manquer ou être bien plus hauts qu\'affiché.' + (q.missing > MISSING_MIN ? ` Aucune donnée sur ${holes} de la zone.` : '') },
    none: { title: 'Hauteur des obstacles inconnue', text: 'Aucune donnée ici : bâtiments et arbres ne sont pas pris en compte dans le résultat.' },
    partial: { title: `LiDAR HD incomplet : ${holes} de la zone sans donnée`, text: 'Les obstacles des parties non couvertes n\'apparaissent pas.' },
  }[q.kind];
  return { kind: q.kind, title: w.title, text: w.text + (q.unreachable ? ' Le serveur IGN n\'a pas répondu : relancez l\'analyse pour réessayer.' : '') };
}

/** Bandeau d'avertissement (texte fixe, sans donnée extérieure). */
export const reliefWarningHtml = (w) => `<div><b>${w.title}</b><span>${w.text}</span></div>`;

/** Lignes électriques non chargées (service injoignable), ou null. li : résultat de loadLines. « Aucune ligne » serait alors faux. */
export function linesWarning(li) {
  if (!li || li.pending || !li.failed) return null;
  const ko = (li.status || []).filter((x) => !x.ok).map((x) => x.name), all = !ko.length || ko.length === li.status.length;
  const enedis = !all && ko.every((x) => x.startsWith('Enedis'));
  return {
    kind: 'lines',
    title: all ? 'Lignes électriques non chargées' : enedis ? `Lignes ${ko.length > 1 ? 'Enedis' : ko[0]} non chargées` : `Lignes non chargées : ${ko.join(', ')}`,
    text: (enedis ? `Le service Enedis ne répond pas : ${ko.length > 1 ? 'les lignes basse et moyenne tension manquent' : 'une partie des lignes manque'} sur la carte, en 3D et dans le verdict.` : 'Le service ne répond pas : des lignes manquent sur la carte, en 3D et dans le verdict.') + ' Relancez l\'analyse plus tard.',
  };
}
