/**
 * Sculta Studio — Sélection multiple de pièces
 *
 * Comme dans Blender : `Ctrl + clic` (ou `Maj + clic`) sur une ligne de
 * l'outliner (ou dans la vue) ajoute/retire une pièce à la sélection multiple ;
 * un clic simple revient à la sélection unique habituelle. Quand plusieurs
 * pièces sont retenues, un bandeau dans l'outliner propose les actions
 * groupées : masquer, isoler, dupliquer, supprimer, exporter en STL.
 *
 * L'inspecteur continue de montrer la « pièce active » (la dernière cliquée) :
 * la sélection multiple sert aux actions de masse, pas à l'édition fine.
 */

export function createMultiSelect({ getNames, onChange } = {}) {
  const set = new Set();

  const emit = () => onChange?.([...set]);

  function toggle(name) {
    if (!name) return;
    if (set.has(name)) set.delete(name); else set.add(name);
    emit();
  }
  function clear() {
    if (!set.size) return;
    set.clear();
    emit();
  }
  /** Retire de la sélection les pièces qui n'existent plus. */
  function prune() {
    const names = new Set(getNames?.() || []);
    let changed = false;
    for (const n of [...set]) if (!names.has(n)) { set.delete(n); changed = true; }
    if (changed) emit();
    return changed;
  }
  function setTo(names) {
    set.clear();
    for (const n of names || []) set.add(n);
    emit();
  }

  return {
    get: () => [...set],
    has: (n) => set.has(n),
    get size() { return set.size; },
    toggle, clear, prune, setTo,
  };
}
