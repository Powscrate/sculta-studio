/**
 * Sculta Studio — Contrôle de l'éclairage de la scène
 *
 * Le rendu a besoin de plus ou moins de lumière selon ce qu'on regarde : un
 * modèle sombre, un assemblage clair vu de dessus, une paroi qu'on inspecte à
 * contre-jour… L'éclairage était figé dans le code ; il devient réglable.
 *
 * Point important appris à la dure : les pièces exportées par Sculta sont
 * MÉTALLIQUES (`metalness = 1`). Or un métal n'a aucune réflexion diffuse —
 * une `AmbientLight` ou une `HemisphereLight`, même très forte, n'y change
 * strictement rien. Seuls les reflets comptent : leur DIRECTION (où se trouve
 * la source) et leur NETTETÉ (surface polie ou brossée).
 *
 * Les réglages proposés sont donc ceux qui agissent vraiment :
 *
 *   • Luminosité   — exposition du rendu, joue sur tout.
 *   • Direction    — où se trouve la lumière principale (rotation du reflet).
 *   • Hauteur      — à quelle hauteur elle se trouve.
 *   • Reflet       — netteté du reflet (rugosité) : miroir ⇄ satiné.
 *   • Appoint      — lumière diffuse ajoutée, qui éclaircit les faces sombres
 *                    même sur un métal (seule façon d'y arriver).
 *
 * L'état est mémorisé entre les sessions, comme la largeur des panneaux.
 */

import * as THREE from 'three';

const STORAGE_KEY = 'sculta.light.v2';

export const LIGHT_DEFAULTS = {
  exposure: 1.0,     // exposition du rendu
  azimuth: 40,       // direction de la lumière principale, degrés
  elevation: 45,     // hauteur de la lumière principale, degrés
  gloss: 1.0,        // 1 = rugosité du fichier (rendu d'origine)
  ambient: 0.0,      // appoint diffus AJOUTÉ (0 = aucun, 2 = très doux)
};

export const LIGHT_LIMITS = {
  exposure: { min: 0.4, max: 2.2, step: 0.05 },
  azimuth: { min: -180, max: 180, step: 1 },
  elevation: { min: 5, max: 85, step: 1 },
  gloss: { min: 0, max: 1, step: 0.05 },
  ambient: { min: 0, max: 2, step: 0.05 },
};

const clamp = (v, { min, max }) => Math.min(max, Math.max(min, v));

/**
 * @param {object} ctx
 * @param {() => THREE.WebGLRenderer|null} ctx.getRenderer
 * @param {() => THREE.Object3D|null} ctx.getMesh    modèle courant, pour régler ses matériaux
 * @param {(fn: (m: THREE.MeshStandardMaterial) => void) => void} ctx.forEachMaterial
 * @param {() => void} [ctx.onChange]
 * @param {(kind: 'ready'|'error', text: string) => void} [ctx.status]
 */
