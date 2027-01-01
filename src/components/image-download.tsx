import type { ReactNode } from 'react';

import { Download, LoaderCircle, ImageOff } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

import type { ImagePlan } from '@/lib/pdf/resource-tools';
import type { ExtractStream, PdfObjectRecord, StreamResult } from '@/lib/pdf/types';
import type { KeptNote } from '@/lib/use-download-notices';

import { BusyButton } from '@/components/busy-button';
import { DownloadMessage, NoteSpace } from '@/components/download-error';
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

const ORIGINAL = 'Download original JPEG';
const TRANSPARENT = 'Download PNG with transparency';
const SAVE_ONLY = 'No preview, but you can save this image';
const JPEG_TEXT = 'JPEG · saved as it is in the PDF, so it may look different from the page.';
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

const pngText = ({ height, image, width }: ImagePlan) => {
  const enlarged = image && (width > image.width || height > image.height);
  const size = enlarged ? `and enlarged to ${width} × ${height} to fit its mask` : 'at full size';

  return `PNG · converted from the image in the PDF, ${size}.`;
};

/** The export plan for an image, or why it can't be exported, and why it's clear from the start that it has no preview. */
const downloadPlan = (...image: Parameters<typeof imageDownloadPlan>) => {
  try {
    const plan = imageDownloadPlan(...image);
    const { converted, pixels, problem } = plan;

    return {
      converted,
      note: pixels?.note,
      plan,
      problem: problem && `${SAVE_ONLY}: ${problem}`,
      saved: plan.format === 'png' ? pngText(plan.pixels) : JPEG_TEXT,
      transparent: Boolean(pixels?.mask ?? pixels?.key),
    };
  } catch (reason) {
    return { converted: false, plan: undefined, problem: `${UNAVAILABLE}: ${message(reason)}`, unavailable: message(reason) };
  }
};

type DownloadPlan = ReturnType<typeof downloadPlan> & {
  /** For a JPEG with a mask, what the card says when it's shown the other way: without its transparency, or with it. */
  other?: ReturnType<typeof downloadPlan>;
};

