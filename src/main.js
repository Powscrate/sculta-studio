/**
 * Sculta Studio — Application principale
 *
 * Pont entre l'interface utilisateur et le moteur Sculta (WebAssembly via sculta-3d).
 * Le binaire WASM est chargé localement depuis le bundle Vite (pas de CDN).
 */

import './style.css';
import { loadSculta } from 'sculta-3d';
import scultaWasmUrl from 'sculta-3d/wasm?url';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { createInspector } from './inspector-ui.js';
import { createSceneUI } from './scene-ui.js';
import { createResizers } from './resizers.js';
import { createGizmo } from './gizmo.js';
import { createLightRig } from './light.js';
import { createLightPanel } from './light-ui.js';
import { createViewNav } from './view-nav.js';
import { createHistory } from './history.js';
import { createOutliner } from './outliner.js';
import { createLintPanel } from './lint-ui.js';
import { createCodeEditor } from './code-editor.js';
import { createVisibility } from './visibility.js';
import { createTheme } from './theme.js';
import { createCommandPalette } from './command-palette.js';
import { createMultiSelect } from './multi-select.js';
import { buildShareUrl, decodeCodeFromHash, clearShareHash, SHARE_WARN_LEN } from './share-link.js';
import { readTransform, rotationMatrix } from './transform.js';
import { findPartAssignments } from './inspector.js';
import { metersPerUnit, unitsPerMeter, unitFromCode } from './axes.js';
import { uniqueName, duplicatePart, deletePart } from './scene-edit.js';

// URL du binaire WASM, résolue par le bundler depuis le paquet sculta-3d :
// une seule copie dans le build (l'ancienne version en dupliquait une dans
// public/ et une autre dans dist/assets/, 2 × 1,3 Mo).
const WASM_URL = scultaWasmUrl;

// ---------------------------------------------------------------------------
// Références DOM
// ---------------------------------------------------------------------------
const $  = (id) => document.getElementById(id);
const qs = (sel) => document.querySelector(sel);

const btnRun       = $('btn-run');
const btnSpec      = $('btn-spec');
const btnUndo      = $('btn-undo');
const btnRedo      = $('btn-redo');
const btnReset     = $('btn-reset');
const btnClear     = $('btn-clear-editor');
const btnOrbit     = $('btn-orbit');
const btnWireframe = $('btn-wireframe');
const btnFit       = $('btn-fit');
const btnOpen      = $('btn-open');
const btnSave      = $('btn-save');
const btnExport    = $('btn-export');
const exportMenu   = $('export-menu');
const fileOpen     = $('file-open');
const fileImport   = $('file-import');
const dialectSelect= $('dialect-select');
const unitSelect   = $('unit-select');
const outlinerList = $('outliner-list');
const outlinerCount= $('outliner-count');
const outlinerFilter = $('outliner-filter');
const tabOut       = $('tab-out');
const tabLint      = $('tab-lint');
const lintView     = $('lint-view');
const btnRunLint   = $('btn-run-lint');
const btnCopyOutput= $('btn-copy-output');
const brandFile    = $('brand-file');
const dropVeil     = $('drop-veil');

const codeEditor   = $('code-editor');
// Confort d'écriture (module dédié) : coloration, numéros, Tab/Entrée, erreur.
let visibility   = null;  // Pièces masquées / isolées (3D : mailles, 2D : `del`)
let theme        = null;  // Thème auto / clair / sombre
let palette      = null;  // Palette de commandes (Ctrl+K)
let multiSelect  = null;  // Sélection multiple de pièces (Ctrl+clic dans l'outliner)
let codeUI = createCodeEditor({
  textarea: codeEditor,
  gutter: $('editor-gutter'),
  highlight: $('editor-hl'),
  wrap: $('code-wrap'),
  onInput: () => { codeUI?.sync(); },
});
/** Toute écriture programmatique du code passe par ici (coloration synchro). */
function setEditorCode(code) {
  codeEditor.value = code;
  codeEditor.scrollTop = 0;
  codeEditor.scrollLeft = 0;
  codeUI?.clearError();
  codeUI?.sync();
}
// Visibilité des pièces : masquer / isoler, en 3D comme en 2D.
visibility = createVisibility({ onRender: () => onVisibilityChange() });
// Thème manuel (le bouton ◐ tourne auto → clair → sombre).
theme = createTheme({
  button: $('btn-theme'),
  onChange: ({ dark }) => { applyThemeToView(dark); },
});
const exampleGrid  = $('example-grid');
const outputJson   = $('output-json');
const outputSummary= $('output-summary');
const specText     = $('spec-text');
const specDialect  = $('spec-dialect');

const statusDot     = qs('.status-dot');
const statusText    = qs('#toolbar-status span:last-child');
const statusRev     = $('status-rev');
const statusElapsed = $('status-elapsed');
const statusMessage = $('status-message');

const previewWrap    = $('preview-wrap');
const previewCanvas  = $('preview-canvas');
const previewOverlay = $('preview-overlay');
const previewLoading = $('preview-loading');

const modalSpec    = $('modal-spec');
const modalTopic   = $('modal-topic');

// ---------------------------------------------------------------------------
// État de l'application
// ---------------------------------------------------------------------------
let engine        = null;   // ScultaEngine
let session       = null;   // ScultaSession
let scene         = null;   // Three.js Scene
let camera        = null;   // caméra ACTIVE (perspective ou orthographique)
let perspCam      = null;   // caméra perspective (45°)
let orthoCam      = null;   // caméra orthographique (vues alignées)
let renderer      = null;   // Three.js WebGLRenderer (null si WebGL indisponible)
let webglOk       = true;   // faux si le navigateur refuse de créer un contexte WebGL
let webglFailure  = null;   // l'erreur exacte, pour le message affiché
let controls      = null;   // OrbitControls
let currentMesh   = null;   // Objet affiché (groupe de toutes les pièces de la scène)
let helpersGroup  = null;   // Sol / grille / repère (recalés sur le modèle)
let wireframeOn   = false;
let orbitOn       = false;
let isLoading     = false;
let mvMode        = 'grid';  // Mode 2D : grille multi-vues ('grid') ou vue unique ('single')
let mvSingleView  = null;    // Dernière vue alignée demandée (face, top…) ou null (iso)
let mvgSeq        = 0;       // Jeton : invalide les rendus progressifs en cours
const VIEW2D_KEY  = 'sculta.view2d.v1';
// Bascule manuelle 3D ⇄ 2D (boutons 3D/2D, Maj+4), mémorisée entre sessions.
// Le mode 2D est AUSSI imposé quand WebGL manque (`!renderer`) : voir is2D().
let view2D        = (() => { try { return localStorage.getItem(VIEW2D_KEY) === '1'; } catch (_) { return false; } })();
let unit          = 'cm';   // Unité courante (m, cm, mm, um, in, ft)
let inspector      = null;  // Inspecteur « clic pour éditer » (créé après initThree)
let sceneUI        = null;  // Création / suppression / modificateurs
let resizers       = null;  // Séparateurs redimensionnables
let gizmo          = null;  // Poignées de transformation dans la vue 3D
let lightRig       = null;  // Éclairage réglable de la scène
let lightPanel     = null;  // Popover des réglages d'éclairage
let viewNav        = null;  // Vues alignées + gizmo de navigation + ortho
let outliner       = null;  // Liste des pièces (colonne de droite)
let lintPanel      = null;  // Panneau « Contrôle »
let history        = null;  // Historique Annuler / Rétablir unifié
let dialect        = 'pipe';// Langage du code : 'pipe' ou 'compact'
let docName        = 'sans-titre';  // nom du document courant (.sculta)
const assets       = new Map();     // maillages importés : nom → octets
let lastObsParts   = [];    // noms de pièces renvoyés par la dernière exécution
let appliedCode    = '';    // code actuellement appliqué au moteur (dernier succès)
let savedCode      = '';    // code au dernier enregistrement / ouverture
let lastRelaxed    = false; // dernier rendu accepté en mode permissif (import multi-coques)

// ---------------------------------------------------------------------------
// Aperçu immédiat pendant un glissement de poignée
//
// Réévaluer le modèle à chaque pixel de souris serait saccadé sur une scène de
// 58 pièces. On déplace donc temporairement les mailles concernées, et le GLB
// n'est réévalué qu'au relâchement. L'aperçu est recalculé depuis les matrices
// d'origine : reprendre un glissement ne dérive jamais.
// ---------------------------------------------------------------------------

let gizmoPreview = null;   // { name, nodes, base: Map<mesh, Matrix4> }

/** Pose une matrice monde sur un maillage, quel que soit son parent. */
function applyWorldMatrix(node, worldMatrix) {
  const parent = node.parent;
  if (parent) parent.updateWorldMatrix(true, false);
  const local = parent
    ? new THREE.Matrix4().copy(parent.matrixWorld).invert().multiply(worldMatrix)
    : worldMatrix.clone();
  local.decompose(node.position, node.quaternion, node.scale);
  node.updateMatrix();
}

function previewTransform(code, info) {
  const name = inspector?.getSelected();
  if (!currentMesh || !name) return;

  // Premier appel d'un glissement : on mémorise les matrices d'origine.
  if (!gizmoPreview || gizmoPreview.name !== name) {
    const nodes = meshNodesOf(name);
    if (!nodes.length) return;
    const base = new Map();
    for (const n of nodes) base.set(n, n.matrixWorld.clone());
    gizmoPreview = { name, nodes, base };
  }

  // Retour à l'état de départ (Échap, ou relâchement) : on restaure.
  if (code === null || !info) {
    for (const n of gizmoPreview.nodes) {
      const m = gizmoPreview.base.get(n);
      if (m) applyWorldMatrix(n, m);
    }
    gizmoPreview = null;
    renderer?.render(scene, camera);
    return;
  }

  // Le gizmo fournit directement la transformation voulue et le pivot, dans
  // le repère Three.js : plus aucune relecture du code, donc plus aucun risque
  // d'erreur de repère entre millimètres Sculta (Z-haut) et mètres Three
  // (Y-haut).
  const { start, target, pivotThree } = info;
  const d = {
    position: target.position.map((v, i) => v - start.position[i]),
    rotation: target.rotation.map((v, i) => v - start.rotation[i]),
    scale: target.scale.map((v, i) => (start.scale[i] ? v / start.scale[i] : 1)),
  };

  // Rotation : le code tourne dans le repère Sculta (Z vers le haut), l'aperçu
  // dans celui de Three (Y vers le haut). La bonne matrice n'est PAS
  // « Rx, −Ry, Rz » : c'est la conjugaison de la rotation Sculta par le
  // changement de repère, R_three = P · R_sculta · P⁻¹. L'ancienne version
  // tournait juste autour de X par coïncidence, et échangeait Y et Z : on
  // glissait un quart de tour, l'aperçu montrait l'autre.
  const r9 = rotationMatrix(d.rotation);   // 9 valeurs, rangée par rangée
  const rCode = new THREE.Matrix4().set(
    r9[0], r9[1], r9[2], 0,
    r9[3], r9[4], r9[5], 0,
    r9[6], r9[7], r9[8], 0,
    0, 0, 0, 1,
  );
  const R = new THREE.Matrix4()
    .makeRotationX(-Math.PI / 2)     // P : Sculta (Z haut) → Three (Y haut)
    .multiply(rCode)
    .multiply(new THREE.Matrix4().makeRotationX(Math.PI / 2));  // P⁻¹
  const S = new THREE.Matrix4().makeScale(d.scale[0], d.scale[2], d.scale[1]);
  const toPivot = new THREE.Matrix4().makeTranslation(-pivotThree.x, -pivotThree.y, -pivotThree.z);
  const backPivot = new THREE.Matrix4().makeTranslation(pivotThree.x, pivotThree.y, pivotThree.z);
  // La position est exprimée dans l'unité DU CODE (cm par défaut, ou celle de
  // `units("…")`) : on la traduit en mètres avec la même échelle que le
  // moteur, sinon l'aperçu et le résultat final divergent d'un facteur 10.
  const k = metersPerUnit(unitFromCode(codeEditor.value, unit));
  const T = new THREE.Matrix4().makeTranslation(d.position[0] * k, d.position[2] * k, -d.position[1] * k);

  const world = T.multiply(backPivot).multiply(S).multiply(R).multiply(toPivot);

  for (const n of gizmoPreview.nodes) {
    const m0 = gizmoPreview.base.get(n);
    if (!m0) continue;
    applyWorldMatrix(n, world.clone().multiply(m0));
  }
  renderer?.render(scene, camera);
}

// ---------------------------------------------------------------------------
// Historique
// ---------------------------------------------------------------------------

/**
 * Mémorise l'état courant comme point d'annulation, AVANT d'appliquer `code`.
 * La vue (caméra, projection) est capturée pour qu'annuler remette aussi le
 * cadrage d'avant la modification.
 */
function rememberState(code, opts = {}) {
  if (typeof code !== 'string' || !history) return;
  history.remember(code, { burst: !!opts.burst, view: opts.view ?? captureView() });
}

/** Instantané de la vue pour l'historique. */
function captureView() {
  return viewNav ? viewNav.snapshot() : null;
}

// --- Vue de l'interface (onglets de la console, outliner, lignes du code) ---

function setConsoleTab(tab) {
  const isLint = tab === 'lint';
  tabOut?.classList.toggle('active', !isLint);
  tabLint?.classList.toggle('active', isLint);
  tabOut?.setAttribute('aria-selected', String(!isLint));
  tabLint?.setAttribute('aria-selected', String(isLint));
  if (outputJson) outputJson.hidden = isLint;
  if (lintView) lintView.hidden = !isLint;
  if (isLint) lintPanel?.refresh(false);
  else if (lintPanel) lintPanel.invalidate();
}

function refreshOutliner() {
  // Les pièces disparues (code modifié) ne doivent pas rester « masquées ».
  const names = scenePartNames();
  let pruned = false;
  if (visibility && visibility.count && names.length) {
    for (const n of [...visibility.hidden]) if (!names.includes(n)) { visibility.toggle(n); pruned = true; }
  }
  if (pruned) { dropRenderSession(); applyVisibility(); }
  multiSelect?.prune();
  outliner?.sync();
  outliner?.syncOverlay?.({ hidden: visibility?.count || 0, isolated: !!visibility?.isolated, text: visibility?.describe(names) || '' });
  outliner?.syncMulti?.(multiSelect?.get() || []);
}

// ---------------------------------------------------------------------------
// Visibilité des pièces (masquer / isoler)
//
// 3D : on coupe les mailles Three.js de la pièce. 2D / sans WebGL : le moteur
// dessine depuis la session ; on évalue le code dans une session JETABLE où
// les pièces masquées sont supprimées (`del("nom")`), puis on tire les PNG de
// cette session. La session de travail n'est jamais modifiée par le masquage.
// ---------------------------------------------------------------------------
let mvSession = null;       // session de rendu 2D filtrée (null = session complète)
let mvSessionKey = '';

/** Noms de pièces de la scène courante (mêmes règles que l'outliner). */
function scenePartNames() {
  if (currentMesh && lastObsParts.length) return lastObsParts;
  return inspector?.getParts().map((p) => p.name) || [];
}

/** Session à utiliser pour le rendu 2D (filtrée si des pièces sont masquées). */
function renderSession() {
  if (!visibility?.count) return session;
  const nameKey = visibility.hidden.size + '|' + [...visibility.hidden].sort().join(',') + '|' + appliedCode;
  if (mvSession && mvSessionKey === nameKey) return mvSession;
  // Nouvelle session jetable : code d'origine + `del` des pièces masquées.
  try {
    if (mvSession) { try { mvSession.free(); } catch (_) {} }
    const s = newSession();
    const src = visibility.effectiveCode(appliedCode);
    const r = s.eval(src, evalOpts(true));
    // Une pièce masquée peut être référencée par une autre (contact, booléen) :
    // si l'évaluation filtrée échoue, on retombe sur la session complète.
    if (!r || !r.parts || !Object.keys(r.parts).length) throw new Error('rendu filtré vide');
    mvSession = s;
    mvSessionKey = nameKey;
    return mvSession;
  } catch (err) {
    console.warn('Rendu 2D filtré indisponible :', err?.message || err);
    if (mvSession) { try { mvSession.free(); } catch (_) {} }
    mvSession = null;
    mvSessionKey = '';
    return session;
  }
}

