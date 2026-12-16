/**
 * Sculta Studio — Transformations d'une pièce (lecture / écriture du code)
 *
 * Une pièce Sculta est une chaîne : `box(…) | move(x,y,z) | rot(rx,ry,rz)`.
 * Le moteur applique ces opérations DANS L'ORDRE, dans le repère monde :
 *
 *   move(t)  : la position accumulée augmente de t
 *   rot(r)   : tout ce qui précède tourne autour de l'ORIGINE monde
 *   scale(s) : tout ce qui précède est mis à l'échelle depuis l'origine
 *
 * (Vérifié sur le moteur : `move(1000,0,0) | rot(0,0,90)` place le centre en
 *  (0,1000,0) ; `move(1000,0,0) | scale(2,1,1)` le place en (2000,0,0).)
 *
 * Conséquence pratique, qui fait toute la simplicité de ce module : pour
 * tourner un objet SUR PLACE, il suffit d'ajouter
 *
 *   move(−c) | rot(r) | move(c)
 *
 * où c est le centre courant de l'objet. Aucune décomposition d'angles, aucune
 * inversion de matrice : la composition est exacte par construction, et elle
 * fonctionne aussi sur une pièce dont les transformations vivent dans une
 * fonction `def` (on n'ajoute qu'à la fin de SA propre ligne, donc les pièces
 * sœurs ne bougent pas).
 */

import { parseCalls, findPartAssignments, findDefs } from './inspector.js';

const DEG = Math.PI / 180;
export const TRANSFORM_OPS = new Set(['move', 'rot', 'scale']);

const IDENTITY3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

// ---------------------------------------------------------------------------
// Utilitaires
// ---------------------------------------------------------------------------



export function isIdentityValue(op, values) {
  const base = op === 'scale' ? 1 : 0;
  return values.every((v) => Math.abs(v - base) < 1e-9);
}

const fmt = (v) => {
  const r = Math.round(v * 1000) / 1000;
  // `-0` s'écrit « 0 » : un `move(-0, …)` serait déroutant à relire.
  return String(Object.is(r, -0) ? 0 : r);
};

function mulMat(a, b) {
  const o = new Array(9);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
    }
  }
  return o;
}

function rotMat(deg, axis) {
  const a = deg * DEG;
  const s = Math.sin(a);
  const c = Math.cos(a);
  if (axis === 0) return [1, 0, 0, 0, c, -s, 0, s, c];
  if (axis === 1) return [c, 0, s, 0, 1, 0, -s, 0, c];
  return [c, -s, 0, s, c, 0, 0, 0, 1];
}

/** Matrice d'une rotation exprimée en angles moteur (X, puis Y, puis Z). */
export function rotationMatrix(rotation) {
  return mulMat(mulMat(rotMat(rotation[2], 2), rotMat(rotation[1], 1)), rotMat(rotation[0], 0));
}

function scaleMat(x, y, z) {
  return [x, 0, 0, 0, y, 0, 0, 0, z];
}

