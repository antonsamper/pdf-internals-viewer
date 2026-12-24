import { useEffect, useState } from 'react';

import type { ExtractStream } from '@/lib/pdf/types';
import type { KeptNote } from '@/lib/use-download-notices';

import { DownloadMessage, NoteSpace } from '@/components/download-error';
import { byteLabel, cutRowDownloadText, fileSize } from '@/lib/file-size';
import { shownNote } from '@/lib/use-download-notices';
import { useVisible } from '@/lib/use-visible';

/**
 * One line at any width, with the full text in the tooltip. The size arrives after the download buttons show, so a line that wrapped would
 * move the ones below it, and a click whose press and release straddle that move is lost. A failed download's error takes its place. When the
 * file leaves out a cut-off predictor row, the line says so.
 */
export const DownloadSize = function DownloadSize({
  id,
  downloadError,
  errorExpanded,
  extractStream,
  keptNote,
  onErrorExpandedChange,
  onNoteChange,
}: {
  id: string;
  downloadError: string | undefined;
  errorExpanded: boolean;
  extractStream: ExtractStream;
  keptNote: KeptNote | undefined;
  onErrorExpandedChange: (expanded: boolean) => void;
  onNoteChange: (note: KeptNote) => void;
}) {
  const { ref, visible } = useVisible();
  const [size, setSize] = useState<number>();
  const [note, setNote] = useState<string>();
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
          setNote(result.warning);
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

  const noteText = shownNote(cutRowDownloadText(size, note), keptNote, error !== undefined);

  return (
    <div ref={ref} className="min-w-0 basis-full text-detail leading-[1.6]">
      {downloadError !== undefined || noteText !== undefined ? (
        <DownloadMessage
          error={downloadError === undefined ? undefined : `Download failed: ${downloadError}`}
          errorExpanded={errorExpanded}
          note={noteText}
          keptNote={keptNote}
          onErrorExpandedChange={onErrorExpandedChange}
          onNoteChange={onNoteChange}
        />
      ) : (
        <NoteSpace keptNote={keptNote}>
          <p className="truncate text-muted-foreground tabular-nums" title={error ?? (size !== undefined ? byteLabel(size) : undefined)}>
            {error
              ? `Download size unavailable: ${error}`
              : size !== undefined
                ? `Download: ${fileSize(size)}`
                : 'Calculating download size…'}
          </p>
        </NoteSpace>
      )}
    </div>
  );
};