const cardPlan = (object: PdfObjectRecord, objects: Map<string, PdfObjectRecord>, opaque: boolean): DownloadPlan => {
  const whole = downloadPlan(object, objects);

  if (!whole.converted) {
    return whole;
  }

  const plain = downloadPlan(object, objects, true);

  return opaque ? { ...plain, other: whole } : { ...whole, other: plain };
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
  transparent,
}: {
  error: string | undefined;
  image: string | undefined;
  objectId: string;
  problem: string | undefined;
  transparent: boolean | undefined;
}) => {
  const reason = error ?? problem;

  if (image) {
    return (
      <img
        src={image}
        alt={`Image object ${objectId}`}
        className={cn(
          'my-3 block size-40 max-w-full rounded-md border object-contain p-2',
          transparent ? 'bg-checkerboard' : 'bg-background'
        )}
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

const DownloadButtons = ({
  converted,
  disabled,
  masked,
  pending,
  unavailable,
  onDownload,
}: {
  converted: boolean;
  disabled: boolean;
  /** Whether it's a JPEG with a mask. When the mask is damaged, only the original can be saved, and its button stays where it was. */
  masked: boolean;
  /** The label of the button in use. */
  pending: string | undefined;
  /** Whether it was clear from the start that the image can't be saved. */
  unavailable: boolean;
  onDownload: (label: string) => void;
}) => {
  return (
    <div className="flex flex-wrap gap-2 narrow:gap-4">
      {(masked ? [TRANSPARENT, ORIGINAL] : ['Download image']).map((label) => {
        const Icon = pending === label ? LoaderCircle : Download;

        return (
          <BusyButton
            key={label}
            variant="outline"
            size="sm"
            className="narrow:tap-area"
            disabled={unavailable}
            busy={disabled || Boolean(pending) || (label === TRANSPARENT && !converted)}
            onClick={() => {
              onDownload(label);
            }}
          >
            <Icon aria-hidden="true" className={cn(pending === label && 'animate-spin motion-reduce:animate-none')} />
            <span className="grid *:[grid-area:1/1]">
              <span className={cn(pending === label && 'invisible')}>{label}</span>
              <span className={cn(pending !== label && 'invisible')}>Exporting image…</span>
            </span>
          </BusyButton>
        );
      })}
    </div>
  );
};

/** As tall as the longer of two texts, so nothing below it moves when the other one replaces `children`. */
const SteadyText = ({ children, hidden, other }: { children: string; hidden: boolean; other: string | undefined }) => {
  return (
    <span className="grid *:[grid-area:1/1]">
      <span className={cn(hidden && 'invisible')}>{children}</span>
      {other && <span className="invisible">{other}</span>}
    </span>
  );
};

/** How the image differs from the page. It's known before the image is read, and only hidden on an error, so nothing below it moves. */
const ImageNote = ({ hidden, note, other }: { hidden: boolean; note: string | undefined; other: string | undefined }) => {
  return note ? (
    <p className="my-2.5 text-xs leading-[1.6]">
      <SteadyText hidden={hidden} other={other}>
        {note}
      </SteadyText>
    </p>
  ) : null;
};

/** What the download is, or why there is none when no preview has said so. It's hidden, not removed, so nothing below it moves. */
const FormatNote = ({
  hidden,
  other,
  problem,
  saved,
  showPreview,
}: {
  hidden: boolean;
  other: string | undefined;
  problem: string | undefined;
  saved: string | undefined;
  showPreview: boolean;
}) => {
  const text = saved ?? (!showPreview && problem);

  return text ? (
    <p className="mt-2 max-w-[54ch] text-xs leading-[1.6] text-muted-foreground">
      <SteadyText hidden={hidden} other={other}>
        {text}
      </SteadyText>
    </p>
  ) : null;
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
  const download = async (label: string) => {
    if (!plan) {
      return;
    }

    const token = ++request.current;

    setPending(label);
    notices.setError(IMAGE_ROW, undefined);

    setState((current) => {
      return current.retryable && label !== ORIGINAL ? { ...current, exportError: undefined, retryable: undefined } : current;
    });

    try {
      await queueImageWork(async () => {
        if (request.current !== token) {
          return;
        }

        const wanted = label === ORIGINAL ? imageDownloadPlan(object, objects, true) : plan;
        const file = await buildImageFile(object.id, wanted, extractImage, extractStream);

        if (request.current === token) {
          saveFile(file.blob, file.filename);

          setState((current) => {
            return label === ORIGINAL
              ? current
              : { ...current, exportError: undefined, note: file.note, retryable: undefined, size: file.blob.size };
          });
        }
      });
    } catch (reason) {
      if (request.current === token && label === TRANSPARENT && !(reason instanceof ImageCanvasError)) {
        // The card loads again without the mask, and says that it did.
        started.current = undefined;
        setState({});
        setOpaque(object);
        notices.setError(IMAGE_ROW, "nothing was saved, because the PNG couldn't be made.");
      } else if (request.current === token) {
        notices.setError(IMAGE_ROW, message(reason));
      }
    } finally {
      if (request.current === token) {
        setPending(undefined);
      }
    }
  };

  const { ref, visible } = useVisible(true);
  const [pending, setPending] = useState<string>();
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
  // A JPEG whose mask turned out to be damaged. It's shown and saved without its transparency.
  const [opaque, setOpaque] = useState<PdfObjectRecord>();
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

  const { converted, note, other, plan, problem, saved, transparent, unavailable } = useMemo(() => {
    return cardPlan(object, objects, opaque === object);
  }, [object, objects, opaque]);
  const loaded = state.object === object;
  const unsaveable = Boolean(state.exportError && !state.retryable);

  useEffect(() => {
    if (!visible || loaded || !plan) {
      return;
    }

    let waiting = true;

    const fail = (failure: ReturnType<typeof exportFailure>) => {
      if (plan.converted && !failure.retryable) {
        started.current = undefined;
        setOpaque(object);
      } else {
        setState({ ...failure, object });
      }
    };

    void queueImageWork(async () => {
      if (!waiting || started.current === object) {
        return;
      }

      started.current = object;

      try {
        const file = await buildImageFile(object.id, plan, extractImage, extractStream);

        if (started.current !== object) {
          return;
        }

        const { previewError, thumbnail } = showPreview && plan.pixels ? await previewOf(plan.pixels, file.blob, extractStream) : {};

        if (started.current === object) {
          setState({ image: thumbnail && URL.createObjectURL(thumbnail), note: file.note, object, previewError, size: file.blob.size });
        }
      } catch (reason) {
        if (started.current === object) {
          fail(exportFailure(reason));
        }
      }
    });

    return () => {
      waiting = false;
    };
  }, [object, plan, extractImage, extractStream, loaded, showPreview, visible]);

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
      {showPreview && (
        <ImagePreview error={state.previewError} image={state.image} objectId={object.id} problem={problem} transparent={transparent} />
      )}
      <ImageNote hidden={Boolean(state.previewError)} note={note} other={other?.note} />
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
      <DownloadButtons
        converted={converted}
        // When the image data can't be exported, a click could only repeat the error. A canvas or PNG encoding failure, in the
        // background or on a click, can be one-off, such as the browser running short of canvas memory, so the button stays enabled.
        disabled={unsaveable}
        masked={other !== undefined}
        pending={pending}
        unavailable={!plan}
        onDownload={download}
      />
      <FormatNote hidden={unsaveable} other={other?.saved} problem={problem} saved={saved} showPreview={showPreview} />
    </div>
  );
};

const message = (reason: unknown) => {
  return reason instanceof Error ? reason.message : 'The browser could not process this image.';
};