function applyMat(m, v) {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

function clampNum(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

/** Décompose une matrice R·S en angles (ordre moteur) et facteurs d'échelle. */
function decompose(m) {
  const sx = Math.hypot(m[0], m[3], m[6]) || 1;
  const sy = Math.hypot(m[1], m[4], m[7]) || 1;
  const sz = Math.hypot(m[2], m[5], m[8]) || 1;
  const det = m[0] * (m[4] * m[8] - m[5] * m[7])
            - m[1] * (m[3] * m[8] - m[5] * m[6])
            + m[2] * (m[3] * m[7] - m[4] * m[6]);
  const sign = det < 0 ? -1 : 1;
  const r = [
    m[0] / (sx * sign), m[1] / sy, m[2] / sz,
    m[3] / (sx * sign), m[4] / sy, m[5] / sz,
    m[6] / (sx * sign), m[7] / sy, m[8] / sz,
  ];
  let rx;
  let ry;
  let rz;
  if (Math.abs(r[2]) < 0.999999) {
    ry = Math.asin(clampNum(r[2], -1, 1)) / DEG;
    rx = Math.atan2(-r[5], r[8]) / DEG;
    rz = Math.atan2(-r[1], r[0]) / DEG;
  } else {
    ry = Math.asin(clampNum(r[2], -1, 1)) / DEG;
    rx = Math.atan2(r[7], r[4]) / DEG;
    rz = 0;
  }
  return { rotation: [rx, ry, rz], scale: [sx * sign, sy, sz] };
}

// ---------------------------------------------------------------------------
// Lecture
// ---------------------------------------------------------------------------

/**
 * Évalue une petite expression arithmétique (`x - 30`, `2*R`, `-100`).
 *
 * Nécessaire pour les pièces construites par une fonction : dans le corps du
 * `def`, les transformations utilisent les paramètres (`move(x, y, 100)`), et
 * il faut substituer les arguments réels de l'appel pour connaître la position.
 *
 * @returns {number|null} null si l'expression n'est pas purement arithmétique.
 */
export function evalExpr(text, vars = {}) {
  let i = 0;
  const src = String(text);

  const skip = () => { while (i < src.length && /\s/.test(src[i])) i++; };

  function parsePrimary() {
    skip();
    if (src[i] === '(') {
      i++;
      const v = parseSum();
      skip();
      if (src[i] !== ')') throw new Error('parenthèse');
      i++;
      return v;
    }
    if (src[i] === '-') { i++; return -parsePrimary(); }
    if (src[i] === '+') { i++; return parsePrimary(); }
    const num = /^\d+(?:\.\d+)?/.exec(src.slice(i));
    if (num) { i += num[0].length; return Number(num[0]); }
    const id = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i));
    if (id) {
      i += id[0].length;
      const v = vars[id[0]];
      if (!Number.isFinite(v)) throw new Error('variable inconnue');
      return v;
    }
    throw new Error('caractère inattendu');
  }

  function parseProduct() {
    let v = parsePrimary();
    for (;;) {
      skip();
      const op = src[i];
      if (op !== '*' && op !== '/') return v;
      i++;
      const rhs = parsePrimary();
      v = op === '*' ? v * rhs : v / rhs;
    }
  }

  function parseSum() {
    let v = parseProduct();
    for (;;) {
      skip();
      const op = src[i];
      if (op !== '+' && op !== '-') return v;
      i++;
      const rhs = parseProduct();
      v = op === '+' ? v + rhs : v - rhs;
    }
  }

  try {
    const v = parseSum();
    skip();
    return i === src.length && Number.isFinite(v) ? v : null;
  } catch (_) {
    return null;   // expression non arithmétique : on n'y touche pas
  }
}

/** Valeurs numériques d'un appel de transformation, ou null si calculées. */
function valuesOf(call) {
  const positional = call.args.filter((a) => !a.name);
  if (positional.length < 3) return null;
  const vars = call.__vars || {};
  const values = positional.slice(0, 3).map((a) => evalExpr(a.raw, vars));
  return values.every((v) => Number.isFinite(v)) ? values : null;
}

/**
 * Compose une chaîne d'appels, dans l'ordre du texte.
 * @returns {{position:number[], rotation:number[], scale:number[], matrix:number[]}}
 */
export function compose(calls) {
  let M = IDENTITY3;
  let P = [0, 0, 0];

  for (const call of calls) {
    if (!TRANSFORM_OPS.has(call.name)) continue;
    const v = valuesOf(call);
    if (!v) continue;
    if (call.name === 'move') {
      P = [P[0] + v[0], P[1] + v[1], P[2] + v[2]];
    } else if (call.name === 'rot') {
      const R = rotationMatrix(v);
      M = mulMat(R, M);
      P = applyMat(R, P);
    } else {
      const S = scaleMat(v[0], v[1], v[2]);
      M = mulMat(S, M);
      P = [P[0] * v[0], P[1] * v[1], P[2] * v[2]];
    }
  }

  const { rotation, scale } = decompose(M);
  return { position: P, rotation, scale, matrix: M };
}

/**
 * Appels de transformation d'une pièce, avec leurs offsets absolus.
 *
 * Une pièce peut être un appel de fonction (`pneu(1128, 700)`) : ses
 * transformations vivent alors dans le corps du `def`. Ces appels sont marqués
 * `shared: true` — les modifier déplacerait toutes les pièces du même type.
 */
