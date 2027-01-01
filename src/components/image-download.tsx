import type { ReactNode } from 'react';

import { Download, LoaderCircle, ImageOff } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

import type { ExtractStream, PdfObjectRecord, StreamResult } from '@/lib/pdf/types';
import type { KeptNote } from '@/lib/use-download-notices';

import { DownloadMessage, NoteSpace } from '@/components/download-error';
import { Button } from '@/components/ui/button';
import { byteLabel, cutRowDownloadText, fileSize } from '@/lib/file-size';
import { buildImageFile, ImageCanvasError, imageThumbnail, queueImageWork } from '@/lib/image-export';
import { imageDownloadPlan } from '@/lib/pdf/image-download';
import { saveFile } from '@/lib/save-file';
import { shownNote, useDownloadNotices } from '@/lib/use-download-notices';
import { useVisible } from '@/lib/use-visible';
import { cn } from '@/lib/utils';

/** The row of an image's download notices. It can't match an embedded file's, which holds a stream id. */
const IMAGE_ROW = 'image';

const PreviewStatus = ({ children, title }: { children: ReactNode; title?: string }) => {
  return (
    <p className="line-clamp-7 max-w-[54ch] leading-[1.6] [overflow-wrap:anywhere]" title={title}>
      {children}
    </p>
  );
};

const SAVE_ONLY = 'No preview, but you can save this image';
const UNAVAILABLE = "This image can't be previewed or saved";

const previewOf = async (...image: Parameters<typeof imageThumbnail>): Promise<{ previewError?: string; thumbnail?: Blob }> => {
  try {
    return { thumbnail: await imageThumbnail(...image) };
  } catch (reason) {
    return { previewError: `${SAVE_ONLY}: ${message(reason)}` };
  }
};

const exportFailure = (reason: unknown) => {
  const retryable = reason instanceof ImageCanvasError;

  return { exportError: message(reason), previewError: `${retryable ? 'No preview' : UNAVAILABLE}: ${message(reason)}`, retryable };
};

/** The export plan for an image, or why it can't be exported, and why it's clear from the start that it has no preview. */
const downloadPlan = (object: PdfObjectRecord, objects: Map<string, PdfObjectRecord>) => {
  try {
    const plan = imageDownloadPlan(object, objects);

    return { note: plan.pixels?.note, plan, problem: plan.problem && `${SAVE_ONLY}: ${plan.problem}`, unavailable: undefined };
  } catch (reason) {
    return { plan: undefined, problem: `${UNAVAILABLE}: ${message(reason)}`, unavailable: message(reason) };
  }
};

/**
 * The loading message and an error that replaces it are as tall as the thumbnail. The preview arrives after the download buttons show, so a
 * change of height would move this image's button and the ones below it, and a click whose press and release straddle that move is lost.
 * An image known from the start to have no preview never changes, so its message takes only the height it needs.
 */
const ImagePreview = ({
  error,
  image,
  objectId,
  problem,
}: {
  error: string | undefined;
  image: string | undefined;
  objectId: string;
  problem: string | undefined;
}) => {
  const reason = error ?? problem;

  if (image) {
    return (
      <img
        src={image}
        alt={`Image object ${objectId}`}
        className="my-3 block size-40 max-w-full rounded-md border bg-background object-contain p-2"
      />
    );
  }

  return (
    <div
      className={cn(
        'my-3 flex items-center gap-2.5 p-3.5',
        // The message is centred, so its top moves when an error takes more lines. Scroll anchoring would scroll the pane to follow it.
        !problem && 'h-40 [overflow-anchor:none]',
        'bg-sidebar text-detail text-muted-foreground',
        'rounded-md border border-dashed'
      )}
      role="status"
    >
      {reason ? (
        <>
          <ImageOff aria-hidden="true" className="size-4.5 shrink-0" />
          <PreviewStatus title={reason}>{reason}</PreviewStatus>
        </>
      ) : (
        <>
          <LoaderCircle aria-hidden="true" className="size-4.5 shrink-0 animate-spin motion-reduce:animate-none" />
          <PreviewStatus>Loading image preview…</PreviewStatus>
        </>
      )}
    </div>
  );
};

