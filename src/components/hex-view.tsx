import type { ComponentProps, CSSProperties, FormEvent, KeyboardEvent, Ref, RefObject } from 'react';

import { ArrowDownToLine, Check, Copy, FileCode2 } from 'lucide-react';
import { memo, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';

import type { ByteRange } from '@/lib/pdf/types';
import type { ScrollPosition } from '@/lib/scroll-restoration';

import { HexStatus } from '@/components/hex-status';
import { Button } from '@/components/ui/button';
import { byteLabel } from '@/lib/file-size';
import { byteGlyph, groupGap, hexByte, isPrintable, joinRanges, rangePath, selectedColumns, splitOffset } from '@/lib/hex-selection';
import { cn } from '@/lib/utils';

// The range outline is drawn in pixels, so the column widths live here and reach the classes as CSS variables.
const WIDE = { byte: 23, offset: 67, text: 8 };
const COMPACT = { byte: 22, offset: 59, text: 7 };
/** How far the range outline reaches past the first and last cell of a row. */
const BYTE_OUTSET = 2;
const TEXT_OUTSET = 4;
// Same range as `max-w400:`, which tightens the column gaps.
const COMPACT_QUERY = '(width < 401px)';

const subscribeToCompact = (onChange: () => void) => {
  const query = window.matchMedia(COMPACT_QUERY);

  query.addEventListener('change', onChange);

  return () => {
    return query.removeEventListener('change', onChange);
  };
};

const useColumnWidths = () => {
  const compact = useSyncExternalStore(
    subscribeToCompact,
    () => {
      return window.matchMedia(COMPACT_QUERY).matches;
    },
    () => {
      return false;
    }
  );

  return compact ? COMPACT : WIDE;
};

/** The offset, bytes and text columns, shared by the column heading, the range outline and every row. Below 401px the columns tighten. */
const HexGrid = ({ className, ...props }: ComponentProps<'div'>) => {
  return (
    <div
      className={cn(
        'grid items-center gap-x-3.25',
        'grid-cols-[var(--hex-offset)_calc(var(--hex-columns)*var(--hex-byte)+var(--hex-gap))_calc(var(--hex-columns)*var(--hex-text))]',
        'px-3.5 whitespace-nowrap',
        'max-w400:gap-x-1.75 max-w400:px-2.25',
        className
      )}
      {...props}
    />
  );
};

// A row renders a button and a text cell per byte, so these class lists stay module constants: they are merged once, not once per cell.
const HEX_BYTE = cn(
  'h-[22px] w-(--hex-byte) shrink-0 text-center nth-9:ml-(--hex-gap)',
  'rounded-[4px] border-0 bg-transparent text-foreground',
  // Inside the cell, so the ring never covers a neighbouring byte.
  'focus-visible:-outline-offset-2'
);
const HEX_BYTE_HOVER = 'hover:bg-accent hover:text-accent-foreground hover:shadow-[inset_0_0_0_1px_var(--border)]';
// Forced colours would replace the violet fill. Opting out also stops the browser painting a page-coloured box behind the character.
const CURSOR_FORCED = 'forced-colors:bg-[Highlight] forced-colors:text-[HighlightText] forced-colors:forced-color-adjust-none';
const BYTE_CLASS = {
  cursor: cn(
    HEX_BYTE,
    'bg-byte-cursor text-byte-cursor-foreground focus-visible:outline-byte-cursor-foreground',
    CURSOR_FORCED,
    'forced-colors:focus-visible:outline-[HighlightText]'
  ),
  muted: cn(HEX_BYTE, HEX_BYTE_HOVER, 'text-muted-foreground'),
  plain: cn(HEX_BYTE, HEX_BYTE_HOVER),
  range: cn(HEX_BYTE, HEX_BYTE_HOVER, 'text-byte-range-foreground'),
};
const TEXT_CELL = 'flex h-[22px] w-(--hex-text) shrink-0 items-center justify-center rounded-[3px]';
const TEXT_CLASS = {
  cursor: cn(TEXT_CELL, 'bg-byte-cursor text-byte-cursor-foreground', CURSOR_FORCED),
  muted: cn(TEXT_CELL, 'text-muted-foreground'),
  plain: TEXT_CELL,
  range: cn(TEXT_CELL, 'text-byte-range-foreground'),
  rangeMuted: cn(TEXT_CELL, 'text-byte-range-muted'),
};

const byteClass = (byte: number, isCursor: boolean, selected: boolean) => {
  if (isCursor) {
    return BYTE_CLASS.cursor;
  }

  if (selected) {
    return BYTE_CLASS.range;
  }

  return byte === 0 ? BYTE_CLASS.muted : BYTE_CLASS.plain;
};

const textClass = (byte: number, isCursor: boolean, selected: boolean) => {
  if (isCursor) {
    return TEXT_CLASS.cursor;
  }

  if (isPrintable(byte)) {
    return selected ? TEXT_CLASS.range : TEXT_CLASS.plain;
  }

  return selected ? TEXT_CLASS.rangeMuted : TEXT_CLASS.muted;
};

const rowStart = (current: number, columns: number) => {
  return Math.floor(current / columns) * columns;
};

type CursorMove = (current: number, columns: number, length: number, modified: boolean) => number | 'select';
const CURSOR_MOVES = new Map<string, CursorMove>([
  [
    'ArrowLeft',
    (current) => {
      return current - 1;
    },
  ],
  [
    'ArrowRight',
    (current) => {
      return current + 1;
    },
  ],
  [
    'ArrowUp',
    (current, columns) => {
      return current - columns;
    },
  ],
  [
    'ArrowDown',
    (current, columns) => {
      return current + columns;
    },
  ],
  [
    'Home',
    (current, columns, _length, modified) => {
      return modified ? 0 : rowStart(current, columns);
    },
  ],
  [
    'End',
    (current, columns, length, modified) => {
      return modified ? length - 1 : Math.min(length - 1, rowStart(current, columns) + columns - 1);
    },
  ],
  [
    'Enter',
    () => {
      return 'select';
    },
  ],
  [
    ' ',
    () => {
      return 'select';
    },
  ],
]);
const cursorMove = (event: KeyboardEvent<HTMLDivElement>, current: number, columns: number, length: number): number | 'select' | null => {
  return CURSOR_MOVES.get(event.key)?.(current, columns, length, event.ctrlKey || event.metaKey) ?? null;
};

/** Another file can be shorter than the last cursor position, which is cleared only after the first render. */
const cursorWithin = (cursor: number | null, length: number) => {
  return cursor !== null && cursor < length ? cursor : null;
};

/**
 * `id` when the selected byte is outside the rendered rows, which hold the bytes from `start` up to `end`. A byte in view
 * gets none: the status bar reads out each move, and a description that changed with it could be read out too.
 */
const scrolledAwayId = (id: string, cursor: number | null, start: number, end: number) => {
  return cursor !== null && (cursor < start || cursor >= end) ? id : undefined;
};

/** The selected span: the given range, or the byte under the cursor. */
const selectionBounds = (length: number, range: ByteRange | undefined, cursor: number | null) => {
  const start = Math.max(0, Math.min(length, range?.start ?? cursor ?? 0));
  const end = Math.max(start, Math.min(length, range?.end ?? (cursor === null ? 0 : cursor + 1)));

  return { end, start };
};

/** What is selected. `parts` are the ranges to outline, and stay empty when only the byte under the cursor is selected. */
const currentSelection = (length: number, { range, ranges }: Pick<HexViewProps, 'range' | 'ranges'>, cursor: number | null) => {
  const bounds = selectionBounds(length, range, cursor);
  const parts = ranges ?? (range ? [bounds] : []);
  const selectedLength = (ranges ?? [bounds]).reduce((sum, part) => {
    return sum + part.end - part.start;
  }, 0);

  return { ...bounds, parts, selectedLength };
};

/** A byte click, until the step it leads to has rendered, with where the grid was on the screen and how far it was scrolled. */
type LocalSelection = { bottom: number; bytes: Uint8Array; offset: number; scrollTop: number; top: number };

/** Whether a byte click selected the object around it, so the view keeps its place instead of jumping to the object's start. */
const keepsLocalSelection = (local: LocalSelection | null, bytes: Uint8Array, range: { start?: number; end?: number }) => {
  return (
    local?.bytes === bytes &&
    range.start !== undefined &&
    range.end !== undefined &&
    local.offset >= range.start &&
    local.offset < range.end
  );
};

type SavedScroll = NonNullable<ScrollPosition['current']>;
/** Whether the saved scroll position was taken with a different number of byte columns. */
const reflows = (saved: SavedScroll | undefined, columns: number): saved is SavedScroll & { byteColumns: number } => {
  return saved?.byteColumns !== undefined && saved.byteColumns !== columns;
};

/**
 * Pixel positions refer to different bytes in the 8- and 16-column grids, so this keeps the first visible byte at the
 * top, aligned to a complete row.
 */
const reflowedScrollTop = (saved: { byteColumns: number; top: number }, columns: number) => {
  return Math.floor(((saved.top / ROW_HEIGHT) * saved.byteColumns) / columns) * ROW_HEIGHT;
};

const nextScrollTop = (
  saved: SavedScroll | undefined,
  columns: number,
  reveal: boolean,
  length: number,
  rangeStart: number | undefined
) => {
  const start = Math.max(0, Math.min(length - 1, rangeStart ?? 0));
  const rangeTop = Math.floor(start / columns) * ROW_HEIGHT;

  if (reveal) {
    return rangeTop;
  }

  if (reflows(saved, columns)) {
    return reflowedScrollTop(saved, columns);
  }

  return saved?.top ?? rangeTop;
};

const storeScroll = (position: ScrollPosition, columns: number, element: HTMLElement) => {
  position.current = {
    byteColumns: columns,
    left: element.scrollLeft,
    top: element.scrollTop,
  };
};

const HexToolbar = ({
  canCopy,
  copying,
  decimal,
  onCopy,
  onToggleDecimal,
  title,
}: {
  canCopy: boolean;
  copying: boolean;
  decimal: boolean;
  onCopy: () => void;
  onToggleDecimal: () => void;
  title: string;
}) => {
  return (
    <div className="flex h-10.5 min-h-10.5 shrink-0 items-center justify-between gap-2 border-b px-3.5">
      <div className="flex items-center gap-2 text-small font-semibold">
        <FileCode2 aria-hidden="true" size={15} />
        <span>{title}</span>
      </div>
      <div className="flex items-center gap-0.75">
        <Button
          size="xs"
          variant="ghost"
          onClick={onToggleDecimal}
          aria-label={`Offsets in ${decimal ? 'decimal' : 'hexadecimal'}; switch to ${decimal ? 'hexadecimal' : 'decimal'}`}
          title="Change offset display"
        >
          {decimal ? 'DEC' : 'HEX'}
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          onClick={onCopy}
          disabled={!canCopy}
          aria-label="Copy selected bytes as hexadecimal"
          title="Copy selected bytes (up to 64 KiB)"
        >
          {copying ? <Check /> : <Copy />}
        </Button>
      </div>
    </div>
  );
};

const HexJumpForm = ({
  disabled,
  id,
  onChange,
  onSubmit,
  value,
}: {
  disabled: boolean;
  id: string;
  onChange: (value: string) => void;
  onSubmit: (event: FormEvent) => void;
  value: string;
}) => {
  return (
    <form className="flex items-center gap-2 border-b px-3.5 py-2.25 text-detail" onSubmit={onSubmit}>
      <label className="whitespace-nowrap text-muted-foreground" htmlFor={id}>
        Go to offset
      </label>
      <input
        className={cn(
          'w-full min-w-10 px-1.75 py-1 font-mono text-detail',
          'bg-background text-foreground placeholder:text-muted-foreground',
          'rounded-[5px] border border-border',
          'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'
        )}
        id={id}
        value={value}
        onChange={(event) => {
          return onChange(event.target.value);
        }}
        placeholder="Decimal or 0x…"
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        aria-describedby={`${id}-help`}
      />
      <Button size="icon-xs" variant="ghost" type="submit" disabled={disabled} aria-label="Jump to offset">
        <ArrowDownToLine />
      </Button>
      <span id={`${id}-help`} className="sr-only">
        Enter a decimal offset or hexadecimal prefixed with 0x.
      </span>
    </form>
  );
};

const OffsetCell = ({ decimal, offset, selected }: { decimal: boolean; offset: number; selected: boolean }) => {
  const [zeros, digits] = splitOffset((decimal ? offset.toString() : offset.toString(16).toUpperCase()).padStart(8, '0'));

  return (
    <span className="text-caption leading-[normal] text-muted-foreground select-text">
      <span className="opacity-70">{zeros}</span>
      <span className={selected ? 'font-bold text-byte-cursor' : undefined}>{digits}</span>
    </span>
  );
};

/**
 * Focus would be lost with a byte whose row scrolls away, so the grid takes it. React cleans up a ref while its element
 * is still on the page.
 */
const keepFocusInGrid = (row: HTMLDivElement | null) => {
  return () => {
    if (row?.contains(document.activeElement)) {
      row.closest<HTMLElement>('[data-hex-viewport]')?.focus({ preventScroll: true });
    }
  };
};

// Scrolling renders the view on every frame. A row whose props haven't changed is skipped, so only the rows that come into view render.
const HexRow = memo(function HexRow({
  bytes,
  columns,
  cursorColumn,
  decimal,
  row,
  selected,
  onSelect,
}: {
  bytes: Uint8Array;
  columns: number;
  /** The selected byte's column, or -1 when it is in another row. */
  cursorColumn: number;
  decimal: boolean;
  row: number;
  /** One bit per column, from `selectedColumns`. */
  selected: number;
  onSelect: (position: number) => void;
}) {
  const offset = row * columns;
  const rowBytes = Array.from(bytes.subarray(offset, offset + columns));

  return (
    <HexGrid
      ref={keepFocusInGrid}
      className={cn(
        'absolute left-0 font-mono text-detail leading-[normal] tabular-nums',
        // The hover tint sits below the range shape, which is drawn behind the rows.
        'before:absolute before:inset-0 before:-z-10 hover:before:bg-muted'
      )}
      style={{ height: ROW_HEIGHT, top: row * ROW_HEIGHT }}
    >
      <OffsetCell decimal={decimal} offset={offset} selected={cursorColumn >= 0} />
      <span className="flex">
        {rowBytes.map((byte, column) => {
          const position = offset + column;
          const isCursor = column === cursorColumn;
          const isSelected = (selected & (1 << column)) !== 0;

          return (
            <button
              key={position}
              tabIndex={-1}
              type="button"
              className={byteClass(byte, isCursor, isSelected)}
              data-cursor={isCursor ? '' : undefined}
              data-hex-byte=""
              data-selected={isSelected ? '' : undefined}
              onClick={() => {
                return onSelect(position);
              }}
              aria-current={isCursor ? 'true' : undefined}
              aria-label={`Offset ${position}, byte ${hexByte(byte)}`}
              title={`${position} / 0x${position.toString(16).toUpperCase()}`}
            >
              {hexByte(byte)}
            </button>
          );
        })}
      </span>
      <span className="flex" aria-hidden="true">
        {rowBytes.map((byte, column) => {
          const isCursor = column === cursorColumn;

          return (
            <span
              key={offset + column}
              className={textClass(byte, isCursor, (selected & (1 << column)) !== 0)}
              data-cursor={isCursor ? '' : undefined}
              data-hex-text=""
            >
              {byteGlyph(byte)}
            </span>
          );
        })}
      </span>
    </HexGrid>
  );
});

const HexColumnHead = ({ columns, cursor, ref }: { columns: number; cursor: number | null; ref: Ref<HTMLDivElement> }) => {
  return (
    // Scrolled sideways together with the rows, so the extra right padding covers their scrollbar.
    <div ref={ref} className="shrink-0 overflow-hidden border-b" data-hex-head="" aria-hidden="true">
      <HexGrid className="min-w-max py-2.25 pr-8 text-micro leading-[normal] text-muted-foreground">
        <span>Offset</span>
        <span className="flex font-mono">
          {Array.from({ length: columns }, (_, column) => {
            const selected = cursor !== null && cursor % columns === column;

            return (
              <span
                className={cn('w-(--hex-byte) shrink-0 text-center nth-9:ml-(--hex-gap)', selected && 'font-bold text-byte-cursor')}
                key={column}
              >
                {column.toString(16).toUpperCase()}
              </span>
            );
          })}
        </span>
        <span>Text</span>
      </HexGrid>
    </div>
  );
};

/** The outlines of the selected ranges, drawn once behind the rows so no seams show between cells. */
const RangeShapes = ({
  columns,
  firstRow,
  lastRow,
  ranges,
  widths,
}: {
  columns: number;
  firstRow: number;
  lastRow: number;
  ranges: ByteRange[];
  widths: typeof WIDE;
}) => {
  const height = (lastRow - firstRow) * ROW_HEIGHT;
  const shape = (cell: number, gap: number, outset: number) => {
    const grid = { cell, columns, firstRow, gap, lastRow, outset, rowHeight: ROW_HEIGHT };

    return (
      <svg style={{ marginInline: -outset }} width={columns * cell + gap + outset * 2} height={height}>
        <path
          className="fill-byte-range stroke-byte-range-outline"
          d={ranges
            .map((range) => {
              return rangePath(range, grid);
            })
            .join('')}
        />
      </svg>
    );
  };

  return (
    <HexGrid
      className="pointer-events-none absolute left-0 -z-5"
      style={{ height, top: firstRow * ROW_HEIGHT }}
      data-hex-range=""
      aria-hidden="true"
    >
      <span />
      {shape(widths.byte, groupGap(columns), BYTE_OUTSET)}
      {shape(widths.text, 0, TEXT_OUTSET)}
    </HexGrid>
  );
};

const hexText = (bytes: Uint8Array, ranges: HexViewProps['ranges'], start: number, end: number) => {
  return Array.from(
    ranges
      ? Uint8Array.from(
          ranges.flatMap((part) => {
            return Array.from(bytes.subarray(part.start, part.end));
          })
        )
      : bytes.subarray(start, end),
    (byte) => {
      return hexByte(byte);
    }
  ).join(' ');
};

const HexRows = ({
  bytes,
  columns,
  cursor,
  decimal,
  firstRow,
  lastRow,
  ranges,
  totalRows,
  widths,
  onSelect,
}: Pick<ComponentProps<typeof HexRow>, 'bytes' | 'columns' | 'decimal' | 'onSelect'> &
  ComponentProps<typeof RangeShapes> & { cursor: number | null; totalRows: number }) => {
  if (!bytes.length) {
    return (
      <div
        className={cn(
          'flex h-full min-h-45 flex-col items-center justify-center gap-2.5 p-6.25',
          'text-center text-small text-muted-foreground'
        )}
      >
        <FileCode2 size={24} aria-hidden="true" />
        <p>Open a PDF to inspect its bytes.</p>
      </div>
    );
  }

  const visible = ranges.filter((range) => {
    return range.end > (firstRow - 1) * columns && range.start < (lastRow + 1) * columns;
  });

  return (
    <div className="relative isolate min-w-max" data-hex-spacer="" style={{ height: totalRows * ROW_HEIGHT }}>
      {visible.length > 0 && <RangeShapes columns={columns} firstRow={firstRow} lastRow={lastRow} ranges={visible} widths={widths} />}
      {Array.from({ length: Math.max(0, lastRow - firstRow) }, (_row, index) => {
        const row = firstRow + index;
        const offset = row * columns;

        return (
          <HexRow
            key={offset}
            bytes={bytes}
            columns={columns}
            cursorColumn={cursor !== null && Math.floor(cursor / columns) === row ? cursor - offset : -1}
            decimal={decimal}
            row={row}
            selected={selectedColumns(visible, offset, columns)}
            onSelect={onSelect}
          />
        );
      })}
    </div>
  );
};

const HexScrollArea = (props: Pick<ComponentProps<'div'>, 'aria-describedby' | 'children' | 'onKeyDown' | 'onScroll' | 'ref'>) => {
  return (
    <div
      className={cn(
        'peer relative min-w-0 flex-1 overflow-auto',
        '[scrollbar-gutter:stable] outline-none',
        'focus-visible:rounded-[4px] data-keyboard:rounded-[4px]'
      )}
      data-hex-viewport=""
      tabIndex={0}
      role="region"
      aria-label="Hexadecimal bytes. Use arrow keys to move; Enter to inspect the object containing the byte."
      {...props}
    />
  );
};

/** The rows, the range and overlay scrollbars all paint over the scroll area's own outline, so its focus ring is drawn above it. */
const HexFocusRing = () => {
  return (
    <div
      className={cn(
        'pointer-events-none absolute inset-0',
        'rounded-[4px] -outline-offset-2',
        'peer-focus-visible:outline-2 peer-focus-visible:outline-ring',
        'peer-data-keyboard:outline-2 peer-data-keyboard:outline-ring',
        // Set while the bytes have focus only so that Page Down scrolls them.
        'peer-data-scroll-target:outline-none'
      )}
      data-hex-focus-ring=""
      aria-hidden="true"
    />
  );
};

const spanOf = (start: number | undefined, end: number | undefined): ByteRange | null => {
  return start === undefined || end === undefined ? null : { end, start };
};

/** The top and bottom of the selected rows, in pixels from the first row. */
type SelectedRows = { bottom: number; top: number };

const rowsOf = ({ end, start }: ByteRange, columns: number): SelectedRows => {
  return { bottom: Math.ceil(end / columns) * ROW_HEIGHT, top: Math.floor(start / columns) * ROW_HEIGHT };
};

const firstRowInView = (rows: SelectedRows, scrollTop: number, height: number) => {
  return rows.top < scrollTop + height && rows.top + ROW_HEIGHT > scrollTop;
};

/**
 * The least scrolling that keeps the selected rows in view when the grid gets shorter. A selection that still fits,
 * or that was scrolled out of view, moves nothing. One too long to fit only keeps its first row.
 */
const scrollTopAfterShrink = (rows: SelectedRows, scrollTop: number, oldHeight: number, height: number) => {
  if (!firstRowInView(rows, scrollTop, oldHeight)) {
    return scrollTop;
  }

  const bottom = rows.bottom <= scrollTop + oldHeight ? rows.bottom : rows.top + ROW_HEIGHT;

  return Math.max(scrollTop, Math.min(rows.top, bottom - height));
};

/**
 * The scroll position once the rows hold a different number of bytes. Selected rows that were in view stay in view.
 * Ones that were scrolled out of view don't change the position.
 */
const scrollTopAfterReflow = (
  saved: { byteColumns: number; top: number },
  columns: number,
  selected: ByteRange | null,
  oldHeight: number,
  height: number
) => {
  const top = reflowedScrollTop(saved, columns);
  const oldRows = selected && rowsOf(selected, saved.byteColumns);

  if (!oldRows || !firstRowInView(oldRows, saved.top, oldHeight)) {
    return top;
  }

  const rows = rowsOf(selected, columns);
  const bottom = oldRows.bottom <= saved.top + oldHeight ? rows.bottom : rows.top + ROW_HEIGHT;

  return Math.min(rows.top, Math.max(top, bottom - height));
};

/**
 * Keeps the selected rows in view when the status bar wraps, or anything else makes the grid shorter. `status` is what
 * the bar shows, to check the height as soon as it changes. The returned ref follows the cursor; set it when a range is
 * selected instead.
 */
const useSelectionInView = (
  viewportRef: RefObject<HTMLDivElement | null>,
  cursor: number | null,
  columnsRef: RefObject<number>,
  status: string
) => {
  const selectedRef = useRef<ByteRange | null>(null);
  const keepInViewRef = useRef<(() => void) | undefined>(undefined);

  useEffect(() => {
    const element = viewportRef.current;

    if (!element) {
      return;
    }

    let oldHeight = element.clientHeight;
    let pressed = false;
    let frame: number | undefined;

    const keepInView = () => {
      const height = element.clientHeight;

      // A hidden pane has no height. Moving the bytes under a held press would make its click miss.
      if (!height || pressed) {
        return;
      }

      if (selectedRef.current && height < oldHeight) {
        const rows = rowsOf(selectedRef.current, columnsRef.current);

        element.scrollTop = scrollTopAfterShrink(rows, element.scrollTop, oldHeight, height);
      }

      oldHeight = height;
    };

    // Only a press on a byte has a click to protect. One on the scrollbar may never report its release.
    const press = (event: PointerEvent) => {
      pressed = event.target instanceof Element && event.target.closest('[data-hex-byte]') !== null;
    };

    const release = () => {
      if (pressed) {
        pressed = false;
        // The click comes after the release and is still aimed at the old position.
        frame = requestAnimationFrame(keepInView);
      }
    };

    const observer = new ResizeObserver(keepInView);

    keepInViewRef.current = keepInView;
    observer.observe(element);
    element.addEventListener('pointerdown', press);
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);

    return () => {
      observer.disconnect();
      element.removeEventListener('pointerdown', press);
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
      if (frame !== undefined) {
        cancelAnimationFrame(frame);
      }
    };
  }, [columnsRef, viewportRef]);

  useLayoutEffect(() => {
    if (cursor !== null) {
      selectedRef.current = { end: cursor + 1, start: cursor };
    }
  }, [cursor]);

  // The observer misses a bar that unwraps and wraps again between two frames, as held arrow keys can make it do.
  useLayoutEffect(() => {
    keepInViewRef.current?.();
  }, [status]);

  return selectedRef;
};

