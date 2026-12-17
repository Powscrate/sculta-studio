# Sculta Studio

**Studio de modélisation 3D par le code, dans le navigateur.**

Sculta Studio est une application web autonome qui réunit, dans une seule page :

- un **moteur de modélisation 3D Sculta** compilé en WebAssembly (`sculta-3d`) —
  noyau polyédrique pure-Rust, chargé **localement** depuis le bundle (aucun CDN, aucun serveur) ;
- un **éditeur de code Sculta-Pipe** avec exécution instantanée (`Ctrl+Entrée`) ;
- une **aperçu 3D temps réel** propulsée par Three.js (orbite, filaire, cadrage automatique) ;
- un **inspecteur** qui permet de modifier n'importe quel objet **au clic, sans réécrire de code** ;
- des **poignées de transformation « à la Blender »** (déplacer, tourner, redimensionner) directement dans la vue 3D ;
- un **environnement complet « à la Blender »** : navigation par vues (gizmo de
  vue, pavé 1/3/7 + opposés, 5, `.`, `Home`), outliner, historique undo/redo,
  console + contrôle d'assemblage, autosave, glisser-déposer ;
- des **imports** (`.glb`, `.obj`, `.stl`) et des **exports** (`.glb`, `.stl`,
  `.step`, `.obj`, `.3mf`, `.svg`, `.png` de la vue ou planche 4 vues),
  plus l'enregistrement/ouverture de documents `.sculta`.

Le dépôt embarque un modèle d'exemple complet : **`renault4l-taxi.sculta`**,
une Renault 4L taxi modélisée entièrement en Sculta-Pipe (coque extrudée,
calandre, losange, phares ronds, galerie de toit, pare-chocs chromés — en millimètres).

---

## Démarrage

```bash
npm install
npm run dev        # http://localhost:5173
```

| Commande          | Rôle                                             |
| ----------------- | ------------------------------------------------ |
| `npm run dev`     | Serveur de développement Vite (port 5173, HMR)   |
| `npm run build`   | Build de production dans `dist/`                 |
| `npm run preview` | Sert le build de production (port 4173)          |

Prérequis : **Node.js 20.19+ ou 22.12+** (exigence de Vite 8). Le binaire
`sculta.wasm` est embarqué dans le paquet npm `sculta-3d` et bundlé par Vite,
il n'y a **ni Rust ni toolchain à installer** côté utilisateur.

> **Note proxy / tunnel** : `vite.config.js` active `allowedHosts: true` sur le
> serveur de dev et le preview, pour que l'aperçu fonctionne derrière un tunnel
> ou un hébergement intermédiaire. Sans cela, Vite répond
> « Blocked request. This host is not allowed. » et la page reste noire.

---

## Utilisation

### Éditeur et exécution

1. Choisissez l'**unité** du modèle dans la barre d'outils (mm / cm / m / in — cm par défaut).
2. Cliquez un **exemple** dans le panneau de gauche pour insérer du code prêt à exécuter.
3. Écrivez ou modifiez le code Sculta-Pipe (`piece = box(...) | bevel(...) | mat(...)`).
4. **`Ctrl+Entrée`** (ou bouton ▶ Exécuter) évalue le script : le moteur vérifie
   l'étanchéité et la manifoldness de chaque pièce, puis met à jour la vue 3D.
5. **📖 Spéc** affiche la référence complète du langage (primitives, opérateurs, unités).
6. **↩ Annuler** (`Ctrl+Z`) restaure le code **et** le cadrage caméra ; **🗑 Reset** réinitialise la session.

Confort d'écriture (module `src/code-editor.js`) :

