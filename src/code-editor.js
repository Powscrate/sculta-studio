/**
 * Sculta Studio — Confort d'écriture du code Sculta-Pipe
 *
 * Le textarea reste la SEULE source de vérité (sélection, presse-papiers,
 * annuler natif). On l'habille :
 *
 *   • gouttière de numéros de ligne (+ la ligne d'erreur en rouge) ;
 *   • coloration syntaxique par une couche <pre> derrière le texte devenu
 *     transparent (mêmes polices, marges et tabulations → alignement exact) ;
 *   • indentation automatique : Entrée après `|` ou une parenthèse ouverte
 *     décale de 2 espaces, Tab indente, Maj+Tab désindente, Échap libère le
 *     clavier (Tab sort alors du champ comme d'habitude) ;
 *   • ligne d'erreur du moteur (`line N: …`) surlignée et amenée à l'écran.
 *
 * Tout le reste (Ctrl+Z du navigateur, IME, sélection souris) continue de
 * fonctionner : on ne réécrit jamais le texte sans passer par
 * `setRangeText`, qui préserve la pile d'annulation native.
 */

const INDENT = '  ';

const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

/**
 * Coloration d'une ligne de Sculta-Pipe en HTML échappé.
 * Ordre : commentaire, chaîne, nombre, argument nommé, appel, mot-clé,
 * variable en tête de ligne, pipe.
 */
function highlightLine(line) {
  // Un commentaire `#` commence hors chaîne : on découpe d'abord le code à
  // colorer et le commentaire éventuel (sans regex gourmande en rétro-liens).
  let code = line, comment = '';
  let inStr = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"' && line[i - 1] !== '\\') inStr = !inStr;
    if (c === '#' && !inStr) { code = line.slice(0, i); comment = line.slice(i); break; }
  }
  const parts = [];
  // Jeton(s) coloré(s) dans le code hors commentaire.
  const re = /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(\b\d+(?:\.\d+)?\b)|(\b[A-Za-z_]\w*(?=\s*\())|(\b(?:units|def|load|del|mirror|return|true|false)\b)|(\b[A-Za-z_]\w*(?=\s*=(?!=)))|(\|)/g;
  let last = 0, m;
  while ((m = re.exec(code))) {
    if (m.index > last) parts.push(esc(code.slice(last, m.index)));
    let cls = 'o';
    if (m[1]) cls = 's';
    else if (m[2]) cls = 'n';
    else if (m[3]) cls = 'f';
    else if (m[4]) cls = 'k';
    else if (m[5]) cls = 'v';
    else if (m[6]) cls = 'p';
    parts.push(`<span class="tk-${cls}">${esc(m[0])}</span>`);
    last = m.index + m[0].length;
  }
  if (last < code.length) parts.push(esc(code.slice(last)));
  if (comment) {
    // Une coloration de commentaire sans `#` interne : simple et sûre.
    parts.push(`<span class="tk-c">${esc(comment)}</span>`);
  }
  return parts.join('');
}

