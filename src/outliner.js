/**
 * Sculta Studio — Outliner (liste des pièces de la scène)
 *
 * Toujours visible dans la colonne de droite, comme dans Blender : chaque
 * pièce nommée du code y figure avec sa pastille de couleur. Un clic la
 * sélectionne (et l'inspecteur s'ouvre), un double-clic cadre dessus.
 */

const ICON_EYE = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path fill="currentColor" d="M8 3C4.2 3 1.2 5.4.1 8c1.1 2.6 4.1 5 7.9 5s6.8-2.4 7.9-5C14.8 5.4 11.8 3 8 3Zm0 8a3 3 0 1 1 0-6 3 3 0 0 1 0 6Zm0-4.6a1.6 1.6 0 1 0 0 3.2 1.6 1.6 0 0 0 0-3.2Z"/></svg>';
const ICON_EYE_OFF = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path fill="currentColor" d="m1.3 2.2 12.5 12.5-.9.9-2.3-2.3c-.8.2-1.7.4-2.6.4-3.8 0-6.8-2.4-7.9-5 .5-1.2 1.4-2.4 2.6-3.2L.4 3.1l.9-.9Zm3.3 2.5A9 9 0 0 0 2 8c1.1 1.9 3.5 3.8 6 3.8.6 0 1.2-.1 1.7-.3L8.4 9.9A3 3 0 0 1 5.1 6.6L4.6 4.7ZM8 3c3.8 0 6.8 2.4 7.9 5-.5 1.2-1.4 2.4-2.6 3.2l-1-1c.8-.6 1.4-1.4 1.8-2.2-1.1-1.9-3.5-3.8-6.1-3.8-.3 0-.6 0-.9.1l-1-1C6.6 3.1 7.3 3 8 3Z"/></svg>';

export function createOutliner(ctx) {
  const { listEl, countEl, filterEl, getNames, getColor, getSelected, onSelect, onFocus,
          isHidden, onToggleVisible, onIsolate, onShowAll, overlayEl,
          isMulti, onMultiToggle, multiActions, multiEl } = ctx;
  if (!listEl) return { sync() {}, bind() {} };

  let filter = '';

  function row(name) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'outliner-row' + (name === getSelected?.() ? ' active' : '');
    btn.setAttribute('role', 'option');
    btn.setAttribute('aria-selected', String(name === getSelected?.()));
    btn.dataset.name = name;
    btn.title = `Sélectionner « ${name} » · double-clic : cadrer · clic droit : isoler`;

    const sw = document.createElement('span');
    sw.className = 'outliner-swatch';
    sw.style.background = getColor?.(name) || '#7c5cf5';
    const label = document.createElement('span');
    label.className = 'outliner-name';
    label.textContent = name;
    btn.append(sw, label);

    // Œil de visibilité : masque la pièce (3D : mailles cachées ; 2D : `del`
    // dans une session jetable). Clic droit sur la ligne : isolation.
    if (onToggleVisible) {
      const hid = !!isHidden?.(name);
      btn.classList.toggle('is-hidden', hid);
      const eye = document.createElement('span');
      eye.className = 'outliner-eye';
      eye.dataset.action = 'toggle-visible';
      eye.setAttribute('role', 'button');
      eye.setAttribute('aria-label', hid ? `Afficher « ${name} »` : `Masquer « ${name} »`);
      eye.setAttribute('aria-pressed', String(hid));
      eye.title = hid ? 'Afficher la pièce' : 'Masquer la pièce (H sur la sélection)';
      eye.innerHTML = hid ? ICON_EYE_OFF : ICON_EYE;
      eye.addEventListener('click', (e) => {
        e.stopPropagation();
        onToggleVisible(name);
      });
      btn.append(eye);
    }

    if (isMulti?.(name)) btn.classList.add('multi');
    btn.addEventListener('click', (e) => {
      // Ctrl / Maj + clic : ajoute ou retire de la sélection multiple.
      if ((e.ctrlKey || e.metaKey || e.shiftKey) && onMultiToggle) {
        e.preventDefault();
        onMultiToggle(name);
        return;
      }
      onSelect?.(name);
    });
    btn.addEventListener('dblclick', () => onFocus?.(name));
    btn.addEventListener('contextmenu', (e) => {
      if (!onIsolate) return;
      e.preventDefault();
      // Clic droit sur une pièce de la sélection multiple → isole tout le groupe.
      onIsolate(name);
    });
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

  /** Met à jour le bandeau de sélection multiple (actions groupées). */
  function syncMulti(names) {
    if (!multiEl) return;
    if (!names?.length) { multiEl.hidden = true; multiEl.innerHTML = ''; return; }
    multiEl.hidden = false;
    const label = names.length <= 2 ? names.join(', ') : `${names[0]} +${names.length - 1}`;
    multiEl.innerHTML = `<span class="multi-count">${names.length} sélectionnées <i>${escapeHtml(label)}</i></span>
      <div class="multi-actions"></div>`;
    const box = multiEl.querySelector('.multi-actions');
    for (const a of multiActions || []) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'multi-btn' + (a.danger ? ' danger' : '');
      b.textContent = a.label;
      b.title = a.title || a.label;
      b.addEventListener('click', () => a.run(names));
      box.appendChild(b);
    }
  }

  /** Met à jour le bandeau « N masquée(s) · Tout afficher ». */
  function syncOverlay(info) {
    if (!overlayEl) return;
    const n = info?.hidden || 0;
    if (!n) { overlayEl.hidden = true; return; }
    overlayEl.hidden = false;
    overlayEl.innerHTML = `<span>${info.isolated ? 'Isolation' : 'Visibilité'} : ${escapeHtml(info.text)}</span>`
      + (onShowAll ? '<button type="button" class="outliner-showall" title="Tout afficher (Maj+H)">Tout afficher</button>' : '');
    overlayEl.querySelector('.outliner-showall')?.addEventListener('click', () => onShowAll?.());
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  return { sync, bind, syncOverlay, syncMulti };
}
