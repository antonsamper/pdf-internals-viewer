import { useEffect, useState } from 'react';

import type { ExtractStream } from '@/lib/pdf/types';

import { fileSize } from '@/lib/file-size';
import { useVisible } from '@/lib/use-visible';
export const DownloadSize = function DownloadSize({ id, extractStream }: { id: string; extractStream: ExtractStream }) {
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
    <div
      ref={ref}
      className="text-detail leading-[1.6] text-muted-foreground tabular-nums"
      title={error ?? (size !== undefined ? `${size.toLocaleString()} bytes` : undefined)}
    >
      {error ? `Download size unavailable: ${error}` : size !== undefined ? `Download: ${fileSize(size)}` : 'Calculating download size…'}
    </div>
  );
};
