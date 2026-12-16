/**
 * Sculta Studio — Schéma déclaratif du langage Sculta-Pipe
 *
 * Une seule source de vérité décrivant CHAQUE primitive et CHAQUE modificateur :
 * ses paramètres, leurs libellés, leurs bornes, leurs valeurs par défaut et la
 * façon d'écrire l'appel correspondant.
 *
 * Ce fichier alimente trois choses :
 *   1. l'inspecteur — il liste les réglages d'un objet existant ;
 *   2. la palette « + Ajouter » — elle propose les opérations qu'on peut
 *      greffer sur un objet ;
 *   3. la création d'objet — elle génère le code d'une nouvelle pièce.
 *
 * Ajouter une ligne ici rend automatiquement l'opération disponible partout :
 * c'est ce qui rend l'éditeur « totalement paramétrable ».
 */

/** Fabrique un paramètre numérique. */
const num = (key, label, def, opts = {}) => ({ key, label, kind: 'number', def, ...opts });
/** Fabrique un paramètre entier. */
const int = (key, label, def, opts = {}) => ({ key, label, kind: 'int', def, ...opts });
/** Fabrique un paramètre de choix (sélecteur sémantique). */
const choice = (key, label, def, options) => ({ key, label, kind: 'choice', def, options });

// ---------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------

const PRIMITIVES = {
  box: {
    label: 'Boîte', icon: '▬', creatable: true,
    params: [num('sx', 'Largeur X', 100), num('sy', 'Profondeur Y', 100), num('sz', 'Hauteur Z', 100)],
    build: (v) => `box(${n(v.sx)}, ${n(v.sy)}, ${n(v.sz)})`,
  },
  cyl: {
    label: 'Cylindre', icon: '●', creatable: true,
    params: [
      num('r', 'Rayon', 50), num('h', 'Hauteur', 100),
      int('segs', 'Segments', 32, { named: true, min: 3, max: 256 }),
      choice('axis', 'Axe', 'z', ['z', 'x', 'y']),
    ],
    build: (v) => `cyl(${n(v.r)}, ${n(v.h)}, segs=${v.segs})`,
  },
  sphere: {
    label: 'Sphère', icon: '◉', creatable: true,
    params: [num('r', 'Rayon', 50), int('segs', 'Segments', 32, { named: true, min: 4, max: 128 })],
    build: (v) => `sphere(${n(v.r)})`,
  },
  cone: {
    label: 'Cône', icon: '▲', creatable: true,
    params: [num('r0', 'Rayon base', 50), num('r1', 'Rayon sommet', 0), num('h', 'Hauteur', 100)],
    build: (v) => `cone(${n(v.r0)}, ${n(v.r1)}, ${n(v.h)})`,
  },
  torus: {
    label: 'Tore', icon: '◎', creatable: true,
    params: [num('R', 'Rayon majeur', 60), num('r', 'Rayon tube', 15)],
    build: (v) => `torus(${n(v.R)}, ${n(v.r)})`,
  },
  pipe: {
    label: 'Tube creux', icon: '◍', creatable: true,
    params: [num('ro', 'Rayon extérieur', 50), num('ri', 'Rayon intérieur', 30), num('h', 'Hauteur', 100)],
    build: (v) => `pipe(${n(v.ro)}, ${n(v.ri)}, ${n(v.h)})`,
  },
  extrude2d: {
    label: 'Extrusion 2D', icon: '⬟', creatable: true,
    params: [
      { key: 'points', label: 'Profil', kind: 'points', def: null },
      num('z0', 'Base', 0), num('z1', 'Sommet', 100),
    ],
    build: (v) => `extrude2d([${(v.points || [[-50, -50], [50, -50], [50, 50], [-50, 50]])
      .map((p) => `(${n(p[0])},${n(p[1])})`).join(',')}], ${n(v.z0)}, ${n(v.z1)})`,
  },
  text3d: {
    label: 'Texte 3D', icon: 'T', creatable: true,
    params: [
      { key: 'text', label: 'Texte', kind: 'text', def: 'TEXTE' },
      num('height', 'Hauteur', 100, { named: true }), num('depth', 'Épaisseur', 20, { named: true }),
    ],
    build: (v) => `text3d("${String(v.text || 'TEXTE').replace(/"/g, '\\"')}", height=${n(v.height)}, depth=${n(v.depth)})`,
  },
  gear: {
    label: 'Engrenage', icon: '⚙',
    params: [
      int('teeth', 'Dents', 16, { min: 4, max: 200 }),
      num('module', 'Module', 2, { named: true }),
      num('h', 'Hauteur', 10, { named: true }),
      num('bore', 'Alésage', 5, { named: true }),
    ],
    build: (v) => `gear(${v.teeth}, module=${n(v.module)}, h=${n(v.h)}, bore=${n(v.bore)})`,
  },
  thread: {
    label: 'Filetage', icon: '⌇',
    params: [num('r0', 'Rayon mineur', 8), num('r1', 'Rayon majeur', 10), num('pitch', 'Pas', 3), num('turns', 'Spires', 10)],
    build: (v) => `thread(${n(v.r0)}, ${n(v.r1)}, ${n(v.pitch)}, ${n(v.turns)})`,
  },
};

