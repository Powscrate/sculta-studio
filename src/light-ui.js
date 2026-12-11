/**
 * Sculta Studio — Panneau « Éclairage »
 *
 * Une popover ancrée sous le bouton de la barre de la vue 3D, dans le style des
 * menus « Pièces » et « Créer ». Chaque réglage est un curseur avec sa valeur
 * chiffrée : on voit immédiatement l'effet et le nombre exact.
 */

export const LIGHT_FIELDS = [
  {
    key: 'exposure',
    label: 'Luminosité',
    hint: "Niveau général de l'image",
    unit: '×',
    format: (v) => v.toFixed(2),
  },
  {
    key: 'azimuth',
    label: 'Direction',
    hint: 'Côté d’où vient la lumière principale',
    unit: '°',
    format: (v) => String(Math.round(v)),
  },
  {
    key: 'elevation',
    label: 'Hauteur',
    hint: 'Hauteur de la lumière principale',
    unit: '°',
    format: (v) => String(Math.round(v)),
  },
  {
    key: 'gloss',
    label: 'Reflet',
    hint: 'Netteté du reflet : 0 = satiné (éclaire la face), 1 = comme le fichier',
    unit: '',
    format: (v) => v.toFixed(2),
  },
  {
    key: 'ambient',
    label: 'Appoint',
    hint: 'Lumière douce sur les faces sombres (sans effet sur un métal pur)',
    unit: '',
    format: (v) => v.toFixed(2),
  },
];

export function createLightPanel(el, rig) {
  if (!el) return { open() {}, close() {}, toggle() {}, isOpen: () => false, sync() {} };

  // Construction unique du DOM : on met ensuite simplement à jour les valeurs.
  el.innerHTML = '';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'Réglages de l’éclairage');

  const head = document.createElement('div');
  head.className = 'light-head';
  head.innerHTML = '<span>☀ Éclairage</span>';
  el.appendChild(head);

  const rows = new Map();

  for (const field of LIGHT_FIELDS) {
    const { min, max, step } = rig.limits[field.key];

    const row = document.createElement('div');
    row.className = 'light-row';

    const top = document.createElement('div');
    top.className = 'light-row-top';
    const label = document.createElement('label');
    label.className = 'light-label';
    label.textContent = field.label;
    label.title = field.hint;
    label.htmlFor = `light-${field.key}`;
    const value = document.createElement('output');
    value.className = 'light-value';
    value.htmlFor = `light-${field.key}`;
    top.append(label, value);
    row.appendChild(top);

    const input = document.createElement('input');
    input.type = 'range';
    input.className = 'light-slider';
    input.id = `light-${field.key}`;
    input.min = min;
    input.max = max;
    input.step = step;
    row.appendChild(input);

    input.addEventListener('input', () => {
      rig.set({ [field.key]: Number(input.value) });
      sync();
    });

    // Double-clic sur le libellé : remet CE réglage à sa valeur d'origine.
    label.addEventListener('dblclick', () => {
      const def = rig.defaults[field.key];
      rig.set({ [field.key]: def });
      sync();
    });

    el.appendChild(row);
    rows.set(field.key, { input, value, field });
  }

  const foot = document.createElement('div');
  foot.className = 'light-foot';
  const resetBtn = document.createElement('button');
  resetBtn.type = 'button';
  resetBtn.className = 'btn btn-sm btn-secondary';
  resetBtn.textContent = '↺ Studio';
  resetBtn.title = 'Revenir au réglage d’origine';
  resetBtn.addEventListener('click', () => { rig.reset(); sync(); });
  const tip = document.createElement('span');
  tip.className = 'light-tip';
  tip.textContent = 'Double-clic sur un nom = valeur d’origine';
  foot.append(resetBtn, tip);
  el.appendChild(foot);

  /** Recopie l'état du rig dans les curseurs. */
  function sync() {
    const state = rig.getState();
    for (const [key, { input, value, field }] of rows) {
      const v = state[key];
      if (document.activeElement !== input) input.value = v;
      value.textContent = `${field.format(v)}${field.unit}`;
    }
  }

  let open = false;
  function setOpen(next) {
    open = next;
    el.hidden = !open;
    if (open) sync();
    // Le bouton de la barre doit refléter l'état, même quand la fermeture vient
    // d'un clic extérieur ou d'Échap (sinon il reste allumé pour rien).
    const btn = document.getElementById('btn-light');
    if (btn) {
      btn.classList.toggle('active', open);
      btn.setAttribute('aria-expanded', String(open));
    }
  }

  // Fermeture au clic extérieur et à Échap, comme les autres menus.
  document.addEventListener('pointerdown', (e) => {
    if (!open) return;
    if (el.contains(e.target) || e.target.closest?.('#btn-light')) return;
    setOpen(false);
  }, true);
  document.addEventListener('keydown', (e) => {
    if (open && e.key === 'Escape') setOpen(false);
  });

  setOpen(false);
  sync();

  return {
    open: () => setOpen(true),
    close: () => setOpen(false),
    toggle: () => setOpen(!open),
    isOpen: () => open,
    sync,
  };
}
