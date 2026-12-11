/**
 * Sculta Studio — Application principale
 *
 * Pont entre l'interface utilisateur et le moteur Sculta (WebAssembly via sculta-3d).
 * Le binaire WASM est chargé localement depuis le bundle Vite (pas de CDN).
 */

import './style.css';
import { loadSculta } from 'sculta-3d';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { createInspector } from './inspector-ui.js';
import { createSceneUI } from './scene-ui.js';
import { createResizers } from './resizers.js';
import { createGizmo } from './gizmo.js';
import { createLightRig } from './light.js';
import { createLightPanel } from './light-ui.js';
import { readTransform, rotationMatrix } from './transform.js';
import { findPartAssignments } from './inspector.js';
import { metersPerUnit, unitsPerMeter, unitFromCode } from './axes.js';

// URL explicite du binaire WASM embarqué dans le bundle Vite (public/sculta.wasm).
// On ne dépend pas de la résolution interne de sculta-3d, qui peut échouer selon
// le bundler. Vite sert ce fichier sur /sculta.wasm avec le bon Content-Type.
const WASM_URL = `${import.meta.env.BASE_URL || '/'}sculta.wasm`;

// ---------------------------------------------------------------------------
// Références DOM
// ---------------------------------------------------------------------------
const $  = (id) => document.getElementById(id);
const qs = (sel) => document.querySelector(sel);

const btnRun       = $('btn-run');
const btnSpec      = $('btn-spec');
const btnExportGlb = $('btn-export-glb');
const btnExportStl = $('btn-export-stl');
const btnExportStep= $('btn-export-step');
const btnExportPng = $('btn-export-png');
const btnUndo      = $('btn-undo');
const btnReset     = $('btn-reset');
const btnClear     = $('btn-clear-editor');
const btnOrbit     = $('btn-orbit');
const btnWireframe = $('btn-wireframe');
const btnFit       = $('btn-fit');
const unitSelect   = $('unit-select');

const codeEditor   = $('code-editor');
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
let camera        = null;   // Three.js Camera
let renderer      = null;   // Three.js WebGLRenderer
let controls      = null;   // OrbitControls
let currentMesh   = null;   // Objet affiché (groupe de toutes les pièces de la scène)
let helpersGroup  = null;   // Sol / grille / repère (recalés sur le modèle)
let wireframeOn   = false;
let orbitOn       = false;
let isLoading     = false;
let unit          = 'cm';   // Unité courante (m, cm, mm, um, in, ft)
let inspector      = null;  // Inspecteur « clic pour éditer » (créé après initThree)
let sceneUI        = null;  // Création / suppression / modificateurs
let resizers       = null;  // Séparateurs redimensionnables
let gizmo          = null;  // Poignées de transformation dans la vue 3D
let lightRig       = null;  // Éclairage réglable de la scène
let lightPanel     = null;  // Popover des réglages d'éclairage
// Historique d'annulation unifié : chaque entrée est un code complet.
// Il couvre les réglages de l'inspecteur ET les changements de structure
// (création, suppression, ajout/retrait de modificateur).
const codeHistory  = [];
let historyBurst   = false;
let historyTimer   = null;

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
    const nodes = [];
    currentMesh.traverse((c) => {
      if (!c.isMesh) return;
      const n = c.name || '';
      if (n === name || n.startsWith(name + '.') || n.startsWith(name + '_mesh')) nodes.push(c);
    });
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

function rememberState(code) {
  if (typeof code !== 'string') return;
  if (!historyBurst) {
    // On garde aussi la caméra : annuler une création ne doit pas laisser la
    // vue zoomée sur un objet qui vient de disparaître.
    const view = (camera && controls) ? {
      position: camera.position.clone(),
      target: controls.target.clone(),
      near: camera.near,
      far: camera.far,
    } : null;
    codeHistory.push({ code, view });
    if (codeHistory.length > 80) codeHistory.shift();
    historyBurst = true;
  }
  clearTimeout(historyTimer);
  historyTimer = setTimeout(() => { historyBurst = false; }, 700);
}

