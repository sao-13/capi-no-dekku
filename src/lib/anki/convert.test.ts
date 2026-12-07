import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readAnkiPackage, type AnkiPackage } from './apkg';
import { convertAnki } from './convert';
import { htmlToMarkup } from './html';

const fixture = (name: string) => new Blob([readFileSync(new URL(`./fixtures/${name}`, import.meta.url))]);
const ids = () => {
  let n = 0;
  return () => `img${++n}`;
};

describe.each(['new.apkg', 'legacy.apkg'])('convertAnki %s', (name) => {
  it('makes decks, cards and image ids the way Anki shows them', async () => {
    const out = convertAnki(await readAnkiPackage(fixture(name)), { newId: ids() });
    expect(out.decks).toEqual([
      { key: 'Biology', name: 'Biology' },
      { key: 'Biology\u001fCells', name: 'Cells', parentKey: 'Biology' },
      { key: 'Biology\u001fWords', name: 'Words', parentKey: 'Biology' },
    ]);
    expect(out.mergedDecks).toBe(1);
    expect(out.cards).toHaveLength(313);
    expect(out.skipped).toEqual({ sounds: 1, images: 0, empty: 0, tooLong: 0, overLimit: 0 });
    // Template pictures (named with a leading _) aren't attached to cards.
    expect([...out.images.keys()].sort()).toEqual(['cat.png', 'map of japan.png']);
    const cat = out.images.get('cat.png');

    const find = (front: string) => out.cards.find((c) => c.front === front);
    expect(find('What is a **cell**?')).toMatchObject({ type: 'basic', back: 'The smallest unit of life.\nFound in *every* organism.', deckKey: 'Biology' });
    expect(find(`Photo: ![](img:${cat})`)).toMatchObject({ back: 'A cat & friends' });
    expect(find('Price of a microscope')?.back).toBe('About \\$300, or $x^2$ dollars');
    expect(find('mitochondria')).toMatchObject({ type: 'reversed', back: 'the power plant of the cell' });
    // Optional reversed: reversed when the reverse card exists, basic when it doesn't.
    expect(find('ribosome')?.type).toBe('reversed');
    expect(find('nucleus')?.type).toBe('basic');
    expect(find('Capital of Japan?')).toMatchObject({ type: 'typein', back: 'Tokyo' });
    expect(find('{{c1::Paris}} is the capital of {{c2::France::country}}.')).toMatchObject({
      type: 'cloze',
      back: `![](img:${out.images.get('map of japan.png')}) a map`,
      deckKey: 'Biology\u001fCells',
    });
    expect(find('The {{c1::nucleus}}\nholds DNA')?.back).toBe('');
    // Custom note type: conditional section, hint and furigana; the script is dropped.
    expect(find('猫')?.back).toBe('猫(ねこ)\ncat\nSays __meow__');
    expect(find('犬')?.back).toBe('犬(いぬ)\ndog');
    expect(find('A long card')?.back.split(' ')).toHaveLength(1500);

    const occlusion = out.cards.find((c) => c.type === 'occlusion')!;
    expect(occlusion).toMatchObject({ front: 'Label the cat', back: 'Extra notes', deckKey: 'Biology\u001fCells' });
    expect(occlusion.occlusion).toEqual({ image: 'cat.png', masks: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.4 }], mode: 'hide-all', pixels: false });
  });

  it('stops at the card limit and only keeps pictures of the cards it keeps', async () => {
    const out = convertAnki(await readAnkiPackage(fixture(name)), { newId: ids(), max: 1 });
    expect(out.cards).toHaveLength(1);
    expect(out.skipped.overLimit).toBe(312);
    expect(out.images.size).toBe(0);
    expect(out.decks).toEqual([{ key: 'Biology', name: 'Biology' }]);
  });
});

describe('htmlToMarkup', () => {
  const run = (html: string, media: string[] = []) => {
    const ctx = { image: (src: string) => (media.includes(src) ? `id-${src}` : null), dropped: { sounds: 0, images: 0 } };
    return { text: htmlToMarkup(html, ctx), dropped: ctx.dropped };
  };

  it('keeps styles from tags and inline CSS, once when nested', () => {
    expect(run('<span style="font-weight: bold">a</span> <span style="font-style:italic">b</span> <span style="text-decoration: underline">c</span>').text).toBe(
      '**a** *b* __c__',
    );
    expect(run('<b>x <strong>y</strong> z</b>').text).toBe('**x y z**');
    expect(run('a<b> </b>b<i></i>').text).toBe('a b');
  });

  it('drops hidden content, scripts and buttons', () => {
    expect(run('<div style="display:none">secret <b>x</b></div>shown<script>alert(1)</script><button>Toggle</button>').text).toBe('shown');
  });

  it('turns HTML whitespace, blocks, lists and tables into lines', () => {
    expect(run('one\n   two<div>three</div><ul><li>a</li><li>b</li></ul>').text).toBe('one two\nthree\n• a\n• b');
    expect(run('<table><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table>').text).toBe('a | b\nc | d');
    expect(run('<table>\n <tr>\n  <td>a</td>\n  <td>b</td>\n </tr>\n</table>').text).toBe('a | b');
  });

  it('keeps known pictures, counts missing ones and sounds', () => {
    const r = run('<img src="a.png" alt="A"><img src="https://x.test/b.png"><img src="_bg.png">[sound:s.mp3]', ['a.png']);
    expect(r.text).toBe('![A](img:id-a.png)');
    expect(r.dropped).toEqual({ sounds: 1, images: 1 });
  });

  it('converts MathJax and Anki LaTeX, and escapes other dollars', () => {
    expect(run('\\(a &lt; b\\) costs $5 \\[x^2\\] [$]y[/$] [latex]z[/latex]').text).toBe('$a < b$ costs \\$5 $$x^2$$ $y$ $$z$$');
  });

  it('keeps code lines and indents inside <pre>', () => {
    expect(run('<pre>def f():\n    return 1</pre>after').text).toBe('def f():\n    return 1\nafter');
  });

  it('shows ruby readings in brackets', () => {
    expect(run('<ruby>猫<rp>(</rp><rt>ねこ</rt><rp>)</rp></ruby>').text).toBe('猫(ねこ)');
  });
});