export function createCodeEditor(ctx) {
  const { textarea, gutter, highlight, wrap, onInput } = ctx;
  if (!textarea) return { sync() {}, syncScroll() {}, markErrorLine() {}, clearError() {} };

  let errorLine = 0;
  let raf = 0;

  /** Couleur + numéros + commentaire de la ligne d'erreur courante. */
  function sync() {
    raf = 0;
    const value = textarea.value;
    const lines = value.split('\n');
    if (gutter) {
      let html = '';
      for (let i = 0; i < lines.length; i++) {
        html += `<span class="ln${i + 1 === errorLine ? ' err' : ''}">${i + 1}</span>`;
      }
      gutter.innerHTML = html;
    }
    if (highlight) {
      let html = '';
      for (let i = 0; i < lines.length; i++) {
        const body = highlightLine(lines[i]) || ' ';
        html += (i + 1 === errorLine ? `<span class="hl-err">${body}</span>` : body) + '\n';
      }
      highlight.innerHTML = html;
      // Un peu de largeur en plus pour que le texte coloré ne soit jamais rogné
      // quand on roule horizontalement tout à droite.
      highlight.style.minWidth = `${Math.max(textarea.clientWidth, 0)}px`;
    }
    syncScroll();
  }

  /** Recale la couche colorée et la gouttière sur le défilement du textarea. */
  function syncScroll() {
    if (highlight) {
      highlight.scrollTop = textarea.scrollTop;
      highlight.scrollLeft = textarea.scrollLeft;
    }
    if (gutter) gutter.scrollTop = textarea.scrollTop;
  }

  function schedule() {
    if (raf) return;
    raf = requestAnimationFrame(sync);
  }

  /** Ligne (1-based) de départ de la sélection courante. */
  function caretLine() {
    return textarea.value.slice(0, textarea.selectionStart).split('\n').length;
  }

  /** Applique une édition via setRangeText (préserve Ctrl+Z natif). */
  function replaceRange(text, from, to) {
    if (textarea.setRangeText) textarea.setRangeText(text, from, to, 'end');
    else {
      textarea.value = textarea.value.slice(0, from) + text + textarea.value.slice(to);
      textarea.selectionStart = textarea.selectionEnd = from + text.length;
    }
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function indentSelection(outdent) {
    const v = textarea.value;
    const s = textarea.selectionStart, e = textarea.selectionEnd;
    const lineStart = v.lastIndexOf('\n', s - 1) + 1;
    const nl = v.indexOf('\n', e);
    const end = nl === -1 ? v.length : nl;
    const multiline = v.slice(s, e).includes('\n');

    if (!multiline) {
      if (outdent) {
        const lead = /^[ ]{1,2}/.exec(v.slice(lineStart))?.[0].length || 0;
        const cut = Math.min(lead, s - lineStart);
        if (!cut) return;
        replaceRange('', s - cut, s);
        textarea.setSelectionRange(s - cut, s - cut);
      } else {
        const pad = ' '.repeat(2 - ((s - lineStart) % 2));
        replaceRange(pad, s, e);
        textarea.setSelectionRange(s + pad.length, s + pad.length);
      }
      return;
    }

    // Bloc de lignes : delta par ligne, puis mapping des offsets de sélection.
    const lines = v.slice(lineStart, end).split('\n');
    const deltas = lines.map((ln) => (outdent ? -(/^[ ]{1,2}/.exec(ln)?.[0].length || 0) : INDENT.length));
    const out = lines.map((ln, i) => (outdent ? ln.slice(-deltas[i]) : INDENT + ln)).join('\n');
    const map = (off) => {
      let pos = 0, shift = 0, res = off;
      for (let i = 0; i < lines.length; i++) {
        const len = lines[i].length;
        if (off <= pos + len) {
          if (outdent) res = off + shift - Math.min(-deltas[i], Math.max(0, off - pos));
          else res = off + shift + (off > pos ? INDENT.length : 0);
          break;
        }
        shift += deltas[i];
        pos += len + 1;
        res = off + shift;
      }
      return Math.max(0, res);
    };
    const newA = lineStart + map(s - lineStart), newB = lineStart + map(e - lineStart);
    replaceRange(out, lineStart, end);
    textarea.setSelectionRange(Math.max(lineStart, Math.min(newA, newB)), Math.min(lineStart + out.length, Math.max(newA, newB)));
  }

  /** Entrée : conserve l'indentation et ajoute un cran après `|` ou `(`, `[`. */
  function handleEnter() {
    const v = textarea.value;
    const s = textarea.selectionStart;
    const lineStart = v.lastIndexOf('\n', s - 1) + 1;
    const line = v.slice(lineStart, s);
    const indent = /^[ ]*/.exec(line)[0];
    // Profondeur de parenthèses/crochets ouverts dans la ligne (hors chaîne).
    let depth = 0, inStr = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === '"' && line[i - 1] !== '\\') inStr = !inStr;
      if (inStr) continue;
      if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') depth--;
    }
    const trimmed = line.trimEnd();
    // On continue l'expression (après `|` ou dans des parenthèses) → un cran de plus.
    // Sinon, si la ligne était elle-même une continuation (`  | …`), on revient
    // au niveau de la pièce ; sinon on garde l'indentation de la ligne.
    const more = trimmed.endsWith('|') || depth > 0;
    const continuation = /^\s*\|/.test(line);
    const nextIndent = more ? indent + INDENT : (continuation ? indent.slice(0, -INDENT.length) : indent);
    replaceRange('\n' + nextIndent, s, textarea.selectionEnd);
  }

  textarea.addEventListener('keydown', (e) => {
    if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Tab') {
      e.preventDefault();
      indentSelection(e.shiftKey);
    } else if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleEnter();
    } else if (e.key === 'Escape') {
      // Libère Tab pour la navigation clavier quand on a fini d'écrire.
      textarea.blur();
    }
  });

  textarea.addEventListener('input', () => { onInput?.(); schedule(); });
  textarea.addEventListener('scroll', syncScroll, { passive: true });
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(schedule).observe(textarea);

  /** Surligne la ligne d'erreur (1-based) et l'amène à l'écran. */
  function markErrorLine(n) {
    errorLine = Number.isFinite(n) && n > 0 ? n : 0;
    sync();
    if (!errorLine) return;
    const lh = parseFloat(getComputedStyle(textarea).lineHeight) || 20.8;
    const top = (errorLine - 1) * lh;
    if (top < textarea.scrollTop || top + lh > textarea.scrollTop + textarea.clientHeight) {
      textarea.scrollTop = Math.max(0, top - textarea.clientHeight / 3);
      syncScroll();
    }
  }
  const clearError = () => { if (errorLine) { errorLine = 0; sync(); } };

  return { sync, schedule, syncScroll, markErrorLine, clearError };
}
