/**
 * Sculta Studio — Séparateurs redimensionnables
 *
 * Deux volets ajustables à la souris (et au clavier) :
 *   • le panneau de gauche (exemples + éditeur de code) ;
 *   • le panneau de droite (inspecteur d'objets).
 *
 * Les largeurs sont mémorisées dans le navigateur : on retrouve sa mise en
 * page au rechargement. Le canvas 3D est prévenu à chaque changement pour
 * rester parfaitement proportionné.
 */

const STORAGE_KEY = 'sculta.layout.v1';
const DEFAULTS = { left: 430, inspector: 370 };
const LIMITS = {
  left: { min: 280, max: 720 },
  inspector: { min: 280, max: 620 },
};

export function createResizers(ctx) {
  const { onResize } = ctx;
  const leftPanel = document.querySelector('.panel-left');
  const inspector = document.getElementById('inspector');
  const rightCol = document.getElementById('right-col');
  const gutterLeft = document.getElementById('gutter-left');
  const gutterRight = document.getElementById('gutter-right');
  const split = document.querySelector('.split');

  let state = { ...DEFAULTS };
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (saved && Number.isFinite(saved.left)) state.left = saved.left;
    if (saved && Number.isFinite(saved.inspector)) state.inspector = saved.inspector;
  } catch (_) { /* stockage indisponible : on garde les valeurs par défaut */ }

  /* Largeur minimale réservée à la vue 3D : en dessous, elle devient inutile. */
  const CENTER_MIN = 380;
  const GUTTERS = 12; // les deux séparateurs (6 px chacun)

  /** Applique une mise en page et prévient la vue 3D. */
  function apply(opts = {}) {
    const clamp = (v, l) => Math.max(l.min, Math.min(l.max, v));
    state.left = clamp(state.left, LIMITS.left);
    state.inspector = clamp(state.inspector, LIMITS.inspector);

    // Sur une fenêtre étroite, les deux volets ne doivent pas étouffer la 3D :
    // on retire la place manquante au volet de gauche, puis à l'inspecteur.
    // Ces valeurs restent *effectives* : la préférence mémorisée n'est pas
    // touchée, donc la mise en page d'origine revient dès qu'on élargit.
    let effLeft = state.left;
    let effRight = state.inspector;
    const available = split ? split.clientWidth : window.innerWidth;
    const shown = rightCol ? effRight : 0;
    const overflow = effLeft + shown + CENTER_MIN + GUTTERS - available;
    if (overflow > 0) {
      const takeLeft = Math.min(overflow, Math.max(0, effLeft - LIMITS.left.min));
      effLeft -= takeLeft;
      const rest = overflow - takeLeft;
      if (rest > 0 && shown > 0) effRight = Math.max(LIMITS.inspector.min, effRight - rest);
    }

    if (leftPanel) leftPanel.style.width = `${effLeft}px`;
    if (rightCol) rightCol.style.width = `${effRight}px`;

    // Le canvas doit se recalculer : sans ça il garde son ancien ratio.
    requestAnimationFrame(() => onResize?.());

    if (opts.persist !== false) {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (_) {}
    }
  }

  /**
   * Rend un séparateur glissable.
   * @param {HTMLElement} el
   * @param {'left'|'inspector'} which
   * @param {1|-1} direction  +1 = agrandir en tirant vers la droite
   */
  function makeDraggable(el, which, direction) {
    if (!el) return;
    let startX = 0;
    let startWidth = 0;
    let dragging = false;

    const onDown = (e) => {
      if (e.button !== 0) return;
      dragging = true;
      startX = e.clientX;
      startWidth = state[which];
      el.classList.add('dragging');
      document.body.classList.add('resizing-col');
      el.setPointerCapture?.(e.pointerId);
      e.preventDefault();
    };

    const onMove = (e) => {
      if (!dragging) return;
      const delta = (e.clientX - startX) * direction;
      state[which] = startWidth + delta;
      apply({ persist: false });
    };

    const onUp = (e) => {
      if (!dragging) return;
      dragging = false;
      el.classList.remove('dragging');
      document.body.classList.remove('resizing-col');
      el.releasePointerCapture?.(e.pointerId);
      el.blur();        // évite le liseré de focus après un glisser souris
      apply();          // on persiste une seule fois, à la fin du glissement
    };

    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);

    // Double-clic : retrouver la largeur par défaut
    el.addEventListener('dblclick', () => {
      state[which] = DEFAULTS[which];
      apply();
    });

    // Clavier : flèches (accessibilité)
    el.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 40 : 10;
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      const dir = e.key === 'ArrowRight' ? 1 : -1;
      state[which] += dir * step * direction;
      apply();
      e.preventDefault();
    });
  }

  function bind() {
    makeDraggable(gutterLeft, 'left', 1);        // tirer à droite agrandit la gauche
    makeDraggable(gutterRight, 'inspector', -1); // tirer à gauche agrandit l'inspecteur
    apply({ persist: false });

    // L'inspecteur apparaît/disparaît : la largeur de la vue 3D change.
    if (inspector) {
      // L'ouverture de l'inspecteur change la répartition verticale de la
      // colonne : on prévient la vue 3D sans toucher aux largeurs.
      new MutationObserver(() => { onResize?.(); }).observe(inspector, {
        attributes: true, attributeFilter: ['hidden'],
      });
    }

    // Recalcul propre avant de quitter
    window.addEventListener('beforeunload', () => {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (_) {}
    });
  }

  /** Réinitialise la mise en page (utile si elle devient inutilisable). */
  function reset() {
    state = { ...DEFAULTS };
    apply();
  }

  // Sur petit écran, la disposition empilée rend les séparateurs inutiles.
  function syncForViewport() {
    const stacked = window.matchMedia('(max-width: 900px)').matches;
    if (split) split.classList.toggle('is-stacked', stacked);
    if (stacked) {
      if (leftPanel) leftPanel.style.width = '';
      if (rightCol) rightCol.style.width = '';
    } else {
      // Recalcule les largeurs effectives (fenêtre étroite, inspecteur masqué…).
      apply({ persist: false });
    }
    if (gutterLeft) gutterLeft.hidden = stacked;
    if (gutterRight) gutterRight.hidden = stacked;
    onResize?.();
  }

  return { bind, reset, syncForViewport, getState: () => ({ ...state }) };
}
