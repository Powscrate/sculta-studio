/**
 * Sculta Studio — vérifications statiques (aucune dépendance).
 * Usage : node .verify/check.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
let failures = 0;
const ok = (cond, label, detail = '') => {
  if (cond) console.log(`  ✓ ${label}`);
  else { failures++; console.log(`  ✗ ${label}${detail ? ' — ' + detail : ''}`); }
};

console.log('1. Modules JS — syntaxe');
const srcDir = path.join(root, 'src');
const modules = fs.readdirSync(srcDir).filter((f) => f.endsWith('.js'));
for (const f of modules) {
  try {
    execFileSync(process.execPath, ['--check', path.join(srcDir, f)], { stdio: 'pipe' });
    ok(true, `src/${f}`);
  } catch (e) {
    ok(false, `src/${f}`, String(e.stderr).split('\n').slice(0, 2).join(' '));
  }
}

console.log('2. index.html ↔ main.js — identifiants');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const ids = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
const mainOnly = fs.readFileSync(path.join(srcDir, 'main.js'), 'utf8');
// Les contrôles portent sur l'application entière : main.js + les modules
// extraits (le code déplacé reste vérifié, où qu'il vive).
const main = [mainOnly, ...fs.readdirSync(srcDir).filter((f) => f.endsWith('.js') && f !== 'main.js')
  .map((f) => fs.readFileSync(path.join(srcDir, f), 'utf8'))].join('\n');
const wanted = new Set([...mainOnly.matchAll(/\$\('([a-z0-9-]+)'\)/g)].map((m) => m[1]));
const missing = [...wanted].filter((id) => !ids.has(id));
ok(missing.length === 0, 'identifiants $(\'id\') de main.js présents dans index.html', missing.join(', '));
const other = ['inspector-ui.js', 'scene-ui.js', 'light-ui.js', 'gizmo.js', 'view-nav.js', 'outliner.js', 'lint-ui.js'];
for (const f of other) {
  const src = fs.readFileSync(path.join(srcDir, f), 'utf8');
  const req = new Set([...src.matchAll(/getElementById\('([a-z0-9-]+)'\)/g)].map((m) => m[1]));
  const miss = [...req].filter((id) => !ids.has(id));
  ok(miss.length === 0, `${f} — identifiants présents`, miss.join(', '));
}

console.log('3. index.html — boutons sans texte ni icône, doublons d’id');
const emptyBtn = [...html.matchAll(/<button[^>]*>\s*<\/button>/g)].length;
ok(emptyBtn === 0, 'aucun bouton vide');
const allIds = [...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]);
const dup = allIds.filter((x, i) => allIds.indexOf(x) !== i);
ok(dup.length === 0, 'aucun id en double', dup.join(', '));
ok(/<select id="dialect-select"/.test(html), 'sélecteur de dialecte présent');
ok(/id="view-nav"/.test(html) === false, 'gizmo de navigation créé par JS (pas dans le HTML)');
ok(/id="console"/.test(html) && !/output-panel/.test(html), 'console hors de l’inspecteur (toujours visible)');

console.log('4. CSS — classes utilisées par les nouveaux modules');
const css = fs.readFileSync(path.join(srcDir, 'style.css'), 'utf8');
const cssNeeded = ['view-nav', 'vn-dial', 'vn-bubble', 'vn-proj', 'view-label', 'outliner-row',
  'outliner-list', 'console-panel', 'console-tab', 'lint-view', 'lint-item', 'lint-chip',
  'dropdown', 'dropdown-item', 'help-grid', 'drop-veil', 'modal-panel', 'prompt-label', 'prompt-input', 'prompt-caption'];
for (const c of cssNeeded) ok(css.includes('.' + c), `.${c}`);
ok(!/#inspector\[hidden\] ~ \.gutter/.test(css), 'règle morte du séparateur droit retirée');
ok(/^\.panel-inspector\s*\{/m.test(css), 'classe .panel-inspector présente');

console.log('5. Cohérence des APIs entre modules');
const checks = [
  ['view-nav.js', 'export function createViewNav'],
  ['history.js', 'export function createHistory'],
  ['outliner.js', 'export function createOutliner'],
  ['lint-ui.js', 'export function createLintPanel'],
];
for (const [f, sig] of checks) ok(fs.readFileSync(path.join(srcDir, f), 'utf8').includes(sig), `${f} : ${sig}`);
ok(main.includes('createViewNav(') && main.includes('createHistory(') && main.includes('createOutliner(') && main.includes('createLintPanel('),
  'main.js instancie les 4 nouveaux modules');
ok(main.includes('navControls.object = next'), 'OrbitControls suit la caméra active');
ok(main.includes("import scultaWasmUrl from 'sculta-3d/wasm?url'"), 'WASM importé par URL (une seule copie)');
ok(!fs.existsSync(path.join(root, 'public/sculta.wasm')), 'public/sculta.wasm supprimé (doublon)');
ok(!fs.existsSync(path.join(root, 'src/counter.js')) && !fs.existsSync(path.join(root, 'src/assets')), 'fichiers morts retirés');
ok(!/dialect: 'pipe', strict/.test(main), 'dialecte et mode strict passent par evalOpts()');

console.log('5b. Édition des maillages importés (Transformation universelle + persistance)');
ok(mainOnly.includes('function setTransform') === false && fs.readFileSync(path.join(srcDir, 'transform.js'), 'utf8').includes('export function setTransform'),
  'transform.js : setTransform (écriture absolue position/rotation/échelle)');
ok(fs.readFileSync(path.join(srcDir, 'inspector-ui.js'), 'utf8').includes('function transformGroup('),
  'inspector-ui.js : carte Transformation universelle');
ok(fs.readFileSync(path.join(srcDir, 'inspector-ui.js'), 'utf8').includes('function commitTransform('),
  'inspector-ui.js : commitTransform passe par setTransform');
const schemaSrc = fs.readFileSync(path.join(srcDir, 'sculta-schema.js'), 'utf8');
ok(/load:\s*\{/.test(schemaSrc) && /remesh:\s*\{/.test(schemaSrc), 'sculta-schema.js : load + remesh déclarés');
ok(/id: 'material'/.test(schemaSrc) && /mat: \{[^}]*addable: true/s.test(schemaSrc), 'palette : matériau ajoutable');
ok(main.includes('indexedDB.open(') && main.includes('@asset:'), 'main.js : persistance IndexedDB + assets embarqués .sculta');
ok(main.includes('function ensureAssetsFor(') && main.includes('function embedAssetsBlock(') && main.includes('function extractEmbeddedAssets('),
  'main.js : ensureAssetsFor / embedAssetsBlock / extractEmbeddedAssets');
ok(/self-intersecting surface/.test(main), 'RELAXABLE couvre « self-intersecting surface » (remesh)');

console.log('5c. Repli sans WebGL (la panne « Error creating WebGL context » ne doit rien bloquer)');
ok(main.includes('function acquireWebGLContext('), 'main.js : sonde du contexte WebGL avant Three.js');
ok(main.includes('function showWebGLFallback(') && main.includes('function renderFallbackPreview('),
  'main.js : vue statique de repli + bandeau explicatif');
ok(/try \{\s*[\s\S]{0,200}new THREE\.WebGLRenderer/.test(main), 'new WebGLRenderer sous try/catch');
ok(main.includes('new OrbitControls(camera, renderer?.domElement || previewCanvas)'), 'OrbitControls rattaché au canvas même sans renderer');
ok(/onViewChange/.test(fs.readFileSync(path.join(srcDir, 'view-nav.js'), 'utf8')), 'view-nav : onViewChange notifié (vue statique réactive)');
ok(css.includes('.webgl-notice') && css.includes('.preview-fallback'), 'CSS : styles du mode de repli');

console.log('5d. Mode 2D multi-vues (sans WebGL, plusieurs vues du modèle)');
ok(main.includes('const MV_VUES = {') && /face:\s*\{\s*engine:\s*'right'/.test(main) && /right:\s*\{\s*engine:\s*'front'/.test(main),
  'main.js : table app→moteur corrigée (face +X → right, droite −Y → front)');
ok(!/engine:\s*'bottom'/.test(main) && /bottom:\s*\{\s*engine:\s*'top',\s*flip:\s*true/.test(main),
  'vue Dessous émulée par Dessus retourné (le moteur n’a pas de vue bottom)');
ok(main.includes('function ensureFallbackUI(') && main.includes('preview-multiview') && main.includes('mv-cell'),
  'main.js : grille 6 tuiles cliquables (#preview-multiview)');
ok(main.includes('function setMultiViewMode(') && main.includes('mv-btn-grid') && main.includes('mv-btn-single'),
  'main.js : bascule Vues multiples ⇄ Vue unique');
ok(main.includes('function maskEngineLabel('), 'main.js : libellé anglais gravé dans le PNG masqué');
ok(main.includes('function engineViewUrl(') && main.includes('function releaseImages(') && main.includes('URL.revokeObjectURL'),
  'main.js : Blob URLs révoquées (pas de fuite mémoire)');
ok(main.includes('onKey5') && fs.readFileSync(path.join(srcDir, 'view-nav.js'), 'utf8').includes('onKey5'),
  'view-nav : touche 5 déléguée (grille ⇄ vue unique en mode 2D)');
ok(css.includes('.preview-multiview') && css.includes('.mv-cell') && css.includes('.mv-bar') && css.includes('.fb-frame'),
  'CSS : grille multi-vues, barre de mode, cadre vue unique');
ok(/\.preview-wrap\.mode-2d \.gizmo/.test(css), 'CSS : gizmo 3D masqué en mode 2D');

console.log('5e. Bascule manuelle 3D ⇄ 2D (boutons 3D/2D, Maj+4, mémorisée)');
const view2dInHtml = /id="btn-view-3d"/.test(html) && /id="btn-view-2d"/.test(html);
ok(view2dInHtml, 'index.html : boutons segmentés 3D / 2D dans .preview-controls');
ok(main.includes('function is2D(') && main.includes('function setView2D(') && main.includes('function applyViewMode('),
  'main.js : is2D / setView2D / applyViewMode');
ok(main.includes("'sculta.view2d.v1'") && /localStorage\.setItem\(VIEW2D_KEY/.test(main),
  'préférence 2D mémorisée dans localStorage');
ok(/code === 'Digit4'[^\n]*shiftKey[^\n]*toggleView2D/.test(main),
  'raccourci Maj+4 → toggleView2D');
ok(/if \(is2D\(\)\) \{ layoutMultiView\(\); return; \}/.test(main)
  && /function scheduleFallbackRender[\s\S]{0,80}if \(!is2D\(\)\) return;/.test(main)
  && /function renderFallbackPreview\(\) \{\n\s*if \(!is2D\(\) \|\| !ctx\.session/.test(main),
  'onWindowResize / scheduleFallbackRender / renderFallbackPreview pilotés par is2D()');
ok(/if \(is2D\(\)\) toggleMultiViewMode\(\); else viewNav\?\.toggleProjection\(\)/.test(main),
  'touche 5 : grille ⇄ unique en 2D, Persp ⇄ Ortho en 3D');
ok(main.includes("else if (view2d?.view2D) applyViewMode()"), 'préférence 2D réappliquée au démarrage (initThree)');
ok(css.includes('.view-mode') && /\.preview-wrap\.mode-2d \.preview-canvas \{ visibility: hidden; \}/.test(css),
  'CSS : segment 3D/2D + canvas masqué en 2D');
ok(/\.preview-wrap\.mode-2d #btn-orbit/.test(css), 'CSS : commandes 3D-only masquées en 2D');
ok(/Maj \+ 4/.test(fs.readFileSync(path.join(root, 'README.md'), 'utf8')), 'README : Maj + 4 documenté');

console.log('5f. Éditeur — coloration, numéros de ligne, indentation, ligne d’erreur');
const ce = fs.readFileSync(path.join(srcDir, 'code-editor.js'), 'utf8');
ok(fs.existsSync(path.join(srcDir, 'code-editor.js')) && /export function createCodeEditor/.test(ce),
  'module dédié src/code-editor.js (createCodeEditor)');
ok(/id="editor-gutter"/.test(html) && /id="editor-hl"/.test(html) && /class="editor-hl"/.test(html),
  'index.html : gouttière #editor-gutter + couche colorée #editor-hl derrière le textarea');
ok(/function highlightLine/.test(ce) && /cls = 'f'/.test(ce) && /cls = 's'/.test(ce) && /cls = 'p'/.test(ce) && /comment = line\.slice\(i\)/.test(ce) && /tk-\$\{cls\}/.test(ce),
  'coloration : commentaires, chaînes, nombres, appels, pipe');
ok(/function handleEnter/.test(ce) && /endsWith\('\|'\)/.test(ce) && /depth > 0/.test(ce) && /continuation/.test(ce),
  'Entrée : indentation auto après « | » ou parenthèse ouverte, retour au niveau après une continuation');
ok(/e\.key === 'Tab'/.test(ce) && /indentSelection\(e\.shiftKey\)/.test(ce) && /setRangeText/.test(ce),
  'Tab / Maj+Tab par blocs via setRangeText (Ctrl+Z natif préservé)');
ok(/function markErrorLine/.test(ce) && /line\\s\+\(\\d\+\)/.test(main) && /markErrorLine\(Number\(m\[1\]\)\)/.test(main),
  'showError extrait « line N » et appelle markErrorLine');
ok(/codeUI\?\.clearError\(\)/.test(main) && /function setEditorCode/.test(main),
  'setEditorCode centralise les écritures programmatiques (coloration + erreur effacée)');
ok(!/codeEditor\.value\s*=[^=]/.test(mainOnly.replace(/function setEditorCode\(\w+\) \{\s*codeEditor\.value = code;/, '')),
  'aucune écriture directe oubliée hors setEditorCode');
ok(/\.editor-gutter \.ln\.err \{/.test(css) && /\.editor-hl \.hl-err \{/.test(css) && /-webkit-text-fill-color: transparent/.test(css),
  'CSS : ligne d’erreur rouge dans la gouttière + surbrillance, textarea transparent');
ok(/tab-size: 2;/.test(css) && /var\(--ed-gutter\)/.test(css), 'CSS : taquets et marges partagés (alignement au pixel)');
const cssCodeEdBlocks = (css.match(/^#code-editor \{/gm) || []).length;
ok(cssCodeEdBlocks === 1, 'CSS : bloc #code-editor dédupliqué', `${cssCodeEdBlocks} blocs`);
const readmeEd = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
ok(/`Tab` indente/.test(readmeEd) && /`Maj\+Tab` désindente/.test(readmeEd) && /ligne d'erreur/.test(readmeEd),
  'README : Tab / Maj+Tab / Entrée / ligne d’erreur documentés');

console.log('5g. Visibilité et isolation des pièces');
const vis = fs.readFileSync(path.join(srcDir, 'visibility.js'), 'utf8');
ok(fs.existsSync(path.join(srcDir, 'visibility.js')) && /export function createVisibility/.test(vis),
  'module dédié src/visibility.js (createVisibility)');
ok(/effectiveCode\(code\)/.test(vis) && /del\(\$\{JSON\.stringify\(n\)\}\)/.test(vis),
  '2D : code effectif avec `del("nom")` des pièces masquées');
ok(/toggle\(/.test(vis) && /showAll\(/.test(vis) && /isolate\(/.test(vis), 'API toggle / showAll / isolate');
ok(/id="outliner-overlay"/.test(html), 'index.html : bandeau #outliner-overlay dans l’outliner');
const ol = fs.readFileSync(path.join(srcDir, 'outliner.js'), 'utf8');
ok(/outliner-eye/.test(ol) && /dataset\.action = 'toggle-visible'/.test(ol), 'outliner : œil de visibilité par ligne');
ok(/contextmenu/.test(ol) && /onIsolate/.test(ol), 'outliner : clic droit → isolation');
ok(/syncOverlay/.test(ol) && /outliner-showall/.test(ol), 'outliner : bandeau « Tout afficher »');
ok(/function togglePartVisibility/.test(main) && /function isolatePart/.test(main) && /function applyVisibility/.test(main),
  'main.js : togglePartVisibility / isolatePart / applyVisibility');
ok(/function renderSession/.test(main) && /mvSession/.test(main) && /exportViewPngBytes/.test(main),
  'main.js : session jetable pour le rendu 2D filtré');
ok(/e\.key\.toLowerCase\(\) === 'h'/.test(main) && /e\.key === '\/'/.test(main),
  'raccourcis : H (masquer la sélection), Maj+H (tout afficher), / (isoler)');
ok(/isPartHidden: \(name\) => !!visibility\?\.isHidden\(name\)/.test(main) && /isPartHidden\?\.\(sel\.name\)/.test(fs.readFileSync(path.join(srcDir, 'gizmo.js'), 'utf8')),
  'gizmo : poignées coupées pour une pièce masquée');
ok(/applyVisibility\(\);   \/\/ les pièces masquées doivent le rester/.test(main),
  'visibilité réappliquée après chaque chargement de maillage');
ok(/code === '\/'|e\.key === '\/'/.test(main) && /toggleSelectedVisibility/.test(main), 'H réutilise toggleSelectedVisibility');
ok(/\.outliner-eye \{/.test(css) && /\.outliner-overlay \{/.test(css) && /\.outliner-showall \{/.test(css),
  'CSS : œil, ligne masquée, bandeau d’isolation');
const readmeVis = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
ok(/masque la pièce/.test(readmeVis) && /\*\*isole\*\*/.test(readmeVis) && /Maj \+ H/.test(readmeVis) && /del\("nom"\)/.test(readmeVis),
  'README : visibilité et isolation documentées');

