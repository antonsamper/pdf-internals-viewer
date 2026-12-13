import { describe, expect, it } from 'vitest';

import { connectionLabel, keyExplanation } from '../src/lib/pdf/name-labels';

// Every property a plain object inherits, such as __proto__, constructor, toString, hasOwnProperty and valueOf.
const INHERITED = Object.getOwnPropertyNames(Object.prototype);

describe('dictionary key explanations', () => {
  it('explains common keys', () => {
    expect(keyExplanation('MediaBox')).toBe('The page boundary rectangle, measured in PDF user-space units.');
    expect(keyExplanation('Type')).toBe('The kind of object this dictionary describes.');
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
  });

  it('shows other keys, including the names plain objects inherit, as the bare name', () => {
    for (const name of ['Unknown', ...INHERITED]) {
      expect(connectionLabel(name)).toBe(`/${name}`);
    }
  });
});
