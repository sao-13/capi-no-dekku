import { decompress as zstd } from 'fzstd';
import { SqliteFile } from './sqlite';
import { ZipFile } from './zip';

/**
 * Opens an Anki package (.apkg or .colpkg) into plain data. Handles both layouts:
 * - Anki 2.1.50+: zstd-compressed collection.anki21b (schema 18), a protobuf media list, zstd media files.
 * - Older, or "Support older Anki versions": collection.anki21 or .anki2 (schema 11), a JSON media list.
 * New-layout packages also hold a stub collection.anki2 saying "Please update"; it is never read when anki21b is there.
 */

export interface AnkiTemplate {
  name: string;
  qfmt: string;
  afmt: string;
}

export interface AnkiNotetype {
  id: string;
  name: string;
  cloze: boolean;
  fields: string[];
  /** By ord. */
  templates: AnkiTemplate[];
}

export interface AnkiNote {
  id: string;
  mid: string;
  fields: string[];
}

export interface AnkiCard {
  id: string;
  nid: string;
  /** The card's home deck (its original deck when it sits in a filtered deck). */
  did: string;
  ord: number;
}

export interface AnkiPackage {
  notetypes: Map<string, AnkiNotetype>;
  /** Deck id to its path, e.g. ["Biology", "Cells"]. */
  decks: Map<string, string[]>;
  notes: AnkiNote[];
  cards: AnkiCard[];
  /** Media file name to the zip entry holding it. */
  media: Map<string, string>;
  /** Reads one media file's bytes (decompressed). */
  readMedia: (name: string) => Promise<Uint8Array>;
}

export class AnkiError extends Error {
  constructor(readonly reason: 'not-anki' | 'empty' | 'unreadable') {
    super(reason);
  }
}

const ZSTD_MAGIC = [0x28, 0xb5, 0x2f, 0xfd];
const isZstd = (b: Uint8Array) => ZSTD_MAGIC.every((v, i) => b[i] === v);
const unz = (b: Uint8Array) => (isZstd(b) ? zstd(b) : b);
const text = (v: unknown) => (typeof v === 'string' ? v : v instanceof Uint8Array ? new TextDecoder().decode(v) : '');
const idOf = (v: unknown) => String(v);

/* Protobuf, just enough to read field numbers, varints and length-delimited values. */

type ProtoValue = number | Uint8Array;

export function* protoFields(buf: Uint8Array): Generator<[number, ProtoValue]> {
  let at = 0;
  const varint = () => {
    let value = 0;
    let scale = 1;
    for (;;) {
      if (at >= buf.length) throw new AnkiError('unreadable');
      const b = buf[at++];
      value += (b & 0x7f) * scale;
      scale *= 128;
      if (b < 0x80) return value;
    }
  };
  while (at < buf.length) {
    const key = varint();
    const field = Math.floor(key / 8);
    const wire = key % 8;
    if (wire === 0) yield [field, varint()];
    else if (wire === 2) {
      const len = varint();
      yield [field, buf.subarray(at, at + len)];
      at += len;
    } else if (wire === 1) at += 8;
    else if (wire === 5) at += 4;
    else throw new AnkiError('unreadable');
  }
}

function protoGet(buf: Uint8Array, field: number): ProtoValue | undefined {
  for (const [f, v] of protoFields(buf)) if (f === field) return v;
  return undefined;
}

/* Collection */