/** Restaure le dernier état mémorisé. Renvoie false si l'historique est vide. */
async function restorePreviousState() {
  if (!codeHistory.length) return false;
  const entry = codeHistory.pop();
  const previous = entry.code;
  historyBurst = false;
  clearTimeout(historyTimer);
  codeEditor.value = previous;
  inspector?.setSource(previous, { keepHistory: true });
  setStatus('loading', 'Annulation…');
  try {
    await applyLiveEdit(previous, { keepCamera: true, remember: false });
    // On remet la caméra exactement là où elle était avant la modification.
    if (entry.view && camera && controls) {
      camera.position.copy(entry.view.position);
      controls.target.copy(entry.view.target);
      camera.near = entry.view.near;
      camera.far = entry.view.far;
      camera.updateProjectionMatrix();
      controls.update();
      renderer?.render(scene, camera);
    }
    setStatus('ready', 'Annulé');
  } catch (err) {
    setStatus('error', `Annulation impossible : ${err.message}`);
  }
  return true;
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
  if (outputJson) outputJson.textContent = `// Erreur\n${pretty}`;
  console.error(message);
}

function downloadBlob(bytes, filename, mime = 'application/octet-stream') {
  const blob = new Blob([bytes], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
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

  lines.push(`${obs?.ok === false ? 'ÉCHEC' : 'OK'} — ${formatNumber(obs?.elapsed_ms ?? 0)} ms — ${names.length} pièce(s) — unité: ${modelUnit || unit}`);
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
function evaluateInSandbox(code) {
  const scratch = engine.createSession();
  try {
    const obs = scratch.eval(code, { dialect: 'pipe', strict: true, unit });
    const glb = scratch.exportSceneBytes('glb');
    return { obs, glb };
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
  try {
    // 1) Évaluation + export GLB de la scène COMPLÈTE (toutes les pièces nommées)
    const { obs, glb } = evaluateInSandbox(code);

    // 2) La scène est valide : on recrée la session de travail à partir du code
    //    (état toujours cohérent, aucun résidu de l'exécution précédente).
    if (session) session.free();
    session = engine.createSession();
    session.eval(code, { dialect: 'pipe', strict: true, unit });

    // 3) Aperçu Three.js + sortie
    await loadGlbBytes(glb);
    // `setSource` réinitialise l'historique d'annulation de l'inspecteur. Or
    // « Exécuter » ne change pas le code : il relance simplement la même
    // source (par exemple après un export). On conserve donc l'historique si
    // le code est identique à celui déjà inspecté.
    if (inspector) inspector.setSource(code, { keepHistory: inspector.getSource() === code });
    showOutput(buildObservationText(obs, unit));
    if (statusRev) statusRev.textContent = `Révision: ${obs.rev ?? '—'}`;
    if (statusElapsed) statusElapsed.textContent = `Temps: ${formatNumber(obs.elapsed_ms ?? 0)} ms`;
    setStatus('ready', `Exécuté avec succès (${formatNumber(obs.elapsed_ms ?? 0)} ms)`);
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
  // l'historique d'annulation.
  if (opts.remember !== false) rememberState(session ? codeEditor.value : code);

  // ⚡ Chemin rapide : une SEULE session. On évalue dans une session neuve et,
  // si ça réussit, elle DEVIENT la session de travail. L'ancienne validation
  // en double session doublait le temps (≈ 2 × 130 ms) pour rien : le code est
  // déjà validé par l'évaluation stricte, et en cas d'échec on restaure.
  const previous = session;
  const next = engine.createSession();
  let obs, glb;
  try {
    obs = next.eval(code, { dialect: 'pipe', strict: true, unit });
    glb = next.exportSceneBytes('glb');
  } catch (err) {
    next.free();
    throw err; // la session précédente reste intacte
  }

  session = next;
  if (previous) previous.free();

  await loadGlbBytes(glb, { keepCamera: opts.keepCamera !== false });

  if (obs) {
    const count = obs.parts ? Object.keys(obs.parts).length : 0;
    if (statusRev) statusRev.textContent = `Révision: ${obs.rev ?? '—'}`;
    if (statusElapsed) statusElapsed.textContent = `Temps: ${formatNumber(obs.elapsed_ms ?? 0)} ms`;
    if (outputSummary) outputSummary.textContent = `${count} pièce(s) · ${formatNumber(obs.elapsed_ms ?? 0)} ms`;
    // Rafraîchir aussi le détail : sinon le panneau affiche les faces et
    // volumes de l'état précédent, ce qui est trompeur après une modification.
    showOutput(buildObservationText(obs, unit));
  }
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
      if (child.isMesh && child.material) {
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

function initThree() {
  const wrap = previewWrap;
  const width = Math.max(wrap.clientWidth, 1);
  const height = Math.max(wrap.clientHeight, 1);

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0b0d14);

  camera = new THREE.PerspectiveCamera(45, width / height, 0.001, 200);
  camera.position.set(1, 0.8, 1.2);

  renderer = new THREE.WebGLRenderer({ canvas: previewCanvas, antialias: true, alpha: false });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(width, height, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  // NeutralToneMapping conserve les couleurs PBR du GLB (l'ACES délavait les
  // tissus clairs et rendait les bases sombres complètement noires).
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1.0;

  // Éclairage : géré par un module dédié (réglable par l'utilisateur).
  // L'éclairage d'origine reste la valeur de départ de ses réglages.
  if (lightRig) lightRig.attach(scene);

  // Groupe d'aides (sol + grille + repère) recréé à chaque nouveau modèle
  helpersGroup = new THREE.Group();
  scene.add(helpersGroup);

  controls = new OrbitControls(camera, renderer.domElement);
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

  animate();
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
      color: 0x0e1119,
      roughness: 1.0,
      metalness: 0.0,
      side: THREE.DoubleSide,
    })
  );
  plane.rotation.x = -Math.PI / 2;
  plane.position.set(center.x, box.min.y, center.z);
  helpersGroup.add(plane);

  // Grille fine, presque invisible, alignée sur la base du modèle
  const grid = new THREE.GridHelper(planeSize, 20, 0x2a3150, 0x171c2a);
  grid.position.set(center.x, box.min.y + maxDim * 0.0004, center.z);
  grid.material.opacity = 0.7;
  grid.material.transparent = true;
  helpersGroup.add(grid);

  // Repère XYZ discret aux pieds du modèle
  const axes = new THREE.AxesHelper(maxDim * 1.1);
  axes.position.set(box.min.x, box.min.y, box.min.z);
  helpersGroup.add(axes);
}

function animate() {
  requestAnimationFrame(animate);
  if (controls) controls.update();
  if (orbitOn && currentMesh) {
    currentMesh.rotation.y += 0.006;
  }
  if (renderer && scene && camera) renderer.render(scene, camera);
  gizmo?.frame();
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

  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());

  // Ajustement exact : on projette les 8 coins de la boîte pour connaître la
  // distance minimale qui les garde tous dans le cadre (large ou haut).
  const fov = (camera.fov * Math.PI) / 180;
  const aspect = camera.aspect || (previewWrap.clientWidth || 1) / (previewWrap.clientHeight || 1);
  const tanV = Math.tan(fov / 2);
  const tanH = tanV * aspect;
  const direction = new THREE.Vector3(0.85, 0.72, 1.15).normalize();

  // Base orthonormée de la caméra
  const forward = direction.clone().negate();
  const right = new THREE.Vector3().crossVectors(forward, new THREE.Vector3(0, 1, 0)).normalize();
  const up = new THREE.Vector3().crossVectors(right, forward).normalize();

  let dist = 0;
  const corner = new THREE.Vector3();
  for (let i = 0; i < 8; i++) {
    corner.set(
      i & 1 ? box.max.x : box.min.x,
      i & 2 ? box.max.y : box.min.y,
      i & 4 ? box.max.z : box.min.z
    ).sub(center);
    const depth = corner.dot(forward);           // composante le long de l'axe caméra
    // distance nécessaire pour rentrer dans le cadre horizontal / vertical
    dist = Math.max(dist, Math.abs(corner.dot(right)) / tanH - depth);
    dist = Math.max(dist, Math.abs(corner.dot(up)) / tanV - depth);
  }
  dist *= 1.18;   // marge confortable autour du modèle
  dist = Math.max(dist, size.length() * 0.2, 1e-5);

  // Vue isométrique type Blender (dessus, légèrement à droite et devant)
  camera.position.copy(center).addScaledVector(direction, dist);
  camera.near = Math.max(dist / 2000, 0.0001);
  camera.far = Math.max(dist * 100, 10);
  camera.updateProjectionMatrix();

  controls.target.copy(center);
  controls.minDistance = Math.max(dist / 50, 1e-5);
  controls.maxDistance = Math.max(dist * 50, 1);
  controls.update();

  buildHelpers(box);
  renderer.render(scene, camera);
}

function onWindowResize() {
  if (!camera || !renderer) return;
  const width = Math.max(previewWrap.clientWidth, 1);
  const height = Math.max(previewWrap.clientHeight, 1);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  renderer.setSize(width, height, false);
  renderer.render(scene, camera);
}

// ---------------------------------------------------------------------------
// Exports (utilise réellement le moteur Sculta WASM local)
// ---------------------------------------------------------------------------

async function exportFormat(format) {
  if (!session || !currentMesh) {
    showError('Aucune scène à exporter : exécutez d\'abord du code.');
    return;
  }
  setBusy(true);
  try {
    const ext = format.replace(/^\./, '').toLowerCase();
    const mime = {
      glb: 'model/gltf-binary',
      stl: 'model/stl',
      step: 'application/step',
      png: 'image/png',
    }[ext] || 'application/octet-stream';

    // Export de TOUTES les pièces (scène), pas seulement de la dernière
    const bytes = ext === 'png'
      ? session.exportScenePngBytes(1024, 'quad')
      : session.exportSceneBytes(ext);

    const filename = `sculta-model-${Date.now()}.${ext}`;
    downloadBlob(bytes, filename, mime);
    setStatus('ready', `Exporté: ${filename}`);
  } catch (err) {
    showError(`Export ${format} échoué: ${err.message}`);
  } finally {
    setBusy(false);
  }
}

// ---------------------------------------------------------------------------
// Transactions
// ---------------------------------------------------------------------------

async function undo() {
  // On privilégie l'historique de l'éditeur (création, suppression, réglages) :
  // c'est ce que l'utilisateur voit, et le code redevient celui d'avant.
  // La transaction moteur ne sert que de repli s'il n'y a rien à remonter.
  if (await restorePreviousState()) return;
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

async function resetSession() {
  if (!engine) return;
  if (!confirm('Réinitialiser la session ? Tout le code et l’historique seront perdus.')) return;
  setBusy(true);
  try {
    if (session) session.free();
    session = engine.createSession();
    session.setUnit(unit);
    codeEditor.value = '';
    if (outputJson) outputJson.textContent = '{} // Session réinitialisée';
    clearPreviewMesh();
    showEmptyOverlay();
    if (helpersGroup) buildHelpers(new THREE.Box3(new THREE.Vector3(-1, 0, -1), new THREE.Vector3(1, 1, 1)));
    if (statusRev) statusRev.textContent = 'Révision: —';
    if (statusElapsed) statusElapsed.textContent = 'Temps: — ms';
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
    btn.addEventListener('click', () => {
      codeEditor.value = ex.code;
      codeEditor.focus();
      updateSelectionHint();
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
  for (const btn of [btnExportGlb, btnExportStl, btnExportStep, btnExportPng, btnUndo, btnFit, btnOrbit, btnWireframe]) {
    if (btn && btn.title && !ORIGINAL_TITLES.has(btn)) ORIGINAL_TITLES.set(btn, btn.title);
  }
}

function updateActionStates() {
  const hasScene = !!currentMesh;
  for (const btn of [btnExportGlb, btnExportStl, btnExportStep, btnExportPng, btnUndo, btnFit]) {
    if (!btn) continue;
    btn.disabled = !hasScene;
    btn.setAttribute('aria-disabled', String(!hasScene));
  }
  if (btnOrbit) btnOrbit.disabled = !hasScene;
  if (btnWireframe) btnWireframe.disabled = !hasScene;
  const hint = 'Exécutez du code pour activer cette action';
  for (const btn of [btnExportGlb, btnExportStl, btnExportStep, btnExportPng, btnUndo, btnFit, btnOrbit, btnWireframe]) {
    if (!btn) continue;
    btn.title = hasScene ? (ORIGINAL_TITLES.get(btn) || btn.title) : hint;
  }
}

function bindEvents() {
  btnRun.addEventListener('click', runCode);
  codeEditor.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.key === 'Enter') {
      e.preventDefault();
      runCode();
    }
  });

  btnClear.addEventListener('click', () => {
    codeEditor.value = '';
    codeEditor.focus();
  });

  btnExportGlb.addEventListener('click', () => exportFormat('glb'));
  btnExportStl.addEventListener('click', () => exportFormat('stl'));
  btnExportStep.addEventListener('click', () => exportFormat('step'));
  btnExportPng.addEventListener('click', () => exportFormat('png'));

  btnUndo.addEventListener('click', undo);
  // Ctrl+Z / Cmd+Z : annulation globale
  window.addEventListener('keydown', (e) => {
    const inField = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
    const naturalUndo = inField && !e.altKey;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !naturalUndo) {
      e.preventDefault();
      undo();
    }
  });
  btnReset.addEventListener('click', resetSession);

  unitSelect.addEventListener('change', (e) => {
    unit = e.target.value;
    // Les NOMBRES du code ne changent pas : ils sont maintenant lus dans la
    // nouvelle unité, donc la géométrie réelle change d'échelle. Ne pas
    // réévaluer laisserait la 3D et le code en désaccord — le geste suivant
    // partirait d'une base fausse. Une ligne `units("…")` dans le source reste
    // prioritaire sur ce sélecteur (c'est le moteur qui la lit).
    if (codeEditor.value.trim()) {
      // Chemin rapide d'édition : même code, nouvelle unité, cadrage conservé.
      applyLiveEdit(codeEditor.value, { keepCamera: true, remember: false })
        .then((obs) => { if (obs) showOutput(buildObservationText(obs, unit)); })
        .catch(() => {});
    } else if (session) {
      try { session.setUnit(unit); } catch (_) {}
    }
    updateSelectionHint();
    setStatus('ready', `Unité du modèle : ${unit}`);
  });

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

  // Éclairage : le bouton bascule la popover, l'état visuel du bouton suit.
  const btnLight = $('btn-light');
  btnLight?.addEventListener('click', () => lightPanel.toggle());
  // Si l'utilisateur ferme au clic extérieur, le bouton doit se désactiver.
  $('light-panel')?.addEventListener('pointerdown', (e) => e.stopPropagation());
  window.addEventListener('resize', () => { onWindowResize(); resizers?.syncForViewport(); });
  // Le canvas change de taille quand l'inspecteur s'ouvre/se ferme : sans ça
  // la caméra garde l'ancien ratio et le modèle apparaît étiré ou rogné.
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => onWindowResize()).observe(previewWrap);
  }

  btnSpec.addEventListener('click', openSpecModal);
  $('btn-close-spec').addEventListener('click', () => modalSpec.close());
  $('btn-spec-close').addEventListener('click', () => modalSpec.close());
  $('modal-spec-backdrop').addEventListener('click', () => modalSpec.close());
  $('spec-dialect').addEventListener('change', refreshSpec);
  $('btn-spec-refresh').addEventListener('click', refreshSpec);

  $('btn-spec-topic').addEventListener('click', () => {
    loadSpecTopics();
    modalTopic.showModal();
  });
  $('btn-close-topic').addEventListener('click', () => modalTopic.close());
  $('modal-topic-backdrop').addEventListener('click', () => modalTopic.close());
}

