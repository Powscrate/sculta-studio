/**
 * Sculta Studio — Inspecteur d'objets
 *
 * Analyse le code Sculta-Pipe pour extraire, pour chaque pièce nommée, les
 * paramètres modifiables (primitives, transformations, matériaux). Permet
 * ensuite de modifier un objet au clic dans la preview, sans écrire de code.
 *
 * Principe : on ne modifie JAMAIS le code à l'aveugle. Chaque paramètre
 * « possède » la portion de texte exacte qu'il contrôle (offset de début/fin),
 * ce qui permet un remplacement chirurgical et réversible.
 */

// ---------------------------------------------------------------------------
// Analyse lexicale minimale : découpe une expression en appels + arguments
// ---------------------------------------------------------------------------

/** Retire les commentaires `# …` (hors chaînes) pour l'analyse. */
function stripComments(line) {
  let inStr = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"' && line[i - 1] !== '\\') inStr = !inStr;
    if (c === '#' && !inStr) return line.slice(0, i);
  }
  return line;
}

/** Découpe `a(1, b=2), c` au niveau de profondeur 0. */
function splitTopLevel(text, seps = ',') {
  const out = [];
  let depth = 0;
  let inStr = false;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"' && text[i - 1] !== '\\') inStr = !inStr;
    if (inStr) continue;
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (depth === 0 && seps.includes(c)) {
      out.push({ text: text.slice(start, i), start, end: i });
      start = i + 1;
    }
  }
  if (start < text.length) out.push({ text: text.slice(start), start, end: text.length });
  return out;
}

/**
 * Trouve les appels de fonction de premier niveau dans une expression.
 * Renvoie [{ name, argsText, args:[{name, raw, start, end}], start, end }]
 */
export function parseCalls(expr) {
  const calls = [];
  let i = 0;
  while (i < expr.length) {
    // cherche un identifiant suivi de '('
    const m = /[A-Za-z_][A-Za-z0-9_]*\s*\(/.exec(expr.slice(i));
    if (!m) break;
    const nameStart = i + m.index;
    const name = m[0].slice(0, m[0].indexOf('(')).trim();
    const parenStart = i + m.index + m[0].length - 1;
    // équilibrage des parenthèses
    let depth = 0;
    let j = parenStart;
    let inStr = false;
    for (; j < expr.length; j++) {
      const c = expr[j];
      if (c === '"' && expr[j - 1] !== '\\') inStr = !inStr;
      if (inStr) continue;
      if (c === '(') depth++;
      else if (c === ')') {
        depth--;
        if (depth === 0) break;
      }
    }
    if (j >= expr.length) break; // parenthèse non fermée
    const argsText = expr.slice(parenStart + 1, j);
    const args = splitTopLevel(argsText).map((piece) => {
      const eq = matchTopLevelEquals(piece.text);
      const bodyStart = eq >= 0 ? eq + 1 : 0;
      const rawBody = piece.text.slice(bodyStart);
      // rogner les espaces de bord pour que l'édition ne les avale pas
      const lead = rawBody.length - rawBody.replace(/^\s+/, '').length;
      const tail = rawBody.length - rawBody.replace(/\s+$/, '').length;
      return {
        name: eq >= 0 ? piece.text.slice(0, eq).trim() : null,
        raw: rawBody.trim(),
        rawStart: parenStart + 1 + piece.start + bodyStart + lead,
        rawEnd: parenStart + 1 + piece.end - tail,
      };
    });
    calls.push({ name, argsText, args, start: nameStart, end: j + 1, parenStart });
    i = j + 1;
  }
  return calls;
}

function matchTopLevelEquals(text) {
  let depth = 0;
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"' && text[i - 1] !== '\\') inStr = !inStr;
    if (inStr) continue;
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === '=' && depth === 0 && text[i + 1] !== '=' && text[i - 1] !== '=') return i;
  }
  return -1;
}

// ---------------------------------------------------------------------------
// Schéma unifié
//
// Toutes les primitives / transformations / modificateurs sont décrits une
// seule fois dans ./sculta-schema.js. Ici on ne fait que LIRE ce schéma pour
// retrouver, dans un appel donné, la portion de texte de chaque paramètre.
// C'est ce qui permet d'éditer « tout ce qui est disponible » sans dupliquer
// la moindre définition.
// ---------------------------------------------------------------------------

