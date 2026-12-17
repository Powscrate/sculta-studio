/**
 * Sculta Studio — Exports
 *
 * Extrait de main.js : MIME, nom de fichier, capture PNG de la vue 3D et la
 * fabrique d'export (scène entière, pièce sélectionnée, images, SVG).
 * Dépendances injectées : l'état vivant (renderer/scene/camera/session…),
 * la capture caméra et les utilitaires d'interface.
 */

export const EXPORT_MIME = {
  glb: 'model/gltf-binary',
  stl: 'model/stl',
  step: 'application/step',
  obj: 'model/obj',
  '3mf': 'model/3mf',
  png: 'image/png',
  svg: 'image/svg+xml',
  sculta: 'text/plain',
};

export function createExports(ctx) {
  /** Nom de fichier propre à partir du document courant. */
  function baseName() {
    return String(ctx.getDocName?.() || 'sans-titre').replace(/\.sculta$/i, '').replace(/[^\w.-]+/g, '_') || 'sans-titre';
  }

  /** Capture PNG de la VUE 3D courante (caméra, cadrage, éclairage réels). */
  function renderViewPng(size = 2048) {
    const { renderer, scene, camera, THREE } = ctx;
    if (!renderer || !scene || !camera) return null;
    const prevSize = renderer.getSize(new THREE.Vector2());
    const prevRatio = renderer.getPixelRatio();
    const prevAspect = camera.isPerspectiveCamera ? camera.aspect : null;
    try {
      renderer.setPixelRatio(1);
      const w = size;
      const h = Math.round(size * (prevSize.y / Math.max(prevSize.x, 1)));
      renderer.setSize(w, h, false);
      if (camera.isPerspectiveCamera) {
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
      } else {
        const halfH = Math.max(camera.top - camera.bottom, 1e-6) / 2;
        camera.top = halfH; camera.bottom = -halfH;
        camera.left = -halfH * (w / h); camera.right = halfH * (w / h);
        camera.updateProjectionMatrix();
      }
      renderer.render(scene, camera);
      const url = renderer.domElement.toDataURL('image/png');
      const bin = atob(url.split(',')[1]);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    } finally {
      renderer.setPixelRatio(prevRatio);
      renderer.setSize(prevSize.x, prevSize.y, false);
      if (prevAspect != null) { camera.aspect = prevAspect; }
      else {
        const halfH = Math.max(camera.top - camera.bottom, 1e-6) / 2;
        camera.top = halfH; camera.bottom = -halfH;
        camera.left = -halfH * (prevSize.x / Math.max(prevSize.y, 1)); camera.right = halfH * (prevSize.x / Math.max(prevSize.y, 1));
      }
      camera.updateProjectionMatrix();
      renderer.render(scene, camera);
    }
  }

  /**
   * Exporte la scène. `format` : glb | stl | step | obj | 3mf | svg | png-view |
   * png-quad | sculta | part-stl | part-step | part-glb | part-obj.
   */
  async function exportFormat(format) {
    const { session, currentMesh, showError, setBusy, setStatus, downloadBlob } = ctx;
    const code = ctx.getCode();
    if (format === 'sculta') {
      const name = `${baseName()}.sculta`;
      downloadBlob(code, name, EXPORT_MIME.sculta);
      ctx.onSaved?.(code);
      setStatus('ready', `Enregistré : ${name}`);
      return;
    }
    if (!currentMesh || !session) {
      showError('Aucune scène à exporter : exécutez d\'abord du code.');
      return;
    }
    // Export de la pièce sélectionnée seule : `part-<format>`.
    const partMatch = /^part-(stl|step|glb|obj)$/.exec(format);
    if (partMatch) {
      const partName = ctx.getSelectedPart?.();
      if (!partName) { showError('Sélectionnez d’abord une pièce (dans la vue ou l’outliner).'); return; }
      setBusy(true);
      try {
        const ext = partMatch[1];
        const out = session.exportBytes(ext, { part: partName });
        const safe = String(partName).replace(/[^\w.-]+/g, '_');
        const filename = `${baseName()}-${safe}.${ext}`;
        downloadBlob(out, filename, EXPORT_MIME[ext] || 'application/octet-stream');
        setStatus('ready', `Exporté (pièce « ${partName} ») : ${filename}`);
      } catch (err) {
        showError(`Export de la pièce échoué : ${err.message}`);
      } finally {
        setBusy(false);
      }
      return;
    }
    setBusy(true);
    try {
      let out;
      let ext = format;
      let filename;
      if (format === 'png-view') {
        out = renderViewPng(2048);
        if (!out) {
          // Pas de WebGL : le moteur logiciel rend une vue isométrique de la scène.
          out = session.exportViewPngBytes({ view: 'iso', size: 2048, scene: true });
          setStatus('ready', 'WebGL indisponible — vue isométrique générée par le moteur');
        }
        ext = 'png';
        filename = `${baseName()}-vue.png`;
      } else if (format === 'png' || format === 'png-quad') {
        out = session.exportScenePngBytes(1024, 'quad');
        ext = 'png';
        filename = `${baseName()}-studio.png`;
      } else if (format === 'svg') {
        out = session.exportSceneSvg();
        filename = `${baseName()}-plan.svg`;
      } else {
        out = session.exportSceneBytes(ext);
        filename = `${baseName()}.${ext}`;
      }
      downloadBlob(out, filename, EXPORT_MIME[ext] || 'application/octet-stream');
      setStatus('ready', `Exporté : ${filename}`);
    } catch (err) {
      showError(`Export ${format} échoué: ${err.message}`);
    } finally {
      setBusy(false);
    }
  }

  return { baseName, renderViewPng, exportFormat };
}