/** Libère la session de rendu 2D filtrée. */
function dropRenderSession() {
  if (mvSession) { try { mvSession.free(); } catch (_) {} }
  mvSession = null;
  mvSessionKey = '';
}

/** Applique l'état de visibilité (3D : mailles ; 2D : nouvelle image). */
function applyVisibility() {
  if (currentMesh) {
    currentMesh.traverse((c) => { if (c.isMesh) c.visible = true; });
    if (visibility?.count) {
      for (const name of visibility.hidden) {
        for (const node of meshNodesOf(name)) node.visible = false;
      }
    }
  }
  // Une pièce masquée n'est plus manipulable : ni liseré, ni poignées.
  const sel = inspector?.getSelected();
  const selHidden = !!(sel && visibility?.isHidden(sel));
  inspector?.setOutlineVisible?.(!selHidden);
  gizmo?.sync();
}

/**
 * Sélection multiple (Ctrl/Maj + clic dans l'outliner) : actions groupées.
 * L'inspecteur garde la pièce active ; le bandeau de l'outliner propose
 * masquer / isoler / dupliquer / supprimer / exporter le groupe.
 */
function initMultiSelect() {
  multiSelect = createMultiSelect({
    getNames: () => scenePartNames(),
    onChange: (names) => {
      refreshOutliner();
      outliner?.syncMulti?.(names);
      if (names.length) setStatus('ready', `${names.length} pièces sélectionnées — actions groupées dans le bandeau Scène`);
    },
  });
}

function bulkHide(names) {
  const allHidden = names.every((n) => visibility.isHidden(n));
  for (const n of names) {
    if (allHidden) { if (visibility.isHidden(n)) visibility.toggle(n); }
    else if (!visibility.isHidden(n)) visibility.toggle(n);
  }
  setStatus('ready', allHidden ? `${names.length} pièces affichées` : `${names.length} pièces masquées`);
}

function bulkDuplicate(names) {
  let code = codeEditor.value;
  let last = null;
  try {
    for (const name of names) {
      const res = duplicatePart(code, name, [20, 0, 0]);
      code = res.code;
      last = res.name;
    }
  } catch (err) { showError(err.message); return; }
  setEditorCode(code);
  docDirty(true);
  runCode().then(() => {
    multiSelect?.clear();
    if (last) inspector?.selectPart(last, { highlightOnly: true });
    setStatus('ready', `${names.length} pièce${names.length > 1 ? 's' : ''} dupliquée${names.length > 1 ? 's' : ''}`);
  });
}

function bulkDelete(names) {
  let code = codeEditor.value;
  try {
    for (const name of names) code = deletePart(code, name).code;
  } catch (err) { showError(err.message); return; }
  setEditorCode(code);
  docDirty(true);
  multiSelect?.clear();
  if (inspector?.getSelected() && names.includes(inspector.getSelected())) inspector.deselect();
  runCode().then(() => setStatus('ready', `${names.length} pièce${names.length > 1 ? 's' : ''} supprimée${names.length > 1 ? 's' : ''}`));
}

function bulkExportStl(names) {
  if (!session) return;
  setBusy(true);
  try {
    // Un STL par pièce : on les télécharge l'un après l'autre.
    for (const name of names) {
      const out = session.exportBytes('stl', { part: name });
      const safe = String(name).replace(/[^\w.-]+/g, '_');
      downloadBlob(out, `${baseName()}-${safe}.stl`, EXPORT_MIME.stl);
    }
    setStatus('ready', `${names.length} STL exporté${names.length > 1 ? 's' : ''}`);
  } catch (err) {
    showError(`Export groupé échoué : ${err.message}`);
  } finally {
    setBusy(false);
  }
}

function bulkIsolate(names) {
  const all = scenePartNames();
  const on = visibility.isolate(names, all);
  setStatus('ready', on ? `Isolé : ${names.join(', ')}` : 'Isolation désactivée');
}

function onVisibilityChange() {
  dropRenderSession();
  applyVisibility();
  refreshOutliner();
  if (is2D()) renderFallbackPreview(); else renderer?.render(scene, camera);
  const names = scenePartNames();
  const text = visibility.describe(names);
  outliner?.syncOverlay?.({ hidden: visibility.count, isolated: visibility.isolated, text });
  if (text) setStatus('ready', text);
  else if (statusMessage) { /* laisser le statut courant */ }
}

/** Œil de l'outliner : bascule une pièce (sélection + statut). */
function togglePartVisibility(name) {
  if (!name) return;
  const visible = visibility.toggle(name);
  setStatus('ready', visible ? `Pièce affichée : ${name}` : `Pièce masquée : ${name}`);
}

/** Raccourci H (masquer la sélection) et Maj+H (tout afficher). */
function toggleSelectedVisibility() {
  const name = inspector?.getSelected();
  if (!name) { if (visibility.count) { visibility.showAll(); setStatus('ready', 'Toutes les pièces sont affichées'); } return; }
  togglePartVisibility(name);
}

/** Isolation : la pièce (ou la sélection) seule visible ; second appui = retour. */
function isolatePart(name) {
  const names = scenePartNames();
  if (!names.length) return;
  const target = name || inspector?.getSelected();
  if (!target && !visibility.isolated) { setStatus('info', 'Sélectionnez une pièce à isoler'); return; }
  const on = visibility.isolate(target || names.filter((n) => visibility.isVisible(n)), names);
  const text = on ? visibility.describe(names) : 'Isolation désactivée';
  setStatus('ready', text);
}

function partMaterialColor(name) {
  let color = null;
  for (const c of meshNodesOf(name)) {
    if (color) break;
    const mat = Array.isArray(c.material) ? c.material[0] : c.material;
    if (mat?.color) color = `#${mat.color.getHexString()}`;
  }
  return color;
}

/** Cadre une boîte monde (Three) en gardant la direction de vue courante. */
function frameBox(box, opts = {}) {
  if (!box || box.isEmpty() || !camera || !controls) return;
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const radius = Math.max(size.length() / 2, 1e-5);
  const dir = camera.position.clone().sub(controls.target);
  if (dir.lengthSq() < 1e-10) dir.set(0.85, 0.72, 1.15);
  dir.normalize();
  const margin = opts.margin ?? 1.35;

  // Distance pour que la sphère englobante tienne dans le cadre (vertical ET
  // horizontal) : fov vertical en perspective, hauteur de champ en ortho.
  let dist;
  if (camera.isOrthographicCamera) {
    const aspect = camera.right !== camera.left ? (camera.right - camera.left) / (camera.top - camera.bottom) : 1;
    const halfH = Math.max(radius * margin, 1e-5);
    viewNav?.setOrthoHeight(halfH * 2 * Math.max(1, 1 / aspect));
    camera.zoom = 1;
    camera.updateProjectionMatrix();
    dist = Math.max(camera.position.distanceTo(controls.target), radius * 3);
  } else {
    const tanV = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const aspect = camera.aspect || 1;
    const tanH = tanV * aspect;
    dist = (radius * margin) / Math.min(tanV, tanH);
  }
  dist = Math.max(dist, radius * 1.05);
  camera.position.copy(center).addScaledVector(dir, dist);
  camera.near = Math.max(dist / 2000, 0.0001);
  camera.far = Math.max(dist * 100, 10);
  camera.updateProjectionMatrix();
  controls.target.copy(center);
  controls.minDistance = Math.max(dist / 50, 1e-5);
  controls.maxDistance = Math.max(dist * 50, 1);
  controls.update();
  renderer?.render(scene, camera);
}

/**
 * Mailles d'une pièce. Trois cas : mailles nommées d'après la pièce, mailles
 * « nom.1 », « nom_mesh… », ou mailles sous un GROUPE nommé d'après la pièce
 * (maillages importés : le GLTFLoader nomme le groupe, pas ses enfants).
 */
function meshNodesOf(name) {
  const out = [];
  const root = currentMesh;
  root?.traverse((c) => {
    if (!c.isMesh) return;
    const n = c.name || '';
    if (n === name || n.startsWith(name + '.') || n.startsWith(name + '_mesh')) { out.push(c); return; }
    let p = c.parent;
    while (p && p !== root) {
      if (p.name === name) { out.push(c); return; }
      p = p.parent;
    }
  });
  return out;
}

/** Cadre la pièce sélectionnée (touche « . »), ou tout le modèle. */
function frameSelection() {
  const name = inspector?.getSelected();
  if (!name) { fitCameraToMesh(); return; }
  const box = new THREE.Box3();
  for (const c of meshNodesOf(name)) box.expandByObject(c);
  if (box.isEmpty()) { fitCameraToMesh(); return; }
  frameBox(box);
  setStatus('ready', `Cadré sur « ${name} »`);
}

/**
 * Restaure une entrée d'historique (code + vue) dans les deux sens.
 */
async function applyHistoryEntry(entry, label) {
  if (!entry) return false;
  const code = entry.code;
  setEditorCode(code);
  inspector?.setSource(code, { keepHistory: true });
  setStatus('loading', label === 'redo' ? 'Rétablissement…' : 'Annulation…');
  // Retour à un état vide (avant la toute première exécution) : la scène
  // disparaît, on ne lance pas d'évaluation sur du code blanc.
  if (!code.trim()) {
    try {
      if (session) { session.free(); session = engine.createSession(); }
      appliedCode = '';
      appliedCode = code;
  dropRenderSession();
      clearPreviewMesh();
      showEmptyOverlay();
      lastObsParts = [];
      refreshOutliner();
      lintPanel?.invalidate();
      if (entry.view && viewNav) viewNav.restore(entry.view);
      history?.breakBurst();
      updateHistoryButtons();
      markDirty();
      setStatus('ready', label === 'redo' ? 'Rétabli (scène vide)' : 'Annulé (scène vide)');
    } catch (err) {
      setStatus('error', `${err.message}`);
    }
    return true;
  }
  try {
    await applyLiveEdit(code, { keepCamera: true, remember: false });
    history?.breakBurst();
    if (entry.view && viewNav) {
      viewNav.restore(entry.view);
      renderer?.render(scene, camera);
    } else if (entry.view && camera && controls) {
      camera.position.fromArray(entry.view.pos);
      controls.target.fromArray(entry.view.target);
      camera.updateProjectionMatrix();
      controls.update();
    }
    refreshOutliner();
    markDirty();
    setStatus('ready', label === 'redo' ? 'Rétabli' : 'Annulé');
    return true;
  } catch (err) {
    setStatus('error', `${label === 'redo' ? 'Rétablissement' : 'Annulation'} impossible : ${err.message}`);
    return true;
  }
}

/** Annule la dernière étape (Ctrl+Z, bouton ↩). */
async function undo() {
  if (history?.canUndo()) {
    await applyHistoryEntry(history.undo(), 'undo');
    return;
  }
  // Repli : dernière transaction du moteur (si le code n'a jamais changé).
  setBusy(true);
  try {
    if (!session || !currentMesh) {
      showError('Rien à annuler : la scène est vide.');
      return;
    }
    const res = session.tx('undo');
    showOutput(res);
    try { await loadPreviewFromSession(); } catch (_) { clearPreviewMesh(); showEmptyOverlay(); }
    setStatus('ready', 'Annulé (dernière transaction du moteur)');
  } catch (err) {
    showError(`Annulation échouée: ${err.message}`);
  } finally {
    setBusy(false);
  }
}

/** Rétablit l'étape annulée (Ctrl+Y / Ctrl+Maj+Z, bouton ↪). */
async function redo() {
  if (!history?.canRedo()) {
    setStatus('ready', 'Rien à rétablir');
    return;
  }
  await applyHistoryEntry(history.redo(), 'redo');
}

function updateHistoryButtons() {
  if (btnUndo) btnUndo.disabled = !(history?.canUndo());
  if (btnRedo) btnRedo.disabled = !(history?.canRedo());
  const btnInsUndo = document.getElementById('inspector-undo');
  if (btnInsUndo) btnInsUndo.disabled = !(history?.canUndo());
}

const ORIGINAL_TITLES = new Map();   // infobulles d'origine, restaurées quand une action se réactive

// ---------------------------------------------------------------------------
// Exemples de code Sculta-Pipe (démarrage rapide)
// Les anciens exemples utilisaient une syntaxe « cube taille: 20 » qui n'est pas
// celle du moteur : ils échouaient tous avec « unexpected character ':' ».
// ---------------------------------------------------------------------------
const EXAMPLES = [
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

// ---------------------------------------------------------------------------
// Utilitaires
// ---------------------------------------------------------------------------

function setStatus(kind, message) {
  if (!statusDot || !statusText) return;
  statusDot.className = 'status-dot';
  statusDot.classList.add(`status-dot--${kind}`);
  statusText.textContent = message;
  if (statusMessage) statusMessage.textContent = message;
}

function setBusy(busy) {
  isLoading = busy;
  if (btnRun) btnRun.disabled = busy;
  if (previewLoading) previewLoading.classList.toggle('visible', busy);
  if (!busy && previewLoading) previewLoading.classList.remove('visible');
  setStatus(busy ? 'loading' : 'ready', busy ? 'Traitement…' : 'Prêt');
}

function hideOverlays() {
  if (previewOverlay) previewOverlay.style.display = 'none';
  if (previewLoading) previewLoading.classList.remove('visible');
}

function showEmptyOverlay() {
  if (previewOverlay) previewOverlay.style.display = 'flex';
  inspector?.hideHint();
  if (previewLoading) previewLoading.classList.remove('visible');
  mvgSeq++;
  hideMultiView();
}

function showOutput(obj) {
  if (!outputJson) return;
  outputJson.textContent = typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2);
  outputJson.scrollTop = 0;
}

// Les erreurs du moteur peuvent être très longues (ex. « unknown function »
// liste ensuite des dizaines de primitives). On garde la cause, on tronque la
// liste, et on garde le texte intégral dans le presse-papiers / la console.
function condenseError(message) {
  const text = String(message ?? '').replace(/\s+/g, ' ').trim();
  const marker = '; accepted: ';
  const cut = text.indexOf(marker);
  if (cut !== -1) {
    const cause = text.slice(0, cut);
    const list = text.slice(cut + marker.length);
    const first = list.split(',').slice(0, 4).map((x) => x.trim()).join(', ');
    const total = list.split(',').length;
    return `${cause}\nFonctions acceptées (${total}), par exemple : ${first}…`;
  }
  if (text.length > 420) return `${text.slice(0, 400)}…`;
  return text;
}

function showError(message) {
  const pretty = condenseError(message);
  setStatus('error', pretty.split('\n')[0].slice(0, 120));
  if (outputJson) outputJson.textContent = `Erreur\n${pretty}`;
  // Le moteur numérote la ligne fautive (« line 2: … ») : on la surligne dans
  // l'éditeur et on l'amène à l'écran pour la montrer tout de suite.
  const m = /\bline\s+(\d+)\b/i.exec(String(message || ''));
  if (m) codeUI?.markErrorLine(Number(m[1]));
  console.error(message);
}

/** Enregistre des octets ou du texte comme fichier téléchargé. */
function downloadBlob(data, filename, mime = 'application/octet-stream') {
  const blob = new Blob([data], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function formatNumber(value) {
  return new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 }).format(value);
}

