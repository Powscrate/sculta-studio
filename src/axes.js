/**
 * Sculta Studio — Correspondance des repères ET DES UNITÉS
 *
 * Trois choses différentes cohabitent dans l'application :
 *
 *   • le CODE Sculta      : nombres dans l'unité du modèle (mm/cm/m…), Z vers le haut
 *   • la SCÈNE Three.js   : mètres, Y vers le haut
 *   • le GLB exporté      : toujours des mètres (la spec glTF l'impose)
 *
 * Le piège qui a fait « sauter » les objets au relâchement : le code n'est PAS
 * forcément en millimètres. Un modèle sans `units("mm")` est lu dans l'unité
 * choisie dans la barre d'outils (cm par défaut). Écrire `move(634.6)` y
 * déplace donc de 634,6 cm, pas de 634,6 mm — dix fois plus loin.
 *
 * Toutes les conversions passent donc par ce module, et toutes acceptent
 * l'unité du modèle. Une seule échelle, jamais deux.
 *
 * Le passage des repères est une rotation de −90° autour de X :
 *
 *   X_three =  X_sculta * k
 *   Y_three =  Z_sculta * k
 *   Z_three = −Y_sculta * k
 *
 * où `k` = nombre de mètres par unité du modèle (mm → 0.001, cm → 0.01, m → 1).
 */

import * as THREE from 'three';

/** Combien de mètres vaut une unité du modèle. */
export const METERS_PER_UNIT = {
  m: 1,
  cm: 0.01,
  mm: 0.001,
  um: 0.000001,
  in: 0.0254,
  ft: 0.3048,
};

/** Grandeur lisible d'une unité de modèle, pour le texte (« mm » → mm). */
const UNIT_HEIGHT_MM = { m: 1000, cm: 10, mm: 1, um: 0.001, in: 25.4, ft: 304.8 };

/** Nombre de mètres par unité. Inconnue → mètres (comportement du moteur). */
export function metersPerUnit(unit) {
  return METERS_PER_UNIT[String(unit || '').toLowerCase()] ?? 1;
}

/** Inverse : combien d'unités du modèle pour un mètre. */
export function unitsPerMeter(unit) {
  return 1 / metersPerUnit(unit);
}

/** Combien de millimètres vaut une unité du modèle (mm → 1, cm → 10). */
export function mmPerUnit(unit) {
  return UNIT_HEIGHT_MM[String(unit || '').toLowerCase()] ?? 1000;
}

/**
 * Unité déclarée en tête du code (`units("cm")`), sinon `fallback`.
 * Le code est la source de vérité : c'est lui que le moteur lit.
 */
export function unitFromCode(code, fallback = 'm') {
  const m = /^\s*units\s*\(\s*["']([a-zA-Zµ]+)["']\s*\)/m.exec(String(code || ''));
  const u = m?.[1]?.toLowerCase();
  return u && METERS_PER_UNIT[u] ? u : fallback;
}

/** Point Sculta (unités du modèle) → point Three (m). */
export function scultaToThree(v, unit = 'm') {
  const k = metersPerUnit(unit);
  return new THREE.Vector3(v[0] * k, v[2] * k, -v[1] * k);
}

/** Point Three (m) → point Sculta (unités du modèle). */
export function threeToSculta(v, unit = 'm') {
  const k = unitsPerMeter(unit);
  return [v.x * k, -v.z * k, v.y * k];
}

/** Directions unitaires des trois axes, exprimées dans chaque repère. */
export const AXIS_SCULTA = {
  x: [1, 0, 0],
  y: [0, 1, 0],
  z: [0, 0, 1],
};

export const AXIS_THREE = {
  x: new THREE.Vector3(1, 0, 0),
  y: new THREE.Vector3(0, 0, -1),
  z: new THREE.Vector3(0, 1, 0),
};

/** Libellés lisibles des axes, pour l'interface. */
export const AXIS_LABEL = { x: 'X', y: 'Y', z: 'Z' };

/** Couleurs conventionnelles des axes (identiques à Blender). */
export const AXIS_COLOR = { x: '#f0605d', y: '#5ddc7a', z: '#5b9cff' };
