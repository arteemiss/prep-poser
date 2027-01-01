# Prep Poser

Appli web (téléphone, tablette) qui aide un équipage d'hélicoptère à choisir une zone de poser (DZ). Tout tourne dans le
navigateur : Vite, Leaflet, three.js, sans serveur. En ligne : https://arteemiss.github.io/prep-poser/
Parler à Leon en français, simplement.

## Commandes
- `npm ci`, puis `npm run dev` (ajouter `?demo` ou `?demo=toit` à l'adresse pour des données fictives)
- `npm test` : calculs seuls, 3 s
- `npm run build && npm run verif` : ouvre l'appli sur 4 vraies DZ, contrôle les sources et fait des captures dans `verif/` (40 s)
  - `-- --sources` : sources seulement ; `-- --dz=lat,lon` : une DZ précise ; `-- --avant-apres` : images comparées à la branche publiée (`git fetch` d'abord)
- Ne pas réécrire de script de navigateur jetable : compléter `scripts/verif.mjs`.

## Publier
- La branche par défaut, publiée à chaque envoi, est `claude/project-thread-enegun`. Il n'y a pas de `main`.
- Partir de cette branche à jour, passer par une PR, attendre la vérification verte, fusionner, puis dire à Leon ce qui a été fusionné.
  Il n'a pas à fusionner lui-même.
- **Changement d'aspect (3D, couleurs, disposition) : envoyer d'abord à Leon les images `--avant-apres` et attendre son oui.**
- Une vérification rouge à cause d'une source en panne n'est pas un bug de la PR : le dire, ne pas affaiblir le contrôle.

## Règles de l'appli
- Légère et rapide d'abord (appareils lents, réseau instable). Toute fonction gourmande est une option, désactivée par défaut.
- Rien de payant, ni de compte avec facturation, même à l'essai.
- Sécurité : une donnée manquante s'affiche comme inconnue, jamais comme « aucun obstacle » ou « aucune ligne » (`src/relief.js`).
- Le dépôt est public : pas de jeton, pas d'adresse ni de DZ de Leon dans le code, les tests ou les PR.
- Interface : variables en tête de `src/style.css`, pictogrammes de `src/icons.js`, pas d'emoji ni de fond blanc.
- 3D : tout ajout à la scène appelle `invalidate()` (image redessinée à la demande). Les outils communs aux vues sont dans `src/tools3d.js`.

## Où est quoi
- `src/main.js` : écrans et enchaînements (gros fichier : chercher les titres `/* ---- … ---- */`) ; `index.html` : fenêtres
- `src/data.js` : tous les appels réseau ; `src/lineheight.js`, `src/relief.js` : lignes et avertissements
- Calculs purs, testés : `analysis.js` (verdict), `search.js` (recherche de DZ), `infil.js` (itinéraires masqués), `geo.js`, `roof.js`, `rose.js`
- 3D : `view3d.js` (IGN), `google3d.js`, `infil3d.js`, `mesh3d.js` (« 3D nette », essai)
- Mettre la logique nouvelle dans un module testable plutôt que dans `main.js`.

## Déjà refusé par Leon, ne pas refaire
- 3D en colonnes, 3D « Détaillée », 3D « nette » par défaut (trouvée moins belle), points d'accès aux toits
- Clé Google payante, antennes ANFR, et les idées qui existent ailleurs : fiche DZ, hors ligne par secteur, nature du sol, soleil et nuit,
  altitude-densité, espaces aériens, comparateur, carnet, câbles et éoliennes
