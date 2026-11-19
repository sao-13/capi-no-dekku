import { describe, expect, it } from 'vitest';
import { detectOptions, parseText, ROW_MAX, type TextOptions } from './textImport';

const TAB: TextOptions = { termSep: 'tab', cardSep: 'newline' };
const cards = (text: string, options: TextOptions) => parseText(text, options).rows.map((r) => [r.front, r.back]);

describe('parseText: CSV, TSV and semicolons', () => {
  it('reads tab and newline', () => {
    expect(cards('cat\tneko\ndog\tinu\n', TAB)).toEqual([
      ['cat', 'neko'],
      ['dog', 'inu'],
    ]);
  });

  it('reads comma CSV with quoted fields holding commas, quotes and newlines', () => {
    const text = 'term,definition\n"a, b","say ""hi"""\n"multi\nline",x\nplain,"y\n\nz"\n';
    const parsed = parseText(text, { termSep: 'comma', cardSep: 'newline' });
    expect(parsed.rows.map((r) => [r.line, r.front, r.back])).toEqual([
      [1, 'term', 'definition'],
      [2, 'a, b', 'say "hi"'],
      [3, 'multi\nline', 'x'],
      [5, 'plain', 'y\n\nz'],
    ]);
  });

  it('reads semicolons', () => {
    expect(cards('one;uno\ntwo;dos', { termSep: 'semicolon', cardSep: 'newline' })).toEqual([
      ['one', 'uno'],
      ['two', 'dos'],
    ]);
  });

  it('ignores extra columns but counts them once', () => {
    const parsed = parseText('a\tb\tc\td\ne\tf\tg\n', TAB);
    expect(parsed.rows.map((r) => [r.front, r.back])).toEqual([
      ['a', 'b'],
      ['e', 'f'],
    ]);
    expect(parsed.extraColumns).toBe(2);
  });
});

describe('parseText: Quizlet custom separators', () => {
  it('splits on " - " and ";" and keeps a definition holding the term separator', () => {
    const text = 'sun - the star at the centre;moon - a rock - it orbits us;\nstar - far sun';
    const parsed = parseText(text, { termSep: { custom: ' - ' }, cardSep: { custom: ';' } });
    expect(parsed.rows.map((r) => [r.line, r.front, r.back])).toEqual([
      [1, 'sun', 'the star at the centre'],
      [1, 'moon', 'a rock - it orbits us'],
      [2, 'star', 'far sun'],
    ]);
  });

  it('splits cards on blank lines', () => {
    const text = 'Q1\tline one\nline two\n\n\n  \nQ2\tA2\n\nQ3\tA3';
    const parsed = parseText(text, { termSep: 'tab', cardSep: 'blankline' });
    expect(parsed.rows.map((r) => [r.line, r.front, r.back])).toEqual([
      [1, 'Q1', 'line one\nline two'],
      [6, 'Q2', 'A2'],
      [8, 'Q3', 'A3'],
    ]);
  });

  it('splits cards on semicolons with a comma between term and definition', () => {
    expect(cards('a,1;b,2, and more;', { termSep: 'comma', cardSep: 'semicolon' })).toEqual([
      ['a', '1'],
      ['b', '2, and more'],
    ]);
  });
});

