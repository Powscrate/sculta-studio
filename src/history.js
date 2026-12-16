/**
 * Sculta Studio — Historique Annuler / Rétablir
 *
 * Un seul historique pour TOUTE l'application : réglages de l'inspecteur,
 * poignées du gizmo, création/suppression, import, exécution du code…
 *
 * Modèle : chaque entrée de la pile « annuler » est un état PASSÉ (code
 * complet + instantané de la vue). `remember(codeAvant)` est appelé juste
 * avant d'appliquer une modification ; `undo()` / `redo()` demandent l'état
 * courant via `getCurrent()` pour basculer l'autre pile.
 *
 * Les modifications « en rafale » (un curseur qu'on fait glisser) sont
 * fusionnées en une seule étape : on revient à l'état d'avant le geste.
 */

export function createHistory(ctx = {}) {
  const { limit = 80, burstMs = 700, onChange, getCurrent } = ctx;

  const undoStack = [];
  const redoStack = [];
  let lastTime = 0;
  let burstOpen = false;

  const canUndo = () => undoStack.length > 0;
  const canRedo = () => redoStack.length > 0;
  function notify() { onChange?.(canUndo(), canRedo()); }

  function breakBurst() { burstOpen = false; }

  /**
   * Mémorise un état passé, juste AVANT d'appliquer la modification.
   * @param {string} code  code d'avant la modification
   * @param {{burst?: boolean, view?: object|null}} opts
   */
  function remember(code, opts = {}) {
    if (typeof code !== 'string') return;
    const now = performance.now();
    if (opts.burst && burstOpen && now - lastTime < burstMs) {
      lastTime = now;
      return;             // même geste : l'état d'avant le geste est déjà en pile
    }
    // Déduplication : deux appels coup sur coup (inspecteur + structure) pour
    // le MÊME état d'avant ne doivent produire qu'une étape.
    const top = undoStack[undoStack.length - 1];
    if (top && top.code === code) {
      burstOpen = !!opts.burst;
      lastTime = now;
      redoStack.length = 0;
      notify();
      return;
    }
    undoStack.push({ code, view: opts.view ?? null });
    if (undoStack.length > limit) undoStack.shift();
    redoStack.length = 0;
    burstOpen = !!opts.burst;
    lastTime = now;
    notify();
  }

  /** Dépile l'état précédent ; l'état courant part dans la pile « rétablir ». */
  function undo() {
    if (!undoStack.length) return null;
    const prev = undoStack.pop();
    const cur = getCurrent?.() || null;
    if (cur) redoStack.push(cur);
    burstOpen = false;
    notify();
    return prev;
  }

  function redo() {
    if (!redoStack.length) return null;
    const next = redoStack.pop();
    const cur = getCurrent?.() || null;
    if (cur) undoStack.push(cur);
    burstOpen = false;
    notify();
    return next;
  }

  /** Repart d'un historique vierge (ouverture de fichier, reset). */
  function reset() {
    undoStack.length = 0;
    redoStack.length = 0;
    burstOpen = false;
    notify();
  }

  return {
    remember, undo, redo, reset, breakBurst, notify,
    canUndo, canRedo,
    size: () => undoStack.length,
  };
}