import { OPS } from './sculta-schema.js';

/**
 * Nom de l'argument nommé pour un paramètre.
 * `named: true`   → l'argument porte le nom de la clé (ex. `segs=32`) ;
 * `named: 'xyz'`  → l'argument porte un autre nom (ex. `normal=(0,0,1)`).
 */
function namedArgName(param) {
  if (param.named === true) return param.key;
  if (typeof param.named === 'string') return param.named;
  return null;
}

/**
 * Associe chaque paramètre du schéma à son argument textuel dans l'appel.
 *
 * Les schémas déclarent, pour chaque paramètre :
 *   • `named`  → argument nommé (`segs=32`), éventuellement `vec3` pour un
 *                vecteur (`normal=(0,0,1)`) ;
 *   • `arg`    → index explicite parmi les arguments positionnels ;
 *   • sinon    → ordre d'apparition (les paramètres nommés ne consomment pas
 *                de place dans les arguments positionnels).
 *
 * @returns Array<{param, arg}> dans l'ordre du schéma
 */
export function bindArgs(call, op) {
  const positional = call.args.filter((a) => !a.name);
  const out = [];
  let cursor = 0;

  for (const param of op.params || []) {
    if (param.kind === 'points') { out.push({ param, arg: null }); continue; }

    if (param.named) {
      // `argIndex` explicite = position parmi les arguments positionnels
      if (param.argIndex != null) {
        const found = positional[param.argIndex] || null;
        if (found) cursor = Math.max(cursor, param.argIndex + 1);
        out.push({ param, arg: found });
        continue;
      }
      const argName = namedArgName(param);
      const found = argName ? call.args.find((a) => a.name === argName) : null;
      if (!found) { out.push({ param, arg: null }); continue; }
      if (param.vec3 != null) {
        out.push({ param, arg: componentOf(found, param.vec3) });
      } else {
        out.push({ param, arg: found });
      }
      continue;
    }

    const idx = param.argIndex != null ? param.argIndex : cursor;
    const found = positional[idx] || null;
    cursor = Math.max(cursor, idx + 1);
    out.push({ param, arg: found });
  }
  return out;
}

/** Extrait la n-ième composante d'un argument de type `(x, y, z)`. */
function componentOf(arg, i) {
  const re = /-?\d+(?:\.\d+)?/g;
  let k = 0;
  let m;
  while ((m = re.exec(arg.raw)) !== null) {
    if (k === i) {
      return {
        raw: m[0],
        rawStart: arg.rawStart + m.index,
        rawEnd: arg.rawStart + m.index + m[0].length,
      };
    }
    k++;
  }
  return null;
}

/**
 * Construit le groupe de paramètres d'un appel, lu depuis le schéma central.
 */
export function groupFromCall(call, base, seen) {
  const op = OPS[call.name];
  if (!op || !op.params || !op.params.length) return null;
  if (seen.has(call.name)) return null;
  seen.add(call.name);

  const items = [];
  for (const { param, arg } of bindArgs(call, op)) {
    if (!arg) continue;

    if (param.kind === 'ref') {
      // Référence vers une autre pièce : on l'affiche, on ne l'édite pas au
      // clavier (une faute de frappe casserait la scène).
      items.push({
        key: `${call.name}_${param.key}`,
        label: param.label,
        kind: 'ref',
        // Un nom de fichier est écrit entre guillemets dans le code : on les
        // retire pour l'affichage (une référence de pièce n'en a pas).
        value: arg.raw.replace(/^"(.*)"$/, '$1'),
        start: base + arg.rawStart,
        end: base + arg.rawEnd,
      });
      continue;
    }

    if (param.kind === 'choice' || param.kind === 'text') {
      items.push({
        key: `${call.name}_${param.key}`,
        label: param.label,
        kind: param.kind,
        options: param.options,
        value: arg.raw.replace(/^"|"$/g, ''),
        start: base + arg.rawStart,
        end: base + arg.rawEnd,
      });
      continue;
    }

    const value = Number(arg.raw);
    if (!Number.isFinite(value)) continue;   // expression calculée : on n'y touche pas
    items.push({
      key: `${call.name}_${param.key}`,
      label: param.label,
      kind: param.kind === 'int' ? 'int' : 'number',
      min: param.min,
      max: param.max,
      step: param.step,
      value,
      start: base + arg.rawStart,
      end: base + arg.rawEnd,
    });
  }

  return items.length ? { title: op.label, icon: op.icon || '⬡', items } : null;
}

