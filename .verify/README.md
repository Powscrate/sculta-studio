# Vérifications Sculta Studio

- `check.mjs` — contrôles statiques (syntaxe des modules, identifiants
  `index.html` ↔ `main.js`, invariants d'interface, README). Aucune dépendance :
  `npm run verify` ou `node .verify/check.mjs`.
- `shots/` — captures locales de référence (non versionnées) de l'interface (34 images, numérotées dans
  l'ordre des étapes : moteur, vues, WebGL absent, 2D multi-vues, éditeur,
  visibilité, analyse, palette, thème, sélection multiple, export pièce).

Les tests navigateur (Playwright + Chromium headless) vivent hors du dépôt
(`/tmp/browser/*.mjs`) : ils pilotent le serveur Vite dev (`npm run dev`) et
vérifient les parcours réels (exécution, brouillon, imports GLB, 2D/3D, sans
WebGL, palette, exports…).
