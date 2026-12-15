import { defineConfig } from 'vite';
// base relative : fonctionne sur GitHub Pages (sous-dossier) comme sur Netlify.
export default defineConfig({ base: './', build: { target: 'es2020' } });