/**
 * Découpe un profil `[(x,y),(x,y),…]` en un paramètre éditable par sommet.
 * Les offsets pointent sur chaque nombre du texte source.
 */
function pointItems(call, arg, base) {
  const items = [];
  const start = base + arg.rawStart;
  const text = arg.raw;               // « [(0,0),(120,0),…] »
  const re = /-?\d+(?:\.\d+)?/g;
  let m;
  let idx = 0;
  let pt = 0;
  while ((m = re.exec(text)) !== null) {
    const axis = idx % 2 === 0 ? 'X' : 'Y';
    items.push({
      key: `${call.name}_p${pt}_${axis.toLowerCase()}`,
      label: `Pt ${pt + 1} ${axis}`,
      kind: 'number',
      value: Number(m[0]),
      start: start + m.index,
      end: start + m.index + m[0].length,
      point: pt,
    });
    if (axis === 'Y') pt++;
    idx++;
  }
  if (items.length > 12) items.length = 12; // lisibilité : 6 sommets suffisent
  return items;
}

/** Couleur d'un appel `mat(...)`. */
function readColor(call) {
  const colorArg = call.args.find((a) => a.name === 'color');
  if (!colorArg) return null;
  const nums = colorArg.raw.replace(/[()\s]/g, '').split(',').map(Number);
  if (nums.length < 3 || nums.some((n) => Number.isNaN(n))) return null;
  return { nums, start: colorArg.rawStart, end: colorArg.rawEnd };
}

/** Convertit [0..1] → "#rrggbb" (les couleurs Sculta sont en sRGB). */
export function rgbToHex(nums) {
  const to = (v) => Math.max(0, Math.min(255, Math.round(v * 255)))
    .toString(16).padStart(2, '0');
  return `#${to(nums[0])}${to(nums[1])}${to(nums[2])}`;
}

export function hexToNums(hex) {
  const h = hex.replace('#', '');
  return [
    parseInt(h.slice(0, 2), 16) / 255,
    parseInt(h.slice(2, 4), 16) / 255,
    parseInt(h.slice(4, 6), 16) / 255,
  ].map((v) => Math.round(v * 1000) / 1000);
}

// ---------------------------------------------------------------------------
// Extraction des pièces du code source
// ---------------------------------------------------------------------------

/**
 * Repère les affectations de premier niveau `nom = expression` (multi-lignes,
 * continuées par `|`). Ignore les variables locales `_…` (non exportées) et
 * les `def`.
 *
 * @returns [{ name, exprText, start, end, line }]
 */
export function findPartAssignments(source) {
  const parts = [];
  const lines = source.split('\n');
  let offset = 0;
  let i = 0;

  while (i < lines.length) {
    const raw = lines[i];
    const line = stripComments(raw);
    const m = /^\s*([A-Za-z][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);

    if (!m) {
      offset += raw.length + 1;
      i++;
      continue;
    }

    const name = m[1];
    const startOffset = offset + line.indexOf(m[2]);
    let buffer = m[2];
    let consumed = 1;

    // Continuer tant que la ligne suivante reprend par « | » (ou que des
    // parenthèses/crochets sont ouverts).
    while (i + consumed < lines.length) {
      const depth = countDepth(buffer);
      const next = stripComments(lines[i + consumed]);
      if (depth <= 0 && !/^\s*\|/.test(next)) break;
      buffer += '\n' + next;
      consumed++;
    }

    const endOffset = startOffset + buffer.length;
    parts.push({
      name,
      // `nameStart` = début du nom de la variable, `start` = début de
      // l'expression (après le « = »). La différence inclut « = » et les
      // espaces, qu'on ne doit surtout pas écraser lors d'un renommage.
      nameStart: offset + line.indexOf(name),
      nameEnd: offset + line.indexOf(name) + name.length,
      exprText: buffer,
      start: startOffset,
      end: endOffset,
      line: i + 1,
      hidden: name.startsWith('_'),
    });

    for (let k = 0; k < consumed; k++) offset += lines[i + k].length + 1;
    i += consumed;
  }
  return parts;
}

function countDepth(text) {
  let d = 0;
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"' && text[i - 1] !== '\\') inStr = !inStr;
    if (inStr) continue;
    if (c === '(' || c === '[') d++;
    else if (c === ')' || c === ']') d--;
  }
  return d;
}