function readSchema18(db: SqliteFile): Pick<AnkiPackage, 'notetypes' | 'decks'> {
  const notetypes = new Map<string, AnkiNotetype>();
  for (const row of db.rows('notetypes')) {
    const config = row.config instanceof Uint8Array ? row.config : new Uint8Array();
    notetypes.set(idOf(row.id), { id: idOf(row.id), name: text(row.name), cloze: protoGet(config, 1) === 1, fields: [], templates: [] });
  }
  for (const row of db.rows('fields')) {
    const nt = notetypes.get(idOf(row.ntid));
    if (nt) nt.fields[Number(row.ord)] = text(row.name);
  }
  for (const row of db.rows('templates')) {
    const nt = notetypes.get(idOf(row.ntid));
    if (!nt) continue;
    const config = row.config instanceof Uint8Array ? row.config : new Uint8Array();
    nt.templates[Number(row.ord)] = { name: text(row.name), qfmt: text(protoGet(config, 1)), afmt: text(protoGet(config, 2)) };
  }
  const decks = new Map<string, string[]>();
  for (const row of db.rows('decks')) decks.set(idOf(row.id), text(row.name).split('\u001f'));
  return { notetypes, decks };
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

function readSchema11(db: SqliteFile): Pick<AnkiPackage, 'notetypes' | 'decks'> {
  const col = db.rows('col').next().value;
  if (!col) throw new AnkiError('unreadable');
  const notetypes = new Map<string, AnkiNotetype>();
  const models: unknown = JSON.parse(text(col.models) || '{}');
  if (isObj(models)) {
    for (const [id, m] of Object.entries(models)) {
      if (!isObj(m)) continue;
      const byOrd = <T>(list: unknown, make: (v: Obj) => T): T[] => {
        const out: T[] = [];
        if (Array.isArray(list)) list.forEach((v, i) => isObj(v) && (out[typeof v.ord === 'number' ? v.ord : i] = make(v)));
        return out;
      };
      notetypes.set(id, {
        id,
        name: text(m.name),
        cloze: m.type === 1,
        fields: byOrd(m.flds, (f) => text(f.name)),
        templates: byOrd(m.tmpls, (t) => ({ name: text(t.name), qfmt: text(t.qfmt), afmt: text(t.afmt) })),
      });
    }
  }
  const decks = new Map<string, string[]>();
  const rawDecks: unknown = JSON.parse(text(col.decks) || '{}');
  if (isObj(rawDecks)) for (const [id, d] of Object.entries(rawDecks)) if (isObj(d)) decks.set(id, text(d.name).split('::'));
  return { notetypes, decks };
}

function readMediaList(bytes: Uint8Array): Map<string, string> {
  const media = new Map<string, string>();
  if (!bytes.length) return media;
  if (isZstd(bytes)) {
    let index = 0;
    for (const [field, entry] of protoFields(zstd(bytes))) {
      if (field !== 1 || !(entry instanceof Uint8Array)) continue;
      let name = '';
      let zipName = String(index);
      for (const [f, v] of protoFields(entry)) {
        if (f === 1 && v instanceof Uint8Array) name = new TextDecoder().decode(v);
        if (f === 255 && typeof v === 'number') zipName = String(v);
      }
      if (name) media.set(name, zipName);
      index++;
    }
    return media;
  }
  const map: unknown = JSON.parse(new TextDecoder().decode(bytes));
  if (isObj(map)) for (const [zipName, name] of Object.entries(map)) if (typeof name === 'string') media.set(name, zipName);
  return media;
}

export async function readAnkiPackage(file: Blob): Promise<AnkiPackage> {
  let zip: ZipFile;
  try {
    zip = await ZipFile.open(file);
  } catch {
    throw new AnkiError('not-anki');
  }
  const name = ['collection.anki21b', 'collection.anki21', 'collection.anki2'].find((n) => zip.has(n));
  if (!name) throw new AnkiError('not-anki');

  try {
    const db = new SqliteFile(unz(await zip.read(name)));
    const { notetypes, decks } = db.has('notetypes') ? readSchema18(db) : readSchema11(db);
    const notes: AnkiNote[] = [];
    for (const row of db.rows('notes')) notes.push({ id: idOf(row.id), mid: idOf(row.mid), fields: text(row.flds).split('\u001f') });
    const cards: AnkiCard[] = [];
    for (const row of db.rows('cards')) {
      const odid = Number(row.odid);
      cards.push({ id: idOf(row.id), nid: idOf(row.nid), did: idOf(odid ? row.odid : row.did), ord: Number(row.ord) });
    }
    const media = zip.has('media') ? readMediaList(await zip.read('media')) : new Map<string, string>();
    return {
      notetypes,
      decks,
      notes,
      cards,
      media,
      readMedia: async (file) => {
        const entry = media.get(file);
        if (entry === undefined) throw new AnkiError('unreadable');
        return unz(await zip.read(entry));
      },
    };
  } catch (err) {
    throw err instanceof AnkiError ? err : new AnkiError('unreadable');
  }
}