// Résumé lisible des pièces renvoyées par le moteur (l'Observation JSON reste
// disponible en détail plus bas dans la sortie).
function buildObservationText(obs, modelUnit) {
  const lines = [];
  const parts = obs?.parts || {};
  const names = Object.keys(parts);
  const warnings = Array.isArray(obs?.warnings) ? obs.warnings : [];

  const head = obs?.ok === false
    ? (lastRelaxed ? 'CHARGÉ (contrôle strict désactivé pour ce maillage)' : 'ÉCHEC')
    : 'OK';
  lines.push(`${head} — ${formatNumber(obs?.elapsed_ms ?? 0)} ms — ${names.length} pièce(s) — unité: ${modelUnit || unit}`);
  for (const name of names) {
    const inv = parts[name] || {};
    const size = Array.isArray(inv.size) ? inv.size.map((v) => formatNumber(v)).join(' × ') : '—';
    lines.push(`• ${name}: ${size}  (${inv.faces ?? '—'} faces, volume ${formatNumber(inv.volume ?? 0)})`);
  }
  if (warnings.length) {
    lines.push('', `Avertissements (${warnings.length}):`);
    // Regrouper les avertissements identiques pour éviter 15 lignes dupliquées
    const counts = new Map();
    for (const w of warnings) counts.set(w, (counts.get(w) || 0) + 1);
    for (const [msg, count] of counts) lines.push(`  ⚠ ${msg}${count > 1 ? ` (×${count})` : ''}`);
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Moteur Sculta (WASM chargé localement depuis le bundle Vite — pas de CDN)
// ---------------------------------------------------------------------------

async function initEngine() {
  setStatus('loading', 'Chargement du moteur Sculta (WASM local)…');
  try {
    // Source explicite : public/sculta.wasm (servi par Vite).
    // Le moteur n'est JAMAIS recréé ensuite — le recréer invaliderait les sessions.
    engine = await loadSculta(WASM_URL);
    session = engine.createSession();
    await refreshSpec();
    setStatus('ready', 'Moteur Sculta prêt (WASM local)');
    updateSelectionHint();
  } catch (err) {
    showError(`Impossible de charger le moteur WASM: ${err.message}`);
  }
}

async function refreshSpec() {
  if (!engine) return;
  try {
    const spec = engine.spec({ dialect: specDialect.value });
    if (specText) specText.textContent = spec;
  } catch (err) {
    if (specText) specText.textContent = `// Impossible de charger la spécification: ${err.message}`;
  }
}

// Exécution transactionnelle : on ne touche pas à la session existante tant que
// le script n'a pas été validé sur une session de travail jetable. Cela évite
// que des pièces de l'exécution précédente restent affichées (ou que la scène
// soit partiellement mise à jour en cas d'erreur).
/** Crée une session moteur et lui réenregistre les maillages importés. */
function newSession() {
  const s = engine.createSession();
  for (const [name, bytes] of assets) { try { s.insertAsset(name, bytes); } catch (_) {} }
  return s;
}

function evalOpts(strict = true) {
  return { dialect, strict, unit };
}

// Un maillage importé (GLB/OBJ/STL réel) est presque toujours composé de
// plusieurs coques qui se chevauchent : le mode strict du moteur refuse ces
// assemblages (« multi-shell result »). Dans ce cas seulement — et jamais
// pour du code écrit à la main — on réessaie en mode permissif : le moteur
// accepte, émet un avertissement, et tout le reste (rendu, exports, lint)
// fonctionne. L'avertissement est affiché dans la sortie.
const RELAXABLE = /multi-shell|overlapping\/self-intersecting|self-intersecting surface/i;

function evalScene(sess, code) {
  try {
    return { obs: sess.eval(code, evalOpts(true)), relaxed: false };
  } catch (err) {
    if (!RELAXABLE.test(String(err?.message || ''))) throw err;
    return { obs: sess.eval(code, evalOpts(false)), relaxed: true };
  }
}

function evaluateInSandbox(code) {
  const scratch = newSession();
  try {
    const { obs, relaxed } = evalScene(scratch, code);
    const glb = scratch.exportSceneBytes('glb');
    return { obs, glb, relaxed };
  } finally {
    scratch.free();
  }
}

async function runCode() {
  if (!engine) {
    showError('Le moteur Sculta n\'est pas encore prêt.');
    return;
  }
  const code = codeEditor.value.trim();
  if (!code) {
    showError('Veuillez entrer du code Sculta-Pipe.');
    return;
  }

  setBusy(true);
  const before = appliedCode;
  const viewBefore = captureView();   // cadrage d'AVANT l'exécution (avant recadrage)
  try {
    // 1) Évaluation + export GLB de la scène COMPLÈTE (toutes les pièces nommées)
    const { obs, glb, relaxed } = evaluateInSandbox(code);
    lastRelaxed = relaxed;

    // 2) La scène est valide : on recrée la session de travail à partir du code
    //    (état toujours cohérent, aucun résidu de l'exécution précédente).
    if (session) session.free();
    session = newSession();
    evalScene(session, code);

    // 3) Aperçu Three.js + sortie
    await loadGlbBytes(glb);
    // Étape d'historique : Exécuter est une action annulable, comme dans un
    // éditeur de code. On mémorise le code ET la vue d'avant l'exécution.
    if (before !== code) rememberState(before, { view: viewBefore });
    appliedCode = code;
    dropRenderSession();
    history?.breakBurst();
    updateHistoryButtons();
    lastObsParts = obs?.parts ? Object.keys(obs.parts) : [];
    refreshOutliner();
    lintPanel?.invalidate();
    if (lintView && !lintView.hidden) lintPanel?.refresh(true);
    markDirty();
    autosaveNow();
    // `setSource` réinitialise l'historique d'annulation de l'inspecteur. Or
    // « Exécuter » ne change pas le code : il relance simplement la même
    // source (par exemple après un export). On conserve donc l'historique si
    // le code est identique à celui déjà inspecté.
    if (inspector) inspector.setSource(code, { keepHistory: inspector.getSource() === code });
    showOutput(buildObservationText(obs, unit));
    if (statusRev) statusRev.textContent = `Révision: ${obs.rev ?? '—'}`;
    if (statusElapsed) statusElapsed.textContent = `Temps: ${formatNumber(obs.elapsed_ms ?? 0)} ms`;
    codeUI?.clearError();
    inspector?.refreshAnalysis?.();
    setStatus('ready', relaxed
      ? `Exécuté avec succès (${formatNumber(obs.elapsed_ms ?? 0)} ms) — maillage multi-coques accepté sans contrôle strict`
      : `Exécuté avec succès (${formatNumber(obs.elapsed_ms ?? 0)} ms)`);
  } catch (err) {
    const msg = err?.message || 'Erreur inconnue lors de l\'exécution.';
    showError(msg);
    // L'aperçu conserve le dernier modèle valide (ou l'état vide) : on ne
    // laisse jamais l'overlay « Aucun modèle » par-dessus un modèle affiché.
    if (!currentMesh) showEmptyOverlay(); else hideOverlays();
    if (msg.includes('unexpected character')) {
      statusMessage.textContent = `${msg} — la syntaxe Sculta-Pipe s'écrit « box(30, 30, 30) », pas « cube taille: 20 »`;
    }
  } finally {
    setBusy(false);
  }
}

/**
 * Réévaluation « temps réel » déclenchée par l'inspecteur.
 *
 * Contrairement à runCode(), on n'affiche ni spinner bloquant ni sortie JSON
 * complète : on veut la preview en moins de ~100 ms, sans voler le focus ni
 * recadrer la caméra. En cas d'erreur, on revient au dernier état valide et on
 * laisse le panneau signaler le problème — sans casser la session de travail.
 */
async function applyLiveEdit(code, opts = {}) {
  if (!engine) throw new Error('Moteur indisponible');
  // Toute modification passe par ici : c'est le point central pour alimenter
  // l'historique. `opts.remember` peut être :
  //   • false            → aucune nouvelle étape (restauration d'historique) ;
  //   • une chaîne       → code d'AVANT (gizmo, structure, réglages) ;
  //   • omis              → le code en vigueur avant cette modification.
  // `opts.burst` fusionne les modifications rapprochées (curseur qu'on glisse).
  if (opts.remember !== false) {
    const before = typeof opts.remember === 'string' ? opts.remember : appliedCode;
    rememberState(before, { burst: !!opts.burst });
  }

  // ⚡ Chemin rapide : une SEULE session. On évalue dans une session neuve et,
  // si ça réussit, elle DEVIENT la session de travail. L'ancienne validation
  // en double session doublait le temps (≈ 2 × 130 ms) pour rien : le code est
  // déjà validé par l'évaluation stricte, et en cas d'échec on restaure.
  const previous = session;
  const next = newSession();
  let obs, glb, relaxed = false;
  try {
    ({ obs, relaxed } = evalScene(next, code));
    lastRelaxed = relaxed;
    glb = next.exportSceneBytes('glb');
  } catch (err) {
    next.free();
    throw err; // la session précédente reste intacte
  }

  session = next;
  if (previous) previous.free();
  appliedCode = code;
  dropRenderSession();

  await loadGlbBytes(glb, { keepCamera: opts.keepCamera !== false });

  if (obs) {
    const count = obs.parts ? Object.keys(obs.parts).length : 0;
    if (statusRev) statusRev.textContent = `Révision: ${obs.rev ?? '—'}`;
    if (statusElapsed) statusElapsed.textContent = `Temps: ${formatNumber(obs.elapsed_ms ?? 0)} ms`;
    if (outputSummary) outputSummary.textContent = `${count} pièce(s) · ${formatNumber(obs.elapsed_ms ?? 0)} ms`;
    // Rafraîchir aussi le détail : sinon le panneau affiche les faces et
    // volumes de l'état précédent, ce qui est trompeur après une modification.
    showOutput(buildObservationText(obs, unit));
    lastObsParts = obs.parts ? Object.keys(obs.parts) : [];
  }
  updateHistoryButtons();
  refreshOutliner();
  lintPanel?.invalidate();
  if (lintView && !lintView.hidden) lintPanel?.refresh(true);
  markDirty();
  autosaveNow();
  setStatus('ready', 'Modifié en temps réel');
  return obs;
}

async function loadPreviewFromSession() {
  if (!session) return;
  try {
    // exportSceneBytes : toutes les pièces nommées en un seul GLB
    const bytes = session.exportSceneBytes('glb');
    await loadGlbBytes(bytes);
  } catch (err) {
    console.warn('Export scène GLB échoué:', err.message);
  }
}

function loadGlbBytes(bytes, opts = {}) {
  return new Promise((resolve) => {
    const blob = new Blob([bytes], { type: 'model/gltf-binary' });
    const url = URL.createObjectURL(blob);
    const loader = new GLTFLoader();
    loader.load(
      url,
      (gltf) => {
        URL.revokeObjectURL(url);
        clearPreviewMesh();

        currentMesh = gltf.scene;

        const materialCache = new Map();
        currentMesh.traverse((child) => {
          if (!child.isMesh) return;
          const gltfMaterial = Array.isArray(child.material) ? child.material[0] : child.material;

          // Matériau MeshStandardMaterial configuré depuis le GLB (PBR : couleur,
          // metallic, roughness conservés). On force side=DoubleSide et on active
          // les ombres pour que le modèle se détache du fond, sans dépendre du
          // réglage lumineux du fichier GLB.
          let material;
          if (gltfMaterial) {
            const key = gltfMaterial.uuid;
            material = materialCache.get(key);
            if (!material) {
              material = new THREE.MeshStandardMaterial({
                color: gltfMaterial.color ? gltfMaterial.color.clone() : new THREE.Color(0x7c5cf5),
                map: gltfMaterial.map || null,
                metalness: gltfMaterial.metalness ?? 0.2,
                roughness: gltfMaterial.roughness ?? 0.6,
                emissive: gltfMaterial.emissive ? gltfMaterial.emissive.clone() : new THREE.Color(0x000000),
                transparent: false,
                side: THREE.DoubleSide,
                flatShading: false,
              });
              materialCache.set(key, material);
            }
          } else {
            material = new THREE.MeshStandardMaterial({
              color: 0x7c5cf5,
              roughness: 0.45,
              metalness: 0.25,
              side: THREE.DoubleSide,
            });
          }

          material.wireframe = wireframeOn;
          material.needsUpdate = true;
          child.material = material;
          child.castShadow = true;
          child.receiveShadow = true;
          // Les normales viennent du GLB ; les recalculer à chaque édition
          // temps réel coûtait cher pour un gain visuel nul (et cassait le
          // lissage sur les pièces déjà correctes).
          if (!opts.keepCamera) child.geometry.computeVertexNormals?.();
        });

        scene.add(currentMesh);
        hideOverlays();
        updateActionStates();
        applyVisibility();   // les pièces masquées doivent le rester après un rendu
        // En édition temps réel on conserve le cadrage : bouger un curseur ne
        // doit pas faire sauter la caméra à chaque frappe.
        if (opts.keepCamera && camera && controls) {
          const prevFar = camera.far;
          camera.far = Math.max(prevFar, 1e3);
          camera.updateProjectionMatrix();
        } else {
          fitCameraToMesh();
        }

        // Compter les mailles pour le debug
        let meshCount = 0;
        currentMesh.traverse((child) => { if (child.isMesh) meshCount++; });
        if (statusMessage) statusMessage.textContent = `Modèle chargé: ${meshCount} maille(s)`;
        if (inspector) {
          inspector.afterRender({ keepCamera: !!opts.keepCamera });
          inspector.mount();
        }
        gizmo?.sync();
        sceneUI?.syncCreateBtn();
        // Les matériaux viennent d'être recréés : sans ce rappel, un modèle
        // réexécuté perdrait les réglages de reflet en cours.
        lightRig?.apply();
        // Sans WebGL : grille multi-vues dessinée par le moteur logiciel WASM.
        scheduleFallbackRender();
        resolve();
      },
      (xhr) => {},
      (err) => {
        URL.revokeObjectURL(url);
        hideOverlays();
        console.error('Chargement GLB échoué:', err);
        resolve();
      }
    );
  });
}

function clearPreviewMesh() {
  if (currentMesh) {
    scene.remove(currentMesh);
    currentMesh.traverse((child) => {
      if (!child.isMesh) return;
      // Libérer AUSSI la géométrie : sinon chaque rendu laissait ses buffers
      // GPU derrière lui (fuite mémoire à chaque frappe en temps réel).
      child.geometry?.dispose?.();
      if (child.material) {
        if (Array.isArray(child.material)) child.material.forEach((m) => m.dispose());
        else child.material.dispose();
      }
    });
    currentMesh = null;
  }
  updateActionStates();
  // L'overlay « aucun modèle » est géré explicitement par hideOverlays() /
  // showEmptyOverlay() pour ne jamais rester coincé au-dessus du canvas.
}

// ---------------------------------------------------------------------------
// Three.js — Preview 3D (rendu stable, écran non noir)
//
// Deux réglages cassaient le rendu :
//  1. Le modèle était agrandi ×10 alors que la scène (sol 1000, grille 200,
//     brouillard de lumière, caméra near/far) est en unités métriques. À
//     l'échelle ×10, le sol et la grille passaient DERRIÈRE la caméra et
//     n'avaient plus de surface visible → une grande bande noire sous le modèle.
//     Le GLB est déjà en mètres : on le garde à l'échelle réelle.
//  2. Le sol était une simple PlaneGeometry (face avant uniquement) ; vue
//     depuis dessous, elle disparaît et laisse un vide noir. Il est désormais
//     relatif au modèle (Taille adaptée, double face, damier discret).
// ---------------------------------------------------------------------------

/**
 * Obtient un contexte WebGL 2 pour `canvas`, avec repli sans antialiasing.
 * Renvoie null si le navigateur refuse (WebGL désactivé / GPU bloqué).
 */
function acquireWebGLContext(canvas) {
  if (!canvas) return null;
  for (const attrs of [{ antialias: true, alpha: false, powerPreference: 'default' }, { antialias: false, alpha: false }]) {
    try {
      const ctx = canvas.getContext('webgl2', attrs);
      if (ctx) return ctx;
    } catch (_) { /* on essaye l'option suivante */ }
  }
  return null;
}

/** Recolore fond, sol et grille de la vue 3D selon le thème (clair / sombre). */
function applyThemeToView(dark) {
  // Appelé par le bouton ◐, après initThree() : `scene` existe.
  if (scene) {
    scene.background = new THREE.Color(dark ? 0x0b0d14 : 0xe9e6ef);
    scene.fog = null;
  }
  helpersGroup?.children.forEach((child) => {
    if (child.isMesh && child.material && child.material.color) {
      child.material.color.set(dark ? 0x0e1119 : 0xf2eff6);
    } else if (child.isLineSegments && child.material && child.material.color && child.userData.gridColors) {
      const [c1, c2] = child.userData.gridColors;
      child.material.color.set(dark ? c2 : 0xc9c3d6);
    }
  });
  renderer?.render(scene, camera);
}

function initThree() {
  const wrap = previewWrap;
  const width = Math.max(wrap.clientWidth, 1);
  const height = Math.max(wrap.clientHeight, 1);

  scene = new THREE.Scene();
  scene.background = new THREE.Color(theme?.isDark?.() === false ? 0xe9e6ef : 0x0b0d14);

  // Deux caméras, une seule active : perspective (45°, comme avant) ou
  // orthographique (vues alignées « à la Blender »). `camera` pointe toujours
  // sur l'active ; OrbitControls suit via setCamera().
  perspCam = new THREE.PerspectiveCamera(45, width / height, 0.001, 200);
  perspCam.position.set(1, 0.8, 1.2);
  orthoCam = new THREE.OrthographicCamera(-width / height, width / height, 1, -1, -1000, 1000);
  orthoCam.position.copy(perspCam.position);
  camera = perspCam;

  // La création du contexte WebGL peut échouer : accélération matérielle
  // désactivée, pilote GPU bloqué, iframe restreinte, quota de contextes
  // atteint… Un échec ici NE DOIT PAS tuer l'application : sans ce garde-fou,
  // main() rejetait AVANT bindEvents() et plus aucun bouton ne répondait.
  //
  // On SONDE d'abord le contexte nous-mêmes : Three.js journalise une erreur
  // bruyante (« Error creating WebGL context ») avant de lever, et on préfère
  // un repli silencieux. Le contexte obtenu est passé au renderer (sinon
  // `getContext` avec d'autres attributs renverrait le même objet).
  const gl = acquireWebGLContext(previewCanvas);
  if (gl) {
    try {
      // Le contexte `gl` porte déjà ses attributs (antialias ou non).
      renderer = new THREE.WebGLRenderer({ canvas: previewCanvas, context: gl });
    } catch (err) {
      renderer = null;
      webglFailure = err;
      console.warn('WebGL indisponible :', err?.message || err);
    }
  } else {
    webglFailure = new Error('Le navigateur ne fournit aucun contexte WebGL 2');
  }
  if (!renderer) webglOk = false;
  if (renderer) {
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    // NeutralToneMapping conserve les couleurs PBR du GLB (l'ACES délavait les
    // tissus clairs et rendait les bases sombres complètement noires).
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.toneMappingExposure = 1.0;
  }

  // Éclairage : géré par un module dédié (réglable par l'utilisateur).
  // L'éclairage d'origine reste la valeur de départ de ses réglages.
  if (lightRig) lightRig.attach(scene);

  // Groupe d'aides (sol + grille + repère) recréé à chaque nouveau modèle
  helpersGroup = new THREE.Group();
  scene.add(helpersGroup);

  // OrbitControls n'a besoin que d'un élément DOM (pas d'un contexte GL) :
  // en repli sans WebGL, la caméra reste donc pilotable normalement.
  controls = new OrbitControls(camera, renderer?.domElement || previewCanvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.05;
  controls.rotateSpeed = 0.8;
  controls.zoomSpeed = 1.2;
  controls.panSpeed = 1.0;
  controls.enableRotate = true;
  controls.enableZoom = true;
  controls.enablePan = true;
  controls.minDistance = 0.001;
  controls.maxDistance = 1000;
  controls.minPolarAngle = 0;
  controls.maxPolarAngle = Math.PI;

  if (!renderer) showWebGLFallback();
  else if (view2D) applyViewMode();   // préférence 2D mémorisée (bouton 2D / Maj+4)
  else syncViewModeButtons();
  animate();
}

// ---------------------------------------------------------------------------
// Bascule 3D ⇄ 2D de l'aperçu (boutons 3D/2D, Maj+4, préférence mémorisée)
// ---------------------------------------------------------------------------

/** L'aperçu 2D est-il actif ? (WebGL absent OU bascule manuelle 3D→2D.) */
function is2D() {
  return !renderer || view2D;
}

/** Met à jour les boutons segmentés 3D/2D de la barre de l'aperçu. */
function syncViewModeButtons() {
  const b3 = document.getElementById('btn-view-3d');
  const b2 = document.getElementById('btn-view-2d');
  const two = is2D();
  if (b3) {
    b3.classList.toggle('active', !two);
    b3.setAttribute('aria-pressed', String(!two));
    b3.disabled = !renderer;
    b3.title = renderer ? 'Vue 3D interactive' : 'WebGL indisponible : 3D temps réel impossible';
  }
  if (b2) {
    b2.classList.toggle('active', two);
    b2.setAttribute('aria-pressed', String(two));
    b2.title = renderer
      ? 'Planche 2D multi-vues, dessinée par le moteur (Maj + 4)'
      : 'WebGL indisponible : planche 2D multi-vues (forcée)';
  }
}

/**
 * Bascule l'aperçu entre la 3D temps réel (Three.js) et la planche 2D
 * multi-vues (moteur logiciel). Sans WebGL, seul le 2D est possible.
 */
function setView2D(on, opts = {}) {
  const next = !!on;
  if (!next && !renderer) return;          // pas de 3D sans WebGL
  if (next === view2D && !opts.force) { syncViewModeButtons(); return; }
  view2D = next;
  // Sans WebGL la 2D est subie : on ne la mémorise pas comme préférence.
  if (renderer) { try { localStorage.setItem(VIEW2D_KEY, view2D ? '1' : '0'); } catch (_) {} }
  applyViewMode();
  if (view2D) {
    lightPanel?.close();
    if (currentMesh) renderFallbackPreview();
    setStatus('ready', 'Vue 2D multi-vues');
  } else {
    mvgSeq++;
    hideMultiView();
    onWindowResize();
    setStatus('ready', 'Vue 3D interactive');
  }
}

/** Applique l'état 2D/3D courant au DOM et aux contrôles (idempotent). */
function applyViewMode() {
  const two = is2D();
  previewWrap?.classList.toggle('mode-2d', two);
  syncViewModeButtons();
  if (controls) controls.enabled = !two;
  if (!two) return;
  ensureFallbackUI();
  const bar = document.getElementById('mv-bar');
  if (bar) bar.hidden = !currentMesh;
  layoutMultiView();
}

function toggleView2D() {
  if (!renderer) { setStatus('ready', 'WebGL indisponible : le mode 2D reste actif'); return; }
  setView2D(!view2D);
}

/**
 * Mode dégradé « sans WebGL » : la 3D temps réel (Three.js) est impossible,
 * mais TOUT le reste fonctionne — moteur WASM, exécution du code, outliner,
 * inspecteur, export GLB/STL/STEP/OBJ/3MF/SVG/PNG, fichiers, historique. On
 * affiche la planche 2D multi-vues rendue par le moteur logiciel + une explication.
 */
function showWebGLFallback() {
  if (!previewWrap) return;
  view2D = true;                          // forcé : pas de 3D sans WebGL
  previewWrap.classList.add('mode-2d');   // masque gizmo, libellé de vue, etc.
  syncViewModeButtons();
  ensureFallbackUI();
  if (!document.getElementById('webgl-notice')) {
    const notice = document.createElement('div');
    notice.id = 'webgl-notice';
    notice.className = 'webgl-notice';
    notice.setAttribute('role', 'alert');
    notice.innerHTML = `<div><b>WebGL indisponible — mode 2D multi-vues.</b><br>
      Le reste de Sculta Studio fonctionne (code, outliner, réglages, exports). Les vues sont dessinées
      par le moteur logiciel : touches <b>1/3/7</b> = une vue en grand, <b>5</b> = grille ⇄ vue unique.
      <span class="wn-extra">Pour retrouver la 3D interactive : activez l’accélération matérielle dans les réglages du
      navigateur ou mettez à jour le pilote graphique.</span>
      <span class="webgl-detail">(${String(webglFailure?.message || 'contexte WebGL refusé').replace(/</g, '&lt;')})</span></div>
      <span class="webgl-actions">
        <button type="button" class="btn btn-sm" id="webgl-notice-retry" title="Recharger la page pour retenter WebGL">Réessayer</button>
        <button type="button" class="btn btn-sm" id="webgl-notice-close" title="Masquer cet avertissement">Masquer</button>
      </span>`;
    previewWrap.appendChild(notice);
    notice.querySelector('#webgl-notice-close')?.addEventListener('click', () => {
      notice.remove();
      layoutMultiView();   // la place libérée est redistribuée aux tuiles
    });
    notice.querySelector('#webgl-notice-retry')?.addEventListener('click', () => location.reload());
  }
}

// ---------------------------------------------------------------------------
// Mode 2D (sans WebGL) : grille multi-vues + vue unique, rendues par le moteur
// ---------------------------------------------------------------------------

/**
 * Les vues « Blender » de l'application sont nommées d'après la direction de
 * la CAMÉRA : « face » = on regarde depuis +X, « right » = depuis −Y (côté
 * droit), « top » = depuis +Z. Le moteur logiciel nomme ses vues d'après
 * l'axe REGARDÉ : son `front` regarde depuis −Y, son `right` depuis +X. D'où
 * la table de traduction ci-dessous (vérifiée sur 6 cubes colorés) :
 *   app face(+X) → moteur 'right'     app right(−Y) → moteur 'front'
 *   app back(−X) → moteur 'left'      app left(+Y)  → moteur 'back'
 *   app top(+Z)  → moteur 'top'       app bottom(−Z) : N'EXISTE PAS côté moteur
 * `flip` retourne l'image verticalement (Dessous = Dessus vu par dessous :
 * +X à droite, +Y vers le bas, comme la caméra WebGL).
 * `color` reprend le code couleur des axes (axes.js : X rouge, Y vert, Z bleu).
 */
const MV_VUES = {
  face:   { engine: 'right', flip: false, label: 'Face',    axis: '+X', color: '#f0605d' },
  right:  { engine: 'front', flip: false, label: 'Droite',  axis: '−Y', color: '#5ddc7a' },
  top:    { engine: 'top',   flip: false, label: 'Dessus',  axis: '+Z', color: '#5b9cff' },
  back:   { engine: 'left',  flip: false, label: 'Arrière', axis: '−X', color: '#f0605d' },
  left:   { engine: 'back',  flip: false, label: 'Gauche',  axis: '+Y', color: '#5ddc7a' },
  bottom: { engine: 'top',   flip: true,  label: 'Dessous', axis: '−Z', color: '#5b9cff' },
  iso:    { engine: 'iso',   flip: false, label: 'Iso',     axis: '3/4', color: '#7c5cf5' },
};
// Tuiles de la grille (ordre visuel, 3 × 2) et ordre de RENDU (l'iso, la plus
// parlante, arrive la première ; le moteur est synchrone : une vue par frame).
const MV_GRID  = ['face', 'right', 'top', 'back', 'left', 'iso'];
const MV_ORDER = ['iso', 'face', 'right', 'top', 'back', 'left'];
const MV_TILE_SIZE = 480;     // côté du PNG rendu pour une tuile (affiché ≤ 360 px)
const MV_SINGLE_SIZE = 1100;  // côté du PNG en vue unique (comme avant)

/** Crée (une seule fois) l'image unique, la grille 6 vues et la barre de mode. */
function ensureFallbackUI() {
  if (!previewWrap) return null;
  if (document.getElementById('preview-fallback-frame')) return true;

  // --- Vue unique : image + pastille de vue (couvre le libellé anglais gravé
  // dans le PNG par le moteur, qui ne correspond pas à nos noms de vues).
  const frame = document.createElement('div');
  frame.id = 'preview-fallback-frame';
  frame.className = 'fb-frame';
  frame.hidden = true;
  frame.innerHTML = `<div class="fb-box">
      <img id="preview-fallback" class="preview-fallback" alt="Aperçu statique du modèle (WebGL indisponible)" hidden>
      <span class="fb-tag" id="fb-tag" aria-hidden="true"></span>
    </div>`;
  previewWrap.appendChild(frame);

  // --- Grille multi-vues : 6 tuiles cliquables (un clic = vue en grand).
  const grid = document.createElement('div');
  grid.id = 'preview-multiview';
  grid.className = 'preview-multiview';
  grid.hidden = true;
  grid.setAttribute('role', 'group');
  grid.setAttribute('aria-label', 'Vues multiples du modèle (mode 2D)');
  for (const key of MV_GRID) {
    const meta = MV_VUES[key];
    const cell = document.createElement('button');
    cell.type = 'button';
    cell.className = 'mv-cell';
    cell.dataset.view = key;
    cell.style.setProperty('--axis', meta.color);
    cell.title = `Vue ${meta.label} (${meta.axis}) — cliquer pour l’agrandir`;
    cell.setAttribute('aria-label', `Vue ${meta.label} ${meta.axis}`);
    cell.innerHTML = `<span class="mv-fig"></span>
      <span class="mv-cap" aria-hidden="true"><b>${meta.label}</b><i>${meta.axis}</i></span>`;
    cell.addEventListener('click', () => setMultiViewMode('single', key));
    grid.appendChild(cell);
  }
  previewWrap.appendChild(grid);

  // --- Barre de bascule grille ⇄ vue unique.
  const bar = document.createElement('div');
  bar.id = 'mv-bar';
  bar.className = 'mv-bar';
  bar.hidden = true;
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', 'Mode 2D : vues multiples ou vue unique');
  bar.innerHTML = `<button type="button" class="btn btn-sm btn-toggle" id="mv-btn-grid" title="Voir les 6 vues du modèle (touche 5)">Vues multiples</button>
    <button type="button" class="btn btn-sm btn-toggle" id="mv-btn-single" title="Voir une seule vue en grand (touches 1 / 3 / 7)">Vue unique</button>`;
  previewWrap.appendChild(bar);
  bar.querySelector('#mv-btn-grid')?.addEventListener('click', () => setMultiViewMode('grid'));
  bar.querySelector('#mv-btn-single')?.addEventListener('click', () => setMultiViewMode('single'));
  syncMultiViewBar();
  return true;
}

function hideMultiView() {
  const grid = document.getElementById('preview-multiview');
  const bar = document.getElementById('mv-bar');
  const frame = document.getElementById('preview-fallback-frame');
  if (grid) { grid.hidden = true; releaseImages(grid); }
  if (bar) bar.hidden = true;
  if (frame) { frame.hidden = true; releaseImages(frame); }
}

function syncMultiViewBar() {
  const isGrid = mvMode === 'grid';
  for (const [id, on] of [['mv-btn-grid', isGrid], ['mv-btn-single', !isGrid]]) {
    const b = document.getElementById(id);
    if (!b) continue;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  }
}

/** Bascule grille ⇄ vue unique (`view` : vue alignée à afficher en unique). */
function setMultiViewMode(mode, view) {
  mvMode = mode === 'single' ? 'single' : 'grid';
  if (view && MV_VUES[view]) mvSingleView = view;
  if (mvMode === 'single') mvSingleView = mvSingleView || 'iso';
  renderFallbackPreview();
}

function toggleMultiViewMode() {
  setMultiViewMode(mvMode === 'grid' ? 'single' : 'grid');
}

/** Révoque les Blob URLs des <img> d'un conteneur (grille ou vue unique). */
function releaseImages(root) {
  if (!root) return;
  for (const im of root.querySelectorAll('img')) {
    if (im.dataset.url) { URL.revokeObjectURL(im.dataset.url); delete im.dataset.url; }
    im.removeAttribute('src');
  }
}

/** Rend une vue du moteur en PNG → Blob URL (null si le moteur échoue). */
function engineViewUrl(key, size) {
  const meta = MV_VUES[key] || MV_VUES.iso;
  try {
    const rs = renderSession();
    if (!rs) return null;
    const bytes = rs.exportViewPngBytes({ view: meta.engine, size, scene: true });
    return URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
  } catch (err) {
    console.warn(`Aperçu « ${meta.label} » indisponible :`, err?.message || err);
    return null;
  }
}

// Le moteur grave son libellé anglais en haut à gauche du PNG, à taille FIXE
// (px 8..45 × 8..17, quelle que soit la taille demandée) : on l'efface au fond
// près pour afficher nos propres pastilles françaises (Face, Droite…).
const MV_LABEL_W = { right: 45, front: 45, left: 37, back: 37, top: 29, iso: 29 };
async function maskEngineLabel(url, key, size) {
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = size; c.height = size;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0, size, size);
    const w = Math.min(size, (MV_LABEL_W[MV_VUES[key].engine] || 45) + 9);
    const bg = ctx.getImageData(size - 3, 10, 1, 1).data;   // même ligne = même fond
    ctx.fillStyle = `rgb(${bg[0]},${bg[1]},${bg[2]})`;
    ctx.fillRect(0, 0, w, 24);
    const blob = await new Promise((res) => c.toBlob(res, 'image/png'));
    if (!blob) return url;
    URL.revokeObjectURL(url);
    return URL.createObjectURL(blob);
  } catch (_) {
    return url;   // pas de 2D canvas : le libellé anglais reste visible
  }
}

/** Pose une image dans un <img> en révoquant proprement la précédente. */
function setImageUrl(img, url, flip) {
  if (img.dataset.url && img.dataset.url !== url) URL.revokeObjectURL(img.dataset.url);
  img.dataset.url = url;
  img.src = url;
  img.classList.toggle('flip', !!flip);
  img.hidden = false;
}

function setCellImage(cell, url, flip) {
  const fig = cell.querySelector('.mv-fig');
  if (!fig) return;
  let img = fig.querySelector('img');
  if (!img) {
    img = document.createElement('img');
    img.alt = cell.getAttribute('aria-label') || 'Vue du modèle';
    img.decoding = 'async';
    fig.replaceChildren(img);
  }
  setImageUrl(img, url, flip);
  cell.classList.add('has-img');
}

/**
 * Mesure la place réellement disponible (bandeau, barre de mode, cadran de
 * navigation) et en déduit la taille des tuiles et celle de la vue unique.
 * Rappelée à chaque rendu et à chaque redimensionnement.
 */
function layoutMultiView() {
  if (!previewWrap) return;
  const W = previewWrap.clientWidth;
  const H = previewWrap.clientHeight;
  if (!W || !H) return;
  // Zone réellement occupée en haut : cadran de vue (gauche) ET boutons
  // Orbit/Fil de fer/… (droite, qui passent sur 2 lignes en écran étroit).
  const wrapTop = previewWrap.getBoundingClientRect().top;
  const bottomOf = (el) => {
    if (!el) return 0;
    const r = el.getBoundingClientRect();
    return r.height ? r.bottom - wrapTop : 0;
  };
  const top = Math.round(Math.max(
    bottomOf(document.getElementById('view-nav')),
    bottomOf(previewWrap.querySelector('.preview-controls')),
  ) + 10);
  const notice = document.getElementById('webgl-notice');
  const notch = notice ? notice.offsetHeight + 20 : 12;   // bandeau + marge
  const barH = 38;                                        // barre de mode
  const bottom = notch + barH;
  previewWrap.style.setProperty('--mv-top', `${top}px`);
  previewWrap.style.setProperty('--mv-notch', `${notch}px`);
  previewWrap.style.setProperty('--mv-bottom', `${bottom}px`);
  // Tuiles : 3 colonnes × 2 rangées dans l'espace restant (max 360 px affiché,
  // le PNG est rendu en 480 px : jamais flou, jamais énorme).
  const tile = Math.floor(Math.min((W - 44) / 3, (H - top - bottom - 16) / 2, 360));
  previewWrap.style.setProperty('--mv-tile', `${Math.max(64, tile)}px`);
  // Vue unique : carré centré dans la même zone.
  const side = Math.min(W - 24, H - top - bottom - 8, 1100);
  previewWrap.style.setProperty('--fb-side', `${Math.max(120, Math.floor(side))}px`);
}

let mvTimer = 0;

/** Programme un rendu 2D (debounce : le temps réel n'en lance pas un par frappe). */
function scheduleFallbackRender(delay = 80) {
  if (!is2D()) return;
  clearTimeout(mvTimer);
  mvTimer = setTimeout(() => { mvTimer = 0; if (is2D()) renderFallbackPreview(); }, delay);
}

/**
 * Repeint l'aperçu 2D (mode sans WebGL) selon le mode courant :
 *   • « grille » (défaut) : les 6 vues (Face, Droite, Dessus, Arrière, Gauche,
 *     Iso), rendues une par frame (le moteur est synchrone) ;
 *   • « unique » : une seule vue en grand (touches 1/3/7, clic sur une tuile).
 * Un jeton `mvgSeq` invalide un rendu progressif si un nouvel appel arrive.
 */
function renderFallbackPreview() {
  if (!is2D() || !session || !currentMesh) return;
  if (!ensureFallbackUI()) return;
  clearTimeout(mvTimer); mvTimer = 0;
  const token = ++mvgSeq;
  const frame = document.getElementById('preview-fallback-frame');
  const img = document.getElementById('preview-fallback');
  const grid = document.getElementById('preview-multiview');
  const bar = document.getElementById('mv-bar');
  if (!frame || !img || !grid || !bar) return;
  bar.hidden = false;
  syncMultiViewBar();
  layoutMultiView();

  if (mvMode === 'single') {
    grid.hidden = true;
    releaseImages(grid);
    frame.hidden = false;
    const key = MV_VUES[mvSingleView] ? mvSingleView : 'iso';
    const meta = MV_VUES[key];
    const raw = engineViewUrl(key, MV_SINGLE_SIZE);
    if (!raw) return;
    if (token !== mvgSeq) { URL.revokeObjectURL(raw); return; }
    frame.classList.toggle('flip', !!meta.flip);
    maskEngineLabel(raw, key, MV_SINGLE_SIZE).then((url) => {
      if (token !== mvgSeq) { URL.revokeObjectURL(url); return; }
      setImageUrl(img, url, meta.flip);
    });
    const tag = document.getElementById('fb-tag');
    if (tag) {
      tag.style.setProperty('--axis', meta.color);
      tag.innerHTML = `<b>${meta.label}</b><i>${meta.axis}</i>`;
    }
    return;
  }

  // Grille : les images précédentes restent affichées tant que les nouvelles
  // ne sont pas prêtes (pas de clignotement pendant le temps réel).
  frame.hidden = true;
  frame.classList.remove('flip');
  releaseImages(frame);
  grid.hidden = false;
  const cells = new Map([...grid.querySelectorAll('.mv-cell')].map((c) => [c.dataset.view, c]));
  let i = 0;
  const step = async () => {
    if (token !== mvgSeq) return;                       // rendu remplacé
    if (i >= MV_ORDER.length) return;
    const key = MV_ORDER[i++];
    const raw = engineViewUrl(key, MV_TILE_SIZE);
    if (token !== mvgSeq) { if (raw) URL.revokeObjectURL(raw); return; }
    const cell = cells.get(key);
    if (raw && cell) {
      const url = await maskEngineLabel(raw, key, MV_TILE_SIZE);
      if (token !== mvgSeq) { URL.revokeObjectURL(url); return; }
      setCellImage(cell, url, MV_VUES[key].flip);
    }
    requestAnimationFrame(step);                        // laisse peindre l'UI
  };
  step();
}

function buildHelpers(box) {
  if (!helpersGroup) return;
  // Nettoyage du groupe précédent
  while (helpersGroup.children.length) {
    const child = helpersGroup.children.pop();
    child.geometry?.dispose?.();
    if (Array.isArray(child.material)) child.material.forEach((m) => m.dispose());
    else child.material?.dispose?.();
  }

  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z, 0.001);

  // Sol volontairement proche de la couleur de fond : il donne un point d'appui
  // (contacts, ombre portée douce) sans créer de bande grise dans la vue.
  const planeSize = maxDim * 6;
  const plane = new THREE.Mesh(
    new THREE.PlaneGeometry(planeSize, planeSize),
    new THREE.MeshStandardMaterial({
      color: theme?.isDark?.() === false ? 0xf2eff6 : 0x0e1119,
      roughness: 1.0,
      metalness: 0.0,
      side: THREE.DoubleSide,
    })
  );
  plane.rotation.x = -Math.PI / 2;
  plane.position.set(center.x, box.min.y, center.z);
  helpersGroup.add(plane);

  // Grille fine, presque invisible, alignée sur la base du modèle
  const gridDark = theme?.isDark?.() !== false;
  const grid = new THREE.GridHelper(planeSize, 20, gridDark ? 0x2a3150 : 0xc9c3d6, gridDark ? 0x171c2a : 0xd8d2e3);
  grid.userData.gridColors = [0x2a3150, 0x171c2a];
  grid.position.set(center.x, box.min.y + maxDim * 0.0004, center.z);
  grid.material.opacity = 0.7;
  grid.material.transparent = true;
  helpersGroup.add(grid);

  // Repère XYZ discret aux pieds du modèle
  const axes = new THREE.AxesHelper(maxDim * 1.1);
  axes.position.set(box.min.x, box.min.y, box.min.z);
  helpersGroup.add(axes);
}

