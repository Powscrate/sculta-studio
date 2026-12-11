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

// ---------------------------------------------------------------------------
// Références DOM
// ---------------------------------------------------------------------------
const $  = (id) => document.getElementById(id);
const qs = (sel) => document.querySelector(sel);
const qsa = (sel) => document.querySelectorAll(sel);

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
let currentMesh   = null;   // Mesh actuellement affiché
let wireframeOn   = false;
let orbitOn       = false;
let isLoading     = false;
let txHistory     = [];     // Historique des révisions (pour undo)
let lastUnit      = 'cm';
let rafId         = null;   // ID de l'animation frame

// ---------------------------------------------------------------------------
// Exemples de code Sculta-Pipe (démarrage rapide)
// ---------------------------------------------------------------------------
const EXAMPLES = [
  { title: 'Cube', desc: 'Cube de 20 mm', code: 'cube taille: 20' },
  { title: 'Sphère', desc: 'Sphère de rayon 10 mm', code: 'sphere rayon: 10' },
  { title: 'Cylindre', desc: 'Cylindre hauteur 30, rayon 8', code: 'cylindre hauteur: 30 rayon: 8' },
  { title: 'Booléen (soustraction)', desc: 'Cube avec sphère enlevée', code: 'cube taille: 30 | soustraire sphere rayon: 12' },
  { title: 'Échappée (extrusion)', desc: 'Carré extrudé sur 15 mm', code: 'carré côté: 15 | extruder hauteur: 15' },
  { title: 'Assemblage', desc: 'Deux cubes nommés', code: 'cube taille: 20 nom: "a"\ncube taille: 20 nom: "b" position: 25,0,0' },
  { title: 'Tore', desc: 'Tore (anneau)', code: 'tore rayon: 15 epaisseur: 5' },
  { title: 'Cône', desc: 'Cône hauteur 25, rayon base 10', code: 'cone hauteur: 25 rayon: 10' },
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
  // S'assurer que l'overlay de chargement ne reste jamais coincé
  if (!busy && previewLoading) previewLoading.classList.remove('visible');
  setStatus(busy ? 'loading' : 'ready', busy ? 'Traitement…' : 'Prêt');
}

function hideOverlays() {
  if (previewOverlay) previewOverlay.style.display = 'none';
  if (previewLoading) previewLoading.classList.remove('visible');
}

function showOutput(obj) {
  if (!outputJson) return;
  outputJson.textContent = JSON.stringify(obj, null, 2);
  outputJson.scrollTop = 0;
}

function showError(message) {
  setStatus('error', message);
  if (outputJson) outputJson.textContent = `// Erreur: ${message}`;
  console.error(message);
}

