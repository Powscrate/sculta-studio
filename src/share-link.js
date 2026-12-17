/**
 * Sculta Studio — Lien partageable
 *
 * Le code du modèle tient dans l'URL (`#code=…`), encodé en base64url après
 * compression DEFLATE (CompressionStream, disponible dans tous les navigateurs
 * récents ; repli base64url simple sinon). Ouvrir le lien charge le modèle,
 * le code n'est jamais envoyé à un serveur : tout reste côté navigateur.
 *
 * Un modèle sans maillage importé tient en quelques centaines de caractères
 * une fois compressé ; au-delà de ~6000 caractères d'URL, on prévient que le
 * lien devient long (les e-mails/chat peuvent le couper).
 */

const HASH_KEY = 'code=';

function bytesToB64url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64urlToBytes(s) {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function deflate(bytes) {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    const cs = new CompressionStream('deflate');
    const writer = cs.writable.getWriter();
    writer.write(bytes);
    writer.close();
    const buf = await new Response(cs.readable).arrayBuffer();
    return new Uint8Array(buf);
  } catch (_) { return null; }
}
async function inflate(bytes) {
  if (typeof DecompressionStream === 'undefined') return null;
  try {
    const ds = new DecompressionStream('deflate');
    const writer = ds.writable.getWriter();
    writer.write(bytes);
    writer.close();
    const buf = await new Response(ds.readable).arrayBuffer();
    return new Uint8Array(buf);
  } catch (_) { return null; }
}

/** Code → ancre d'URL (`#code=…`). Préfixe `d.` si déflate, `p.` sinon. */
export async function encodeCode(code) {
  const raw = new TextEncoder().encode(code);
  const packed = await deflate(raw);
  if (packed && packed.length < raw.length) return `${HASH_KEY}d.${bytesToB64url(packed)}`;
  return `${HASH_KEY}p.${bytesToB64url(raw)}`;
}

/** Ancre d'URL → code (null si absent/invalide). */
export async function decodeCodeFromHash(hash = location.hash) {
  const h = String(hash || '').replace(/^#/, '');
  if (!h.startsWith(HASH_KEY)) return null;
  const payload = h.slice(HASH_KEY.length);
  try {
    const kind = payload.slice(0, 2);
    const bytes = b64urlToBytes(payload.slice(2));
    if (kind === 'd.') {
      const out = await inflate(bytes);
      return out ? new TextDecoder().decode(out) : null;
    }
    if (kind === 'p.') return new TextDecoder().decode(bytes);
    return null;
  } catch (_) { return null; }
}

/** Construit l'URL complète à partager pour le code courant. */
export async function buildShareUrl(code) {
  const hash = await encodeCode(code);
  return `${location.origin}${location.pathname}${location.search}${hash}`;
}

/** Efface l'ancre de partage sans recharger (après chargement). */
export function clearShareHash() {
  if (location.hash.startsWith('#' + HASH_KEY)) {
    history.replaceState(null, '', `${location.pathname}${location.search}`);
  }
}

/** Longueur d'URL à partir de laquelle on prévient l'utilisateur. */
export const SHARE_WARN_LEN = 6000;
