/**
 * Backups (versioned JSON) and the planning behind every import. Pure planners; the store's
 * importData() runs them again against the current data inside one commit.
 */
import { deckFamilyIds, parentOf } from './deckStats';
import { getImage, putImage } from './images';
import { UUID_RE, uid } from './repo/uuid';
import { plural, todayKey } from './dates';
import { showToast } from './toast';
import { newSrs, typeOf } from './srs';
import type { ParsedRow } from './textImport';
import type { AppData, Card, CardType, DayKey, Deck, Id, Mask, MaskColor, Occlusion, Srs, StudyPlan } from './types';
import { readPlan } from './plan';
import { imageIds } from './markup';

export const BACKUP_FORMAT = 'capis-deck';
export const BACKUP_VERSION = 1;
export const BACKUP_MAX_BYTES = 50 * 1024 * 1024;
const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
const NAME_MAX = 200;
const DESCRIPTION_MAX = 2000;
const TEXT_MAX = 20000;
const WRONG_MAX = 2000;
const CARD_TYPES: CardType[] = ['basic', 'reversed', 'cloze', 'occlusion', 'mcq', 'typein'];
const MASK_COLORS: MaskColor[] = ['blue', 'clay', 'sage', 'mustard', 'plum'];
const IMAGE_URL = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/]*={0,2})$/;

export const NOT_A_BACKUP = 'This file isn’t a Capi’s Deck backup.';
export const NEWER_BACKUP = 'This backup is from a newer version of Capi’s Deck.';

export interface BackupDeck {
  id: Id;
  name: string;
  description: string;
  parentId?: Id;
  createdAt: number;
  plan?: StudyPlan;
}

export interface BackupCard {
  id: Id;
  deckId: Id;
  type: CardType;
  front: string;
  back: string;
  occlusion?: Occlusion;
  wrong?: string[];
  createdAt: number;
  srs: Srs;
  variantSrs?: Record<string, Srs>;
}

export interface BackupFile {
  format: typeof BACKUP_FORMAT;
  version: typeof BACKUP_VERSION;
  exportedAt: string;
  app: string;
  decks: BackupDeck[];
  cards: BackupCard[];
  images: Record<string, string>;
}

/** A checked backup. Cards with an unreadable schedule have `srs: null` and start as new. */
export interface Backup {
  decks: BackupDeck[];
  cards: (Omit<BackupCard, 'srs'> & { srs: Srs | null })[];
  images: Record<string, string>;
  /** Records and images that failed the checks and were left out. */
  skipped: { records: number; images: number };
}

/* Export */

function slug(name: string): string {
  return name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50)
    .replace(/-+$/, '');
}

export function backupFileName(today: DayKey, deckName?: string): string {
  const part = deckName ? slug(deckName) : '';
  return `capis-deck-${part ? `${part}-` : ''}${today}.json`;
}

const PNG = [0x89, 0x50, 0x4e, 0x47];
const JPEG = [0xff, 0xd8, 0xff];
const GIF = [0x47, 0x49, 0x46];

/** The blob's type, or a guess from its first bytes when it has none. */
function imageType(blob: Blob, bytes: Uint8Array): string {
  if (/^image\/(png|jpeg|webp|gif)$/.test(blob.type)) return blob.type;
  const starts = (sig: number[]) => sig.every((b, i) => bytes[i] === b);
  if (starts(PNG)) return 'image/png';
  if (starts(JPEG)) return 'image/jpeg';
  if (starts(GIF)) return 'image/gif';
  return 'image/webp';
}

