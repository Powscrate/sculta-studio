/**
 * Sculta Studio — Fichiers, brouillon et maillages importés
 *
 * Extrait de main.js :
 *   • brouillon localStorage (autosave, restauration) ;
 *   • maillages importés : IndexedDB (survie au rechargement), embarquement
 *     base64 dans les fichiers `.sculta` (`# @asset:nom:base64`), résolution
 *     des `load("…")` ;
 *   • ouvrir / enregistrer `.sculta`, importer GLB/OBJ/STL, deviner le dialecte.
 *
 * Tout l'état vivant (code, nom du document, unité, dialecte, assets, session)
 * passe par le `ctx` fourni par main.js : ce module ne connaît aucun global.
 */

export const DRAFT_KEY = 'sculta.draft.v1';
export const ASSET_MARK = '# @asset:';

export function createFiles(ctx) {
  /** IndexedDB : une copie des maillages importés par nom. */
  const assetDb = {
    db: null,
    open() {
      if (this.db) return Promise.resolve(this.db);
      if (!('indexedDB' in globalThis)) return Promise.resolve(null);
      return new Promise((resolve) => {
        const req = indexedDB.open('sculta-assets', 1);
        req.onupgradeneeded = () => { try { req.result.createObjectStore('files'); } catch (_) {} };
        req.onsuccess = () => { this.db = req.result; resolve(this.db); };
        req.onerror = () => resolve(null);
      });
    },
    async put(name, bytes) {
      const db = await this.open();
      if (!db) return;
      try {
        await new Promise((resolve) => {
          const tx = db.transaction('files', 'readwrite');
          tx.objectStore('files').put(bytes, name);
          tx.oncomplete = resolve;
          tx.onerror = resolve;
        });
      } catch (_) { /* quota / mode privé : tant pis */ }
    },
    async get(name) {
      const db = await this.open();
      if (!db) return null;
      try {
        return await new Promise((resolve) => {
          const tx = db.transaction('files', 'readonly');
          const req = tx.objectStore('files').get(name);
          req.onsuccess = () => resolve(req.result ? new Uint8Array(req.result) : null);
          req.onerror = () => resolve(null);
        });
      } catch (_) { return null; }
    },
    async getAll() {
      const db = await this.open();
      if (!db) return [];
      try {
        return await new Promise((resolve) => {
          const tx = db.transaction('files', 'readonly');
          const store = tx.objectStore('files');
          const keysReq = store.getAllKeys();
          const valsReq = store.getAll();
          tx.oncomplete = () => resolve((keysReq.result || []).map((k, i) => [String(k), new Uint8Array(valsReq.result[i])]));
          tx.onerror = () => resolve([]);
        });
      } catch (_) { return []; }
    },
  };

  // --- Brouillon -------------------------------------------------------------

  let autosaveTimer = null;

  function autosaveNow(immediate = false) {
    clearTimeout(autosaveTimer);
    const write = () => {
      try {
        const code = ctx.getCode();
        if (code.trim()) {
          localStorage.setItem(DRAFT_KEY, JSON.stringify({
            code, docName: ctx.getDocName(), unit: ctx.getUnit(), dialect: ctx.getDialect(), t: Date.now(),
          }));
        } else {
          localStorage.removeItem(DRAFT_KEY);
        }
      } catch (_) { /* stockage plein ou indisponible : on n'insiste pas */ }
    };
    if (immediate) write(); else autosaveTimer = setTimeout(write, 500);
  }

  function readDraft() {
    try { return JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null'); } catch (_) { return null; }
  }

  // --- Maillages importés ------------------------------------------------------

  /** Noms de fichiers référencés par des `load("…")` dans un code. */
  function loadRefsIn(code) {
    return [...new Set([...String(code || '').matchAll(/\bload\s*\(\s*["']([^"']+)["']/g)].map((m) => m[1]))];
  }

  function bytesToB64(bytes) {
    let out = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      out += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(out);
  }
  function b64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  /**
   * S'assure que chaque maillage référencé par le code est présent dans `assets`
   * (donc dans la session moteur). Ordre : mémoire → fichiers embarqués →
   * IndexedDB. Renvoie les noms restés introuvables.
   */
  async function ensureAssetsFor(code, embedded = null) {
    const assets = ctx.getAssets();
    const missing = [];
    const sources = [];
    if (embedded && typeof embedded === 'object') {
      for (const [n, b64] of Object.entries(embedded)) sources.push([n, b64ToBytes(b64)]);
    }
    for (const name of loadRefsIn(code)) {
      if (assets.has(name)) continue;
      const emb = sources.find(([n]) => n === name);
      if (emb) { assets.set(name, emb[1]); continue; }
      const stored = await assetDb.get(name);
      if (stored) { assets.set(name, stored); continue; }
      missing.push(name);
    }
    if (missing.length) console.warn('Maillages introuvables :', missing);
    return missing;
  }

  /** Encode les maillages utilisés par un code dans un bloc commentaire. */
  function embedAssetsBlock(code) {
    const assets = ctx.getAssets();
    const names = loadRefsIn(code).filter((n) => assets.has(n));
    if (!names.length) return code;
    const lines = names.map((n) => `${ASSET_MARK}${n}:${bytesToB64(assets.get(n))}`);
    return `${code.replace(/\s+$/, '')}\n\n${lines.join('\n')}\n`;
  }

  /** Extrait (et retire) les blocs `# @asset:` d'un code .sculta. */
  function extractEmbeddedAssets(text) {
    const embedded = {};
    const kept = [];
    for (const line of String(text || '').split('\n')) {
      if (line.startsWith(ASSET_MARK)) {
        const rest = line.slice(ASSET_MARK.length);
        const i = rest.indexOf(':');
        if (i > 0) { embedded[rest.slice(0, i)] = rest.slice(i + 1).trim(); continue; }
      }
      kept.push(line);
    }
    return { code: kept.join('\n').replace(/\s+$/, '') + '\n', embedded };
  }

  // --- Brouillon / document ----------------------------------------------------

  function restoreDraft() {
    const d = readDraft();
    if (!d || typeof d.code !== 'string' || !d.code.trim()) return false;
    ctx.setEditorCode(d.code);
    if (d.docName) ctx.setDocName(d.docName);
    if (d.unit && ctx.setUnitIfValid?.(d.unit)) { /* ok */ }
    if (d.dialect && ctx.setDialect?.(d.dialect)) { /* ok */ }
    ctx.onRestored?.(d.code);
    return true;
  }

  function docDirty(dirty) {
    ctx.renderDocTitle(dirty);
  }

  function markDirty() {
    docDirty(ctx.getCode() !== ctx.getSavedCode());
  }

  /** Devine le dialecte d'un code ; renvoie null si aucune certitude. */
  function detectDialect(code) {
    const lines = String(code || '').split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'));
    if (!lines.length) return null;
    if (lines.some((l) => /^[A-Za-z_]\w*\s*=(?!=)/.test(l))) return 'pipe';
    if (lines.some((l) => /^(new|mov|rot|scl|bev|sub|add|int|shl|ext|ins|subdiv|z0|mir|del|ckpt|rb|undo)(\s|$)/.test(l))) return 'compact';
    return null;
  }

  async function loadCodeDocument(code, name, embedded = null) {
    ctx.setDocName(name || 'sans-titre');
    ctx.setEditorCode(code);
    ctx.onLoadStart?.();
    ctx.resetHistory?.();
    ctx.onInspectorSource?.(code);
    // Le dialecte se déduit du contenu (dans les deux sens) : une affectation
    // « nom = … » ⇒ Sculta-Pipe ; sinon une instruction du DSL compact ⇒ compact.
    const detected = detectDialect(code);
    if (detected) ctx.setDialect?.(detected);
    ctx.setSavedCode(code);
    docDirty(false);
    if (code.trim()) {
      const missing = await ensureAssetsFor(code, embedded);
      await ctx.runCode();
      if (missing.length) {
        ctx.setStatus('error', `Maillage introuvable : ${missing.join(', ')} — réimportez-le`);
      }
    } else { ctx.refreshOutliner?.(); ctx.setStatus('ready', `Fichier ouvert : ${ctx.getDocName()}`); }
  }

  async function openScultaFile(file) {
    if (!file) return;
    try {
      const raw = await file.text();
      const { code, embedded } = extractEmbeddedAssets(raw);
      await loadCodeDocument(code, file.name, embedded);
      if (!loadRefsIn(code).some((n) => !ctx.getAssets().has(n))) {
        ctx.setStatus('ready', `Ouvert : ${file.name}`);
      }
    } catch (err) {
      ctx.showError(`Ouverture impossible : ${err.message}`);
    }
  }

  async function saveScultaFile() {
    if (ctx.getDocName() === 'sans-titre' && ctx.getCode().trim()) {
      const answer = await ctx.promptInline('Nom du fichier', 'ma-piece', 'Enregistrer');
      if (answer === null) return;
      ctx.setDocName(`${answer.replace(/\.sculta$/i, '').replace(/[^\w.-]+/g, '_') || 'sans-titre'}.sculta`);
    }
    const name = `${ctx.baseName()}.sculta`;
    const payload = embedAssetsBlock(ctx.getCode());
    ctx.downloadBlob(payload, name, ctx.EXPORT_MIME.sculta);
    ctx.setSavedCode(ctx.getCode());
    docDirty(false);
    ctx.setStatus('ready', `Enregistré : ${name}`);
  }

  /** Importe GLB / OBJ / STL dans les assets du moteur et ajoute la ligne `load`. */
  async function importMeshFile(file) {
    if (!file || !ctx.getEngine()) return;
    ctx.setBusy(true);
    try {
      const name = file.name.replace(/[^\w.-]+/g, '_');
      const bytes = new Uint8Array(await file.arrayBuffer());
      ctx.getAssets().set(name, bytes);
      assetDb.put(name, bytes);             // persiste pour brouillon / rechargement
      const session = ctx.getSession();
      if (session) session.insertAsset(name, bytes);
      // Nouvelle pièce : identifiant unique + ligne `load("nom")`.
      const code = ctx.getCode();
      const partName = ctx.uniqueName(code, name.replace(/\.[^.]+$/, ''));
      // Pas de `mat(...)` ici : il écraserait les matériaux d'origine du maillage
      // (42 couleurs sur le kart) par une teinte unique. Le maillage garde ses
      // couleurs ; on peut toujours ajouter un `mat(...)` à la main ensuite.
      const line = `${partName} = load("${name}")`;
      const next = code.trim() ? `${code.replace(/\s+$/, '')}\n\n${line}\n` : `${line}\n`;
      ctx.setEditorCode(next);
      await ctx.runCode();
      ctx.onImported?.(partName);
      ctx.setStatus('ready', `Maillage importé : ${name} → pièce « ${partName} »`);
    } catch (err) {
      ctx.showError(`Import impossible : ${err.message}`);
    } finally {
      ctx.setBusy(false);
    }
  }

  return {
    assetDb, autosaveNow, readDraft, restoreDraft, loadRefsIn,
    ensureAssetsFor, embedAssetsBlock, extractEmbeddedAssets,
    bytesToB64, b64ToBytes, docDirty, markDirty, detectDialect,
    loadCodeDocument, openScultaFile, saveScultaFile, importMeshFile,
    assetMark: ASSET_MARK, draftKey: DRAFT_KEY,
  };
}
