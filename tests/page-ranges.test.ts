import { expect, it } from 'vitest';

import { pageRanges } from '../src/lib/page-ranges';

const everyOther = Array.from({ length: 508 }, (_, index) => {
  return 2 * index + 1;
});

it.each([
  [[1, 2], 'Pages 1 to 2'],
  [[1, 3], 'Pages 1 and 3'],
  [[1, 3, 5, 6, 7, 8, 9, 20], 'Pages 1, 3, 5 to 9 and 20'],
  [[1, 3, 5, 7, 1015, 1016], 'Pages 1, 3, 5, 7 and 1015 to 1016'],
  [everyOther, 'Pages 1, 3, 5, 7, 9 and 503 more'],
])('writes %j as "%s"', (pages, text) => {
  expect(pageRanges(pages)).toBe(text);
});
