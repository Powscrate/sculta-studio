/**
 * Sculta Studio — Poignées de transformation dans la vue 3D
 *
 * Un gizmo « léger », dans l'esprit de Blender mais sans sa complexité :
 *   • trois modes choisis dans la barre :  ⟥ déplacer · ⟳ tourner · ⤢ redimensionner
 *   • des poignées directement sur l'objet, projetées à l'écran ;
 *   • un glissement modifie le code Sculta (donc l'historique et l'inspecteur
 *     restent la source de vérité) ;
 *   • Maj = contraindre à un axe, Alt = pas discret (10 en déplacement, 15° en
 *     rotation, 0,1 en échelle), Échap = annuler le glissement en cours.
 *
 * L'overlay est en DOM (pas de raycasting Three.js sur des meshes de gizmo) :
 * c'est plus léger, plus net, et cela garde la vue 3D libre pour l'orbite.
 */

import * as THREE from 'three';
import {
  readTransform, rotationOps, scaleOps, appendOps, roundTransform, opText, compactOps,
} from './transform.js';
import { findPartAssignments } from './inspector.js';

const AXES = ['x', 'y', 'z'];
const COLORS = { x: '#f0605d', y: '#5ddc7a', z: '#5b9cff' };
const MODES = ['move', 'rotate', 'scale'];

/** Modes unitaires : ordre d'application et libellé affiché. */
const MODE_LABEL = { move: 'Déplacer', rotate: 'Tourner', scale: 'Redimensionner' };