console.log('5h. Analyse de pièce dans l’inspecteur (invariants + features)');
const an = fs.readFileSync(path.join(srcDir, 'analysis-ui.js'), 'utf8');
ok(fs.existsSync(path.join(srcDir, 'analysis-ui.js')) && /export function createAnalysis/.test(an), 'module dédié src/analysis-ui.js');
ok(/session\.invariants\(name\)/.test(an) && /session\.features\(name\)/.test(an), 'appels session.invariants / session.features');
ok(/watertight/.test(an) && /consistent_winding/.test(an) && /non_manifold_edges/.test(an) && /degenerate_faces/.test(an),
  'topologie : étanche, orientation, non-manifold, faces dégénérées');
ok(/wall_thickness/.test(an) && /symmetry/.test(an) && /planes/.test(an) && /cylinders/.test(an),
  'morphologie : paroi, symétrie, plans, cylindres');
ok(/buildReport/.test(an) && /navigator\.clipboard\.writeText/.test(an), 'rapport texte copiable');
ok(/cache\.set\(key, out\)/.test(an) && /function invalidate/.test(an), 'cache par (pièce, révision) + invalidation');
const iui = fs.readFileSync(path.join(srcDir, 'inspector-ui.js'), 'utf8');
ok(/createAnalysis\(\{ getSession, status \}\)/.test(iui) && /function renderAnalysis/.test(iui),
  'inspector-ui : carte montée en bas du corps + renderAnalysis');