describe('parseText: Anki plain-text exports', () => {
  const anki = [
    '#separator:tab',
    '#html:true',
    '#guid column:1',
    '#notetype column:2',
    '#deck column:3',
    '#tags column:6',
    'g1\tBasic\tLanguages::Japanese\t<b>neko</b>&nbsp;&amp; co<br>line 2\tcat <img src="cat.jpg"> [sound:meow.mp3]\ttag1',
    'g2\tBasic\tLanguages::Japanese\t<div>inu</div><div>dog</div>\t&lt;not a tag&gt; &quot;x&quot; &#39;y&#39; &#x41;\ttag2',
    'g3\tCloze\tLanguages::Japanese\t{{c1::Tokyo}} is the capital\t\t',
  ].join('\n');

  it('picks the right columns, offers the deck name and converts HTML', () => {
    const options = detectOptions(anki, 'Japanese.txt');
    expect(options).toEqual({ termSep: 'tab', cardSep: 'newline' });
    const parsed = parseText(anki, options);
    expect(parsed.anki).toEqual({ html: true, deckName: 'Japanese', mediaDropped: 2 });
    expect(parsed.extraColumns).toBe(0);
    expect(parsed.rows.map((r) => [r.line, r.type, r.front, r.back])).toEqual([
      [7, 'basic', '**neko** & co\nline 2', 'cat'],
      [8, 'basic', 'inu\ndog', '<not a tag> "x" \'y\' A'],
      [9, 'cloze', '{{c1::Tokyo}} is the capital', ''],
    ]);
  });

  it('turns MathJax into math and escapes bare dollar signs', () => {
    const text = '#separator:comma\n#html:false\nWhat is \\(x^2\\) at 3?,9 and $5\nShow,\\[\\int x\\]\n';
    const parsed = parseText(text, detectOptions(text));
    expect(parsed.rows.map((r) => [r.front, r.back])).toEqual([
      ['What is $x^2$ at 3?', '9 and \\$5'],
      ['Show', '$$\\int x$$'],
    ]);
  });

  it('makes cloze cards from {{c1::...}} and escapes $ outside Anki without touching MathJax', () => {
    const parsed = parseText('{{c1::Paris}} costs $5\t\nprice\t$3 \\(x\\)', TAB);
    expect(parsed.anki).toBeNull();
    expect(parsed.rows.map((r) => [r.type, r.front, r.back])).toEqual([
      ['cloze', '{{c1::Paris}} costs \\$5', ''],
      ['basic', 'price', '\\$3 \\(x\\)'],
    ]);
  });

  it('detects Anki HTML without headers', () => {
    const parsed = parseText('a<br>b\tc', TAB);
    expect(parsed.anki).toEqual({ html: true, mediaDropped: 0 });
    expect(parsed.rows[0].front).toBe('a\nb');
  });

  it('reads named and literal #separator values', () => {
    expect(detectOptions('#separator:pipe\na|b')).toEqual({ termSep: { custom: '|' }, cardSep: 'newline' });
    expect(detectOptions('#separator:semicolon\na;b')).toEqual({ termSep: 'semicolon', cardSep: 'newline' });
    expect(cards('#separator:Pipe\n#html:false\na|b', { termSep: { custom: '|' }, cardSep: 'newline' })).toEqual([['a', 'b']]);
  });
});

describe('parseText: cleanup and limits', () => {
  it('strips a BOM, reads CRLF and skips empty lines', () => {
    const parsed = parseText('﻿a\tb\r\n\r\n   \r\nc\td\re\tf', TAB);
    expect(parsed.rows.map((r) => [r.line, r.front, r.back])).toEqual([
      [1, 'a', 'b'],
      [4, 'c', 'd'],
      [5, 'e', 'f'],
    ]);
    expect(parsed.unreadable).toEqual([]);
  });

  it('reports empty fronts, empty backs and over-long fields with their line numbers', () => {
    const long = 'x'.repeat(20001);
    const parsed = parseText(`\tno front\nno back\t\nok\tfine\nno tab here\n${long}\ty`, TAB);
    expect(parsed.rows.map((r) => r.front)).toEqual(['ok']);
    expect(parsed.unreadable).toEqual([
      { line: 1, reason: 'empty-front' },
      { line: 2, reason: 'empty-back' },
      { line: 4, reason: 'empty-back' },
      { line: 5, reason: 'too-long' },
    ]);
  });

  it(`stops at ${ROW_MAX} cards`, () => {
    const text = Array.from({ length: ROW_MAX + 3 }, (_, i) => `q${i}\ta${i}`).join('\n');
    const parsed = parseText(text, TAB);
    expect(parsed.rows).toHaveLength(ROW_MAX);
    expect(parsed.unreadable).toEqual([
      { line: ROW_MAX + 1, reason: 'too-many' },
      { line: ROW_MAX + 2, reason: 'too-many' },
      { line: ROW_MAX + 3, reason: 'too-many' },
    ]);
  });
});

describe('detectOptions', () => {
  it('lets Anki headers win', () => {
    expect(detectOptions('#separator:comma\na,b\tc', 'x.tsv')).toEqual({ termSep: 'comma', cardSep: 'newline' });
  });
  it('picks tab when the text has a tab', () => {
    expect(detectOptions('a\tb', 'list.csv')).toEqual({ termSep: 'tab', cardSep: 'newline' });
  });
  it('picks comma for a .csv file', () => {
    expect(detectOptions('a,b', 'list.CSV')).toEqual({ termSep: 'comma', cardSep: 'newline' });
  });
  it('falls back to tab and newline', () => {
    expect(detectOptions('a,b')).toEqual({ termSep: 'tab', cardSep: 'newline' });
    expect(detectOptions('')).toEqual({ termSep: 'tab', cardSep: 'newline' });
  });
});