/** Chunked btoa on the raw bytes (no FileReader, so it also runs in node tests). */
export async function blobToDataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${imageType(blob, bytes)};base64,${btoa(binary)}`;
}

export function dataUrlToBlob(url: string): Blob {
  const m = IMAGE_URL.exec(url);
  if (!m) throw new Error('not an image data URL');
  const binary = atob(m[2]);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: `image/${m[1]}` });
}

/** Every picture a card shows: its occlusion image and the ![](img:...) ones in its text (from Anki imports). */
export function cardImageIds(card: { occlusion?: Occlusion; front: string; back: string; wrong?: string[] }): string[] {
  const ids = [card.front, card.back, ...(card.wrong ?? [])].flatMap(imageIds);
  return card.occlusion ? [card.occlusion.imageId, ...ids] : ids;
}

function exportCard(card: Card): BackupCard {
  return {
    id: card.id,
    deckId: card.deckId,
    type: typeOf(card),
    front: card.front,
    back: card.back,
    ...(card.occlusion && { occlusion: card.occlusion }),
    ...(card.wrong && { wrong: card.wrong }),
    createdAt: card.createdAt,
    srs: card.srs,
    ...(card.variantSrs && { variantSrs: card.variantSrs }),
  };
}

export interface ExportResult {
  fileName: string;
  text: string;
  decks: number;
  cards: number;
}

/** Every deck, or one deck with its sub decks, with their cards, schedules and occlusion images. */
export async function exportBackup(data: AppData, options: { deckId?: Id; today: DayKey; now: number }): Promise<ExportResult> {
  const scope = options.deckId ? deckFamilyIds(data, options.deckId) : null;
  const decks = data.decks.filter((d) => !scope || scope.has(d.id));
  const ids = new Set(decks.map((d) => d.id));
  const cards = data.cards.filter((c) => ids.has(c.deckId));

  const images: Record<string, string> = {};
  for (const imageId of cards.flatMap(cardImageIds)) {
    if (imageId in images) continue;
    try {
      const blob = await getImage(imageId);
      // Missing images are left out; the card still shows "missing", as it does now.
      if (blob) images[imageId] = await blobToDataUrl(blob);
    } catch {
      // Same as missing.
    }
  }

  const file: BackupFile = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: new Date(options.now).toISOString(),
    app: 'Capi’s Deck',
    decks: decks.map((d) => ({
      id: d.id,
      name: d.name,
      description: d.description,
      ...(d.parentId && { parentId: d.parentId }),
      createdAt: d.createdAt,
      ...(d.plan && { plan: d.plan }),
    })),
    cards: cards.map(exportCard),
    images,
  };
  const named = options.deckId ? data.decks.find((d) => d.id === options.deckId)?.name : undefined;
  return {
    fileName: backupFileName(options.today, named),
    text: JSON.stringify(file, null, 2),
    decks: decks.length,
    cards: cards.length,
  };
}

/** Save a file through a temporary download link. */
export function downloadFile(name: string, blob: Blob) {
  if (typeof document === 'undefined') return;
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.style.display = 'none';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The Export buttons: download a backup of every deck, or of one deck and its sub decks, and say how it went. */
export async function exportDecks(data: AppData, deckId?: Id) {
  try {
    const out = await exportBackup(data, { deckId, today: todayKey(), now: Date.now() });
    downloadFile(out.fileName, new Blob([out.text], { type: 'application/json' }));
    showToast(`Exported ${plural(out.decks, 'deck')} and ${plural(out.cards, 'card')}.`);
  } catch {
    showToast('Your decks couldn’t be exported. Try again.', { tone: 'error' });
  }
}

/* Backup checks */

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200;
const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function readSrs(v: unknown): Srs | null {
  if (!isObj(v)) return null;
  const { box, due, reps, lapses, lastReviewed } = v;
  if (!isNum(box) || typeof due !== 'string' || !DAY.test(due) || !isNum(reps) || !isNum(lapses)) return null;
  if (lastReviewed !== null && !isNum(lastReviewed)) return null;
  const introduced = typeof v.introduced === 'string' && DAY.test(v.introduced) ? v.introduced : undefined;
  return { box, due, reps, lapses, lastReviewed, ...(introduced && { introduced }) };
}

function readDeck(v: unknown): BackupDeck | null {
  if (!isObj(v) || !isId(v.id) || typeof v.name !== 'string') return null;
  const name = v.name.trim();
  if (!name || name.length > NAME_MAX) return null;
  const description = v.description === undefined ? '' : v.description;
  if (!isText(description, DESCRIPTION_MAX)) return null;
  if (v.parentId !== undefined && v.parentId !== null && !isId(v.parentId)) return null;
  const plan = readPlan(v.plan);
  return {
    id: v.id,
    name,
    description,
    ...(isId(v.parentId) && { parentId: v.parentId }),
    createdAt: isNum(v.createdAt) ? v.createdAt : NaN,
    ...(plan && { plan }),
  };
}

function readOcclusion(v: unknown): Occlusion | null {
  if (!isObj(v) || !isId(v.imageId) || !isNum(v.width) || !isNum(v.height) || !Array.isArray(v.masks)) return null;
  if (v.mode !== 'hide-one' && v.mode !== 'hide-all') return null;
  const masks: Mask[] = [];
  for (const m of v.masks) {
    if (!isObj(m) || !isId(m.id) || !isNum(m.x) || !isNum(m.y) || !isNum(m.w) || !isNum(m.h)) return null;
    // An unknown colour (from a newer version, say) falls back to the default rather than losing the card.
    const color = MASK_COLORS.includes(m.color as MaskColor) ? (m.color as MaskColor) : undefined;
    masks.push({ id: m.id, x: m.x, y: m.y, w: m.w, h: m.h, ...(color && { color }) });
  }
  return { imageId: v.imageId, width: v.width, height: v.height, masks, mode: v.mode };
}

function readCard(v: unknown): Backup['cards'][number] | null {
  if (!isObj(v) || !isId(v.id) || !isId(v.deckId)) return null;
  const type = v.type === undefined ? 'basic' : v.type;
  if (!CARD_TYPES.includes(type as CardType)) return null;
  if (!isText(v.front, TEXT_MAX) || !isText(v.back, TEXT_MAX)) return null;
  let wrong: string[] | undefined;
  if (type === 'mcq') {
    if (!Array.isArray(v.wrong) || v.wrong.length !== 3 || !v.wrong.every((w) => isText(w, WRONG_MAX))) return null;
    wrong = v.wrong as string[];
  }
  let occlusion: Occlusion | undefined;
  if (type === 'occlusion') {
    const read = readOcclusion(v.occlusion);
    if (!read) return null;
    occlusion = read;
  }
  let variantSrs: Record<string, Srs> | undefined;
  if (isObj(v.variantSrs)) {
    for (const [key, value] of Object.entries(v.variantSrs)) {
      const srs = readSrs(value);
      if (srs) (variantSrs ??= {})[key] = srs;
    }
  }
  return {
    id: v.id,
    deckId: v.deckId,
    type: type as CardType,
    front: v.front,
    back: v.back,
    ...(occlusion && { occlusion }),
    ...(wrong && { wrong }),
    createdAt: isNum(v.createdAt) ? v.createdAt : NaN,
    srs: readSrs(v.srs),
    ...(variantSrs && { variantSrs }),
  };
}

function imageOk(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const m = IMAGE_URL.exec(value);
  if (!m) return false;
  const padding = m[2].endsWith('==') ? 2 : m[2].endsWith('=') ? 1 : 0;
  return (m[2].length * 3) / 4 - padding <= IMAGE_MAX_BYTES;
}

/** Check a backup file's text. Bad records are left out and counted; only a wrong file as a whole fails. */
export function parseBackup(text: string): { ok: true; backup: Backup } | { ok: false; message: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^﻿/, ''));
  } catch {
    return { ok: false, message: NOT_A_BACKUP };
  }
  if (!isObj(raw) || raw.format !== BACKUP_FORMAT || !isNum(raw.version) || raw.version < 1) return { ok: false, message: NOT_A_BACKUP };
  if (raw.version > BACKUP_VERSION) return { ok: false, message: NEWER_BACKUP };
  if (!Array.isArray(raw.decks) || !Array.isArray(raw.cards)) return { ok: false, message: NOT_A_BACKUP };

  const skipped = { records: 0, images: 0 };
  const decks: BackupDeck[] = [];
  for (const d of raw.decks) {
    const deck = readDeck(d);
    if (deck) decks.push(deck);
    else skipped.records++;
  }
  const cards: Backup['cards'] = [];
  for (const c of raw.cards) {
    const card = readCard(c);
    if (card) cards.push(card);
    else skipped.records++;
  }
  const images: Record<string, string> = {};
  if (isObj(raw.images)) {
    for (const [id, value] of Object.entries(raw.images)) {
      if (isId(id) && imageOk(value)) images[id] = value;
      else skipped.images++;
    }
  }
  return { ok: true, backup: { decks, cards, images, skipped } };
}

/** Put the backup's images that this browser doesn't have yet. Run before importData so cards never point at nothing. */
export async function writeBackupImages(backup: Backup): Promise<{ written: number; failed: number }> {
  const used = new Set(backup.cards.flatMap(cardImageIds));
  let written = 0;
  let failed = 0;
  for (const [id, url] of Object.entries(backup.images)) {
    if (!used.has(id)) continue;
    try {
      if (await getImage(id)) continue;
      await putImage(id, dataUrlToBlob(url));
      written++;
    } catch {
      failed++;
    }
  }
  return { written, failed };
}

/* Duplicates */

const norm = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim();

/** Cards with the same key in the same deck are duplicates. Occlusion cards only match by id (their text is often empty). */
export function cardKey(card: { type?: CardType; front: string; back: string; wrong?: string[] }): string | null {
  const type = card.type ?? 'basic';
  if (type === 'occlusion') return null;
  const key = `${type}\u0000${norm(card.front)}\u0000${norm(card.back)}`;
  return type === 'mcq' ? `${key}\u0000${(card.wrong ?? []).map(norm).join('\u0001')}` : key;
}

/** Keys of each deck's own live cards, built lazily. */
function deckKeys(data: AppData) {
  const byDeck = new Map<Id, Set<string>>();
  return (deckId: Id): Set<string> => {
    let keys = byDeck.get(deckId);
    if (!keys) {
      keys = new Set();
      for (const c of data.cards) {
        const key = c.deckId === deckId ? cardKey(c) : null;
        if (key) keys.add(key);
      }
      byDeck.set(deckId, keys);
    }
    return keys;
  };
}

/* Planning */

export interface ImportCounts {
  /** New decks. */
  decks: number;
  /** New cards. */
  cards: number;
  /** Same content as a card already in the deck, or earlier in this import. */
  duplicates: number;
  /** A card with the same id is already in your decks. */
  alreadyThere: number;
  /** Records left out: failed checks, or their deck is missing. */
  unreadable: number;
}

export type TextTarget = { deckId: Id } | { newDeck: { name: string; parentId?: Id } };

export type ImportSource =
  | { kind: 'backup'; backup: Backup; keepProgress: boolean }
  | { kind: 'text'; rows: ParsedRow[]; target: TextTarget };

export interface ImportPlan {
  source: ImportSource;
  decks: Deck[];
  cards: Card[];
  counts: ImportCounts;
  /** Text imports: the deck the cards go to. */
  deckId?: Id;
}

interface PlanClock {
  today: DayKey;
  now: number;
}

export function planBackupImport(data: AppData, backup: Backup, options: { keepProgress: boolean } & PlanClock): ImportPlan {
  const { today, now, keepProgress } = options;
  const source: ImportSource = { kind: 'backup', backup, keepProgress };
  const counts: ImportCounts = { decks: 0, cards: 0, duplicates: 0, alreadyThere: 0, unreadable: backup.skipped.records };

  // Ids that aren't UUIDs get new ones; one map keeps parentId and deckId pointing at the right records.
  const idMap = new Map<Id, Id>();
  const mapId = (id: Id) => {
    if (UUID_RE.test(id)) return id;
    let mapped = idMap.get(id);
    if (!mapped) idMap.set(id, (mapped = uid()));
    return mapped;
  };

  const liveDecks = new Map(data.decks.map((d) => [d.id, d]));
  const fresh = new Map<Id, { deck: BackupDeck; id: Id; parentId?: Id; order: number }>();
  backup.decks.forEach((deck, order) => {
    const id = mapId(deck.id);
    if (liveDecks.has(id)) return; // merge: the live deck keeps its name and description
    if (fresh.has(id)) {
      counts.unreadable++;
      return;
    }
    const parentId = deck.parentId ? mapId(deck.parentId) : undefined;
    fresh.set(id, { deck, id, parentId: parentId !== id ? parentId : undefined, order });
  });

  // A parent must exist (in the file or here) and be top-level itself, as parentOf and createDeck require.
  const isTopLevel = (id: Id): boolean => {
    const live = liveDecks.get(id);
    if (live) return !parentOf(data, live);
    const parentId = fresh.get(id)?.parentId;
    return !parentId || !(liveDecks.has(parentId) || fresh.has(parentId));
  };
  const decks: Deck[] = [...fresh.values()].map(({ deck, id, parentId, order }) => ({
    id,
    name: deck.name,
    description: deck.description,
    ...(parentId && (liveDecks.has(parentId) || fresh.has(parentId)) && isTopLevel(parentId) ? { parentId } : deck.plan && { plan: deck.plan }),
    createdAt: Number.isFinite(deck.createdAt) ? deck.createdAt : now - order,
    updatedAt: now,
    deletedAt: null,
  }));
  counts.decks = decks.length;

  const liveCards = new Set(data.cards.map((c) => c.id));
  const added = new Set<Id>();
  const keysOf = deckKeys(data);
  const cards: Card[] = [];
  backup.cards.forEach((card, order) => {
    const id = mapId(card.id);
    const deckId = mapId(card.deckId);
    if (!liveDecks.has(deckId) && !fresh.has(deckId)) {
      counts.unreadable++;
      return;
    }
    if (liveCards.has(id)) {
      counts.alreadyThere++;
      return;
    }
    if (added.has(id)) {
      counts.duplicates++;
      return;
    }
    // Content duplicates are checked against the deck's live cards only: two identical cards with
    // their own ids in one backup are both the learner's, and a restore must keep them.
    const key = cardKey(card);
    if (key && keysOf(deckId).has(key)) {
      counts.duplicates++;
      return;
    }
    added.add(id);
    const srs = keepProgress && card.srs ? card.srs : newSrs(today);
    cards.push({
      id,
      deckId,
      type: card.type,
      front: card.front,
      back: card.back,
      ...(card.occlusion && { occlusion: card.occlusion }),
      ...(card.wrong && { wrong: card.wrong }),
      createdAt: Number.isFinite(card.createdAt) ? card.createdAt : now + order,
      // The import is a new change: its stamps must beat an older copy or a tombstone in storage.
      updatedAt: now,
      progressUpdatedAt: now,
      deletedAt: null,
      srs,
      ...(keepProgress && card.srs && card.variantSrs && { variantSrs: card.variantSrs }),
    });
  });
  counts.cards = cards.length;
  return { source, decks, cards, counts };
}

export function planTextImport(data: AppData, rows: ParsedRow[], target: TextTarget, options: PlanClock): ImportPlan {
  const { today, now } = options;
  const source: ImportSource = { kind: 'text', rows, target };
  const counts: ImportCounts = { decks: 0, cards: 0, duplicates: 0, alreadyThere: 0, unreadable: 0 };

  let deck: Deck | null = null;
  let deckId: Id;
  if ('deckId' in target) {
    if (!data.decks.some((d) => d.id === target.deckId)) {
      counts.unreadable = rows.length;
      return { source, decks: [], cards: [], counts };
    }
    deckId = target.deckId;
  } else {
    const parent = target.newDeck.parentId ? data.decks.find((d) => d.id === target.newDeck.parentId) : undefined;
    deck = {
      id: uid(),
      name: target.newDeck.name.trim().slice(0, NAME_MAX) || 'Imported cards',
      description: '',
      ...(parent && !parentOf(data, parent) && { parentId: parent.id }),
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    deckId = deck.id;
  }

  const keys = deckKeys(data)(deckId);
  const cards: Card[] = [];
  for (const row of rows) {
    const key = cardKey(row)!;
    if (keys.has(key)) {
      counts.duplicates++;
      continue;
    }
    keys.add(key);
    cards.push({
      id: uid(),
      deckId,
      type: row.type,
      front: row.front,
      back: row.back,
      createdAt: now + cards.length,
      updatedAt: now,
      progressUpdatedAt: now,
      deletedAt: null,
      srs: newSrs(today),
    });
  }
  counts.cards = cards.length;
  // No empty deck when every row was a duplicate.
  const decks = deck && cards.length ? [deck] : [];
  counts.decks = decks.length;
  return { source, decks, cards, counts, deckId };
}

export function planImport(data: AppData, source: ImportSource, clock: PlanClock): ImportPlan {
  return source.kind === 'backup'
    ? planBackupImport(data, source.backup, { ...clock, keepProgress: source.keepProgress })
    : planTextImport(data, source.rows, source.target, clock);
}