- **coloration syntaxique** (commentaires, chaînes, nombres, appels, argument nommé, `|`) ;
- **numéros de ligne** dans une gouttière à gauche ;
- **indentation automatique** : `Entrée` après un `|` ou dans une parenthèse
  ouverte ajoute 2 espaces, `Entrée` après une ligne de continuation (`  | …`)
  revient au niveau de la pièce ; `Tab` indente (2 espaces, complète au taquet)
  et `Maj+Tab` désindente la ligne ou toute la sélection ; `Échap` libère Tab
  pour la navigation clavier. L'indentation n'utilise que des espaces et passe
  par `setRangeText`, donc **`Ctrl+Z` reste natif** ;
- **ligne d'erreur** : quand le moteur répond `line N: …`, la ligne N passe en
  rouge dans la gouttière, est surlignée dans le texte et défile à l'écran ;
  la première exécution réussie efface le marquage.

### Inspecteur — éditer sans coder

Cliquez une pièce dans la vue 3D : l'inspecteur liste ses paramètres
(primitive, transformations, matériau) sous forme de curseurs et de champs.
Chaque réglage « possède » la portion exacte de code qu'il contrôle :
la modification est un **remplacement chirurgical et réversible** du texte,
jamais une réécriture aveugle. La preview se met à jour en temps réel
(en conservant le cadrage pendant le glissement d'un curseur).

**Carte « Transformation » universelle.** Toute pièce sélectionnée — y compris
un maillage importé (`kart_01 = load("kart-01.glb")`) — expose en tête
d'inspecteur sa **position, rotation et échelle absolues** (9 champs). Les
modifications sont écrites comme le fait le gizmo (delta autour du centre réel
de la pièce), donc sans saut ni dérive : poser `Position X = 50` sur un
`load(...)` ajoute `| move(50, 0, 0)`, doubler `Échelle X` ajoute
`| move(…) | scale(2, 1, 1) | move(…)` autour du centre.

**Maillages importés = pièces comme les autres.** Un `load("fichier.glb")`
s'édite avec la même boîte à outils que le reste : carte Transformation,
palette « + Ajouter un réglage » (alléger `decimate`, reconstruire `remesh`,
matériau `mat`, répéter, miroir…), duplication, suppression, renommage,
gizmo, historique. Les maillages multi-coques (assemblages) sont acceptés en
mode permissif et la sortie le signale.

**Persistance des maillages.** Les octets importés sont conservés dans le
navigateur (IndexedDB) : recharger la page restaure le brouillon *avec* ses
maillages. Un fichier `.sculta` enregistré embarque aussi ses maillages dans
un bloc `# @asset:nom:base64` (retiré à la réouverture) : le document est
auto-suffisant, même sur une autre machine.

- **Analyse de pièce** (module `src/analysis-ui.js`) : sous les réglages, une
  carte repliable (état mémorisé) montre ce que le moteur sait du maillage :
  **topologie** via `session.invariants()` (étanche, orientation cohérente,
  manifold, nombre de sommets/arêtes/faces/triangles, composantes, genre,
  volume, surface, arêtes ouvertes ou dégénérées) et **morphologie** via
  `session.features()` (dimensions, centre, symétrie X/Y/Z, épaisseur de paroi
  min/médiane, plans et cylindres détectés). Le bouton *Copier le rapport*
  place un résumé texte dans le presse-papiers. Le résultat est mis en cache
  par (pièce, révision) et recalculé à la prochaine exécution.

### Édition de scène

Depuis le panneau de droite : **créer** un objet (primitive + position +
rotation + couleur), le **dupliquer**, le **renommer**, le **supprimer**,
**ajouter** une opération (chanfrein, lissage, répétition…) ou **retirer**
une opération existante. Toutes ces actions réécrivent le code source,
qui reste la seule source de vérité.

### Navigation et vues

- **Gizmo de vue** (haut-gauche de la vue 3D) : cliquez une pastille d'axe pour
  passer en vue Face (+X), Côté (+Y), Dessus (+Z) — recliquez pour l'opposé.
  Le bouton **Ortho** bascule entre projection perspective et orthographique.
- **Bascule 3D ⇄ 2D** : les boutons **3D / 2D** de la barre de l'aperçu (ou
  `Maj + 4`) passent de la 3D temps réel à la **planche 2D multi-vues** (6 vues
  dessinées par le moteur logiciel, clic sur une tuile = vue unique), même
  quand WebGL est disponible ; le choix est mémorisé d'une session à l'autre.
  Sans WebGL, la 3D est désactivée et le mode 2D s'impose.
