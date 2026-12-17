/**
 * Sculta Studio — Visibilité et isolation des pièces
 *
 * Deux niveaux, comme dans un logiciel de CAO :
 *
 *  • 3D temps réel : on masque simplement les mailles Three.js de la pièce
 *    (`visible = false`) ; rien à réévaluer.
 *  • 2D multi-vues / sans WebGL : les images sont dessinées par le moteur WASM
 *    à partir de la session. Le moteur n'a pas de notion de visibilité, mais il
 *    accepte `del("nom")` en Sculta-Pipe. On évalue donc le code dans une
 *    session JETABLE avec les pièces masquées supprimées, et on en tire le PNG.
 *    La session de travail n'est jamais touchée.
 *
 * L'état (masquées + isolation) est volontairement en mémoire : il suit le
 * modèle affiché, et « Tout afficher » (Maj+H) revient toujours à la scène
 * complète.
 */

export function createVisibility({ onRender }) {
  const hidden = new Set();
  let isolated = false;
  let isoBase = null;       // état masqué au moment où l'isolation a été activée

  const emit = () => { onRender?.(); };

  return {
    get hidden() { return hidden; },
    get isolated() { return isolated; },
    get count() { return hidden.size; },
    isHidden: (name) => hidden.has(name),
    isVisible: (name) => !hidden.has(name),

    /** Bascule une pièce. Renvoie true si elle est désormais visible. */
    toggle(name) {
      if (hidden.has(name)) hidden.delete(name); else hidden.add(name);
      if (isolated && !hidden.size) { isolated = false; isoBase = null; }
      emit();
      return !hidden.has(name);
    },
    showAll() {
      if (!hidden.size && !isolated) return;
      hidden.clear();
      isolated = false;
      isoBase = null;
      emit();
    },
    /**
     * Isole les pièces `names` parmi `allNames` (toutes les autres masquées).
     * Un second appui (quand déjà isolé sur ce même jeu) restaure l'état
     * d'avant. Renvoie true si l'isolation est désormais active.
     */
    isolate(names, allNames) {
      const keep = new Set(Array.isArray(names) ? names : [names]);
      const list = allNames || [];
      const sameIso = isolated && list.every((n) => keep.has(n) === !hidden.has(n));
      if (sameIso) {
        hidden.clear();
        if (isoBase) for (const n of isoBase) hidden.add(n);
        isolated = false;
        isoBase = null;
      } else {
        if (!isolated) isoBase = new Set(hidden);
        hidden.clear();
        for (const n of list) if (!keep.has(n)) hidden.add(n);
        isolated = true;
      }
      emit();
      return isolated;
    },
    /**
     * Code Sculta-Pipe à évaluer pour le rendu 2D : le code d'origine suivi des
     * `del("nom")` des pièces masquées. null si rien n'est masqué.
     */
    effectiveCode(code) {
      if (!hidden.size) return null;
      const dels = [...hidden].map((n) => `del(${JSON.stringify(n)})`).join('\n');
      return `${code}\n\n# --- pièces masquées (généré par l'app) ---\n${dels}\n`;
    },
    /** Rapport court pour la barre d'état. */
    describe(allNames) {
      if (isolated) {
        const vis = (allNames || []).filter((n) => !hidden.has(n));
        return vis.length <= 2 ? `Isolé : ${vis.join(', ') || '—'}` : `Isolé : ${vis[0]} (+${vis.length - 1})`;
      }
      if (!hidden.size) return '';
      return hidden.size === 1 ? `Pièce masquée : ${[...hidden][0]}` : `${hidden.size} pièces masquées`;
    },
  };
}
