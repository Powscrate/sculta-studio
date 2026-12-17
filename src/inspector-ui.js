/**
 * Sculta Studio — Inspecteur « clic pour éditer »
 *
 * Rend chaque pièce du modèle cliquable dans la vue 3D. Un clic sélectionne
 * la pièce, l'entoure d'un liseré et affiche dans le panneau latéral tous les
 * paramètres que son code Sculta expose (dimensions, position, rotation,
 * couleur, rugosité…). Modifier un curseur réécrit la valeur DANS LE CODE
 * puis relance l'évaluation avec un anti-rebond : l'aperçu se met à jour en
 * temps réel, sans bouton « Exécuter ».
 *
 * Dépendances injectées par main.js — ce module ne touche pas au moteur
 * directement, il passe par les fonctions fournies.
 */

import * as THREE from 'three';
import { inspectSource, analyzePart, applyEdit, hexToNums } from './inspector.js';
import { renamePart } from './scene-edit.js';
import { readTransform, setTransform, roundTransform } from './transform.js';
import { findPartAssignments } from './inspector.js';
import { unitFromCode, threeToSculta } from './axes.js';
import { createAnalysis } from './analysis-ui.js';

export function createInspector(ctx) {
  const {
    getScene, getCamera, getRenderer, getMesh, codeEditor,
    onApply, // async (newCode) => void — réévalue le code et met à jour la preview
    onUndo,  // facultatif : () => Promise|void — annulation GLOBALE (main.js)
    status,  // (kind, text) => void
    getSession, // () => session WASM courante (pour l'analyse)
  } = ctx;

  // Carte « Analyse » (invariants + morphologie) rendue sous les réglages.
  const analysis = createAnalysis({ getSession, status });
  const ANALYSIS_KEY = 'sculta.analysis.open';
  let analysisOpen = true;
  try { analysisOpen = localStorage.getItem(ANALYSIS_KEY) !== '0'; } catch (_) {}
  const analysisHost = document.createElement('section');
  analysisHost.className = 'analysis-card';
  analysisHost.id = 'inspector-analysis';
  const analysisHead = document.createElement('button');
  analysisHead.type = 'button';
  analysisHead.className = 'analysis-head';
  analysisHead.setAttribute('aria-expanded', String(analysisOpen));
  analysisHead.innerHTML = '<span class="an-caret" aria-hidden="true">▾</span> Analyse <span class="an-hint">topologie · morphologie</span>';
  const analysisBody = document.createElement('div');
  analysisBody.className = 'analysis-body';
  analysisHost.append(analysisHead, analysisBody);
  analysisHead.addEventListener('click', () => {
    analysisOpen = !analysisOpen;
    analysisHost.classList.toggle('collapsed', !analysisOpen);
    analysisHead.setAttribute('aria-expanded', String(analysisOpen));
    try { localStorage.setItem(ANALYSIS_KEY, analysisOpen ? '1' : '0'); } catch (_) {}
  });
  analysisHost.classList.toggle('collapsed', !analysisOpen);

  const els = {
    panel: document.getElementById('inspector'),
    name: document.getElementById('inspector-name'),
    sub: document.getElementById('inspector-sub'),
    body: document.getElementById('inspector-body'),
    live: document.getElementById('inspector-live'),
    parts: document.getElementById('inspector-parts'),
    close: document.getElementById('inspector-close'),
    undo: document.getElementById('inspector-undo'),
    hint: document.getElementById('pick-hint'),
    partsMenu: document.getElementById('parts-menu'),
    btnParts: document.getElementById('btn-parts'),
    canvas: document.getElementById('preview-canvas'),
  };

  let sceneUI = null;         // interface de création (pour décorer les groupes)
  let selected = null;        // nom de la pièce sélectionnée
  let flatItems = [];         // paramètres affichés, dans l'ordre du DOM
  let selectedNodes = [];     // mailles Three.js correspondantes
  let outline = null;         // LineSegments du liseré
  let source = '';            // code courant (référence)
  let parts = [];             // résultat de inspectSource()
  let pending = null;         // timer de réévaluation
  let onSelectionChange = null; // notifié quand la pièce sélectionnée change
  const history = [];         // états du code avant chaque rafale de modifications
  let burstOpen = false;      // une rafale = plusieurs pas de curseur consécutifs
  let burstTimer = null;

  function updateUndoButton() {
    if (els.undo) els.undo.disabled = history.length === 0;
  }

  async function undoLast() {
    // L'historique global (main.js) couvre TOUTES les modifications : quand il
    // est fourni, c'est lui qui annule (réglages, gizmo, structure, exécution).
    if (typeof onUndo === 'function') { await onUndo(); return true; }
    if (!history.length) return false;
    const previous = history.pop();
    burstOpen = false;
    clearTimeout(burstTimer);
    updateUndoButton();

    codeEditor.value = previous;
    source = previous;
    parts = inspectSource(previous);
    if (selected) renderPanel(true);
    setLive('busy', 'Annulation…');
    try {
      await onApply(previous, { keepCamera: true, fromInspector: true });
      setLive('ok', 'Temps réel');
      return true;
    } catch (err) {
      setLive('error', 'Erreur');
      return false;
    }
  }

  /**
   * Annulation synchrone pour la barre d'outils : renvoie true si un état a
   * été restauré (indépendamment du temps que prend la réévaluation).
   */
  function undoImmediate() {
    if (typeof onUndo === 'function') { onUndo(); return true; }
    if (!history.length) return false;
    undoLast();      // la restauration aboutit de façon asynchrone
    return true;
  }

  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();

  // -------------------------------------------------------------------------
  // Surbrillance
  // -------------------------------------------------------------------------

  function clearOutline() {
    if (!outline) return;
    outline.parent?.remove(outline);
    outline.geometry?.dispose?.();
    outline.material?.dispose?.();
    outline = null;
    selectedNodes = [];
  }

  function makeOutline(nodes) {
    clearOutline();
    const scene = getScene();
    if (!scene || !nodes.length) return;
    const group = new THREE.Group();
    for (const node of nodes) {
      if (!node.geometry) continue;
      // Seuil très élevé : uniquement les arêtes de silhouette. Sur une
      // carrosserie lissée, un seuil bas dessinait un filet dense illisible.
      const edges = new THREE.EdgesGeometry(node.geometry, 75);
      const line = new THREE.LineSegments(
        edges,
        new THREE.LineBasicMaterial({ color: 0x7c5cf5, transparent: true, opacity: 0.85, depthTest: false })
      );
      line.renderOrder = 999;
      line.matrixAutoUpdate = false;
      line.matrix.copy(node.matrixWorld);
      group.add(line);
    }
    group.name = '__selection_outline';
    scene.add(group);
    outline = group;
    selectedNodes = nodes;
  }

  function hideOutline() {
    if (outline) outline.visible = false;
  }

  function showOutline() {
    if (outline) outline.visible = true;
  }

  // -------------------------------------------------------------------------
  // Correspondance nom de pièce → mailles
  // -------------------------------------------------------------------------

  function nodesForPart(name) {
    const mesh = getMesh();
    if (!mesh) return [];
    const out = [];
    mesh.traverse((child) => {
      if (!child.isMesh) return;
      const n = child.name || '';
      if (n === name || n.startsWith(name + '.') || n.startsWith(name + '_mesh')) { out.push(child); return; }
      // Maillage importé : le GLTFLoader crée un GROUPE nommé d'après la pièce
      // (« kart_01 ») dont les mailles enfants sont anonymes (mesh_0, mesh_1…).
      let p = child.parent;
      while (p && p !== mesh) {
        if (p.name === name) { out.push(child); return; }
        p = p.parent;
      }
    });
    return out;
  }

  // -------------------------------------------------------------------------
  // Données du modèle
  // -------------------------------------------------------------------------

  function partColor(name) {
    const nodes = nodesForPart(name);
    const m = nodes[0]?.material;
    const c = Array.isArray(m) ? m[0]?.color : m?.color;
    return c ? `#${c.getHexString()}` : '#7c5cf5';
  }

  function buildPartsMenu() {
    const menu = els.partsMenu;
    if (!menu) return;
    const mesh = getMesh();
    if (!mesh) {
      menu.innerHTML = '<div class="parts-menu-empty">Aucun modèle affiché.</div>';
      return;
    }
    const names = [...new Set(parts.map((p) => p.name))];
    if (!names.length) {
      menu.innerHTML = '<div class="parts-menu-empty">Aucune pièce nommée.<br>Donnez un nom à vos objets :<br><code>ma_piece = box(10,10,10)</code></div>';
      return;
    }
    menu.innerHTML = '';
    for (const name of names) {
      const count = nodesForPart(name).length;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'part-item' + (name === selected ? ' active' : '');
      btn.innerHTML = `<span class="swatch" style="background:${partColor(name)}"></span>
        <span class="pname">${escapeHtml(name)}</span>
        <span class="pcount">${count || ''}</span>`;
      btn.addEventListener('click', () => {
        selectPart(name, { fromMenu: true });
        menu.hidden = true;
        els.btnParts?.classList.remove('active');
      });
      menu.appendChild(btn);
    }
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // -------------------------------------------------------------------------
  // Sélection
  // -------------------------------------------------------------------------

  function selectPart(name, opts = {}) {
    selected = name;
    const nodes = nodesForPart(name);
    if (!nodes.length) {
      clearOutline();
    } else {
      makeOutline(nodes);
      // Léger zoom/centrage si la pièce est hors champ (depuis le menu pièces)
      if (opts.fromMenu) focusNodes(nodes);
    }
    renderPanel();
    buildPartsMenu();
    // Une fois qu'on a cliqué une pièce, l'indice a rempli son rôle.
    hideEmptyHint();
    onSelectionChange?.(name);
  }

  function focusNodes(nodes, force = false) {
    const camera = getCamera();
    const controls = ctx.getControls?.();
    if (!camera || !controls) return;
    const box = new THREE.Box3();
    for (const n of nodes) box.expandByObject(n);
    if (box.isEmpty()) return;
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3()).length();
    // Ne recadre que si la pièce est loin du centre de vue
    const target = controls.target;
    if (force || center.distanceTo(target) > size * 4) {
      const dir = camera.position.clone().sub(target).normalize();
      controls.target.copy(center);
      camera.position.copy(center).addScaledVector(dir, Math.max(size * 2.6, 1e-4));
      camera.near = Math.max(size / 500, 1e-5);
      camera.updateProjectionMatrix();
      controls.update();
    }
  }

  function deselect() {
    selected = null;
    clearOutline();
    els.panel.hidden = true;
    buildPartsMenu();
    onSelectionChange?.(null);
  }

  // -------------------------------------------------------------------------
  // Groupe « Transformation » universel (position / rotation / échelle)
  // -------------------------------------------------------------------------

  /**
   * État absolu d'une pièce : lu depuis le CODE (mêmes règles que le gizmo).
   * C'est ce qui rend n'importe quelle pièce éditable — y compris un
   * `load("kart.glb")` sans aucun `move`/`rot`/`scale` dans son code.
   */
  function currentTransform(part) {
    try {
      return readTransform(codeEditor.value, part);
    } catch (_) {
      return null;
    }
  }

  /** Pivot de rotation/échelle : centre du code (comme l'inspecteur, source de vérité). */
  function transformGroup(part) {
    const t = currentTransform(part);
    if (!t) return null;
    const r = roundTransform(t);
    const items = [
      ...['x', 'y', 'z'].map((a, i) => ({
        key: `tf_pos_${a}`, kind: 'number', label: `Position ${a.toUpperCase()}`,
        value: r.position[i], transform: 'position', index: i, step: 1, noSlider: true,
      })),
      ...['x', 'y', 'z'].map((a, i) => ({
        key: `tf_rot_${a}`, kind: 'number', label: `Rotation ${a.toUpperCase()} (°)`,
        value: r.rotation[i], transform: 'rotation', index: i, step: 1, noSlider: true,
      })),
      ...['x', 'y', 'z'].map((a, i) => ({
        key: `tf_scl_${a}`, kind: 'number', label: `Échelle ${a.toUpperCase()}`,
        value: r.scale[i], transform: 'scale', index: i, step: 0.05, noSlider: true,
      })),
    ];
    return { title: 'Transformation', icon: '✥', items, transformState: t };
  }

  /** Modifie un composant de la transformation et réécrit le code en conséquence. */
  function commitTransform(item, value) {
    const part = parts.find((p) => p.name === selected);
    if (!part) return;
    const from = currentTransform(part);
    if (!from) return;
    const t = roundTransform(from);
    const to = {
      position: [...t.position],
      rotation: [...t.rotation],
      scale: [...t.scale],
    };
    to[item.transform][item.index] = Number(value);
    // Le pivot du geste = centre géométrique du maillon (même valeur que le
    // gizmo) ; à défaut, la position déclarée.
    let pivot = null;
    try {
      const nodes = nodesForPart(selected);
      if (nodes.length) {
        const box = new THREE.Box3();
        for (const n of nodes) box.expandByObject(n);
        if (!box.isEmpty()) pivot = threeToSculta(box.getCenter(new THREE.Vector3()), unitFromCode(codeEditor.value, ctx.getUnit?.() || 'cm'));
      }
    } catch (_) { /* on retombe sur la position du code */ }
    const next = setTransform(codeEditor.value, selected, from, to, pivot);
    if (next === codeEditor.value) return;
    if (!burstOpen) {
      history.push(codeEditor.value);
      if (history.length > 60) history.shift();
      burstOpen = true;
      updateUndoButton();
    }
    clearTimeout(burstTimer);
    burstTimer = setTimeout(() => { burstOpen = false; }, 700);
    codeEditor.value = next;
    source = next;
    parts = inspectSource(next);
    scheduleApply(next);
  }

  // -------------------------------------------------------------------------
  // Rendu du panneau
  // -------------------------------------------------------------------------

  let panelKey = null;
  let analysisKey = null;    // dernière pièce dont la carte d'analyse a été rendue

  /** Signature de structure : si elle change, le DOM doit être reconstruit. */
  function structureKey(part) {
    const tf = transformGroup(part) ? 'tf|' : '';
    return tf + part.groups.map((g) => g.title + ':' + g.items.map((i) => i.key + ':' + i.kind).join(',')).join('|');
  }

  function renderPanel(force = false) {
    if (!selected) {
      els.panel.hidden = true;
      return;
    }
    const part = parts.find((p) => p.name === selected);
    if (!part) {
      els.panel.hidden = true;
      return;
    }
    const key = structureKey(part);
    if (!force && key === panelKey && !els.panel.hidden) {
      // Même structure : on rafraîchit les valeurs, on ne reconstruit pas le
      // DOM (sinon le curseur qu'on est en train de glisser disparaît).
      renderStats(part);
      refreshPanelValues();
      if (analysisKey !== selected) { analysisKey = selected; renderAnalysis(); }
      return;
    }
    panelKey = key;

    els.panel.hidden = false;
    els.name.textContent = selected;
    renderStats(part);
    els.parts.textContent = `${parts.length} pièce${parts.length > 1 ? 's' : ''}`;
    els.body.innerHTML = '';
    const tf = transformGroup(part);
    const groups = tf ? [tf, ...part.groups] : part.groups;
    if (!groups.length) {
      els.body.innerHTML = `<div class="inspector-empty">Cette pièce ne contient aucun réglage numérique simple.<br>Elle est peut-être calculée à partir d'autres pièces :<br>sélectionnez plutôt l'une de ses formes de base.</div>`;
      renderAnalysis();
      return;
    }
    const items = [];
    for (const group of groups) {
      const section = document.createElement('div');
      section.className = 'param-group' + (group.shared ? ' param-group--shared' : '');
      const title = document.createElement('div');
      title.className = 'param-group-title';
      title.textContent = `${group.icon} ${group.title}`;
      section.appendChild(title);
      // Bouton « retirer cette opération » (fourni par l'interface de création)
      if (sceneUI) sceneUI.decorateGroup(section, group.title);

      if (group.shared) {
        // Ces valeurs vivent dans une fonction `def` : les modifier change
        // d'un coup TOUTES les pièces qui l'utilisent (les 4 jantes, etc.).
        // On le dit franchement plutôt que de laisser croire à une édition
        // locale qu'on ne sait pas encore faire proprement.
        const count = parts.filter((p) => p.defName === group.defName).length;
        const note = document.createElement('div');
        note.className = 'param-shared';
        note.innerHTML = `<span aria-hidden="true">ⓘ</span> Modifie les <b>${count}</b> pièces de type <code>${escapeHtml(group.defName)}()</code>`;
        section.appendChild(note);
      }

      for (const item of group.items) {
        section.appendChild(renderControl(item));
        items.push(item);
      }
      els.body.appendChild(section);
    }
    flatItems = items;
    renderAnalysis();
  }

  /** (Re)rend la carte d'analyse de la pièce sélectionnée. */
  function renderAnalysis() {
    if (!analysisHost.parentElement) els.body.appendChild(analysisHost);
    else if (els.body.lastElementChild !== analysisHost) els.body.appendChild(analysisHost);
    analysis.render(analysisBody, selected);
  }

  function renderStats(part) {
    const nodes = nodesForPart(selected);

    let triCount = 0;
    for (const n of nodes) {
      const g = n.geometry;
      if (!g) continue;
      triCount += (g.index ? g.index.count : g.attributes.position.count) / 3;
    }
    const box = new THREE.Box3();
    for (const n of nodes) box.expandByObject(n);
    const size = box.getSize(new THREE.Vector3());
    els.sub.textContent = `${Math.round(triCount).toLocaleString('fr-FR')} triangles · ${fmt(size.x)}×${fmt(size.y)}×${fmt(size.z)}`;
    els.parts.textContent = `${parts.length} pièce${parts.length > 1 ? 's' : ''}`;
  }

  function fmt(v) {
    if (!Number.isFinite(v)) return '—';
    const a = Math.abs(v);
    if (a >= 100) return Math.round(v).toString();
    if (a >= 10) return v.toFixed(1).replace(/\.0$/, '');
    return v.toFixed(2).replace(/\.?0+$/, '');
  }

  function renderControl(item) {
    const row = document.createElement('div');
    row.className = 'param-row';
    const label = document.createElement('label');
    label.className = 'param-label';
    label.textContent = item.label;
    label.title = item.label;
    row.appendChild(label);

    const wrap = document.createElement('div');
    wrap.className = 'param-control';

    if (item.kind === 'color') {
      const input = document.createElement('input');
      input.type = 'color';
      input.className = 'param-color';
      input.value = item.value;
      let raf = null;
      input.addEventListener('input', () => {
        if (raf) cancelAnimationFrame(raf);
        raf = requestAnimationFrame(() => {
          const nums = hexToNums(input.value);
          commitItem('mat_color', `(${nums.join(',')})`);
        });
      });
      wrap.appendChild(input);

    } else if (item.kind === 'ref') {
      const chip = document.createElement('span');
      chip.className = 'param-ref';
      chip.textContent = item.value;
      wrap.appendChild(chip);

    } else if (item.kind === 'text') {
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'param-text';
      input.value = item.value;
      input.addEventListener('input', () => {
        commitItem(item.key, `"${input.value.replace(/"/g, '\\"')}"`, { deferEditor: true });
      });
      wrap.appendChild(input);

    } else if (item.kind === 'choice') {
      const sel = document.createElement('select');
      sel.className = 'param-select';
      for (const opt of item.options) {
        const o = document.createElement('option');
        o.value = opt;
        o.textContent = opt;
        if (opt === item.value) o.selected = true;
        sel.appendChild(o);
      }
      sel.addEventListener('change', () => commitItem(item.key, sel.value));
      wrap.appendChild(sel);

    } else if (item.noSlider) {
      // Transformation : champ numérique seul (pas de curseur sur des valeurs
      // absolues potentiellement très grandes).
      const num = document.createElement('input');
      num.type = 'number';
      num.className = 'param-number param-number--wide';
      num.step = item.step ?? 1;
      num.value = fmtInput(item.value);
      let raf = null;
      const push = () => {
        const v = Number(num.value);
        if (num.value === '' || num.value === '-' || !Number.isFinite(v)) return;
        if (raf) cancelAnimationFrame(raf);
        raf = requestAnimationFrame(() => commitItem(item.key, fmtCode(v, false)));
      };
      num.addEventListener('input', push);
      num.addEventListener('blur', () => {
        const v = Number(num.value);
        if (!Number.isFinite(v)) { num.value = fmtInput(item.value); return; }
        num.value = fmtInput(v);
      });
      wrap.appendChild(num);

    } else {
      // Nombre : curseur + champ numérique
      const isInt = item.kind === 'int';
      const { min, max, step } = boundsFor(item);
      const slider = document.createElement('input');
      slider.type = 'range';
      slider.className = 'param-slider';
      slider.min = min; slider.max = max;
      slider.step = isInt ? 1 : step;
      slider.value = clamp(item.value, min, max);

      const num = document.createElement('input');
      num.type = 'number';
      num.className = 'param-number';
      num.step = isInt ? 1 : step;
      num.value = fmtInput(item.value);

      let raf = null;
      const push = (raw, fromSlider) => {
        const v = Number(raw);
        if (!Number.isFinite(v)) return;
        if (!fromSlider) slider.value = clamp(v, min, max);
        else num.value = fmtInput(v);
        if (raf) cancelAnimationFrame(raf);
        raf = requestAnimationFrame(() => commitItem(item.key, fmtCode(v, isInt)));
      };

      slider.addEventListener('input', () => push(slider.value, true));
      num.addEventListener('input', () => {
        if (num.value === '' || num.value === '-') return;
        push(num.value, false);
      });
      num.addEventListener('blur', () => {
        const v = Number(num.value);
        if (!Number.isFinite(v)) { num.value = fmtInput(item.value); return; }
        num.value = fmtInput(v);
      });

      wrap.appendChild(slider);
      wrap.appendChild(num);
    }

    row.appendChild(wrap);
    return row;
  }

  /** Bornes plausibles pour un paramètre non contraint par le schéma. */
  function boundsFor(item) {
    if (item.min != null && item.max != null) {
      return { min: item.min, max: item.max, step: item.step ?? (item.kind === 'int' ? 1 : 0.01) };
    }
    if (item.kind === 'int') return { min: 1, max: 256, step: 1 };
    const v = Math.abs(Number(item.value) || 0);
    let span;
    if (v === 0) span = 100;
    else if (v < 1) span = 2;
    else span = v * 2;
    const min = Number((item.value || 0) - span).toFixed(3);
    const max = Number((Number(item.value || 0) + span).toFixed(3));
    return {
      min: Math.min(min, 0),
      max: Math.max(max, 1),
      step: span / 200,
    };
  }

  function clamp(v, a, b) { return Math.max(a, Math.min(b, Number(v))); }

  function fmtInput(v) {
    if (!Number.isFinite(v)) return '';
    const a = Math.abs(v);
    if (a >= 100) return String(Math.round(v * 10) / 10);
    if (a >= 1) return String(Math.round(v * 100) / 100);
    return String(Math.round(v * 1000) / 1000);
  }

  function fmtCode(v, isInt) {
    if (isInt) return String(Math.round(v));
    return String(Math.round(v * 1000) / 1000);
  }

  // -------------------------------------------------------------------------
  // Édition → code → réévaluation
  // -------------------------------------------------------------------------

  /**
   * Applique une modification au paramètre identifié par sa clé stable
   * (ex. « box_sx », « move_mx », « mat_color »). On retrouve ainsi le bon
   * emplacement dans le code même après que les offsets ont bougé.
   */
  function commitItem(key, replacement, opts = {}) {
    const item = flatItems.find((it) => it.key === key);
    if (!item) return;
    if (item.transform) {
      commitTransform(item, Number(replacement));
      return;
    }

    // Offsets recalculés depuis le texte courant : indispensable, sinon une
    // deuxième modification écrirait sur la plage périmée et corromprait le
    // code (bug observé : « 69.929.6 » au lieu de « 69.9 »).
    const part = parts.find((p) => p.name === selected);
    if (part) {
      const fresh = analyzePart(part, codeEditor.value).flatMap((g) => g.items);
      const f = fresh.find((it) => it.key === key);
      if (f) { item.start = f.start; item.end = f.end; }
    }
    commit(item.start, item.end, replacement, opts);
  }

  /**
   * Applique une modification de paramètre.
   * On édite le code source, on resynchronise l'éditeur, puis on relance
   * l'évaluation avec un anti-rebond court (≈140 ms).
   */
  function commit(keyStart, keyEnd, replacement, opts = {}) {
    // On retrouve le paramètre par sa position dans la liste (les offsets
    // peuvent avoir bougé depuis le rendu du contrôle).
    const start = keyStart;
    const end = keyEnd;

    const code = codeEditor.value;
    if (code.slice(start, end) === replacement) return;
    const next = applyEdit(code, start, end, replacement);

    // Historique : un seul point d'entrée par rafale de modifications, pour
    // qu'« Annuler » revienne à l'état d'avant le glissement, pas au pixel près.
    if (!burstOpen) {
      history.push(code);
      if (history.length > 60) history.shift();
      burstOpen = true;
      updateUndoButton();
    }
    clearTimeout(burstTimer);
    burstTimer = setTimeout(() => { burstOpen = false; }, 700);

    // Toujours réécrire l'éditeur : `scheduleApply` relit `codeEditor.value`.
    // `deferEditor` évite seulement de déplacer le curseur d'un champ texte.
    const delta = replacement.length - (end - start);
    const selStart = codeEditor.selectionStart;
    codeEditor.value = next;
    if (!opts.deferEditor && document.activeElement === codeEditor) {
      const p = selStart > end ? selStart + delta : selStart;
      codeEditor.setSelectionRange(p, p);
    }

    source = next;
    // Les offsets de TOUS les paramètres sont désormais périmés : on les
    // recalcule immédiatement pour que le glissement suivant soit correct.
    parts = inspectSource(next);
    resyncItems();
    scheduleApply(next);
  }

  function scheduleApply(code) {
    if (pending) clearTimeout(pending);
    setLive('busy', 'Mise à jour…');
    pending = setTimeout(async () => {
      pending = null;
      try {
        // Les offsets changent après réévaluation : on ré-analyse pour que les
        // contrôles suivants visent les bonnes plages.
        parts = inspectSource(codeEditor.value);
        await onApply(codeEditor.value, { keepCamera: true, fromInspector: true, burst: true });
        setLive('ok', 'Temps réel');
        // Le modèle vient d'être remplacé : on récupère les nouveaux offsets
        // depuis le texte courant, puis on rafraîchit les valeurs affichées.
        parts = inspectSource(codeEditor.value);
        if (selected) {
          if (!parts.some((p) => p.name === selected)) deselect();
          else refreshPanelValues();
        }
      } catch (err) {
        // Une valeur saisie à la main peut produire du code invalide (ex. un
        // nombre négatif là où le moteur attend un rayon). Plutôt que de
        // laisser l'utilisateur coincé devant une preview figée et un code
        // cassé, on revient au dernier état qui a fonctionné et on le signale.
        const broken = codeEditor.value;
        const valid = history.length ? history[history.length - 1] : null;
        if (valid) {
          codeEditor.value = valid;
          source = valid;
          parts = inspectSource(valid);
          try {
            await onApply(valid, { keepCamera: true, fromInspector: true });
          } catch (_) { /* on garde au moins l'ancienne preview */ }
          if (selected) renderPanel(true);
          updateUndoButton();
        }
        setLive('error', `Valeur refusée — ${shortReason(err)}`);
        console.warn('Édition refusée par le moteur :', err?.message, '\nCode rejeté :', broken);
      }
    }, 140);
  }

  /**
   * Ré-extrait les paramètres depuis le code courant et rafraîchit le DOM
   * SANS le reconstruire (indispensable pendant qu'on fait glisser un curseur).
   *
   * ⚠️ Les offsets des paramètres changent dès qu'une valeur écrite n'a plus
   * la même longueur (92 → 119.6). On les remet donc TOUJOURS à jour ici,
   * sinon la modification suivante écrit au mauvais endroit et corrompt le
   * code (bug observé : « 69.929.6 »).
   */
  function resyncItems() {
    const part = parts.find((p) => p.name === selected);
    if (!part) return false;
    const tf = transformGroup(part);
    const fresh = [...(tf ? [tf] : []), ...analyzePart(part, codeEditor.value)];
    const freshItems = fresh.flatMap((g) => g.items);
    if (freshItems.length !== flatItems.length) return false;
    for (let i = 0; i < freshItems.length; i++) {
      const item = freshItems[i];
      const target = flatItems[i];
      if (!target || target.key !== item.key) return false;
      target.value = item.value;
      if (item.start != null) { target.start = item.start; target.end = item.end; }
    }
    return true;
  }

  function refreshPanelValues() {
    resyncItems();
    const rows = els.body.querySelectorAll('.param-row');
    flatItems.forEach((item, i) => {
      const row = rows[i];
      if (!row) return;
      const slider = row.querySelector('.param-slider');
      const num = row.querySelector('.param-number');
      if (num && document.activeElement !== num) {
        // On ne réécrit pas la valeur du curseur qu'on est en train de
        // déplacer : sinon il saute en arrière pendant le glissement.
        if (slider && document.activeElement !== slider) slider.value = item.value;
        num.value = fmtInput(item.value);
      }
      const color = row.querySelector('.param-color');
      if (color && document.activeElement !== color) color.value = item.value;
    });
  }

  /** Message d'erreur court, lisible par un non-codeur. */
  function shortReason(err) {
    const m = String(err?.message || '');
    if (/watertight|non.?manifold/i.test(m)) return 'forme non fermée';
    if (/expected|unexpected|syntax/i.test(m)) return 'valeur non valide';
    if (/radius|positive/i.test(m)) return 'valeur trop petite';
    return 'réglage impossible';
  }

  function setLive(kind, text) {
    if (!els.live) return;
    els.live.className = 'inspector-live' + (kind === 'busy' ? ' busy' : kind === 'error' ? ' error' : '');
    els.live.innerHTML = `<i></i> ${escapeHtml(text)}`;
  }

  // -------------------------------------------------------------------------
  // Picking à la souris
  // -------------------------------------------------------------------------

  let downPos = null;

  function onPointerDown(e) {
    if (e.button !== 0) return;
    downPos = { x: e.clientX, y: e.clientY };
  }

  function onPointerUp(e) {
    if (e.button !== 0 || !downPos) return;
    const dx = e.clientX - downPos.x;
    const dy = e.clientY - downPos.y;
    downPos = null;
    // Un glissement = rotation de la caméra, pas une sélection
    if (Math.hypot(dx, dy) > 5) return;
    pick(e);
  }

  function pick(e) {
    const mesh = getMesh();
    const camera = getCamera();
    if (!mesh || !camera) return;
    const rect = els.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

    raycaster.setFromCamera(pointer, camera);
    const hits = raycaster.intersectObject(mesh, true);
    if (!hits.length) { deselect(); return; }

    // Plusieurs pièces se superposent souvent (carrosserie + intérieur +
    // vitrage…). Prendre la première serait décevant : on choisit la pièce
    // qui a le plus grand écran au point cliqué, sans traverser une paroi.
    // Règle : on examine les premières mailles rencontrées sur une profondeur
    // raisonnable, et on garde celle dont l'impact projeté est le plus central.
    const near = hits.slice(0, 14);
    const scored = near.map((hit, idx) => {
      const name = partNameOf(hit.object);
      const tri = triCountOf(hit.object);
      // Profondeur relative : une pièce juste derrière une autre est pénalisée
      const depthPenalty = idx * 0.8;
      return { hit, name, score: Math.log10(1 + tri) * 10 - depthPenalty };
    }).filter((s) => s.name);

    if (!scored.length) { deselect(); return; }
    scored.sort((a, b) => b.score - a.score);
    selectPart(scored[0].name, { highlightOnly: true });
  }

  function triCountOf(object) {
    const g = object?.geometry;
    if (!g) return 0;
    return (g.index ? g.index.count : (g.attributes?.position?.count || 0)) / 3;
  }

  function partNameOf(object) {
    let node = object;
    while (node) {
      if (node.name && parts.some((p) => p.name === node.name)) return node.name;
      node = node.parent;
    }
    return null;
  }


  // -------------------------------------------------------------------------
  // API publique
  // -------------------------------------------------------------------------

  function setSource(code, opts = {}) {
    source = code;
    // Un vrai remplacement de code repart d'un historique vierge ; une simple
    // ré-exécution du même code conserve de quoi annuler les retouches.
    if (!opts.keepHistory) {
      history.length = 0;
      burstOpen = false;
      updateUndoButton();
    }
    parts = inspectSource(code);
    // La sélection survit à une nouvelle exécution si la pièce existe encore
    if (selected && !parts.some((p) => p.name === selected)) deselect();
    else if (selected) {
      // Les offsets ont changé : on reconstruit le panneau
      renderPanel();
    }
    if (!getMesh()) hideEmptyHint();
    buildPartsMenu();
  }

  function afterRender(opts = {}) {
    analysis.invalidate();
    analysisKey = null;
    if (!selected) return;
    if (!els.panel.hidden) renderAnalysis();
    const nodes = nodesForPart(selected);
    if (!nodes.length) { deselect(); return; }
    if (!opts.keepCamera) return;
    // Le nouveau GLB remplace l'ancien : le liseré doit être reconstruit
    makeOutline(nodes);
  }

  function hideEmptyHint() {
    els.hint?.classList.add('hidden');
    els.canvas?.classList.remove('picking');
  }

  function mount() {
    if (!getMesh()) { hideEmptyHint(); return; }
    els.canvas?.classList.add('picking');
    els.hint?.classList.remove('hidden');
  }

  // Clavier : le canvas reste utilisable sans souris (Tab puis Entrée ouvre
  // la liste des pièces, les flèches passent de l'une à l'autre).
  function onCanvasKey(e) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      buildPartsMenu();
      els.partsMenu.hidden = false;
      els.btnParts?.classList.add('active');
      els.partsMenu?.querySelector('.part-item')?.focus();
    }
  }

  // Événements
  els.canvas?.addEventListener('pointerdown', onPointerDown);
  els.canvas?.addEventListener('keydown', onCanvasKey);
  els.canvas?.addEventListener('pointerup', onPointerUp);
  // Renommage : double-clic sur le titre de la pièce
  els.name?.addEventListener('dblclick', () => {
    if (!selected) return;
    const current = selected;
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'param-text';
    input.value = current;
    input.style.fontSize = '13.5px';
    input.style.fontWeight = '700';
    els.name.replaceWith(input);
    input.focus();
    input.select();

    let done = false;
    const close = (restoreName) => {
      if (done) return;
      done = true;
      input.replaceWith(els.name);
      if (restoreName) els.name.textContent = selected;
    };

    const apply = () => {
      if (done) return;
      const value = input.value.trim();
      if (!value || value === current) { close(true); return; }

      const res = renamePart(codeEditor.value, current, value);
      if (res.error) { close(true); setLive('error', res.error); return; }

      codeEditor.value = res.code;
      selected = res.name;
      parts = inspectSource(res.code);
      close(false);
      els.name.textContent = res.name;
      onApply(res.code, { keepCamera: true, fromInspector: true })
        .then(() => { setLive('ok', 'Temps réel'); refreshPanelValues(); })
        .catch(() => setLive('error', 'Renommage refusé'));
    };

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); apply(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
    });
    // Un clic ailleurs valide aussi (comportement attendu d'un champ)
    input.addEventListener('blur', apply);
  });

  els.close?.addEventListener('click', deselect);
  els.undo?.addEventListener('click', undoLast);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && selected) deselect();
  });
  els.btnParts?.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = els.partsMenu.hidden;
    buildPartsMenu();
    els.partsMenu.hidden = !open;
    els.btnParts.classList.toggle('active', open);
  });
  document.addEventListener('pointerdown', (e) => {
    if (!els.partsMenu || els.partsMenu.hidden) return;
    if (!els.partsMenu.contains(e.target) && e.target !== els.btnParts) {
      els.partsMenu.hidden = true;
      els.btnParts?.classList.remove('active');
    }
  });

  return {
    setSceneUI: (ui) => { sceneUI = ui; },
    setOnSelectionChange: (fn) => { onSelectionChange = fn; },
    setSource,
    afterRender,
    mount,
    deselect,
    selectPart,
    getSelected: () => selected,
    focusPart: (name) => {
      const nodes = nodesForPart(name);
      if (nodes.length) focusNodes(nodes, true);
    },
    getSource: () => source,
    undo: undoImmediate,
    getParts: () => parts,
    refresh: () => { parts = inspectSource(codeEditor.value); renderPanel(true); },
    // Resynchronisation après une modification écrite hors du panneau (gizmo) :
    // les offsets changent avec le code, et les valeurs affichées doivent suivre.
    setOutlineVisible: (v) => { if (v) showOutline(); else hideOutline(); },
    refreshFromCode: (code) => {
      // `code` est le code PROPOSÉ (pendant un glissement, l'éditeur contient
      // encore l'état de départ) : on analyse celui-là.
      const src = typeof code === 'string' ? code : codeEditor.value;
      parts = inspectSource(src);
      if (!selected) return;
      panelKey = null;          // force la reconstruction du DOM
      renderPanel(true);
    },
    hideHint: hideEmptyHint,
    refreshAnalysis: () => { analysis.invalidate(); analysisKey = null; if (selected && !els.panel.hidden) renderAnalysis(); },
  };
}
