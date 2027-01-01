import { describe, expect, it } from 'vitest';

import { connectionLabel, keyExplanation } from '../src/lib/pdf/name-labels';

// Every property a plain object inherits, such as __proto__, constructor, toString, hasOwnProperty and valueOf.
const INHERITED = Object.getOwnPropertyNames(Object.prototype);

describe('dictionary key explanations', () => {
  it('explains common keys', () => {
    expect(keyExplanation('MediaBox')).toBe('The page boundary rectangle, measured in PDF user-space units.');
    expect(keyExplanation('Type')).toBe('The kind of object this dictionary describes.');
    for (const key of [
      'Contents',
      'Filter',
      'Font',
      'Kids',
      'Length',
      'Pages',
      'Parent',
      'Prev',
      'Resources',
      'Root',
      'XObject',
      'FT',
      'Ff',
      'V',
      'Subtype',
      'BaseFont',
      'Count',
    ]) {
      expect(keyExplanation(key)).toMatch(/^[A-Z].+\.$/);
    }
  });

  it('has no explanation for other keys, including the names plain objects inherit', () => {
    expect(INHERITED).toEqual(expect.arrayContaining(['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf']));
    for (const name of ['Unknown', '', ...INHERITED]) {
      expect(keyExplanation(name)).toBeUndefined();
    }
  });
});

describe('page-tree connection labels', () => {
  it('puts a plain-language label before common keys', () => {
    expect(connectionLabel('XObject')).toBe('Images & forms · /XObject');
    expect(connectionLabel('ColorSpace')).toBe('Colour spaces · /ColorSpace');
    expect(
      ['Annots', 'Contents', 'ExtGState', 'Font', 'Pattern', 'Resources', 'Shading'].map((key) => {
        return connectionLabel(key);
      })
    ).toEqual([
      'Annotations · /Annots',
      'Content streams · /Contents',
      'Graphics states · /ExtGState',
      'Fonts · /Font',
      'Patterns · /Pattern',
      'Resources · /Resources',
      'Shadings · /Shading',
    ]);
  });

  it('shows a resource by its own name, whatever that is', () => {
    expect(connectionLabel('Font', true)).toBe('/Font');
  });

  it('shows hidden characters in a key as code points, and cuts a long one', () => {
    expect(connectionLabel('F\u202e1')).toBe('/F⟨U+202E⟩1');
    expect(connectionLabel('F'.repeat(5000))).toBe(`/${'F'.repeat(200)}…`);
  });

  it('shows other keys, including the names plain objects inherit, as the bare name', () => {
    for (const name of ['Unknown', ...INHERITED]) {
      expect(connectionLabel(name)).toBe(`/${name}`);
    }
  });
});
