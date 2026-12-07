import { deleteImage, prepareImage, putImage } from '../images';
import { uid } from '../repo/uuid';
import type { Backup } from '../importExport';
import type { Id, Mask, StudyPlan } from '../types';
import { AnkiError, readAnkiPackage, type AnkiPackage } from './apkg';
import { convertAnki, type AnkiImport } from './convert';

/**
 * The import form's side of an Anki import, loaded only when an .apkg is picked (it carries the
 * zip, zstd and SQLite readers). Cards go in as a Capi's Deck backup, so they take the same path
 * as a backup restore; their pictures are saved to margin-images first.
 */

export { AnkiError };

export interface OpenedAnki {
  pkg: AnkiPackage;
  conv: AnkiImport;
  /** Record ids, made once so the preview and the import agree. */
  deckIds: Map<string, Id>;
  cardIds: Id[];
}

export async function openAnki(file: Blob): Promise<OpenedAnki> {
  const pkg = await readAnkiPackage(file);
  const conv = convertAnki(pkg, { newId: uid });
  if (!conv.cards.length) throw new AnkiError('empty');
  return { pkg, conv, deckIds: new Map(conv.decks.map((d) => [d.key, uid()])), cardIds: conv.cards.map(() => uid()) };
}

/** Top-level deck ids, in order. */
export const rootIds = (opened: OpenedAnki): Id[] => opened.conv.decks.filter((d) => !d.parentKey).map((d) => opened.deckIds.get(d.key)!);

export interface SavedImages {
  ids: Id[];
  failed: number;
  /** Sizes of the pictures occlusion cards use. */
  sizes: Map<string, { width: number; height: number }>;
}

const DECK_NAME_MAX = 200;
const KEEP_AS_IS_BYTES = 1.5 * 1024 * 1024;

function imageType(b: Uint8Array): string | null {
  const starts = (sig: number[], at = 0) => sig.every((v, i) => b[at + i] === v);
  if (starts([0x89, 0x50, 0x4e, 0x47])) return 'image/png';
  if (starts([0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (starts([0x47, 0x49, 0x46])) return 'image/gif';
  if (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp';
  const head = new TextDecoder().decode(b.subarray(0, 512)).trimStart().toLowerCase();
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) return 'image/svg+xml';
  return null;
}

/** SVGs and other types createImageBitmap won't take: draw them through an <img>. */
async function viaImgElement(blob: Blob): Promise<Blob> {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, 1800 / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round((img.naturalWidth || 300) * scale));
    canvas.height = Math.max(1, Math.round((img.naturalHeight || 150) * scale));
    canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('encode failed'))), 'image/png'));
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** One picture, ready to store: small PNG, JPEG, GIF and WebP files as they are, the rest shrunk and re-encoded. */
async function toStoredImage(bytes: Uint8Array<ArrayBuffer>): Promise<Blob> {
  const type = imageType(bytes);
  const blob = new Blob([bytes], type ? { type } : {});
  if (type && type !== 'image/svg+xml' && bytes.length <= KEEP_AS_IS_BYTES) return blob;
  if (type === 'image/svg+xml') return viaImgElement(blob);
  try {
    return (await prepareImage(blob)).blob;
  } catch {
    return viaImgElement(blob);
  }
}

async function sizeOf(blob: Blob): Promise<{ width: number; height: number }> {
  const bitmap = await createImageBitmap(blob);
  const size = { width: bitmap.width, height: bitmap.height };
  bitmap.close();
  return size;
}

/** Save every picture the cards show. Runs before the cards are added, so no card points at nothing. */
export async function saveAnkiImages(opened: OpenedAnki, onProgress: (done: number, total: number) => void): Promise<SavedImages> {
  const occlusionImages = new Set(opened.conv.cards.map((c) => c.occlusion?.image).filter((n): n is string => !!n));
  const entries = [...opened.conv.images];
  const saved: SavedImages = { ids: [], failed: 0, sizes: new Map() };
  let lastPaint = 0;
  for (let i = 0; i < entries.length; i++) {
    const [name, id] = entries[i];
    try {
      const blob = await toStoredImage((await opened.pkg.readMedia(name)) as Uint8Array<ArrayBuffer>);
      if (occlusionImages.has(name)) saved.sizes.set(name, await sizeOf(blob));
      await putImage(id, blob);
      saved.ids.push(id);
    } catch {
      saved.failed++;
    }
    if (performance.now() - lastPaint > 100 || i === entries.length - 1) {
      lastPaint = performance.now();
      onProgress(i + 1, entries.length);
      // Let the progress line paint.
      await new Promise((r) => setTimeout(r));
    }
  }
  return saved;
}

/** Remove pictures saved for an import that didn't happen. */
export function discardImages(ids: Id[]) {
  for (const id of ids) void deleteImage(id).catch(() => {});
}

const clamp = (n: number) => Math.min(1, Math.max(0, n));

/**
 * The import as a backup. Without `sizes` (the preview), occlusion cards count as they are;
 * with them, occlusion cards whose picture didn't save are left out and pixel masks become fractions.
 */
export function ankiBackup(opened: OpenedAnki, options: { sizes?: Map<string, { width: number; height: number }>; studyPlan?: StudyPlan } = {}): Backup {
  const { conv, deckIds, cardIds } = opened;
  const decks: Backup['decks'] = conv.decks.map((d) => ({
    id: deckIds.get(d.key)!,
    name: d.name.slice(0, DECK_NAME_MAX),
    description: '',
    ...(d.parentKey ? { parentId: deckIds.get(d.parentKey)! } : options.studyPlan && { plan: options.studyPlan }),
    createdAt: Number.NaN,
  }));
  const cards: Backup['cards'] = [];
  let skipped = 0;
  conv.cards.forEach((card, i) => {
    let occlusion: Backup['cards'][number]['occlusion'];
    if (card.occlusion) {
      const size = options.sizes ? options.sizes.get(card.occlusion.image) : { width: 1, height: 1 };
      if (!size) return void skipped++;
      const { width, height } = size;
      const masks: Mask[] = card.occlusion.masks.map((m) => {
        const [x, y, w, h] = card.occlusion!.pixels ? [m.x / width, m.y / height, m.w / width, m.h / height] : [m.x, m.y, m.w, m.h];
        return { id: uid(), x: clamp(x), y: clamp(y), w: clamp(Math.min(w, 1 - clamp(x))), h: clamp(Math.min(h, 1 - clamp(y))) };
      });
      occlusion = { imageId: conv.images.get(card.occlusion.image)!, width, height, masks, mode: card.occlusion.mode };
    }
    cards.push({
      id: cardIds[i],
      deckId: deckIds.get(card.deckKey)!,
      type: card.type,
      front: card.front,
      back: card.back,
      ...(occlusion && { occlusion }),
      createdAt: Number.NaN,
      srs: null,
    });
  });
  return { decks, cards, images: {}, skipped: { records: skipped, images: 0 } };
}
