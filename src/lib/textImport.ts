/**
 * Reading cards from plain text: CSV, TSV, Anki's "Notes in Plain Text" exports and Quizlet's
 * export text with any separators. Pure, no DOM.
 */

export type TermSep = 'tab' | 'comma' | 'semicolon' | { custom: string };
export type CardSep = 'newline' | 'semicolon' | 'blankline' | { custom: string };

export interface TextOptions {
  termSep: TermSep;
  cardSep: CardSep;
}

export interface ParsedRow {
  /** 1-based line in the text where the card starts. */
  line: number;
  front: string;
  back: string;
  type: 'basic' | 'cloze';
}

export type UnreadableReason = 'empty-front' | 'empty-back' | 'too-long' | 'too-many';

export interface AnkiInfo {
  html: boolean;
  deckName?: string;
  /** Images and sounds removed from the text. */
  mediaDropped: number;
}

export interface TextParse {
  rows: ParsedRow[];
  unreadable: { line: number; reason: UnreadableReason }[];
  /** Columns past the second (after dropping Anki's guid, notetype, deck and tags columns). */
  extraColumns: number;
  /** Set for Anki exports (headers present, or Anki HTML found in the fields). */
  anki: AnkiInfo | null;
}

export const FIELD_MAX = 20000;
export const ROW_MAX = 10000;
export const TEXT_MAX_BYTES = 10 * 1024 * 1024;

