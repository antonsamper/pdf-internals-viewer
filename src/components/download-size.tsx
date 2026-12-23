import { useEffect, useState } from 'react';

import type { ExtractStream } from '@/lib/pdf/types';

import { DownloadError } from '@/components/download-error';
import { byteLabel, fileSize } from '@/lib/file-size';
import { useVisible } from '@/lib/use-visible';

/**
 * One line at any width, with the full text in the tooltip. The size arrives after the download buttons show, so a line that wrapped would
 * move the ones below it, and a click whose press and release straddle that move is lost. A failed download's error takes its place.
 */
export const DownloadSize = function DownloadSize({
  id,
  downloadError,
  errorExpanded,
  extractStream,
  onErrorExpandedChange,
}: {
  id: string;
  downloadError: string | undefined;
  errorExpanded: boolean;
  extractStream: ExtractStream;
  onErrorExpandedChange: (expanded: boolean) => void;
}) {
  const { ref, visible } = useVisible();
  const [size, setSize] = useState<number>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!visible) {
      return;
    }

    const request = new AbortController();

    extractStream(id, 'size', request.signal)
      .then((result) => {
        if (request.signal.aborted) {
          return;
        }

        if (result.error || result.byteLength === undefined) {
          setError(result.error ?? 'The complete size could not be determined.');
        } else {
          setSize(result.byteLength);
        }
      })
      .catch((reason) => {
        if (!request.signal.aborted) {
          setError(reason instanceof Error ? reason.message : 'Could not determine the size.');
        }
      });

    return () => {
      request.abort();
    };
  }, [id, extractStream, visible]);

  return (
    <div ref={ref} className="min-w-0 basis-full text-detail leading-[1.6]">
      {downloadError === undefined ? (
        <p className="truncate text-muted-foreground tabular-nums" title={error ?? (size !== undefined ? byteLabel(size) : undefined)}>
          {error
            ? `Download size unavailable: ${error}`
            : size !== undefined
              ? `Download: ${fileSize(size)}`
              : 'Calculating download size…'}
        </p>
      ) : (
        <DownloadError
          expanded={errorExpanded}
          onExpandedChange={onErrorExpandedChange}
        >{`Download failed: ${downloadError}`}</DownloadError>
      )}
    </div>
  );
};
