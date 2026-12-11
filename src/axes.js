/**
 * Sculta Studio — Correspondance des repères
 *
 * Deux repères cohabitent dans l'application :
 *
 *   • Sculta / le code : millimètres, Z vers le haut
 *   • Three.js / le GLB : mètres, Y vers le haut
 *
 * Le passage de l'un à l'autre est une simple rotation de −90° autour de X :
 *
 *   X_three =  X_sculta / 1000
 *   Y_three =  Z_sculta / 1000
 *   Z_three = −Y_sculta / 1000
 *
 * Confondre les deux est la source des bugs les plus vicieux : une poignée
 * « Y » qui déplace selon Z, un pivot de rotation envoyé au mauvais endroit,
 * un objet qui part à des kilomètres. Tout passe donc par ce module.
 */

import * as THREE from 'three';

/** Point Sculta (mm) → point Three (m). */
export function scultaToThree(v) {
  return new THREE.Vector3(v[0] / 1000, v[2] / 1000, -v[1] / 1000);
}

/** Point Three (m) → point Sculta (mm). */
export function threeToSculta(v) {
  return [v.x * 1000, -v.z * 1000, v.y * 1000];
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
