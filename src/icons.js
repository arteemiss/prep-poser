/** Pictogrammes de l'interface (traits 24 × 24, couleur du texte). Aucun emoji : même rendu sur tous les appareils. */
const P = {
  loupe: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/>',
  gps: '<circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>',
  couches: '<path d="m12 3 9 5-9 5-9-5z"/><path d="m3 12.5 9 5 9-5"/><path d="m3 16.5 9 5 9-5"/>',
  regle: '<path d="m3 16 13-13 5 5L8 21z"/><path d="m7 12 2 2M10 9l2.5 2.5M13 6l2 2"/>',
  epingle: '<path d="M12 21.5s7-6.6 7-12a7 7 0 0 0-14 0c0 5.4 7 12 7 12z"/><circle cx="12" cy="9.5" r="2.4"/>',
  cercle: '<circle cx="12" cy="12" r="9" stroke-dasharray="4 2.5"/><path d="M12 12h9"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/>',
  dz: '<circle cx="12" cy="12" r="9"/><path d="M9 7.500v9M15 7.500v9M9 12h6"/>',
  oeil: '<path d="M2 12s3.6-6.5 10-6.500S22 12 22 12s-3.6 6.5-10 6.500S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  dossier: '<path d="M6 3h12v18l-6-4.500L6 21z"/>',
  reglages: '<path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.8"/><circle cx="8" cy="17" r="2.8"/>',
  cube: '<path d="m12 2.5 8.5 4.800v9.400L12 21.500l-8.5-4.800V7.300z"/><path d="m3.5 7.3 8.5 4.9 8.5-4.900M12 12.200v9.3"/>',
  itineraire: '<circle cx="5" cy="19" r="2.2"/><circle cx="19" cy="5" r="2.2"/><path d="M7.2 19H15a3.5 3.5 0 0 0 0-7H9a3.5 3.5 0 0 1 0-7h7.8"/>',
  partager: '<path d="M12 15V3M7.5 7.5 12 3l4.5 4.500M5 12v8.500h14V12"/>',
  externe: '<path d="M14 4h6v6M20 4l-9 9M18 14v6H4V6h6"/>',
  copier: '<path d="M9 9h11v12H9z"/><path d="M15 9V3H4v12h5"/>',
  fermer: '<path d="m5 5 14 14M19 5 5 19"/>',
  retour: '<path d="M20 12H4M10.5 5.5 4 12l6.5 6.5"/>',
  bas: '<path d="m5 9 7 7 7-7"/>',
  droite: '<path d="m9 5 7 7-7 7"/>',
  corbeille: '<path d="M4 6.500h16M9 6.500V3.500h6v3M6 6.500l1 14h10l1-14M10 10.500v6M14 10.500v6"/>',
  oui: '<path d="m4.5 12.5 5 5 10-11"/>',
  non: '<path d="m6 6 12 12M18 6 6 18"/>',
  corde: '<path d="M4 4h16M12 4v13"/><path d="M8.5 13.5 12 17l3.5-3.5"/>',
  outils: '<path d="M4 6h16M4 12h16M4 18h10"/>',
  alerte: '<path d="M12 3 1.8 20.5h20.4z"/><path d="M12 10v5M12 17.6v.2"/>',
  eclair: '<path d="M13 2 5 13.500h6L10 22l8.5-12h-6z" fill="currentColor" stroke="none"/>',
  nappe: '<path d="M3 9c3-3 6 3 9 0s6 3 9 0v8c-3 3-6-3-9 0s-6-3-9 0z"/>',
  recalculer: '<path d="M20 12a8 8 0 1 1-2.4-5.700M20 3v5h-5"/>',
};
export const icon = (name) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${P[name] || ''}</svg>`;
/** Contenu d'un bouton : pictogramme + libellé. */
export const btn = (name, text) => `${icon(name)}<span>${text}</span>`;
/** Remplace les <i data-i="nom"> du HTML par leur pictogramme. */
export function hydrateIcons(root = document) { for (const el of root.querySelectorAll('i[data-i]')) el.outerHTML = icon(el.dataset.i); }