let lastFrameTime = performance.now();

function animate() {
  requestAnimationFrame(animate);
  const now = performance.now();
  const dt = Math.min((now - lastFrameTime) / 1000, 0.1);
  lastFrameTime = now;
  viewNav?.tick(dt);            // anim de vue en cours, bulles d'orientation, libellé
  if (controls) controls.update();
  if (orbitOn && currentMesh && !is2D()) {
    currentMesh.rotation.y += 0.006;
  }
  if (renderer && !view2D && scene && camera) renderer.render(scene, camera);
  if (!is2D()) gizmo?.frame();
}

function fitCameraToMesh() {
  if (!currentMesh || !camera || !controls) return;
  const box = new THREE.Box3().setFromObject(currentMesh);
  if (box.isEmpty()) {
    showEmptyOverlay();
    camera.position.set(1, 0.8, 1.2);
    controls.target.set(0, 0, 0);
    controls.update();
    return;
  }
  // Cadrage sur la sphère englobante (valable en perspective comme en ortho),
  // direction isométrique type Blender : dessus, légèrement à droite et devant.
  const dir = new THREE.Vector3(0.85, 0.72, 1.15).normalize();
  const center = box.getCenter(new THREE.Vector3());
  const radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 1e-5);
  const tanV = Math.tan(THREE.MathUtils.degToRad((perspCam?.fov ?? 45) / 2));
  const aspect = camera.aspect || (previewWrap.clientWidth || 1) / (previewWrap.clientHeight || 1);
  const dist = Math.max((radius * 1.12) / Math.min(tanV, tanV * aspect), radius * 1.05);

  camera.position.copy(center).addScaledVector(dir, dist);
  camera.near = Math.max(dist / 2000, 0.0001);
  camera.far = Math.max(dist * 100, 10);
  camera.updateProjectionMatrix();
  controls.target.copy(center);
  controls.minDistance = Math.max(dist / 50, 1e-5);
  controls.maxDistance = Math.max(dist * 50, 1);
  controls.update();
  if (camera.isOrthographicCamera) {
    viewNav?.setOrthoHeight(2 * dist * tanV);
    camera.zoom = 1;
    camera.updateProjectionMatrix();
  }
  buildHelpers(box);
  renderer?.render(scene, camera);
}