const columnsFor = (width: number) => {
  return width >= 650 ? 16 : 8;
};

/** The size and scroll position of the scrolling element, which decide the columns and the rendered rows. */
const useViewport = (viewportRef: RefObject<HTMLDivElement | null>) => {
  const [viewport, setViewport] = useState({ height: 500, top: 0, width: 600 });
  const columns = columnsFor(viewport.width);
  const columnsRef = useRef(columns);

  useLayoutEffect(() => {
    columnsRef.current = columns;
  }, [columns]);

  useEffect(() => {
    const viewportElement = viewportRef.current;

    if (!viewportElement) {
      return;
    }

    const observer = new ResizeObserver(([entry]) => {
      if (!entry) {
        return;
      }

      setViewport((current) => {
        return {
          ...current,
          // Not `contentRect`, which can be a fraction shorter: the bottom row would then count as cut off.
          height: viewportElement.clientHeight,
          width: entry.contentRect.width,
        };
      });
    });

    observer.observe(viewportElement);

    return () => {
      return observer.disconnect();
    };
  }, [viewportRef]);

  return { columns, columnsRef, setViewport, viewport };
};

/**
 * Moves the scroll position to the same bytes when the number of columns changes. The selection isn't new, so it stays,
 * and so does keyboard focus on a byte, although its button is replaced.
 */
