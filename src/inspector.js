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
// Schéma des paramètres éditables par primitive
//
// Chaque entrée décrit : kind (nombre | liste de points | couleur | texte |
// booléen | choix), libellé, unité, bornes, et l'index/nom d'argument dans
// l'appel Sculta correspondant.
// ---------------------------------------------------------------------------

const PRIMITIVES = {
  box: {
    label: 'Boîte',
    params: [
      { key: 'sx', label: 'Largeur X', arg: 0 },
      { key: 'sy', label: 'Profondeur Y', arg: 1 },
      { key: 'sz', label: 'Hauteur Z', arg: 2 },
      { key: 'z0', label: 'Base (z0)', named: 'z0' },
    ],
  },
  cyl: {
    label: 'Cylindre',
    params: [
      { key: 'r', label: 'Rayon', arg: 0 },
      { key: 'h', label: 'Hauteur', arg: 1 },
      { key: 'segs', label: 'Segments', named: 'segs', kind: 'int', min: 3, max: 256 },
      { key: 'axis', label: 'Axe', named: 'axis', kind: 'choice', options: ['z', 'x', 'y'] },
    ],
  },
  sphere: {
    label: 'Sphère',
    params: [{ key: 'r', label: 'Rayon', arg: 0 }],
  },
  cone: {
    label: 'Cône',
    params: [
      { key: 'r0', label: 'Rayon base', arg: 0 },
      { key: 'r1', label: 'Rayon sommet', arg: 1 },
      { key: 'h', label: 'Hauteur', arg: 2 },
    ],
  },
  torus: {
    label: 'Tore',
    params: [
      { key: 'R', label: 'Rayon majeur', arg: 0 },
      { key: 'r', label: 'Rayon tube', arg: 1 },
    ],
  },
  pipe: {
    label: 'Tube creux',
    params: [
      { key: 'ro', label: 'Rayon extérieur', arg: 0 },
      { key: 'ri', label: 'Rayon intérieur', arg: 1 },
      { key: 'h', label: 'Hauteur', arg: 2 },
    ],
  },
  extrude2d: {
    label: 'Extrusion 2D',
    params: [
      { key: 'points', label: 'Profil (points)', arg: 0, kind: 'points' },
      { key: 'z0', label: 'Base', arg: 1 },
      { key: 'z1', label: 'Sommet', arg: 2 },
    ],
  },
  text3d: {
    label: 'Texte 3D',
    params: [
      { key: 'text', label: 'Texte', arg: 0, kind: 'text' },
      { key: 'height', label: 'Hauteur', named: 'height' },
      { key: 'depth', label: 'Épaisseur', named: 'depth' },
    ],
  },
  sheet: {
    label: 'Surface',
    params: [{ key: 'z0', label: 'Base', arg: 2 }],
  },
};

/** Paramètres des transformations (préfixe par `key`). */
const TRANSFORMS = {
  move: {
    label: 'Position',
    params: [
      { key: 'mx', label: 'X', arg: 0 },
      { key: 'my', label: 'Y', arg: 1 },
      { key: 'mz', label: 'Z', arg: 2 },
    ],
  },
  rot: {
    label: 'Rotation (°)',
    params: [
      { key: 'rx', label: 'X', arg: 0 },
      { key: 'ry', label: 'Y', arg: 1 },
      { key: 'rz', label: 'Z', arg: 2 },
    ],
  },
  scale: {
    label: 'Échelle',
    params: [
      { key: 'scx', label: 'X', arg: 0 },
      { key: 'scy', label: 'Y', arg: 1 },
      { key: 'scz', label: 'Z', arg: 2 },
    ],
  },
  bevel: {
    label: 'Chanfrein',
    params: [
      { key: 'bevelW', label: 'Largeur', arg: 1 },
      { key: 'bevelSegs', label: 'Segments', named: 'segs', kind: 'int', min: 1, max: 8 },
    ],
  },
  shell: {
    label: 'Épaisseur de paroi',
    params: [{ key: 'shellT', label: 'Épaisseur', arg: 0 }],
  },
  subsurf: {
    label: 'Lissage (subdiv)',
    params: [{ key: 'subsurfL', label: 'Niveaux', named: 'levels', kind: 'int', min: 1, max: 4 }],
  },
};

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

  // --- couleur du matériau ---
  const matCall = calls.find((c) => c.name === 'mat');
  if (matCall) {
    const color = readColor(matCall);
    if (color) {
      groups.push({
        title: 'Couleur',
        icon: '🎨',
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
    const roughArg = matCall.args.find((a) => a.name === 'roughness');
    const metalArg = matCall.args.find((a) => a.name === 'metallic');
    const matItems = [];
    if (roughArg) matItems.push({ key: 'roughness', label: 'Rugosité', kind: 'number', min: 0, max: 1, step: 0.01, value: Number(roughArg.raw), start: base + roughArg.rawStart, end: base + roughArg.rawEnd });
    if (metalArg) matItems.push({ key: 'metallic', label: 'Métallicité', kind: 'number', min: 0, max: 1, step: 0.01, value: Number(metalArg.raw), start: base + metalArg.rawStart, end: base + metalArg.rawEnd });
    if (matItems.length) groups.push({ title: 'Aspect', icon: '✨', items: matItems });
  }

  // --- primitives ---
  for (const call of calls) {
    const schema = PRIMITIVES[call.name];
    if (!schema) continue;
    const items = [];
    for (const p of schema.params) {
      const arg = p.named
        ? call.args.find((a) => a.name === p.named)
        : call.args[p.arg];
      if (!arg) continue;
      if (p.kind === 'points') {
        // Profil 2D : on expose chaque sommet du polygone. C'est la forme
        // elle-même (capot, aile, planche…), donc le paramètre le plus utile
        // pour quelqu'un qui ne sait pas écrire de Sculta.
        items.push(...pointItems(call, arg, base));
        continue;
      }
      items.push({
        key: `${call.name}_${p.key}`,
        label: p.label,
        kind: p.kind || 'number',
        min: p.min,
        max: p.max,
        step: p.step,
        options: p.options,
        value: p.kind === 'text' || p.kind === 'choice' ? arg.raw.replace(/^"|"$/g, '') : Number(arg.raw),
        start: base + arg.rawStart,
        end: base + arg.rawEnd,
        source: arg.raw,
      });
    }
    if (items.length) groups.push({ title: schema.label, icon: '⬡', items });
    break; // une seule primitive de base par pièce
  }

  // --- transformations ---
  for (const call of calls) {
    const schema = TRANSFORMS[call.name];
    if (!schema) continue;
    const items = [];
    for (const p of schema.params) {
      const arg = p.named
        ? call.args.find((a) => a.name === p.named)
        : call.args[p.arg];
      if (!arg) continue;
      items.push({
        key: `${call.name}_${p.key}`,
        label: p.label,
        kind: p.kind || 'number',
        min: p.min,
        max: p.max,
        value: Number(arg.raw),
        start: base + arg.rawStart,
        end: base + arg.rawEnd,
      });
    }
    if (items.length) groups.push({ title: schema.label, icon: '✥', items });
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
 * Applique plusieurs remplacements en une passe (du plus lointain au plus
 * proche, pour ne pas décaler les offsets).
 */
export function applyEdits(source, edits) {
  const sorted = [...edits].sort((a, b) => b.start - a.start);
  let out = source;
  for (const e of sorted) {
    out = out.slice(0, e.start) + e.text + out.slice(e.end);
  }
  return out;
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
    const schema = PRIMITIVES[fname] || TRANSFORMS[fname];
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
