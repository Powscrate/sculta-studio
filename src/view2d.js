/**
 * Sculta Studio — Aperçu 2D multi-vues et bascule 3D ⇄ 2D
 *
 * Extrait de main.js : tout ce qui concerne
 *   • la planche 2D (6 vues dessinées par le moteur WASM, grille ou vue unique) ;
 *   • la bascule manuelle 3D temps réel ⇄ planche 2D (boutons, Maj+4, préférence
 *     mémorisée dans localStorage) ;
 *   • le mode dégradé sans WebGL (bandeau explicatif + repli 2D forcé).
 *
 * L'état vivant (renderer, session, currentMesh…) est lu via le `ctx` fourni par
 * main.js : des accesseurs, donc toujours à jour.
 */

export function createView2D(ctx) {
  const VIEW2D_KEY = 'sculta.view2d.v1';
  let view2D = (() => { try { return localStorage.getItem(VIEW2D_KEY) === '1'; } catch (_) { return false; } })();
  let mvMode = 'grid';
  let mvSingleView = null;
  let mvgSeq = 0;
  // Cache des PNG 2D déjà rendus (Blob masqué), par session de rendu + vue +
  // taille : basculer grille ⇄ unique ou redimensionner ne re-rend plus le
  // moteur. La session change à chaque exécution / changement de visibilité,
  // donc l'identité de l'objet suffit comme clé d'invalidation.
  let mvCacheSession = null;
  const mvCache = new Map();

  /** L'aperçu 2D est-il actif ? (WebGL absent OU bascule manuelle 3D→2D.) */
  function is2D() {
    return !ctx.renderer || view2D;
  }

  /** Met à jour les boutons segmentés 3D/2D de la barre de l'aperçu. */
  function syncViewModeButtons() {
    const b3 = document.getElementById('btn-view-3d');
    const b2 = document.getElementById('btn-view-2d');
    const two = is2D();
    if (b3) {
      b3.classList.toggle('active', !two);
      b3.setAttribute('aria-pressed', String(!two));
      b3.disabled = !ctx.renderer;
      b3.title = ctx.renderer ? 'Vue 3D interactive' : 'WebGL indisponible : 3D temps réel impossible';
    }
    if (b2) {
      b2.classList.toggle('active', two);
      b2.setAttribute('aria-pressed', String(two));
      b2.title = ctx.renderer
        ? 'Planche 2D multi-vues, dessinée par le moteur (Maj + 4)'
        : 'WebGL indisponible : planche 2D multi-vues (forcée)';
    }
  }

  /**
   * Bascule l'aperçu entre la 3D temps réel (Three.js) et la planche 2D
   * multi-vues (moteur logiciel). Sans WebGL, seul le 2D est possible.
   */
  function setView2D(on, opts = {}) {
    const next = !!on;
    if (!next && !ctx.renderer) return;          // pas de 3D sans WebGL
    if (next === view2D && !opts.force) { syncViewModeButtons(); return; }
    view2D = next;
    ctx.onModeChange?.(view2D);
    // Sans WebGL la 2D est subie : on ne la mémorise pas comme préférence.
    if (ctx.renderer) { try { localStorage.setItem(VIEW2D_KEY, view2D ? '1' : '0'); } catch (_) {} }
    applyViewMode();
    if (view2D) {
      ctx.lightPanel?.close();
      if (ctx.currentMesh) renderFallbackPreview();
      ctx.setStatus('ready', 'Vue 2D multi-vues');
    } else {
      mvgSeq++;
      hideMultiView();
      ctx.onWindowResize();
      ctx.setStatus('ready', 'Vue 3D interactive');
    }
  }

  /** Applique l'état 2D/3D courant au DOM et aux contrôles (idempotent). */
  function applyViewMode() {
    const two = is2D();
    ctx.previewWrap?.classList.toggle('mode-2d', two);
    syncViewModeButtons();
    if (ctx.controls) ctx.controls.enabled = !two;
    if (!two) return;
    ensureFallbackUI();
    const bar = document.getElementById('mv-bar');
    if (bar) bar.hidden = !ctx.currentMesh;
    layoutMultiView();
  }

  function toggleView2D() {
    if (!ctx.renderer) { ctx.setStatus('ready', 'WebGL indisponible : le mode 2D reste actif'); return; }
    setView2D(!view2D);
  }

  /**
   * Mode dégradé « sans WebGL » : la 3D temps réel (Three.js) est impossible,
   * mais TOUT le reste fonctionne — moteur WASM, exécution du code, outliner,
   * inspecteur, export GLB/STL/STEP/OBJ/3MF/SVG/PNG, fichiers, historique. On
   * affiche la planche 2D multi-vues rendue par le moteur logiciel + une explication.
   */
  function showWebGLFallback() {
    if (!ctx.previewWrap) return;
    view2D = true;                          // forcé : pas de 3D sans WebGL
    ctx.previewWrap.classList.add('mode-2d');   // masque gizmo, libellé de vue, etc.
    syncViewModeButtons();
    ensureFallbackUI();
    if (!document.getElementById('webgl-notice')) {
      const notice = document.createElement('div');
      notice.id = 'webgl-notice';
      notice.className = 'webgl-notice';
      notice.setAttribute('role', 'alert');
      notice.innerHTML = `<div><b>WebGL indisponible — mode 2D multi-vues.</b><br>
        Le reste de Sculta Studio fonctionne (code, outliner, réglages, exports). Les vues sont dessinées
        par le moteur logiciel : touches <b>1/3/7</b> = une vue en grand, <b>5</b> = grille ⇄ vue unique.
        <span class="wn-extra">Pour retrouver la 3D interactive : activez l’accélération matérielle dans les réglages du
        navigateur ou mettez à jour le pilote graphique.</span>
        <span class="webgl-detail">(${String(ctx.webglFailure?.message || 'contexte WebGL refusé').replace(/</g, '&lt;')})</span></div>
        <span class="webgl-actions">
          <button type="button" class="btn btn-sm" id="webgl-notice-retry" title="Recharger la page pour retenter WebGL">Réessayer</button>
          <button type="button" class="btn btn-sm" id="webgl-notice-close" title="Masquer cet avertissement">Masquer</button>
        </span>`;
      ctx.previewWrap.appendChild(notice);
      notice.querySelector('#webgl-notice-close')?.addEventListener('click', () => {
        notice.remove();
        layoutMultiView();   // la place libérée est redistribuée aux tuiles
      });
      notice.querySelector('#webgl-notice-retry')?.addEventListener('click', () => location.reload());
    }
  }

  // ---------------------------------------------------------------------------
  // Mode 2D (sans WebGL) : grille multi-vues + vue unique, rendues par le moteur
  // ---------------------------------------------------------------------------

  /**
   * Les vues « Blender » de l'application sont nommées d'après la direction de
   * la CAMÉRA : « face » = on regarde depuis +X, « right » = depuis −Y (côté
   * droit), « top » = depuis +Z. Le moteur logiciel nomme ses vues d'après
   * l'axe REGARDÉ : son `front` regarde depuis −Y, son `right` depuis +X. D'où
   * la table de traduction ci-dessous (vérifiée sur 6 cubes colorés) :
   *   app face(+X) → moteur 'right'     app right(−Y) → moteur 'front'
   *   app back(−X) → moteur 'left'      app left(+Y)  → moteur 'back'
   *   app top(+Z)  → moteur 'top'       app bottom(−Z) : N'EXISTE PAS côté moteur
   * `flip` retourne l'image verticalement (Dessous = Dessus vu par dessous :
   * +X à droite, +Y vers le bas, comme la caméra WebGL).
   * `color` reprend le code couleur des axes (axes.js : X rouge, Y vert, Z bleu).
   */
  const MV_VUES = {
    face:   { engine: 'right', flip: false, label: 'Face',    axis: '+X', color: '#f0605d' },
    right:  { engine: 'front', flip: false, label: 'Droite',  axis: '−Y', color: '#5ddc7a' },
    top:    { engine: 'top',   flip: false, label: 'Dessus',  axis: '+Z', color: '#5b9cff' },
    back:   { engine: 'left',  flip: false, label: 'Arrière', axis: '−X', color: '#f0605d' },
    left:   { engine: 'back',  flip: false, label: 'Gauche',  axis: '+Y', color: '#5ddc7a' },
    bottom: { engine: 'top',   flip: true,  label: 'Dessous', axis: '−Z', color: '#5b9cff' },
    iso:    { engine: 'iso',   flip: false, label: 'Iso',     axis: '3/4', color: '#7c5cf5' },
  };
  // Tuiles de la grille (ordre visuel, 3 × 2) et ordre de RENDU (l'iso, la plus
  // parlante, arrive la première ; le moteur est synchrone : une vue par frame).
  const MV_GRID  = ['face', 'right', 'top', 'back', 'left', 'iso'];
  const MV_ORDER = ['iso', 'face', 'right', 'top', 'back', 'left'];
  const MV_TILE_SIZE = 480;     // côté du PNG rendu pour une tuile (affiché ≤ 360 px)
  const MV_SINGLE_SIZE = 1100;  // côté du PNG en vue unique (comme avant)

  /** Crée (une seule fois) l'image unique, la grille 6 vues et la barre de mode. */
  function ensureFallbackUI() {
    if (!ctx.previewWrap) return null;
    if (document.getElementById('preview-fallback-frame')) return true;

    // --- Vue unique : image + pastille de vue (couvre le libellé anglais gravé
    // dans le PNG par le moteur, qui ne correspond pas à nos noms de vues).
    const frame = document.createElement('div');
    frame.id = 'preview-fallback-frame';
    frame.className = 'fb-frame';
    frame.hidden = true;
    frame.innerHTML = `<div class="fb-box">
        <img id="preview-fallback" class="preview-fallback" alt="Aperçu statique du modèle (WebGL indisponible)" hidden>
        <span class="fb-tag" id="fb-tag" aria-hidden="true"></span>
      </div>`;
    ctx.previewWrap.appendChild(frame);

    // --- Grille multi-vues : 6 tuiles cliquables (un clic = vue en grand).
    const grid = document.createElement('div');
    grid.id = 'preview-multiview';
    grid.className = 'preview-multiview';
    grid.hidden = true;
    grid.setAttribute('role', 'group');
    grid.setAttribute('aria-label', 'Vues multiples du modèle (mode 2D)');
    for (const key of MV_GRID) {
      const meta = MV_VUES[key];
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = 'mv-cell';
      cell.dataset.view = key;
      cell.style.setProperty('--axis', meta.color);
      cell.title = `Vue ${meta.label} (${meta.axis}) — cliquer pour l’agrandir`;
      cell.setAttribute('aria-label', `Vue ${meta.label} ${meta.axis}`);
      cell.innerHTML = `<span class="mv-fig"></span>
        <span class="mv-cap" aria-hidden="true"><b>${meta.label}</b><i>${meta.axis}</i></span>`;
      cell.addEventListener('click', () => setMultiViewMode('single', key));
      grid.appendChild(cell);
    }
    ctx.previewWrap.appendChild(grid);

    // --- Barre de bascule grille ⇄ vue unique.
    const bar = document.createElement('div');
    bar.id = 'mv-bar';
    bar.className = 'mv-bar';
    bar.hidden = true;
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', 'Mode 2D : vues multiples ou vue unique');
    bar.innerHTML = `<button type="button" class="btn btn-sm btn-toggle" id="mv-btn-grid" title="Voir les 6 vues du modèle (touche 5)">Vues multiples</button>
      <button type="button" class="btn btn-sm btn-toggle" id="mv-btn-single" title="Voir une seule vue en grand (touches 1 / 3 / 7)">Vue unique</button>`;
    ctx.previewWrap.appendChild(bar);
    bar.querySelector('#mv-btn-grid')?.addEventListener('click', () => setMultiViewMode('grid'));
    bar.querySelector('#mv-btn-single')?.addEventListener('click', () => setMultiViewMode('single'));
    syncMultiViewBar();
    return true;
  }

  function hideMultiView() {
    const grid = document.getElementById('preview-multiview');
    const bar = document.getElementById('mv-bar');
    const frame = document.getElementById('preview-fallback-frame');
    if (grid) { grid.hidden = true; releaseImages(grid); }
    if (bar) bar.hidden = true;
    if (frame) { frame.hidden = true; releaseImages(frame); }
  }

  function syncMultiViewBar() {
    const isGrid = mvMode === 'grid';
    for (const [id, on] of [['mv-btn-grid', isGrid], ['mv-btn-single', !isGrid]]) {
      const b = document.getElementById(id);
      if (!b) continue;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    }
  }

  /** Bascule grille ⇄ vue unique (`view` : vue alignée à afficher en unique). */
  function setMultiViewMode(mode, view) {
    mvMode = mode === 'single' ? 'single' : 'grid';
    if (view && MV_VUES[view]) mvSingleView = view;
    if (mvMode === 'single') mvSingleView = mvSingleView || 'iso';
    renderFallbackPreview();
  }

  function toggleMultiViewMode() {
    setMultiViewMode(mvMode === 'grid' ? 'single' : 'grid');
  }

  /** Révoque les Blob URLs des <img> d'un conteneur (grille ou vue unique). */
  function releaseImages(root) {
    if (!root) return;
    for (const im of root.querySelectorAll('img')) {
      if (im.dataset.url) { URL.revokeObjectURL(im.dataset.url); delete im.dataset.url; }
      im.removeAttribute('src');
    }
  }

  /** Rend une vue du moteur en PNG (Blob masqué, mis en cache). */
  async function getViewBlob(key, size) {
    const meta = MV_VUES[key] || MV_VUES.iso;
    let rs = null;
    try { rs = ctx.renderSession(); } catch (_) { rs = null; }
    if (!rs) return null;
    if (mvCacheSession !== rs) { mvCache.clear(); mvCacheSession = rs; }
    const ck = `${key}|${size}`;
    if (mvCache.has(ck)) return mvCache.get(ck);
    let blob = null;
    try {
      const bytes = rs.exportViewPngBytes({ view: meta.engine, size, scene: true });
      blob = await maskEngineLabel(new Blob([bytes], { type: 'image/png' }), key, size);
    } catch (err) {
      console.warn(`Aperçu « ${meta.label} » indisponible :`, err?.message || err);
      blob = null;
    }
    mvCache.set(ck, blob);
    return blob;
  }

  /** Ancien nom conservé : rend une vue en Blob URL (non utilisée par le cache). */
  function engineViewUrl(key, size) {
    const meta = MV_VUES[key] || MV_VUES.iso;
    try {
      const rs = ctx.renderSession();
      if (!rs) return null;
      const bytes = rs.exportViewPngBytes({ view: meta.engine, size, scene: true });
      return URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
    } catch (err) {
      console.warn(`Aperçu « ${meta.label} » indisponible :`, err?.message || err);
      return null;
    }
  }

  // Le moteur grave son libellé anglais en haut à gauche du PNG, à taille FIXE
  // (px 8..45 × 8..17, quelle que soit la taille demandée) : on l'efface au fond
  // près pour afficher nos propres pastilles françaises (Face, Droite…).
  const MV_LABEL_W = { right: 45, front: 45, left: 37, back: 37, top: 29, iso: 29 };
  async function maskEngineLabel(blob, key, size) {
    let url = null;
    try {
      url = URL.createObjectURL(blob);
      const img = new Image();
      img.src = url;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = size; c.height = size;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0, size, size);
      const w = Math.min(size, (MV_LABEL_W[MV_VUES[key].engine] || 45) + 9);
      const bg = ctx.getImageData(size - 3, 10, 1, 1).data;   // même ligne = même fond
      ctx.fillStyle = `rgb(${bg[0]},${bg[1]},${bg[2]})`;
      ctx.fillRect(0, 0, w, 24);
      const out = await new Promise((res) => c.toBlob(res, 'image/png'));
      return out || blob;
    } catch (_) {
      return blob;   // pas de 2D canvas : le libellé anglais reste visible
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  }

  /** Pose une image dans un <img> en révoquant proprement la précédente. */
  function setImageUrl(img, url, flip) {
    if (img.dataset.url && img.dataset.url !== url) URL.revokeObjectURL(img.dataset.url);
    img.dataset.url = url;
    img.src = url;
    img.classList.toggle('flip', !!flip);
    img.hidden = false;
  }

  function setCellImage(cell, url, flip) {
    const fig = cell.querySelector('.mv-fig');
    if (!fig) return;
    let img = fig.querySelector('img');
    if (!img) {
      img = document.createElement('img');
      img.alt = cell.getAttribute('aria-label') || 'Vue du modèle';
      img.decoding = 'async';
      fig.replaceChildren(img);
    }
    setImageUrl(img, url, flip);
    cell.classList.add('has-img');
  }

  /**
   * Mesure la place réellement disponible (bandeau, barre de mode, cadran de
   * navigation) et en déduit la taille des tuiles et celle de la vue unique.
   * Rappelée à chaque rendu et à chaque redimensionnement.
   */
  function layoutMultiView() {
    if (!ctx.previewWrap) return;
    const W = ctx.previewWrap.clientWidth;
    const H = ctx.previewWrap.clientHeight;
    if (!W || !H) return;
    // Zone réellement occupée en haut : cadran de vue (gauche) ET boutons
    // Orbit/Fil de fer/… (droite, qui passent sur 2 lignes en écran étroit).
    const wrapTop = ctx.previewWrap.getBoundingClientRect().top;
    const bottomOf = (el) => {
      if (!el) return 0;
      const r = el.getBoundingClientRect();
      return r.height ? r.bottom - wrapTop : 0;
    };
    const top = Math.round(Math.max(
      bottomOf(document.getElementById('view-nav')),
      bottomOf(ctx.previewWrap.querySelector('.preview-controls')),
    ) + 10);
    const notice = document.getElementById('webgl-notice');
    const notch = notice ? notice.offsetHeight + 20 : 12;   // bandeau + marge
    const barH = 38;                                        // barre de mode
    const bottom = notch + barH;
    ctx.previewWrap.style.setProperty('--mv-top', `${top}px`);
    ctx.previewWrap.style.setProperty('--mv-notch', `${notch}px`);
    ctx.previewWrap.style.setProperty('--mv-bottom', `${bottom}px`);
    // Tuiles : 3 colonnes × 2 rangées dans l'espace restant (max 360 px affiché,
    // le PNG est rendu en 480 px : jamais flou, jamais énorme).
    const tile = Math.floor(Math.min((W - 44) / 3, (H - top - bottom - 16) / 2, 360));
    ctx.previewWrap.style.setProperty('--mv-tile', `${Math.max(64, tile)}px`);
    // Vue unique : carré centré dans la même zone.
    const side = Math.min(W - 24, H - top - bottom - 8, 1100);
    ctx.previewWrap.style.setProperty('--fb-side', `${Math.max(120, Math.floor(side))}px`);
  }

  let mvTimer = 0;

  /** Programme un rendu 2D (debounce : le temps réel n'en lance pas un par frappe). */
  function scheduleFallbackRender(delay = 80) {
    if (!is2D()) return;
    clearTimeout(mvTimer);
    mvTimer = setTimeout(() => { mvTimer = 0; if (is2D()) renderFallbackPreview(); }, delay);
  }

  /**
   * Repeint l'aperçu 2D (mode sans WebGL) selon le mode courant :
   *   • « grille » (défaut) : les 6 vues (Face, Droite, Dessus, Arrière, Gauche,
   *     Iso), rendues une par frame (le moteur est synchrone) ;
   *   • « unique » : une seule vue en grand (touches 1/3/7, clic sur une tuile).
   * Un jeton `mvgSeq` invalide un rendu progressif si un nouvel appel arrive.
   */
  function renderFallbackPreview() {
    if (!is2D() || !ctx.session || !ctx.currentMesh) return;
    if (!ensureFallbackUI()) return;
    clearTimeout(mvTimer); mvTimer = 0;
    const token = ++mvgSeq;
    const frame = document.getElementById('preview-fallback-frame');
    const img = document.getElementById('preview-fallback');
    const grid = document.getElementById('preview-multiview');
    const bar = document.getElementById('mv-bar');
    if (!frame || !img || !grid || !bar) return;
    bar.hidden = false;
    syncMultiViewBar();
    layoutMultiView();

    if (mvMode === 'single') {
      grid.hidden = true;
      releaseImages(grid);
      frame.hidden = false;
      const key = MV_VUES[mvSingleView] ? mvSingleView : 'iso';
      const meta = MV_VUES[key];
      frame.classList.toggle('flip', !!meta.flip);
      getViewBlob(key, MV_SINGLE_SIZE).then((blob) => {
        if (token !== mvgSeq || !blob) return;
        setImageUrl(img, URL.createObjectURL(blob), meta.flip);
      });
      const tag = document.getElementById('fb-tag');
      if (tag) {
        tag.style.setProperty('--axis', meta.color);
        tag.innerHTML = `<b>${meta.label}</b><i>${meta.axis}</i>`;
      }
      return;
    }

    // Grille : les images précédentes restent affichées tant que les nouvelles
    // ne sont pas prêtes (pas de clignotement pendant le temps réel).
    frame.hidden = true;
    frame.classList.remove('flip');
    releaseImages(frame);
    grid.hidden = false;
    const cells = new Map([...grid.querySelectorAll('.mv-cell')].map((c) => [c.dataset.view, c]));
    let i = 0;
    const step = async () => {
      if (token !== mvgSeq) return;                       // rendu remplacé
      if (i >= MV_ORDER.length) return;
      const key = MV_ORDER[i++];
      const blob = await getViewBlob(key, MV_TILE_SIZE);
      if (token !== mvgSeq) return;
      const cell = cells.get(key);
      if (blob && cell) setCellImage(cell, URL.createObjectURL(blob), MV_VUES[key].flip);
      requestAnimationFrame(step);                        // laisse peindre l'UI
    };
    step();
  }


  return {
    MV_VUES, MV_GRID, MV_ORDER,
    is2D, get view2D() { return view2D; },
    setView2D, toggleView2D, applyViewMode, syncViewModeButtons,
    showWebGLFallback, ensureFallbackUI, hideMultiView, syncMultiViewBar,
    setMultiViewMode, toggleMultiViewMode, layoutMultiView,
    scheduleFallbackRender, renderFallbackPreview,
    invalidate: () => { mvgSeq++; },
    clearCache: () => { mvCache.clear(); mvCacheSession = null; },
    onViewChange: (name) => {
      if (!is2D()) return;
      if (MV_VUES[name]) { mvMode = 'single'; mvSingleView = name; syncMultiViewBar(); }
      renderFallbackPreview();
    },
  };
}
