/**
 * Sculta Studio — Navigation 3D « à la Blender »
 *
 * Ce que fait ce module :
 *   • caméra double : perspective (45°) et orthographique, bascule sans saut
 *     de taille apparente (touche 5, bouton Persp/Ortho, clic sur l'anneau) ;
 *   • vues alignées sur les axes du CODE (touche 1 = face, 3 = côté, 7 =
 *     dessus ; Maj ou Ctrl = vue opposée) avec une petite animation ;
 *   • gizmo d'orientation dans le coin de la vue : 6 bulles X/Y/Z (pleines =
 *     axe positif, creuses = axe négatif) qui suivent la caméra et se cliquent ;
 *   • cadre la sélection (touche « . ») ou tout le modèle (Origine).
 *
 * REPÈRE : les vues sont exprimées dans le repère Sculta — Z vers le haut,
 * +X = avant, +Y = gauche — et converties ici vers Three.js (Y vers le haut) :
 * (x, y, z)_sculta → (x, z, −y)_three. Aucun autre module ne fait ce calcul.
 */

import * as THREE from 'three';
import { AXIS_COLOR } from './axes.js';

export const VIEWS = {
  face:   { dir: [1, 0, 0],   label: 'Face (+X)' },
  back:   { dir: [-1, 0, 0],  label: 'Arrière (−X)' },
  right:  { dir: [0, -1, 0],  label: 'Côté droit (−Y)' },
  left:   { dir: [0, 1, 0],   label: 'Côté gauche (+Y)' },
  top:    { dir: [0, 0, 1],   label: 'Dessus (+Z)' },
  bottom: { dir: [0, 0, -1],  label: 'Dessous (−Z)' },
};

// Ordre d'affichage des bulles : + puis − pour chaque axe.
const BUBBLES = [
  ['face', 'X'], ['back', 'X'],
  ['right', 'Y'], ['left', 'Y'],
  ['top', 'Z'], ['bottom', 'Z'],
];

const scultaDirToThree = (d) => new THREE.Vector3(d[0], d[2], -d[1]);

/**
 * Direction caméra (Three) d'une vue alignée.
 *
 * Les vues Dessus/Dessous sont exactement verticales : le `lookAt` de
 * OrbitControls devient alors dégénéré (le « up » +Y est colinéaire à l'axe
 * de visée) et l'orientation à l'écran partait n'importe comment. On incline
 * la direction d'un millième de radian vers +Z Three : imperceptible, mais
 * l'image est stable et alignée comme dans Blender (X à droite, +Y dessus).
 */
function viewDir(name) {
  const v = VIEWS[name];
  const d = scultaDirToThree(v.dir);
  if (Math.abs(d.y) > 0.999) d.z += 0.0015;
  return d.normalize();
}