// ---------------------------------------------------------------------------
// Transformations
// ---------------------------------------------------------------------------

const vec3 = (prefix, labels, defaults) => [
  num(`${prefix}x`, labels[0], defaults[0]), num(`${prefix}y`, labels[1], defaults[1]), num(`${prefix}z`, labels[2], defaults[2]),
];

const TRANSFORMS = {
  move: {
    label: 'Position', icon: '✥', addable: true, category: 'transform',
    params: vec3('m', ['X', 'Y', 'Z'], [0, 0, 0]),
    build: (v) => `move(${n(v.mx)}, ${n(v.my)}, ${n(v.mz)})`,
  },
  rot: {
    label: 'Rotation (°)', icon: '↻', addable: true, category: 'transform',
    params: vec3('r', ['X', 'Y', 'Z'], [0, 0, 0]),
    build: (v) => `rot(${n(v.rx)}, ${n(v.ry)}, ${n(v.rz)})`,
  },
  scale: {
    label: 'Échelle', icon: '⤢', addable: true, category: 'transform',
    params: vec3('s', ['X', 'Y', 'Z'], [1, 1, 1]),
    build: (v) => `scale(${n(v.sx)}, ${n(v.sy)}, ${n(v.sz)})`,
  },
  mirror: {
    label: 'Miroir', icon: '⇄', addable: true, category: 'transform',
    params: [choice('axis', 'Axe', 'x', ['x', 'y', 'z'])],
    build: (v) => `mirror(${v.axis})`,
  },
  align: {
    label: 'Aligner', icon: '⊤', addable: true, category: 'transform',
    params: [
      choice('axis', 'Axe', 'z', ['x', 'y', 'z']),
      choice('mode', 'Repère', 'min', ['min', 'center', 'max']),
      num('val', 'Valeur', 0),
    ],
    build: (v) => `align(${v.axis}, ${v.mode}, ${n(v.val)})`,
  },
};

// ---------------------------------------------------------------------------
// Modificateurs de forme
// ---------------------------------------------------------------------------

const SHAPE = {
  bevel: {
    label: 'Chanfrein', icon: '◺', addable: true, category: 'shape',
    params: [
      choice('edges', 'Arêtes', 'all', ['all', 'vertical', 'horizontal', 'top_rim', 'bottom_rim', 'outer_rim', 'sharp', 'boundary']),
      num('w', 'Largeur', 2, { argIndex: 1 }), int('segs', 'Segments', 2, { named: true, min: 1, max: 8, optional: true }),
    ],
    build: (v) => `bevel(${v.edges}, ${n(v.w)}, segs=${v.segs})`,
  },
  shell: {
    label: 'Évider (coque)', icon: '◫', addable: true, category: 'shape',
    params: [num('t', 'Épaisseur', 2)],
    build: (v) => `shell(${n(v.t)})`,
  },
  solidify: {
    label: 'Solidifier', icon: '▦', addable: true, category: 'shape',
    params: [num('t', 'Épaisseur', 2), num('offset', 'Décalage', -1, { named: true, min: -1, max: 1, step: 0.05 })],
    build: (v) => `solidify(${n(v.t)}, offset=${n(v.offset)})`,
  },
  subsurf: {
    label: 'Lisser (subdivision)', icon: '◌', addable: true, category: 'shape',
    params: [int('levels', 'Niveaux', 1, { named: true, min: 1, max: 4 })],
    build: (v) => `subsurf(levels=${v.levels})`,
  },
  smooth: {
    label: 'Adoucir les normales', icon: '⌒', addable: true, category: 'shape',
    params: [num('angle', 'Angle (°)', 35, { min: 0, max: 180 })],
    build: (v) => `smooth(${n(v.angle)})`,
  },
  flat: {
    label: 'Facettes franches', icon: '◪', addable: true, category: 'shape',
    params: [],
    build: () => 'flat()',
  },
  decimate: {
    label: 'Alléger (décimer)', icon: '▽', addable: true, category: 'shape',
    params: [num('ratio', 'Conserver', 0.5, { min: 0.05, max: 1, step: 0.05 })],
    build: (v) => `decimate(${n(v.ratio)})`,
  },
  inset: {
    label: 'Incrustation', icon: '⊡', addable: true, category: 'shape',
    params: [
      choice('faces', 'Faces', 'top', ['top', 'bottom', 'front', 'back', 'left', 'right', 'sides', 'all']),
      num('amt', 'Profondeur', 3, { argIndex: 1 }), num('depth', 'Enfoncement', 0, { named: true }),
    ],
    build: (v) => `inset(${v.faces}, ${n(v.amt)}, depth=${n(v.depth)})`,
  },
  extrude: {
    label: 'Extruder une face', icon: '⬆', addable: true, category: 'shape',
    params: [
      choice('faces', 'Faces', 'top', ['top', 'bottom', 'front', 'back', 'left', 'right', 'sides', 'all']),
      num('d', 'Distance', 10, { argIndex: 1 }),
    ],
    build: (v) => `extrude(${v.faces}, ${n(v.d)})`,
  },
  bisect: {
    label: 'Trancher (plan)', icon: '✂', addable: true, category: 'shape',
    params: [
      num('nx', 'Normale X', 0, { named: 'normal', vec3: 0 }),
      num('ny', 'Normale Y', 0, { named: 'normal', vec3: 1 }),
      num('nz', 'Normale Z', 1, { named: 'normal', vec3: 2 }),
      num('offset', 'Décalage', 5, { named: true }),
    ],
    build: (v) => `bisect(normal=(${n(v.nx)}, ${n(v.ny)}, ${n(v.nz)}), offset=${n(v.offset)})`,
  },
};

