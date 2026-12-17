/**
 * Sculta Studio — Catalogue de la palette de commandes (Ctrl+K)
 *
 * Extrait de main.js : la liste est reconstruite à chaque ouverture (pièces et
 * sélection toujours à jour). Tout l'état vivant passe par le `ctx` de main.js.
 */

import { EXAMPLES } from './help-content.js';

export function createPaletteCommands(ctx) {
  /** Catalogue complet : exécution, fichier, vues, pièces, exports, exemples, aide. */
  function buildPaletteCommands() {
    const cmds = [];
    const add = (group, icon, label, run, hint = '', keywords = '') => cmds.push({ group, icon, label, run, hint, keywords });
    const inspector = ctx.getInspector();
    const selected = inspector?.getSelected?.() || null;

    add('Exécution', '▶', 'Exécuter le code', () => ctx.runCode(), 'Ctrl+Entrée', 'run execute evaluer');
    add('Exécution', '✧', 'Analyser l’assemblage (contrôle)', () => { ctx.setConsoleTab('lint'); ctx.getLintPanel()?.refresh(true); }, 'lint');
    add('Fichier', '⌂', 'Ouvrir un fichier .sculta…', () => ctx.getFileOpen()?.click(), 'Ctrl+O', 'open charger');
    add('Fichier', '⤓', 'Enregistrer (.sculta)', () => ctx.saveScultaFile(), 'Ctrl+S', 'save');
    add('Fichier', '⧉', 'Copier un lien partageable du modèle', () => ctx.shareCurrentModel(), 'share url lien', 'partager partage share url link lien');
    add('Fichier', '⇪', 'Importer un maillage (GLB/OBJ/STL)…', () => document.getElementById('file-import')?.click(), 'load import');
    add('Fichier', '⌫', 'Vider l’éditeur', () => { ctx.setEditorCode(''); ctx.getCodeEditor().focus(); ctx.docDirty(true); }, 'clear');
    add('Fichier', '◈', 'Charger la démo : Renault 4L taxi', () => ctx.loadDemoModel(), 'demo exemple renault 4l', 'demo renault vehicule');
    add('Fichier', '⊗', 'Réinitialiser la session', () => ctx.resetSession(), 'reset');
    add('Édition', '↩', 'Annuler', () => ctx.undo(), 'Ctrl+Z', 'undo');
    add('Édition', '↪', 'Rétablir', () => ctx.redo(), 'Ctrl+Y', 'redo');
    add('Édition', '⧉', 'Copier la sortie', () => document.getElementById('btn-copy-output')?.click(), 'clipboard');
    add('Vues', '⊞', 'Basculer 3D temps réel ⇄ planche 2D', () => ctx.toggleView2D(), 'Maj+4', '2d 3d multivues');
    add('Vues', '◈', 'Perspective ⇄ orthographique', () => (ctx.is2D() ? ctx.toggleMultiViewMode() : ctx.getViewNav()?.toggleProjection()), '5', 'ortho persp');
    add('Vues', '⤢', 'Ajuster tout le modèle', () => ctx.fitCameraToMesh(), 'Origine');
    if (selected) add('Vues', '⌕', `Cadrer « ${selected} »`, () => ctx.frameSelection(), 'point', 'frame focus');
    add('Vues', '↻', 'Rotation automatique', () => ctx.getBtnOrbit()?.click(), 'orbit');
    add('Vues', '⋔', 'Fil de fer', () => ctx.getBtnWireframe()?.click(), 'wireframe');
    add('Vues', '☀', 'Panneau d’éclairage', () => ctx.getLightPanel()?.toggle?.(), 'light lumiere');
    add('Vues', '☀', `Thème : ${ctx.getTheme()?.label || 'auto'} (changer)`, () => { const m = ctx.getTheme().cycle(); ctx.setStatus('ready', `Thème : ${ctx.getTheme().label}`); }, 'dark light clair sombre');

    // Pièces : sélection, cadrage, visibilité, isolation
    const visibility = ctx.getVisibility();
    for (const name of ctx.scenePartNames()) {
      add('Pièces', '◈', `Sélectionner « ${name} »`, () => inspector.selectPart(name, { highlightOnly: true }));
      add('Pièces', '◎', `Cadrer « ${name} »`, () => { inspector.selectPart(name, { highlightOnly: true }); ctx.frameSelection(); });
      add('Pièces', '◉', `${visibility.isHidden(name) ? 'Afficher' : 'Masquer'} « ${name} »`, () => ctx.togglePartVisibility(name), 'hide show visibilite');
      add('Pièces', '◎', `Isoler « ${name} »`, () => ctx.isolatePart(name), 'solo');
    }
    if (visibility.count) add('Pièces', '◉', 'Tout afficher (Maj+H)', () => { visibility.showAll(); ctx.setStatus('ready', 'Toutes les pièces sont affichées'); });

    // Exports de la scène
    for (const [fmt, label] of [['glb', 'GLB'], ['stl', 'STL'], ['step', 'STEP'], ['obj', 'OBJ'], ['3mf', '3MF'], ['svg', 'Plan SVG'], ['png-quad', 'PNG studio (4 vues)'], ['png-view', 'PNG vue courante']]) {
      add('Exporter', '⤓', `Exporter la scène — ${label}`, () => ctx.exportFormat(fmt), fmt, 'export download');
    }
    if (selected) {
      for (const [fmt, label] of [['stl', 'STL'], ['step', 'STEP'], ['glb', 'GLB'], ['obj', 'OBJ']]) {
        add('Exporter', '⤓', `Exporter « ${selected} » — ${label}`, () => ctx.exportFormat(`part-${fmt}`), fmt, 'piece partie part');
      }
    }

    // Exemples
    for (const ex of EXAMPLES) {
      add('Exemples', '✦', `Insérer l’exemple « ${ex.title} »`, () => insertExample(ex), ex.desc, 'exemple');
    }

    add('Aide', '?', 'Aide et raccourcis clavier', () => ctx.openHelpModal(), '?', 'help raccourci');
    add('Aide', '▤', 'Référence du langage (Spéc)', () => ctx.getBtnSpec()?.click(), 'spec langage');
    return cmds;
  }

  /** Charge un exemple dans l'éditeur (comme la grille d'exemples) puis l'exécute. */
  function insertExample(ex) {
    ctx.setEditorCode(ex.code);
    ctx.getCodeEditor().focus();
    ctx.docDirty(true);
    if (ctx.getEngine()) ctx.runCode();
  }

  return { buildPaletteCommands, insertExample };
}
