/**
 * Sculta Studio — Thème (auto / clair / sombre)
 *
 * Le thème clair est déjà décrit par les media queries `prefers-color-scheme`
 * dans style.css. On ajoute un choix manuel : l'attribut `data-theme` sur
 * <html> force la palette (« light » ou « dark »), son absence suit le système.
 * La préférence est mémorisée dans localStorage. Le bouton ◐ de la barre
 * d'outils tourne sur les trois états, et l'événement `sculta:theme` permet à
 * la vue 3D de se repeindre (fond / grille).
 */

const KEY = 'sculta.theme.v1';
export const THEMES = ['auto', 'light', 'dark'];
const LABEL = { auto: 'Auto (système)', light: 'Clair', dark: 'Sombre' };
const ICON = { auto: '◐', light: '☀', dark: '☾' };

export function createTheme({ button, onChange } = {}) {
  let mode = 'auto';
  try {
    const saved = localStorage.getItem(KEY);
    if (THEMES.includes(saved)) mode = saved;
  } catch (_) {}

  function isDark() {
    if (mode === 'dark') return true;
    if (mode === 'light') return false;
    return typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)').matches : true;
  }

  function apply({ silent = false } = {}) {
    const root = document.documentElement;
    if (mode === 'auto') root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', mode);
    if (button) {
      button.textContent = ICON[mode];
      button.title = `Thème : ${LABEL[mode]} — cliquer pour changer`;
      button.setAttribute('aria-label', `Thème : ${LABEL[mode]}`);
    }
    try { localStorage.setItem(KEY, mode); } catch (_) {}
    if (silent) return;
    onChange?.({ mode, dark: isDark() });
    window.dispatchEvent(new CustomEvent('sculta:theme', { detail: { mode, dark: isDark() } }));
  }

  function set(next) {
    if (!THEMES.includes(next)) return;
    mode = next;
    apply();
  }
  function cycle() {
    mode = THEMES[(THEMES.indexOf(mode) + 1) % THEMES.length];
    apply();
    return mode;
  }

  button?.addEventListener('click', () => cycle());
  // En mode auto, suivre les changements du système sans recharger la page.
  try {
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      if (mode === 'auto') apply();
    });
  } catch (_) {}

  // Premier reflet : pose l'attribut et le bouton SANS rappeler onChange (au
  // démarrage, l'appelant n'a pas encore construit sa vue 3D).
  apply({ silent: true });
  return { get mode() { return mode; }, get label() { return LABEL[mode]; }, isDark, set, cycle, apply };
}
