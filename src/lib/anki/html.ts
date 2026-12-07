import { imageToken } from '../markup';

/**
 * Anki's HTML to the app's card markup. Pure (no DOM), so it runs in tests.
 * Keeps bold, italic, underline (tags or inline styles), line breaks, lists, images and MathJax;
 * drops scripts, styles, buttons and anything hidden with display:none.
 */

export interface HtmlContext {
  /** Image src (an Anki media name) to an image id, or null when the file isn't in the package. */
  image: (src: string) => string | null;
  /** Counts what was left out. */
  dropped: { sounds: number; images: number };
}

const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ',
  ndash: '–', mdash: '—', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»',
  bull: '•', middot: '·', times: '×', divide: '÷', deg: '°', plusmn: '±', micro: 'µ', minus: '−', prime: '′',
  le: '≤', ge: '≥', ne: '≠', asymp: '≈', infin: '∞', larr: '←', rarr: '→', uarr: '↑', darr: '↓', harr: '↔',
  rArr: '⇒', lArr: '⇐', hArr: '⇔', copy: '©', reg: '®', trade: '™', euro: '€', pound: '£', yen: '¥', cent: '¢',
  sect: '§', para: '¶', frac12: '½', frac14: '¼', frac34: '¾', sup2: '²', sup3: '³', iexcl: '¡', iquest: '¿',
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', iota: 'ι',
  kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', omicron: 'ο', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ',
  upsilon: 'υ', phi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω', Alpha: 'Α', Beta: 'Β', Gamma: 'Γ', Delta: 'Δ',
  Theta: 'Θ', Lambda: 'Λ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (whole, name: string) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED[name] ?? NAMED[name.toLowerCase()] ?? whole;
  });
}

const VOID = new Set(['br', 'img', 'hr', 'input', 'meta', 'link', 'source', 'wbr', 'col', 'area', 'base', 'embed', 'param', 'track']);
const SKIP = new Set(['script', 'style', 'button', 'canvas', 'select', 'textarea', 'svg', 'object', 'iframe', 'audio', 'video', 'noscript', 'template', 'head', 'title', 'rp']);
const BLOCK = new Set([
  'div', 'p', 'ul', 'ol', 'table', 'tr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'section', 'article', 'header',
  'footer', 'pre', 'dl', 'dt', 'dd', 'figure', 'figcaption', 'center', 'details', 'summary', 'main', 'aside', 'nav', 'thead', 'tbody', 'tfoot',
]);

const TOKEN = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|[^<]+|</g;

const ATTR: Record<string, RegExp> = {};

function attr(attrs: string, name: string): string | undefined {
  if (!attrs.includes('=')) return undefined;
  ATTR[name] ??= new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const m = ATTR[name].exec(attrs);
  return m ? decodeEntities(m[1] ?? m[2] ?? m[3] ?? '') : undefined;
}

function hidden(attrs: string): boolean {
  if (!attrs.trim()) return false;
  const style = attr(attrs, 'style') ?? '';
  return /display\s*:\s*none/i.test(style) || /(?:^|\s)hidden(?:\s|=|\/|$)/i.test(attrs);
}

function markersFor(tag: string, attrs: string): string[] {
  const out: string[] = [];
  const style = attrs.trim() ? (attr(attrs, 'style') ?? '').toLowerCase() : '';
  if (tag === 'b' || tag === 'strong' || /font-weight\s*:\s*(bold|bolder|[6-9]00)/.test(style)) out.push('**');
  if (tag === 'i' || tag === 'em' || /font-style\s*:\s*italic/.test(style)) out.push('*');
  if (tag === 'u' || tag === 'ins' || /text-decoration(-line)?\s*:[^;]*underline/.test(style)) out.push('__');
  if (tag === 'mark') out.push('==');
  return out;
}

interface Open {
  tag: string;
  hidden: boolean;
  /** Every style marker this element turned on, emitted or not (nested same styles emit once). */
  counted: string[];
  /** Index in `out` of each opening marker it emitted, and the marker. */
  markers: { at: number; marker: string }[];
  block: boolean;
  close?: string;
}

const escapeDollars = (s: string) => s.replace(/(?<!\\)\$/g, '\\$');

