const RANGES_SHOWN = 5;
const list = new Intl.ListFormat('en-GB');

/** "Pages 1, 3 and 5 to 9", from two or more page numbers in order. Pages in more ranges than fit end in a count, such as "9 and 503 more". */
export const pageRanges = (pages: number[]) => {
  const ranges: string[] = [];
  let next = 0;

  while (next < pages.length && ranges.length < RANGES_SHOWN) {
    const first = pages[next];

    while (pages[next + 1] === pages[next] + 1) {
      next++;
    }

    ranges.push(pages[next] > first ? `${first} to ${pages[next]}` : `${first}`);
    next++;
  }

  if (next < pages.length) {
    ranges.push(`${(pages.length - next).toLocaleString('en-US')} more`);
  }

  return `Pages ${list.format(ranges)}`;
};