const useColumnReflow = (
  viewportRef: RefObject<HTMLDivElement | null>,
  { columns, columnsRef, setViewport, viewport }: ReturnType<typeof useViewport>,
  selectedRef: RefObject<ByteRange | null>,
  scrollPositionRef: ScrollPosition
) => {
  const { height } = viewport;
  const oldHeightRef = useRef(height);
  const byteFocusedRef = useRef(false);

  useLayoutEffect(() => {
    const element = viewportRef.current;
    const saved = scrollPositionRef.current;

    if (!element || !reflows(saved, columns)) {
      return;
    }

    element.scrollTop = scrollTopAfterReflow(saved, columns, selectedRef.current, oldHeightRef.current, element.clientHeight);
    storeScroll(scrollPositionRef, columns, element);

    setViewport((current) => {
      return { ...current, top: element.scrollTop };
    });

    if (!byteFocusedRef.current) {
      return;
    }

    byteFocusedRef.current = false;

    // The rows at the new scroll position render before the next frame.
    const frame = requestAnimationFrame(() => {
      if (document.activeElement === element) {
        element.querySelector<HTMLElement>('button[data-cursor]')?.focus({ preventScroll: true });
      }
    });

    return () => {
      return cancelAnimationFrame(frame);
    };
  }, [columns, scrollPositionRef, selectedRef, setViewport, viewportRef]);

  // After the reflow, which needs the height from before it.
  useLayoutEffect(() => {
    oldHeightRef.current = height;
  }, [height]);

  useEffect(() => {
    const element = viewportRef.current;

    if (!element) {
      return;
    }

    // Focus would be lost with the old button, so the grid holds it until the new one is there.
    const observer = new ResizeObserver(([entry]) => {
      const focused = document.activeElement;

      if (
        entry &&
        columnsFor(entry.contentRect.width) !== columnsRef.current &&
        focused?.hasAttribute('data-hex-byte') &&
        element.contains(focused)
      ) {
        byteFocusedRef.current = true;
        element.focus({ preventScroll: true });
      }
    });

    observer.observe(element);

    return () => {
      return observer.disconnect();
    };
  }, [columnsRef, viewportRef]);
};

