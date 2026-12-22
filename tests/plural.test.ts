import { describe, expect, it } from 'vitest';

import { plural } from '../src/lib/pdf/plural';

describe('plural', () => {
  it('uses the singular for one only', () => {
    expect(
      [0, 1, 2, 21, 1000].map((value) => {
        return plural(value, 'page');
      })
    ).toEqual(['0 pages', '1 page', '2 pages', '21 pages', '1,000 pages']);
  });

  it('takes a plural that is not the singular with an "s"', () => {
    expect([plural(1, 'entry is', 'entries are'), plural(2, 'entry is', 'entries are')]).toEqual(['1 entry is', '2 entries are']);
  });
});