export function createLightRig(ctx) {
  const { getRenderer, getCamera, forEachMaterial, onChange, status } = ctx;

  let state = { ...LIGHT_DEFAULTS };
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    for (const key of Object.keys(LIGHT_DEFAULTS)) {
      if (saved && Number.isFinite(saved[key])) state[key] = clamp(saved[key], LIGHT_LIMITS[key]);
    }
  } catch (_) { /* stockage indisponible : valeurs par défaut */ }

  // Intensités de base = éclairage d'origine de l'application. Les réglages les
  // multiplient : au repos, l'image est exactement celle d'avant ce panneau.
  const BASE = { key: 1.25, fill: 0.35, ambient: 0.55, hemi: 0.75 };

  const ambient = new THREE.AmbientLight(0xffffff, BASE.ambient);
  const hemi = new THREE.HemisphereLight(0xdfe6ff, 0x30343f, BASE.hemi);
  const key = new THREE.DirectionalLight(0xffffff, BASE.key);
  const fill = new THREE.DirectionalLight(0xc8d4ff, BASE.fill);
  // Appoint frontal : le seul type de lumière qui éclaircit réellement une
  // surface métallique, puisqu'il produit un reflet vu de la caméra.
  const front = new THREE.DirectionalLight(0xffffff, 0);
  const sources = [ambient, hemi, key, fill, front];

  let attachedTo = null;

  /** Branche les lumières sur une scène (sans jamais les y accumuler). */
  function attach(scene) {
    if (!scene || attachedTo === scene) return;
    for (const light of sources) {
      scene.remove(light);
      scene.add(light);
    }
    attachedTo = scene;
    apply();
  }

  /** Position de la clé sur une sphère autour de l'origine. */
  function placeKey() {
    const az = (state.azimuth * Math.PI) / 180;
    const el = (state.elevation * Math.PI) / 180;
    const r = 10;
    key.position.set(
      r * Math.cos(el) * Math.cos(az),
      r * Math.sin(el),
      r * Math.cos(el) * Math.sin(az),
    );
    // Le contre-jour reste à l'opposé : l'objet garde du relief quelle que soit
    // l'orientation choisie.
    fill.position.set(-key.position.x, Math.max(1.5, key.position.y * 0.4), -key.position.z);
  }

  /**
   * Applique l'état aux lumières ET aux matériaux du modèle.
   *
   * La rugosité est le seul réglage qui change vraiment l'aspect d'un métal :
   * elle décide si le reflet est une tache nette (poli) ou une lueur large
   * (satiné, qui éclaire la face entière). On la module autour de celle du
   * fichier, sans l'écraser : `gloss = 1` redonne exactement le rendu d'origine.
   */
  function apply() {
    const renderer = getRenderer();
    if (renderer) renderer.toneMappingExposure = state.exposure;

    placeKey();

    // Appoint diffus. Sur un métal il ne change rien (pas de diffusion) : son
    // effet réel vient de `gloss`, appliqué plus bas. On le garde pour les
    // matériaux non métalliques (mat, textes, pièces importées).
    // À appoint = 0, ces valeurs sont EXACTEMENT celles d'avant le panneau.
    // L'appoint ne fait qu'ajouter de la lumière, il n'en retire jamais.
    ambient.intensity = BASE.ambient;
    hemi.intensity = BASE.hemi;
    key.intensity = BASE.key;
    fill.intensity = BASE.fill;
    // Appoint placé du côté de la CAMÉRA : son reflet tombe pile sur la face
    // qu'on regarde, donc il l'éclaircit — l'effet qu'on attend d'un appoint.
    const cam = getCamera?.();
    if (cam) {
      front.position.copy(cam.position);
      if (front.position.lengthSq() < 1e-6) front.position.set(0, 1, 1);
    } else {
      front.position.set(0, 2, 5);
    }
    front.intensity = state.ambient * 0.9;   // 0 au repos

    forEachMaterial?.((m) => {
      if (!m || m.type !== 'MeshStandardMaterial') return;
      // Rugosité de référence : celle du fichier, mémorisée au premier passage.
      if (m.userData.baseRoughness === undefined) m.userData.baseRoughness = m.roughness;
      const base = m.userData.baseRoughness;
      // `gloss` va de 0 (reflet large, satiné) à 1 (reflet net, poli). Les pièces
      // Sculta sortent très rugueuses (1.0) : sans ce réglage, la lumière ne
      // produit qu'un éclairage plat, sans aucun reflet à orienter.
      // gloss = 1 → EXACTEMENT la rugosité du fichier (rendu d'origine).
      // gloss = 0 → reflet affiné (plus poli), borné à 0.35 pour ne pas virer
      // au miroir : sans carte d'environnement, un miroir parfait est noir.
      const next = base - (base - 0.35) * (1 - state.gloss);
      if (Math.abs(next - m.roughness) > 1e-6) {
        // `roughness` est une valeur d'UNIFORME : elle se met à jour toute
        // seule. `needsUpdate` recompile le shader et, appelé à chaque pixel
        // de curseur, faisait disparaître la géométrie.
        m.roughness = next;
      }
    });

    onChange?.();
  }

  function set(patch, opts = {}) {
    let changed = false;
    for (const [k, value] of Object.entries(patch || {})) {
      if (!(k in LIGHT_DEFAULTS) || !Number.isFinite(value)) continue;
      const lim = LIGHT_LIMITS[k];
      const next = Math.round(clamp(value, lim) / lim.step) * lim.step;
      if (Math.abs(next - state[k]) > 1e-9) { state[k] = next; changed = true; }
    }
    if (!changed) return false;
    apply();
    if (opts.persist !== false) {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (_) {}
    }
    return true;
  }

  function reset() {
    state = { ...LIGHT_DEFAULTS };
    // On restaure d'abord chaque matériau à la rugosité DU FICHIER, puis on
    // oublie la référence : l'inverse prenait la valeur déjà modifiée comme
    // nouvelle origine, et « Studio » ne ramenait pas le rendu d'origine.
    forEachMaterial?.((m) => {
      if (!m || m.type !== 'MeshStandardMaterial') return;
      if (m.userData.baseRoughness !== undefined) m.roughness = m.userData.baseRoughness;
      m.userData.baseRoughness = undefined;
    });
    apply();
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (_) {}
    status?.('ready', 'Éclairage remis au réglage studio');
    return state;
  }

  return {
    attach,
    apply,
    set,
    reset,
    getState: () => ({ ...state }),
    limits: LIGHT_LIMITS,
    defaults: LIGHT_DEFAULTS,
  };
}
