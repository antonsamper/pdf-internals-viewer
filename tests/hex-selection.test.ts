import { describe, expect, it } from 'vitest';

import type { ShapeGrid } from '../src/lib/hex-selection';

import { byteGlyph, byteName, groupGap, hexByte, joinRanges, rangePath, selectedColumns, splitOffset } from '../src/lib/hex-selection';

// Round numbers, so a corner reads as a cell: 10px cells, 20px rows, a 12px gap after byte 7 and 2px outside the outer cells.
const grid = (patch: Partial<ShapeGrid> = {}): ShapeGrid => {
  return { cell: 10, columns: 16, firstRow: 0, gap: 12, lastRow: 10, outset: 2, rowHeight: 20, ...patch };
};

/** The corners of each shape in a path. Every corner is a curve whose control point is the corner itself. */
const shapes = (path: string) => {
  return path
    .split('Z')
    .filter(Boolean)
    .map((shape) => {
      return [...shape.matchAll(/Q(\S+) (\S+) /g)].map(([, x, y]) => {
        return [Number(x), Number(y)];
      });
    });
};

const LEFT = 0.5;
const RIGHT = 175.5;

describe('rangePath', () => {
  it('draws whole rows as one box, across the gap between the byte groups', () => {
    expect(shapes(rangePath({ end: 48, start: 16 }, grid()))).toEqual([
      [
        [LEFT, 20.5],
        [RIGHT, 20.5],
        [RIGHT, 59.5],
        [LEFT, 59.5],
      ],
    ]);
  });

  it('steps in where the range starts and ends partway through a row', () => {
    // Column E of row 0 to column 5 of row 3.
    expect(shapes(rangePath({ end: 54, start: 14 }, grid()))).toEqual([
      [
        [154.5, 0.5],
        [RIGHT, 0.5],
        [RIGHT, 59.5],
        [61.5, 59.5],
        [61.5, 79.5],
        [LEFT, 79.5],
        [LEFT, 20.5],
        [154.5, 20.5],
      ],
    ]);
  });

  it('puts the gap on the right side of a range that starts or ends at byte 8', () => {
    expect(shapes(rangePath({ end: 8, start: 4 }, grid()))[0][1]).toEqual([81.5, 0.5]);
    expect(shapes(rangePath({ end: 12, start: 8 }, grid()))[0][0]).toEqual([94.5, 0.5]);
  });

  it('keeps a single byte inside its own cell', () => {
    expect(shapes(rangePath({ end: 4, start: 3 }, grid()))).toEqual([
      [
        [32.5, 0.5],
        [41.5, 0.5],
        [41.5, 19.5],
        [32.5, 19.5],
      ],
    ]);
  });

  it('draws two shapes when neighbouring rows share no column', () => {
    const path = shapes(rangePath({ end: 22, start: 14 }, grid()));

    expect(path).toHaveLength(2);
    expect(path[0][0]).toEqual([154.5, 0.5]);
    expect(path[1][1]).toEqual([61.5, 20.5]);
    expect(shapes(rangePath({ end: 31, start: 14 }, grid()))).toHaveLength(1);
  });

  it('fits an 8-byte row with no gap', () => {
    const narrow = grid({ columns: 8, gap: 0 });

    expect(shapes(rangePath({ end: 16, start: 6 }, narrow))).toEqual([
      [
        [62.5, 0.5],
        [83.5, 0.5],
        [83.5, 39.5],
        [LEFT, 39.5],
        [LEFT, 20.5],
        [62.5, 20.5],
      ],
    ]);
  });

  it('puts the edges of a range that runs out of the rendered rows outside them', () => {
    const [corners] = shapes(rangePath({ end: 16 * 1000 + 3, start: 5 }, grid({ firstRow: 100, lastRow: 110 })));

    expect(corners).toEqual([
      [LEFT, -19.5],
      [RIGHT, -19.5],
      [RIGHT, 219.5],
      [LEFT, 219.5],
    ]);
  });

  it('keeps the step of a range that starts one row above the rendered rows', () => {
    const [corners] = shapes(rangePath({ end: 16 * 102, start: 16 * 99 + 14 }, grid({ firstRow: 100, lastRow: 110 })));

    expect(corners).toContainEqual([154.5, 0.5]);
    expect(corners).toContainEqual([LEFT, 0.5]);
  });

  it('draws nothing for an empty range or one outside the rendered rows', () => {
    const rows = grid({ firstRow: 100, lastRow: 110 });

    expect(rangePath({ end: 5, start: 5 }, grid())).toBe('');
    expect(rangePath({ end: 16 * 99, start: 0 }, rows)).toBe('');
    expect(rangePath({ end: 16 * 120, start: 16 * 111 }, rows)).toBe('');
  });

  it('rounds corners by 4px, and by less where a side is too short', () => {
    expect(rangePath({ end: 32, start: 16 }, grid())).toContain('M0.5 24.5Q0.5 20.5 4.5 20.5');
    expect(rangePath({ end: 4, start: 3 }, grid({ cell: 7 }))).toContain('M23.5 4.5Q23.5 0.5 26.5 0.5');
  });
});