function onWindowResize() {
  if (!camera) return;
  const width = Math.max(previewWrap.clientWidth, 1);
  const height = Math.max(previewWrap.clientHeight, 1);
  // Les DEUX caméras partagent le même cadrage : le ratio doit suivre pour
  // elles, sinon passer en ortho étirait l'image.
  if (perspCam) { perspCam.aspect = width / height; perspCam.updateProjectionMatrix(); }
  if (orthoCam) {
    const h = Math.max(orthoCam.top - orthoCam.bottom, 1e-6) / 2;
    orthoCam.top = h; orthoCam.bottom = -h;
    orthoCam.left = -h * (width / height); orthoCam.right = h * (width / height);
    orthoCam.updateProjectionMatrix();
  }
  viewNav?.resize(width / height);
  if (is2D()) { layoutMultiView(); return; }
  renderer.setSize(width, height, false);
  renderer.render(scene, camera);
}

// ---------------------------------------------------------------------------
// Exports (utilise réellement le moteur Sculta WASM local)
// ---------------------------------------------------------------------------

const EXPORT_MIME = {
  glb: 'model/gltf-binary',
  stl: 'model/stl',
  step: 'application/step',
  obj: 'model/obj',
  '3mf': 'model/3mf',
  png: 'image/png',
  svg: 'image/svg+xml',
  sculta: 'text/plain',
};

/** Nom de fichier propre à partir du document courant. */
function baseName() {
  return String(docName || 'sans-titre').replace(/\.sculta$/i, '').replace(/[^\w.-]+/g, '_') || 'sans-titre';
}

/** Capture PNG de la VUE 3D courante (caméra, cadrage, éclairage réels). */
function renderViewPng(size = 2048) {
  if (!renderer || !scene || !camera) return null;
  const prevSize = renderer.getSize(new THREE.Vector2());
  const prevRatio = renderer.getPixelRatio();
  const prevAspect = camera.isPerspectiveCamera ? camera.aspect : null;
  try {
    renderer.setPixelRatio(1);
    const w = size;
    const h = Math.round(size * (prevSize.y / Math.max(prevSize.x, 1)));
    renderer.setSize(w, h, false);
    if (camera.isPerspectiveCamera) {
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    } else {
      const halfH = Math.max(camera.top - camera.bottom, 1e-6) / 2;
      camera.top = halfH; camera.bottom = -halfH;
      camera.left = -halfH * (w / h); camera.right = halfH * (w / h);
      camera.updateProjectionMatrix();
    }
    renderer.render(scene, camera);
    const url = renderer.domElement.toDataURL('image/png');
    const bin = atob(url.split(',')[1]);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } finally {
    renderer.setPixelRatio(prevRatio);
    renderer.setSize(prevSize.x, prevSize.y, false);
    if (prevAspect != null) { camera.aspect = prevAspect; }
    else {
      const halfH = Math.max(camera.top - camera.bottom, 1e-6) / 2;
      camera.top = halfH; camera.bottom = -halfH;
      camera.left = -halfH * (prevSize.x / Math.max(prevSize.y, 1)); camera.right = halfH * (prevSize.x / Math.max(prevSize.y, 1));
    }
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
  }
}

/**
 * Exporte la scène. `format` : glb | stl | step | obj | 3mf | svg | png-view |
 * png-quad | sculta (code source seulement).
 */
async function exportFormat(format) {
  const code = codeEditor.value;
  if (format === 'sculta') {
    const name = `${baseName()}.sculta`;
    downloadBlob(code, name, EXPORT_MIME.sculta);
    savedCode = code;
    docDirty(false);
    setStatus('ready', `Enregistré : ${name}`);
    return;
  }
  if (!currentMesh || !session) {
    showError('Aucune scène à exporter : exécutez d\'abord du code.');
    return;
  }
  // Export de la pièce sélectionnée seule : `part-<format>`.
  const partMatch = /^part-(stl|step|glb|obj)$/.exec(format);
  if (partMatch) {
    const partName = inspector?.getSelected();
    if (!partName) { showError('Sélectionnez d’abord une pièce (dans la vue ou l’outliner).'); return; }
    setBusy(true);
    try {
      const ext = partMatch[1];
      const out = session.exportBytes(ext, { part: partName });
      const safe = String(partName).replace(/[^\w.-]+/g, '_');
      const filename = `${baseName()}-${safe}.${ext}`;
      downloadBlob(out, filename, EXPORT_MIME[ext] || 'application/octet-stream');
      setStatus('ready', `Exporté (pièce « ${partName} ») : ${filename}`);
    } catch (err) {
      showError(`Export de la pièce échoué : ${err.message}`);
    } finally {
      setBusy(false);
    }
    return;
  }
  setBusy(true);
  try {
    let out;
    let ext = format;
    let filename;
    if (format === 'png-view') {
      out = renderViewPng(2048);
      if (!out) {
        // Pas de WebGL : le moteur logiciel rend une vue isométrique de la scène.
        out = session.exportViewPngBytes({ view: 'iso', size: 2048, scene: true });
        setStatus('ready', 'WebGL indisponible — vue isométrique générée par le moteur');
      }
      ext = 'png';
      filename = `${baseName()}-vue.png`;
    } else if (format === 'png' || format === 'png-quad') {
      out = session.exportScenePngBytes(1024, 'quad');
      ext = 'png';
      filename = `${baseName()}-studio.png`;
    } else if (format === 'svg') {
      out = session.exportSceneSvg();
      filename = `${baseName()}-plan.svg`;
    } else {
      out = session.exportSceneBytes(ext);
      filename = `${baseName()}.${ext}`;
    }
    downloadBlob(out, filename, EXPORT_MIME[ext] || 'application/octet-stream');
    setStatus('ready', `Exporté : ${filename}`);
  } catch (err) {
    showError(`Export ${format} échoué: ${err.message}`);
  } finally {
    setBusy(false);
  }
}

// ---------------------------------------------------------------------------
// Sauvegarde automatique du brouillon (localStorage)
//
// Le code est gardé en continu : fermer l'onglet ou recharger la page ne perd
// plus le travail. C'est un BROUILLON — le fichier officiel reste `.sculta`.
// ---------------------------------------------------------------------------

const DRAFT_KEY = 'sculta.draft.v1';

