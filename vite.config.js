import { defineConfig } from 'vite';
import { execSync } from 'node:child_process';
let sha = 'dev';
try { sha = execSync('git rev-parse --short HEAD').toString().trim(); } catch { /* hors git */ }
const stamp = new Date().toLocaleString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'short', timeStyle: 'short' });
// base relative : fonctionne sur GitHub Pages (sous-dossier) comme sur Netlify.
export default defineConfig({
  base: './',
  build: { target: 'es2020' },
  define: { __APP_VERSION__: JSON.stringify(`${stamp} (${sha})`) },
});
