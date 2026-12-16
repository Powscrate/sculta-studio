/**
 * Sculta Studio — Panneau « Contrôle » (analyse d'assemblage du moteur)
 *
 * Le moteur analyse la scène : pièces qui s'interpénètrent, contacts, formes
 * très allongées… On traduit ces diagnostics en liste lisible, avec la pièce
 * concernée en puce cliquable (elle se sélectionne dans la vue).
 */

const LABELS = {
  PART_INTERSECTION: {
    title: 'Pièces qui s’interpénètrent',
    hint: 'Deux pièces se chevauchent : ajoutez un jeu (clearance) ou fusionnez-les (cut / add).',
  },
  EXTREME_ASPECT: {
    title: 'Forme très allongée',
    hint: 'Rapport d’aspect extrême : vérifiez que la pièce est bien une barre ou une antenne.',
  },
  FLUSH_CONTACT: { title: 'Contact affleurant', hint: 'Deux faces se touchent sans jeu.' },
};

export function createLintPanel(ctx) {
  const { viewEl, getCode, runLint, onSelect } = ctx;
  if (!viewEl) return { render() {}, bind() {}, refresh() {} };

  let lastCode = null;     // code analysé lors du dernier rendu
  let busy = false;

  function chip(name) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'lint-chip';
    b.textContent = name;
    b.title = `Sélectionner « ${name} »`;
    b.addEventListener('click', () => onSelect?.(name));
    return b;
  }

  function render(report) {
    viewEl.innerHTML = '';
    if (!report) {
      const p = document.createElement('div');
      p.className = 'lint-empty';
      p.textContent = 'Analyse indisponible : exécutez d’abord du code.';
      viewEl.appendChild(p);
      return;
    }
    const findings = Array.isArray(report.findings) ? report.findings : [];
    const contacts = Array.isArray(report.contacts) ? report.contacts : [];

    const head = document.createElement('div');
    head.className = 'lint-head ' + (report.clean ? 'ok' : 'warn');
    const counts = { warn: 0, info: 0, error: 0 };
    for (const f of findings) counts[f.severity] = (counts[f.severity] || 0) + 1;
    head.innerHTML = report.clean
      ? '<b>✓ Aucun problème détecté</b> — assemblage cohérent.'
      : `<b>${counts.warn || 0} avertissement${counts.warn > 1 ? 's' : ''}</b>`
        + (counts.error ? ` · <b class="err">${counts.error} erreur(s)</b>` : '')
        + (contacts.length ? ` · ${contacts.length} contact${contacts.length > 1 ? 's' : ''}` : '');
    viewEl.appendChild(head);

    if (findings.length) {
      // Regroupement par code : sur un gros assemblage (70+ alertes), une
      // ligne par alerte était illisible. Une ligne par TYPE, avec les pièces
      // concernées en puces cliquables.
      const groups = new Map();
      for (const f of findings) {
        const g = groups.get(f.code) || { code: f.code, severity: f.severity || 'warn', parts: [], count: 0 };
        g.count++;
        const names = String(f.part || '').split('<->').map((x) => x.trim()).filter(Boolean);
        for (const n of names) if (!g.parts.includes(n)) g.parts.push(n);
        if (names.length === 0 && f.message) g.message = f.message;
        groups.set(f.code, g);
      }
      const ul = document.createElement('div');
      ul.className = 'lint-list';
      for (const g of groups.values()) {
        const meta = LABELS[g.code];
        const item = document.createElement('div');
        item.className = `lint-item sev-${g.severity}`;
        const badge = document.createElement('span');
        badge.className = 'lint-badge';
        badge.textContent = g.count > 1 ? `×${g.count}` : (g.severity === 'error' ? 'ERR' : 'AVIS');
        const title = document.createElement('span');
        title.className = 'lint-title';
        title.innerHTML = `<b>${meta ? meta.title : escapeHtml(g.code)}</b>`
          + (meta ? `<span class="lint-hint">${meta.hint}</span>` : '')
          + (g.message ? `<span class="lint-hint">${escapeHtml(g.message)}</span>` : '');
        const where = document.createElement('span');
        where.className = 'lint-where';
        const MAX = 10;
        g.parts.slice(0, MAX).forEach((p) => where.appendChild(chip(p)));
        if (g.parts.length > MAX) {
          const more = document.createElement('span');
          more.className = 'lint-more';
          more.textContent = `+${g.parts.length - MAX}`;
          more.title = g.parts.slice(MAX).join(', ');
          where.appendChild(more);
        }
        item.append(badge, title, where);
        ul.appendChild(item);
      }
      viewEl.appendChild(ul);
    }

    if (contacts.length) {
      const kinds = {};
      for (const c of contacts) kinds[c.kind] = (kinds[c.kind] || 0) + 1;
      const leg = document.createElement('div');
      leg.className = 'lint-legend';
      const t = {
        Intersecting: 'interpénétrantes',
        FlushContact: 'affleurantes',
        Separated: 'séparées',
        Touching: 'au contact',
      };
      leg.textContent = 'Contacts entre pièces : '
        + Object.entries(kinds).map(([k, n]) => `${n} ${t[k] || k.toLowerCase()}`).join(' · ');
      viewEl.appendChild(leg);
    }
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  /** Relance l'analyse si le code a changé (ou si `force`). */
  async function refresh(force = false) {
    const code = getCode?.() || '';
    if (!force && code === lastCode) return;
    if (busy) return;
    busy = true;
    try {
      const report = await runLint?.();
      if (report) { lastCode = code; render(report); }
      else { lastCode = null; render(null); }
    } catch (err) {
      lastCode = null;
      render(null);
    } finally {
      busy = false;
    }
  }

  return {
    render, refresh,
    bind: () => {},
    invalidate: () => { lastCode = null; },
  };
}