// ---------------------------------------------------------------------------
// Répétition
// ---------------------------------------------------------------------------

const REPEAT = {
  array: {
    label: 'Répéter (linéaire)', icon: '⁝', addable: true, category: 'repeat',
    params: [
      int('n', 'Nombre', 3, { min: 2, max: 64 }),
      num('stepx', 'Pas X', 100, { vec3: 0 }),
      num('stepy', 'Pas Y', 0, { vec3: 1 }),
      num('stepz', 'Pas Z', 0, { vec3: 2 }),
    ],
    build: (v) => `array(${v.n}, (${n(v.stepx)}, ${n(v.stepy)}, ${n(v.stepz)}))`,
  },
  radial: {
    label: 'Répéter (circulaire)', icon: '✳', addable: true, category: 'repeat',
    params: [
      int('n', 'Nombre', 6, { min: 2, max: 64 }),
      num('r', 'Rayon', 80, { named: true }),
      choice('axis', 'Axe', 'z', ['z', 'x', 'y']),
    ],
    build: (v) => `radial(${v.n}, r=${n(v.r)})`,
  },
};

// ---------------------------------------------------------------------------
// Déformations
// ---------------------------------------------------------------------------

const DEFORM = {
  deform_twist: {
    label: 'Torsion', icon: '∿', addable: true, category: 'deform', call: 'deform',
    params: [
      choice('axis', 'Axe', 'z', ['x', 'y', 'z'], { named: true }),
      num('angle', 'Angle (°)', 45, { named: true }),
    ],
    build: (v) => `deform("twist", axis=${v.axis}, angle=${n(v.angle)})`,
  },
  deform_taper: {
    label: 'Effilement', icon: '△', addable: true, category: 'deform', call: 'deform',
    params: [
      choice('axis', 'Axe', 'z', ['x', 'y', 'z'], { named: true }),
      num('factor', 'Facteur', 0.5, { named: true }),
    ],
    build: (v) => `deform("taper", axis=${v.axis}, factor=${n(v.factor)})`,
  },
  deform_bend: {
    label: 'Courbure', icon: '◡', addable: true, category: 'deform', call: 'deform',
    params: [
      choice('axis', 'Axe', 'x', ['x', 'y', 'z'], { named: true }),
      num('angle', 'Angle (°)', 30, { named: true }),
    ],
    build: (v) => `deform("bend", axis=${v.axis}, angle=${n(v.angle)})`,
  },
};

// ---------------------------------------------------------------------------
// Combinaisons booléennes (nécessitent une autre pièce)
// ---------------------------------------------------------------------------