/**
 * Repère les définitions de fonction `def nom(params) = expression` et leurs
 * offsets. Indispensable : beaucoup de pièces réelles sont des appels à une
 * fonction réutilisable (`jante_av_d = jante(1128, 704)`), et les paramètres
 * ne sont alors PAS dans la ligne de la pièce.
 *
 * @returns Map<nom, { params: string[], body: string, bodyStart: number, start, end }>
 */
export function findDefs(source) {
  const defs = new Map();
  const lines = source.split('\n');
  let offset = 0;
  let i = 0;
  while (i < lines.length) {
    const raw = lines[i];
    const m = /^\s*def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)\s*=\s*(.*)$/.exec(raw);
    if (!m) { offset += raw.length + 1; i++; continue; }

    const name = m[1];
    const params = m[2].split(',').map((p) => p.trim().split('=')[0].trim()).filter(Boolean);
    // Le corps peut continuer sur les lignes suivantes (indentation ou « | »)
    let body = m[3];
    let consumed = 1;
    while (i + consumed < lines.length) {
      const next = lines[i + consumed];
      const continues = /^\s*\|/.test(next) || countDepth(body) > 0;
      if (!continues) break;
      body += '\n' + stripComments(next);
      consumed++;
    }
    const bodyStart = offset + raw.indexOf(m[3]);
    defs.set(name, { params, body, bodyStart, start: offset, end: bodyStart + body.length });

    for (let k = 0; k < consumed; k++) offset += lines[i + k].length + 1;
    i += consumed;
  }
  return defs;
}

/**
 * Analyse une pièce et renvoie ses groupes de paramètres éditables.
 * Chaque paramètre porte les offsets absolus (dans le source complet) de la
 * valeur qu'il remplace.
 */
export function analyzePart(part, source) {
  const groups = [];
  const calls = parseCalls(part.exprText);
  const base = part.start;
  const seen = new Set();   // évite de dupliquer un groupe pour un appel répété

  // --- couleur du matériau (traité à part : c'est un sélecteur, pas un nombre)
  const matCall = calls.find((c) => c.name === 'mat');
  if (matCall) {
    const color = readColor(matCall);
    if (color) {
      groups.push({
        title: 'Couleur',
        icon: '◑',
        items: [{
          key: 'mat_color',
          label: 'Teinte',
          kind: 'color',
          value: rgbToHex(color.nums),
          start: base + color.start,
          end: base + color.end,
        }],
      });
    }
  }

  // --- tous les autres appels, lus depuis le schéma central
  for (const call of calls) {
    const op = OPS[call.name];
    if (!op) continue;

    // Profil 2D : chaque sommet devient un réglage (la forme elle-même).
    if (call.name === 'extrude2d') {
      const pts = call.args[0];
      if (pts) {
        const items = pointItems(call, pts, base);
        if (items.length) {
          groups.push({ title: 'Profil (sommets)', icon: '⬟', items, collapsible: true });
        }
      }
    }

    const group = groupFromCall(call, base, seen);
    if (group) groups.push(group);
  }

  return groups;
}

/**
 * Remplace une plage de texte dans le source.
 * @returns nouveau source
 */
export function applyEdit(source, start, end, replacement) {
  return source.slice(0, start) + replacement + source.slice(end);
}

/**
 * Analyse une pièce construite par un appel de fonction (`jante(1128, 704)`).
 *
 * Deux familles de paramètres sont exposées :
 *  • les arguments passés à l'appel (position de CETTE pièce) ;
 *  • les valeurs numériques du corps de la fonction (forme partagée par
 *    toutes les pièces qui utilisent la même fonction).
 *
 * Chaque paramètre du corps porte `shared: true` : l'interface propose alors
 * d'appliquer la modification à toutes les pièces concernées ou à celle-ci
 * seulement (auquel cas on ajoute un argument à l'appel).
 */
