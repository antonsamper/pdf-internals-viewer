import { expect, it } from 'vitest';

import { LINEAR_GROWTH, growth } from './growth';

/** Compares each number with every other one, as a map does whose keys all have the same hash. */
const comparePairs = (numbers: number[]) => {
  let same = 0;

  for (const first of numbers) {
    for (const second of numbers) {
      same += first === second ? 1 : 0;
    }
  }

  return same;
};

const numbersTo = (size: number) => {
  return Array.from({ length: size }, (_, index) => {
    return index;
  });
};

it('passes the limit when the time grows with the square of the size', async () => {
  expect(await growth(16_000, numbersTo, comparePairs)).toBeGreaterThan(LINEAR_GROWTH);
});

it('passes the limit when only the first use of an input takes that long', async () => {
  const used = new WeakSet<number[]>();

  expect(
    await growth(16_000, numbersTo, (numbers) => {
      if (!used.has(numbers)) {
        used.add(numbers);
        comparePairs(numbers);
      }
    })
  ).toBeGreaterThan(LINEAR_GROWTH);
});