export function transformCalls(source, part) {
  const own = parseCalls(part.exprText || '');
  const out = [];

  for (const call of own) {
    if (!TRANSFORM_OPS.has(call.name)) continue;
    out.push({
      name: call.name,
      values: valuesOf(call),
      call,
      start: part.start + call.start,
      end: part.start + call.end,
      local: true,
      shared: false,
    });
  }

  const head = own[0];
  if (head && !TRANSFORM_OPS.has(head.name)) {
    const def = findDefs(source).get(head.name);
    if (def) {
      // Paramètres du `def` ↔ arguments réels de CETTE pièce. C'est ce qui
      // permet de savoir où se trouve `pneu(1128, 700)` sans exécuter le code.
      const vars = {};
      const positional = head.args.filter((a) => !a.name);
      def.params.forEach((param, idx) => {
        const arg = head.args.find((a) => a.name === param) || positional[idx];
        if (!arg) return;
        const v = evalExpr(arg.raw, {});
        if (Number.isFinite(v)) vars[param] = v;
      });

      for (const call of parseCalls(def.body)) {
        if (!TRANSFORM_OPS.has(call.name)) continue;
        call.__vars = vars;
        out.push({
          name: call.name,
          values: valuesOf(call),
          call,
          start: def.bodyStart + call.start,
          end: def.bodyStart + call.end,
          local: false,
          shared: true,
          defName: head.name,
        });
      }
    }
  }

  // Ordre d'application : corps du `def` d'abord (il construit la pièce), puis
  // la ligne de la pièce.
  out.sort((a, b) => (a.shared === b.shared ? a.start - b.start : a.shared ? -1 : 1));
  return out;
}

/**
 * État de transformation d'une pièce.
 * `local` indique si les transformations cumulées sont toutes réécrivables
 * dans la ligne de la pièce.
 */
export function readTransform(source, part) {
  const calls = transformCalls(source, part);
  const state = compose(calls.map((c) => c.call));
  return { ...state, calls };
}

// ---------------------------------------------------------------------------
// Écriture : on AJOUTE des opérations à la fin de la chaîne
// ---------------------------------------------------------------------------

/** Retire les séparateurs `|` rendus orphelins par la suppression d'un appel. */
export function tidyPipes(code) {
  return code
    .split('\n')
    .map((line) => line
      .replace(/\|\s*\|/g, '|')
      .replace(/[ \t]*\|[ \t]*$/g, '')
      .replace(/=\s*\|/g, '='))
    .join('\n');
}

/** Texte d'une opération : `move(1, 2, 3)` (valeurs arrondies au millième). */
export function opText(op, values) {
  return `${op}(${values.map(fmt).join(', ')})`;
}

/**
 * Ajoute une suite d'opérations à la fin de la chaîne d'une pièce.
 *
 * @param {string} code      code complet
 * @param {string} partName  nom de la pièce visée
 * @param {string[]} ops     opérations déjà formatées, ex. `['move(…)', 'rot(…)']`
 * @returns {string} nouveau code
 */
export function appendOps(code, partName, ops) {
  if (!ops.length) return code;
  const parts = findPartAssignments(code);
  const part = parts.find((p) => p.name === partName);
  if (!part) return code;
  const suffix = ops.map((o) => ` | ${o}`).join('');
  return code.slice(0, part.end) + suffix + code.slice(part.end);
}

/**
 * Écrit une TRANSFORMATION ABSOLUE complète (position, rotation, échelle) à la
 * fin de la chaîne d'une pièce — l'équivalent exact de ce que fait le gizmo
 * lorsqu'on glisse une poignée, mais pilotable depuis l'inspecteur.
 *
 * On n'essaie pas de « réécrire » les `move`/`rot`/`scale` existants (ils
 * peuvent vivre dans un `def`, être calculés, ou être entrelacés avec des
 * modificateurs) : on AJOUTE la correction qui amène l'objet de l'état `from`
 * à l'état `to`. C'est la même stratégie que le gizmo, donc même résultat.
 *
 * @param {string} code
 * @param {string} partName
 * @param {{position:number[],rotation:number[],scale:number[]}} from  état lu
 * @param {{position?:number[],rotation?:number[],scale?:number[]}} to  cible
 * @returns {string} nouveau code
 */