/** One line at any width, so Download image and everything below it stay where they are when the size or an error arrives. */
const DownloadSize = ({
  error,
  errorExpanded,
  failed,
  inCard,
  note,
  keptNote,
  object,
  size,
  onErrorExpandedChange,
  onNoteChange,
}: {
  error: string | undefined;
  errorExpanded: boolean;
  failed: boolean;
  /** A card in Resources gives the size in the PDF itself. */
  inCard: boolean;
  /** Set when the image leaves out a cut-off predictor row. */
  note: string | undefined;
  keptNote: KeptNote | undefined;
  object: PdfObjectRecord;
  size: number | undefined;
  onErrorExpandedChange: (expanded: boolean) => void;
  onNoteChange: (note: KeptNote) => void;
}) => {
  const stored = inCard ? undefined : object.stream?.length;
  let text = failed ? 'Download size unavailable' : 'Calculating download size…';

  if (size !== undefined) {
    text = `Download: ${fileSize(size)}`;
  }

  const noteText = shownNote(cutRowDownloadText(size, note, stored), keptNote, failed);

  if (error !== undefined || noteText !== undefined) {
    return (
      <div className="my-2.5 text-detail leading-[1.6]" data-image-file-size>
        <DownloadMessage
          error={error}
          errorExpanded={errorExpanded}
          note={noteText}
          keptNote={keptNote}
          onErrorExpandedChange={onErrorExpandedChange}
          onNoteChange={onNoteChange}
        />
      </div>
    );
  }

  return (
    <div
      className="my-2.5 text-detail leading-[1.6] text-muted-foreground tabular-nums"
      data-image-file-size
      title={size !== undefined ? byteLabel(size) : undefined}
    >
      <NoteSpace keptNote={keptNote}>
        <div className="truncate">
          {text}
          {stored !== undefined && <span> · In PDF: {fileSize(stored)}</span>}
        </div>
      </NoteSpace>
    </div>
  );
};

const DownloadButton = ({ disabled, pending, onClick }: { disabled: boolean; pending: boolean; onClick: () => void }) => {
  return (
    <Button variant="outline" size="sm" disabled={disabled} onClick={onClick}>
      {pending ? <LoaderCircle aria-hidden="true" className="animate-spin motion-reduce:animate-none" /> : <Download aria-hidden="true" />}
      {pending ? 'Exporting image…' : 'Download image'}
    </Button>
  );
};

/** How the image differs from the page. It's known before the image is read, and only hidden on an error, so nothing below it moves. */
const ImageNote = ({ hidden, note }: { hidden: boolean; note: string | undefined }) => {
  return note ? <p className={cn('my-2.5 text-xs leading-[1.6]', hidden && 'invisible')}>{note}</p> : null;
};

/** What the download is, or why there is none when no preview has said so. It's hidden, not removed, so nothing below it moves. */
const FormatNote = ({
  format,
  hidden,
  problem,
  showPreview,
}: {
  format?: 'jpeg' | 'png';
  hidden: boolean;
  problem: string | undefined;
  showPreview: boolean;
}) => {
  const saved =
    format === 'jpeg' ? 'JPEG · saved as it is in the PDF, so it may look different from the page.' : 'PNG · saved at full size.';
  const text = format ? saved : !showPreview && problem;

  return text ? <p className={cn('mt-2 max-w-[54ch] text-xs leading-[1.6] text-muted-foreground', hidden && 'invisible')}>{text}</p> : null;
};

/** A failed export's error, unless the preview or the format note already shows it. */
const downloadErrorText = (
  clickError: string | undefined,
  exportError: string | undefined,
  unavailable: string | undefined,
  previewError: string | undefined
) => {
  const reason = clickError ?? exportError;

  if (!reason || reason === unavailable || reason === previewError) {
    return undefined;
  }

  return `${clickError ? 'Download failed' : 'Download unavailable'}: ${reason}`;
};