export function createViewNav(ctx) {
  const { wrap, controls, persp, ortho, getCamera, setCamera, onFrameSelected, onFrameAll, status, onViewChange, onKey5 } = ctx;

  const state = {
    projection: 'persp',
    viewName: null,       // dernière vue alignée demandée (face, top…)
    anim: null,
    bubbleEls: new Map(),
    projBtn: null,
    labelEl: null,
    lastLabel: '',
    lastQuat: '',
  };

  // -------------------------------------------------------------------------
  // DOM : bulles d'orientation + bascule de projection + libellé de vue
  // -------------------------------------------------------------------------
  const nav = document.createElement('div');
  nav.className = 'view-nav';
  nav.id = 'view-nav';

  const dial = document.createElement('div');
  dial.className = 'vn-dial';
  for (const [key, axis] of BUBBLES) {
    const v = VIEWS[key];
    const positive = v.dir.some((c) => c > 0);
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `vn-bubble vn-${axis.toLowerCase()} ${positive ? 'pos' : 'neg'}`;
    b.textContent = axis;
    b.style.setProperty('--c', AXIS_COLOR[axis.toLowerCase()]);
    b.title = `Vue : ${v.label}`;
    b.setAttribute('aria-label', `Vue ${v.label}`);
    b.addEventListener('click', (e) => { e.stopPropagation(); goView(key); });
    dial.appendChild(b);
    state.bubbleEls.set(key, b);
  }
  nav.appendChild(dial);

  const projBtn = document.createElement('button');
  projBtn.type = 'button';
  projBtn.className = 'vn-proj';
  projBtn.id = 'vn-proj';
  projBtn.textContent = 'Persp';
  projBtn.title = 'Basculer perspective / orthographique (5)';
  projBtn.setAttribute('aria-label', 'Basculer perspective / orthographique');
  projBtn.addEventListener('click', (e) => { e.stopPropagation(); toggleProjection(); });
  nav.appendChild(projBtn);
  state.projBtn = projBtn;
  wrap.appendChild(nav);

  const label = document.createElement('div');
  label.className = 'view-label';
  label.id = 'view-label';
  label.textContent = 'Vue libre';
  nav.appendChild(label);      // sous le cadran, dans le flux : jamais sur les boutons
  state.labelEl = label;

  // -------------------------------------------------------------------------
  // Projection (perspective ⇄ orthographique)
  // -------------------------------------------------------------------------
  function wrapAspect() {
    return persp.aspect || (wrap.clientWidth || 1) / (wrap.clientHeight || 1);
  }

  /** Hauteur du champ orthographique (en mètres), largeur déduite du ratio. */
  function setOrthoHeight(h) {
    const a = wrapAspect();
    const hh = Math.max(h, 1e-6) / 2;
    ortho.top = hh; ortho.bottom = -hh;
    ortho.left = -hh * a; ortho.right = hh * a;
    ortho.updateProjectionMatrix();
  }

  /** Mise à jour du ratio (fenêtre ou panneau redimensionné). */
  function resize(aspect) {
    persp.aspect = aspect;
    persp.updateProjectionMatrix();
    const h = Math.max(ortho.top - ortho.bottom, 1e-6);
    ortho.top = h / 2; ortho.bottom = -h / 2;
    ortho.left = -(h / 2) * aspect; ortho.right = (h / 2) * aspect;
    ortho.updateProjectionMatrix();
  }

  function updateProjBtn() {
    if (!state.projBtn) return;
    const isOrtho = state.projection === 'ortho';
    state.projBtn.textContent = isOrtho ? 'Ortho' : 'Persp';
    state.projBtn.classList.toggle('active', isOrtho);
  }

  function setProjection(kind, opts = {}) {
    if (kind !== 'ortho' && kind !== 'persp') return;
    if (kind === state.projection) { updateProjBtn(); return; }
    const from = getCamera();
    const to = kind === 'ortho' ? ortho : persp;
    const target = controls.target;
    const dir = from.position.clone().sub(target);
    const dist = Math.max(dir.length(), 1e-5);
    dir.normalize();

    if (!opts.seamless) {
      // Restauration d'un état : on recopie sans recalculer.
      to.position.copy(from.position);
      to.quaternion.copy(from.quaternion);
      if (to === ortho && !(ortho.top > ortho.bottom)) setOrthoHeight(2 * dist * Math.tan(THREE.MathUtils.degToRad(persp.fov / 2)));
    } else if (kind === 'ortho') {
      // Même taille apparente : hauteur = 2·d·tan(fov/2), zoom neutre.
      const h = 2 * dist * Math.tan(THREE.MathUtils.degToRad(persp.fov / 2));
      setOrthoHeight(h);
      ortho.zoom = 1;
      ortho.updateProjectionMatrix();
      ortho.position.copy(from.position);
      ortho.quaternion.copy(from.quaternion);
    } else {
      // Ortho → persp : on recule/avance pour conserver la même emprise.
      const h = (ortho.top - ortho.bottom) / Math.max(ortho.zoom, 1e-6);
      const dNew = h / (2 * Math.tan(THREE.MathUtils.degToRad(persp.fov / 2)));
      persp.position.copy(target).addScaledVector(dir, dNew);
      persp.quaternion.copy(from.quaternion);
    }

    state.projection = kind;
    setCamera(to);
    controls.update();
    updateProjBtn();
    state.lastLabel = '';
    state.lastQuat = '';
    onViewChange?.(state.viewName || 'free');
    status?.('ready', kind === 'ortho' ? 'Vue orthographique' : 'Vue perspective');
  }

  function toggleProjection() {
    setProjection(state.projection === 'persp' ? 'ortho' : 'persp', { seamless: true });
  }

  // -------------------------------------------------------------------------
  // Vues alignées + animation
  // -------------------------------------------------------------------------
  function goView(name, opts = {}) {
    const v = VIEWS[name];
    if (!v) return;
    const cam = getCamera();
    const target = controls.target;
    const dist = Math.max(cam.position.distanceTo(target), 1e-4);
    const p1 = target.clone().addScaledVector(viewDir(name), dist);
    // Orientation finale exacte : up = Y (comme OrbitControls), regard vers la cible.
    const tmp = new THREE.Object3D();
    tmp.up.set(0, 1, 0);
    tmp.position.copy(p1);
    tmp.lookAt(target);
    const q1 = tmp.quaternion.clone();

    state.anim = null;
    state.viewName = name;
    onViewChange?.(name);
    if (opts.instant) {
      cam.position.copy(p1);
      cam.quaternion.copy(q1);
      controls.enabled = true;
      controls.update();
      state.lastQuat = '';
      return;
    }
    state.anim = { t: 0, dur: 0.28, p0: cam.position.clone(), q0: cam.quaternion.clone(), p1, q1 };
    controls.enabled = false;
  }

  /** À appeler à chaque image : anime la caméra, met à jour gizmo et libellé. */
  function tick(dt) {
    const cam = getCamera();
    const a = state.anim;
    if (a) {
      a.t += Math.max(dt || 0, 0);
      const k = Math.min(1, a.t / a.dur);
      const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      cam.position.lerpVectors(a.p0, a.p1, e);
      cam.quaternion.slerpQuaternions(a.q0, a.q1, e);
      if (k >= 1) {
        cam.position.copy(a.p1);
        cam.quaternion.copy(a.q1);
        state.anim = null;
        controls.enabled = true;
        controls.update();
      }
    }
    updateBubbles(cam);
    updateLabel(cam);
  }

  function updateBubbles(cam) {
    const q = cam.quaternion;
    const key = `${q.x.toFixed(3)},${q.y.toFixed(3)},${q.z.toFixed(3)},${q.w.toFixed(3)}`;
    if (key === state.lastQuat) return;
    state.lastQuat = key;
    const inv = q.clone().invert();
    const v = new THREE.Vector3();
    for (const [name] of BUBBLES) {
      const el = state.bubbleEls.get(name);
      if (!el) continue;
      v.copy(scultaDirToThree(VIEWS[name].dir)).applyQuaternion(inv);
      el.style.left = `${50 + v.x * 32}px`;
      el.style.top = `${50 - v.y * 32}px`;
      el.style.zIndex = String(Math.round(60 + v.z * 40));
      el.style.opacity = v.z >= 0 ? '1' : '0.72';
    }
  }

  function viewNameOf(cam) {
    const toCam = cam.getWorldDirection(new THREE.Vector3()).negate();
    let best = null;
    let bestDot = 0.9995;
    for (const [name, v] of Object.entries(VIEWS)) {
      const d = scultaDirToThree(v.dir).normalize();
      const dot = toCam.dot(d);
      if (dot > bestDot) { bestDot = dot; best = name; }
    }
    return best;
  }

  function updateLabel(cam) {
    if (!state.labelEl) return;
    // La projection est déjà affichée par le bouton Persp/Ortho juste au-dessus.
    const name = viewNameOf(cam);
    const text = name ? VIEWS[name].label : 'Vue libre';
    if (text === state.lastLabel) return;
    state.lastLabel = text;
    state.labelEl.textContent = text;
  }

  // -------------------------------------------------------------------------
  // Instantanés (annuler / rétablir restaure aussi le cadrage)
  // -------------------------------------------------------------------------
  function snapshot() {
    const cam = getCamera();
    return {
      pos: cam.position.toArray(),
      target: controls.target.toArray(),
      projection: state.projection,
      zoom: ortho.zoom,
      height: ortho.top - ortho.bottom,
      near: cam.near,
      far: cam.far,
    };
  }

  function restore(s) {
    if (!s) return;
    const from = getCamera();
    const to = s.projection === 'ortho' ? ortho : persp;
    to.position.copy(from.position);
    to.quaternion.copy(from.quaternion);
    state.projection = s.projection === 'ortho' ? 'ortho' : 'persp';
    setCamera(to);
    if (to === ortho) {
      if (Number.isFinite(s.height) && s.height > 0) setOrthoHeight(s.height);
      ortho.zoom = Number.isFinite(s.zoom) && s.zoom > 0 ? s.zoom : 1;
      ortho.updateProjectionMatrix();
    }
    to.position.fromArray(s.pos);
    controls.target.fromArray(s.target);
    if (Number.isFinite(s.near)) to.near = s.near;
    if (Number.isFinite(s.far)) to.far = s.far;
    to.updateProjectionMatrix();
    controls.update();
    updateProjBtn();
    state.lastLabel = '';
    state.lastQuat = '';
  }

  // -------------------------------------------------------------------------
  // Clavier : pavé numérique Blender (1/3/7, opposé avec Maj ou Ctrl, 5 ortho)
  // -------------------------------------------------------------------------
  function bind() {
    document.addEventListener('keydown', (e) => {
      if (e.defaultPrevented) return;
      const t = e.target;
      const tag = t?.tagName || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t?.isContentEditable) return;
      if (document.querySelector('dialog[open]')) return;
      const opp = e.shiftKey || e.ctrlKey || e.metaKey;
      switch (e.code) {
        case 'Digit1': case 'Numpad1':
          e.preventDefault(); goView(opp ? 'back' : 'face'); break;
        case 'Digit3': case 'Numpad3':
          e.preventDefault(); goView(opp ? 'left' : 'right'); break;
        case 'Digit7': case 'Numpad7':
          e.preventDefault(); goView(opp ? 'bottom' : 'top'); break;
        case 'Digit5': case 'Numpad5':
          if (!e.ctrlKey && !e.metaKey) { e.preventDefault(); onKey5 ? onKey5() : toggleProjection(); }
          break;
        case 'Period': case 'NumpadDecimal':
          e.preventDefault(); onFrameSelected?.(); break;
        case 'Home':
          e.preventDefault(); onFrameAll?.(); break;
        default: break;
      }
    });
    resize(wrapAspect());
    updateProjBtn();
  }

  return {
    bind,
    tick,
    resize,
    setOrthoHeight,
    setProjection,
    toggleProjection,
    goView,
    snapshot,
    restore,
    getProjection: () => state.projection,
    isAnimating: () => !!state.anim,
  };
}