export function setTransform(code, partName, from, to, pivot = null) {
  const part = findPartAssignments(code).find((p) => p.name === partName);
  if (!part) return code;
  const ops = [];
  const c = pivot || from.position;

  // Rotation : delta angulaire autour du CENTRE COURANT (l'axe de `rot()` est
  // l'origine : `move(-c) | rot(d) | move(c)` tourne donc sur place).
  if (to.rotation) {
    const dRot = to.rotation.map((v, i) => Math.round((v - from.rotation[i]) * 1000) / 1000);
    if (!isIdentityValue('rot', dRot)) ops.push(...rotationOps(dRot, c));
  }
  // Échelle : rapport (cible / actuel), appliqué autour du centre courant.
  // Elle s'enchaîne APRÈS la rotation : le repère a tourné, le `move(c)` final
  // remet le centre exactement en place.
  if (to.scale) {
    const ratio = to.scale.map((v, i) => {
      const cur = Math.abs(from.scale[i]) < 1e-9 ? 1 : from.scale[i];
      return Math.round((v / cur) * 1000) / 1000;
    });
    if (!isIdentityValue('scale', ratio)) ops.push(...scaleOps(ratio, c, c));
  }
  // Position : translation AJOUTÉE en dernier (repère monde : s'additionne
  // exactement à la position courante).
  if (to.position) {
    const dPos = to.position.map((v, i) => Math.round((v - from.position[i]) * 100) / 100);
    if (!isIdentityValue('move', dPos)) ops.push(opText('move', dPos));
  }
  if (!ops.length) return code;
  return compactOps(appendOps(code, partName, ops), partName);
}

/**
 * Opérations qui placent l'objet à la position ABSOLUE `position` (mm).
 *
 * On écrit la position voulue, jamais un delta : le moteur applique `move` en
 * dernier, donc c'est exact, et un delta recalculé à chaque pixel finit par
 * dériver — c'est ce qui faisait « partir l'objet très loin ».
 */
export function moveOps(position, opts = {}) {
  const p = position || [0, 0, 0];
  if (isIdentityValue('move', p) && !opts.keepZero) return [];
  return [opText('move', p)];
}

/**
 * Opérations qui déplacent l'objet d'un VECTEUR exprimé en mm Sculta.
 * Utilisé pour les gestes contraints à un plan (Maj + glissement) : on y
 * calcule un delta libre, qu'on ajoute à la position courante.
 */
export function translateOps(delta) {
  const d = delta || [0, 0, 0];
  if (isIdentityValue('move', d)) return [];
  return [opText('move', d)];
}

/**
 * Opérations qui tournent un objet sur place autour de `pivot` (son centre).
 * S'appliquent telles quelles à la fin de n'importe quelle chaîne.
 */
export function rotationOps(rotation, pivot) {
  const neutral = isIdentityValue('rot', rotation);
  if (neutral) return [];
  const c = pivot || [0, 0, 0];
  // La correction finale (0,0,0) est écrite explicitement : quand on ajoute
  // une opération à la suite d'une rotation existante, le moteur a déjà déplacé
  // la position, et il faut la remettre en place AVANT l'échelle suivante.
  if (isIdentityValue('move', c)) return [opText('rot', rotation)];
  return [
    opText('move', c.map((v) => -v)),
    opText('rot', rotation),
    opText('move', c),
  ];
}

/** Opérations qui redimensionnent un objet sur place autour de `pivot`. */
export function scaleOps(scale, pivot, settleAt) {
  const neutral = isIdentityValue('scale', scale);
  if (neutral) return [];
  const c = pivot || [0, 0, 0];
  const base = isIdentityValue('move', c)
    ? [opText('scale', scale)]
    : [opText('move', c.map((v) => -v)), opText('scale', scale), opText('move', c)];
  // La dernière translation est remplacée par la position finale exacte :
  // l'échelle s'applique dans le repère courant, donc `c` ne redevient pas
  // forcément la position voulue (et empiler un `move` de plus décalerait).
  if (settleAt) base[base.length - 1] = opText('move', settleAt);
  return base;
}

