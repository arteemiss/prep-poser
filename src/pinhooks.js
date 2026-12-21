/** Lien entre l'appli et les vues 3D pour les épingles (module léger, sans three.js). */
export const pinHooks = { list: () => [], edit: async () => null, ring: () => null, editRing: async () => false }; // ring : rayon du cercle autour de la DZ (m) ou null
