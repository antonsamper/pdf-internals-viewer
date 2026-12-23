import { describe, expect, it } from 'vitest';

import { preparePassword } from '../src/lib/pdf/prepared-password';

const latin1Letters = Array.from({ length: 96 }, (_, index) => {
  return String.fromCharCode(0xa0 + index);
}).join('');

describe('preparePassword', () => {
  it('composes decomposed accents in NFC', () => {
    expect(preparePassword('cafe\u0301', 'nfc')).toBe('caf\u00e9');
  });

  it('keeps every Latin-1 character in NFC, including those SASLprep changes', () => {
    expect(preparePassword(`${latin1Letters}e\u0301`, 'nfc')).toBe(`${latin1Letters}\u00e9`);
    expect(preparePassword('m\u00b2e\u0301', 'saslprep')).toBe('m2\u00e9');
  });

  it('has no SASLprep form for a prohibited character', () => {
    expect(preparePassword('sec\u0007ret', 'saslprep')).toBeUndefined();
  });
});