export const ImageDownload = ({
  object,
  objects,
  extractImage,
  extractStream,
  showPreview = false,
}: {
  object: PdfObjectRecord;
  objects: Map<string, PdfObjectRecord>;
  extractImage: (id: string) => Promise<StreamResult>;
  extractStream: ExtractStream;
  showPreview?: boolean;
}) => {
  const download = async () => {
    if (!plan) {
      return;
    }

    const token = ++request.current;

    setPending(true);
    notices.setError(IMAGE_ROW, undefined);

    setState((current) => {
      return current.retryable ? { ...current, exportError: undefined, retryable: undefined } : current;
    });

    try {
      await queueImageWork(async () => {
        if (request.current !== token) {
          return;
        }

        const file = await buildImageFile(object, objects, extractImage, extractStream);

        if (request.current === token) {
          saveFile(file.blob, file.filename);

          setState((current) => {
            return { ...current, exportError: undefined, note: file.note, retryable: undefined, size: file.blob.size };
          });
        }
      });
    } catch (reason) {
      if (request.current === token) {
        notices.setError(IMAGE_ROW, message(reason));
      }
    } finally {
      if (request.current === token) {
        setPending(false);
      }
    }
  };

  const { ref, visible } = useVisible(true);
  const [pending, setPending] = useState(false);
  const notices = useDownloadNotices(object.id);
  const [state, setState] = useState<{
    /** The object the rest is for. */
    object?: PdfObjectRecord;
    size?: number;
    note?: string;
    image?: string;
    previewError?: string;
    exportError?: string;
    // The export failed in the browser's canvas or PNG encoder, so another attempt can succeed.
    retryable?: boolean;
  }>({});
  const request = useRef(0);
  // The object being read. That goes on when the card is scrolled away, so a slow image isn't decoded again.
  const started = useRef<PdfObjectRecord>(undefined);

  useEffect(
    () => {
      const counter = request;

      return () => {
        started.current = undefined;
        counter.current++;
      };
    },
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- object identity is the trigger that invalidates in-flight requests.
    [object]
  );

  const { note, plan, problem, unavailable } = useMemo(() => {
    return downloadPlan(object, objects);
  }, [object, objects]);
  const loaded = state.object === object;
  const unsaveable = Boolean(state.exportError && !state.retryable);

  useEffect(() => {
    if (!visible || loaded || !plan) {
      return;
    }

    let waiting = true;

    void queueImageWork(async () => {
      if (!waiting || started.current === object) {
        return;
      }

      started.current = object;

      try {
        const file = await buildImageFile(object, objects, extractImage, extractStream);

        if (started.current !== object) {
          return;
        }

        const { previewError, thumbnail } = showPreview && plan.pixels ? await previewOf(plan.pixels, file.blob, extractStream) : {};

        if (started.current === object) {
          setState({ image: thumbnail && URL.createObjectURL(thumbnail), note: file.note, object, previewError, size: file.blob.size });
        }
      } catch (reason) {
        if (started.current === object) {
          setState({ ...exportFailure(reason), object });
        }
      }
    });

    return () => {
      waiting = false;
    };
  }, [object, objects, plan, extractImage, extractStream, loaded, showPreview, visible]);

  // The browser reports an image's address to performance observers, including the analytics beacon. A data: address
  // would carry the start of the image's bytes, so the thumbnail gets a random blob: address, freed once it's replaced.
  useEffect(() => {
    const url = state.image;

    return () => {
      if (url) {
        URL.revokeObjectURL(url);
      }
    };
  }, [state.image]);

  const downloadError = downloadErrorText(
    notices.errors.get(IMAGE_ROW),
    state.exportError,
    unavailable,
    showPreview ? state.exportError : undefined
  );

  return (
    <div ref={ref}>
      {showPreview && <ImagePreview error={state.previewError} image={state.image} objectId={object.id} problem={problem} />}
      <ImageNote hidden={Boolean(state.previewError)} note={note} />
      <DownloadSize
        error={downloadError}
        errorExpanded={notices.expanded.has(IMAGE_ROW)}
        failed={Boolean(unavailable || state.exportError)}
        inCard={showPreview}
        note={state.note}
        keptNote={notices.notes.get(IMAGE_ROW)}
        object={object}
        size={state.size}
        onErrorExpandedChange={(expanded) => {
          notices.setExpanded(IMAGE_ROW, expanded);
        }}
        onNoteChange={(note) => {
          notices.setNote(IMAGE_ROW, note);
        }}
      />
      <DownloadButton
        // When the image data can't be exported, a click could only repeat the error. A canvas or PNG encoding failure, in the
        // background or on a click, can be one-off, such as the browser running short of canvas memory, so the button stays enabled.
        disabled={pending || !plan || unsaveable}
        pending={pending}
        onClick={() => {
          return void download();
        }}
      />
      <FormatNote format={plan?.format} hidden={unsaveable} problem={problem} showPreview={showPreview} />
    </div>
  );
};

const message = (reason: unknown) => {
  return reason instanceof Error ? reason.message : 'The browser could not process this image.';
};
