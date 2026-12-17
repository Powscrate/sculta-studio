/**
 * Sculta Studio — Analyse de pièce (inspecteur)
 *
 * Sous les réglages éditables, une carte « Analyse » résume ce que le moteur
 * sait du maillage sélectionné :
 *
 *  • santé topologique (`session.invariants(part)`) : étanchéité, manifold,
 *    orientation cohérente, faces dégénérées, composantes, genre, volume ;
 *  • morphologie (`session.features(part)`) : boîte, centre, symétrie,
 *    épaisseur de paroi, plans et cylindres détectés.
 *
 * Le coût WASM est réel sur une grosse pièce : le résultat est mis en cache
 * par (nom, révision de session) et le calcul n'est relancé que si la
 * révision a changé.
 */


const nf = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 });
const fmt = (v, d = 2) => {
  if (!Number.isFinite(v)) return '—';
  if (Math.abs(v) >= 1000) return nf.format(v);
  const s = v.toFixed(d);
  // Ne retirer les zéros finaux que s'il y a une partie décimale (« 360 » reste 360).
  return s.includes('.') ? s.replace(/\.?0+$/, '') : s;
};
const fmtInt = (v) => (Number.isFinite(v) ? nf.format(v) : '—');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function createAnalysis({ getSession, status }) {
  const cache = new Map();   // `${name}@${rev}` → { inv, feat } | null
  let rev = 0;

  /** Invalide le cache (nouvelle exécution, édition…). */
  function invalidate() { rev++; cache.clear(); }

  function collect(name) {
    const session = getSession?.();
    if (!session || !name) return null;
    const key = `${name}@${rev}`;
    if (cache.has(key)) return cache.get(key);
    let inv = null, feat = null;
    try { inv = session.invariants(name); } catch (_) {}
    try { feat = session.features(name)?.features || null; } catch (_) {}
    const out = inv || feat ? { inv, feat } : null;
    cache.set(key, out);
    return out;
  }

  function badge(ok, label) {
    return `<span class="an-badge ${ok ? 'ok' : 'bad'}" title="${esc(label)}">${ok ? '✓' : '✗'} ${esc(label)}</span>`;
  }
  function row(label, value, title = '') {
    return `<div class="an-row"${title ? ` title="${esc(title)}"` : ''}><span>${esc(label)}</span><b>${value}</b></div>`;
  }

  /** Rend la carte dans `host` pour la pièce `name`. */
  function render(host, name) {
    if (!host) return;
    const data = collect(name);
    if (!data) { host.innerHTML = ''; host.hidden = true; return; }
    host.hidden = false;
    const { inv, feat } = data;
    const parts = [];

    if (inv) {
      parts.push('<div class="an-group-title">Topologie</div>');
      const good = inv.watertight && inv.consistent_winding && !inv.non_manifold_edges && !inv.degenerate_faces && !inv.nan_verts;
      parts.push(`<div class="an-badges">
        ${badge(!!inv.watertight, inv.watertight ? 'Étanche' : 'Non étanche')}
        ${badge(!!inv.consistent_winding, 'Orientation')}
        ${badge(!inv.non_manifold_edges, 'Manifold')}
        ${good ? badge(true, 'Prête pour l’impression') : ''}
      </div>`);
      parts.push('<div class="an-grid">'
        + row('Sommets', fmtInt(inv.verts))
        + row('Arêtes', fmtInt(inv.edges))
        + row('Faces', fmtInt(inv.faces))
        + row('Triangles', fmtInt(inv.tris))
        + row('Composantes', fmtInt(inv.components))
        + row('Genre', String(inv.genus))
        + row('Volume', `${fmt(inv.volume)} mm³`, 'Unité du modèle')
        + row('Surface', `${fmt(inv.surface_area)} mm²`)
        + (inv.non_manifold_edges ? row('Arêtes non-manifold', fmtInt(inv.non_manifold_edges)) : '')
        + (inv.boundary_edges ? row('Arêtes ouvertes', fmtInt(inv.boundary_edges)) : '')
        + (inv.degenerate_faces ? row('Faces dégénérées', fmtInt(inv.degenerate_faces)) : '')
        + '</div>');
      if (inv.tags && typeof inv.tags === 'object') {
        const tags = Object.entries(inv.tags).slice(0, 8).map(([k, v]) => `${esc(k)}=${esc(v)}`).join(' · ');
        if (tags) parts.push(`<div class="an-tags">${tags}</div>`);
      }
    }

    if (feat) {
      parts.push('<div class="an-group-title">Morphologie</div>');
      const size = Array.isArray(feat.size) ? feat.size : null;
      const center = Array.isArray(feat.center) ? feat.center : null;
      if (size) parts.push(row('Dimensions', `${fmt(size[0])} × ${fmt(size[1])} × ${fmt(size[2])}`));
      if (center) parts.push(row('Centre', `(${fmt(center[0])}, ${fmt(center[1])}, ${fmt(center[2])})`));
      if (Array.isArray(feat.symmetry)) {
        const sym = feat.symmetry.map((s, i) => `${'XYZ'[i]}${s ? '✓' : '✗'}`).join(' ');
        parts.push(row('Symétrie', sym, 'Symétrie miroir selon X, Y, Z'));
      }
      const wall = feat.wall_thickness;
      if (wall && Number.isFinite(wall.min)) {
        parts.push(row('Paroi', `min ${fmt(wall.min)} · méd. ${fmt(wall.median)}`,
          `Épaisseur mesurée sur ${wall.samples ?? '—'} échantillons (p01 ${fmt(wall.p01)})`));
      }
      const planes = feat.planes || [];
      const cyls = feat.cylinders || [];
      if (planes.length) {
        parts.push(`<div class="an-sub">Plans (${planes.length})</div>`);
        for (const p of planes.slice(0, 4)) {
          parts.push(row(p.orientation || 'plan', `@ ${fmt(p.offset)} · ${fmt(p.area)} mm²`,
            `Centre (${(p.centroid || []).map((v) => fmt(v)).join(', ')}) · ${p.face_count} face(s)`));
        }
        if (planes.length > 4) parts.push(`<div class="an-more">+ ${planes.length - 4} autre${planes.length - 4 > 1 ? 's' : ''}</div>`);
      }
      if (cyls.length) {
        parts.push(`<div class="an-sub">Cylindres (${cyls.length})</div>`);
        for (const c of cyls.slice(0, 4)) {
          parts.push(row(`${c.kind || 'cyl'} ${c.axis_label || ''}`,
            `Ø${fmt(c.diameter)} · h ${fmt(c.height)} · ${fmt(c.arc_deg, 0)}°`,
            `Centre (${(c.center || []).map((v) => fmt(v)).join(', ')}) · rayon ${fmt(c.radius)}`));
        }
        if (cyls.length > 4) parts.push(`<div class="an-more">+ ${cyls.length - 4} autre${cyls.length - 4 > 1 ? 's' : ''}</div>`);
      }
    }

    host.innerHTML = parts.join('');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'an-copy';
    btn.textContent = 'Copier le rapport';
    btn.addEventListener('click', async () => {
      const text = buildReport(name, data);
      try {
        await navigator.clipboard.writeText(text);
        status?.('ready', 'Rapport d’analyse copié');
      } catch (_) {
        status?.('error', 'Copie impossible (presse-papiers refusé)');
      }
    });
    host.appendChild(btn);
  }

  function buildReport(name, { inv, feat }) {
    const lines = [`Analyse de « ${name} »`];
    if (inv) {
      lines.push('', '[Topologie]',
        `  étanche: ${inv.watertight} · orientation cohérente: ${inv.consistent_winding}`,
        `  non-manifold: ${inv.non_manifold_edges} arêtes / ${inv.non_manifold_verts} sommets · ouvertes: ${inv.boundary_edges} · dégénérées: ${inv.degenerate_faces}`,
        `  sommets=${inv.verts} arêtes=${inv.edges} faces=${inv.faces} triangles=${inv.tris} euler=${inv.euler} genre=${inv.genus} composantes=${inv.components}`,
        `  volume=${fmt(inv.volume, 3)} · surface=${fmt(inv.surface_area, 3)}`,
        `  bbox=[${inv.bbox_min.map((v) => fmt(v)).join(', ')}] → [${inv.bbox_max.map((v) => fmt(v)).join(', ')}]`);
    }
    if (feat) {
      lines.push('', '[Morphologie]',
        `  size=[${(feat.size || []).map((v) => fmt(v)).join(', ')}] · center=[${(feat.center || []).map((v) => fmt(v)).join(', ')}]`,
        `  symétrie=${(feat.symmetry || []).map((s) => (s ? 'oui' : 'non')).join('/')}`,
        `  paroi: min=${fmt(feat.wall_thickness?.min, 3)} médiane=${fmt(feat.wall_thickness?.median, 3)} p01=${fmt(feat.wall_thickness?.p01, 3)}`);
      for (const p of feat.planes || []) lines.push(`  plan ${p.orientation} @ ${fmt(p.offset, 3)} · aire ${fmt(p.area, 2)} · centre [${(p.centroid || []).map((v) => fmt(v, 2)).join(', ')}]`);
      for (const c of feat.cylinders || []) lines.push(`  cylindre ${c.kind} axe ${c.axis_label} r=${fmt(c.radius, 3)} d=${fmt(c.diameter, 3)} h=${fmt(c.height, 3)} arc=${fmt(c.arc_deg, 0)}° centre [${(c.center || []).map((v) => fmt(v, 2)).join(', ')}]`);
    }
    return lines.join('\n');
  }

  return { render, invalidate, buildReport };
}
