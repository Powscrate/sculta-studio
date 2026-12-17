/**
 * Sculta Studio — Poignées de transformation « à la Blender »
 *
 * Principes, appris à la dure sur la version précédente :
 *
 *  1. REPÈRE UNIQUE. Sculta est en mm/Z-haut, Three.js en m/Y-haut. Toutes les
 *     conversions passent par `axes.js`. Confondre les deux faisait partir les
 *     objets « très loin ».
 *  2. VRAIE 3D, PAS DE PIXELS. Déplacer = intersection rayon/droite de l'axe.
 *     Tourner/redimensionner = intersection rayon/plan, puis angle ou rapport.
 *     Aucune conversion « pixels par mètre » approximative.
 *  3. VALEURS ABSOLUES. Le glissement écrit la position / l'angle / l'échelle
 *     VISÉS (recalculés depuis l'état de départ), jamais un cumul de deltas.
 *  4. UN SEUL AXE MIS EN AVANT. La poignée sous le curseur devient le geste en
 *     cours ; les autres s'effacent. Comme dans Blender, on ne se demande
 *     jamais quel axe on tient.
 *  5. MAJ = PLAN. En déplacement, Maj contraint au plan perpendiculaire à la
 *     caméra (geste libre, très intuitif). Sans Maj, on suit l'axe.
 */

import * as THREE from 'three';
import {
  readTransform, moveOps, translateOps, rotationOps, scaleOps,
  appendOps, roundTransform, opText, compactOps,
} from './transform.js';
import { findPartAssignments } from './inspector.js';
import { threeToSculta, unitFromCode, unitsPerMeter, AXIS_SCULTA, AXIS_THREE, AXIS_COLOR } from './axes.js';
import { axisParam, planeHit, signedAngle, scaleRatio, snapValue } from './gizmo-math.js';

const AXES = ['x', 'y', 'z'];
const MODES = ['move', 'rotate', 'scale'];
const MODE_LABEL = { move: 'Déplacer', rotate: 'Tourner', scale: 'Redimensionner' };
const MODE_HINT = {
  move: 'Glissez un axe · Maj = plan libre',
  rotate: 'Glissez un axe · Alt = 15°',
  scale: 'Glissez un axe · Alt = pas de 0,1',
};

