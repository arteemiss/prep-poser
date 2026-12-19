/** Réglages aéronef, sauvegardés sur l'appareil (localStorage). */
export const FIELDS = [
  { key: 'diameter', label: 'Diamètre de la zone', unit: 'm', min: 10, max: 150, step: 1 },
  { key: 'maxSlope', label: 'Dévers max', unit: '°', min: 1, max: 20, step: 0.5 },
  { key: 'gabaritHeight', label: 'Hauteur du gabarit (volume machine)', unit: 'm', min: 2, max: 40, step: 1 },
  { key: 'groundTol', label: 'Obstacle toléré au sol (herbe, cailloux)', unit: 'm', min: 0.1, max: 2, step: 0.1 },
  { key: 'approachAngle', label: 'Pente des couloirs d\'approche', unit: '°', min: 2, max: 30, step: 1 },
  { key: 'approachLength', label: 'Longueur des couloirs', unit: 'm', min: 30, max: 250, step: 10 },
  { key: 'window3d', label: 'Diamètre étudié en relief et en 3D (au-delà de 1 km, maille plus grosse)', unit: 'm', min: 150, max: 3000, step: 50 },
  { key: 'mapDiameter', label: 'Diamètre de recherche des lignes (carte)', unit: 'm', min: 300, max: 2000, step: 100 },
  { key: 'lineBuffer', label: 'Alerte ligne électrique au-delà de la zone', unit: 'm', min: 0, max: 100, step: 5 },
];

/** Qualité 3D : pas de la grille (m), segments max du maillage, taille de la photo. */
export const QUALITY = {
  rapide: { label: 'Rapide (2 m, réseau faible)', res: 2, seg: 150, photo: 512 },
  normale: { label: 'Normale (1 m)', res: 1, seg: 300, photo: 1024 },
  fine: { label: 'Fine (50 cm, plus lourd)', res: 0.5, seg: 600, photo: 2048 },
};

export const DEFAULT_PROFILES = {
  'Super Puma': { diameter: 50, maxSlope: 10, gabaritHeight: 10, groundTol: 0.5, approachAngle: 8, approachLength: 100, lineBuffer: 30, window3d: 300, mapDiameter: 1000,
    requireCorridor: false,
    rope: { enabled: false, maxHover: 15, margin: 3 } },
};

const KEY = 'prepposer.v1';
export function loadState() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    if (s && s.profiles && s.current && s.profiles[s.current]) return s;
  } catch { /* rien */ }
  return { current: 'Super Puma', profiles: structuredClone(DEFAULT_PROFILES), base: 'topo', quality: 'normale' };
}
export function saveState(s) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* plein ou privé */ } }
export const currentSettings = (s) => {
  const q = QUALITY[s.quality] ? s.quality : 'normale';
  const p = { ...DEFAULT_PROFILES['Super Puma'], ...s.profiles[s.current] };
  p.rope = { ...DEFAULT_PROFILES['Super Puma'].rope, ...(s.profiles[s.current].rope || {}) };
  p.quality = QUALITY[q]; p.qualityKey = q;
  return p;
};