export function analyzeDefCall(part, def, defs, source) {
  const groups = [];

  // --- arguments positionnels de l'appel : on les traite comme une position
  const call = parseCalls(part.exprText)[0];
  const literalArgs = call ? call.args.filter((a) => /^-?[\d.]+$/.test(a.raw)) : [];
  if (literalArgs.length) {
    const items = literalArgs.map((a, i) => ({
      key: `arg_${i}`,
      label: `Paramètre ${def.params[i] || i + 1}`,
      kind: 'number',
      value: Number(a.raw),
      start: part.start + a.rawStart,
      end: part.start + a.rawEnd,
      argIndex: i,
    }));
    groups.push({ title: 'Position / arguments', icon: '✥', items });
  }

  // --- valeurs numériques du corps (forme partagée)
  const bodyItems = numericItemsInDefBody(def, source);
  if (bodyItems.length) {
    groups.push({
      title: `Forme · ${defNameOf(part)}()`,
      icon: '⬡',
      items: bodyItems,
      shared: true,
      defName: defNameOf(part),
    });
  }

  return groups;
}

/** Nom de la fonction utilisée par une pièce (`jante` pour `jante(1,2)`). */
function defNameOf(part) {
  const head = parseCalls(part.exprText)[0];
  return head ? head.name : '?';
}

/** Liste les nombres modifiables du corps d'une fonction. */
function numericItemsInDefBody(def, source) {
  const items = [];
  const body = def.body;
  const skip = new Set(def.params);
  const re = /([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)/g;
  const seen = new Map();   // nom de fonction → nombre d'occurrences, pour les libellés

  let m;
  while ((m = re.exec(body)) !== null) {
    const fname = m[1];
    const argsText = m[2];
    const argsOffset = def.bodyStart + m.index + m[0].indexOf('(') + 1;

    // découpe des arguments avec leurs offsets
    let depth = 0; let start = 0;
    const pieces = [];
    for (let i = 0; i <= argsText.length; i++) {
      const c = argsText[i];
      if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') depth--;
      if ((c === ',' && depth === 0) || i === argsText.length) {
        pieces.push({ text: argsText.slice(start, i), at: start });
        start = i + 1;
      }
    }

    // Libellés issus du schéma de la primitive (« Largeur X », « Rayon »…)
    const schema = OPS[fname];
    const occurrence = seen.get(fname) || 0;
    seen.set(fname, occurrence + 1);

    pieces.forEach((piece, idx) => {
      const t = piece.text.trim();
      if (!/^-?\d+(\.\d+)?$/.test(t) || skip.has(t)) return;
      const lead = piece.text.length - piece.text.replace(/^\s+/, '').length;
      const abs = argsOffset + piece.at + lead;
      const p = schema?.params?.[idx];
      let label = p?.label;
      if (!label) label = `${fname} arg ${idx + 1}`;
      else if (occurrence > 0) label = `${label} (${fname} #${occurrence + 1})`;
      items.push({
        key: `body_${items.length}`,
        label,
        kind: 'number',
        value: Number(t),
        start: abs,
        end: abs + t.length,
        shared: true,
      });
    });
  }
  return items;
}

/**
 * Entrée principale : renvoie la liste des pièces éditables du code, avec
 * leurs groupes de paramètres.
 */
export function inspectSource(source) {
  const defs = findDefs(source);
  return findPartAssignments(source)
    .filter((p) => !p.hidden)
    // Une affectation sans appel de fonction est une donnée (liste de points),
    // pas une pièce : on l'ignore.
    .filter((p) => /[A-Za-z_]\w*\s*\(/.test(p.exprText))
    .map((p) => {
      const groups = analyzePart(p, source);
      // Pièce construite par une fonction réutilisable ? On expose aussi les
      // paramètres de cette fonction (forme partagée + arguments de position).
      const head = parseCalls(p.exprText)[0];
      const def = head && defs.get(head.name);
      if (def) {
        groups.push(...analyzeDefCall(p, def, defs, source));
        return { ...p, groups, defName: head.name };
      }
      return { ...p, groups };
    });
}