const scrollRowIntoView = (element: HTMLElement, row: number) => {
  const top = row * ROW_HEIGHT;

  if (top < element.scrollTop) {
    element.scrollTop = top;
  } else if (top + ROW_HEIGHT > element.scrollTop + element.clientHeight) {
    element.scrollTop = top + ROW_HEIGHT - element.clientHeight;
  }
};

/**
 * A byte click can close a page-text match, and the grid then moves up into the space its note leaves. This scrolls by the
 * same distance, so the rows stay still. They move only if the status bar wrapped as well and would cover the byte.
 */
const keepRowsInPlace = (element: HTMLElement, click: LocalSelection | null, columns: number) => {
  const { bottom, top } = element.getBoundingClientRect();

  if (!click || top === click.top) {
    return;
  }

  // From the position at the click: a taller grid can't scroll as far, so the browser may have changed it since.
  element.scrollTop = click.scrollTop + top - click.top;

  if (bottom < click.bottom) {
    scrollRowIntoView(element, Math.floor(click.offset / columns));
  }
};

/**
 * Page Up and Page Down use the browser's own smooth scroll. It carries on when an arrow key selects a byte, and in
 * Chromium setting `scrollTop` doesn't stop it, so for a while after that key each step is corrected to keep the byte
 * in view. A time limit ends that because `scrollend` can't: Chromium fires it early once `scrollTop` is set, and
 * WebKit fires it at every step.
 */