ok(/analysis-card/.test(iui) && /aria-expanded/.test(iui) && /sculta\.analysis\.open/.test(iui), 'carte repliable, état mémorisé');
ok(/analysis\.invalidate\(\)/.test(iui) && /refreshAnalysis/.test(iui), 'invalidation après rendu, API refreshAnalysis');
ok(/getSession: \(\) => session/.test(main) && /inspector\?\.refreshAnalysis\?\.\(\)/.test(main),
  'main.js : session injectée + rafraîchissement après exécution');
ok(/\.analysis-card \{/.test(css) && /\.an-badge\.ok \{/.test(css) && /\.analysis-card\.collapsed \.analysis-body/.test(css),
  'CSS : carte, badges, repli');
const readmeAn = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
ok(/Analyse/.test(readmeAn) && /invariants/.test(readmeAn) && /features/.test(readmeAn), 'README : analyse documentée');

console.log('5i. Extras — export pièce, palette Ctrl+K, partage, thème, démo, multi-sélection');
const themeSrc = fs.readFileSync(path.join(srcDir, 'theme.js'), 'utf8');
ok(/export function createTheme/.test(themeSrc) && /sculta\.theme\.v1/.test(themeSrc), 'module thème (auto/clair/sombre), préférence mémorisée');
ok(/data-theme/.test(css) && /:root\[data-theme="light"\]/.test(css) && /:root:not\(\[data-theme="dark"\]\)/.test(css),
  'CSS : thème manuel par data-theme, auto préservé');
ok(/id="btn-theme"/.test(html) && /createTheme\(\{/.test(main), 'bouton ◐ + création du thème');
ok(/function applyThemeToView/.test(main) && /0xe9e6ef/.test(main), 'la vue 3D suit le thème (fond, sol, grille)');

const palSrc = fs.readFileSync(path.join(srcDir, 'command-palette.js'), 'utf8');
ok(/export function createCommandPalette/.test(palSrc) && /function score/.test(palSrc), 'module palette (filtrage par sous-séquence)');
ok(/if \(k === 'k'\)/.test(main) && /function buildPaletteCommands/.test(main) && /function initPalette/.test(main),
  'Ctrl+K → palette ; catalogue reconstruit à l’ouverture');
ok(/Ctrl \+ K/.test(main) && /Ctrl \+ K/.test(fs.readFileSync(path.join(root, 'README.md'), 'utf8')), 'Ctrl+K dans l’aide et le README');
ok(/\.palette-backdrop \{/.test(css) && /\.palette-item\.active/.test(css), 'CSS de la palette');

ok(/data-export="part-stl"/.test(html) && /data-export="part-step"/.test(html) && /data-export="part-glb"/.test(html),
  'menu Exporter : pièce sélectionnée (STL/STEP/GLB)');
ok(/const partMatch = \/\^part-\(stl\|step\|glb\|obj\)\$\/\.exec\(format\)/.test(main) && /session\.exportBytes\(ext, \{ part: partName \}\)/.test(main),
  'exportFormat : exportBytes(fmt, { part }) pour la pièce');

const shareSrc = fs.readFileSync(path.join(srcDir, 'share-link.js'), 'utf8');
ok(/export async function encodeCode/.test(shareSrc) && /CompressionStream/.test(shareSrc) && /decodeCodeFromHash/.test(shareSrc),
  'module partage : code compressé (deflate+base64url) dans le hash');
ok(/id="btn-share"/.test(html) && /function shareCurrentModel/.test(main) && /Copier un lien partageable/.test(main),
  'bouton Partager + commande de palette');
ok(/decodeCodeFromHash\(\)/.test(main) && /clearShareHash\(\)/.test(main), 'hash chargé au démarrage puis effacé');

ok(/async function loadDemoModel/.test(main) && /renault4l-taxi\.sculta/.test(main) && fs.existsSync(path.join(root, 'public', 'renault4l-taxi.sculta')),
  'démo 1 clic : public/renault4l-taxi.sculta + commande');
ok(fs.readFileSync(path.join(root, 'public', 'renault4l-taxi.sculta'), 'utf8') === fs.readFileSync(path.join(root, 'renault4l-taxi.sculta'), 'utf8'),
  'copie public/ identique à la racine (servie par le build)');

const msSrc = fs.readFileSync(path.join(srcDir, 'multi-select.js'), 'utf8');
ok(/export function createMultiSelect/.test(msSrc) && /function toggle/.test(msSrc), 'module sélection multiple');
ok(/id="outliner-multi"/.test(html) && /\.outliner-multi \{/.test(css) && /\.outliner-row\.multi/.test(css), 'bandeau + style des lignes sélectionnées');
ok(/onMultiToggle/.test(fs.readFileSync(path.join(srcDir, 'outliner.js'), 'utf8')) && /e\.ctrlKey \|\| e\.metaKey \|\| e\.shiftKey/.test(fs.readFileSync(path.join(srcDir, 'outliner.js'), 'utf8')),
  'Ctrl/Maj + clic dans l’outliner → sélection multiple');
ok(/function bulkHide/.test(main) && /function bulkIsolate/.test(main) && /function bulkExportStl/.test(main) && /function bulkDuplicate/.test(main) && /function bulkDelete/.test(main),
  'actions groupées : masquer / isoler / exporter / dupliquer / supprimer');
const readmeEx = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
ok(/Ctrl \+ K/.test(readmeEx) && /partageable/i.test(readmeEx) && /sélection multiple/i.test(readmeEx) && /thème/i.test(readmeEx),
  'README : palette, partage, sélection multiple, thème');

console.log('6. README — prérequis Node (Vite 8 exige Node 20.19+ / 22.12+)');
const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
ok(/20\.19/.test(readme) && /22\.12/.test(readme), 'versions Node de Vite 8 citées');
ok(!/Node\.js ≥ 18|Node >= 18/.test(readme), 'plus de « Node ≥ 18 » erroné');
ok(!/depuis `public\/`/.test(readme), 'README : le WASM n’est plus dit servi depuis public/');
ok(/\.glb/.test(readme) && /\.3mf/.test(readme) && /Importer/.test(readme), 'README : import/export documentés');

console.log(failures ? `\nÉCHEC : ${failures} contrôle(s) en erreur` : '\nOK — tous les contrôles statiques passent');
process.exit(failures ? 1 : 0);
