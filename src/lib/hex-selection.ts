import type { ByteRange } from '@/lib/pdf/types';

const GROUP_SIZE = 8;

/** Extra pixels between bytes 7 and 8 of a 16-byte row. An 8-byte row has no gap. */
export const groupGap = (columns: number) => {
  return columns > GROUP_SIZE ? 12 : 0;
};

const CONTROL_NAMES = [
  'null',
  'start of heading',
  'start of text',
  'end of text',
  'end of transmission',
  'enquiry',
  'acknowledge',
  'bell',
  'backspace',
  'tab',
  'line feed',
  'vertical tab',
  'form feed',
  'carriage return',
  'shift out',
  'shift in',
  'data link escape',
  'device control 1',
  'device control 2',
  'device control 3',
  'device control 4',
  'negative acknowledge',
  'synchronous idle',
  'end of transmission block',
  'cancel',
  'end of medium',
  'substitute',
  'escape',
  'file separator',
  'group separator',
  'record separator',
  'unit separator',
  'space',
];
const GLYPHS = new Map([
  [0x09, '→'],
  [0x0a, '↵'],
  [0x0d, '␍'],
]);

export const hexByte = (byte: number) => {
  return byte.toString(16).toUpperCase().padStart(2, '0');
};

export const isPrintable = (byte: number) => {
  return byte >= 0x20 && byte <= 0x7e;
};

/** The character that stands for a byte in the text column. */
export const byteGlyph = (byte: number) => {
  return isPrintable(byte) ? String.fromCharCode(byte) : (GLYPHS.get(byte) ?? '·');
};

/** What a byte is called in the status bar: its ASCII name, or the character itself. */
export const byteName = (byte: number) => {
  if (byte > 0x7f) {
    return 'non-ASCII';
  }

  return byte === 0x7f ? 'delete' : (CONTROL_NAMES[byte] ?? String.fromCharCode(byte));
};

/** Splits a padded offset into its leading zeros and the digits that count. Offset 0 keeps its last zero. */
export const splitOffset = (text: string): [zeros: string, digits: string] => {
  const zeros = /^0*(?=.)/.exec(text)?.[0] ?? '';

  return [zeros, text.slice(zeros.length)];
};

/** Sorts the ranges, drops empty ones and joins those that touch or overlap, so each result is one separate shape. */
export const joinRanges = (ranges: ByteRange[]): ByteRange[] => {
  const joined: ByteRange[] = [];
  const sorted = ranges
    .filter((range) => {
      return range.end > range.start;
    })
    .toSorted((a, b) => {
      return a.start - b.start;
    });

  for (const { end, start } of sorted) {
    const last = joined.at(-1);

    if (last && start <= last.end) {
      last.end = Math.max(last.end, end);
    } else {
      joined.push({ end, start });
    }
  }

  return joined;
};

/** One bit per column of a row, set where the byte is inside a range. A number, so an unchanged row can skip rendering. */
export const selectedColumns = (ranges: ByteRange[], rowStart: number, columns: number) => {
  let mask = 0;

  for (const range of ranges) {
    const from = Math.max(0, range.start - rowStart);
    const to = Math.min(columns, range.end - rowStart);

    for (let column = from; column < to; column++) {
      mask |= 1 << column;
    }
  }

  return mask;
};

export interface ShapeGrid {
  columns: number;
  rowHeight: number;
  /** Width of one byte's cell. */
  cell: number;
  /** Extra space before the second group of 8 bytes, from `groupGap`. */
  gap: number;
  /** How far the shape reaches past the first and last cells. The path's x axis starts here. */
  outset: number;
  /** The rendered rows, end exclusive. The path's y axis starts at the first. */
  firstRow: number;
  lastRow: number;
}
type Point = [x: number, y: number];

const roundedPolygon = (points: Point[], radius: number) => {
  const corners = points.map(([x, y], index) => {
    const along = ([towardsX, towardsY]: Point): Point => {
      const length = Math.hypot(towardsX - x, towardsY - y);
      const distance = Math.min(radius, length / 2);

      return [x + ((towardsX - x) / length) * distance, y + ((towardsY - y) / length) * distance];
    };

    const enter = along(points.at(index - 1)!);
    const leave = along(points[(index + 1) % points.length]);

    return `${enter.join(' ')}Q${x} ${y} ${leave.join(' ')}`;
  });

  return `M${corners.join('L')}Z`;
};

/** The pixel edges of the cells. The half pixels keep the 1px outline inside the shape and on whole pixels. */
const shapeEdges = ({ cell, columns, firstRow, gap, outset, rowHeight }: ShapeGrid) => {
  return {
    bottom: (row: number) => {
      return (row + 1 - firstRow) * rowHeight - 0.5;
    },
    left: (column: number) => {
      return column === 0 ? 0.5 : outset + column * cell + (column >= GROUP_SIZE ? gap : 0) + 0.5;
    },
    right: (column: number) => {
      return outset + column * cell + (column > GROUP_SIZE ? gap : 0) + (column === columns ? outset : 0) - 0.5;
    },
    top: (row: number) => {
      return (row - firstRow) * rowHeight + 0.5;
    },
  };
};

/**
 * The rows and columns of a range that get drawn. An end more than a row outside the rendered rows is cut
 * one row past them, where the SVG clips it, so no false edge shows.
 */
const drawnPart = (range: ByteRange, { columns, firstRow, lastRow }: ShapeGrid) => {
  const startRow = Math.floor(range.start / columns);
  const endRow = Math.floor((range.end - 1) / columns);

  if (range.end <= range.start || endRow < firstRow - 1 || startRow > lastRow) {
    return null;
  }

  return {
    bottomRow: Math.min(endRow, lastRow),
    endColumn: endRow > lastRow ? columns : ((range.end - 1) % columns) + 1,
    startColumn: startRow < firstRow - 1 ? 0 : range.start % columns,
    topRow: Math.max(startRow, firstRow - 1),
  };
};

/** SVG path around one range in one column of the hex view. It steps in on a partial first or last row. */
export const rangePath = (range: ByteRange, grid: ShapeGrid, radius = 4) => {
  const part = drawnPart(range, grid);

  if (!part) {
    return '';
  }

  const { columns } = grid;
  const { bottomRow, endColumn, startColumn, topRow } = part;
  const { bottom, left, right, top } = shapeEdges(grid);
  const box = (row: number, from: number, to: number) => {
    return roundedPolygon(
      [
        [left(from), top(row)],
        [right(to), top(row)],
        [right(to), bottom(row)],
        [left(from), bottom(row)],
      ],
      radius
    );
  };

  if (topRow === bottomRow) {
    return box(topRow, startColumn, endColumn);
  }

  // Two rows with no column in common can't join up.
  if (bottomRow === topRow + 1 && endColumn <= startColumn) {
    return box(topRow, startColumn, columns) + box(bottomRow, 0, endColumn);
  }

  const points: Point[] = [
    [left(startColumn), top(topRow)],
    [right(columns), top(topRow)],
  ];

  if (endColumn < columns) {
    points.push([right(columns), bottom(bottomRow - 1)], [right(endColumn), bottom(bottomRow - 1)]);
  }

  points.push([right(endColumn), bottom(bottomRow)], [left(0), bottom(bottomRow)]);
  if (startColumn > 0) {
    points.push([left(0), top(topRow + 1)], [left(startColumn), top(topRow + 1)]);
  }

  return roundedPolygon(points, radius);
};