const usePageScroll = (
  viewportRef: RefObject<HTMLDivElement | null>,
  selectedRef: RefObject<ByteRange | null>,
  columnsRef: RefObject<number>
) => {
  const pageScrollRef = useRef<{ heldUntil: number } | null>(null);

  const hold = useCallback(() => {
    if (pageScrollRef.current) {
      pageScrollRef.current.heldUntil = performance.now() + PAGE_SCROLL_HOLD;
    }
  }, []);

  const release = useCallback(() => {
    pageScrollRef.current = null;
  }, []);

  useEffect(() => {
    const element = viewportRef.current;

    if (!element) {
      return;
    }

    const start = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'PageDown' || event.key === 'PageUp') {
        pageScrollRef.current = { heldUntil: 0 };
      }
    };

    const correct = () => {
      if (selectedRef.current && performance.now() < (pageScrollRef.current?.heldUntil ?? 0)) {
        scrollRowIntoView(element, Math.floor(selectedRef.current.start / columnsRef.current));
      }
    };

    element.addEventListener('keydown', start);
    element.addEventListener('scroll', correct);
    element.addEventListener('pointerdown', release);
    element.addEventListener('wheel', release, { passive: true });

    return () => {
      element.removeEventListener('keydown', start);
      element.removeEventListener('scroll', correct);
      element.removeEventListener('pointerdown', release);
      element.removeEventListener('wheel', release);
    };
  }, [columnsRef, release, selectedRef, viewportRef]);

  return { hold, release };
};