describe('joinRanges', () => {
  it('joins ranges that touch or overlap and keeps separate ones apart', () => {
    expect(
      joinRanges([
        { end: 30, start: 20 },
        { end: 5, start: 0 },
        { end: 9, start: 5 },
        { end: 25, start: 22 },
        { end: 12, start: 12 },
      ])
    ).toEqual([
      { end: 9, start: 0 },
      { end: 30, start: 20 },
    ]);
  });

  it('leaves the given ranges unchanged', () => {
    const ranges = [
      { end: 5, start: 0 },
      { end: 9, start: 5 },
    ];

    joinRanges(ranges);
    expect(ranges[0]).toEqual({ end: 5, start: 0 });
  });
});

describe('selectedColumns', () => {
  it('sets a bit for each selected byte of the row', () => {
    const ranges = [
      { end: 18, start: 10 },
      { end: 33, start: 20 },
    ];

    expect(selectedColumns(ranges, 0, 16)).toBe(0b1111_1100_0000_0000);
    expect(selectedColumns(ranges, 16, 16)).toBe(0b1111_1111_1111_0011);
    expect(selectedColumns(ranges, 32, 16)).toBe(1);
    expect(selectedColumns(ranges, 48, 16)).toBe(0);
  });
});

describe('byte text', () => {
  it('gives each line ending, tab and other unprintable byte its own mark', () => {
    expect([0x0a, 0x0d, 0x09, 0x00, 0x1f, 0x7f, 0x80, 0xff].map(byteGlyph).join('')).toBe('↵␍→·····');
  });

  it('shows printable bytes as they are, a full stop included', () => {
    expect([0x20, 0x2e, 0x41, 0x7e].map(byteGlyph).join('')).toBe(' .A~');
  });

  it('names a byte', () => {
    expect([0x0a, 0x0d, 0x00, 0x1f, 0x20, 0x2f, 0x7e, 0x7f, 0x80].map(byteName)).toEqual([
      'line feed',
      'carriage return',
      'null',
      'unit separator',
      'space',
      '/',
      '~',
      'delete',
      'non-ASCII',
    ]);
  });

  it('writes a byte as two capital hex digits', () => {
    expect([0, 0x0a, 0xff].map(hexByte)).toEqual(['00', '0A', 'FF']);
  });

  it('splits off leading zeros but leaves offset 0 a digit', () => {
    expect(splitOffset('00000150')).toEqual(['00000', '150']);
    expect(splitOffset('00000000')).toEqual(['0000000', '0']);
    expect(splitOffset('12345678')).toEqual(['', '12345678']);
  });

  it('separates the two halves of a 16-byte row only', () => {
    expect([8, 16].map(groupGap)).toEqual([0, 12]);
  });
});
