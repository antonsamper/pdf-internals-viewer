import { useRef } from 'react';

import type { TextSource } from '@/lib/pdf/page-text';
import type { ByteRange } from '@/lib/pdf/types';
import type { ScrollPosition } from '@/lib/scroll-restoration';

import { HexView } from './hex-view';
import { Button } from './ui/button';
interface SourceView {
  source: TextSource;
  exact: boolean;
  originalRange?: ByteRange;
}
/** What the highlighted bytes in the chosen representation are, and how far they can be trusted. */
const sourceNote = (decoded: boolean, { exact, originalRange, source }: SourceView) => {
  if (decoded) {
    return exact
      ? 'Highlighted bytes encode matching source text. Offsets are within this decoded stream.'
      : 'Candidate page content stream. Exact text bytes could not be mapped.';
  }

  if (source.originalRanges) {
    return 'Highlighted original bytes encode matching source text; intervening operators are excluded.';
  }

  if (exact) {
    return 'Containing stream only. Compressed or encrypted text has no direct word-sized range in the original file.';
  }

  return originalRange
    ? 'The highlighted bytes are a candidate page content stream, not an exact word match. Exact text bytes could not be mapped.'
    : 'Original source bytes are unavailable. Exact text bytes could not be mapped.';
};

/** Switches between the original file bytes and the decoded stream bytes. */
const RepresentationToggle = ({
  decoded,
  canDecode,
  onChange,
}: {
  decoded: boolean;
  canDecode: boolean;
  onChange: (decoded: boolean) => void;
}) => {
  return (
    <div className="flex flex-wrap gap-1.5 border-b px-3 py-2" role="group" aria-label="Text match byte representation">
      <Button
        size="xs"
        variant={decoded ? 'ghost' : 'secondary'}
        aria-pressed={!decoded}
        onClick={() => {
          return onChange(false);
        }}
      >
        Original bytes
      </Button>
      <Button
        size="xs"
        variant={decoded ? 'secondary' : 'ghost'}
        aria-pressed={decoded}
        disabled={!canDecode}
        onClick={() => {
          return onChange(true);
        }}
      >
        Decoded bytes
      </Button>
    </div>
  );
};

/** What a page-text match shows above its bytes: the choice between original and decoded, and what the highlight means. */
export const TextSourceHeader = ({
  decoded,
  onChange,
  originalRange,
  source,
}: {
  decoded: boolean;
  onChange: (decoded: boolean) => void;
  originalRange?: ByteRange;
  source: TextSource;
}) => {
  return (
    <>
      <RepresentationToggle decoded={decoded} canDecode={source.bytes.length > 0} onChange={onChange} />
      <p className="m-0 border-b px-3 py-2 text-detail text-muted-foreground" data-text-source-note role="status">
        {sourceNote(decoded, { exact: source.ranges.length > 0, originalRange, source })}
        {source.incomplete && ' Stream inspection is incomplete.'}
      </p>
    </>
  );
};

export const DecodedSourceBytes = ({ revealKey, source }: { revealKey?: number; source: TextSource }) => {
  const scroll = useRef<ScrollPosition['current']>(undefined);

  return (
    <HexView
      className="flex-1"
      revealKey={revealKey}
      bytes={source.bytes}
      range={source.ranges[0]}
      ranges={source.ranges.length > 0 ? source.ranges : undefined}
      scrollPositionRef={scroll}
      label="Decoded stream bytes"
      title={`Decoded · ${source.id} obj`}
    />
  );
};
