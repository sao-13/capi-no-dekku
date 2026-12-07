import { describe, expect, it } from 'vitest';
import { hasMarkup, imageIds, imageToken, parseMarkup, plainText } from './markup';

describe('image tokens', () => {
  it('parse inside text, bold and cloze, and read as their alt text', () => {
    const text = `See ${imageToken('abc-1', 'a cell')} and **${imageToken('abc-2')}** {{c1::${imageToken('abc-3')}}}`;
    expect(parseMarkup(text)[1]).toEqual({ t: 'img', id: 'abc-1', alt: 'a cell' });
    expect(imageIds(text)).toEqual(['abc-1', 'abc-2', 'abc-3']);
    expect(plainText(text)).toBe('See a cell and  ');
    expect(hasMarkup(text)).toBe(true);
  });

  it('leave other exclamation marks and brackets alone', () => {
    expect(parseMarkup('Wow! [not](an image) ![x](https://e.test/a.png)')).toEqual([{ t: 'text', v: 'Wow! [not](an image) ![x](https://e.test/a.png)' }]);
    expect(imageToken('id', 'a ] b\nc')).toBe('![a   b c](img:id)');
  });
});