// ---------------------------------------------------------------------------
// Maillages importés : persistance (IndexedDB) et embarquement dans .sculta
// ---------------------------------------------------------------------------
//
// Un `load("kart.glb")` ne désigne PAS un chemin : c'est une clé dans les
// « assets » de la session moteur. Si les octets disparaissent (rechargement,
// autre machine, fichier partagé), le code ne s'évalue plus. On garde donc :
//   • une copie des octets dans IndexedDB → le brouillon se rallume seul ;
//   • une copie base64 DANS le fichier .sculta (bloc commentaires spécial
//     `# @asset:nom:base64`) → un document enregistré est auto-suffisant ;
//   • la restauration au chargement d'un fichier / d'un brouillon.
const ASSET_MARK = '# @asset:';
const assetDb = {
  db: null,
  open() {
    if (this.db) return Promise.resolve(this.db);
    if (!('indexedDB' in globalThis)) return Promise.resolve(null);
    return new Promise((resolve) => {
      const req = indexedDB.open('sculta-assets', 1);
      req.onupgradeneeded = () => { try { req.result.createObjectStore('files'); } catch (_) {} };
      req.onsuccess = () => { this.db = req.result; resolve(this.db); };
      req.onerror = () => resolve(null);
    });
  },
  async put(name, bytes) {
    const db = await this.open();
    if (!db) return;
    try {
      await new Promise((resolve) => {
        const tx = db.transaction('files', 'readwrite');
        tx.objectStore('files').put(bytes, name);
        tx.oncomplete = resolve;
        tx.onerror = resolve;
      });
    } catch (_) { /* quota / mode privé : tant pis */ }
  },
  async get(name) {
    const db = await this.open();
    if (!db) return null;
    try {
      return await new Promise((resolve) => {
        const tx = db.transaction('files', 'readonly');
        const req = tx.objectStore('files').get(name);
        req.onsuccess = () => resolve(req.result ? new Uint8Array(req.result) : null);
        req.onerror = () => resolve(null);
      });
    } catch (_) { return null; }
  },
  async getAll() {
    const db = await this.open();
    if (!db) return [];
    try {
      return await new Promise((resolve) => {
        const tx = db.transaction('files', 'readonly');
        const store = tx.objectStore('files');
        const keysReq = store.getAllKeys();
        const valsReq = store.getAll();
        tx.oncomplete = () => resolve((keysReq.result || []).map((k, i) => [String(k), new Uint8Array(valsReq.result[i])]));
        tx.onerror = () => resolve([]);
      });
    } catch (_) { return []; }
  },
};

let autosaveTimer = null;

function autosaveNow(immediate = false) {
  clearTimeout(autosaveTimer);
  const write = () => {
    try {
      if (codeEditor.value.trim()) {
        localStorage.setItem(DRAFT_KEY, JSON.stringify({
          code: codeEditor.value, docName, unit, dialect, t: Date.now(),
        }));
      } else {
        localStorage.removeItem(DRAFT_KEY);
      }
    } catch (_) { /* stockage plein ou indisponible : on n'insiste pas */ }
  };
  if (immediate) write(); else autosaveTimer = setTimeout(write, 500);
}

function readDraft() {
  try { return JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null'); } catch (_) { return null; }
}

/** Noms de fichiers référencés par des `load("…")` dans un code. */
function loadRefsIn(code) {
  return [...new Set([...String(code || '').matchAll(/\bload\s*\(\s*["']([^"']+)["']/g)].map((m) => m[1]))];
}

/**
 * S'assure que chaque maillage référencé par le code est présent dans `assets`
 * (donc dans la session moteur). Ordre : mémoire → fichiers embarqués →
 * IndexedDB. Renvoie les noms restés introuvables (et le signale).
 */
async function ensureAssetsFor(code, embedded = null) {
  const missing = [];
  const sources = [];
  if (embedded && typeof embedded === 'object') {
    for (const [n, b64] of Object.entries(embedded)) sources.push([n, b64ToBytes(b64)]);
  }
  for (const name of loadRefsIn(code)) {
    if (assets.has(name)) continue;
    const emb = sources.find(([n]) => n === name);
    if (emb) { assets.set(name, emb[1]); continue; }
    const stored = await assetDb.get(name);
    if (stored) { assets.set(name, stored); continue; }
    missing.push(name);
  }
  if (missing.length) {
    console.warn('Maillages introuvables :', missing);
  }
  return missing;
}

function bytesToB64(bytes) {
  let out = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(out);
}

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Encode les maillages utilisés par un code dans un bloc commentaire. */
function embedAssetsBlock(code) {
  const names = loadRefsIn(code).filter((n) => assets.has(n));
  if (!names.length) return code;
  const lines = names.map((n) => `${ASSET_MARK}${n}:${bytesToB64(assets.get(n))}`);
  return `${code.replace(/\s+$/, '')}\n\n${lines.join('\n')}\n`;
}

/** Extrait (et retire) les blocs `# @asset:` d'un code .sculta. */
function extractEmbeddedAssets(text) {
  const embedded = {};
  const kept = [];
  for (const line of String(text || '').split('\n')) {
    if (line.startsWith(ASSET_MARK)) {
      const rest = line.slice(ASSET_MARK.length);
      const i = rest.indexOf(':');
      if (i > 0) { embedded[rest.slice(0, i)] = rest.slice(i + 1).trim(); continue; }
    }
    kept.push(line);
  }
  return { code: kept.join('\n').replace(/\s+$/, '') + '\n', embedded };
}

function restoreDraft() {
  const d = readDraft();
  if (!d || typeof d.code !== 'string' || !d.code.trim()) return false;
  setEditorCode(d.code);
  if (d.docName) docName = d.docName;
  if (d.unit && unitSelect && [...unitSelect.options].some((o) => o.value === d.unit)) {
    unit = d.unit; unitSelect.value = d.unit;
  }
  if (d.dialect && dialectSelect) { dialect = d.dialect; dialectSelect.value = d.dialect; }
  appliedCode = d.code;
  history?.reset();
  markDirty();
  return true;
}

// ---------------------------------------------------------------------------
// Fichiers : Ouvrir / Enregistrer (.sculta), importer un maillage, glisser-déposer
// ---------------------------------------------------------------------------

function docDirty(dirty) {
  if (!brandFile) return;
  const mark = dirty ? ' •' : '';
  brandFile.textContent = `${docName}${mark} · ${dialect === 'pipe' ? 'Sculta-Pipe' : 'Sculta-DSL'} · WASM`;
  document.title = `${dirty ? '• ' : ''}${docName} — Sculta Studio`;
}

/** Marque le document modifié si le code diffère du dernier état enregistré. */
function markDirty() {
  docDirty(codeEditor.value !== savedCode);
}

/** Charge du code dans l'éditeur, réinitialise l'historique, exécute. */
/** Devine le dialecte d'un code ; renvoie null si aucune certitude. */
function detectDialect(code) {
  const lines = String(code || '').split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  if (!lines.length) return null;
  if (lines.some((l) => /^[A-Za-z_]\w*\s*=(?!=)/.test(l))) return 'pipe';
  if (lines.some((l) => /^(new|mov|rot|scl|bev|sub|add|int|shl|ext|ins|subdiv|z0|mir|del|ckpt|rb|undo)(\s|$)/.test(l))) return 'compact';
  return null;
}

async function loadCodeDocument(code, name, embedded = null) {
  docName = name || 'sans-titre';
  setEditorCode(code);
  appliedCode = '';
  dropRenderSession();
  history?.reset();
  if (inspector) inspector.setSource(code, { keepHistory: false });
  // Le dialecte se déduit du contenu (dans les deux sens) : une affectation
  // « nom = … » ⇒ Sculta-Pipe ; sinon une instruction du DSL compact
  // (« new a box 10 10 10 », « mov a 5 0 0 ») ⇒ compact.
  const detected = detectDialect(code);
  if (detected && dialectSelect) { dialect = detected; dialectSelect.value = detected; }
  savedCode = code;
  docDirty(false);
  if (code.trim()) {
    const missing = await ensureAssetsFor(code, embedded);
    await runCode();
    if (missing.length) {
      setStatus('error', `Maillage introuvable : ${missing.join(', ')} — réimportez-le`);
    }
  } else { refreshOutliner(); setStatus('ready', `Fichier ouvert : ${docName}`); }
}

async function openScultaFile(file) {
  if (!file) return;
  try {
    const raw = await file.text();
    const { code, embedded } = extractEmbeddedAssets(raw);
    await loadCodeDocument(code, file.name, embedded);
    if (!loadRefsIn(code).some((n) => !assets.has(n))) {
      setStatus('ready', `Ouvert : ${file.name}`);
    }
  } catch (err) {
    showError(`Ouverture impossible : ${err.message}`);
  }
}

async function saveScultaFile() {
  if (docName === 'sans-titre' && codeEditor.value.trim()) {
    const answer = await promptInline('Nom du fichier', 'ma-piece', 'Enregistrer');
    if (answer === null) return;
    docName = `${answer.replace(/\.sculta$/i, '').replace(/[^\w.-]+/g, '_') || 'sans-titre'}.sculta`;
  }
  const name = `${baseName()}.sculta`;
  const payload = embedAssetsBlock(codeEditor.value);
  downloadBlob(payload, name, EXPORT_MIME.sculta);
  savedCode = codeEditor.value;
  docDirty(false);
  setStatus('ready', `Enregistré : ${name}`);
}

/** Petite boîte de dialogue non bloquante (nom de fichier…). */
function promptInline(title, initial, okLabel = 'OK') {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'modal';
    dlg.innerHTML = `<div class="modal-backdrop"></div>
      <form class="modal-panel prompt-panel" method="dialog">
        <div class="modal-header"><h3></h3></div>
        <div class="modal-content"><label class="prompt-label">
          <span class="prompt-caption"></span>
          <input type="text" class="prompt-input" spellcheck="false" /></label></div>
        <div class="modal-footer">
          <button type="submit" class="btn btn-primary" value="ok"></button>
          <button type="button" class="btn" data-cancel>Annuler</button>
        </div>
      </form>`;
    dlg.querySelector('h3').textContent = title;
    dlg.querySelector('.prompt-caption').textContent = `${title} :`;
    const input = dlg.querySelector('.prompt-input');
    input.value = initial || '';
    dlg.querySelector('button[value="ok"]').textContent = okLabel;
    let done = false;
    const finish = (v) => { if (done) return; done = true; dlg.close(); dlg.remove(); resolve(v); };
    dlg.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); finish(input.value.trim() || initial); });
    dlg.querySelector('[data-cancel]').addEventListener('click', () => finish(null));
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); finish(null); });
    document.body.appendChild(dlg);
    dlg.showModal();
    input.focus(); input.select();
  });
}

/** Importe GLB / OBJ / STL dans les assets du moteur et ajoute la ligne `load`. */
async function importMeshFile(file) {
  if (!file || !engine) return;
  setBusy(true);
  try {
    const name = file.name.replace(/[^\w.-]+/g, '_');
    const bytes = new Uint8Array(await file.arrayBuffer());
    assets.set(name, bytes);
    assetDb.put(name, bytes);             // persiste pour brouillon / rechargement
    if (session) session.insertAsset(name, bytes);
    // Nouvelle pièce : identifiant unique + ligne `load("nom")`.
    const partName = uniqueName(codeEditor.value, name.replace(/\.[^.]+$/, ''));
    // Pas de `mat(...)` ici : il écraserait les matériaux d'origine du maillage
    // (42 couleurs sur le kart) par une teinte unique. Le maillage garde ses
    // couleurs ; on peut toujours ajouter un `mat(...)` à la main ensuite.
    const line = `${partName} = load("${name}")`;
    const code = codeEditor.value.trim() ? `${codeEditor.value.replace(/\s+$/, '')}\n\n${line}\n` : `${line}\n`;
    setEditorCode(code);
    await runCode();
    inspector?.selectPart(partName, { highlightOnly: true, fromMenu: true });
    setStatus('ready', `Maillage importé : ${name} → pièce « ${partName} »`);
  } catch (err) {
    showError(`Import impossible : ${err.message}`);
  } finally {
    setBusy(false);
  }
}

// ---------------------------------------------------------------------------
// Contrôle (lint d'assemblage)
// ---------------------------------------------------------------------------

/** Analyse la scène dans la session courante et rafraîchit le panneau. */
async function runLintOnce() {
  if (!session || !currentMesh) return null;
  try {
    const report = session.lint();
    if (outputSummary && lintView && !lintView.hidden) {
      outputSummary.textContent = report.clean
        ? 'Assemblage cohérent'
        : `${report.findings.length} avis · ${report.contacts.length} contact(s)`;
    }
    return report;
  } catch (err) {
    console.warn('Lint indisponible :', err.message);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

async function resetSession() {
  if (!engine) return;
  if (!confirm('Réinitialiser la session ? Tout le code et l’historique seront perdus.')) return;
  setBusy(true);
  try {
    if (session) session.free();
    session = engine.createSession();
    session.setUnit(unit);
    // Session neuve : les maillages importés doivent y être réenregistrés.
    for (const [name, bytes] of assets) { try { session.insertAsset(name, bytes); } catch (_) {} }
    setEditorCode('');
    if (outputJson) outputJson.textContent = '{} — session réinitialisée';
    // La sélection ne doit pas survivre à la disparition du modèle.
    inspector?.deselect();
    clearPreviewMesh();
    showEmptyOverlay();
    if (helpersGroup) buildHelpers(new THREE.Box3(new THREE.Vector3(-1, 0, -1), new THREE.Vector3(1, 1, 1)));
    if (statusRev) statusRev.textContent = 'Révision: —';
    if (statusElapsed) statusElapsed.textContent = 'Temps: — ms';
    docName = 'sans-titre';
    savedCode = '';
    docDirty(false);
    history?.reset();
    updateHistoryButtons();
    refreshOutliner();
    lastObsParts = [];
    lintPanel?.invalidate();
    setStatus('ready', 'Session réinitialisée');
  } catch (err) {
    showError(`Reset échoué: ${err.message}`);
  } finally {
    setBusy(false);
  }
}

// ---------------------------------------------------------------------------
// Galerie d'exemples
// ---------------------------------------------------------------------------

function renderExamples() {
  exampleGrid.innerHTML = '';
  EXAMPLES.forEach((ex) => {
    const btn = document.createElement('button');
    btn.className = 'btn-example';
    btn.type = 'button';
    btn.innerHTML = `
      <span class="ex-title">${ex.title}</span>
      <span class="ex-desc">${ex.desc}</span>
    `;
    btn.title = 'Insérer cet exemple dans l’éditeur';
    btn.addEventListener('click', () => {
      setEditorCode(ex.code);
      codeEditor.focus();
      updateSelectionHint();
      docDirty(true);
    });
    exampleGrid.appendChild(btn);
  });
}

function updateSelectionHint() {
  const hint = $('editor-hint');
  if (hint) {
    hint.innerHTML = 'Les dimensions sont exprimées dans l’unité sélectionnée (<kbd>' + unit + '</kbd>). <kbd>Ctrl</kbd>+<kbd>Entrée</kbd> pour exécuter.';
  }
}

// ---------------------------------------------------------------------------
// Modale spécification
// ---------------------------------------------------------------------------

async function openSpecModal() {
  await refreshSpec();
  modalSpec.showModal();
}

async function loadSpecTopics() {
  if (!engine) return;
  try {
    const topics = ['deform', 'curves', 'uv', 'remesh', 'scene'];
    const grid = $('topic-grid');
    grid.innerHTML = '';
    topics.forEach((topic) => {
      const btn = document.createElement('button');
      btn.className = 'btn-topic';
      btn.type = 'button';
      btn.textContent = topic;
      btn.addEventListener('click', async () => {
        try {
          const spec = engine.specTopic(topic);
          specText.textContent = `### ${topic}\n\n${spec}`;
          modalTopic.close();
          modalSpec.showModal();
        } catch (err) {
          specText.textContent = `// Thème '${topic}' non disponible: ${err.message}`;
        }
      });
      grid.appendChild(btn);
    });
  } catch (err) {
    $('topic-grid').innerHTML = `<p style="color:var(--danger)">Impossible de charger les thèmes: ${err.message}</p>`;
  }
}

// ---------------------------------------------------------------------------
// Liaison des événements
// ---------------------------------------------------------------------------

// Active/désactive les actions qui exigent une scène existante.
function captureOriginalTitles() {
  const sceneBtns = [btnExport, btnFit, btnOrbit, btnWireframe];
  for (const b of sceneBtns) {
    if (b && b.title && !ORIGINAL_TITLES.has(b)) ORIGINAL_TITLES.set(b, b.title);
  }
  exportMenu?.querySelectorAll('.dropdown-item[data-export]').forEach((b) => {
    if (!b.dataset.origTitle) b.dataset.origTitle = b.title || '';
  });
}

function updateActionStates() {
  const hasScene = !!currentMesh;
  const hint = 'Exécutez du code pour activer cette action';
  for (const btn of [btnExport, btnFit]) {
    if (!btn) continue;
    btn.disabled = !hasScene;
    btn.setAttribute('aria-disabled', String(!hasScene));
    btn.title = hasScene ? (ORIGINAL_TITLES.get(btn) || btn.title) : hint;
  }
  for (const btn of [btnOrbit, btnWireframe]) {
    if (!btn) continue;
    btn.disabled = !hasScene;
    btn.title = hasScene ? (ORIGINAL_TITLES.get(btn) || btn.title) : hint;
  }
  // Le menu d'export ne doit jamais s'ouvrir sans modèle.
  if (!hasScene && exportMenu && !exportMenu.hidden) closeExportMenu();
}

// ---------------------------------------------------------------------------
// Menus, aide, raccourcis
// ---------------------------------------------------------------------------

function closeExportMenu() {
  if (exportMenu) exportMenu.hidden = true;
  btnExport?.setAttribute('aria-expanded', 'false');
}

function toggleExportMenu() {
  if (!exportMenu) return;
  const open = exportMenu.hidden;
  if (open && !currentMesh) { showError('Exécutez d’abord du code : rien à exporter.'); return; }
  exportMenu.hidden = !open;
  btnExport?.setAttribute('aria-expanded', String(open));
  if (open) {
    // Ancré sous le bouton, sans jamais déborder par la droite de la fenêtre.
    const r = btnExport.getBoundingClientRect();
    const w = exportMenu.offsetWidth || 262;
    const left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8));
    exportMenu.style.left = `${left}px`;
    exportMenu.style.top = `${r.bottom + 6}px`;
    const off = (e) => {
      if (exportMenu.contains(e.target) || btnExport?.contains(e.target)) return;
      closeExportMenu();
      document.removeEventListener('pointerdown', off, true);
    };
    setTimeout(() => document.addEventListener('pointerdown', off, true), 0);
  }
}

