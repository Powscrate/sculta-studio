/**
 * Sculta Studio — Palette de commandes (Ctrl+K)
 *
 * Une boîte de recherche flottante qui retrouve TOUTES les actions de l'app :
 * commandes de la barre d'outils, pièces de la scène (sélection / cadrage /
 * isolation), exemples de code, vues, thème. Filtrage par sous-séquence de
 * lettres (« exec » trouve « Exécuter », « iso » trouve « Isoler »), flèches
 * pour choisir, Entrée pour lancer, Échap pour fermer.
 */

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Note de correspondance : 0 = pas trouvé, sinon un score (plus grand = mieux). */
function score(query, text) {
  if (!query) return 1;
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  const direct = t.indexOf(q);
  if (direct !== -1) return 100 - Math.min(direct, 40) + (direct === 0 ? 30 : 0);
  // Sous-séquence (lettres dans l'ordre, pas forcément contiguës)
  let qi = 0, gaps = 0, last = -1;
  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (t[ti] === q[qi]) {
      if (last >= 0) gaps += ti - last - 1;
      last = ti;
      qi++;
    }
  }
  if (qi < q.length) return 0;
  return Math.max(1, 40 - gaps);
}

export function createCommandPalette({ getCommands, onRun }) {
  const el = document.createElement('div');
  el.className = 'palette-backdrop';
  el.hidden = true;
  el.innerHTML = `
    <div class="palette" role="dialog" aria-modal="true" aria-label="Palette de commandes">
      <div class="palette-search">
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M7 2a5 5 0 1 0 3.1 8.9l3 3 .9-.9-3-3A5 5 0 0 0 7 2Zm0 1.5a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7Z"/></svg>
        <input id="palette-input" type="text" placeholder="Tapez une commande, une pièce, un exemple…" spellcheck="false" autocomplete="off" aria-controls="palette-list" aria-expanded="true" />
        <kbd>Échap</kbd>
      </div>
      <div id="palette-list" class="palette-list" role="listbox"></div>
      <div class="palette-foot"><span><kbd>↑</kbd><kbd>↓</kbd> choisir</span><span><kbd>Entrée</kbd> exécuter</span><span><kbd>Ctrl</kbd><kbd>K</kbd> ouvrir</span></div>
    </div>`;
  document.body.appendChild(el);
  const input = el.querySelector('#palette-input');
  const list = el.querySelector('#palette-list');
  let items = [];
  let active = 0;

  function collect() {
    const raw = getCommands?.() || [];
    return raw.filter((c) => c && c.label && typeof c.run === 'function');
  }

  function render() {
    const q = input.value.trim();
    const all = collect();
    items = all
      .map((c) => ({ c, s: Math.max(score(q, c.label), c.keywords ? score(q, c.keywords) * 0.6 : 0) }))
      .filter((r) => r.s > 0)
      .sort((a, b) => b.s - a.s || (a.c.group || '').localeCompare(b.c.group || ''))
      .slice(0, 60)
      .map((r) => r.c);
    if (!items.length) {
      list.innerHTML = `<div class="palette-empty">Aucune commande ne correspond à « ${esc(q)} ».</div>`;
      input.removeAttribute('aria-activedescendant');
      return;
    }
    active = Math.min(active, items.length - 1);
    list.innerHTML = items.map((c, i) => `
      <button type="button" class="palette-item${i === active ? ' active' : ''}" id="palette-item-${i}"
        role="option" aria-selected="${i === active}" data-index="${i}">
        <span class="palette-icon">${c.icon || '▸'}</span>
        <span class="palette-label">${esc(c.label)}</span>
        ${c.hint ? `<span class="palette-hint">${esc(c.hint)}</span>` : ''}
        ${c.group ? `<span class="palette-group">${esc(c.group)}</span>` : ''}
      </button>`).join('');
    input.setAttribute('aria-activedescendant', `palette-item-${active}`);
    list.querySelector('.palette-item.active')?.scrollIntoView({ block: 'nearest' });
  }

  function open(prefill = '') {
    el.hidden = false;
    input.value = prefill;
    active = 0;
    render();
    input.focus();
    input.select();
  }
  function close() {
    el.hidden = true;
    input.value = '';
  }
  function runIndex(i) {
    const c = items[i];
    if (!c) return;
    close();
    // L'action peut ouvrir un dialogue : on laisse le DOM respirer d'abord.
    setTimeout(() => { onRun ? onRun(c) : c.run(); }, 0);
  }

  input.addEventListener('input', () => { active = 0; render(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(active + 1, items.length - 1); render(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(active - 1, 0); render(); }
    else if (e.key === 'Enter') { e.preventDefault(); runIndex(active); }
    else if (e.key === 'Escape') { e.preventDefault(); close(); }
  });
  list.addEventListener('click', (e) => {
    const btn = e.target.closest('.palette-item');
    if (btn) runIndex(Number(btn.dataset.index));
  });
  list.addEventListener('mousemove', (e) => {
    const btn = e.target.closest('.palette-item');
    if (!btn) return;
    const i = Number(btn.dataset.index);
    if (i !== active) { active = i; render(); }
  });
  el.addEventListener('pointerdown', (e) => { if (e.target === el) close(); });

  return { open, close, isOpen: () => !el.hidden, toggle: (p) => (el.hidden ? open(p) : close()), el };
}