/**
 * Valeur affichable d'une transformation : arrondie pour éviter les
 * « 89,99999° » après un glissement de souris.
 */
export function roundTransform(t) {
  const r = (v, digits) => {
    const p = 10 ** digits;
    const out = Math.round(v * p) / p;
    return Object.is(out, -0) ? 0 : out;
  };
  return {
    position: t.position.map((v) => r(v, 1)),
    rotation: t.rotation.map((v) => r(v, 1)),
    scale: t.scale.map((v) => r(v, 3)),
  };
}

/**
 * Fusionne les opérations consécutives identiques dans un code déjà écrit par
 * le gizmo, pour que le code ne gonfle pas au fil des glissements.
 *
 * On ne touche qu'aux opérations situées APRÈS le dernier appel « métier »
 * (`mat`, `flat`, modificateurs…), c'est-à-dire celles du gizmo.
 */
export function compactOps(code, partName) {
  const part = findPartAssignments(code).find((p) => p.name === partName);
  if (!part) return code;
  const calls = parseCalls(part.exprText);
  if (calls.length < 2) return code;
  // Texte source de chaque appel : sert à réécrire à l'identique ce qu'on ne
  // modifie pas (matériau, lissage…).
  for (const c of calls) c.__raw = part.exprText.slice(c.start, c.end).trim();

  // On ne fusionne que les `move` qui se suivent : deux translations
  // s'additionnent exactement, alors que fusionner une rotation ou une échelle
  // changerait le résultat (elles ne commutent pas).
  let changed = false;
  const merged = [];
  const norm = (v) => [v[0] || 0, v[1] || 0, v[2] || 0];
  const negligible = (v) => v.every((x) => Math.abs(x) < 1e-6);

  for (let i = 0; i < calls.length; i++) {
    const call = calls[i];
    const prev = merged[merged.length - 1];
    const v = TRANSFORM_OPS.has(call.name) ? valuesOf(call) : null;

    if (call.name === 'move' && v) {
      // Le geste laisse parfois une translation négligeable (1e-17) : on la
      // nettoie pour ne pas produire `move(0.0000, 0, 0)`.
      const clean = norm(v.map((x) => (Math.abs(x) < 1e-3 ? 0 : x)));
      // Une translation nulle qui sépare une rotation d'une échelle doit rester
      // (elle remet la position en place) ; ailleurs, elle est du bruit.
      // Une translation nulle ne sert à rien, même entre une rotation et une
      // échelle : cette dernière est exprimée dans le repère courant, pas dans
      // le repère d'avant. On la supprime donc systématiquement.
      if (negligible(clean)) { changed = true; continue; }
      const a = prev && prev.name === 'move' ? valuesOf(prev) : null;
      if (a) {
        prev.__merged = a.map((x, k) => x + clean[k]);
        changed = true;
        continue;
      }
      // On écrit la valeur nettoyée SUR l'appel d'origine (pas sur une copie) :
      // c'est ce qui permet de supprimer ensuite les translations nulles.
      call.__merged = clean;
      changed = changed || clean.some((x, k) => x !== v[k]);
      merged.push(call);
      continue;
    }
    merged.push(call);
  }
  // Seconde passe : deux translations opposées peuvent s'annuler EN SE
  // fusionnant (`move(172,0,300) | move(-172,0,-300)`) ; la première passe ne
  // pouvait pas le voir, puisque chacune était non nulle.
  const finalCalls = [];
  for (const call of merged) {
    if (call.name === 'move') {
      const v = call.__merged || valuesOf(call);
      if (v && negligible(v)) { changed = true; continue; }
    }
    finalCalls.push(call);
  }
  if (!changed) return code;

  const text = finalCalls.map((c) => {
    if (!TRANSFORM_OPS.has(c.name)) return c.__raw;
    const v = c.__merged || valuesOf(c);
    return v ? opText(c.name, v) : c.__raw;
  }).join(' | ');
  return code.slice(0, part.start) + text + code.slice(part.end);
}

export { applyMat, decompose, IDENTITY3 };
