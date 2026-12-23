import type { TextSource } from '@/lib/pdf/page-text';
import type { ByteRange } from '@/lib/pdf/types';
import type { ScrollPosition } from '@/lib/scroll-restoration';

import { HexView } from '@/components/hex-view';
import { PanelBoundary } from '@/components/inspector/panel-boundary';
import { TextSourceBytes } from '@/components/text-source-bytes';

/** Original bytes: the plain hex dump, or the highlighted text source of a search hit. */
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

  return (
    <PanelBoundary label="the original bytes" resetKey={resetKey}>
      {textSource ? (
        <TextSourceBytes
          key={`${revealKey}-${activeResult}-${textSource.id}-${textSource.ranges[0]?.start ?? 'candidate'}`}
          source={textSource}
          revealKey={revealKey}
          bytes={bytes}
          originalRange={range}
          rangeObject={rangeObject}
          scrollPositionRef={scrollPositionRef}
          onByteSelect={onByteSelect}
        />
      ) : (
        <HexView
          bytes={bytes}
          objectId={objectId}
          revealKey={revealKey}
          scrollPositionRef={scrollPositionRef}
          range={range}
          rangeObject={rangeObject}
          onByteSelect={onByteSelect}
        />
      )}
    </PanelBoundary>
  );
};