- **Clavier** : `1`/`3`/`7` = Face / Côté / Dessus (avec `Maj` ou `Ctrl` =
  opposés), `5` = Ortho/Persp (en 2D : vues multiples ⇄ vue unique), `.` =
  cadrer la sélection, `Home` = cadrer tout.
- **Souris** : clic gauche = orbite, clic droit = panoramique, molette = zoom.

### Outliner, historique, autosave

- **Outliner** (colonne droite) : liste des pièces avec pastille de couleur ;
  clic = sélection, double-clic = cadrer, champ **Filtrer** pour chercher.
- **Visibilité et isolation** (module `src/visibility.js`) : l'**œil** au bout
  de chaque ligne masque la pièce (`H` pour la sélection, `Maj + H` pour **tout
  afficher**). Le **clic droit** sur une ligne (ou `/`) **isole** la pièce : un
  second appui restaure l'état précédent. Un bandeau dans l'outliner rappelle
  « N masquée(s) » et propose *Tout afficher*. En 3D, les mailles de la pièce
  sont simplement coupées (poignées et liseré masqués aussi) ; en planche 2D,
  le moteur n'a pas de notion de visibilité, alors l'image est reprise **dans
  une session jetable** où les pièces masquées sont supprimées par
  `del("nom")` — la session de travail et le code ne sont jamais modifiés.