describe('convertAnki edge cases', () => {
  const pkg = (over: Partial<AnkiPackage>): AnkiPackage => ({
    notetypes: new Map(),
    decks: new Map([['1', ['Deep', 'A', 'B', 'C']]]),
    notes: [],
    cards: [],
    media: new Map(),
    readMedia: async () => new Uint8Array(),
    ...over,
  });

  it('renders custom templates and skips empty fronts', () => {
    const out = convertAnki(
      pkg({
        notetypes: new Map([
          ['m', { id: 'm', name: 'Custom', cloze: false, fields: ['Q', 'A'], templates: [{ name: 'c', qfmt: '{{#Q}}Q: {{Q}}{{/Q}}', afmt: '{{FrontSide}}<hr id="answer">{{A}}{{^A}}none{{/A}}' }] }],
        ]),
        notes: [
          { id: 'n1', mid: 'm', fields: ['why', ''] },
          { id: 'n2', mid: 'm', fields: ['', 'x'] },
          { id: 'n3', mid: 'gone', fields: ['a', 'b'] },
        ],
        cards: [
          { id: 'c1', nid: 'n1', did: '1', ord: 0 },
          { id: 'c2', nid: 'n2', did: '1', ord: 0 },
          { id: 'c3', nid: 'n3', did: '1', ord: 0 },
        ],
      }),
      { newId: ids() },
    );
    expect(out.cards).toEqual([{ deckKey: 'Deep\u001fA', type: 'basic', front: 'Q: why', back: 'none' }]);
    expect(out.skipped.empty).toBe(2);
    expect(out.mergedDecks).toBe(1);
  });

  it('drops the question when the answer side repeats it without {{FrontSide}}', () => {
    const out = convertAnki(
      pkg({
        notetypes: new Map([
          ['m', { id: 'm', name: 'Repeat', cloze: false, fields: ['Q', 'A'], templates: [{ name: 'c', qfmt: '<h1>Topic</h1>{{Q}}', afmt: '<h1>Topic</h1>{{Q}}<div>{{A}}</div>' }] }],
        ]),
        notes: [{ id: 'n1', mid: 'm', fields: ['Why?', 'Because.'] }],
        cards: [{ id: 'c1', nid: 'n1', did: '1', ord: 0 }],
      }),
      { newId: ids() },
    );
    expect(out.cards[0]).toMatchObject({ front: 'Topic\nWhy?', back: 'Because.' });
  });

  it('reads pixel-sized occlusion shapes, ellipses and polygons', () => {
    const value =
      '{{c1::image-occlusion:rect:left=10:top=20:width=30:height=40}}{{c2::image-occlusion:ellipse:left=.1:top=.1:rx=.1:ry=.05:oi=1}}{{c3::image-occlusion:polygon:points=0.1,0.1 0.3,0.1 0.2,0.4}}';
    const out = convertAnki(
      pkg({
        notetypes: new Map([['io', { id: 'io', name: 'IO', cloze: true, fields: ['Occlusion', 'Image', 'Header'], templates: [{ name: 'c', qfmt: '{{cloze:Occlusion}}{{Image}}', afmt: '' }] }]]),
        notes: [{ id: 'n', mid: 'io', fields: [value, '<img src="pic.png">', 'Head'] }],
        cards: [{ id: 'c', nid: 'n', did: '1', ord: 0 }],
        media: new Map([['pic.png', '0']]),
      }),
      { newId: ids() },
    );
    const occ = out.cards[0].occlusion!;
    expect(occ.pixels).toBe(true);
    expect(occ.mode).toBe('hide-all');
    expect(occ.masks).toHaveLength(3);
    expect(occ.masks[0]).toEqual({ x: 10, y: 20, w: 30, h: 40 });
    expect(occ.masks[1].w).toBeCloseTo(0.2);
    expect(occ.masks[2]).toEqual({ x: 0.1, y: 0.1, w: expect.closeTo(0.2), h: expect.closeTo(0.3) });
  });
});