const HELP_GROUPS = [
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

function buildHelp() {
  const grid = $('help-grid');
  if (!grid) return;
  grid.innerHTML = '';
  for (const [title, rows] of HELP_GROUPS) {
    const g = document.createElement('div');
    g.className = 'help-group';
    const h = document.createElement('h4');
    h.textContent = title;
    g.appendChild(h);
    for (const [keys, what] of rows) {
      const r = document.createElement('div');
      r.className = 'help-row';
      const k = document.createElement('kbd');
      k.textContent = keys;
      const w = document.createElement('span');
      w.textContent = what;
      r.append(w, k);
      g.appendChild(r);
    }
    grid.appendChild(g);
  }
}

function openHelpModal() {
  const dlg = $('modal-help');
  if (!dlg) return;
  buildHelp();
  dlg.showModal();
}

function closeHelpModal() { $('modal-help')?.close(); }

/** Copie un lien partageable (code du modèle encodé dans l'URL) dans le presse-papiers. */
async function shareCurrentModel() {
  try {
    const url = await buildShareUrl(codeEditor.value);
    await navigator.clipboard.writeText(url);
    if (url.length > SHARE_WARN_LEN) {
      setStatus('info', `Lien copié (${url.length} car.) — très long : certains messagers le couperont`);
    } else {
      setStatus('ready', `Lien partageable copié (${url.length} car.)`);
    }
    return url;
  } catch (err) {
    showError(`Lien impossible : ${err.message}`);
    return null;
  }
}

/** Démo 1 clic : charge le modèle Renault 4L taxi livré avec l'app. */
async function loadDemoModel() {
  if (!engine) { setStatus('info', 'Le moteur n’est pas encore prêt.'); return; }
  setBusy(true);
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}renault4l-taxi.sculta`);
    if (!res.ok) throw new Error(`fichier introuvable (${res.status})`);
    const code = await res.text();
    await loadCodeDocument(code, 'renault4l-taxi.sculta');
    setStatus('ready', 'Démo chargée : Renault 4L taxi');
  } catch (err) {
    showError(`Démo indisponible : ${err.message}`);
  } finally {
    setBusy(false);
  }
}

/**
 * Catalogue de la palette de commandes (Ctrl+K). On le reconstruit à chaque
 * ouverture : les pièces et l'état de sélection sont donc toujours à jour.
 */
function buildPaletteCommands() {
  const cmds = [];
  const add = (group, icon, label, run, hint = '', keywords = '') => cmds.push({ group, icon, label, run, hint, keywords });
  const selected = inspector?.getSelected?.() || null;

  add('Exécution', '▶', 'Exécuter le code', () => runCode(), 'Ctrl+Entrée', 'run execute evaluer');
  add('Exécution', '✧', 'Analyser l’assemblage (contrôle)', () => { setConsoleTab('lint'); lintPanel?.refresh(true); }, 'lint');
  add('Fichier', '⌂', 'Ouvrir un fichier .sculta…', () => fileOpen?.click(), 'Ctrl+O', 'open charger');
  add('Fichier', '⤓', 'Enregistrer (.sculta)', () => saveScultaFile(), 'Ctrl+S', 'save');
  add('Fichier', '⧉', 'Copier un lien partageable du modèle', () => shareCurrentModel(), 'share url lien', 'partager partage share url link lien');
  add('Fichier', '⇪', 'Importer un maillage (GLB/OBJ/STL)…', () => $('file-import')?.click(), 'load import');
  add('Fichier', '⌫', 'Vider l’éditeur', () => { setEditorCode(''); codeEditor.focus(); docDirty(true); }, 'clear');
  add('Fichier', '◈', 'Charger la démo : Renault 4L taxi', () => loadDemoModel(), 'demo exemple renault 4l', 'demo renault vehicule');
  add('Fichier', '⊗', 'Réinitialiser la session', () => resetSession(), 'reset');
  add('Édition', '↩', 'Annuler', () => undo(), 'Ctrl+Z', 'undo');
  add('Édition', '↪', 'Rétablir', () => redo(), 'Ctrl+Y', 'redo');
  add('Édition', '⧉', 'Copier la sortie', () => $('btn-copy-output')?.click(), 'clipboard');
  add('Vues', '⊞', 'Basculer 3D temps réel ⇄ planche 2D', () => toggleView2D(), 'Maj+4', '2d 3d multivues');
  add('Vues', '◈', 'Perspective ⇄ orthographique', () => (is2D() ? toggleMultiViewMode() : viewNav?.toggleProjection()), '5', 'ortho persp');
  add('Vues', '⤢', 'Ajuster tout le modèle', () => fitCameraToMesh(), 'Origine');
  if (selected) add('Vues', '⌕', `Cadrer « ${selected} »`, () => frameSelection(), 'point', 'frame focus');
  add('Vues', '↻', 'Rotation automatique', () => btnOrbit?.click(), 'orbit');
  add('Vues', '⋔', 'Fil de fer', () => btnWireframe?.click(), 'wireframe');
  add('Vues', '☀', 'Panneau d’éclairage', () => lightPanel?.toggle?.(), 'light lumiere');
  add('Vues', '☀', `Thème : ${theme?.label || 'auto'} (changer)`, () => { const m = theme.cycle(); setStatus('ready', `Thème : ${theme.label}`); }, 'dark light clair sombre');

  // Pièces : sélection, cadrage, visibilité, isolation
  for (const name of scenePartNames()) {
    add('Pièces', '◈', `Sélectionner « ${name} »`, () => inspector.selectPart(name, { highlightOnly: true }));
    add('Pièces', '◎', `Cadrer « ${name} »`, () => { inspector.selectPart(name, { highlightOnly: true }); frameSelection(); });
    add('Pièces', '◉', `${visibility.isHidden(name) ? 'Afficher' : 'Masquer'} « ${name} »`, () => togglePartVisibility(name), 'hide show visibilite');
    add('Pièces', '◎', `Isoler « ${name} »`, () => isolatePart(name), 'solo');
  }
  if (visibility.count) add('Pièces', '◉', 'Tout afficher (Maj+H)', () => { visibility.showAll(); setStatus('ready', 'Toutes les pièces sont affichées'); });

  // Exports de la scène
  for (const [fmt, label] of [['glb', 'GLB'], ['stl', 'STL'], ['step', 'STEP'], ['obj', 'OBJ'], ['3mf', '3MF'], ['svg', 'Plan SVG'], ['png-quad', 'PNG studio (4 vues)'], ['png-view', 'PNG vue courante']]) {
    add('Exporter', '⤓', `Exporter la scène — ${label}`, () => exportFormat(fmt), fmt, 'export download');
  }
  if (selected) {
    for (const [fmt, label] of [['stl', 'STL'], ['step', 'STEP'], ['glb', 'GLB'], ['obj', 'OBJ']]) {
      add('Exporter', '⤓', `Exporter « ${selected} » — ${label}`, () => exportFormat(`part-${fmt}`), fmt, 'piece partie part');
    }
  }

  // Exemples
  for (const ex of EXAMPLES) {
    add('Exemples', '✦', `Insérer l’exemple « ${ex.title} »`, () => insertExample(ex), ex.desc, 'exemple');
  }

  add('Aide', '?', 'Aide et raccourcis clavier', () => openHelpModal(), '?', 'help raccourci');
  add('Aide', '▤', 'Référence du langage (Spéc)', () => btnSpec?.click(), 'spec langage');
  return cmds;
}

/** Charge un exemple dans l'éditeur (comme la grille d'exemples) puis l'exécute. */
function insertExample(ex) {
  setEditorCode(ex.code);
  codeEditor.focus();
  docDirty(true);
  if (engine) runCode();
}

function initPalette() {
  palette = createCommandPalette({
    getCommands: () => buildPaletteCommands(),
  });
}

/** Toutes les commandes clavier de l'application, sauf pendant une saisie. */
function bindShortcuts() {
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented) return;
    const t = e.target;
    const tag = t?.tagName || '';
    const inField = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t?.isContentEditable;
    const mod = e.ctrlKey || e.metaKey;
    const openDialog = document.querySelector('dialog[open]');
    if (e.key === 'Escape' && exportMenu && !exportMenu.hidden) { closeExportMenu(); return; }

    // --- modificateur Ctrl/Cmd (agit aussi dans les champs si c'est global)
    if (mod && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === 'enter') { e.preventDefault(); runCode(); return; }
      if (k === 'k') { e.preventDefault(); palette?.toggle(inField && t?.value?.trim() ? t.value.trim() : ''); return; }
      if (k === 's') { e.preventDefault(); saveScultaFile(); return; }
      if (k === 'o') { e.preventDefault(); fileOpen?.click(); return; }
      if (openDialog) return;
      if (k === 'z' && !inField) { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
      if (k === 'y' && !inField) { e.preventDefault(); redo(); return; }
      return;
    }
    if (openDialog || inField) return;

    // --- sans modificateur
    const isDot = e.code === 'Period' || e.code === 'NumpadDecimal' || e.key === '.';
    const isComma = e.code === 'Comma' || e.key === ',';
    if (isDot && !e.shiftKey) { e.preventDefault(); frameSelection(); return; }
    if (isComma) { e.preventDefault(); fitCameraToMesh(); return; }
    if (e.key === '?') { e.preventDefault(); openHelpModal(); return; }
    if (e.key === 'F2') { e.preventDefault(); startRenameSelected(); return; }
    if (e.key.toLowerCase() === 'd' && e.shiftKey) { e.preventDefault(); sceneUI?.duplicateSelected(); return; }
    if (e.key.toLowerCase() === 'h' && !e.altKey) {
      e.preventDefault();
      if (e.shiftKey) { visibility.showAll(); setStatus('ready', 'Toutes les pièces sont affichées'); }
      else toggleSelectedVisibility();
      return;
    }
    if (e.key === '/' && !e.shiftKey) { e.preventDefault(); isolatePart(); return; }
    if ((e.code === 'Digit4' || e.code === 'Numpad4') && e.shiftKey) { e.preventDefault(); toggleView2D(); return; }
    if (e.key === 'Tab') {
      // Tab bascule le mode de transformation comme dans Blender ? Non :
      // Tab garde son rôle d'accessibilité ; on ne l'intercepte pas.
      return;
    }
  });
}

/** Renommage au clavier (F2) : réutilise le champ du panneau Inspecteur. */
function startRenameSelected() {
  const name = inspector?.getSelected();
  if (!name) return;
  const title = $('inspector-name');
  title?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
}

function bindEvents() {
  initPalette();
  btnRun.addEventListener('click', runCode);
  codeEditor.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.key === 'Enter') {
      e.preventDefault();
      runCode();
    }
  });
  codeEditor.addEventListener('input', () => { docDirty(true); autosaveNow(); });

  btnClear.addEventListener('click', () => {
    setEditorCode('');
    codeEditor.focus();
    docDirty(true);
  });

  // --- Fichier
  btnOpen?.addEventListener('click', () => fileOpen?.click());
  btnSave?.addEventListener('click', saveScultaFile);
  $('btn-share')?.addEventListener('click', shareCurrentModel);
  fileOpen?.addEventListener('change', async () => {
    const f = fileOpen.files?.[0];
    fileOpen.value = '';
    if (f) await openScultaFile(f);
  });
  fileImport?.addEventListener('change', async () => {
    const f = fileImport.files?.[0];
    fileImport.value = '';
    if (f) await importMeshFile(f);
  });

  // --- Menu Exporter
  btnExport?.addEventListener('click', (e) => { e.stopPropagation(); toggleExportMenu(); });
  exportMenu?.addEventListener('click', async (e) => {
    const item = e.target.closest('.dropdown-item');
    if (!item) return;
    closeExportMenu();
    if (item.dataset.import) { fileImport?.click(); return; }
    const fmt = item.dataset.export;
    if (fmt) await exportFormat(fmt);
  });

  // --- Historique
  btnUndo.addEventListener('click', undo);
  btnRedo?.addEventListener('click', redo);
  btnReset.addEventListener('click', resetSession);

  // --- Dialecte
  dialectSelect?.addEventListener('change', () => {
    dialect = dialectSelect.value === 'compact' ? 'compact' : 'pipe';
    docDirty(true);
    setStatus('ready', `Langage : ${dialect === 'compact' ? 'Sculta-DSL (compact)' : 'Sculta-Pipe'}`);
    if (codeEditor.value.trim()) runCode();
  });

  // --- Unité
  unitSelect.addEventListener('change', (e) => {
    unit = e.target.value;
    if (codeEditor.value.trim()) {
      applyLiveEdit(codeEditor.value, { keepCamera: true, remember: false })
        .then((obs) => { if (obs) showOutput(buildObservationText(obs, unit)); })
        .catch(() => {});
    } else if (session) {
      try { session.setUnit(unit); } catch (_) {}
    }
    updateSelectionHint();
    setStatus('ready', `Unité du modèle : ${unit}`);
  });

  // --- Vue : bascule 3D ⇄ 2D
  $('btn-view-3d')?.addEventListener('click', () => setView2D(false));
  $('btn-view-2d')?.addEventListener('click', () => setView2D(true));

  btnOrbit.addEventListener('click', () => {
    orbitOn = !orbitOn;
    btnOrbit.classList.toggle('active', orbitOn);
  });
  btnWireframe.addEventListener('click', () => {
    wireframeOn = !wireframeOn;
    btnWireframe.classList.toggle('active', wireframeOn);
    if (currentMesh) {
      currentMesh.traverse((child) => {
        if (child.isMesh && child.material) child.material.wireframe = wireframeOn;
      });
    }
  });
  btnFit.addEventListener('click', fitCameraToMesh);

  // --- Éclairage
  const btnLight = $('btn-light');
  btnLight?.addEventListener('click', () => lightPanel.toggle());
  $('light-panel')?.addEventListener('pointerdown', (e) => e.stopPropagation());

  // --- Console : onglets Sortie / Contrôle
  tabOut?.addEventListener('click', () => setConsoleTab('out'));
  tabLint?.addEventListener('click', () => setConsoleTab('lint'));
  btnRunLint?.addEventListener('click', () => {
    setConsoleTab('lint');
    lintPanel?.refresh(true);
  });
  btnCopyOutput?.addEventListener('click', async () => {
    const text = lintView && !lintView.hidden ? lintView.innerText : outputJson?.textContent || '';
    try {
      await navigator.clipboard.writeText(text);
      setStatus('ready', 'Sortie copiée dans le presse-papiers');
    } catch (_) {
      setStatus('error', 'Copie impossible (presse-papiers refusé)');
    }
  });

  // --- Redimensionnement, ResizeObserver
  window.addEventListener('resize', () => { onWindowResize(); resizers?.syncForViewport(); });
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => onWindowResize()).observe(previewWrap);
  }

  // --- Modales
  btnSpec.addEventListener('click', openSpecModal);
  $('btn-close-spec').addEventListener('click', () => modalSpec.close());
  $('btn-spec-close').addEventListener('click', () => modalSpec.close());
  $('modal-spec-backdrop').addEventListener('click', () => modalSpec.close());
  $('spec-dialect').addEventListener('change', refreshSpec);
  $('btn-spec-refresh').addEventListener('click', refreshSpec);
  $('btn-spec-insert')?.addEventListener('click', () => {
    // Insère le texte de spécification affiché (ou la signature d'une
    // primitive) en commentaire à la fin de l'éditeur : le bouton promettait
    // « Insérer un exemple » mais ne faisait rien.
    const sample = 'exemple = box(30, 30, 30, z0=0)\n  | mat("exemple_mat", color=(0.55, 0.68, 0.85), roughness=0.4)';
    const cur = codeEditor.value.replace(/\s+$/, '');
    setEditorCode(cur ? `${cur}\n\n${sample}\n` : `${sample}\n`);
    codeEditor.focus();
    docDirty(true);
    modalSpec.close();
    setStatus('ready', 'Exemple inséré dans l’éditeur');
  });
  $('btn-spec-topic').addEventListener('click', () => {
    loadSpecTopics();
    modalTopic.showModal();
  });
  $('btn-close-topic').addEventListener('click', () => modalTopic.close());
  $('modal-topic-backdrop').addEventListener('click', () => modalTopic.close());

  // --- Aide
  $('btn-help')?.addEventListener('click', openHelpModal);
  $('btn-close-help')?.addEventListener('click', closeHelpModal);
  $('btn-help-close')?.addEventListener('click', closeHelpModal);
  $('modal-help-backdrop')?.addEventListener('click', closeHelpModal);

  // --- Glisser-déposer de fichiers
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    dragDepth++;
    if (dropVeil) dropVeil.hidden = false;
  });
  window.addEventListener('dragleave', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0 && dropVeil) dropVeil.hidden = true;
  });
  window.addEventListener('dragover', (e) => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
  window.addEventListener('drop', async (e) => {
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    dragDepth = 0;
    if (dropVeil) dropVeil.hidden = true;
    const file = e.dataTransfer.files[0];
    const lower = file.name.toLowerCase();
    if (lower.endsWith('.sculta') || lower.endsWith('.txt')) await openScultaFile(file);
    else if (/\.(glb|obj|stl)$/.test(lower)) await importMeshFile(file);
    else setStatus('error', `Format non reconnu : ${file.name} (.sculta, .glb, .obj, .stl)`);
  });

  bindShortcuts();
}

// ---------------------------------------------------------------------------
// Point d'entrée
// ---------------------------------------------------------------------------

async function main() {
  // Historique global (un seul pour tout : réglages, gizmo, structure, code).
  // Créé EN PREMIER : la toute première exécution doit déjà être annulable.
  history = createHistory({
    limit: 80,
    burstMs: 700,
    getCurrent: () => ({ code: appliedCode, view: captureView() }),
    onChange: () => updateHistoryButtons(),
  });
  // L'éclairage est créé AVANT la scène : initThree() lui demande de
  // s'y brancher. Ses réglages sont mémorisés et appliqués dès le départ.
  lightRig = createLightRig({
    getRenderer: () => renderer,
    getCamera: () => camera,
    // Tous les matériaux du modèle current : c'est là que se joue le reflet.
    forEachMaterial: (fn) => {
      currentMesh?.traverse((o) => {
        if (!o.isMesh || !o.material) return;
        if (Array.isArray(o.material)) o.material.forEach(fn);
        else fn(o.material);
      });
    },
    status: (kind, text) => setStatus(kind === 'error' ? 'error' : 'ready', text),
  });
  // initThree() est déjà blindée côté WebGL ; on encadre tout de même l'appel
  // pour qu'une erreur inattendue de la scène 3D (extension, pilote exotique)
  // ne laisse JAMAIS l'interface sans écouteurs — c'est ce qui donnait
  // « aucun bouton ne marche ».
  try {
    initThree();
  } catch (err) {
    console.warn('Initialisation 3D impossible :', err?.message || err);
    renderer = null;
    webglOk = false;
    webglFailure = webglFailure || err;
    try { showWebGLFallback(); } catch (_) { /* l'interface reste utilisable */ }
  }
  inspector = createInspector({
    getScene: () => scene,
    getCamera: () => camera,
    getRenderer: () => renderer,
    getControls: () => controls,
    getMesh: () => currentMesh,
    codeEditor,
    getUnit: () => unit,
    onApply: (code, opts) => applyLiveEdit(code, opts),
    onUndo: () => undo(),
    getSession: () => session,
  });

  sceneUI = createSceneUI({
    codeEditor,
    getSelected: () => inspector.getSelected(),
    selectPart: (name, opts) => (name ? inspector.selectPart(name, opts) : inspector.deselect()),
    getMesh: () => currentMesh,
    onApply: (code, opts) => applyLiveEdit(code, opts),
    onStructureChange: () => inspector.refresh(),
    status: (kind, text) => setStatus(kind === 'error' ? 'error' : 'ready', text),
  });

  // Hooks Three.js (scene-ui ne connaît pas Three.js)
  //
  // La scène est en MÈTRES, le code dans l'unité du modèle : convertir en mm
  // « en dur » créait des pièces dix fois trop grosses et dix fois trop loin
  // dès que le modèle était en centimètres. Une seule échelle, lue du code.
  const inModelUnits = (v) => Math.round(v * unitsPerMeter(unitFromCode(codeEditor.value, unit)));
  sceneUI.setViewCenter(() => {
    const t = controls?.target;
    if (!t) return [0, 0, 0];
    return [inModelUnits(t.x), inModelUnits(t.y), inModelUnits(t.z)];
  });
  sceneUI.setListParts(() => inspector.getParts().map((p) => p.name));
  sceneUI.setNodeSize((name) => {
    const box = new THREE.Box3();
    for (const c of meshNodesOf(name)) box.expandByObject(c);
    if (box.isEmpty()) return { x: 100, y: 100, z: 100 };
    const s = box.getSize(new THREE.Vector3());
    return { x: inModelUnits(s.x), y: inModelUnits(s.y), z: inModelUnits(s.z) };
  });
  sceneUI.setModelDim(() => {
    if (!currentMesh) return 600;
    const s = new THREE.Box3().setFromObject(currentMesh).getSize(new THREE.Vector3());
    return inModelUnits(Math.max(s.x, s.y, s.z));
  });

  sceneUI.setFocusPart((name) => inspector.focusPart(name));

  // --- Navigation « à la Blender » : vues alignées, ortho, gizmo d'orientation
  let navControls = controls;   // OrbitControls, rattaché à la caméra ACTIVE
  viewNav = createViewNav({
    wrap: previewWrap,
    controls: navControls,
    persp: perspCam,
    ortho: orthoCam,
    getCamera: () => camera,
    setCamera: (next) => {
      camera = next;
      navControls.object = next;   // OrbitControls suit la caméra active
    },
    onFrameSelected: () => frameSelection(),
    onFrameAll: () => fitCameraToMesh(),
    // Mode sans WebGL : la vue statique suit les touches 1/3/7 et la bascule 5.
    // En 2D (WebGL absent ou bascule manuelle) : 1/3/7 = une vue en grand,
    // 5 = grille ⇄ vue unique ; en 3D, 5 garde Persp ⇄ Ortho.
    onKey5: () => {
      if (is2D()) toggleMultiViewMode(); else viewNav?.toggleProjection();
    },
    onViewChange: (name) => {
      if (!is2D()) return;
      if (MV_VUES[name]) { mvMode = 'single'; mvSingleView = name; syncMultiViewBar(); }
      renderFallbackPreview();
    },
    status: (kind, text) => setStatus(kind === 'error' ? 'error' : 'ready', text),
  });

  // --- Interface de la colonne droite : Scène (outliner), Réglages, Console
  outliner = createOutliner({
    listEl: outlinerList,
    countEl: outlinerCount,
    filterEl: outlinerFilter,
    getNames: () => {
      if (currentMesh && lastObsParts.length) return lastObsParts;
      return inspector.getParts().map((p) => p.name);
    },
    getColor: (name) => partMaterialColor(name),
    getSelected: () => inspector.getSelected(),
    onSelect: (name) => { multiSelect?.clear(); inspector.selectPart(name, { highlightOnly: true }); },
    onFocus: (name) => { inspector.selectPart(name, { highlightOnly: true }); frameSelection(); },
    isHidden: (name) => visibility.isHidden(name),
    onToggleVisible: (name) => togglePartVisibility(name),
    onIsolate: (name) => isolatePart(name),
    onShowAll: () => { visibility.showAll(); setStatus('ready', 'Toutes les pièces sont affichées'); },
    overlayEl: $('outliner-overlay'),
    isMulti: (name) => !!multiSelect?.has(name),
    onMultiToggle: (name) => multiSelect?.toggle(name),
    multiEl: $('outliner-multi'),
    multiActions: [
      { label: 'Masquer', title: 'Masquer / afficher les pièces sélectionnées', run: bulkHide },
      { label: 'Isoler', title: 'N’afficher que la sélection', run: bulkIsolate },
      { label: 'Exporter STL', title: 'Un STL par pièce', run: bulkExportStl },
      { label: 'Dupliquer', title: 'Créer une copie de chaque pièce', run: bulkDuplicate },
      { label: 'Supprimer', title: 'Supprimer les pièces sélectionnées du code', run: bulkDelete, danger: true },
    ],
  });
  initMultiSelect();
  lintPanel = createLintPanel({
    viewEl: lintView,
    getCode: () => appliedCode,
    runLint: () => runLintOnce(),
    onSelect: (name) => inspector.selectPart(name, { highlightOnly: true }),
  });

  // La sélection change → poignées, outliner, panneau.
  inspector.setOnSelectionChange(() => {
    // Sélectionner une pièce masquée ne doit pas rallumer son liseré.
    const sel = inspector.getSelected();
    if (sel && visibility.isHidden(sel)) inspector.setOutlineVisible(false);
    gizmo?.sync();
    refreshOutliner();
  });

  // Suppression / création / duplication : l'outliner et le lint suivent.
  sceneUI.setListParts(() => inspector.getParts().map((p) => p.name));

  // Poignées de transformation (déplacer / tourner / redimensionner)
  gizmo = createGizmo({
    getScene: () => scene,
    getCamera: () => camera,
    getRenderer: () => renderer,
    getControls: () => controls,
    getMesh: () => currentMesh,
    getSelectedPart: () => {
      const name = inspector.getSelected();
      if (!name) return null;
      const part = inspector.getParts().find((p) => p.name === name);
      return part ? { name, part } : null;
    },
    getPartNodes: (name) => meshNodesOf(name),
    isPartHidden: (name) => !!visibility?.isHidden(name),
    getCode: () => codeEditor.value,
    codeEditor,
    getUnit: () => unit,
    // Le gizmo écrit dans l'éditeur : l'inspecteur se resynchronise à partir
    // du code, et l'historique mémorise l'état d'AVANT le glissement.
    onCodeChange: (code) => inspector.setSource(code, { keepHistory: true }),
    // `code` = code d'AVANT le geste (passé par le gizmo au relâchement) :
    // une seule étape d'historique pour tout le glissement.
    rememberBefore: (code) => rememberState(code),
    onLiveRefresh: (code) => {
      // Pendant le glissement, l'éditeur contient encore l'état de départ : on
      // donne donc le code proposé directement à l'analyseur. `setSource`
      // ferait un aller-retour inutile et lirait le mauvais texte.
      inspector.refreshFromCode(code);
    },
    onOutline: (v) => inspector.setOutlineVisible(v === 'show'),
    // Aperçu immédiat : le GLB n'est réévalué qu'au relâchement, donc le
    // glissement reste fluide même sur un modèle de 58 pièces.
    onPreview: (code, info) => previewTransform(code, info),
    onApply: (code, opts) => applyLiveEdit(code, opts),
    status: (kind, text) => setStatus(kind === 'error' ? 'error' : 'ready', text),
  });
  // Les mutations de structure (création, suppression, modificateurs)
  // alimentent le même historique que les réglages. Le gizmo a déjà mémorisé
  // son état d'avant-geste : on ne double pas l'étape.
  sceneUI.setBeforeMutate((previousCode) => {
    if (gizmo?.isDragging?.()) return;
    rememberState(previousCode);
  });
  inspector.setSceneUI(sceneUI);
  renderExamples();
  // Panneau d'éclairage : construit avant les écouteurs, qui le manipulent.
  lightPanel = createLightPanel($('light-panel'), lightRig);
  bindEvents();
  viewNav.bind();
  outliner.bind();
  lintPanel.bind();
  captureOriginalTitles();
  updateActionStates();
  updateHistoryButtons();
  docDirty(false);

  resizers = createResizers({ onResize: () => onWindowResize() });
  resizers.bind();
  resizers.syncForViewport();

  await initEngine();
  // Brouillon de la session précédente : on le remet dans l'éditeur et, s'il
  // y en a un, on le réexécute pour retrouver la scène telle qu'elle était.
  // Maillages importés d'une session précédente : on les remet dans `assets`
  // AVANT d'exécuter le brouillon (sinon `load("…")` échoue).
  for (const [n, b] of await assetDb.getAll()) assets.set(n, b);
  const hadDraft = restoreDraft();
  // Lien partageable (#code=…) : prioritaire sur le brouillon local.
  let shared = null;
  try { shared = await decodeCodeFromHash(); } catch (_) {}
  inspector?.setSource(codeEditor.value);
  sceneUI?.bind();
  refreshOutliner();
  if (shared && engine) {
    clearShareHash();
    setEditorCode(shared);
    docDirty(true);
    const missing = await ensureAssetsFor(shared);
    await runCode();
    if (missing.length) setStatus('error', `Lien partagé — maillage introuvable : ${missing.join(', ')}`);
    else setStatus('ready', 'Modèle chargé depuis un lien partagé');
  } else if (hadDraft && codeEditor.value.trim() && engine) {
    const missing = await ensureAssetsFor(codeEditor.value);
    await runCode();
    if (missing.length) {
      setStatus('error', `Brouillon restauré — maillage introuvable : ${missing.join(', ')}`);
    } else {
      setStatus('ready', `Brouillon restauré : ${docName}`);
    }
  }
}

// Filet de sécurité global : une erreur non gérée (module, promesse) est
// affichée dans la console + la sortie, sans jamais figer l'interface sur
// « Traitement… ». Le statut repasse à « Prêt » et le bouton Exécuter est
// réactivé, pour que l'utilisateur puisse toujours relancer son code.
window.addEventListener('error', (e) => {
  if (isLoading) setBusy(false);
  if (statusMessage?.textContent === 'Traitement…') setStatus('error', String(e.message || 'Erreur inattendue').slice(0, 120));
});
window.addEventListener('unhandledrejection', (e) => {
  if (isLoading) setBusy(false);
  console.error('Promesse rejetée non gérée :', e.reason);
});

main().catch((err) => {
  console.error('Erreur d\'initialisation:', err);
  showError(`Erreur d'initialisation: ${err.message}`);
  // Dernier recours : si main() a échoué avant bindEvents(), au moins le
  // bouton Exécuter et le moteur restent branchés par le filet ci-dessus.
  try { if (!isLoading) setBusy(false); } catch (_) {}
});

// Nettoyage à la fermeture + sauvegarde automatique du brouillon
window.addEventListener('beforeunload', () => {
  if (session) session.free();
  autosaveNow(true);
});
