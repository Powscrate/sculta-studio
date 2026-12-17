/**
 * Sculta Studio — Interface « aide » et grille d'exemples
 *
 * Extrait de main.js : rend la grille des exemples (panneau gauche) et la
 * modale des raccourcis (`?`). Les contenus viennent de src/help-content.js.
 */

import { EXAMPLES, HELP_GROUPS } from './help-content.js';

export function createHelpUI(ctx) {
  /** Construit la grille d'exemples cliquables. */
  function renderExamples() {
    const grid = ctx.exampleGrid;
    if (!grid) return;
    grid.innerHTML = '';
    for (const ex of EXAMPLES) {
      const btn = document.createElement('button');
      btn.className = 'btn-example';
      btn.type = 'button';
      btn.innerHTML = `
        <span class="ex-title">${ex.title}</span>
        <span class="ex-desc">${ex.desc}</span>
      `;
      btn.title = 'Insérer cet exemple dans l’éditeur';
      btn.addEventListener('click', () => ctx.onPickExample(ex));
      grid.appendChild(btn);
    }
  }

  /** Remplit la grille de raccourcis de la modale d'aide. */
  function buildHelp() {
    const grid = document.getElementById('help-grid');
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
    const dlg = document.getElementById('modal-help');
    if (!dlg) return;
    buildHelp();
    dlg.showModal();
  }

  function closeHelpModal() {
    document.getElementById('modal-help')?.close();
  }

  return { renderExamples, buildHelp, openHelpModal, closeHelpModal, EXAMPLES, HELP_GROUPS };
}
