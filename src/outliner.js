/**
 * Sculta Studio — Outliner (liste des pièces de la scène)
 *
 * Toujours visible dans la colonne de droite, comme dans Blender : chaque
 * pièce nommée du code y figure avec sa pastille de couleur. Un clic la
 * sélectionne (et l'inspecteur s'ouvre), un double-clic cadre dessus.
 */

export function createOutliner(ctx) {
  const { listEl, countEl, filterEl, getNames, getColor, getSelected, onSelect, onFocus } = ctx;
  if (!listEl) return { sync() {}, bind() {} };

  let filter = '';

  function row(name) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'outliner-row' + (name === getSelected?.() ? ' active' : '');
    btn.setAttribute('role', 'option');
    btn.setAttribute('aria-selected', String(name === getSelected?.()));
    btn.dataset.name = name;
    btn.title = `Sélectionner « ${name} » · double-clic : cadrer`;

    const sw = document.createElement('span');
    sw.className = 'outliner-swatch';
    sw.style.background = getColor?.(name) || '#7c5cf5';
    const label = document.createElement('span');
    label.className = 'outliner-name';
    label.textContent = name;
    btn.append(sw, label);

    btn.addEventListener('click', () => onSelect?.(name));
    btn.addEventListener('dblclick', () => onFocus?.(name));
    return btn;
  }

  function sync() {
    const names = getNames?.() || [];
    if (countEl) countEl.textContent = names.length ? String(names.length) : '';
    const f = filter.trim().toLowerCase();
    const shown = f ? names.filter((n) => n.toLowerCase().includes(f)) : names;
    listEl.innerHTML = '';
    if (!names.length) {
      const empty = document.createElement('div');
      empty.className = 'outliner-empty';
      empty.innerHTML = 'Aucune pièce.<br><span>Exécutez du code ou créez un objet.</span>';
      listEl.appendChild(empty);
      return;
    }
    if (!shown.length) {
      const empty = document.createElement('div');
      empty.className = 'outliner-empty';
      empty.textContent = 'Aucune pièce ne correspond au filtre.';
      listEl.appendChild(empty);
      return;
    }
    const frag = document.createDocumentFragment();
    for (const n of shown) frag.appendChild(row(n));
    listEl.appendChild(frag);
  }

  function bind() {
    filterEl?.addEventListener('input', () => { filter = filterEl.value || ''; sync(); });
    sync();
  }

  return { sync, bind };
}