/**
 * Firefox decides on `:focus-visible` only when the grid takes focus, so a key pressed after a mouse click wouldn't outline
 * it. `data-keyboard` marks that key press until the grid loses focus.
 */
const useKeyboardOutline = (viewportRef: RefObject<HTMLDivElement | null>) => {
  useEffect(() => {
    const element = viewportRef.current;

    if (!element) {
      return;
    }

    const mark = (event: globalThis.KeyboardEvent) => {
      // A key pressed on a byte bubbles up here, but the grid doesn't have the focus then.
      if (event.target === element && (CURSOR_MOVES.has(event.key) || SCROLL_KEYS.has(event.key))) {
        element.dataset.keyboard = '';
      }
    };

    const clear = () => {
      // Switching to another window also sends `blur`, but the grid has focus again when the reader comes back.
      if (document.activeElement !== element) {
        delete element.dataset.keyboard;
      }
    };

    element.addEventListener('keydown', mark);
    element.addEventListener('blur', clear);

    return () => {
      element.removeEventListener('keydown', mark);
      element.removeEventListener('blur', clear);
    };
  }, [viewportRef]);
};

/** What the view last showed, to tell a new selection from another step on the same object. */
type ShownStep = Pick<HexViewProps, 'bytes' | 'objectId' | 'revealKey'>;

/**
 * Whether a step only changes how the open object is shown, such as its Inspector tab. The ID decides it, because objects
 * in the same object stream share a range. A range of its own, such as a bookmarked one, is a new selection even in the
 * same object.
 */
const keepsObject = (last: ShownStep | null, next: ShownStep, rangeObject: string | undefined) => {
  return Boolean(next.objectId) && last?.objectId === next.objectId && last?.bytes === next.bytes && rangeObject !== undefined;
};

/**
 * What a step means for the selection: a byte click that opened the object around the byte, another view of the same object,
 * or a new selection. A new `revealKey` is always a new selection, since a search result scrolls to its bytes each time.
 */
const stepKind = (
  last: ShownStep | null,
  next: ShownStep,
  local: Parameters<typeof keepsLocalSelection>[0],
  range: Parameters<typeof keepsLocalSelection>[2],
  rangeObject: string | undefined
) => {
  if (next.revealKey !== undefined && next.revealKey !== last?.revealKey) {
    return 'reveal';
  }

  if (keepsLocalSelection(local, next.bytes, range)) {
    return 'click';
  }

  return keepsObject(last, next, rangeObject) ? 'same-object' : 'new';
};

/**
 * Scrolls to the selection when a step in the history changes it. A byte click, and another step on the same object, keep
 * the selected byte and the scroll position. Call the returned function before a byte click opens the object around it.
 */
