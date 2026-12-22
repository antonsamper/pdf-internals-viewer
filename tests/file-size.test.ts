import { describe, expect, it } from 'vitest';

import { byteLabel } from '../src/lib/file-size';

describe('byteLabel', () => {
  it('uses the singular for one byte only', () => {
    expect([0, 1, 2, 21].map(byteLabel)).toEqual(['0 bytes', '1 byte', '2 bytes', '21 bytes']);
  });
});
