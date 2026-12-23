import { useState } from 'react';

import type { TextSource } from '@/lib/pdf/page-text';
import type { ByteRange } from '@/lib/pdf/types';
import type { ScrollPosition } from '@/lib/scroll-restoration';

import { HexView } from '@/components/hex-view';
import { PanelBoundary } from '@/components/inspector/panel-boundary';
import { DecodedSourceBytes, TextSourceHeader } from '@/components/text-source-bytes';

/** Whether a match opens on its decoded bytes: when they show the text better than the original ones can. */
const opensDecoded = (source: TextSource, range: ByteRange | undefined) => {
  return !source.originalRanges && source.bytes.length > 0 && (source.ranges.length > 0 || !range);
};

/** Whether a match shows its decoded bytes. The reader's choice lasts until another match is shown, or the same one again. */
const useDecodedChoice = (source: TextSource | null, range: ByteRange | undefined, matchKey: string) => {
  const [choice, setChoice] = useState<{ decoded: boolean; matchKey: string } | null>(null);
  const chosen = choice?.matchKey === matchKey ? choice.decoded : undefined;

  return {
    choose: (decoded: boolean) => {
      return setChoice({ decoded, matchKey });
    },
    decoded: source !== null && (chosen ?? opensDecoded(source, range)),
  };
};

/**
 * Original bytes: the plain hex dump, or the highlighted text source of a search hit. Both share one hex view, so a byte
 * clicked while a match is showing stays selected when that click closes the match.
 */
export const BytePane = ({
  activeResult,
  bytes,
  objectId,
  range,
  rangeObject,
  revealKey,
  scrollPositionRef,
  textSource,
  onByteSelect,
}: {
  activeResult: number | null;
  bytes: Uint8Array;
  /** The object open in the Inspector, or null when none is. */
  objectId: string | null;
  range: ByteRange | undefined;
  /** The object `range` covers, or undefined when the range isn't an object. */
  rangeObject: string | undefined;
  revealKey: number | undefined;
  scrollPositionRef: ScrollPosition;
  textSource: TextSource | null;
  onByteSelect: (offset: number) => void;
}) => {
  // A new selection or search hit gives the bytes a fresh try after a failure.
  const resetKey = `${revealKey} ${activeResult} ${textSource?.id} ${range?.start}-${range?.end}`;
  const matchKey = `${revealKey}-${activeResult}-${textSource?.id}`;
  const { choose, decoded } = useDecodedChoice(textSource, range, matchKey);

  return (
    <PanelBoundary label="the original bytes" resetKey={resetKey}>
      <div className="flex h-full min-h-0 flex-col" data-text-source-bytes={textSource ? '' : undefined}>
        {textSource && <TextSourceHeader decoded={decoded} originalRange={range} source={textSource} onChange={choose} />}
        {textSource && decoded ? (
          <DecodedSourceBytes key={matchKey} revealKey={revealKey} source={textSource} />
        ) : (
          <HexView
            key="original"
            className="flex-1"
            bytes={bytes}
            objectId={objectId}
            revealKey={revealKey}
            scrollPositionRef={scrollPositionRef}
            range={range}
            ranges={textSource?.originalRanges}
            rangeObject={rangeObject}
            onByteSelect={onByteSelect}
          />
        )}
      </div>
    </PanelBoundary>
  );
};
