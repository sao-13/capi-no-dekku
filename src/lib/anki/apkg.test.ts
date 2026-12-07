import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AnkiError, readAnkiPackage } from './apkg';

const fixture = (name: string) => new Blob([readFileSync(new URL(`./fixtures/${name}`, import.meta.url))]);

describe.each(['new.apkg', 'legacy.apkg'])('readAnkiPackage %s', (name) => {
  it('reads note types, decks, notes, cards and media', async () => {
    const pkg = await readAnkiPackage(fixture(name));
    const names = [...pkg.notetypes.values()].map((n) => n.name);
    expect(names).toEqual(expect.arrayContaining(['Basic', 'Cloze', 'Basic (and reversed card)', 'Vocab (custom)', 'Image Occlusion']));
    const cloze = [...pkg.notetypes.values()].find((n) => n.name === 'Cloze')!;
    expect(cloze.cloze).toBe(true);
    expect(cloze.fields).toEqual(['Text', 'Back Extra']);
    expect(cloze.templates[0].qfmt).toBe('{{cloze:Text}}');
    const basic = [...pkg.notetypes.values()].find((n) => n.name === 'Basic')!;
    expect(basic.cloze).toBe(false);
    expect(basic.templates[0].afmt).toContain('{{FrontSide}}');

    expect([...pkg.decks.values()].map((p) => p.join('::'))).toEqual(
      expect.arrayContaining(['Biology', 'Biology::Cells', 'Biology::Cells::Organelles', 'Biology::Words']),
    );
    expect(pkg.notes).toHaveLength(313);
    expect(pkg.cards).toHaveLength(316);
    // The "Please update" stub in new packages is never read.
    expect(pkg.notes.some((n) => n.fields[0].includes('Please update'))).toBe(false);
    // A long field spans overflow pages and comes back whole.
    const long = pkg.notes.find((n) => n.fields[0] === 'A long card')!;
    expect(long.fields[1].split(' ')).toHaveLength(1500);
    // Note ids are INTEGER PRIMARY KEYs, read from the rowid.
    expect(pkg.notes.every((n) => /^\d{13}$/.test(n.id))).toBe(true);
    expect(new Set(pkg.cards.map((c) => c.nid)).size).toBe(313);

    expect([...pkg.media.keys()].sort()).toEqual(['_template-bg.png', 'cat.png', 'hello.mp3', 'map of japan.png']);
    const png = await pkg.readMedia('cat.png');
    expect([...png.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });
});

describe('readAnkiPackage errors', () => {
  it('says when a file is not an Anki package', async () => {
    await expect(readAnkiPackage(new Blob(['hello']))).rejects.toEqual(new AnkiError('not-anki'));
  });
});
