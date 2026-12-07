import { plainText } from '../markup';
import type { CardType, Mask } from '../types';
import type { AnkiNotetype, AnkiPackage } from './apkg';
import { decodeEntities, htmlToMarkup, type HtmlContext } from './html';

/**
 * An Anki package as the app's decks and cards. Pure; images are only named here
 * (each media file gets an image id) and saved later, by the import.
 *
 * - Decks: the top of each Anki deck tree is a deck; its children are sub decks; deeper levels go
 *   into their level-two ancestor (the app has one level of sub decks).
 * - Cloze notes are one cloze card; Anki's image occlusion notes are occlusion cards.
 * - Two-template notes whose sides mirror each other (Basic and reversed) are one reversed card
 *   when both cards exist; {{type:Field}} templates are Type-in cards; every other Anki card is a
 *   basic card from its own template, rendered the way Anki would.
 * - Scheduling, tags and sounds don't come over.
 */

export const ANKI_CARD_MAX = 20000;
const TEXT_MAX = 20000;

export interface AnkiDeckOut {
  key: string;
  name: string;
  parentKey?: string;
}

export interface AnkiOcclusionOut {
  /** Media name of the picture. */
  image: string;
  masks: Omit<Mask, 'id'>[];
  mode: 'hide-one' | 'hide-all';
  /** Mask numbers are pixels, not fractions: divide by the picture's size once it's known. */
  pixels: boolean;
}

export interface AnkiCardOut {
  deckKey: string;
  type: CardType;
  front: string;
  back: string;
  occlusion?: AnkiOcclusionOut;
}

export interface AnkiImport {
  /** Top-level decks first, each followed by its sub decks. */
  decks: AnkiDeckOut[];
  cards: AnkiCardOut[];
  /** Media name to the image id cards use, for every picture the cards show. */
  images: Map<string, string>;
  skipped: {
    /** Sounds left out. */
    sounds: number;
    /** Pictures the cards point at that aren't in the package (or are on the web). */
    images: number;
    /** Cards with nothing on the front, or a note type that wasn't in the package. */
    empty: number;
    /** Over the app's 20,000 characters for a side. */
    tooLong: number;
    /** Past ANKI_CARD_MAX. */
    overLimit: number;
  };
  /** Anki decks below the second level, merged into their level-two deck. */
  mergedDecks: number;
}

/* Templates */

type Fields = Map<string, string>;

const isEmptyField = (v: string) => /^(?:\s|<br\s*\/?>|<\/?div[^>]*>|&nbsp;)*$/i.test(v);

function lookup(fields: Fields, name: string): string | undefined {
  return fields.get(name) ?? fields.get(name.toLowerCase());
}

function stripHtml(s: string): string {
  return decodeEntities(s.replace(/<[^>]*>/g, ''));
}

/** Anki's furigana syntax: " 漢字[かんじ]". */
const FURIGANA = / ?([^ >[\]]+?)\[([^\]]+?)\]/g;

interface RenderOptions {
  /** {{cloze:Field}}: the raw field (question side) or nothing (answer side). */
  cloze: 'keep' | 'drop';
}