const useSelectionStep = ({
  bytes,
  columnsRef,
  cursor,
  objectId,
  range,
  rangeObject,
  release,
  revealKey,
  scrollPositionRef,
  selectedRef,
  setViewport,
  shownEnd,
  shownStart,
  viewportRef,
  onSelectionChange,
}: Pick<HexViewProps, 'bytes' | 'objectId' | 'range' | 'rangeObject' | 'revealKey' | 'scrollPositionRef'> &
  Pick<ReturnType<typeof useViewport>, 'columnsRef' | 'setViewport'> &
  Pick<ReturnType<typeof usePageScroll>, 'release'> & {
    cursor: number | null;
    selectedRef: RefObject<ByteRange | null>;
    shownEnd: number | undefined;
    shownStart: number | undefined;
    viewportRef: RefObject<HTMLDivElement | null>;
    onSelectionChange: (keepsCursor: boolean) => void;
  }) => {
  const localSelection = useRef<LocalSelection | null>(null);
  const localSelectionFrame = useRef<number | undefined>(undefined);
  const lastStep = useRef<ShownStep | null>(null);
  const cursorRef = useRef(cursor);
  const rangeStart = range?.start;
  const rangeEnd = range?.end;

  useLayoutEffect(() => {
    cursorRef.current = cursor;
  }, [cursor]);

  useLayoutEffect(() => {
    const viewportElement = viewportRef.current;

    if (!viewportElement) {
      return;
    }

    const step = { bytes, objectId, revealKey };
    const click = localSelection.current;
    const kind = stepKind(lastStep.current, step, click, { end: rangeEnd, start: rangeStart }, rangeObject);
    const currentColumns = columnsRef.current;

    lastStep.current = step;
    localSelection.current = null;

    // A byte click may select its enclosing object, whose start can be far
    // above the viewport. Preserve the clicked byte's position and cursor.
    if (kind === 'click') {
      keepRowsInPlace(viewportElement, click, currentColumns);

      setViewport((current) => {
        return { ...current, top: viewportElement.scrollTop };
      });

      // A position from a different number of columns is left for `useColumnReflow`.
      if (!reflows(scrollPositionRef.current, currentColumns)) {
        storeScroll(scrollPositionRef, currentColumns, viewportElement);
      }

      onSelectionChange(true);

      return;
    }

    release();

    // A new step has no position yet, so it starts from this one. Going back to a step restores the position it had.
    if (kind === 'same-object' && !scrollPositionRef.current) {
      storeScroll(scrollPositionRef, currentColumns, viewportElement);
    }

    const saved = scrollPositionRef.current;

    viewportElement.scrollTop = nextScrollTop(saved, currentColumns, kind === 'reveal', bytes.length, rangeStart);
    viewportElement.scrollLeft = saved?.left ?? 0;
    // Store synchronously too: Strict Mode may repeat this layout effect
    // before the browser emits a scroll event for the explicit reveal.
    storeScroll(scrollPositionRef, currentColumns, viewportElement);

    setViewport((current) => {
      return { ...current, top: viewportElement.scrollTop };
    });

    if (kind === 'same-object' && cursorRef.current !== null) {
      return;
    }

    // Clearing the cursor doesn't update this, so the new range is set here.
    selectedRef.current = spanOf(shownStart, shownEnd);
    // Not in an animation frame: a busy browser can run one after the next jump, click or key, and clear what that selected.
    onSelectionChange(false);
    // Not `columns`: the same selection in a different number of columns is still selected, which `useColumnReflow` handles.
  }, [
    bytes,
    columnsRef,
    objectId,
    rangeEnd,
    rangeObject,
    rangeStart,
    release,
    revealKey,
    scrollPositionRef,
    selectedRef,
    setViewport,
    shownEnd,
    shownStart,
    viewportRef,
    onSelectionChange,
  ]);

  useEffect(() => {
    return () => {
      if (localSelectionFrame.current !== undefined) {
        cancelAnimationFrame(localSelectionFrame.current);
      }
    };
  }, []);

  return useCallback(
    (offset: number) => {
      if (viewportRef.current) {
        const { bottom, top } = viewportRef.current.getBoundingClientRect();

        localSelection.current = { bottom, bytes, offset, scrollTop: viewportRef.current.scrollTop, top };
      }

      if (localSelectionFrame.current !== undefined) {
        cancelAnimationFrame(localSelectionFrame.current);
      }

      // Clear even when the same object's range stays unchanged. Otherwise a
      // later external navigation could incorrectly suppress its own reveal.
      localSelectionFrame.current = requestAnimationFrame(() => {
        localSelection.current = null;
        localSelectionFrame.current = undefined;
      });
    },
    [bytes, viewportRef]
  );
};

