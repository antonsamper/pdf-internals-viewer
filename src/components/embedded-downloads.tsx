import type { ReactNode, Ref } from 'react';

import { Download, LoaderCircle, ShieldAlert, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

import type { EmbeddedDownload } from '@/lib/pdf/downloads';
import type { ExtractStream, PdfObjectRecord } from '@/lib/pdf/types';
import type { KeptNote } from '@/lib/use-download-notices';
import type { ListExpansion } from '@/lib/use-list-expansion';

import { BusyButton } from '@/components/busy-button';
import { DownloadSize } from '@/components/download-size';
import { Note } from '@/components/inspector/notes';
import { SeverityPill } from '@/components/inspector/severity-pill';
import { SEVERITY_TONE } from '@/components/inspector/severity-tone';
import { Warning } from '@/components/inspector/warning';
import { StoredNameNote } from '@/components/stored-name-note';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { executableExtension } from '@/lib/executable-file';
import { countFiles } from '@/lib/finding-details';
import { saveFile } from '@/lib/save-file';
import { useDownloadNotices } from '@/lib/use-download-notices';
import { useListExpansion } from '@/lib/use-list-expansion';
import { useRevealedItemFocus } from '@/lib/use-list-focus';
import { cn } from '@/lib/utils';

/**
 * File specifications that share one /EF dictionary multiply, so one object can list tens of thousands of downloads.
 * Resources shows 50 lists at once, so the first page stays short.
 */
const DOWNLOADS_SHOWN = 20;
const DOWNLOADS_STEP = 100;

const rowKey = (asset: EmbeddedDownload) => {
  return `${asset.kind}-${asset.streamId}-${asset.filename}`;
};

/** Asks before an attachment that can run code is saved. The text is announced as an alert. Escape cancels too. */
const ExecutableFileWarning = ({
  cancelRef,
  filename,
  extension,
  onConfirm,
  onCancel,
}: {
  cancelRef: Ref<HTMLButtonElement>;
  filename: string;
  extension: string;
  onConfirm: () => void;
  onCancel: () => void;
}) => {
  return (
    <Warning
      render={<div />}
      className="mb-0 basis-full"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onCancel();
        }
      }}
    >
      <TriangleAlert size={14} className="mt-1 shrink-0" aria-hidden="true" />
      <div className="flex min-w-0 flex-col gap-2">
        <p role="alert" className="m-0">
          <bdi className="font-mono">{filename}</bdi> is a <strong className="font-medium">.{extension}</strong> file, a type that can run
          code when opened. Save it only if you trust this PDF.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={(event) => {
              // Opening the warning can scroll it under the pointer, so the second click of a double-click on the download button could land here.
              if (event.detail <= 1) {
                onConfirm();
              }
            }}
          >
            Save anyway
          </Button>
          <Button ref={cancelRef} variant="ghost" size="sm" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </div>
    </Warning>
  );
};

const RunsCodeBadge = ({ children }: { children: ReactNode }) => {
  return (
    <SeverityPill className={SEVERITY_TONE.warning} render={<Badge variant="outline" />}>
      <ShieldAlert size={13} aria-hidden="true" />
      {children}
    </SeverityPill>
  );
};

const DownloadDetails = ({ asset, runsCode }: { asset: EmbeddedDownload; runsCode: boolean }) => {
  return (
    <div className="flex min-w-0 flex-col gap-0.75">
      <strong className="text-small font-medium [overflow-wrap:anywhere]">{asset.filename}</strong>
      {asset.storedName !== undefined && <StoredNameNote storedName={asset.storedName} />}
      <span className="text-caption text-muted-foreground">
        {asset.kind === 'font' ? (asset.subset ? 'Embedded font · subset indicated' : 'Embedded font') : 'Embedded attachment'}
      </span>
      {runsCode && <RunsCodeBadge>Can run code</RunsCodeBadge>}
    </div>
  );
};

/**
 * As wide as the longer label in both states. Beside a long name, a button that grew back when the extraction ended would wrap onto a line
 * of its own and move the rows below.
 */
const DownloadLabel = ({ children, extracting }: { children: string; extracting: boolean }) => {
  return (
    <span className="grid *:[grid-area:1/1]">
      <span className={cn(extracting && 'invisible')}>{children}</span>
      <span className={cn(!extracting && 'invisible')}>Extracting…</span>
    </span>
  );
};

/**
 * An attachment that can run code shows a warning on the first click and saves from its Save anyway button. A second click on the download
 * button closes the warning.
 */
