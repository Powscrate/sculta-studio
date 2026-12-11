/**
 * Sculta Studio — Interface de création et d'édition de structure
 *
 * Gère les gestes qui modifient la scène (et pas seulement une valeur) :
 *   • créer un objet (primitive + position + rotation + couleur) ;
 *   • dupliquer / supprimer / renommer un objet ;
 *   • ajouter une opération (chanfrein, torsion, répétition…) à un objet ;
 *   • retirer une opération existante.
 *
 * Les mutations de code sont déléguées à scene-edit.js ; ce fichier ne
 * s'occupe que du DOM et de l'enchaînement avec l'évaluation.
 */

import { CREATABLE, PALETTE, OPS, defaultsFor, n } from './sculta-schema.js';
import { addPart, deletePart, duplicatePart, addModifier, removeModifier, renamePart } from './scene-edit.js';

const IND = '  ';

export function createSceneUI(ctx) {
  const {
    codeEditor,
    onApply,             // async (code, opts) => obs
    onStructureChange,   // () => void — rafraîchit l'inspecteur et la liste
    getSelected,
    selectPart,
    getMesh,
    status,              // (kind, text)
  } = ctx;

  const $ = (id) => document.getElementById(id);
  const els = {
    createBtn: $('btn-create'),
    createMenu: $('create-menu'),
    addBtn: $('inspector-add'),
    dupBtn: $('inspector-dup'),
    delBtn: $('inspector-del'),
    name: $('inspector-name'),
    body: $('inspector-body'),
    canvas: $('preview-canvas'),
  };

  let paletteEl = null;   // palette d'opérations flottante (une seule à la fois)
  let beforeMutate = null; // (codeAvant) => void — alimente l'historique global

  // -------------------------------------------------------------------------
  // Application d'un nouveau code
  // -------------------------------------------------------------------------

  /**
   * Applique une mutation de structure puis rafraîchit tout.
   * En cas d'échec, on restaure le code d'origine et on prévient l'utilisateur.
   */
  async function commit(newCode, opts = {}) {
    const previous = codeEditor.value;
    // Trace l'état d'avant pour l'annulation globale (voir main.js)
    beforeMutate?.(previous);
    codeEditor.value = newCode;
    try {
      await onApply(newCode, { keepCamera: !opts.refit, fromInspector: true });
      onStructureChange?.(opts.select || null);
      return true;
    } catch (err) {
      codeEditor.value = previous;
      try { await onApply(previous, { keepCamera: true, fromInspector: true }); } catch (_) {}
      const reason = shortReason(err);
      status?.('error', `Opération impossible — ${reason}`);
      // Signal visible dans l'inspecteur, pas seulement dans la barre d'état
      onStructureChange?.(opts.select || null);
      const live = document.getElementById('inspector-live');
      if (live) {
        live.className = 'inspector-live error';
        live.innerHTML = `<i></i> Refusé : ${reason}`;
      }
      console.warn('Mutation refusée :', err?.message);
      return false;
    }
  }

  function shortReason(err) {
    const m = String(err?.message || '');
    if (/self.?intersect/i.test(m)) return 'la forme se croise elle-même';
    if (/empty result/i.test(m)) return 'la forme disparaît — inversez les deux objets';
    if (/no geometry/i.test(m)) return 'la forme disparaît — inversez les deux objets';
    if (/unknown identifier/i.test(m)) return 'référence introuvable';
    if (/watertight|non.?manifold/i.test(m)) return 'la forme n’est pas fermée';
    return 'réglage hors limites';
  }

  // -------------------------------------------------------------------------
  // Menu de création
  // -------------------------------------------------------------------------

  function buildCreateMenu() {
    const menu = els.createMenu;
    if (!menu) return;
    menu.innerHTML = '';

    const title = document.createElement('div');
    title.className = 'create-title';
    title.textContent = 'Nouvel objet';
    menu.appendChild(title);

    const grid = document.createElement('div');
    grid.className = 'create-grid';
    for (const prim of CREATABLE) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'create-item';
      btn.innerHTML = `<span class="ci-icon">${prim.icon}</span><span>${prim.label}</span>`;
      btn.addEventListener('click', () => createObject(prim.name));
      grid.appendChild(btn);
    }
    menu.appendChild(grid);

    // Options : poser au sol / au centre de la vue / taille auto
    const opts = document.createElement('div');
    opts.className = 'create-options';

    const mk = (id, label, checked) => {
      const lab = document.createElement('label');
      lab.className = 'create-opt';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.id = id;
      cb.checked = checked;
      lab.appendChild(cb);
      lab.appendChild(document.createTextNode(label));
      return lab;
    };
    opts.appendChild(mk('create-on-ground', 'Poser au sol', true));
    opts.appendChild(mk('create-at-center', 'Au centre de la vue', true));
    menu.appendChild(opts);

    const hint = document.createElement('div');
    hint.className = 'create-hint';
    hint.textContent = 'Objet créé au centre de la vue, posé sur le sol, avec tous ses réglages.';
    menu.appendChild(hint);
  }

  // -------------------------------------------------------------------------
  // Création d'un objet
  // -------------------------------------------------------------------------

  async function createObject(primName) {
    const prim = CREATABLE.find((p) => p.name === primName);
    if (!prim) return;

    const onGround = $('create-on-ground')?.checked ?? true;
    const atCenter = $('create-at-center')?.checked ?? true;

    // Dimensions : une fraction raisonnable du modèle (sinon 100 mm)
    const scale = modelScale();
    const values = {};
    for (const p of prim.params) {
      if (p.kind === 'int') continue;          // segments : on garde la valeur par défaut
      if (p.kind !== 'number') continue;
      const v = Math.round((p.def ?? 100) * scale);
      values[p.key] = v < 10 ? Math.max(1, v) : v;
    }

    // Les primitives Sculta sont centrées à l'origine : pour poser l'objet sur
    // le sol (z = 0), il faut le remonter de sa demi-hauteur.
    const center = atCenter ? viewCenter() : [0, 0, 0];
    const halfH = primHeight(prim.name, values) / 2;
    const position = [center[0], center[1], onGround ? halfH : center[2] + halfH];

    const label = prim.label.toLowerCase().replace(/\s+/g, '_');
    const result = addPart(codeEditor.value, {
      name: label,
      prim: prim.name,
      values,
      position,
      rotation: [0, 0, 0],
      color: pickColor(),
      roughness: 0.5,
    });

    const ok = await commit(result.code, { select: result.name, refit: true });
    if (ok) {
      closeCreateMenu();
      selectPart?.(result.name, { fromMenu: true });
      status?.('ready', `${prim.label} créé — ${result.name}`);
      // L'objet neuf peut être hors du cadrage courant : on le montre.
      focusPartFn?.(result.name);
    }
  }

  /** Demi-hauteur d'une primitive (pour la poser sur le sol). */
  function primHeight(name, v) {
    switch (name) {
      case 'box': return v.sz ?? 100;
      case 'cyl': return v.h ?? 100;
      case 'cone': return v.h ?? 100;
      case 'pipe': return v.h ?? 100;
      case 'sphere': return (v.r ?? 50) * 2;
      case 'torus': return (v.r ?? 15) * 2;
      case 'extrude2d': return Math.abs((v.z1 ?? 100) - (v.z0 ?? 0));
      case 'text3d': return v.height ?? 100;
      default: return 100;
    }
  }

  /**
   * Facteur d'échelle pour une nouvelle primitive : on se cale sur la taille
   * du modèle affiché pour que l'objet ne soit ni minuscule ni géant.
   * (1 = primitive de 100 mm.)
   */
  let modelDimFn = () => 600;
  function modelScale() {
    const dim = modelDimFn() || 600;   // plus grande dimension du modèle, en mm
    // Un objet neuf ≈ 1/10 de la plus grande dimension du modèle : visible et
    // manipulable, mais il n'écrase pas la scène existante. Borné pour éviter
    // les extrêmes (scène minuscule ou géante).
    const raw = dim / 10 / 100;
    return Math.min(Math.max(raw, 0.2), 3);
  }

  /** Centre de la vue (cible de la caméra) — fourni par main.js si possible. */
  let viewCenterFn = () => [0, 0, 0];
  function viewCenter() { return viewCenterFn(); }

  /** Couleur proposée : on évite le beige de la carrosserie pour être visible. */
  let colorIdx = 0;
  const PALETTE_COLORS = ['#e05a3a', '#3a7fe0', '#4fbf72', '#e0b23a', '#a855f7', '#22b8cf'];
  function pickColor() {
    return PALETTE_COLORS[colorIdx++ % PALETTE_COLORS.length];
  }

  function closeCreateMenu() {
    if (els.createMenu) els.createMenu.hidden = true;
    els.createBtn?.classList.remove('active');
  }

  // -------------------------------------------------------------------------
  // Dupliquer / supprimer
  // -------------------------------------------------------------------------

  async function duplicateSelected() {
    const name = getSelected?.();
    if (!name) return;

    // Décalage lisible : la copie se pose à côté, pas par-dessus l'original.
    const size = nodeSizeFn?.(name) || { x: 100 };
    const offset = [Math.round(Math.abs(size.x || 100) * 1.25) + 20, 0, 0];

    const res = duplicatePart(codeEditor.value, name, offset);
    const ok = await commit(res.code, { select: res.name });
    if (ok) {
      selectPart?.(res.name, { fromMenu: true });
      status?.('ready', `Copie créée : ${res.name}`);
    }
  }

  async function deleteSelected() {
    const name = getSelected?.();
    if (!name) return;

    const confirmed = await confirmInline(`Supprimer « ${name} » ?`, 'Supprimer');
    if (!confirmed) return;

    try {
      const res = deletePart(codeEditor.value, name);
      const ok = await commit(res.code, { select: null, refit: true });
      if (ok) {
        selectPart?.(null);
        status?.('ready', res.inlined.length
          ? `« ${name} » supprimé (utilisé par ${res.inlined.join(', ')} — forme conservée)`
          : `« ${name} » supprimé`);
      }
    } catch (err) {
      status?.('error', err.message);
    }
  }

  /** Barre de confirmation non bloquante (pas de `confirm()` natif). */
  function confirmInline(message, confirmLabel = 'Confirmer') {
    return new Promise((resolve) => {
      const bar = document.createElement('div');
      bar.className = 'confirm-bar';
      bar.innerHTML = `<span>${message}</span>`;
      const actions = document.createElement('div');
      actions.className = 'confirm-actions';
      const no = document.createElement('button');
      no.textContent = 'Annuler';
      const yes = document.createElement('button');
      yes.className = 'danger';
      yes.textContent = confirmLabel;
      actions.append(no, yes);
      bar.appendChild(actions);
      document.body.appendChild(bar);

      const note = document.createElement('span');
      note.style.cssText = 'font-size:10.5px;color:var(--text-muted)';
      note.textContent = 'la forme combinée doit rester en dernier';
      bar.appendChild(note);

      const done = (v) => { bar.remove(); document.removeEventListener('keydown', onKey); resolve(v); };
      const onKey = (e) => { if (e.key === 'Escape') done(false); };
      no.addEventListener('click', () => done(false));
      yes.addEventListener('click', () => done(true));
      yes.focus();
      document.addEventListener('keydown', onKey);
      setTimeout(() => { if (bar.isConnected) { bar.style.opacity = '1'; } }, 10);
    });
  }

  // -------------------------------------------------------------------------
  // Palette « Ajouter un réglage »
  // -------------------------------------------------------------------------

  /**
   * Ouvre la palette d'opérations applicables à la pièce sélectionnée.
   * Chaque entrée indique si l'opération est déjà présente.
   */
  function openPalette() {
    const name = getSelected?.();
    if (!name) return;
    closePalette();

    const palette = document.createElement('div');
    palette.className = 'op-palette';

    const head = document.createElement('div');
    head.className = 'palette-head';
    head.innerHTML = `<span>Ajouter à « ${name} »</span>`;
    const close = document.createElement('button');
    close.className = 'btn-icon';
    close.type = 'button';
    close.textContent = '✕';
    close.addEventListener('click', closePalette);
    head.appendChild(close);
    palette.appendChild(head);

    const existing = existingOps(name);

    for (const cat of PALETTE) {
      const section = document.createElement('div');
      section.className = 'palette-cat';
      const t = document.createElement('div');
      t.className = 'palette-cat-title';
      t.textContent = `${cat.icon} ${cat.label}`;
      section.appendChild(t);

      const grid = document.createElement('div');
      grid.className = 'palette-ops';
      for (const opName of cat.ops) {
        const op = OPS[opName];
        if (!op) continue;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'palette-op';
        btn.innerHTML = `<span class="po-icon">${op.icon || '•'}</span><span>${op.label}</span>`;
        if (existing.has(opName)) {
          const tag = document.createElement('span');
          tag.className = 'po-new';
          tag.textContent = 'déjà';
          btn.appendChild(tag);
        }
        btn.addEventListener('click', () => applyOp(name, opName, palette));
        grid.appendChild(btn);
      }
      section.appendChild(grid);
      palette.appendChild(section);
    }

    document.body.appendChild(palette);
    positionNear(palette, els.addBtn || els.body);
    paletteEl = palette;

    // Fermeture au clic extérieur
    setTimeout(() => {
      document.addEventListener('pointerdown', onDocDown, true);
    }, 0);
  }

  function onDocDown(e) {
    if (!paletteEl) return;
    if (paletteEl.contains(e.target)) return;
    if (els.addBtn?.contains(e.target)) return;
    closePalette();
  }

  function closePalette() {
    if (paletteEl) { paletteEl.remove(); paletteEl = null; }
    document.removeEventListener('pointerdown', onDocDown, true);
  }

  function positionNear(el, anchor) {
    const r = anchor?.getBoundingClientRect?.() || { left: 200, bottom: 400, top: 300 };
    el.style.position = 'fixed';
    // Largeur calée sur la colonne de droite : la palette reste au-dessus de
    // l'inspecteur, jamais par-dessus la zone de l'éditeur de code.
    const rightPanel = document.getElementById('preview-wrap')?.getBoundingClientRect();
    const width = Math.min(320, (rightPanel?.width || 420) - 24);
    el.style.width = `${width}px`;
    const anchoredLeft = rightPanel ? rightPanel.left + 12 : r.left;

    // On reste SOUS la barre d'outils (≈ 56 px) : sinon la palette la masque.
    const TOP_SAFE = 60;
    const avail = window.innerHeight - TOP_SAFE - 12;
    const h = Math.min(el.scrollHeight || 420, avail);
    el.style.maxHeight = `${h}px`;

    // Aligné sur le bord gauche de la colonne 3D
    const left = Math.min(Math.max(12, anchoredLeft), window.innerWidth - width - 12);
    let top = r.bottom + 8;
    if (top + h > window.innerHeight - 12) {
      top = Math.max(TOP_SAFE, window.innerHeight - 12 - h);
    }
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  }

  /** Opérations déjà appliquées à une pièce (par nom d'appel). */
  function existingOps(partName) {
    const set = new Set();
    const re = new RegExp(`^\\s*${partName}\\s*=([\\s\\S]*?)(?=^[A-Za-z_]|\\s*$)`, 'm');
    const m = re.exec(codeEditor.value);
    if (!m) return set;
    const body = m[1];
    for (const opName of Object.keys(OPS)) {
      const callRe = new RegExp(`\\b${opName}\\s*\\(`);
      if (callRe.test(body)) set.add(opName);
    }
    return set;
  }

  /** Ajoute une opération, puis sélectionne la pièce pour régler ses valeurs. */
  async function applyOp(partName, opName, palette) {
    const op = OPS[opName];
    closePalette();

    try {
      // Opérations booléennes : il faut une autre pièce
      if (op.needsRef) {
        const ref = await pickReference(partName);
        if (!ref) return;
        const res = addModifier(codeEditor.value, partName, opName, {}, ref);
        const ok = await commit(res.code, { select: partName });
        if (ok) selectPart?.(partName, { fromMenu: true });
        return;
      }

      const res = addModifier(codeEditor.value, partName, opName, {});
      const ok = await commit(res.code, { select: partName });
      if (ok) {
        // On resélectionne pour que les nouveaux réglages apparaissent
        selectPart?.(partName, { fromMenu: true });
        status?.('ready', `${op.label} ajouté à ${partName}`);
      }
    } catch (err) {
      status?.('error', `Impossible d’ajouter ${op.label}`);
      console.warn(err);
    }
  }

  /** Choix d'une autre pièce comme référence (pour cut/add/intersect). */
  async function pickReference(exclude) {
    const others = listParts().filter((p) => p !== exclude);
    if (!others.length) {
      status?.('error', 'Créez d’abord une seconde pièce à combiner.');
      return null;
    }
    return new Promise((resolve) => {
      const bar = document.createElement('div');
      bar.className = 'confirm-bar';
      const label = document.createElement('span');
      label.innerHTML = `Combiner <b>${exclude}</b> avec :`;
      bar.appendChild(label);
      const sel = document.createElement('select');
      sel.className = 'param-select';
      sel.style.minWidth = '140px';
      for (const p of others) {
        const o = document.createElement('option');
        o.value = p;
        o.textContent = p;
        sel.appendChild(o);
      }
      bar.appendChild(sel);
      const actions = document.createElement('div');
      actions.className = 'confirm-actions';
      const no = document.createElement('button');
      no.textContent = 'Annuler';
      const yes = document.createElement('button');
      yes.className = 'danger';
      yes.textContent = 'OK';
      actions.append(no, yes);
      bar.appendChild(actions);
      document.body.appendChild(bar);

      const note = document.createElement('span');
      note.style.cssText = 'font-size:10.5px;color:var(--text-muted)';
      note.textContent = 'la forme combinée doit rester en dernier';
      bar.appendChild(note);

      const done = (v) => { bar.remove(); document.removeEventListener('keydown', onKey); resolve(v); };
      const onKey = (e) => { if (e.key === 'Escape') done(null); };
      no.addEventListener('click', () => done(null));
      yes.addEventListener('click', () => done(sel.value));
      document.addEventListener('keydown', onKey);
      yes.focus();
    });
  }

  /** Liste des pièces nommées (via l'analyseur partagé). */
  let listPartsFn = () => [];
  function listParts() { return listPartsFn(); }

  // Fournis par main.js (seul à connaître Three.js) :
  //   nodeSizeFn(name) → { x, y, z } en millimètres
  //   modelDimFn()     → plus grande dimension du modèle en millimètres
  let nodeSizeFn = null;

  // -------------------------------------------------------------------------
  // Retrait d'une opération depuis l'en-tête d'un groupe
  // -------------------------------------------------------------------------

  /**
   * Ajoute un bouton « retirer » sur un groupe de paramètres, s'il correspond
   * à un appel dont on sait retirer une occurrence.
   */
  function decorateGroup(section, groupTitle) {
    const name = getSelected?.();
    if (!name || !section) return;

    // Retrouver le nom d'appel à partir du titre du groupe
    const opName = Object.keys(OPS).find((k) => OPS[k].label === groupTitle);
    if (!opName || !OPS[opName].addable) return;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'param-remove';
    btn.title = `Retirer « ${OPS[opName].label} »`;
    btn.textContent = '✕';
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      try {
        const res = removeModifier(codeEditor.value, name, opName);
        const ok = await commit(res.code, { select: name });
        if (ok) selectPart?.(name, { fromMenu: true });
      } catch (err) {
        status?.('error', err.message);
      }
    });
    section.appendChild(btn);
  }

  // -------------------------------------------------------------------------
  // Branchement des événements
  // -------------------------------------------------------------------------

  function bind() {
    buildCreateMenu();
    // Le bouton « Créer » n'a de sens qu'avec un modèle affiché
    const syncCreateBtn = () => {
      const has = !!getMesh?.();
      if (els.createBtn) els.createBtn.disabled = !has;
    };
    syncCreateBtn();

    els.createBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      const open = els.createMenu.hidden;
      els.createMenu.hidden = !open;
      els.createBtn.classList.toggle('active', open);
      if (open) closeCreateMenuOnOutside();
    });

    els.addBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (paletteEl) closePalette(); else openPalette();
    });

    els.dupBtn?.addEventListener('click', duplicateSelected);
    els.delBtn?.addEventListener('click', deleteSelected);

    els.canvas?.addEventListener('pointerdown', () => {
      closeCreateMenu();
      closePalette();
    });

    window.addEventListener('resize', () => { closeCreateMenu(); closePalette(); });
    els._syncCreateBtn = syncCreateBtn;
  }

  function closeCreateMenuOnOutside() {
    const handler = (e) => {
      if (els.createMenu?.contains(e.target) || els.createBtn?.contains(e.target)) return;
      closeCreateMenu();
      document.removeEventListener('pointerdown', handler, true);
    };
    setTimeout(() => document.addEventListener('pointerdown', handler, true), 0);
  }

  // Clavier : Suppr pour supprimer la sélection
  document.addEventListener('keydown', (e) => {
    const inField = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
    if (inField) return;
    if ((e.key === 'Delete' || e.key === 'Backspace') && getSelected?.()) {
      e.preventDefault();
      deleteSelected();
    }
    if (e.key === 'Escape') { closePalette(); closeCreateMenu(); }
  });

  let focusPartFn = null;

  return {
    bind,
    setFocusPart: (fn) => { focusPartFn = fn; },
    setBeforeMutate: (fn) => { beforeMutate = fn; },
    syncCreateBtn: () => els._syncCreateBtn?.(),
    decorateGroup,
    closePalette,
    setViewCenter: (fn) => { viewCenterFn = fn; },
    setListParts: (fn) => { listPartsFn = fn; },
    setNodeSize: (fn) => { nodeSizeFn = fn; },
    setModelDim: (fn) => { modelDimFn = fn; },
    createObject,
    duplicateSelected,
    deleteSelected,
    openPalette,
  };
}
