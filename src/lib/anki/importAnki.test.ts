import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { openTab } from '../../test/fixtures';
import { planBackupImport } from '../importExport';
import { imageIds } from '../markup';
import { ankiBackup, openAnki, rootIds, type OpenedAnki } from './importAnki';

const fixture = (name: string) => new Blob([readFileSync(new URL(`./fixtures/${name}`, import.meta.url))]);
const clock = () => ({ today: '2026-12-08', now: Date.now() });

describe('Anki import into the store', () => {
  it('adds the decks with the chosen plan on the top deck, and every card', async () => {
    const store = await openTab();
    const opened = await openAnki(fixture('new.apkg'));
    const backup = ankiBackup(opened, { sizes: new Map([['cat.png', { width: 160, height: 120 }]]), studyPlan: { style: 'steady', newPerDay: 20 } });
    const result = store.importData(planBackupImport(store.getSnapshot().data, backup, { ...clock(), keepProgress: false }));
    expect(result).toMatchObject({ decks: 3, cards: 313, unreadable: 0 });
    await store.whenSaved();

    const data = store.getSnapshot().data;
    const [rootId] = rootIds(opened);
    const root = data.decks.find((d) => d.id === rootId)!;
    expect(root).toMatchObject({ name: 'Biology', plan: { style: 'steady', newPerDay: 20 } });
    const subs = data.decks.filter((d) => d.parentId === rootId).map((d) => d.name);
    expect(subs.sort()).toEqual(['Cells', 'Words']);
    expect(data.decks.every((d) => d.parentId === undefined || !d.plan)).toBe(true);

    // Every picture a card shows has an id the import will save.
    const saved = new Set(opened.conv.images.values());
    for (const card of data.cards) for (const id of [...imageIds(card.front), ...imageIds(card.back)]) expect(saved.has(id)).toBe(true);
    const occlusion = data.cards.find((c) => c.type === 'occlusion')!;
    expect(occlusion.occlusion).toMatchObject({ imageId: opened.conv.images.get('cat.png'), width: 160, height: 120, mode: 'hide-all' });
    expect(data.cards.every((c) => c.srs.reps === 0)).toBe(true);
  });

  it('leaves out an occlusion card whose picture did not save', async () => {
    const opened = await openAnki(fixture('legacy.apkg'));
    const backup = ankiBackup(opened, { sizes: new Map() });
    expect(backup.cards.some((c) => c.type === 'occlusion')).toBe(false);
    expect(backup.skipped.records).toBe(1);
    // The preview (no sizes yet) counts it.
    expect(ankiBackup(opened).cards.some((c) => c.type === 'occlusion')).toBe(true);
  });

  it('turns pixel masks into fractions and keeps them on the picture', () => {
    const opened: OpenedAnki = {
      pkg: {} as OpenedAnki['pkg'],
      conv: {
        decks: [{ key: 'D', name: 'D' }],
        cards: [
          {
            deckKey: 'D',
            type: 'occlusion',
            front: '',
            back: '',
            occlusion: { image: 'p.png', pixels: true, mode: 'hide-one', masks: [{ x: 50, y: 25, w: 100, h: 100 }] },
          },
        ],
        images: new Map([['p.png', 'img-p']]),
        skipped: { sounds: 0, images: 0, empty: 0, tooLong: 0, overLimit: 0 },
        mergedDecks: 0,
      },
      deckIds: new Map([['D', 'deck-d']]),
      cardIds: ['card-1'],
    };
    const [card] = ankiBackup(opened, { sizes: new Map([['p.png', { width: 100, height: 50 }]]) }).cards;
    expect(card.occlusion).toMatchObject({ imageId: 'img-p', width: 100, height: 50, mode: 'hide-one' });
    expect(card.occlusion!.masks[0]).toMatchObject({ x: 0.5, y: 0.5, w: 0.5, h: 0.5 });
  });
});
