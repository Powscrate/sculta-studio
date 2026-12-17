/**
 * Sculta Studio — Contenus de l'aide et exemples de code
 *
 * Données pures (aucune dépendance) : la grille d'exemples de démarrage et la
 * liste des raccourcis affichés par la modale « ? ».
 */

export const EXAMPLES = [
  {
    title: 'Cube',
    desc: 'Cube 30 mm avec arêtes adoucies',
    code: 'cube = box(30, 30, 30, z0=0)\n  | bevel(vertical, 2)\n  | mat("acier", color=(0.55, 0.68, 0.85), metallic=0.9, roughness=0.25)',
  },
  {
    title: 'Sphère',
    desc: 'Sphère de rayon 15 mm',
    code: 'sphere = sphere(15)\n  | mat("mat", color=(0.78, 0.60, 0.95), roughness=0.35)',
  },
  {
    title: 'Cylindre',
    desc: 'Cylindre Ø16 × 30 mm',
    code: 'cylindre = cyl(8, 30, segs=48, z0=0)\n  | bevel(top_rim, 1.2)\n  | mat("alu", color=(0.72, 0.75, 0.80), metallic=0.85, roughness=0.3)',
  },
  {
    title: 'Booléen (soustraction)',
    desc: 'Cube avec sphère évidée',
    code: 'piece = box(30, 30, 30, z0=0)\n  | cut(sphere(12))\n  | mat("piece", color=(0.90, 0.55, 0.25), roughness=0.5)',
  },
  {
    title: 'Échappée (extrusion)',
    desc: 'Plaque carrée extrudée 4 mm',
    code: 'plaque = extrude2d([(-10, -10), (10, -10), (10, 10), (-10, 10)], 0, 4)\n  | bevel(all, 0.6)\n  | mat("plaque", color=(0.30, 0.78, 0.55), roughness=0.6)',
  },
  {
    title: 'Assemblage',
    desc: 'Deux cubes nommés',
    code: 'a = box(20, 20, 20, z0=0)\n  | mat("a", color=(0.55, 0.68, 0.85), metallic=0.9, roughness=0.25)\nb = box(20, 20, 20, z0=0) | move(25, 0, 0)\n  | mat("b", color=(0.95, 0.55, 0.35), roughness=0.4)',
  },
  {
    title: 'Tore',
    desc: 'Anneau R 15, tube 4 mm',
    code: 'anneau = torus(15, 4)\n  | mat("anneau", color=(0.95, 0.80, 0.35), metallic=0.7, roughness=0.25)',
  },
  {
    title: 'Cône',
    desc: 'Cône h 25 mm, rayon 10 mm',
    code: 'cone = cone(10, 0, 25)\n  | mat("cone", color=(0.85, 0.35, 0.45), roughness=0.45)',
  },
];

export const HELP_GROUPS = [
  ['Vues', [
    ['1 / 3 / 7 · pavé num.', 'Face / Côté / Dessus'],
    ['Maj ou Ctrl + 1/3/7', 'Vue opposée'],
    ['Maj + 4  (ou boutons 3D / 2D)', 'Basculer 3D temps réel ⇄ planche 2D multi-vues'],
    ['5', 'Perspective ⇄ Orthographique (3D) · Vues multiples ⇄ vue unique (2D)'],
    ['Mode 2D : clic sur une tuile', 'Agrandir cette vue'],
    ['Clic sur les bulles X Y Z', 'Vue alignée'],
    ['· (point) ou ,', 'Cadrer la sélection'],
    ['Origine (Home)', 'Cadrer tout le modèle'],
    ['Clic droit / molette', 'Tourner la vue / zoomer'],
    ['Maj + clic droit, ou Ctrl + glisser', 'Déplacer la vue (pan)'],
  ]],
  ['Objets', [
    ['G / R / S', 'Déplacer / Tourner / Redimensionner'],
    ['X / Y / Z pendant un geste', 'Verrouiller un axe'],
    ['Maj + glisser (poignée)', 'Plan libre'],
    ['Alt + glisser (rotation / échelle)', 'Pas de 15° / 0,1'],
    ['Échap', 'Annuler le geste'],
    ['Maj + D', 'Dupliquer la sélection'],
    ['H', 'Masquer / afficher la pièce sélectionnée'],
    ['Maj + H', 'Tout afficher'],
    ['/ (ou clic droit dans l’outliner)', 'Isoler la sélection (rappel : retour à l’état précédent)'],
    ['Œil de l’outliner', 'Masquer une pièce (3D et planche 2D)'],
    ['Suppr / Retour arrière', 'Supprimer la sélection'],
    ['F2 ou double-clic sur le nom', 'Renommer'],
    ['Clic dans la vue 3D', 'Sélectionner une pièce'],
  ]],
  ['Écrire du code', [
    ['Tab / Maj + Tab', 'Indenter / désindenter (ligne ou sélection)'],
    ['Entrée', 'Indentation auto après « | » ou parenthèse ouverte'],
    ['Échap dans l’éditeur', 'Libérer le clavier (Tab sort du champ)'],
    ['Erreur signalée', 'La ligne fautive passe en rouge et défile à l’écran'],
  ]],
  ['Historique & fichiers', [
    ['Ctrl + Z · Ctrl + Maj + Z · Ctrl + Y', 'Annuler · Rétablir'],
    ['Ctrl + Entrée', 'Exécuter le code'],
    ['Ctrl + S', 'Enregistrer (.sculta)'],
    ['Ctrl + O', 'Ouvrir un fichier'],
    ['Ctrl + K', 'Palette de commandes (actions, pièces, exemples)'],
    ['Glisser-déposer', 'Fichier .sculta ou maillage'],
    ['?', 'Cette aide'],
  ]],
];
