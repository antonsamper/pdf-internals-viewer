import type { ReactNode } from 'react';

import type { ByteRange } from '@/lib/pdf/types';

import { byteLabel } from '@/lib/file-size';
import { byteName, hexByte } from '@/lib/hex-selection';
import { plural } from '@/lib/pdf/plural';
import { cn } from '@/lib/utils';

/**
 * One swatch, label and value in the status bar. It is read out whole when any of it changes, so moving
 * between two line feeds still says which byte it is.
 */
const StatusPart = ({ id, label, swatch, value }: { id?: string; label: string; swatch: string; value: ReactNode }) => {
  return (
    <span id={id} className="flex items-baseline gap-1.75" aria-atomic="true">
      <span className={cn('size-2.5 shrink-0 translate-y-px rounded-[3px]', swatch)} aria-hidden="true" />
      <span>
        <strong className="font-semibold text-foreground">{label}</strong> {value}
      </span>
    </span>
  );
};

/** The range's object, or how many bytes are selected when the range isn't an object. */
const RangePart = ({
  formatOffset,
  rangeObject,
  ranges,
  selectedLength,
}: {
  formatOffset: (offset: number) => string;
  rangeObject: string | undefined;
  ranges: ByteRange[];
  selectedLength: number;
}) => {
  const swatch = 'border border-byte-range-outline bg-byte-range';
  const size = byteLabel(selectedLength);

  if (ranges.length > 1) {
    return <StatusPart swatch={swatch} label={`${size} selected`} value={`in ${plural(ranges.length, 'range')}`} />;
  }

  const span = `${formatOffset(ranges[0].start)}–${formatOffset(ranges[0].end - 1)}`;

  return rangeObject ? (
    <StatusPart swatch={swatch} label={`Object ${rangeObject}`} value={`${span}, ${size}`} />
  ) : (
    <StatusPart swatch={swatch} label={`${size} selected`} value={`· ${span}`} />
  );
};

export const HexStatus = ({
  bytes,
  cursor,
  cursorId,
  decimal,
  message,
  rangeObject,
  ranges,
  selectedLength,
}: {
  bytes: Uint8Array;
  cursor: number | null;
  /** The `id` of the part that names the selected byte. The grid is described by it once the byte is scrolled away. */
  cursorId: string;
  decimal: boolean;
  message: string;
  rangeObject: string | undefined;
  /** The selected ranges. Empty when no bytes are selected apart from the one under the cursor. */
  ranges: ByteRange[];
  selectedLength: number;
}) => {
  const hasRange = ranges.length > 0 && selectedLength > 0;
  const formatOffset = (offset: number) => {
    return decimal ? `${offset}` : `0x${offset.toString(16).toUpperCase()}`;
  };

  return (
    <div
      className={cn(
        'flex min-h-8.5 flex-wrap items-center gap-x-6 gap-y-1 px-3.5 py-2.25',
        'text-caption [overflow-wrap:anywhere] text-muted-foreground',
        'border-t bg-sidebar'
      )}
      data-hex-status=""
      aria-live="polite"
    >
      {cursor !== null && (
        <StatusPart
          id={cursorId}
          swatch="bg-byte-cursor forced-colors:bg-[Highlight]"
          label={`${hexByte(bytes[cursor])} ${byteName(bytes[cursor])}`}
          value={`at ${formatOffset(cursor)}`}
        />
      )}
      {hasRange && <RangePart formatOffset={formatOffset} rangeObject={rangeObject} ranges={ranges} selectedLength={selectedLength} />}
      {cursor === null && !hasRange && <span>{byteLabel(bytes.length)} · offsets are zero-based</span>}
      {message && <span>{message}</span>}
    </div>
  );
};