const DownloadRow = ({
  ref,
  tabIndex,
  asset,
  busy,
  extracting,
  warning,
  error,
  errorExpanded,
  extractStream,
  keptNote,
  onDownload,
  onErrorExpandedChange,
  onNoteChange,
  onWarning,
}: {
  ref?: Ref<HTMLDivElement>;
  tabIndex?: number;
  asset: EmbeddedDownload;
  busy: boolean;
  extracting: boolean;
  warning: boolean;
  error: string | undefined;
  errorExpanded: boolean;
  extractStream: ExtractStream;
  keptNote: KeptNote | undefined;
  onDownload: () => void;
  onErrorExpandedChange: (expanded: boolean) => void;
  onNoteChange: (note: KeptNote) => void;
  /** `undefined` toggles from the latest state, so two clicks before a render still close the warning. */
  onWarning: (open?: boolean) => void;
}) => {
  const button = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const warned = useRef(warning);
  const extension = asset.kind === 'attachment' ? executableExtension(asset.filename) : undefined;

  // A warning that opens moves focus to Cancel, the safe choice. One that was open when the row mounted leaves focus where it is.
  useEffect(() => {
    if (warning && !warned.current) {
      cancel.current?.focus();
    }

    warned.current = warning;
  }, [warning]);

  return (
    <div
      ref={ref}
      tabIndex={tabIndex}
      className={cn(
        'flex flex-wrap items-center justify-between gap-x-2.5 gap-y-1.5 not-first:mt-3',
        'focus-visible:rounded-[4px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'
      )}
    >
      <DownloadDetails asset={asset} runsCode={extension !== undefined} />
      <BusyButton
        ref={button}
        variant="outline"
        size="sm"
        // On a line of its own, the button stays clear of the tap area of the error's button below it.
        className="narrow:ml-auto"
        busy={busy}
        aria-expanded={extension === undefined ? undefined : warning}
        onClick={() => {
          return extension === undefined ? onDownload() : onWarning();
        }}
      >
        {extracting ? (
          <LoaderCircle aria-hidden="true" className="animate-spin motion-reduce:animate-none" />
        ) : (
          <Download aria-hidden="true" />
        )}
        <DownloadLabel extracting={extracting}>{asset.kind === 'font' ? 'Download font' : 'Download attachment'}</DownloadLabel>
      </BusyButton>
      <DownloadSize
        id={asset.streamId}
        downloadError={error}
        errorExpanded={errorExpanded}
        extractStream={extractStream}
        keptNote={keptNote}
        onErrorExpandedChange={onErrorExpandedChange}
        onNoteChange={onNoteChange}
      />
      {warning && extension !== undefined && (
        <ExecutableFileWarning
          cancelRef={cancel}
          filename={asset.filename}
          extension={extension}
          onConfirm={() => {
            button.current?.focus();
            onDownload();
          }}
          onCancel={() => {
            onWarning(false);
            button.current?.focus();
          }}
        />
      )}
    </div>
  );
};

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
    const row = rowKey(asset);

    notices.setWarning(row, false);
    notices.setError(row, undefined);
    setPending(asset.streamId);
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
        notices.setError(row, reason instanceof Error ? reason.message : 'Could not extract the embedded file.');
      }
    } finally {
      if (token === request.current) {
        setPending(null);
      }
    }
  };

  const request = useRef(0);
  const [pending, setPending] = useState<string | null>(null);
  // An error stays until its own row is used again, so one that was expanded doesn't collapse and move the other rows.
  const notices = useDownloadNotices(object.id);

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
  // Set while a file that can run code is among those not shown yet.
  const programs = useMemo(() => {
    return countFiles(assets.slice(limit)).programs && countFiles(assets).programs;
  }, [assets, limit]);
  const focus = useRevealedItemFocus<HTMLDivElement>(limit, assets.length);
  const showMore = () => {
    const next = limit + DOWNLOADS_STEP;

    focus.showMore(next);

    update((target) => {
      target.downloads.set(object.id, next);
    });
  };

  const hasFont = assets.some((asset) => {
    return asset.kind === 'font';
  });

  return (
    <section className={cn('mx-5.5 mb-4 rounded-md border bg-sidebar p-3', className)} aria-label="Embedded file downloads">
      {programs > 0 && <RunsCodeBadge>{programs.toLocaleString('en-US')} of these files can run code</RunsCodeBadge>}
      {assets.slice(0, limit).map((asset, index) => {
        const key = rowKey(asset);

        return (
          <DownloadRow
            {...focus.itemProps(index)}
            key={key}
            asset={asset}
            busy={pending !== null}
            extracting={pending === asset.streamId}
            warning={notices.warning === key}
            error={notices.errors.get(key)}
            errorExpanded={notices.expanded.has(key)}
            extractStream={extractStream}
            keptNote={notices.notes.get(key)}
            onDownload={() => {
              return void download(asset);
            }}
            onErrorExpandedChange={(expanded) => {
              notices.setExpanded(key, expanded);
            }}
            onNoteChange={(note) => {
              notices.setNote(key, note);
            }}
            onWarning={(open) => {
              notices.setError(key, undefined);
              notices.setWarning(key, open);
            }}
          />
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
    </section>
  );
};
