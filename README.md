# Prep Poser

Aide à la préparation d'un poser hélicoptère, pensée pour tablette et téléphone (équipage au sol ou en vol).

**Mode 1 – Vérifier une zone** : on saisit une adresse, une coordonnée GPS (`48.85, 2.35`, `N48°51.4' E002°21.1'`…),
on touche la carte ou on prend sa position GPS. L'app répond **FAVORABLE**, **CORDE LISSE** ou **DÉFAVORABLE**, avec :

- le dévers de la zone (plan moyen du sol, LiDAR HD IGN, à défaut RGE ALTI) ;
- les obstacles dans la zone (bâti, arbres, murets : modèle de hauteur LiDAR HD) ;
- les couloirs d'approche/départ dégagés dans 16 directions et l'axe conseillé face au vent ;
- les lignes électriques aériennes connues (BT et HTA : Agence ORE, Enedis et régies locales, secours Enedis ; HTB : IGN) ;
- le vent 0-100 m (Open-Meteo, modèle Météo-France), flèche sur la carte et en 3D ;
- une vue 3D (chargée seulement à la demande) avec le gabarit machine.

**Mode 2 – Proposer des DZ autour** (bouton « Trouver une DZ ») : autour du point analysé ou du centre de la carte, dans un rayon de
300 m à 3 km, l'app cherche les zones dégagées (bâti, arbres, eau, lignes, talus) au diamètre et au dévers du profil,
puis vérifie finement les meilleures comme en mode 1. Poser au sol, et corde lisse seulement si l'option est cochée.

Réglages par profil d'aéronef (défaut Super Puma : Ø 50 m, dévers 10°), option corde lisse (stationnaire 0-15 m).
Pour limiter le poids : relief/3D sur un diamètre de 300 m, lignes sur 1 km (réglables).

> Outil d'aide à la préparation. Données publiques incomplètes (hauteur des câbles connue seulement aux pylônes haute tension, 
> zones sensibles masquées par l'IGN). La reconnaissance visuelle reste obligatoire.

Essai sans réseau : ajouter `?demo` à l'adresse de l'app (données fictives).

## Interface

Couleurs jour et nuit en variables en tête de `src/style.css` (réglage Affichage : jour par défaut, nuit ou comme l'appareil),
pictogrammes dans `src/icons.js`, rose de poser dans `src/rose.js`. Police du système (rien à télécharger).

## Développement

```
npm install
npm run dev     # serveur local
npm test        # tests des calculs
npm run build   # version publiée (dossier dist)
npm run verif   # après build : vraies DZ, sources de données, captures
```

Publication automatique sur GitHub Pages à chaque envoi sur la branche par défaut, `claude/project-thread-enegun`.