export const HexView = ({
  bytes,
  className,
  range,
  ranges,
  rangeObject,
  revealKey,
  objectId,
  label = 'Original file bytes',
  title = 'Original file',
  onByteSelect,
  scrollPositionRef,
}: HexViewProps) => {
  const inputId = useId();
  const cursorStatusId = useId();
  const viewportRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const widths = useColumnWidths();
  const grid = useViewport(viewportRef);
  const { columns, columnsRef, setViewport, viewport } = grid;
  const [decimal, setDecimal] = useState(false);
  const [jump, setJump] = useState('');
  const [message, setMessage] = useState('');
  const [copying, setCopying] = useState(false);
  const [cursorOffset, setCursor] = useState<number | null>(null);
  const cursor = cursorWithin(cursorOffset, bytes.length);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const totalRows = Math.ceil(bytes.length / columns);
  const firstRow = Math.max(0, Math.floor(viewport.top / ROW_HEIGHT) - OVERSCAN);
  const lastRow = Math.min(totalRows, firstRow + Math.ceil(viewport.height / ROW_HEIGHT) + OVERSCAN * 2);
  const { end: selectionEnd, parts, selectedLength, start: selectionStart } = currentSelection(bytes.length, { range, ranges }, cursor);
  const shownRanges = joinRanges(parts);
  const shownStart = shownRanges[0]?.start;
  const shownEnd = shownRanges.at(-1)?.end;
  const status = `${cursor} ${shownStart} ${shownEnd} ${rangeObject} ${decimal} ${message}`;
  const selectedRef = useSelectionInView(viewportRef, cursor, columnsRef, status);
  const { hold, release } = usePageScroll(viewportRef, selectedRef, columnsRef);

  const changeSelection = useCallback((keepsCursor: boolean) => {
    if (!keepsCursor) {
      setCursor(null);
    }

    setMessage('');
    setCopying(false);
  }, []);

  const markLocalSelection = useSelectionStep({
    bytes,
    columnsRef,
    cursor,
    objectId,
    onSelectionChange: changeSelection,
    range,
    rangeObject,
    release,
    revealKey,
    scrollPositionRef,
    selectedRef,
    setViewport,
    shownEnd,
    shownStart,
    viewportRef,
  });

  useColumnReflow(viewportRef, grid, selectedRef, scrollPositionRef);
  useKeyboardOutline(viewportRef);

  useEffect(() => {
    return () => {
      clearTimeout(copyTimer.current);
    };
  }, []);

  const jumpToOffset = (event: FormEvent) => {
    event.preventDefault();
    const input = jump.trim();

    if (!/^(?:0x[0-9a-f]+|[0-9]+)$/i.test(input)) {
      setMessage('Enter a decimal offset, or prefix hexadecimal with 0x.');

      return;
    }

    const offset = Number(input);

    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= bytes.length) {
      setMessage(`Offset must be between 0 and ${Math.max(0, bytes.length - 1).toLocaleString()}.`);

      return;
    }

    setCursor(offset);
    setMessage(`Jumped to ${decimal ? offset : `0x${offset.toString(16).toUpperCase()}`}.`);
    if (viewportRef.current) {
      viewportRef.current.scrollTop = Math.floor(offset / columns) * ROW_HEIGHT;
      viewportRef.current.focus();
    }
  };

  const selectByte = useCallback(
    (offset: number) => {
      markLocalSelection(offset);
      setCursor(offset);
      setMessage('');
      onByteSelect?.(offset);
    },
    [markLocalSelection, onByteSelect]
  );

  const moveCursor = (event: KeyboardEvent<HTMLDivElement>) => {
    const current = Math.max(0, Math.min(bytes.length - 1, cursor ?? range?.start ?? 0));
    const move = cursorMove(event, current, columns, bytes.length);

    if (move === 'select') {
      event.preventDefault();

      // On a phone, holding Enter on a link to these bytes would otherwise open the object here and leave them again.
      if (!event.repeat) {
        selectByte(current);
      }

      return;
    }

    if (move === null || !bytes.length) {
      return;
    }

    event.preventDefault();
    const next = Math.max(0, Math.min(bytes.length - 1, move));

    setCursor(next);
    setMessage('');
    const element = viewportRef.current;

    if (!element) {
      return;
    }

    // After a click the focus is on that byte's button, which is removed once its row scrolls away.
    element.focus({ preventScroll: true });

    scrollRowIntoView(element, Math.floor(next / columns));
    hold();
  };

  const copySelection = async () => {
    if (!selectedLength) {
      return;
    }

    if (selectedLength > COPY_LIMIT) {
      setMessage('Selection exceeds the 64 KiB copy limit. Choose a smaller object or byte range.');

      return;
    }

    try {
      await navigator.clipboard.writeText(hexText(bytes, ranges, selectionStart, selectionEnd));
      setCopying(true);
      setMessage(`Copied ${byteLabel(selectedLength)} as hexadecimal.`);
      clearTimeout(copyTimer.current);

      copyTimer.current = setTimeout(() => {
        return setCopying(false);
      }, 1800);
    } catch {
      setMessage('Clipboard unavailable. Check browser clipboard permissions and try again.');
    }
  };

  return (
    <section
      className={cn('flex h-full min-h-0 min-w-0 flex-col bg-background text-foreground', className)}
      style={
        {
          '--hex-byte': `${widths.byte}px`,
          '--hex-columns': columns,
          '--hex-gap': `${groupGap(columns)}px`,
          '--hex-offset': `${widths.offset}px`,
          '--hex-text': `${widths.text}px`,
        } as CSSProperties
      }
      aria-label={label}
    >
      <HexToolbar
        title={title}
        decimal={decimal}
        copying={copying}
        canCopy={selectedLength > 0}
        onToggleDecimal={() => {
          return setDecimal(!decimal);
        }}
        onCopy={copySelection}
      />
      <HexJumpForm id={inputId} value={jump} disabled={!bytes.length} onChange={setJump} onSubmit={jumpToOffset} />
      <HexColumnHead ref={headRef} columns={columns} cursor={cursor} />
      <div className="relative flex min-h-37.5 flex-1">
        <HexScrollArea
          ref={viewportRef}
          aria-describedby={scrolledAwayId(cursorStatusId, cursor, firstRow * columns, lastRow * columns)}
          onScroll={(event) => {
            const top = event.currentTarget.scrollTop;

            storeScroll(scrollPositionRef, columns, event.currentTarget);
            if (headRef.current) {
              headRef.current.scrollLeft = event.currentTarget.scrollLeft;
            }

            setViewport((current) => {
              return { ...current, top };
            });
          }}
          onKeyDown={moveCursor}
        >
          <HexRows
            bytes={bytes}
            columns={columns}
            cursor={cursor}
            decimal={decimal}
            firstRow={firstRow}
            lastRow={lastRow}
            ranges={shownRanges}
            totalRows={totalRows}
            widths={widths}
            onSelect={selectByte}
          />
        </HexScrollArea>
        <HexFocusRing />
      </div>
      <HexStatus
        bytes={bytes}
        cursor={cursor}
        cursorId={cursorStatusId}
        decimal={decimal}
        message={message}
        ranges={parts}
        rangeObject={rangeObject}
        selectedLength={selectedLength}
      />
    </section>
  );
};

interface HexViewProps {
  className?: string;
  bytes: Uint8Array;
  scrollPositionRef: ScrollPosition;
  range?: ByteRange;
  ranges?: ByteRange[];
  /** The object `range` covers, named in the status bar. Leave it out when the range isn't an object. */
  rangeObject?: string;
  /** The object open in the Inspector, or null when none is. Another step on the same one keeps the selected byte. */
  objectId?: string | null;
  revealKey?: number;
  label?: string;
  title?: string;
  onByteSelect?: (offset: number) => void;
}
const ROW_HEIGHT = 26;
const OVERSCAN = 6;
/** The keys the browser scrolls the grid with. The ones in `CURSOR_MOVES` move or open the selected byte. */
const SCROLL_KEYS = new Set(['PageDown', 'PageUp']);
/** Milliseconds. Browsers finish a page scroll in about 250, and a busy one can report its steps late. */
const PAGE_SCROLL_HOLD = 2000;
const COPY_LIMIT = 64 * 1024;