export function htmlToMarkup(html: string, ctx: HtmlContext): string {
  const out: string[] = [];
  const stack: Open[] = [];
  const active = new Map<string, number>();
  let hiddenDepth = 0;
  let preDepth = 0;
  const atLineStart = () => {
    for (let i = out.length - 1; i >= 0; i--) {
      // Spaces between tags (as in "<tr> <td>") don't count.
      const piece = out[i].replace(/ +$/, '');
      if (!piece) continue;
      return piece.endsWith('\n');
    }
    return true;
  };

  const close = (entry: Open) => {
    if (entry.hidden) {
      hiddenDepth--;
      return;
    }
    for (const marker of entry.counted) active.set(marker, (active.get(marker) ?? 1) - 1);
    for (let i = entry.markers.length - 1; i >= 0; i--) {
      const { at, marker } = entry.markers[i];
      // Nothing (or only spaces) inside: drop the pair instead of leaving "****".
      if (!out.slice(at + 1).join('').trim()) out[at] = '';
      else out.push(marker);
    }
    if (entry.close) out.push(entry.close);
    if (entry.tag === 'pre') preDepth--;
    if (entry.block) out.push('\n');
  };

  for (const m of html.matchAll(TOKEN)) {
    const [whole, slash, rawTag, attrs = ''] = m;
    if (whole.startsWith('<!--')) continue;
    if (!rawTag) {
      if (hiddenDepth) continue;
      // Code in <pre> keeps its lines and indents; no-break spaces stop tidy() from squeezing them.
      const text = preDepth
        ? decodeEntities(whole.replace(/\r\n?/g, '\n')).replace(/\t/g, '    ').replace(/ /g, ' ')
        : decodeEntities(whole.replace(/[ \t\r\n\f]+/g, ' ')).replace(/ /g, ' ');
      out.push(escapeDollars(text));
      continue;
    }
    const tag = rawTag.toLowerCase();
    if (slash) {
      let i = stack.length - 1;
      while (i >= 0 && stack[i].tag !== tag) i--;
      if (i < 0) continue;
      while (stack.length > i) close(stack.pop()!);
      continue;
    }
    if (VOID.has(tag)) {
      if (hiddenDepth) continue;
      if (tag === 'br' || tag === 'hr') out.push('\n');
      else if (tag === 'img') {
        const src = attr(attrs, 'src');
        const id = src ? ctx.image(src) : null;
        if (id) out.push(imageToken(id, attr(attrs, 'alt') ?? ''));
        else if (src !== undefined && src !== '' && !src.startsWith('_')) ctx.dropped.images++;
      }
      continue;
    }
    const selfClosing = /\/\s*$/.test(attrs);
    if (hiddenDepth || SKIP.has(tag) || hidden(attrs)) {
      if (selfClosing) continue;
      stack.push({ tag, hidden: true, counted: [], markers: [], block: false });
      hiddenDepth++;
      continue;
    }
    if (selfClosing) continue;
    const entry: Open = { tag, hidden: false, counted: [], markers: [], block: BLOCK.has(tag) || tag === 'li' };
    if (entry.block && !atLineStart()) out.push('\n');
    if (tag === 'li') out.push('• ');
    if (tag === 'pre') preDepth++;
    if ((tag === 'td' || tag === 'th') && !atLineStart()) out.push(' | ');
    if (tag === 'rt') {
      out.push('(');
      entry.close = ')';
    }
    for (const marker of markersFor(tag, attrs)) {
      const count = active.get(marker) ?? 0;
      active.set(marker, count + 1);
      entry.counted.push(marker);
      // Already inside the same style: no second marker.
      if (count) continue;
      entry.markers.push({ at: out.length, marker });
      out.push(marker);
    }
    stack.push(entry);
  }
  while (stack.length) close(stack.pop()!);

  let text = out.join('');
  text = text.replace(/\[sound:[^\]]*\]/g, () => {
    ctx.dropped.sounds++;
    return '';
  });
  return tidy(fromAnkiMath(text));
}

/** MathJax and Anki's LaTeX tags become the app's $...$ math. */
function fromAnkiMath(s: string): string {
  // Every pattern below starts with a backslash or a bracket.
  if (!s.includes('\\') && !s.includes('[')) return s;
  const math = (body: string) => body.replace(/\\\$/g, '$').trim();
  return s
    .replace(/\\\[([\s\S]+?)\\\]/g, (_, m: string) => `$$${math(m)}$$`)
    .replace(/\\\(([\s\S]+?)\\\)/g, (_, m: string) => `$${math(m)}$`)
    // Dollars were escaped already, so Anki's [$] tags read [\$] here.
    .replace(/\[\\\$\\\$\]([\s\S]+?)\[\/\\\$\\\$\]/g, (_, m: string) => `$$${math(m)}$$`)
    .replace(/\[\\\$\]([\s\S]+?)\[\/\\\$\]/g, (_, m: string) => `$${math(m)}$`)
    .replace(/\[latex\]([\s\S]+?)\[\/latex\]/gi, (_, m: string) => `$$${math(m)}$$`);
}

function tidy(s: string): string {
  return s
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