const HEADER = /^#([a-z ]+):(.*)$/;
const HTML_HINT = /<(br|div|p|b|i|u|strong|em|span)\b[^>]*>/i;
const CLOZE_HINT = /\{\{c\d+::/;

interface Headers {
  count: number;
  separator?: string;
  html?: boolean;
  /** 0-based indexes of the guid, notetype and tags columns. */
  dropped: Set<number>;
  deckColumn?: number;
}

const NAMED_SEPARATORS: Record<string, string> = {
  tab: '\t',
  comma: ',',
  semicolon: ';',
  space: ' ',
  pipe: '|',
  colon: ':',
};

function clean(text: string): string {
  return text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
}

function readHeaders(lines: string[]): Headers | null {
  const headers: Headers = { count: 0, dropped: new Set() };
  for (const line of lines) {
    const m = HEADER.exec(line);
    if (!m) break;
    headers.count++;
    const key = m[1].trim();
    const value = m[2].trim();
    const column = Number.parseInt(value, 10) - 1;
    if (key === 'separator') headers.separator = NAMED_SEPARATORS[value.toLowerCase()] ?? (value.length === 1 ? value : undefined);
    else if (key === 'html') headers.html = value.toLowerCase() === 'true';
    else if (key === 'deck column' && column >= 0) {
      headers.deckColumn = column;
      headers.dropped.add(column);
    } else if ((key === 'tags column' || key === 'guid column' || key === 'notetype column') && column >= 0) headers.dropped.add(column);
  }
  return headers.count ? headers : null;
}

const termChar = (sep: TermSep): string =>
  sep === 'tab' ? '\t' : sep === 'comma' ? ',' : sep === 'semicolon' ? ';' : sep.custom;

function termSepFor(char: string): TermSep {
  return char === '\t' ? 'tab' : char === ',' ? 'comma' : char === ';' ? 'semicolon' : { custom: char };
}

/** Separators to start the preview with. */
export function detectOptions(text: string, fileName?: string): TextOptions {
  const cleaned = clean(text);
  const headers = readHeaders(cleaned.split('\n'));
  if (headers) return { termSep: termSepFor(headers.separator ?? '\t'), cardSep: 'newline' };
  if (cleaned.includes('\t')) return { termSep: 'tab', cardSep: 'newline' };
  if (fileName && /\.csv$/i.test(fileName)) return { termSep: 'comma', cardSep: 'newline' };
  return { termSep: 'tab', cardSep: 'newline' };
}

interface RawRecord {
  line: number;
  fields: string[];
}

const lineAt = (text: string, offset: number, base: number) => {
  let line = base;
  for (let i = 0; i < offset; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
};

/** RFC 4180 style: a field starting with " runs to the closing ", "" is a quote, and it may hold separators and newlines. */
function readQuoted(body: string, sep: string, firstLine: number): RawRecord[] {
  const records: RawRecord[] = [];
  let line = firstLine;
  let i = 0;
  while (i <= body.length) {
    const startLine = line;
    const fields: string[] = [];
    let field = '';
    let blank = true;
    for (;;) {
      if (body[i] === '"' && field === '') {
        blank = false;
        i++;
        for (; i < body.length; i++) {
          if (body[i] === '"') {
            if (body[i + 1] === '"') {
              field += '"';
              i++;
            } else {
              i++;
              break;
            }
          } else {
            if (body[i] === '\n') line++;
            field += body[i];
          }
        }
        // Text after the closing quote is kept, as spreadsheet apps do.
        while (i < body.length && body[i] !== sep && body[i] !== '\n') field += body[i++];
      } else {
        while (i < body.length && body[i] !== sep && body[i] !== '\n') field += body[i++];
      }
      fields.push(field);
      if (field.trim()) blank = false;
      field = '';
      if (body[i] === sep) {
        i++;
        continue;
      }
      break;
    }
    if (!blank) records.push({ line: startLine, fields });
    // Past the newline (or the end).
    i++;
    line++;
  }
  return records;
}

function splitFirst(chunk: string, sep: string): string[] {
  const at = sep ? chunk.indexOf(sep) : -1;
  return at === -1 ? [chunk] : [chunk.slice(0, at), chunk.slice(at + sep.length)];
}

/** Custom separators: no quoting. Cards split on the card separator, each card on the first term separator. */
function readPlain(body: string, options: TextOptions, firstLine: number): RawRecord[] {
  const sep = termChar(options.termSep);
  const chunks: { offset: number; text: string }[] = [];
  const cardSep = options.cardSep;
  const splitter =
    cardSep === 'newline'
      ? /\n/g
      : cardSep === 'blankline'
        ? /\n(?:[ \t]*\n)+/g
        : new RegExp((cardSep === 'semicolon' ? ';' : cardSep.custom).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') || '\n', 'g');
  let last = 0;
  for (const m of body.matchAll(splitter)) {
    chunks.push({ offset: last, text: body.slice(last, m.index) });
    last = m.index + m[0].length;
  }
  chunks.push({ offset: last, text: body.slice(last) });

  const records: RawRecord[] = [];
  let line = firstLine;
  let counted = 0;
  for (const chunk of chunks) {
    line = lineAt(body.slice(counted, chunk.offset), chunk.offset - counted, line);
    counted = chunk.offset;
    if (!chunk.text.trim()) continue;
    // A card starts at its first non-blank line.
    const lead = chunk.text.length - chunk.text.trimStart().length;
    records.push({ line: lineAt(chunk.text, lead, line), fields: splitFirst(chunk.text, sep) });
  }
  return records;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

function fromHtml(s: string, media: { dropped: number }): string {
  return s
    .replace(/<img\b[^>]*>/gi, () => {
      media.dropped++;
      return '';
    })
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(div|p)\s*>/gi, '\n')
    .replace(/<\/?(b|strong)(\s[^>]*)?>/gi, '**')
    .replace(/<\/?(i|em)(\s[^>]*)?>/gi, '*')
    .replace(/<\/?u(\s[^>]*)?>/gi, '__')
    .replace(/<[^>]*>/g, '');
}

/** The app reads $...$ as math, so a bare $ (a price) becomes \$. Anki's MathJax becomes the app's math afterwards. */
function escapeDollars(s: string): string {
  return s.replace(/(?<!\\)\$/g, '\\$');
}

function fromMathJax(s: string): string {
  return s.replace(/\\\(([\s\S]+?)\\\)/g, (_, m: string) => `$${m}$`).replace(/\\\[([\s\S]+?)\\\]/g, (_, m: string) => `$$${m}$$`);
}

export function parseText(text: string, options: TextOptions): TextParse {
  const cleaned = clean(text);
  const lines = cleaned.split('\n');
  const headers = readHeaders(lines);
  const body = headers ? lines.slice(headers.count).join('\n') : cleaned;
  const firstLine = (headers?.count ?? 0) + 1;

  const sep = termChar(options.termSep);
  const quoted = options.cardSep === 'newline' && sep.length === 1;
  const records = quoted ? readQuoted(body, sep, firstLine) : readPlain(body, options, firstLine);

  const html = headers ? headers.html === true : records.some((r) => r.fields.some((f) => HTML_HINT.test(f)));
  const ankiMode = headers !== null || html;
  const media = { dropped: 0 };
  let deckName: string | undefined;
  let extraColumns = 0;

  const convert = (field: string) => {
    let s = field;
    if (ankiMode) {
      s = s.replace(/\[sound:[^\]]*\]/g, () => {
        media.dropped++;
        return '';
      });
    }
    if (html) s = decodeEntities(fromHtml(s, media));
    s = escapeDollars(s);
    if (ankiMode) s = fromMathJax(s);
    return s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  };

  const rows: ParsedRow[] = [];
  const unreadable: TextParse['unreadable'] = [];
  for (const record of records) {
    const dropped = headers?.dropped;
    if (headers?.deckColumn !== undefined && deckName === undefined) {
      const deck = record.fields[headers.deckColumn]?.trim();
      if (deck) deckName = deck.split('::').pop()!.trim() || undefined;
    }
    const kept = dropped?.size ? record.fields.filter((_, i) => !dropped.has(i)) : record.fields;
    extraColumns = Math.max(extraColumns, kept.length - 2);
    const front = convert(kept[0] ?? '');
    const back = convert(kept[1] ?? '');
    const type = CLOZE_HINT.test(front) ? 'cloze' : 'basic';
    let reason: UnreadableReason | null = null;
    if (front.length > FIELD_MAX || back.length > FIELD_MAX) reason = 'too-long';
    else if (!front) reason = 'empty-front';
    else if (!back && type !== 'cloze') reason = 'empty-back';
    else if (rows.length >= ROW_MAX) reason = 'too-many';
    if (reason) unreadable.push({ line: record.line, reason });
    else rows.push({ line: record.line, front, back, type });
  }

  return {
    rows,
    unreadable,
    extraColumns,
    anki: ankiMode ? { html, ...(deckName && { deckName }), mediaDropped: media.dropped } : null,
  };
}