// ---------------------------------------------------------------------------
// Point d'entrée
// ---------------------------------------------------------------------------

async function main() {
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
  initThree();
  inspector = createInspector({
    getScene: () => scene,
    getCamera: () => camera,
    getRenderer: () => renderer,
    getControls: () => controls,
    getMesh: () => currentMesh,
    codeEditor,
    onApply: (code, opts) => applyLiveEdit(code, opts),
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
    currentMesh?.traverse((c) => {
      if (c.isMesh && c.name === name) box.expandByObject(c);
    });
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
  // Les poignées doivent apparaître/disparaître avec la sélection.
  inspector.setOnSelectionChange(() => gizmo?.sync());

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
    getPartNodes: (name) => {
      const out = [];
      currentMesh?.traverse((c) => {
        if (!c.isMesh) return;
        const n = c.name || '';
        if (n === name || n.startsWith(name + '.') || n.startsWith(name + '_mesh')) out.push(c);
      });
      return out;
    },
    getCode: () => codeEditor.value,
    codeEditor,
    getUnit: () => unit,
    // Le gizmo écrit dans l'éditeur : l'inspecteur se resynchronise à partir
    // du code, et l'historique mémorise l'état d'AVANT le glissement.
    onCodeChange: (code) => inspector.setSource(code, { keepHistory: true }),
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
  // alimentent le même historique que les réglages.
  sceneUI.setBeforeMutate((previousCode) => rememberState(previousCode));
  inspector.setSceneUI(sceneUI);
  renderExamples();
  // Panneau d'éclairage : construit avant les écouteurs, qui le manipulent.
  lightPanel = createLightPanel($('light-panel'), lightRig);
  bindEvents();
  captureOriginalTitles();
  updateActionStates();

  resizers = createResizers({ onResize: () => onWindowResize() });
  resizers.bind();
  resizers.syncForViewport();

  await initEngine();
  // Le code d'exemple éventuellement pré-rempli doit être inspectable
  inspector?.setSource(codeEditor.value);
  sceneUI?.bind();
}

main().catch((err) => {
  console.error('Erreur d\'initialisation:', err);
  showError(`Erreur d'initialisation: ${err.message}`);
});

// Nettoyage à la fermeture
window.addEventListener('beforeunload', () => {
  if (session) session.free();
});
