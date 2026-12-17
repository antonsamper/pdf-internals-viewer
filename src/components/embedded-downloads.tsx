import { Download, LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import type { EmbeddedDownload } from '@/lib/pdf/downloads';
import type { ExtractStream, PdfObjectRecord } from '@/lib/pdf/types';
import type { ListExpansion } from '@/lib/use-list-expansion';

import { DownloadSize } from '@/components/download-size';
import { Note } from '@/components/inspector/notes';
import { Warning } from '@/components/inspector/warning';
import { Button } from '@/components/ui/button';
import { saveFile } from '@/lib/save-file';
import { useListExpansion } from '@/lib/use-list-expansion';
import { useListFocus } from '@/lib/use-list-focus';
import { cn } from '@/lib/utils';

/**
 * File specifications that share one /EF dictionary multiply, so one object can list tens of thousands of downloads.
 * Resources shows 50 lists at once, so the first page stays short.
 */
const DOWNLOADS_SHOWN = 20;
const DOWNLOADS_STEP = 100;

export const EmbeddedDownloads = ({
  className,
  object,
  assets,
  expansion,
  extractStream,
}: {
  className?: string;
  object: PdfObjectRecord;
  assets: EmbeddedDownload[];
  /** Keeps the list's expansion for Back. Without it, the expansion lasts as long as the component. */
  expansion?: ListExpansion;
  extractStream: ExtractStream;
}) => {
  const download = async (asset: EmbeddedDownload) => {
    const token = ++request.current;

    setPending(asset.streamId);
    setError(null);
    try {
      const result = await extractStream(asset.streamId);

      if (token !== request.current) {
        return;
      }

      if (result.error) {
        throw new Error(result.error);
      }

      if (result.truncated) {
        throw new Error('The stream is incomplete. No file was downloaded.');
      }

      saveFile(
        new Blob([new Uint8Array(result.bytes)], {
          type: 'application/octet-stream',
        }),
        asset.filename
      );
    } catch (reason) {
      if (token === request.current) {
        setError(reason instanceof Error ? reason.message : 'Could not extract the embedded file.');
      }
    } finally {
      if (token === request.current) {
        setPending(null);
      }
    }
  };

  const request = useRef(0);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- object identity is the trigger that cancels in-flight extractions.
    const counter = request;

    return () => {
      counter.current++;
    };
  }, [object]);

  const { store, update } = useListExpansion(expansion);
  const limit = store.downloads.get(object.id) ?? DOWNLOADS_SHOWN;
  const hidden = Math.max(0, assets.length - limit);
  const focus = useListFocus<HTMLDivElement>(hidden === 0);
  const [revealed, setRevealed] = useState<number>();
  const showMore = () => {
    const next = limit + DOWNLOADS_STEP;

    // The click that shows the last rows removes the button, so focus moves to the first row it revealed.
    if (next >= assets.length) {
      setRevealed(limit);
      focus.expectFocus();
    }

    update((target) => {
      target.downloads.set(object.id, next);
    });
  };

  const hasFont = assets.some((asset) => {
    return asset.kind === 'font';
  });

  return (
    <section className={cn('mx-5.5 mb-4 rounded-md border bg-sidebar p-3', className)} aria-label="Embedded file downloads">
      {assets.slice(0, limit).map((asset, index) => {
        return (
          <div
            ref={index === revealed ? focus.ref : undefined}
            tabIndex={index === revealed ? -1 : undefined}
            className={cn(
              'flex flex-wrap items-center justify-between gap-2.5 not-first:mt-3',
              'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'
            )}
            key={`${asset.kind}-${asset.streamId}-${asset.filename}`}
          >
            <div className="flex min-w-0 flex-col gap-0.75">
              <strong className="text-small font-medium [overflow-wrap:anywhere]">{asset.filename}</strong>
              <span className="text-caption text-muted-foreground">
                {asset.kind === 'font' ? (asset.subset ? 'Embedded font · subset indicated' : 'Embedded font') : 'Embedded attachment'}
              </span>
              <DownloadSize id={asset.streamId} extractStream={extractStream} />
            </div>
            <Button
              variant="outline"
              size="sm"
              disabled={pending !== null}
              onClick={() => {
                return void download(asset);
              }}
            >
              {pending === asset.streamId ? (
                <LoaderCircle aria-hidden="true" className="animate-spin motion-reduce:animate-none" />
              ) : (
                <Download aria-hidden="true" />
              )}
              {pending === asset.streamId ? 'Extracting…' : asset.kind === 'font' ? 'Download font' : 'Download attachment'}
            </Button>
          </div>
        );
      })}
      {hidden > 0 && (
        <Button variant="outline" size="sm" className="mt-3" onClick={showMore}>
          Show more downloads ({hidden.toLocaleString('en-US')} remaining)
        </Button>
      )}
      {hasFont && (
        <Note className="mt-2.5 mb-0 text-detail leading-[1.7]">
          Fonts may be partial: an embedded font can contain only the characters used in this PDF. Downloading it does not restore the
          complete original font. Some extracted font programs are not directly installable.
        </Note>
      )}
      {error && <Warning role="alert">{error}</Warning>}
    </section>
  );
};
