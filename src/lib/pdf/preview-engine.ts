import type { localEngine } from '@embedpdf/engine';

import { startAwakeTimer } from './awake-timer';
import { startEngine, withTimeout } from './engine-load';
import { MAX_RENDER_PIXELS } from './limits';
import { openPreview } from './preview-open';

/**
 * How long PDFium has to draw one page of the preview, once it is free to start and the file is open. The slowest real pages found,
 * scanned and geological maps of 18 to 36 MB, take up to 8 seconds, and 32 on a CPU seven times slower.
 */
export const PREVIEW_DRAW_TIMEOUT_MS = 60_000;
/** The draw limit is counted in steps, so a tab that a phone suspended loses one step at most when it wakes, not all the time it slept. */
const DRAW_STEP_MS = 5000;

/** How long PDFium has to stop drawing before the preview replaces its engine, or as long as opening the file took if that is longer. */
export const PREVIEW_STOP_TIMEOUT_MS = 5000;

const ignore = () => {
  return undefined;
};

/**
 * Opens the PDF for the preview and draws its pages one at a time, each with a time limit. PDFium stops a draw only between some of
 * its steps, and one step can take minutes. When it doesn't stop, a new engine opens the file again, so other pages still draw.
 *
 * `onReopenFailure` hears why that new engine couldn't open the file.
 */
export const startPreview = (
  createEngine: () => PreviewEngine,
  bytes: Uint8Array,
  password: string | undefined,
  onReopenFailure: (reason: unknown) => void
) => {
  /** Pages that took too long, with the width they were drawn at. Going back to one shows that straight away, instead of drawing it again. */
  const tooSlow = new Set<string>();
  let closed = false;
  let document: PreviewDocument | null = null;
  let engine: PreviewEngine;
  let openingMs = 0;
  let stopClock = () => {
    return 0;
  };

  const open = async () => {
    const created = createEngine();

    engine = created;

    try {
      const openedDocument = await openPreview(
        {
          destroy: () => {
            return created.destroy();
          },
          // `openPreview` opens the file last, once the engine has loaded, so the clock leaves out a slow download.
          open: (...input) => {
            stopClock();
            stopClock = startAwakeTimer(Number.POSITIVE_INFINITY);

            return created.open(...input);
          },
        },
        bytes,
        password
      );

      document = openedDocument;
      // PDFium numbers a page without an object of its own from here on. Listing the pages gives them those numbers, so a file
      // that is opened again has to go through both for its pages to have the numbers they had before.
      const nextObjectNumber = openedDocument.objectNumbers.take();
      const { pages } = await openedDocument.pages.list();

      openingMs = stopClock();

      return { document: openedDocument, nextObjectNumber, pages };
    } finally {
      stopClock();
    }
  };

  let opened = open();
  const firstOpened = opened;

  /** Settles once PDFium has stopped drawing, or a new engine has opened the file. */
  const whenFree = async (current: typeof opened) => {
    // A new engine has to open the file again, so replacing one sooner than that could take longer than waiting for it.
    const stopMs = Math.max(PREVIEW_STOP_TIMEOUT_MS, openingMs);

    try {
      // The engine takes one request at a time, so it answers this one only when it has stopped.
      await withTimeout(startEngine(engine), stopMs, 'PDFium didn’t stop drawing.', ignore);

      return await current;
    } catch (error) {
      if (closed) {
        throw error;
      }

      document = null;
      void engine.destroy().catch(ignore);

      return open();
    }
  };

  /** Draws a page once PDFium is free. `image` settles with null when the page takes too long. */
  const draw = (page: Pick<PreviewPages[number], 'ref' | 'rotation'>, width: number) => {
    const key = `${page.ref.objectNumber} ${width}`;
    let cancelled = false;
    let stop: (() => void) | null = null;

    const drawPage = async () => {
      if (tooSlow.has(key)) {
        return null;
      }

      const current = await opened;

      if (cancelled) {
        return null;
      }

      const request = current.document.page(page.ref).render.image({
        // The plan keeps the image within the budget; the engine checks it again before it allocates the bitmap.
        maxOutputPixels: MAX_RENDER_PIXELS,
        rotation: page.rotation,
        viewport: { kind: 'width', width },
      });

      stop = () => {
        stop = null;
        request.abort();
        opened = whenFree(opened);
        opened.catch(onReopenFailure);
      };

      let timer: ReturnType<typeof setInterval> | undefined;
      const timedOut = new Promise<null>((resolve) => {
        let left = PREVIEW_DRAW_TIMEOUT_MS;

        timer = setInterval(() => {
          left -= DRAW_STEP_MS;

          if (left <= 0) {
            tooSlow.add(key);
            // First, because stopping the draw makes `request` reject.
            resolve(null);
            stop?.();
          }
        }, DRAW_STEP_MS);
      });

      try {
        return await Promise.race([request, timedOut]);
      } finally {
        clearInterval(timer);
        stop = null;
      }
    };

    return {
      cancel: () => {
        cancelled = true;
        stop?.();
      },
      image: drawPage(),
    };
  };

  const close = () => {
    closed = true;
    stopClock();
    // Explicit close releases document resources; destroy also terminates the
    // dedicated worker, including a renderer stuck on a malformed document.
    void document?.close().catch(ignore);
    void engine.destroy().catch(ignore);
  };

  return { close, draw, opened: firstOpened };
};

type PreviewEngine = Pick<ReturnType<typeof localEngine>, 'destroy' | 'open'>;
type PreviewDocument = Awaited<ReturnType<PreviewEngine['open']>>;
export type PreviewPages = Awaited<ReturnType<PreviewDocument['pages']['list']>>['pages'];
export type Preview = ReturnType<typeof startPreview>;
