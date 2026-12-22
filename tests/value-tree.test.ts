import { describe, expect, it } from 'vitest';

import { omittedWarning } from '../src/lib/pdf/value-tree';

describe('omittedWarning', () => {
  it('uses the singular for one left-out item only', () => {
    expect(omittedWarning(1, 'this object')).toBe(
      'Properties leave out 1 array item of this object, past the inspection limit of 250,000 items per array and 500,000 values per object. References in it are still indexed.'
    );
    expect(omittedWarning(3000, 'the trailer')).toBe(
      'Properties leave out 3,000 array items of the trailer, past the inspection limit of 250,000 items per array and 500,000 values per object. References in them are still indexed.'
    );
  });
});
