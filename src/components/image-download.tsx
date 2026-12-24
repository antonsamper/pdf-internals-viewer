import type { ReactNode } from 'react';

import { Download, LoaderCircle, ImageOff } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import type { PdfObjectRecord, StreamResult } from '@/lib/pdf/types';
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

/** The export plan for an image, or why it cannot be exported. */
const downloadPlan = (object: PdfObjectRecord) => {
  try {
    return { plan: imageDownloadPlan(object), unavailable: undefined };
  } catch (reason) {
    return { plan: undefined, unavailable: message(reason) };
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
  unavailable,
}: {
  error: string | undefined;
  image: string | undefined;
  objectId: string;
  unavailable: string | undefined;
}) => {
  const reason = unavailable ?? error;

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
        !unavailable && 'h-40 [overflow-anchor:none]',
        'bg-sidebar text-detail text-muted-foreground',
        'rounded-md border border-dashed'
      )}
      role="status"
    >
      {reason ? (
        <>
          <ImageOff aria-hidden="true" className="size-4.5 shrink-0" />
          <PreviewStatus title={reason}>Preview unavailable: {reason}</PreviewStatus>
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
  /** Set when the image leaves out a cut-off predictor row. */
  note: string | undefined;
  keptNote: KeptNote | undefined;
  object: PdfObjectRecord;
  size: number | undefined;
  onErrorExpandedChange: (expanded: boolean) => void;
  onNoteChange: (note: KeptNote) => void;
}) => {
  let text = failed ? 'Download size unavailable' : 'Calculating download size…';

  if (size !== undefined) {
    text = `Download: ${fileSize(size)}`;
  }

  const noteText = shownNote(cutRowDownloadText(size, note, object.stream?.length), keptNote, failed);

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
          {object.stream && <span> · In PDF: {fileSize(object.stream.length)}</span>}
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

/** What the export keeps and drops for the image's format, or why there is no export. */
const exportNote = (plan: ReturnType<typeof imageDownloadPlan> | undefined, unavailable: string | undefined) => {
  if (unavailable) {
    return `Image export unavailable: ${unavailable}`;
  }

  return plan?.format === 'jpeg'
    ? 'JPEG · embedded file, without page masks, colour adjustments, or transforms.'
    : 'PNG · full image dimensions, without page transforms. Up to 4 megapixels / 4096 pixels per side.';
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
  extractImage,
  showPreview = false,
}: {
  object: PdfObjectRecord;
  extractImage: (id: string) => Promise<StreamResult>;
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

        const file = await buildImageFile(object, extractImage);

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

  const { ref, visible } = useVisible();
  const [pending, setPending] = useState(false);
  const notices = useDownloadNotices(object.id);
  const [state, setState] = useState<{
    size?: number;
    note?: string;
    image?: string;
    previewError?: string;
    exportError?: string;
    // The export failed in the browser's canvas or PNG encoder, so another attempt can succeed.
    retryable?: boolean;
  }>({});
  const request = useRef(0);

  useEffect(
    () => {
      const counter = request;

      return () => {
        counter.current++;
      };
    },
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- object identity is the trigger that invalidates in-flight requests.
    [object]
  );

  const { plan, unavailable } = downloadPlan(object);

  useEffect(() => {
    if (!visible) {
      return;
    }

    let active = true;

    void queueImageWork(async () => {
      if (!active) {
        return;
      }

      try {
        const file = await buildImageFile(object, extractImage);

        if (!active) {
          return;
        }

        let thumbnail: Blob | undefined;
        let previewError: string | undefined;

        if (showPreview) {
          try {
            thumbnail = await imageThumbnail(object, file.blob);
          } catch (reason) {
            previewError = message(reason);
          }
        }

        if (active) {
          setState({ image: thumbnail && URL.createObjectURL(thumbnail), note: file.note, previewError, size: file.blob.size });
        }
      } catch (reason) {
        if (active) {
          setState({
            exportError: message(reason),
            previewError: message(reason),
            retryable: reason instanceof ImageCanvasError,
          });
        }
      }
    });

    return () => {
      active = false;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- effect reloads the thumbnail when any of these inputs change.
  }, [object, extractImage, showPreview, visible]);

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
    showPreview ? state.previewError : undefined
  );

  return (
    <div ref={ref}>
      {showPreview && <ImagePreview error={state.previewError} image={state.image} objectId={object.id} unavailable={unavailable} />}
      <DownloadSize
        error={downloadError}
        errorExpanded={notices.expanded.has(IMAGE_ROW)}
        failed={Boolean(unavailable || state.exportError)}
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
        disabled={pending || !plan || Boolean(state.exportError && !state.retryable)}
        pending={pending}
        onClick={() => {
          return void download();
        }}
      />
      <p className="mt-2 max-w-[54ch] text-xs leading-[1.6] text-muted-foreground">{exportNote(plan, unavailable)}</p>
    </div>
  );
};

const message = (reason: unknown) => {
  return (reason instanceof Error ? reason.message : 'The browser could not process this image.').replace(
    /^(Thumbnail|Image export) unavailable:\s*/,
    ''
  );
};