export function createGizmo(ctx) {
  const {
    getScene, getCamera, getRenderer, getControls, getMesh,
    getSelectedPart,      // () => { name, part } | null
    getPartNodes,         // (name) => THREE.Object3D[]
    getCode,              // () => string
    codeEditor,           // textarea du code
    onCodeChange,         // (code) => void — resynchronise l'inspecteur
    rememberBefore,       // (code) => void — pousse l'état d'avant dans l'historique
    onApply,              // async (code, opts) => void
    onPreview,            // (code) => void — rendu optimiste pendant le glissement
    onSession,            // (code, opts) => void — après validation moteur
    status,
  } = ctx;

  const controls = getControls();          // OrbitControls de la vue 3D
  const canvas = document.getElementById('preview-canvas');
  const wrap = document.getElementById('preview-wrap');
  if (!canvas || !wrap) return { bind() {}, sync() {}, setMode() {}, getMode: () => 'move' };

  // --- overlay DOM ---------------------------------------------------------
  const overlay = document.createElement('div');
  overlay.className = 'gizmo';
  overlay.setAttribute('aria-hidden', 'false');
  wrap.appendChild(overlay);

  const modeBar = document.createElement('div');
  modeBar.className = 'gizmo-modes';
  modeBar.setAttribute('role', 'toolbar');
  modeBar.setAttribute('aria-label', 'Mode de transformation');
  wrap.appendChild(modeBar);

  const readout = document.createElement('div');
  readout.className = 'gizmo-readout';
  readout.hidden = true;
  wrap.appendChild(readout);

  let mode = 'move';
  let active = false;         // gizmo visible
  let screenPoint = null;     // centre projeté (px canvas)
  let transform = null;       // état lu du code
  let hoveredAxis = null;
  let dragging = null;        // état du glissement en cours
  let space = 1000;           // taille de l'objet sur l'écran (px), pour l'échelle

  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();

  // -------------------------------------------------------------------------
  // Modes
  // -------------------------------------------------------------------------
  for (const m of MODES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'gizmo-mode';
    btn.dataset.mode = m;
    btn.title = {
      move: 'Déplacer (G)', rotate: 'Tourner (R)', scale: 'Redimensionner (S)',
    }[m];
    btn.setAttribute('aria-label', MODE_LABEL[m]);
    btn.innerHTML = {
      move: '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M8 1.5v13M1.5 8h13M8 1.5 6 3.8M8 1.5 10 3.8M8 14.5 6 12.2M8 14.5 10 12.2M1.5 8 3.8 6M1.5 8 3.8 10M14.5 8 12.2 6M14.5 8 12.2 10"/></svg>',
      rotate: '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M13.5 8a5.5 5.5 0 1 1-2.2-4.4"/><path d="M13.8 1.6v3.2h-3.2"/></svg>',
      scale: '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2.5 13.5 13 3"/><path d="M8.5 2.5H13.5V7.5"/><path d="M7.5 13.5H2.5V8.5"/></svg>',
    }[m];
    btn.addEventListener('click', () => setMode(m));
    modeBar.appendChild(btn);
  }
  // Le mode par défaut doit apparaître sélectionné dès l'ouverture du panneau.
  for (const btn of modeBar.children) btn.classList.toggle('active', btn.dataset.mode === mode);

  function setMode(m) {
    if (!MODES.includes(m)) return;
    mode = m;
    for (const btn of modeBar.children) btn.classList.toggle('active', btn.dataset.mode === m);
    drawHandles();
    status?.('ready', `Mode ${MODE_LABEL[m].toLowerCase()}`);
  }

  // Raccourcis clavier : G, R, S — uniquement quand le canvas a le focus.
  canvas.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'g') { setMode('move'); e.preventDefault(); }
    else if (k === 'r') { setMode('rotate'); e.preventDefault(); }
    else if (k === 's') { setMode('scale'); e.preventDefault(); }
  });

  // -------------------------------------------------------------------------
  // Projection
  // -------------------------------------------------------------------------

  /**
   * Boîte englobante des mailles d'une pièce, en coordonnées MONDE Three.js.
   *
   * Attention : `Box3.expandByObject` utilise la matrice monde des nœuds, qui
   * peut être périmée (le GLB est rechargé à chaque évaluation). On force donc
   * la mise à jour des matrices avant de mesurer, sinon le cadre et le centre
   * du gizmo dérivent par rapport au modèle affiché.
   */
  function nodesBox(nodes) {
    const box = new THREE.Box3();
    const tmp = new THREE.Box3();
    for (const n of nodes) {
      if (!n.geometry) continue;
      n.updateWorldMatrix(true, false);
      if (!n.geometry.boundingBox) n.geometry.computeBoundingBox();
      tmp.copy(n.geometry.boundingBox).applyMatrix4(n.matrixWorld);
      box.union(tmp);
    }
    return box;
  }

  /** Projette un point monde (mètres) en pixels dans le canvas. */
  function project(vec3) {
    const v = vec3.clone().project(getCamera());
    const rect = canvas.getBoundingClientRect();
    return {
      x: (v.x * 0.5 + 0.5) * rect.width,
      y: (-v.y * 0.5 + 0.5) * rect.height,
      z: v.z,
    };
  }

  /** Rayon écran → point sur le plan passant par `origin` et face à la caméra. */
  function planePoint(clientX, clientY, origin) {
    const rect = canvas.getBoundingClientRect();
    pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, getCamera());
    const normal = getCamera().getWorldDirection(new THREE.Vector3()).negate();
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, origin);
    const hit = new THREE.Vector3();
    return raycaster.ray.intersectPlane(plane, hit) ? hit : null;
  }

  // -------------------------------------------------------------------------
  // Rendu des poignées
  // -------------------------------------------------------------------------

  function clearHandles() {
    overlay.innerHTML = '';
  }

  /** Calcule l'état affiché : centre écran, axes projetés, échelle des bras. */
  function measure() {
    const sel = getSelectedPart();
    if (!sel) return null;
    const nodes = getPartNodes(sel.name);
    if (!nodes.length) return null;
    getMesh()?.updateMatrixWorld(true);
    const box = nodesBox(nodes);
    if (box.isEmpty()) return null;

    const center = box.getCenter(new THREE.Vector3());     // mètres
    const size = box.getSize(new THREE.Vector3());
    const centerPx = project(center);
    if (centerPx.z > 1) return null;                       // derrière la caméra
    // Hors champ : inutile de dessiner un gizmo collé au bord (le cadre reste
    // visible, ce qui suffit à repérer l'objet).
    const rw = canvas.clientWidth;
    const rh = canvas.clientHeight;
    if (centerPx.x < -40 || centerPx.x > rw + 40 || centerPx.y < -40 || centerPx.y > rh + 40) return null;

    // Rayon écran : combien de pixels pour 1 mètre au niveau de l'objet ?
    const edgePx = project(center.clone().add(new THREE.Vector3(size.x / 2, 0, 0)));
    const pxPerMeter = Math.max(Math.hypot(edgePx.x - centerPx.x, edgePx.y - centerPx.y), 8) / Math.max(size.x / 2, 1e-6);

    // Bras : proportionnels à l'objet à l'écran, bornés pour rester utilisables.
    const radiusPx = Math.max(28, Math.min(90, Math.hypot(...Object.values(size)) * pxPerMeter * 0.28));
    return { box, center, size, centerPx, pxPerMeter, radiusPx };
  }

  /**
   * Extrémités des trois axes, en pixels.
   *
   * On part de la BOÎTE RÉELLE de l'objet (déjà tournée par le moteur) et on
   * projette ses arêtes : c'est la seule façon d'obtenir des poignées qui
   * collent à l'objet affiché. Reconstruire les axes depuis les angles serait
   * fragile (ordre des rotations, échelles négatives, transformations dans un
   * `def`…).
   */
  function axisEnds(m, t) {
    const box = m.box;
    const c = m.center;
    const sx = box.max.x - box.min.x;
    const sy = box.max.y - box.min.y;
    const sz = box.max.z - box.min.z;

    // Point « positif » de chaque axe, pris au milieu de la face +X/+Y/+Z.
    const anchors = {
      x: new THREE.Vector3(box.max.x, c.y, c.z),
      y: new THREE.Vector3(c.x, box.max.y, c.z),
      z: new THREE.Vector3(c.x, c.y, box.max.z),
    };
    const centerPx = project(c);
    const out = {};
    for (const a of AXES) {
      const tipPx = project(anchors[a]);
      let dx = tipPx.x - centerPx.x;
      let dy = tipPx.y - centerPx.y;
      let len = Math.hypot(dx, dy);
      if (len < 1) {
        // Axe vu « par la tranche » (perpendiculaire à l'écran) : on le rend
        // tout petit dans une direction stable pour qu'il reste saisissable.
        dx = 0;
        dy = a === 'y' ? -1 : 1;
        len = 1;
      }
      // On normalise, puis on applique le rayon de bras commun.
      const ux = dx / len;
      const uy = dy / len;
      out[a] = {
        x: centerPx.x + ux * m.radiusPx,
        y: centerPx.y + uy * m.radiusPx,
        ux, uy,
        // Direction monde de l'axe (pour convertir un glissement en delta).
        world: anchors[a].clone().sub(c).normalize(),
      };
    }
    return out;
  }

  /**
   * Remonte jusqu'à l'élément portant la classe demandée.
   * `closest()` n'existe que sur les éléments HTML : un `<path>` SVG (icône
   * d'une poignée) n'en dispose pas, et le glissement ne démarrerait jamais.
   */
  function closestWithClass(target, className) {
    let node = target;
    while (node && node !== document) {
      if (node.classList?.contains?.(className)) return node;
      node = node.parentNode;
    }
    return null;
  }

  function svgEl(tag, attrs) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    return el;
  }

  function drawHandles() {
    clearHandles();
    if (!active) return;
    const m = measure();
    if (!m) { readout.hidden = true; return; }

    const sel = getSelectedPart();
    const code = getCode();
    const part = sel ? findPartAssignments(code).find((p) => p.name === sel.name) : null;
    transform = part ? readTransform(code, part) : null;
    if (!transform) { overlay.innerHTML = ''; return; }

    const ends = axisEnds(m, transform);
    screenPoint = m.centerPx;

    // --- cadre de sélection (rectangle projeté de la boîte englobante) ------
    const corners = [];
    for (let i = 0; i < 8; i++) {
      corners.push(project(new THREE.Vector3(
        i & 1 ? m.box.max.x : m.box.min.x,
        i & 2 ? m.box.max.y : m.box.min.y,
        i & 4 ? m.box.max.z : m.box.min.z,
      )));
    }
    const xs = corners.map((c) => c.x);
    const ys = corners.map((c) => c.y);
    const pad = 6;
    const frame = document.createElement('div');
    frame.className = 'gizmo-frame';
    frame.style.left = `${Math.min(...xs) - pad}px`;
    frame.style.top = `${Math.min(...ys) - pad}px`;
    frame.style.width = `${Math.max(...xs) - Math.min(...xs) + pad * 2}px`;
    frame.style.height = `${Math.max(...ys) - Math.min(...ys) + pad * 2}px`;
    overlay.appendChild(frame);

    // --- centre ------------------------------------------------------------
    overlay.appendChild(makePin(m.centerPx.x, m.centerPx.y, 'center'));

    // --- anneau de rotation : repère visuel du mode « Tourner » -------------
    if (mode === 'rotate') {
      const ring = document.createElement('div');
      ring.className = 'gizmo-ring';
      const r = m.radiusPx * 1.35;
      ring.style.left = `${m.centerPx.x - r}px`;
      ring.style.top = `${m.centerPx.y - r}px`;
      ring.style.width = `${r * 2}px`;
      ring.style.height = `${r * 2}px`;
      overlay.appendChild(ring);
    }

    const svg = svgEl('svg', {
      class: 'gizmo-svg',
      width: wrap.clientWidth,
      height: wrap.clientHeight,
    });
    overlay.appendChild(svg);

    // --- lignes + poignées --------------------------------------------------
    for (const a of AXES) {
      const e = ends[a];
      const line = svgEl('line', {
        x1: m.centerPx.x, y1: m.centerPx.y, x2: e.x, y2: e.y,
        stroke: COLORS[a], 'stroke-width': 2, 'stroke-linecap': 'round',
        class: 'gizmo-axis', opacity: 0.9,
      });
      svg.appendChild(line);

      const handle = document.createElement('button');
      handle.type = 'button';
      handle.className = `gizmo-handle gizmo-handle--${mode}`;
      handle.dataset.axis = a;
      handle.style.left = `${e.x}px`;
      handle.style.top = `${e.y}px`;
      handle.style.setProperty('--axis-color', COLORS[a]);
      handle.title = `${MODE_LABEL[mode]} · axe ${a.toUpperCase()}`;
      handle.setAttribute('aria-label', `${MODE_LABEL[mode]} sur l'axe ${a.toUpperCase()}`);
      // Une petite flèche pour le déplacement, un rond pour la rotation, un
      // carré pour l'échelle : la forme suffit à reconnaître le mode.
      if (mode === 'rotate') {
        handle.innerHTML = `<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="${COLORS[a]}" stroke-width="1.6"><circle cx="10" cy="10" r="6"/><path d="M10 1.5v3M10 18.5v-3"/></svg>`;
      } else if (mode === 'scale') {
        handle.innerHTML = `<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="${COLORS[a]}" stroke-width="1.6"><rect x="4.5" y="4.5" width="11" height="11" rx="1.5"/></svg>`;
      } else {
        handle.innerHTML = `<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="${COLORS[a]}" stroke-width="1.6"><path d="M3 10h13M11 5l5 5-5 5"/></svg>`;
      }
      overlay.appendChild(handle);
    }

    readout.hidden = true;
  }

  function makePin(x, y, cls) {
    const pin = document.createElement('div');
    pin.className = `gizmo-pin ${cls}`;
    pin.style.left = `${x}px`;
    pin.style.top = `${y}px`;
    return pin;
  }

  // -------------------------------------------------------------------------
  // Glissement
  // -------------------------------------------------------------------------

  function onPointerDown(e) {
    const handle = closestWithClass(e.target, 'gizmo-handle');
    if (!handle || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();

    const sel = getSelectedPart();
    if (!sel || !transform) return;
    const m = measure();
    if (!m) return;

    const axis = handle.dataset.axis;
    const code = getCode();
    const part = findPartAssignments(code).find((p) => p.name === sel.name);
    if (!part) return;

    // On mémorise le code d'origine : Échap doit pouvoir revenir exactement à
    // l'état d'avant, sans empiler une annulation dans l'historique.
    dragging = {
      axis,
      startX: e.clientX,
      startY: e.clientY,
      startTransform: roundTransform(transform),   // arrondi : évite les résidus d'epsilon
      baseCode: code,
      partName: sel.name,
      moved: false,
      preview: null,
      // Point de référence pour convertir les pixels en unités monde.
      origin: m.center.clone(),
      // Centre de la géométrie en mm : c'est le pivot naturel d'une rotation.
      pivot: [m.center.x * 1000, m.center.y * 1000, m.center.z * 1000],
      originPx: project(m.center),
      pxPerMeter: m.pxPerMeter,
      axisDirPx: null,
    };

    // Direction écran de l'axe : sert à savoir si on tire « dans le bon sens ».
    const ends = axisEnds(m, transform);
    dragging.axisDirPx = { x: ends[axis].ux, y: ends[axis].uy };
    dragging.worldAxis = ends[axis].world;

    controls.enabled = false;
    document.body.classList.add('gizmo-dragging');
    handle.classList.add('active');
    readout.hidden = false;
    enableGlobalDrag();
  }

  function axisDeltaPx(dx, dy) {
    const d = dragging.axisDirPx;
    const len = Math.hypot(d.x, d.y);
    if (len < 1e-6) return 0;
    return (dx * d.x + dy * d.y) / len;   // projection du geste sur l'axe
  }

  function onPointerMove(e) {
    if (!dragging) return;
    const dx = e.clientX - dragging.startX;
    const dy = e.clientY - dragging.startY;
    if (!dragging.moved && Math.hypot(dx, dy) < 3) return;
    dragging.moved = true;

    const t = dragging.startTransform;
    const stepFree = e.shiftKey ? 8 : 1;

    if (mode === 'move') {
      // Pixels → mètres → millimètres. La scène Three.js est en mètres.
      const along = axisDeltaPx(dx, dy);
      const mm = (along / dragging.pxPerMeter) * 1000 * stepFree;
      const snapped = e.altKey ? Math.round(mm / 10) * 10 : mm;
      const pos = [...t.position];
      pos[AXES.indexOf(dragging.axis)] = t.position[AXES.indexOf(dragging.axis)] + snapped;
      dragging.preview = { ...t, position: pos };
    } else if (mode === 'rotate') {
      // 1 pixel ≈ 1°, comme dans la plupart des modeleurs 3D.
      const along = axisDeltaPx(dx, dy);
      const deg = along * stepFree;
      const snapped = e.altKey ? Math.round(deg / 15) * 15 : deg;
      const rot = [...t.rotation];
      rot[AXES.indexOf(dragging.axis)] = t.rotation[AXES.indexOf(dragging.axis)] + snapped;
      dragging.preview = { ...t, rotation: rot };
    } else {
      // Échelle : un glissement vers l'extérieur agrandit. On reste positif.
      const along = axisDeltaPx(dx, dy);
      const factor = Math.max(0.02, 1 + along * 0.006 * stepFree);
      const sc = [...t.scale];
      const raw = t.scale[AXES.indexOf(dragging.axis)] * factor;
      sc[AXES.indexOf(dragging.axis)] = e.altKey ? Math.round(raw * 10) / 10 : raw;
      dragging.preview = { ...t, scale: sc };
    }

    showReadout(dragging.preview);
    const code = buildCode(dragging);
    if (code) {
      dragging.preview_code = code;
      onPreview?.(code);
    }
  }

  function showReadout(t) {
    if (!dragging) return;
    const i = AXES.indexOf(dragging.axis);
    let text;
    if (mode === 'move') text = `${t.position[i].toFixed(1)} mm`;
    else if (mode === 'rotate') text = `${t.rotation[i].toFixed(1)}°`;
    else text = `×${t.scale[i].toFixed(2)}`;
    readout.textContent = `${dragging.axis.toUpperCase()} · ${text}`;
    readout.className = `gizmo-readout gizmo-readout--${dragging.axis}`;
  }

  /**
   * Code produit par le glissement : on repart TOUJOURS du code d'origine et on
   * ajoute les opérations, pour rester idempotent.
   */
  function buildCode(d) {
    const base = d.baseCode;
    const part = findPartAssignments(base).find((p) => p.name === d.partName);
    if (!part) return null;
    const t = d.startTransform;
    const target = d.preview;
    const pivot = d.startTransform.position;
    let code = base;

    if (mode === 'move') {
      // Arrondi au dixième de millimètre : au-delà, c'est du bruit de calcul
      // qui pollue le code sans rien apporter au modèle.
      const delta = target.position.map((v, i) => Math.round((v - t.position[i]) * 10) / 10);
      code = appendOps(code, d.partName, [opText('move', delta)]);
    } else if (mode === 'rotate') {
      const i = AXES.indexOf(d.axis);
      const delta = [0, 0, 0];
      delta[i] = Math.round((target.rotation[i] - t.rotation[i]) * 10) / 10;
      // La rotation doit tourner autour d'un point QUI APPARTIENT à l'objet.
      // Pour une pièce dont les transformations vivent dans un `def`, la
      // position lue n'est pas le centre de la géométrie : on utilise le
      // centre de la boîte projetée.
      code = appendOps(code, d.partName, rotationOps(delta, d.pivot || pivot));
    } else {
      // Une échelle autour du centre ne doit pas déplacer la pièce : on remet
      // la position finale explicitement, car le pivot est exprimé dans le
      // repère d'avant l'échelle.
      const i = AXES.indexOf(d.axis);
      const ratio = t.scale[i] >= 1e-6 ? target.scale[i] / t.scale[i] : target.scale[i];
      const s = [1, 1, 1];
      s[i] = Math.round(ratio * 1000) / 1000;
      code = appendOps(code, d.partName, scaleOps(s, d.pivot || pivot, target.position));
    }
    return code;
  }

  function onPointerUp() {
    if (!dragging) return;
    const d = dragging;
    dragging = null;
    disableGlobalDrag();
    controls.enabled = true;
    document.body.classList.remove('gizmo-dragging');
    document.querySelectorAll('.gizmo-handle.active').forEach((h) => h.classList.remove('active'));
    // Le focus est rendu à la vue 3D : les raccourcis (Ctrl+Z, G/R/S) restent
    // utilisables sans avoir à recliquer dans le canvas.
    canvas.focus({ preventScroll: true });

    if (!d.preview_code || JSON.stringify(d.preview) === JSON.stringify(d.startTransform)) {
      readout.hidden = true;
      // Rien n'a bougé : on remet l'état visuel d'origine au cas où.
      onPreview?.(d.baseCode);
      drawHandles();
      return;
    }

    readout.hidden = true;
    // L'éditeur doit refléter le glissement : c'est lui la source de vérité, et
    // l'inspecteur (donc le panneau de droite) se resynchronise à partir du code.
    // Le code est d'abord compacté (`move(0,0,200) | move(182,0,0)` devient
    // `move(182,0,200)`) : sinon l'inspecteur affiche la position du premier
    // `move` et semble ignorer le glissement.
    const finalCode = compactOps(d.preview_code, d.partName);
    // L'historique doit mémoriser l'état d'AVANT le glissement : on le pousse
    // ici, puis on demande à `onApply` de ne pas le refaire (le code de
    // l'éditeur est déjà le nouveau).
    rememberBefore?.(d.baseCode);
    codeEditor.value = finalCode;
    onCodeChange?.(finalCode);
    Promise.resolve(onApply?.(finalCode, { keepCamera: true, fromGizmo: true, remember: false }))
      .catch((err) => {
        // Le moteur a refusé (forme non fermée, etc.) : on revient à l'état
        // d'avant le glissement sans laisser une géométrie cassée à l'écran.
        onPreview?.(d.baseCode);
        status?.('error', 'Transformation refusée');
      });
    drawHandles();
  }

  function cancelDrag() {
    if (!dragging) return;
    const d = dragging;
    dragging = null;
    disableGlobalDrag();
    controls.enabled = true;
    document.body.classList.remove('gizmo-dragging');
    readout.hidden = true;
    onPreview?.(d.baseCode);
    drawHandles();
  }

  function enableGlobalDrag() {
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
  }

  function disableGlobalDrag() {
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerUp);
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && dragging) { e.preventDefault(); cancelDrag(); }
  });

  // -------------------------------------------------------------------------
  // Cycle de vie
  // -------------------------------------------------------------------------

  function sync() {
    const sel = getSelectedPart();
    active = !!sel;
    modeBar.hidden = !active;
    overlay.hidden = !active;
    // L'infobulle « Cliquez un objet » n'a plus de sens une fois un objet pris.
    document.getElementById('pick-hint')?.classList.toggle('hidden', active);
    if (!active) { overlay.innerHTML = ''; readout.hidden = true; return; }
    // Tant que la scène n'est pas prête (chargement), on n'affiche rien.
    if (!getMesh()) { overlay.innerHTML = ''; return; }
    drawHandles();
  }

  // Pendant la rotation de la caméra, le gizmo doit suivre : on redessine dans
  // la boucle de rendu (léger : quelques positions à projeter).
  let lastKey = '';
  function frame() {
    if (!active || dragging) return;
    const sel = getSelectedPart();
    if (!sel) return;
    const m = measure();
    if (!m) return;
    // Signature : si l'objet ou la caméra n'ont pas bougé, inutile de redessiner.
    const cam = getCamera();
    const key = [
      Math.round(m.centerPx.x), Math.round(m.centerPx.y), Math.round(m.radiusPx),
      cam.position.x.toFixed(3), cam.position.y.toFixed(3), cam.position.z.toFixed(3),
      cam.quaternion.w.toFixed(4), sel.name,
    ].join('|');
    if (key === lastKey) return;
    lastKey = key;
    drawHandles();
  }

  /**
   * Les poignées sont posées AU-DESSUS du canvas. Selon le navigateur, un
   * `pointerdown` sur un bouton superposé peut être remis au canvas (capture
   * implicite du pointeur, ou événements synthétiques pendant le test) : on
   * écoute donc au niveau du document et on filtre sur la cible réelle.
   */
  document.addEventListener('pointerdown', onPointerDown, true);
  canvas.addEventListener('pointermove', (e) => {
    // Survol : on met en avant l'axe sous le curseur.
    const handle = closestWithClass(e.target, 'gizmo-handle');
    const axis = handle?.dataset.axis || null;
    if (axis === hoveredAxis) return;
    hoveredAxis = axis;
    document.querySelectorAll('.gizmo-axis').forEach((l) => { l.style.opacity = '0.9'; });
    if (axis) {
      const line = [...document.querySelectorAll('.gizmo-svg line')][AXES.indexOf(axis)];
      if (line) line.style.opacity = '1';
    }
  });

  return {
    bind() { sync(); },
    sync,
    setMode,
    getMode: () => mode,
    frame,
    isDragging: () => !!dragging,
    modeBar,
  };
}