- **Annuler / Rétablir** (`Ctrl+Z` / `Ctrl+Y`, boutons de la barre d'outils) :
  restaure le code **et** le cadrage ; les séries de curseurs sont groupées.
- **Autosave** : le code en cours est conservé dans le navigateur et restauré
  au rechargement (brouillon local, effacé par *Reset*).
- **Glisser-déposer** : déposez un `.sculta` (l'ouvre) ou un `.glb`/`.obj`/`.stl`
  (l'importe comme pièce) directement sur la fenêtre.

### Palette de commandes, thème, partage, sélection multiple

- **Palette de commandes** (`Ctrl + K`, module `src/command-palette.js`) :
  recherche floue de **toutes** les actions — exécuter, ouvrir, enregistrer,
  importer, annuler/rétablir, vues (3D/2D, ortho, cadrage), éclairage, thème,
  sélection / cadrage / masquage / isolation de chaque pièce, exports de la
  scène **et de la pièce sélectionnée**, exemples, aide. `↑`/`↓` choisir,
  `Entrée` exécuter, `Échap` fermer. Le catalogue est reconstruit à chaque
  ouverture : les pièces affichées sont toujours à jour.
- **Thème** (`src/theme.js`) : le bouton `◐` de la barre d'outils tourne
  *auto (système) → clair → sombre* ; le choix est mémorisé
  (`sculta.theme.v1`) et la vue 3D suit (fond, sol et grille se recolorent).
  En mode auto, le changement de thème du système est suivi à chaud.
- **Lien partageable** (`src/share-link.js`, bouton **Partager** ou palette) :
  le code du modèle est compressé (DEFLATE + base64url) et placé dans l'ancre
  de l'URL (`#code=…`). Rien n'est envoyé à un serveur : ouvrir le lien
  recharge le modèle, puis l'ancre est effacée. Au-delà de ~6 000 caractères
  d'URL, l'app prévient que certains messagers peuvent couper le lien.
- **Démo 1 clic** : palette → « Charger la démo : Renault 4L taxi »
  (`public/renault4l-taxi.sculta`).
- **Export de la pièce seule** : le menu *Exporter* propose STL, STEP et GLB
  **de la pièce sélectionnée** (`session.exportBytes(fmt, { part })`) ; nom
  `modele-piece.ext`.
- **Sélection multiple** (`src/multi-select.js`) : `Ctrl`/`Maj + clic` dans
  l'outliner ajoute ou retire une pièce ; un bandeau au-dessus de la liste
  compte la sélection et propose les actions groupées : **Masquer**,
  **Isoler**, **Exporter STL** (un fichier par pièce), **Dupliquer**,
  **Supprimer** (le code est réécrit, donc annulable par `Ctrl+Z`).
  L'inspecteur continue d'éditer la pièce active (la dernière cliquée).

### Raccourcis de scène

| Touche | Action |
| ------ | ------ |
| `Ctrl+Entrée` | Exécuter le code |
| `G` / `R` / `S` | Déplacer / Tourner / Redimensionner la sélection (poignées) |
| `X` / `Y` / `Z` | Contraindre la poignée à un axe |
| `Maj+D` | Dupliquer la sélection |
| `Suppr` / `Retour arrière` | Supprimer la sélection |
| `F2` | Renommer la sélection |
| `Échap` | Désélectionner / fermer un menu |
| `?` | Aide et liste complète des raccourcis |

### Console et contrôle d'assemblage

La console (sous la vue 3D) reste toujours visible. Onglet **Sortie** : compte
rendu d'exécution (temps, dimensions et volume par pièce). Onglet **Contrôle**
(bouton *Analyser*) : exécute le **lint** du moteur et regroupe les problèmes
par gravité — intersections entre pièces, contacts, aspects extrêmes — chaque
ligne cliquable sélectionne la pièce concernée.

### Poignées 3D (gizmo)

Le gizmo permet de déplacer, tourner et redimensionner la pièce sélectionnée
à la souris, avec les principes suivants :

- **repère unique** : toutes les conversions code (mm, Z-haut) ↔ Three.js
  (mètres, Y-haut) passent par `src/axes.js` ;
- **vraie 3D** : déplacer = intersection rayon/droite d'axe, tourner et
  redimensionner = intersection rayon/plan — aucune conversion « pixels » approximative ;
- **valeurs absolues** : le glissement écrit la position / l'angle / l'échelle
  exacts dans le code, donc **aucun saut** au relâchement.

### Éclairage

L'éclairage est réglable (panneau dédié) : direction de la source, netteté
des reflets, ambiance. Particularité technique : les pièces Sculta sont
exportées avec `metalness = 1` — un métal pur n'a **aucune** réflexion
diffuse, donc seuls la direction et la netteté des reflets comptent.
Le réglage en tient compte pour rendre visibles les modèles sombres,
les assemblages vus de dessus ou les parois à contre-jour.

### Exports

Menu **Exporter** de la barre d'outils :

| Format | Usage |
| ------ | ----- |
| `.glb`  | Web, AR/VR, moteurs de jeu (glTF binaire, hiérarchie conservée) |
| `.stl`  | Impression 3D |
| `.step` | CAO / FAO |
| `.obj`  | Échange universel |
| `.3mf`  | Impression 3D moderne (couleurs / matériaux) |
| `.svg`  | Dessin vectoriel de la vue courante |
| `.png` (vue) | Image de la vue courante |
| `.png` (4 vues) | Planche face / côté / dessus / iso |

**Importer** (`Fichier ▸ Importer…` ou glisser-déposer) accepte `.glb`, `.obj`
et `.stl` : le maillage est ajouté comme pièce (`nom = load("fichier.glb")`) et
ses matériaux d'origine sont conservés. Un maillage multi-coques (assemblage
de plusieurs volumes) est accepté sans le contrôle strict de coque — la
sortie le signale. Documents : **Ouvrir** / **Enregistrer** manipulent des
fichiers `.sculta` (texte Sculta-Pipe) qui embarquent leurs maillages
importés.

---

## Conventions d'unités et de repères (important)

Trois systèmes cohabitent, et les confondre fait « partir les objets très loin » :

| Espace           | Unités                                                | Repère            |
| ---------------- | ----------------------------------------------------- | ----------------- |
| Code Sculta-Pipe | unité choisie dans la barre d'outils (mm / cm / m / in) | **Z vers le haut** |
| Scène Three.js   | mètres                                                | **Y vers le haut** |
| GLB exporté      | mètres (imposé par la spec glTF)                      | Y-haut            |

Le pont unique est `src/axes.js` (`metersPerUnit`, `unitsPerMeter`,
`unitFromCode`). Un modèle **sans** `units("mm")` est interprété dans l'unité
sélectionnée dans la barre d'outils — écrire `move(634.6)` n'a pas du tout le
même effet en cm et en mm.

---

## Architecture du code

```
sculta-studio/
├── index.html               # Structure de l'interface (barre d'outils, panneaux, vues)
├── public/
│   ├── favicon.svg
│   └── renault4l-taxi.sculta # Démo accessible depuis la palette
├── src/
│   ├── main.js              # Câblage de l’interface, sessions et aperçu 3D
│   ├── view2d.js            # Planche 2D et cache PNG par session de rendu
│   ├── files.js             # Documents, brouillon et maillages embarqués
│   ├── exports.js           # Exports de la scène et des pièces
│   ├── help-content.js      # Exemples et contenu de l’aide
│   ├── help-ui.js           # Interface d’aide et grille d’exemples
│   ├── palette-commands.js  # Catalogue dynamique des commandes
│   ├── style.css            # Thème complet de l'application
│   ├── view-nav.js          # Gizmo de vue, vues 1/3/7, ortho/persp, animation caméra
│   ├── history.js           # Historique undo/redo (code + caméra, fusion des rafales)
│   ├── outliner.js          # Liste des pièces (sélection, cadrage, filtre)
│   ├── lint-ui.js           # Onglet Contrôle : lint groupé par gravité
│   ├── axes.js              # Pont d'unités et de repères (code ↔ Three.js ↔ glTF)
│   ├── transform.js         # Lecture/écriture de move/rot/scale dans une chaîne de pièces
│   ├── inspector.js         # Analyse lexicale du code : paramètres modifiables par pièce
│   ├── inspector-ui.js      # Inspecteur : curseurs et champs liés au texte du code
│   ├── scene-edit.js        # Mutations PURES du code : créer/dupliquer/supprimer/renommer/ops
│   ├── scene-ui.js          # DOM et enchaînement des gestes d'édition de scène
│   ├── sculta-schema.js     # Schéma déclaratif du langage (params, bornes, défauts, codegen)
│   ├── gizmo.js             # Poignées de transformation (repère unique, vraie 3D)
│   ├── gizmo-math.js        # Maths du gizmo : rayon/droite, rayon/plan, angles, rapports
│   ├── light.js             # Réglage de l'éclairage (Three.js)
│   ├── light-ui.js          # Panneau de contrôle de l'éclairage
│   ├── resizers.js          # Panneaux redimensionnables
├── renault4l-taxi.sculta    # Modèle d'exemple complet (Renault 4L taxi, en mm)
├── kart-01.glb, kart-02.glb # Maillages d'essai pour l'import multi-coques
├── .verify/                 # Vérifications reproductibles (node .verify/check.mjs)
└── vite.config.js           # Dev/preview 0.0.0.0, allowedHosts, chunkSizeWarningLimit
```

### Principes de conception

1. **Le code est la seule source de vérité.** L'inspecteur et le gizmo ne
   « détournent » jamais le moteur : ils réécrivent le code, puis relancent
   l'évaluation. Le texte reste toujours lisible et partageable.
2. **Mutations pures.** `scene-edit.js` ne contient que des fonctions
   `(code, …) -> nouveauCode`, sans effet de bord : l'appelant relance l'éval.
3. **Remplacement chirurgical.** Chaque paramètre d'inspecteur mémorise
   l'offset exact du texte qu'il contrôle — modification réversible au pixel.
4. **Ordre d'évaluation du moteur.** `move(t)` accumule, `rot(r)` tourne tout
   ce qui précède autour de l'origine monde, `scale(s)` met à l'échelle depuis
   l'origine. (`move(1000,0,0) | rot(0,0,90)` place le centre en `(0,1000,0)`.)
   L'UI respecte cet ordre pour lire ET écrire les transformations.
5. **Zéro dépendance réseau à l'exécution.** Le WASM est embarqué dans le
   bundle Vite et servi avec le bon Content-Type.

---

## Modèle d'exemple : Renault 4L taxi

`renault4l-taxi.sculta` démontre les capacités « vraie pièce » du moteur :

- profil longitudinal et coupe transversale de la coque définis point par
  point, assemblés par `extrude2d` ;
- calandre, losange, phares ronds, galerie de toit, pare-chocs chromés à
  butoirs ;
- dimensions réelles (3 660 × 1 520 × 1 550 mm), repère Z-haut, +X = avant.

Chargez-le depuis la palette (`Ctrl+K`, cherchez « Renault »), ou ouvrez le
fichier et exécutez-le. Modifiez ensuite un paramètre à l'inspecteur pour voir
la mécanique d'édition en action.

---

## Développement

- **Vérifications** : `npm run verify` (contrôles statiques), puis `npm run build`.
- **Stack** : Vite 8, Three.js 0.187, `sculta-3d` 0.4.6 (WASM).
- Le bundle dépasse volontairement 500 kB minifiés (three.js + chargeur GLTF) :
  `chunkSizeWarningLimit: 900` dans `vite.config.js` évite le faux avertissement.
- Les commentaires de source documentent les pièges rencontrés (conversions
  d'unités, ordre `move`/`rot`/`scale`, metallic pur sans réflexion diffuse,
  hosts autorisés derrière proxy) — lisez-les avant de toucher à `axes.js`,
  `gizmo.js` ou `light.js`.

## Dépannage

- **« WebGL indisponible — aperçu 3D temps réel désactivé »** : le navigateur
  refuse de créer un contexte WebGL (accélération matérielle coupée, pilote
  graphique à mettre à jour, iframe restreinte…). Sculta Studio continue de
  fonctionner en **mode dégradé (2D)** : le moteur Sculta (WASM) exécute le
  code, l'outliner, l'inspecteur, l'historique, les fichiers et **tous les
  exports** restent actifs. L'aperçu devient une **planche de 6 vues** dessinée
  par le moteur logiciel — **Face** (+X), **Droite** (−Y), **Dessus** (+Z),
  **Arrière** (−X), **Gauche** (+Y) et **Iso** — pour apprécier le modèle sous
  tous les angles : un clic sur une tuile l'agrandit en **vue unique** ; les
  touches `1`/`3`/`7` (avec `Maj` = opposé, `Maj+7` = Dessous) choisissent une
  vue en grand, `5` ou les boutons **Vues multiples / Vue unique** basculent
  entre les deux. La vue *Dessous* n'existant pas dans le moteur, elle est
  rendue depuis le Dessus retourné verticalement (même orientation que la
  caméra WebGL). Pour retrouver la 3D interactive : activez l'accélération
  matérielle dans les réglages du navigateur puis cliquez **Réessayer**.
- **« Maillage introuvable »** au chargement d'un `.sculta` : le fichier
  référençait un `load("x.glb")` sans embarquer ses octets ; réimportez le
  maillage (`Fichier ▸ Importer…`).
- **Bouton Exécuter grisé / rien ne répond** : vérifiez la console
  (`F12`) ; l'application ne bloque plus l'initialisation sur WebGL, donc ce
  cas ne devrait plus survenir.

## État du projet

Projet personnel en développement actif (voir l'historique git : inspecteur,
gizmo, éclairage réglable, éditeur de scène complet). Pas encore de release
publique ; l'API de `sculta-3d` évolue avec le moteur amont
([wrong-nebula/sculta](https://github.com/wrong-nebula/sculta)).
