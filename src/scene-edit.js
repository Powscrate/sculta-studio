/**
 * Sculta Studio — Mutations de scène
 *
 * Toutes les opérations qui modifient la STRUCTURE du code (et pas seulement
 * une valeur) : créer un objet, le supprimer, le dupliquer, le renommer,
 * ajouter ou retirer un modificateur.
 *
 * Chaque fonction est pure : elle reçoit le code source et renvoie un nouveau
 * code. Aucune ne touche au moteur — c'est l'appelant qui relance l'évaluation.
 */

import { findPartAssignments, parseCalls, findDefs } from './inspector.js';
import { OPS, defaultsFor, n, paramToCode } from './sculta-schema.js';

// ---------------------------------------------------------------------------
// Utilitaires
// ---------------------------------------------------------------------------

/** Identifiant utilisable dans le code : lettres, chiffres, soulignés. */
function sanitize(raw) {
  let s = String(raw || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')  // accents
    .replace(/[^A-Za-z0-9_]+/g, '_')
    .replace(/^_+/, '')
    .replace(/_+$/, '');
  if (!s) s = 'objet';
  if (/^[0-9]/.test(s)) s = `objet_${s}`;
  return s;
}

/** Garantit un nom unique dans le source (suffixe _2, _3…). */
export function uniqueName(source, base) {
  const existing = new Set(
    findPartAssignments(source).map((p) => p.name).concat([...findDefs(source).keys()])
  );
  const root = sanitize(base);
  if (!existing.has(root)) return root;
  let i = 2;
  while (existing.has(`${root}_${i}`)) i++;
  return `${root}_${i}`;
}

/** Indentation de bloc : 2 espaces, comme le reste du fichier. */
const IND = '  ';

/**
 * Fin d'une affectation de pièce, incluant les lignes de continuation.
 * @returns {number} offset du retour à la ligne (ou fin du texte)
 */
function assignmentEnd(source, part) {
  // part.end pointe sur la fin de exprText ; on avale les espaces puis \n
  let i = part.end;
  while (i < source.length && (source[i] === ' ' || source[i] === '\t' || source[i] === '\r')) i++;
  if (source[i] === '\n') i++;
  return i;
}

/**
 * Insère du texte à la fin du fichier, en respectant la structure existante.
 * Les nouvelles pièces vont à la fin : dans Sculta-Pipe une pièce est évaluée
 * après celles qu'elle référence, donc c'est l'endroit sûr.
 */
function appendBlock(source, block) {
  const trimmed = source.replace(/\s+$/, '');
  const sep = trimmed.length ? '\n\n' : '';
  return `${trimmed}${sep}${block}\n`;
}

// ---------------------------------------------------------------------------
// Création
// ---------------------------------------------------------------------------

/**
 * Construit le code d'une pièce neuve.
 *
 * @param {string} name      identifiant dans le code
 * @param {string} prim      nom de la primitive (`box`, `cyl`, …)
 * @param {object} values    valeurs des paramètres (voir sculta-schema)
 * @param {object} opts      { position: [x,y,z], rotation: [x,y,z], color: '#rrggbb', roughness }
 * @returns {string} une ligne (ou plusieurs) de code Sculta
 */
export function buildPartCode(name, prim, values = {}, opts = {}) {
  const op = OPS[prim];
  if (!op) throw new Error(`Primitive inconnue : ${prim}`);

  const v = { ...defaultsFor(op), ...values };
  let expr = op.build(v);

  const [px, py, pz] = opts.position || [0, 0, 0];
  const [rx, ry, rz] = opts.rotation || [0, 0, 0];
  if (rx || ry || rz) expr += ` | rot(${n(rx)}, ${n(ry)}, ${n(rz)})`;
  if (px || py || pz) expr += ` | move(${n(px)}, ${n(py)}, ${n(pz)})`;

  const rgb = opts.color || '#a0a4b0';
  const nums = hexToRgb(rgb);
  const rough = opts.roughness != null ? n(opts.roughness) : '0.5';
  expr += ` | mat("${sanitize(name)}_mat", color=(${nums.join(', ')}), roughness=${rough})`;

  return `${name} = ${expr}`;
}

/** "#rrggbb" → "(0.5, 0.5, 0.5)" en composantes 0..1. */
export function hexToRgb(hex) {
  const h = String(hex || '#a0a4b0').replace('#', '');
  const to = (i) => {
    const v = parseInt(h.slice(i * 2, i * 2 + 2), 16) / 255;
    return Number.isFinite(v) ? Math.round(v * 1000) / 1000 : 0.5;
  };
  return [to(0), to(1), to(2)];
}

/**
 * Ajoute une pièce au code.
 * @returns {{code: string, name: string, start: number, end: number}}
 */
export function addPart(source, { name, prim, values, position, rotation, color, roughness }) {
  const finalName = uniqueName(source, name || prim);
  const block = buildPartCode(finalName, prim, values, { position, rotation, color, roughness });
  const code = appendBlock(source, block);
  const start = code.lastIndexOf(block);
  return { code, name: finalName, start, end: start + block.length };
}

/**
 * Duplique une pièce existante sous un nouveau nom, décalée.
 *
 * La copie reprend l'expression EXACTE (donc toutes ses formes et son
 * matériau) et reçoit un `move` supplémentaire : on peut la déplacer pour
 * couvrir ou compléter l'original.
 */
export function duplicatePart(source, partName, offset = [0, 0, 0]) {
  const part = findPartAssignments(source).find((p) => p.name === partName);
  if (!part) throw new Error(`Pièce introuvable : ${partName}`);

  const newName = uniqueName(source, partName);
  // On retire les commentaires pour ne pas recopier une ligne de titre
  const body = part.exprText.trim();
  const [dx, dy, dz] = offset;
  const mover = (dx || dy || dz) ? ` | move(${n(dx)}, ${n(dy)}, ${n(dz)})` : '';
  const block = `${newName} = ${body}${mover}`;

  const code = appendBlock(source, block);
  const start = code.lastIndexOf(block);
  return { code, name: newName, start, end: start + block.length };
}

// ---------------------------------------------------------------------------
// Suppression / renommage
// ---------------------------------------------------------------------------

/**
 * Supprime une pièce.
 *
 * Si d'autres pièces la référencent (`c = a | cut(b)`), on remplace la
 * référence par la définition complète de la pièce supprimée : le modèle reste
 * identique au lieu de casser. C'est ce qui rend la suppression sûre pour
 * quelqu'un qui ne lit pas le code.
 *
 * @returns {{code: string, inlined: string[], broken: string[]}}
 */
export function deletePart(source, partName) {
  const parts = findPartAssignments(source);
  const target = parts.find((p) => p.name === partName);
  if (!target) throw new Error(`Pièce introuvable : ${partName}`);

  const defs = findDefs(source);
  const referenced = [];
  const blocked = [];

  for (const other of parts) {
    if (other === target) continue;
    // La pièce se réfère-t-elle à la cible ? (hors commentaires)
    const expr = other.exprText;
    const re = new RegExp(`(?<![A-Za-z0-9_])${escapeRe(partName)}(?![A-Za-z0-9_])`);
    if (!re.test(expr)) continue;

    // Est-ce une pièce « enveloppe » (`x = cible`) ? On peut la supprimer aussi.
    if (expr.trim() === partName) { blocked.push(other.name); continue; }
    referenced.push(other.name);
  }

  // Uniquement des usages enveloppants → on supprime toute la chaîne
  if (blocked.length && !referenced.length) {
    let code = source;
    for (const name of [...blocked, partName]) {
      code = removeAssignment(code, name);
    }
    return { code, inlined: [], broken: [] };
  }

  // Sinon : on remplace les références par la définition complète
  let code = source;
  const inlineText = `(${target.exprText.trim()})`;
  for (const name of referenced) {
    const part = findPartAssignments(code).find((p) => p.name === name);
    const re = new RegExp(`(?<![A-Za-z0-9_])${escapeRe(partName)}(?![A-Za-z0-9_])`, 'g');
    const rewritten = part.exprText.replace(re, inlineText);
    const deltaRight = code.length - part.end;
    code = code.slice(0, part.start) + rewritten + code.slice(part.end);
  }

  code = removeAssignment(code, partName);
  return { code, inlined: referenced, broken: [] };
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Retire une affectation complète.
 *
 * On supprime la ou les lignes de l'affectation (continuations `|` incluses),
 * ainsi que le bloc de commentaires qui la précède immédiatement, puis on
 * compacte les lignes vides laissées derrière.
 */
function removeAssignment(source, name) {
  const part = findPartAssignments(source).find((p) => p.name === name);
  if (!part) return source;

  const lines = source.split('\n');

  // 1) Retrouver les indices de lignes de l'affectation
  const firstLine = part.line - 1;
  let lastLine = firstLine;
  // Le nombre de lignes consommées = ce que findPartAssignments a regroupé
  const consumed = part.exprText.split('\n').length;
  lastLine = firstLine + consumed - 1;

  // 2) Emporter les commentaires collés juste au-dessus
  let head = firstLine;
  while (head > 0 && lines[head - 1].trim().startsWith('#')) head--;

  // 3) Retirer le bloc
  lines.splice(head, lastLine - head + 1);

  // 4) Compacter : jamais plus d'une ligne vide d'affilée
  const out = [];
  for (const line of lines) {
    if (line.trim() === '' && out.length && out[out.length - 1].trim() === '') continue;
    out.push(line);
  }
  let text = out.join('\n').replace(/\s+$/, '');
  return text + '\n';
}

/**
 * Renomme une pièce partout : sa déclaration ET les références dans les
 * autres pièces.
 *
 * Attention : `part.exprText` commence à l'expression (après le `=`) ; le nom
 * de la variable est juste avant `part.start`. On traite donc les deux.
 */
export function renamePart(source, oldName, newName) {
  const clean = sanitize(newName);
  if (!clean) return { code: source, name: oldName, error: 'Nom invalide' };
  if (clean === oldName) return { code: source, name: oldName };
  if (findPartAssignments(source).some((p) => p.name === clean)) {
    return { code: source, name: oldName, error: 'Ce nom existe déjà' };
  }

  const wordRe = new RegExp(`(?<![A-Za-z0-9_])${escapeRe(oldName)}(?![A-Za-z0-9_])`, 'g');

  // 1) On collecte toutes les éditions {start, end, text}
  const edits = [];
  for (const part of findPartAssignments(source)) {
    if (part.hidden) continue;

    // déclaration : position exacte fournie par l'analyseur
    if (part.name === oldName) {
      edits.push({ start: part.nameStart, end: part.nameEnd, text: clean });
    }

    // références dans l'expression
    let m;
    wordRe.lastIndex = 0;
    while ((m = wordRe.exec(part.exprText)) !== null) {
      edits.push({ start: part.start + m.index, end: part.start + m.index + m[0].length, text: clean });
    }
  }

  // 2) On applique de la fin vers le début pour ne pas décaler les offsets
  edits.sort((a, b) => b.start - a.start);
  let code = source;
  for (const e of edits) {
    code = code.slice(0, e.start) + e.text + code.slice(e.end);
  }

  return { code, name: clean };
}

// ---------------------------------------------------------------------------
// Modificateurs
// ---------------------------------------------------------------------------

/**
 * Ajoute un modificateur à une pièce.
 *
 * Où l'insérer ? Le moteur applique les modificateurs dans l'ordre. On insère
 * AVANT `mat(...)` pour que le matériau reste en dernier (il porte la couleur),
 * et après la primitive si elle est seule. `move`/`rot` sont placés après les
 * modificateurs de forme pour agir sur la forme finale.
 */
export function addModifier(source, partName, opName, values = {}, refName = null, _moved = false) {
  const op = OPS[opName];
  if (!op || !op.addable) throw new Error(`Modificateur inconnu : ${opName}`);

  // Sculta-Pipe est un langage séquentiel : une pièce ne peut référencer que
  // celles déclarées AVANT elle. Si la référence est plus bas dans le fichier,
  // le modificateur doit être inséré après elle.
  if (refName) {
    const all = findPartAssignments(source);
    const target = all.find((p) => p.name === partName);
    const ref = all.find((p) => p.name === refName);
    if (!target) throw new Error(`Pièce introuvable : ${partName}`);
    if (!ref) throw new Error(`Pièce introuvable : ${refName}`);
    if (!_moved && ref.line > target.line) {
      // On déplace la cible après la référence : on retire sa ligne et on la
      // réinsère à la fin, où toutes ses dépendances sont déjà définies.
      const lines = source.split('\n');
      const consumed = target.exprText.split('\n').length;
      const body = lines.slice(target.line - 1, target.line - 1 + consumed).join('\n');
      lines.splice(target.line - 1, consumed);
      let cleaned = lines.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\s+$/, '');
      const moved = `${cleaned}\n\n${body}\n`;
      // Un seul réordonnancement : au second passage la cible est déjà en fin
      // de fichier, donc après la référence.
      return addModifier(moved, partName, opName, values, refName, true);
    }
  }

  const part = findPartAssignments(source).find((p) => p.name === partName);
  if (!part) throw new Error(`Pièce introuvable : ${partName}`);

  const v = { ...defaultsFor(op), ...values };
  const snippet = op.build(v, refName || `${partName}_ref`);

  const expr = part.exprText;
  // On insère juste avant `mat(` pour laisser le matériau en dernier (il porte
  // la couleur et doit s'appliquer à la forme finale).
  const matCall = parseCalls(expr).find((c) => c.name === 'mat');
  let head;
  let tail = '';
  if (matCall) {
    const barIdx = expr.lastIndexOf('|', matCall.start);
    head = expr.slice(0, barIdx).replace(/\s+$/, '');
    tail = expr.slice(barIdx);
  } else {
    head = expr.replace(/\s+$/, '');
  }
  const newExpr = `${head}\n${IND}| ${snippet}${tail ? `\n${IND}${tail.trim()}` : ''}`;

  const code = source.slice(0, part.start) + newExpr + source.slice(part.end);
  return { code, name: partName };
}

/** Index de départ d'un appel (`mat(`) de premier niveau dans une expression. */
function indexOfCall(expr, callName) {
  const re = new RegExp(`\\|\\s*${callName}\\s*\\(`);
  const m = re.exec(expr);
  return m ? m.index + m[0].indexOf(callName) : -1;
}

/**
 * Retire un modificateur précis d'une pièce (le n-ième appel de ce nom).
 *
 * On reconstruit l'expression à partir de ses SEGMENTS plutôt que de découper
 * des offsets : c'est bien plus sûr, car on maîtrise exactement le résultat
 * (indentation, `|`, sauts de ligne) et on ne laisse aucun résidu.
 */
export function removeModifier(source, partName, opName, occurrence = 0) {
  const part = findPartAssignments(source).find((p) => p.name === partName);
  if (!part) throw new Error(`Pièce introuvable : ${partName}`);

  const calls = parseCalls(part.exprText);
  const same = calls.filter((c) => c.name === opName);
  const target = same[occurrence];
  if (!target) throw new Error(`Modificateur absent : ${opName}`);

  // Les segments = texte entre les appels. On descend l'arbre des appels et on
  // ne garde que les morceaux qui ne sont pas l'appel visé.
  const kept = calls.filter((c) => c !== target);
  if (!kept.length) throw new Error('Impossible de vider entièrement une pièce');

  // Reconstruction : 1er appel sur la ligne de la pièce, suivants indentés.
  const head = kept.slice(0, 1).map((c) => part.exprText.slice(c.start, c.end)).join('');
  const rest = kept.slice(1).map((c) => `${IND}| ${part.exprText.slice(c.start, c.end)}`);
  const expr = [head, ...rest].join('\n');

  const code = source.slice(0, part.start) + expr + source.slice(part.end);
  return { code };
}