const BOOLEANS = {
  cut: {
    label: 'Découper avec', icon: '−', addable: true, category: 'combine', needsRef: true,
    // La cible est affichée (sous forme de texte) pour qu'on sache avec quoi
    // la pièce est découpée, même sans lire le code.
    params: [{ key: 'target', label: 'Avec', kind: 'ref', argIndex: 0 }],
    build: (v, ref) => `cut(${ref})`,
  },
  add: {
    label: 'Fusionner avec', icon: '+', addable: true, category: 'combine', needsRef: true,
    params: [{ key: 'target', label: 'Avec', kind: 'ref', argIndex: 0 }],
    build: (v, ref) => `add(${ref})`,
  },
  intersect: {
    label: 'Intersection avec', icon: '∩', addable: true, category: 'combine', needsRef: true,
    params: [{ key: 'target', label: 'Avec', kind: 'ref', argIndex: 0 }],
    build: (v, ref) => `intersect(${ref})`,
  },
};

// ---------------------------------------------------------------------------
// Matériau
// ---------------------------------------------------------------------------

const MATERIAL = {
  mat: {
    label: 'Matériau', icon: '◑', addable: true, category: 'material',
    params: [
      num('metallic', 'Métallicité', 0.2, { named: true, min: 0, max: 1, step: 0.01 }),
      num('roughness', 'Rugosité', 0.5, { named: true, min: 0, max: 1, step: 0.01 }),
      num('alpha', 'Opacité', 1, { named: true, min: 0, max: 1, step: 0.01 }),
      num('transmission', 'Transparence', 0, { named: true, min: 0, max: 1, step: 0.01 }),
      num('ior', 'Indice (IOR)', 1.5, { named: true, min: 1, max: 2.5, step: 0.01 }),
      num('emissive_strength', 'Émission', 0, { named: true, min: 0, max: 10, step: 0.1 }),
    ],
    build: () => 'mat("m", color=(0.8, 0.8, 0.8), roughness=0.5)',
  },
};

// ---------------------------------------------------------------------------
// Maillage importé (GLB / OBJ / STL) et retopologie
// ---------------------------------------------------------------------------

const MESH = {
  load: {
    label: 'Maillage importé', icon: '⬢', category: 'mesh',
    params: [{ key: 'file', label: 'Fichier', kind: 'ref', argIndex: 0 }],
    build: (v) => `load("${v.file}")`,
  },
  remesh: {
    label: 'Reconstruire (remesh)', icon: '▦', addable: true, category: 'shape',
    params: [num('voxel_size', 'Taille voxel', 0, { named: true, min: 0 })],
    build: (v) => `remesh(voxel_size=${n(v.voxel_size)})`,
  },
};

// ---------------------------------------------------------------------------
// Assemblage
// ---------------------------------------------------------------------------

export const OPS = {
  ...PRIMITIVES, ...TRANSFORMS, ...SHAPE, ...REPEAT, ...DEFORM, ...BOOLEANS, ...MATERIAL, ...MESH,
};

/** Opérations proposées dans « + Ajouter un réglage », par catégorie. */
export const PALETTE = [
  { id: 'transform', label: 'Transformer', icon: '✥', ops: ['mirror', 'align'] },
  { id: 'shape', label: 'Former', icon: '◺', ops: ['bevel', 'shell', 'solidify', 'subsurf', 'smooth', 'flat', 'inset', 'extrude', 'decimate', 'remesh', 'bisect'] },
  { id: 'repeat', label: 'Répéter', icon: '✳', ops: ['array', 'radial'] },
  { id: 'deform', label: 'Déformer', icon: '∿', ops: ['deform_twist', 'deform_taper', 'deform_bend'] },
  { id: 'combine', label: 'Combiner', icon: '∩', ops: ['cut', 'add', 'intersect'] },
  { id: 'material', label: 'Matériau', icon: '◑', ops: ['mat'] },
];

/** Primitives proposées à la création. */
export const CREATABLE = Object.entries(PRIMITIVES)
  .filter(([, op]) => op.creatable)
  .map(([name, op]) => ({ name, ...op }));

/** Nom affichable d'une opération. */
export function opLabel(name) {
  return OPS[name]?.label || name;
}

/** Nombre sérialisé dans le code : entier si entier, sinon 3 décimales max. */
export function n(v) {
  const x = Number(v);
  if (!Number.isFinite(x)) return '0';
  if (Number.isInteger(x)) return String(x);
  return String(Math.round(x * 1000) / 1000);
}

/** Construit l'argument textuel d'un paramètre pour un appel existant. */
export function paramToCode(param, value) {
  if (param.kind === 'choice' || param.kind === 'text') {
    return param.kind === 'text' ? `"${String(value).replace(/"/g, '\\"')}"` : String(value);
  }
  return n(value);
}

/** Valeurs par défaut d'une opération. */
export function defaultsFor(op) {
  const out = {};
  for (const p of op.params || []) {
    if (p.kind === 'points') out[p.key] = p.def || [[-50, -50], [50, -50], [50, 50], [-50, 50]];
    else out[p.key] = p.def;
  }
  return out;
}