function downloadBlob(bytes, filename) {
  const blob = new Blob([bytes], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// ---------------------------------------------------------------------------
// Moteur Sculta (chargé localement depuis le bundle Vite — pas de CDN)
// ---------------------------------------------------------------------------

async function initEngine() {
  setStatus('loading', 'Chargement du moteur Sculta (WASM local)…');
  try {
    // loadSculta() sans argument charge automatiquement wasm/sculta.wasm depuis le bundle
    engine = await loadSculta();
    session = engine.createSession();
    session.setUnit(lastUnit);
    setStatus('ready', 'Moteur Sculta prêt (WASM local)');
    await refreshSpec();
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

async function runCode() {
  if (!session) return;
  const code = codeEditor.value.trim();
  if (!code) {
    showError('Veuillez entrer du code Sculta-Pipe.');
    return;
  }

  setBusy(true);
  try {
    const obs = session.eval(code, { dialect: 'pipe', strict: true, unit: lastUnit });

    showOutput(obs);
    if (statusRev) statusRev.textContent = `Révision: ${obs.rev ?? '—'}`;
    if (statusElapsed) statusElapsed.textContent = `Temps: ${obs.elapsed_ms ?? '—'} ms`;

    txHistory.push(obs.rev ?? Date.now().toString());

    loadPreviewFromSession();

    setStatus('ready', `Exécuté avec succès (${obs.elapsed_ms ?? '—'} ms)`);
  } catch (err) {
    showError(err.message || 'Erreur inconnue lors de l\'exécution.');
  } finally {
    setBusy(false);
  }
}

async function loadPreviewFromSession() {
  if (!session) return;

  try {
    const bytes = session.exportBytes('glb', { part: '', size: 512 });
    await loadGlbBytes(bytes);
  } catch (err) {
    console.warn('Export scène GLB échoué:', err.message);
  }
}

async function loadGlbBytes(bytes) {
  const blob = new Blob([bytes], { type: 'model/gltf-binary' });
  const url = URL.createObjectURL(blob);

  const loader = new GLTFLoader();
  loader.load(
    url,
    (gltf) => {
      URL.revokeObjectURL(url);
      clearPreviewMesh();

      currentMesh = gltf.scene;

      // Appliquer un matériau par défaut seulement si le mesh n'en a pas déjà un
      // Préserver les couleurs et matériaux définis dans Sculta
      currentMesh.traverse((child) => {
        if (child.isMesh) {
          // Si le matériau existe déjà (exporté depuis Sculta), le garder tel quel
          if (!child.material) {
            child.material = new THREE.MeshStandardMaterial({
              color: 0x7c5cf5,
              roughness: 0.45,
              metalness: 0.25,
              wireframe: wireframeOn,
              side: THREE.DoubleSide,
            });
          } else {
            // S'assurer que le matériau est bien visible et utilise DoubleSide
            child.material.side = THREE.DoubleSide;
            child.material.wireframe = wireframeOn;
            child.material.needsUpdate = true;
          }
          child.castShadow = true;
          child.receiveShadow = true;
        }
      });

      scene.add(currentMesh);
      hideOverlays();

      // ★ Agrandir le modèle pour qu'il soit bien visible dans la preview
      // Sculta exporte à l'échelle réelle (mètres), un personnage fait ~1.8 unité
      // On applique un scale x10 pour un rendu confortable dans Three.js
      const SCALE = 10;
      currentMesh.scale.set(SCALE, SCALE, SCALE);
      currentMesh.updateMatrixWorld();

      // Compter les mailles pour le debug
      let meshCount = 0;
      currentMesh.traverse((child) => { if (child.isMesh) meshCount++; });
      if (statusMessage) statusMessage.textContent = `Modèle chargé: ${meshCount} maille(s) (x${SCALE})`;

      fitCameraToMesh();
      renderer.render(scene, camera);
    },
    (xhr) => {},
    (err) => {
      URL.revokeObjectURL(url);
      hideOverlays();
      console.error('Chargement GLB échoué:', err);
    }
  );
}

function clearPreviewMesh() {
  if (currentMesh) {
    scene.remove(currentMesh);
    currentMesh.traverse((child) => {
      if (child.isMesh && child.material) {
        child.material.dispose();
      }
    });
    currentMesh = null;
  }
  // Ne pas afficher l'overlay vide ici — il est géré par hideOverlays()
  // pour éviter qu'il ne reste coincé au-dessus du canvas
  hideOverlays();
}

// ---------------------------------------------------------------------------
// Three.js — Preview 3D (rendu stable, écran non noir)
// ---------------------------------------------------------------------------

function initThree() {
  const wrap = previewWrap;
  const width = wrap.clientWidth || 600;
  const height = wrap.clientHeight || 400;

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0b0d14);
  scene.fog = null;

  camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 5000);
  camera.position.set(60, 60, 100);

  renderer = new THREE.WebGLRenderer({ canvas: previewCanvas, antialias: true, alpha: false });
  renderer.setSize(width, height);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  // Lumière ambiante plus forte pour voir tous les détails
  const ambient = new THREE.AmbientLight(0xffffff, 0.6);
  scene.add(ambient);

  // Lumière hémisphérique pour un éclairage doux global
  const hemiLight = new THREE.HemisphereLight(0xffffff, 0x444444, 0.8);
  scene.add(hemiLight);

  // Lumière directionnelle principale (soleil)
  const dirLight = new THREE.DirectionalLight(0xffffff, 1.2);
  dirLight.position.set(50, 80, 50);
  dirLight.castShadow = true;
  dirLight.shadow.mapSize.width = 2048;
  dirLight.shadow.mapSize.height = 2048;
  dirLight.shadow.camera.near = 0.5;
  dirLight.shadow.camera.far = 1000;
  dirLight.shadow.camera.left = -120;
  dirLight.shadow.camera.right = 120;
  dirLight.shadow.camera.top = 120;
  dirLight.shadow.camera.bottom = -120;
  scene.add(dirLight);

  // Lumière de remplissage colorée (accent Sculta)
  const fillLight = new THREE.PointLight(0x7c5cf5, 0.8);
  fillLight.position.set(-50, 30, -50);
  scene.add(fillLight);

  // Lumière arrière pour détacher le modèle du fond
  const backLight = new THREE.DirectionalLight(0xffffff, 0.4);
  backLight.position.set(-30, 20, -60);
  scene.add(backLight);

  // Sol
  const plane = new THREE.Mesh(
    new THREE.PlaneGeometry(1000, 1000),
    new THREE.MeshStandardMaterial({ color: 0x121520, roughness: 0.9 })
  );
  plane.rotation.x = -Math.PI / 2;
  plane.receiveShadow = true;
  scene.add(plane);

  // Grille adaptative (taille selon le contexte)
  const grid = new THREE.GridHelper(200, 40, 0x232838, 0x161a24);
  scene.add(grid);

  // Repère XYZ (type Blender) pour s'orienter dans l'espace 3D
  const axes = new THREE.AxesHelper(15);
  scene.add(axes);

  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.05;
  controls.rotateSpeed = 0.8;
  controls.zoomSpeed = 1.2;
  controls.panSpeed = 1.0;
  // Comportement type Blender : rotation (clic gauche), zoom (molette), pan (clic droit ou shift+clic gauche)
  controls.enableRotate = true;
  controls.enableZoom = true;
  controls.enablePan = true;
  // Limites très permissives pour permettre de zoomer de très près ou très loin
  controls.minDistance = 0.01;
  controls.maxDistance = 10000;
  // Autoriser la rotation verticale complète
  controls.minPolarAngle = 0;
  controls.maxPolarAngle = Math.PI;

  animate();
}

function animate() {
  rafId = requestAnimationFrame(animate);
  if (controls) controls.update();
  if (orbitOn && currentMesh) {
    currentMesh.rotation.y += 0.006;
  }
  renderer.render(scene, camera);
}

function fitCameraToMesh() {
  if (!currentMesh || !camera || !controls) return;

  // Calculer les bounds du modèle en parcourant tous les enfants
  const box = new THREE.Box3().setFromObject(currentMesh);

  // Vérifier que la box est valide (pas vide)
  if (box.isEmpty()) {
    // Modèle vide, position par défaut
    camera.position.set(0, 0, 10);
    controls.target.set(0, 0, 0);
    controls.update();
    return;
  }

  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z, 0.1);

  // Distance de cadrage : assez loin pour voir tout le modèle
  const fov = (camera.fov * Math.PI) / 180;
  const dist = (maxDim / (2 * Math.tan(fov / 2))) * 1.8;

  // Positionner la caméra en haut-à-droite du modèle (vue isométrique type Blender)
  camera.position.set(
    center.x + dist * 0.5,
    center.y + dist * 0.5,
    center.z + dist * 0.8
  );
  controls.target.copy(center);

  // Limites de distance permissives pour zoomer librement
  controls.minDistance = Math.max(maxDim * 0.05, 0.01);
  controls.maxDistance = Math.max(maxDim * 100, 100);

  controls.update();
  renderer.render(scene, camera);
}

function onWindowResize() {
  if (!camera || !renderer) return;
  const wrap = previewWrap;
  const width = wrap.clientWidth || 600;
  const height = wrap.clientHeight || 400;
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  renderer.setSize(width, height);
  renderer.render(scene, camera);
}

// ---------------------------------------------------------------------------
// Exports (utilise réellement le moteur Sculta WASM local)
// ---------------------------------------------------------------------------

async function exportFormat(format) {
  if (!session) return;
  setBusy(true);
  try {
    const ext = format.replace(/^\./, '').toLowerCase();
    let bytes;

    if (ext === 'png') {
      bytes = session.exportBytes('png', { part: '', size: 1024, view: 'quad' });
    } else {
      bytes = session.exportBytes(ext, { part: '', size: 1024 });
    }

    const filename = `sculta-model-${Date.now()}.${ext}`;
    downloadBlob(bytes, filename);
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
  if (!session || txHistory.length === 0) return;
  setBusy(true);
  try {
    txHistory.pop();
    const tag = txHistory.length > 0 ? txHistory[txHistory.length - 1] : 'default';
    const res = session.tx('rollback', String(tag));
    showOutput(res);
    if (statusRev) statusRev.textContent = `Révision: ${res.rev ?? '—'}`;
    loadPreviewFromSession();
    setStatus('ready', 'Annulé');
  } catch (err) {
    showError(`Annulation échouée: ${err.message}`);
  } finally {
    setBusy(false);
  }
}

async function resetSession() {
  if (!session) return;
  if (!confirm('Réinitialiser la session ? Tout le code et l’historique seront perdus.')) return;
  setBusy(true);
  try {
    session.free();
    session = engine.createSession();
    session.setUnit(lastUnit);
    txHistory = [];
    codeEditor.value = '';
    if (outputJson) outputJson.textContent = '{} // Session réinitialisée';
    clearPreviewMesh();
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
    });
    exampleGrid.appendChild(btn);
  });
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
  btnReset.addEventListener('click', resetSession);

  unitSelect.addEventListener('change', (e) => {
    lastUnit = e.target.value;
    if (session) {
      try { session.setUnit(lastUnit); } catch (_) {}
    }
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
        if (child.isMesh) child.material.wireframe = wireframeOn;
      });
      renderer.render(scene, camera);
    }
  });
  btnFit.addEventListener('click', fitCameraToMesh);
  window.addEventListener('resize', onWindowResize);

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
  initThree();
  renderExamples();
  bindEvents();
  await initEngine();
}

main().catch((err) => {
  console.error('Erreur d\'initialisation:', err);
  showError(`Erreur d'initialisation: ${err.message}`);
});

// Nettoyage à la fermeture
window.addEventListener('beforeunload', () => {
  if (rafId) cancelAnimationFrame(rafId);
  if (session) session.free();
});
