/**
 * Sculta Studio — Mathématiques du gizmo
 *
 * Les trois gestes de Blender, calculés exactement (aucune approximation en
 * pixels) :
 *
 *   • déplacer  : projection du rayon souris sur la DROITE de l'axe ;
 *   • tourner   : intersection du rayon souris avec le PLAN de rotation, puis
 *                 angle entre deux directions autour du pivot ;
 *   • redim.    : même intersection, puis rapport des distances au pivot.
 *
 * Ce fichier ne dépend que de trois fonctions (soustraction, produit scalaire,
 * produit vectoriel) passées en paramètre : il se teste donc hors navigateur,
 * ce qui est indispensable pour un gizmo — une erreur de repère se voit à
 * peine à l'œil mais fait « partir l'objet très loin ».
 */

/**
 * @param {object} args
 * @param {number[]} args.pivot      centre de l'objet (unités monde 3D)
 * @param {number[]} args.axisDir    direction unitaire de l'axe (monde)
 * @param {number[]} args.rayOrigin  origine du rayon caméra (monde)
 * @param {number[]} args.rayDir     direction du rayon (monde, normalisée)
 * @returns {number|null} paramètre t le long de l'axe (0 au pivot)
 */
export function axisParam({ pivot, axisDir, rayOrigin, rayDir }) {
  // Point le plus proche d'une DROITE (pivot + t·axis) et d'un RAYON
  // (origin + s·dir). Algorithme classique, robuste aux axes parallèles.
  const w0 = sub(rayOrigin, pivot);
  const a = dot(axisDir, axisDir);
  const b = dot(axisDir, rayDir);
  const c = dot(rayDir, rayDir);
  const d = dot(axisDir, w0);
  const e = dot(rayDir, w0);
  const denom = a * c - b * b;

  // Axe quasi parallèle au rayon : la projection perd tout sens (on ne sait
  // pas où l'utilisateur vise le long de l'axe). Le geste est ignoré plutôt
  // que de produire un déplacement absurde.
  if (Math.abs(denom) < 1e-9) return null;

  // Signe : on veut le paramètre du point de la DROITE. La formule donne
  // l'opposé selon la convention w0 = origin − pivot ; on l'inverse pour que
  // tirer vers +X donne bien +t.
  const t = (c * d - b * e) / denom;
  return Number.isFinite(t) ? t : null;
}

/**
 * Intersection du rayon avec le plan de rotation (pivot, normale).
 * @returns {number[]|null} point d'intersection en monde
 */
export function planeHit({ pivot, normal, rayOrigin, rayDir }) {
  const denom = dot(normal, rayDir);
  // Rayon parallèle au plan : soit aucune intersection, soit une infinité.
  if (Math.abs(denom) < 1e-9) return null;
  const t = dot(normal, sub(pivot, rayOrigin)) / denom;
  if (!Number.isFinite(t) || t < 0) return null;
  return [
    rayOrigin[0] + rayDir[0] * t,
    rayOrigin[1] + rayDir[1] * t,
    rayOrigin[2] + rayDir[2] * t,
  ];
}

/** Angle signé (radians) de v1 vers v2 autour de `normal`. */
export function signedAngle(v1, v2, normal) {
  const a = normalize(v1);
  const b = normalize(v2);
  const cross = [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const sin = dot(cross, normal);
  const cos = dot(a, b);
  return Math.atan2(sin, cos);
}

/** Rapport de distance au pivot entre deux points (pour l'échelle). */
export function scaleRatio(startPoint, currentPoint, pivot) {
  const d0 = length(sub(startPoint, pivot));
  const d1 = length(sub(currentPoint, pivot));
  if (d0 < 1e-9) return 1;
  return d1 / d0;
}

/** Arrondi d'un geste : au degré ou au dixième avec Alt, sinon fin. */
export function snapValue(value, { step = 0, fine = 1 } = {}) {
  if (step) return Math.round(value / step) * step;
  return Math.round(value * fine) / fine;
}

// --- primitives -------------------------------------------------------------

export function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
export function add(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
export function scale(a, k) { return [a[0] * k, a[1] * k, a[2] * k]; }
export function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
export function length(a) { return Math.hypot(a[0], a[1], a[2]); }
export function normalize(a) {
  const l = length(a);
  return l < 1e-12 ? [0, 0, 0] : [a[0] / l, a[1] / l, a[2] / l];
}