export function createGizmo(ctx) {
  const {
    getCamera, getControls, getMesh,
    getSelectedPart,
    getCode, codeEditor,
    getUnit,            // () => unité choisie dans la barre d'outils
    onCodeChange, rememberBefore, onApply, onPreview, onLiveRefresh,
    onOutline,          // ('hide'|'show') — liseré de sélection
    status,
  } = ctx;

  const canvas = document.getElementById('preview-canvas');
  const wrap = document.getElementById('preview-wrap');
  if (!canvas || !wrap) return { sync() {}, setMode() {}, getMode: () => 'move', frame() {} };

  const controls = getControls();

  /**
   * Unité dans laquelle le CODE est écrit — la seule qui compte quand on
   * écrit `move(x,y,z)`. `units("…")` en tête du source est prioritaire (c'est
   * ce que le moteur lit), sinon c'est l'unité choisie dans la barre d'outils.
   * Lire la mauvaise ici, c'est le bug « l'objet saute au relâchement » : le
   * gizmo écrivait des millimètres dans un modèle en centimètres.
   */
  function currentUnit() {
    return unitFromCode(getCode(), (typeof getUnit === 'function' && getUnit()) || 'm');
  }

  // -------------------------------------------------------------------------
  // Overlay DOM
  // -------------------------------------------------------------------------
  const overlay = document.createElement('div');
  overlay.className = 'gizmo';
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

  const hint = document.createElement('div');
  hint.className = 'gizmo-hint';
  hint.hidden = true;
  wrap.appendChild(hint);

  let mode = 'move';
  let active = false;
  let dragging = null;
  let hovered = null;
  let transform = null;

  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();

  // -------------------------------------------------------------------------
  // Mode
  // -------------------------------------------------------------------------
  for (const m of MODES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'gizmo-mode';
    btn.dataset.mode = m;
    btn.title = `${MODE_LABEL[m]} (${m === 'move' ? 'G' : m === 'rotate' ? 'R' : 'S'})`;
    btn.setAttribute('aria-label', MODE_LABEL[m]);
    btn.innerHTML = {
      move: '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M8 1.5v13M1.5 8h13M8 1.5 6 3.8M8 1.5 10 3.8M8 14.5 6 12.2M8 14.5 10 12.2M1.5 8 3.8 6M1.5 8 3.8 10M14.5 8 12.2 6M14.5 8 12.2 10"/></svg>',
      rotate: '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M13.5 8a5.5 5.5 0 1 1-2.2-4.4"/><path d="M13.8 1.6v3.2h-3.2"/></svg>',
      scale: '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2.5 13.5 13 3"/><path d="M8.5 2.5H13.5V7.5"/><path d="M7.5 13.5H2.5V8.5"/></svg>',
    }[m];
    btn.addEventListener('click', () => setMode(m));
    modeBar.appendChild(btn);
  }
  for (const btn of modeBar.children) btn.classList.toggle('active', btn.dataset.mode === mode);

  function setMode(m) {
    if (!MODES.includes(m) || m === mode) return;
    mode = m;
    for (const btn of modeBar.children) btn.classList.toggle('active', btn.dataset.mode === m);
    lastKey = '';
    draw();
    status?.('ready', `Mode ${MODE_LABEL[m].toLowerCase()}`);
  }

  canvas.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'g') { setMode('move'); e.preventDefault(); }
    else if (k === 'r') { setMode('rotate'); e.preventDefault(); }
    else if (k === 's') { setMode('scale'); e.preventDefault(); }
  });

  // -------------------------------------------------------------------------
  // Mesure de l'objet
  // -------------------------------------------------------------------------

  function partNodes(name) {
    const out = [];
    const root = getMesh();
    root?.traverse((c) => {
      if (!c.isMesh) return;
      const n = c.name || '';
      if (n === name || n.startsWith(name + '.') || n.startsWith(name + '_mesh')) { out.push(c); return; }
      // Pièce importée : les mailles vivent sous un GROUPE portant le nom.
      let p = c.parent;
      while (p && p !== root) {
        if (p.name === name) { out.push(c); return; }
        p = p.parent;
      }
    });
    return out;
  }

  /** Boîte monde (Three, mètres) d'une liste de mailles. */
  function worldBox(nodes) {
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

  function project(v3) {
    const p = v3.clone().project(getCamera());
    const rect = canvas.getBoundingClientRect();
    return { x: (p.x * 0.5 + 0.5) * rect.width, y: (-p.y * 0.5 + 0.5) * rect.height, z: p.z };
  }

  /** Rayon monde depuis des coordonnées client. */
  function rayFromEvent(e) {
    const rect = canvas.getBoundingClientRect();
    ndc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    ndc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(ndc, getCamera());
    const { origin, direction } = raycaster.ray;
    return { origin: [origin.x, origin.y, origin.z], dir: [direction.x, direction.y, direction.z] };
  }

  /**
   * Géométrie d'affichage : centre, boîte et longueur des bras.
   * Les bras ont une longueur écran constante, ce qui les rend saisissables
   * quelle que soit la taille de l'objet.
   */
  function measure() {
    const sel = getSelectedPart();
    if (!sel) return null;
    const nodes = partNodes(sel.name);
    if (!nodes.length) return null;
    getMesh()?.updateMatrixWorld(true);
    const box = worldBox(nodes);
    if (box.isEmpty()) return null;

    const center = box.getCenter(new THREE.Vector3());
    const centerPx = project(center);
    if (centerPx.z > 1) return null;

    // Rayon écran : on projette un point décalé d'un dixième de la taille.
    const size = box.getSize(new THREE.Vector3());
    const unit = Math.max(size.x, size.y, size.z) * 0.5 || 0.1;
    const edge = project(center.clone().add(new THREE.Vector3(unit, 0, 0)));
    const pxPerUnit = Math.max(Math.hypot(edge.x - centerPx.x, edge.y - centerPx.y), 6) / unit;

    const arm = Math.max(46, Math.min(96, 46 + pxPerUnit * unit * 0.22));
    return { box, center, centerPx, pxPerUnit, arm, nodes, size };
  }

  /** Extrémités écran des trois axes, orientées selon la rotation de l'objet. */
  function axisEnds(m, t) {
    const center = m.center;
    const out = {};
    const rotMatrix = rotationToThreeMatrix((t && t.rotation) || [0, 0, 0]);

    for (const a of AXES) {
      // Direction de l'axe dans le repère Sculta, tournée par la rotation de
      // l'objet, puis convertie dans le repère Three.
      // Attention : `multiply` modifie le vecteur en place. AXIS_THREE est une
      // constante partagée — on la copie, sinon la deuxième image part dans le
      // décor (et les axes deviennent n'importe quoi).
      const dirWorld = AXIS_THREE[a].clone().applyMatrix4(rotMatrix).normalize();
      const tip = center.clone().addScaledVector(dirWorld, m.arm / m.pxPerUnit);
      const topPx = project(tip);
      let dx = topPx.x - m.centerPx.x;
      let dy = topPx.y - m.centerPx.y;
      let len = Math.hypot(dx, dy);

      if (len < 4) {
        // Axe perpendiculaire à l'écran : on lui donne une direction stable
        // pour qu'il reste visible et saisissable.
        const fallback = { x: a === 'x' ? 1 : -0.6, y: a === 'z' ? -1 : 0.35 };
        dx = fallback.x;
        dy = fallback.y;
        len = Math.hypot(dx, dy);
      }
      out[a] = {
        ux: dx / len,
        uy: dy / len,
        x: m.centerPx.x + (dx / len) * m.arm,
        y: m.centerPx.y + (dy / len) * m.arm,
        dirWorld,
      };
    }
    return out;
  }

  /**
   * Rotation Sculta (degrés, X→Y→Z) → matrice Three.
   * Le repère de l'objet tourne dans le monde Sculta ; on travaille donc dans
   * ce repère puis on convertit les directions avec AXIS_THREE.
   */
  function rotationToThreeMatrix(rot) {
    const [rx, ry, rz] = rot.map((d) => (d * Math.PI) / 180);
    return new THREE.Matrix4()
      .multiply(new THREE.Matrix4().makeRotationX(rx))
      .multiply(new THREE.Matrix4().makeRotationY(ry))
      .multiply(new THREE.Matrix4().makeRotationZ(rz));
  }

  // -------------------------------------------------------------------------
  // Dessin
  // -------------------------------------------------------------------------

  function svgEl(tag, attrs) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    return el;
  }

  function closestWithClass(target, cls) {
    let n = target;
    while (n && n !== document) {
      if (n.classList?.contains?.(cls)) return n;
      n = n.parentNode;
    }
    return null;
  }

  let lastKey = '';

  function draw() {
    overlay.innerHTML = '';
    if (!active) return;
    const m = measure();
    if (!m) { readout.hidden = true; hint.hidden = true; return; }

    const sel = getSelectedPart();
    const part = findPartAssignments(getCode()).find((p) => p.name === sel.name);
    transform = part ? readTransform(getCode(), part) : null;
    if (!transform) { overlay.innerHTML = ''; return; }

    // Cadre projeté de la boîte englobante.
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
    const pad = 5;
    const frame = document.createElement('div');
    frame.className = 'gizmo-frame';
    frame.style.left = `${Math.min(...xs) - pad}px`;
    frame.style.top = `${Math.min(...ys) - pad}px`;
    frame.style.width = `${Math.max(...xs) - Math.min(...xs) + pad * 2}px`;
    frame.style.height = `${Math.max(...ys) - Math.min(...ys) + pad * 2}px`;
    overlay.appendChild(frame);

    // Pivot.
    const pin = document.createElement('div');
    pin.className = 'gizmo-pin';
    pin.style.left = `${m.centerPx.x}px`;
    pin.style.top = `${m.centerPx.y}px`;
    overlay.appendChild(pin);

    const ends = axisEnds(m, transform || { rotation: [0, 0, 0] });
    const svg = svgEl('svg', { class: 'gizmo-svg', width: wrap.clientWidth, height: wrap.clientHeight });
    overlay.appendChild(svg);

    for (const a of AXES) {
      const e = ends[a];
      const dim = hovered && hovered !== a ? ' dim' : '';
      const line = svgEl('line', {
        x1: m.centerPx.x, y1: m.centerPx.y, x2: e.x, y2: e.y,
        stroke: AXIS_COLOR[a], 'stroke-width': hovered === a ? 2.6 : 1.8,
        'stroke-linecap': 'round', class: `gizmo-axis${dim}`,
      });
      svg.appendChild(line);

      const handle = document.createElement('button');
      handle.type = 'button';
      handle.className = `gizmo-handle gizmo-handle--${mode}${dim}`;
      handle.dataset.axis = a;
      handle.dataset.u = e.ux;
      handle.dataset.v = e.uy;
      handle.style.left = `${e.x}px`;
      handle.style.top = `${e.y}px`;
      handle.style.setProperty('--axis-color', AXIS_COLOR[a]);
      handle.title = `${MODE_LABEL[mode]} · ${a.toUpperCase()}`;
      handle.setAttribute('aria-label', `${MODE_LABEL[mode]} sur l'axe ${a.toUpperCase()}`);
      handle.innerHTML = handleIcon(a);
      overlay.appendChild(handle);
    }

    hint.hidden = false;
    hint.textContent = MODE_HINT[mode];
    // La signature évite de reconstruire le DOM à chaque image : sans ça, le
    // bouton sous le curseur serait détruit pendant le survol.
    lastKey = keyOf(m, ends);
  }

  function keyOf(m, ends) {
    const c = getCamera();
    return [
      Math.round(m.centerPx.x), Math.round(m.centerPx.y), Math.round(m.arm),
      c.position.x.toFixed(2), c.position.y.toFixed(2), c.position.z.toFixed(2),
      AXES.map((a) => `${Math.round(ends[a].x)},${Math.round(ends[a].y)}`).join(';'),
      mode, getSelectedPart()?.name || '',
      hovered || '',
    ].join('|');
  }

  function handleIcon(a) {
    const color = AXIS_COLOR[a];
    if (mode === 'rotate') {
      return `<svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="${color}" stroke-width="1.6"><circle cx="10" cy="10" r="6.2"/><path d="M10 1.6v2.6M10 18.4v-2.6M1.6 10h2.6M18.4 10h-2.6"/></svg>`;
    }
    if (mode === 'scale') {
      return `<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="${color}" stroke-width="1.7"><rect x="4.6" y="4.6" width="10.8" height="10.8" rx="1.4"/><path d="M10 7.4v5.2M7.4 10h5.2" stroke-width="1.1"/></svg>`;
    }
    return `<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="${color}" stroke-width="1.7"><path d="M3.4 10h12.2M10.6 5l5 5-5 5"/></svg>`;
  }

  // -------------------------------------------------------------------------
  // Survol
  // -------------------------------------------------------------------------
  function onHover(e) {
    if (dragging) return;
    const handle = closestWithClass(e.target, 'gizmo-handle');
    const axis = handle?.dataset.axis || null;
    if (axis === hovered) return;
    hovered = axis;
    lastKey = '';
    draw();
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
    const baseCode = getCode();
    const part = findPartAssignments(baseCode).find((p) => p.name === sel.name);
    if (!part) return;

    const start = roundTransform(transform);
    const ray = rayFromEvent(e);

    // Point de référence du geste, dans l'unité DU MODÈLE : c'est cette valeur
    // qui sera écrite dans le code (`move`, `scale`, `rot`). La convertir dans
    // la mauvaise unité multipliait le geste par 10 (ou 100).
    const unit = currentUnit();
    const pivotSculta = threeToSculta(m.center, unit);
    const axisDirThree = axisEnds(m, transform)[axis].dirWorld;
    const axisDir = [axisDirThree.x, axisDirThree.y, axisDirThree.z];
    const normal = axisDir.slice();          // normale du plan de rotation

    let reference = null;
    if (mode === 'move') {
      reference = axisParam({ pivot: [m.center.x, m.center.y, m.center.z], axisDir, rayOrigin: ray.origin, rayDir: ray.dir });
      if (reference === null) { status?.('error', 'Axe aligné avec la caméra : tournez la vue'); return; }
    } else {
      const hit = planeHit({ pivot: [m.center.x, m.center.y, m.center.z], normal, rayOrigin: ray.origin, rayDir: ray.dir });
      if (!hit) { status?.('error', 'Plan vu de la tranche : tournez la vue'); return; }
      reference = hit;
    }

    dragging = {
      axis, mode, start, baseCode, partName: sel.name,
      unit,
      pivotThree: m.center.clone(),
      pivotSculta,
      axisDir, normal,
      axisScreen: { ux: +handle.dataset.u, uy: +handle.dataset.v },
      reference,
      lastValue: 0,
      preview: null,
      previewCode: null,
      moved: false,
    };

    controls.enabled = false;
    // Le liseré de sélection est calculé sur la géométrie validée : pendant le
    // geste il resterait figé au mauvais endroit. On le masque, le cadre du
    // gizmo prend le relais.
    onOutline?.('hide');
    document.body.classList.add('gizmo-dragging');
    handle.classList.add('active');
    readout.hidden = false;
    window.addEventListener('pointermove', onDragMove);
    window.addEventListener('pointerup', onDragEnd);
    window.addEventListener('pointercancel', onDragEnd);
  }

  function onDragMove(e) {
    if (!dragging) return;
    const d = dragging;
    const ray = rayFromEvent(e);

    // --- Déplacement -> plan libre, sans Maj = axe ------------------------
    if (d.mode === 'move') {
      let delta;      // mm Sculta
      if (e.shiftKey) {
        // Plan perpendiculaire à la caméra, passant par le pivot.
        const camDir = getCamera().getWorldDirection(new THREE.Vector3());
        const n = [camDir.x, camDir.y, camDir.z];
        const hit = planeHit({ pivot: [d.pivotThree.x, d.pivotThree.y, d.pivotThree.z], normal: n, rayOrigin: ray.origin, rayDir: ray.dir });
        if (!hit) return;
        const startHit = d.freeStart;
        if (!startHit) { d.freeStart = hit; return; }
        // Conversion de la différence monde → mm Sculta.
        const dv = [hit[0] - startHit[0], hit[1] - startHit[1], hit[2] - startHit[2]];
        delta = threeToSculta(new THREE.Vector3(dv[0], dv[1], dv[2]), d.unit);
      } else {
        const t = axisParam({ pivot: [d.pivotThree.x, d.pivotThree.y, d.pivotThree.z], axisDir: d.axisDir, rayOrigin: ray.origin, rayDir: ray.dir });
        if (t === null) return;
        // `t` est en MÈTRES (repère Three). On le traduit dans l'unité du
        // modèle : le signe et l'axe changent au passage, seul le module est
        // converti (cm → ×100, mm → ×1000).
        const along = (t - d.reference) * unitsPerMeter(d.unit);
        const dir = AXIS_SCULTA[d.axis];
        delta = [dir[0] * along, dir[1] * along, dir[2] * along];
        // Pas de quantification : un demi-degré de souris doit rester fluide.
        // Alt = pas franc (1 mm / 1 cm selon l'unité).
        const step = d.unit === 'mm' ? 1 : 0.1;
        delta = delta.map((v) => Math.round(v * 1000) / 1000);
        if (e.altKey) delta = delta.map((v) => Math.round(v / step) * step);
      }
      const target = d.start.position.map((v, i) => v + delta[i]);
      d.preview = { ...d.start, position: target };
      d.newValue = target[AXES.indexOf(d.axis)];
      updateReadout();
      buildPreview();
      return;
    }

    // --- Rotation / échelle : intersection du plan, puis angle/rapport ----
    const hit = planeHit({
      pivot: [d.pivotThree.x, d.pivotThree.y, d.pivotThree.z],
      normal: d.normal, rayOrigin: ray.origin, rayDir: ray.dir,
    });
    if (!hit) return;

    if (d.mode === 'rotate') {
      const normalThree = new THREE.Vector3(d.normal[0], d.normal[1], d.normal[2]);
      // Référence = point d'intersection au moment du clic. S'il est confondu
      // avec le pivot (plan vu de biais, clic près du centre), on prend le bras
      // de l'axe comme direction de départ : l'angle reste mesurable.
      let refPoint = d.reference;
      const v1raw = new THREE.Vector3().subVectors(new THREE.Vector3(...refPoint), d.pivotThree);
      if (v1raw.lengthSq() < 1e-10) {
        refPoint = d.pivotThree.clone().addScaledVector(
          new THREE.Vector3(d.axisDir[0], d.axisDir[1], d.axisDir[2]), 1).toArray();
      }
      const v1 = new THREE.Vector3().subVectors(new THREE.Vector3(...refPoint), d.pivotThree);
      const v2 = new THREE.Vector3().subVectors(new THREE.Vector3(...hit), d.pivotThree);
      if (v2.lengthSq() < 1e-12) return;
      let deg = (signedAngle(v1.toArray(), v2.toArray(), normalThree.toArray()) * 180) / Math.PI;
      if (e.altKey) deg = Math.round(deg / 15) * 15;
      else deg = Math.round(deg * 10) / 10;

      const i = AXES.indexOf(d.axis);
      const rot = [...d.start.rotation];
      rot[i] = d.start.rotation[i] + deg;
      d.preview = { ...d.start, rotation: rot };
      d.angle = deg;
      updateReadout();
      buildPreview();
      return;
    }

    // --- Échelle ---------------------------------------------------------
    const ratio = scaleRatio(d.reference, hit, [d.pivotThree.x, d.pivotThree.y, d.pivotThree.z]);
    const i = AXES.indexOf(d.axis);
    const target = [...d.start.scale];
    target[i] = Math.max(0.02, d.start.scale[i] * ratio);
    if (e.altKey) target[i] = Math.round(target[i] * 10) / 10;
    else target[i] = Math.round(target[i] * 100) / 100;
    d.preview = { ...d.start, scale: target };
    d.ratio = target[i];
    updateReadout();
    buildPreview();
  }

  /** Direction de l'axe (repère Three) → repère Sculta (mm). */
  function axisDirToThree(i) {
    if (i === 0) return new THREE.Vector3(1, 0, 0);
    if (i === 1) return new THREE.Vector3(0, 0, -1);
    return new THREE.Vector3(0, 1, 0);
  }

  function updateReadout() {
    if (!dragging?.preview) return;
    const i = AXES.indexOf(dragging.axis);
    const a = dragging.axis.toUpperCase();
    let text;
    // Valeur ABSOLUE lue dans l'unité du modèle, plus le déplacement du geste :
    // on voit à la fois où l'objet est et de combien on vient de le bouger.
    if (dragging.mode === 'move') {
      const unit = dragging.unit;
      const moved = round1(dragging.preview.position[i] - dragging.start.position[i]);
      text = `${a} · ${round1(dragging.preview.position[i])} ${unit}  (${moved >= 0 ? '+' : ''}${moved})`;
    }
    else if (dragging.mode === 'rotate') text = `${a} · ${round1(dragging.preview.rotation[i])}°`;
    else text = `${a} · ×${Number(dragging.preview.scale[i]).toFixed(2)}`;
    readout.textContent = text;
    readout.className = `gizmo-readout gizmo-readout--${dragging.axis}`;
    readout.hidden = false;
    // Affiché AU-DESSUS DU PIVOT, pas en haut de la vue : la barre d'outils
    // (Orbit / Créer) le recouvrait, et on ne voyait donc pas les chiffres.
    const pin = overlay.querySelector('.gizmo-pin');
    if (pin) {
      readout.style.left = `${pin.offsetLeft}px`;
      readout.style.top = `${pin.offsetTop - 34}px`;
    }
  }

  function round1(v) {
    const r = Math.round(v * 10) / 10;
    return String(Object.is(r, -0) ? 0 : r).replace('.', ',');
  }

  /**
   * Code correspondant à l'état visé, construit TOUJOURS depuis le code de
   * départ (jamais depuis le résultat précédent) : glisser, revenir en arrière
   * puis repartir ne peut pas dériver.
   */
  function buildPreview() {
    const d = dragging;
    const t = d.start;
    const target = d.preview;
    let ops = [];

    if (d.mode === 'move') {
      const delta = target.position.map((v, i) => Math.round((v - t.position[i]) * 10) / 10);
      ops = translateOps(delta);
    } else if (d.mode === 'rotate') {
      const i = AXES.indexOf(d.axis);
      const delta = [0, 0, 0];
      delta[i] = d.angle;
      ops = rotationOps(delta, d.pivotSculta);
    } else {
      const i = AXES.indexOf(d.axis);
      const ratio = t.scale[i] ? target.scale[i] / t.scale[i] : 1;
      const s = [1, 1, 1];
      s[i] = Math.round(ratio * 1000) / 1000;
      // Le dernier `move` doit ramener l'objet EXACTEMENT sur son centre
      // courant, exprimé dans l'unité du modèle : c'est la seule valeur que
      // `move(-c) | scale | move(?)` remet en place sans glissement. Utiliser
      // la position « déclarée » du code à la place déplaçait l'objet dès que
      // la géométrie réelle et cette position différaient (objet déjà tourné,
      // primitive non centrée) — le fameux « il resize puis il se déplace ».
      ops = scaleOps(s, d.pivotSculta, d.pivotSculta);
    }

    const code = compactOps(appendOps(d.baseCode, d.partName, ops), d.partName);
    d.previewCode = code;
    d.moved = true;
    onPreview?.(code, { pivotThree: d.pivotThree, start: t, target });
    // L'inspecteur affiche la position en direct : c'est ce qui donne le
    // sentiment de « contrôle total » pendant le geste. On lui passe
    // explicitement le code proposé — pendant le glissement, l'éditeur contient
    // encore l'état de départ.
    onLiveRefresh?.(code);
  }

  function onDragEnd() {
    if (!dragging) return;
    const d = dragging;
    dragging = null;
    window.removeEventListener('pointermove', onDragMove);
    window.removeEventListener('pointerup', onDragEnd);
    window.removeEventListener('pointercancel', onDragEnd);
    controls.enabled = true;
    document.body.classList.remove('gizmo-dragging');
    document.querySelectorAll('.gizmo-handle.active').forEach((h) => h.classList.remove('active'));
    readout.hidden = true;
    canvas.focus({ preventScroll: true });

    if (!d.moved || !d.previewCode) {
      onOutline?.('show');
      onPreview?.(null);
      lastKey = '';
      draw();
      return;
    }

    const finalCode = compactOps(d.previewCode, d.partName);
    rememberBefore?.(d.baseCode);
    codeEditor.value = finalCode;
    onCodeChange?.(finalCode);
    onPreview?.(null);          // le GLB validé prend le relais
    onOutline?.('show');
    onApply?.(finalCode, { keepCamera: true, fromGizmo: true, remember: false })
      ?.catch?.(() => {
        codeEditor.value = d.baseCode;
        onCodeChange?.(d.baseCode);
        status?.('error', 'Transformation refusée par le moteur');
      });
    lastKey = '';
    draw();
  }

  function cancelDrag() {
    if (!dragging) return;
    const d = dragging;
    dragging = null;
    window.removeEventListener('pointermove', onDragMove);
    window.removeEventListener('pointerup', onDragEnd);
    window.removeEventListener('pointercancel', onDragEnd);
    controls.enabled = true;
    document.body.classList.remove('gizmo-dragging');
    readout.hidden = true;
    onPreview?.(null);
    lastKey = '';
    draw();
    void d;
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && dragging) { e.preventDefault(); cancelDrag(); }
    // Blender : X / Y / Z pendant un déplacement verrouillent l'axe.
    if (dragging && ['x', 'y', 'z'].includes(e.key.toLowerCase())) {
      const a = e.key.toLowerCase();
      if (dragging.axis !== a) {
        dragging.axis = a;
        const i = AXES.indexOf(a);
        dragging.axisDir = axisDirToThree(i).toArray();
        dragging.normal = dragging.axisDir.slice();
        dragging.reference = null;
        dragging.moved = false;
      }
    }
  });

  // -------------------------------------------------------------------------
  // Cycle de vie
  // -------------------------------------------------------------------------
  function sync() {
    const sel = getSelectedPart();
    const wasActive = active;
    // Une pièce masquée n'est pas manipulable : ses poignées disparaissent.
    active = !!sel && !!getMesh() && !(sel && ctx.isPartHidden?.(sel.name));
    modeBar.hidden = !active;
    hint.hidden = !active;
    overlay.hidden = !active;
    document.getElementById('pick-hint')?.classList.toggle('hidden', !!sel);
    if (!active) {
      overlay.innerHTML = '';
      readout.hidden = true;
      hint.hidden = true;
      return;
    }
    if (!wasActive) lastKey = '';
    draw();
  }

  // Écoute sur le CANVAS (phase de capture) : les poignées sont des enfants de
  // `.preview-wrap`, donc leurs événements remontent jusqu'ici — et les clics
  // dans le panneau ne nous concernent pas.
  canvas.parentElement.addEventListener('pointerdown', onPointerDown, true);
  canvas.addEventListener('pointermove', onHover);

  let frameCount = 0;
  function frame() {
    if (!active || dragging) return;
    // Redessiner seulement si la caméra ou l'objet a bougé.
    const m = measure();
    if (!m) return;
    const ends = axisEnds(m, transform || { rotation: [0, 0, 0] });
    const k = keyOf(m, ends);
    if (k === lastKey) return;
    lastKey = k;
    draw();
    if (++frameCount > 1e6) frameCount = 0;   // évite un compteur infini
  }

  return { sync, setMode, getMode: () => mode, frame, isDragging: () => !!dragging };
}