function renderTemplate(template: string, fields: Fields, options: RenderOptions): string {
  let out = template;
  // Innermost sections first, so nested ones resolve from the inside out.
  const section = /\{\{([#^])\s*([^}]+?)\s*\}\}((?:(?!\{\{[#^])[\s\S])*?)\{\{\/\s*\2\s*\}\}/;
  for (let guard = 0; guard < 200 && section.test(out); guard++) {
    out = out.replace(section, (_, kind: string, name: string, body: string) => {
      const value = lookup(fields, name);
      const filled = value !== undefined && !isEmptyField(value);
      return (kind === '#') === filled ? body : '';
    });
  }
  return out.replace(/\{\{([^#^/{}][^{}]*?)\}\}/g, (_, ref: string) => {
    const parts = ref.split(':').map((p) => p.trim());
    const name = parts.pop() ?? '';
    const filters = parts.map((f) => f.toLowerCase());
    if (filters.some((f) => f === 'type' || f.startsWith('tts') || f === 'image-occlusion')) return '';
    if (!filters.length && ['frontside', 'tags', 'deck', 'subdeck', 'card', 'cardflag', 'type'].includes(name.toLowerCase())) return '';
    const value = lookup(fields, name);
    if (value === undefined) return '';
    if (filters.includes('cloze')) return options.cloze === 'keep' ? value : '';
    if (filters.includes('kana')) return value.replace(FURIGANA, '$2');
    if (filters.includes('kanji')) return value.replace(FURIGANA, '$1');
    if (filters.includes('furigana')) return value.replace(FURIGANA, '$1($2)');
    if (filters.includes('text')) return stripHtml(value);
    return value;
  });
}

const ANSWER_RULE = /<hr[^>]*\bid\s*=\s*["']?answer["']?[^>]*>/i;

/** The answer side without the question repeated above it. */
function answerOnly(afmt: string): string {
  const template = afmt.replace(/\{\{\s*FrontSide\s*\}\}/gi, '');
  const m = ANSWER_RULE.exec(template);
  return m ? template.slice(m.index + m[0].length) : template;
}

function fieldRefs(template: string): Set<string> {
  const refs = new Set<string>();
  for (const m of template.matchAll(/\{\{([^#^/{}][^{}]*?)\}\}/g)) {
    const name = m[1].split(':').pop()!.trim();
    if (name.toLowerCase() !== 'frontside') refs.add(name);
  }
  return refs;
}

/** Basic-and-reversed: each template asks what the other answers. */
function mirrored(nt: AnkiNotetype): boolean {
  if (nt.templates.length !== 2 || !nt.templates[0] || !nt.templates[1]) return false;
  const [a, b] = nt.templates;
  const qa = fieldRefs(a.qfmt);
  const qb = fieldRefs(b.qfmt);
  if (!qa.size || !qb.size || [...qa].some((f) => qb.has(f))) return false;
  const aa = fieldRefs(answerOnly(a.afmt));
  const ab = fieldRefs(answerOnly(b.afmt));
  return [...qb].every((f) => aa.has(f)) && [...qa].every((f) => ab.has(f));
}

/* Image occlusion */

const SHAPE = /\{\{c(\d+)::image-occlusion:(\w+):([^}]*)\}\}/g;

function occlusionOf(value: string): Pick<AnkiOcclusionOut, 'masks' | 'mode' | 'pixels'> | null {
  const masks: AnkiOcclusionOut['masks'] = [];
  let hideAll = false;
  for (const m of value.matchAll(SHAPE)) {
    const props = new Map<string, string>();
    for (const part of m[3].split(':')) {
      const at = part.indexOf('=');
      if (at > 0) props.set(part.slice(0, at).trim(), part.slice(at + 1).trim());
    }
    const num = (k: string) => Number.parseFloat(props.get(k) ?? '');
    if (props.get('oi') === '1') hideAll = true;
    let box: [number, number, number, number] | null = null;
    if (m[2] === 'rect') box = [num('left'), num('top'), num('width'), num('height')];
    else if (m[2] === 'ellipse') box = [num('left'), num('top'), num('rx') * 2, num('ry') * 2];
    else if (m[2] === 'polygon') {
      const points = (props.get('points') ?? '')
        .trim()
        .split(/\s+/)
        .map((p) => p.split(',').map(Number.parseFloat));
      const xs = points.map((p) => p[0]).filter(Number.isFinite);
      const ys = points.map((p) => p[1]).filter(Number.isFinite);
      if (xs.length && ys.length) box = [Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
    }
    if (box && box.every(Number.isFinite) && box[2] > 0 && box[3] > 0) masks.push({ x: box[0], y: box[1], w: box[2], h: box[3] });
  }
  if (!masks.length) return null;
  const pixels = masks.some((k) => k.x + k.w > 1.001 || k.y + k.h > 1.001);
  return { masks, mode: hideAll ? 'hide-all' : 'hide-one', pixels };
}

/* Decks */

function deckLayout(pkg: AnkiPackage, used: Set<string>) {
  const decks: AnkiDeckOut[] = [];
  const keyOf = new Map<string, string>();
  const known = new Set<string>();
  const merged = new Set<string>();
  const ensure = (key: string, name: string, parentKey?: string) => {
    if (known.has(key)) return;
    known.add(key);
    decks.push({ key, name, ...(parentKey && { parentKey }) });
  };
  for (const did of used) {
    const raw = pkg.decks.get(did) ?? ['Anki deck'];
    const path = raw.map((p) => p.trim()).filter(Boolean);
    if (!path.length) path.push('Anki deck');
    const root = path[0];
    ensure(root, root);
    if (path.length === 1) keyOf.set(did, root);
    else {
      const sub = `${root}\u001f${path[1]}`;
      ensure(sub, path[1], root);
      keyOf.set(did, sub);
      if (path.length > 2) merged.add(path.join('\u001f'));
    }
  }
  // Each top-level deck followed by its sub decks, both in name order.
  const byName = (a: AnkiDeckOut, b: AnkiDeckOut) => a.name.localeCompare(b.name, undefined, { numeric: true });
  const tops = decks.filter((d) => !d.parentKey).sort(byName);
  const ordered = tops.flatMap((t) => [t, ...decks.filter((d) => d.parentKey === t.key).sort(byName)]);
  return { decks: ordered, keyOf, merged: merged.size };
}

/* Conversion */

export function convertAnki(pkg: AnkiPackage, options: { newId: () => string; max?: number }): AnkiImport {
  const max = options.max ?? ANKI_CARD_MAX;
  const images = new Map<string, string>();
  const dropped = { sounds: 0, images: 0 };
  const skipped = { sounds: 0, images: 0, empty: 0, tooLong: 0, overLimit: 0 };

  /** The package's media name for an img src, which may be URI-encoded. */
  const mediaName = (src: string): string | null => {
    const candidates = [src.replace(/^\.\//, '')];
    try {
      candidates.push(decodeURIComponent(candidates[0]));
    } catch {
      // Not URI-encoded.
    }
    const name = candidates.find((c) => pkg.media.has(c));
    return name && !/\.(mp3|ogg|wav|m4a|aac|flac|opus|mp4|webm|mov)$/i.test(name) ? name : null;
  };
  const resolve = (src: string): string | null => {
    const name = mediaName(src);
    if (!name) return null;
    let id = images.get(name);
    if (!id) images.set(name, (id = options.newId()));
    return id;
  };
  const ctx: HtmlContext = { image: resolve, dropped };
  const md = (html: string) => htmlToMarkup(html, ctx);

  const cardsByNote = new Map<string, { did: string; ord: number }[]>();
  for (const card of pkg.cards) {
    const list = cardsByNote.get(card.nid);
    if (list) list.push(card);
    else cardsByNote.set(card.nid, [card]);
  }
  const used = new Set<string>();
  for (const list of cardsByNote.values()) {
    list.sort((a, b) => a.ord - b.ord);
    used.add(list[0].did);
    for (const c of list) used.add(c.did);
  }
  const layout = deckLayout(pkg, used);

  const out: (AnkiCardOut & { did: string })[] = [];
  const push = (did: string, card: AnkiCardOut | null) => {
    if (!card) return void skipped.empty++;
    if (card.front.length > TEXT_MAX || card.back.length > TEXT_MAX) return void skipped.tooLong++;
    if (card.type !== 'occlusion' && !card.front.trim()) return void skipped.empty++;
    if (card.type === 'typein' && !plainText(card.back).trim()) return void skipped.empty++;
    out.push({ ...card, did });
  };

  for (const note of pkg.notes) {
    const cards = cardsByNote.get(note.id);
    if (!cards?.length) continue;
    const nt = pkg.notetypes.get(note.mid);
    if (!nt) {
      skipped.empty += cards.length;
      continue;
    }
    const fields: Fields = new Map();
    nt.fields.forEach((name, i) => {
      if (name === undefined) return;
      fields.set(name, note.fields[i] ?? '');
      if (!fields.has(name.toLowerCase())) fields.set(name.toLowerCase(), note.fields[i] ?? '');
    });
    const deckKey = (did: string) => layout.keyOf.get(did)!;

    if (nt.cloze) {
      const card = clozeCard(nt, fields, md, (src) => (resolve(src) ? mediaName(src) : null));
      push(cards[0].did, card && { ...card, deckKey: deckKey(cards[0].did) });
      continue;
    }

    const ords = new Set(cards.map((c) => c.ord));
    if (mirrored(nt) && ords.has(0) && ords.has(1)) {
      const t = nt.templates[0];
      const front = md(renderTemplate(t.qfmt, fields, { cloze: 'drop' }));
      push(cards[0].did, {
        deckKey: deckKey(cards[0].did),
        type: 'reversed',
        front,
        back: withoutRepeat(front, md(renderTemplate(answerOnly(t.afmt), fields, { cloze: 'drop' }))),
      });
      continue;
    }

    for (const card of cards) {
      const t = nt.templates[card.ord];
      if (!t) {
        skipped.empty++;
        continue;
      }
      const typed = /\{\{type:(?:nc:)?([^}]+)\}\}/.exec(t.qfmt);
      const typedValue = typed ? lookup(fields, typed[1].trim()) : undefined;
      const front = md(renderTemplate(t.qfmt, fields, { cloze: 'drop' }));
      push(
        card.did,
        typedValue !== undefined
          ? { deckKey: deckKey(card.did), type: 'typein', front, back: md(typedValue) }
          : { deckKey: deckKey(card.did), type: 'basic', front, back: withoutRepeat(front, md(renderTemplate(answerOnly(t.afmt), fields, { cloze: 'drop' }))) },
      );
    }
  }

  skipped.sounds = dropped.sounds;
  skipped.images = dropped.images;
  if (out.length > max) skipped.overLimit = out.length - max;
  const kept = out.slice(0, max);

  // Pictures only cards that were kept show.
  const shown = new Set<string>();
  for (const c of kept) {
    for (const m of `${c.front}\n${c.back}`.matchAll(/\]\(img:([A-Za-z0-9_-]+)\)/g)) shown.add(m[1]);
    if (c.occlusion) shown.add(images.get(c.occlusion.image)!);
  }
  for (const [name, id] of images) if (!shown.has(id)) images.delete(name);

  const deckKeys = new Set(kept.map((c) => c.deckKey));
  const decks = layout.decks.filter((d) => deckKeys.has(d.key) || layout.decks.some((s) => s.parentKey === d.key && deckKeys.has(s.key)));
  return {
    decks,
    cards: kept.map(({ did: _, ...card }) => card),
    images,
    skipped,
    mergedDecks: layout.merged,
  };
}

/** `image` registers a picture and gives its media name. */
function clozeCard(nt: AnkiNotetype, fields: Fields, md: (html: string) => string, image: (src: string) => string | null): Omit<AnkiCardOut, 'deckKey'> | null {
  const t = nt.templates[0];
  if (!t) return null;
  const clozeRef = /\{\{(?:[^{}]*:)?cloze:([^}]+)\}\}/.exec(t.qfmt);
  const clozeValue = clozeRef ? (lookup(fields, clozeRef[1].trim()) ?? '') : '';

  if (clozeValue.includes('image-occlusion:')) {
    const occ = occlusionOf(clozeValue);
    const imageField = [...fields.entries()].find(([name, v]) => name.toLowerCase() === 'image' && /<img/i.test(v)) ?? [...fields.entries()].find(([, v]) => /<img/i.test(v));
    const src = imageField && /<img[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(imageField[1]);
    const name = src && occ ? image(decodeEntities(src[1] ?? src[2] ?? src[3] ?? '')) : null;
    if (!occ || !name) return null;
    const header = lookup(fields, 'Header') ?? '';
    const extra = [lookup(fields, 'Back Extra'), lookup(fields, 'Comments')].filter((v) => v && !isEmptyField(v)).join('<br>');
    return { type: 'occlusion', front: md(header), back: md(extra), occlusion: { image: name, ...occ } };
  }

  const front = md(renderTemplate(t.qfmt, fields, { cloze: 'keep' }));
  if (!/\{\{c\d+::/.test(front)) return null;
  const back = withoutRepeat(front, md(renderTemplate(answerOnly(t.afmt), fields, { cloze: 'drop' })));
  return { type: 'cloze', front, back };
}

/**
 * Some note types show the question again at the top of the answer without {{FrontSide}} or
 * <hr id=answer>. The app shows the front above the back already, so drop the lines they share.
 */
function withoutRepeat(front: string, back: string): string {
  const f = front.split('\n');
  const b = back.split('\n');
  let i = 0;
  while (i < f.length && i < b.length && f[i] === b[i]) i++;
  if (i >= b.length || !f.slice(0, i).join('').trim()) return back;
  return b.slice(i).join('\n').trim();
}
