import type { PdfObjectRecord, StreamResult } from './types';

import { MAX_DAMAGED_STREAMS, MAX_PAGE_CHECK_BYTES, PAGE_CHECK_MS } from './limits';
import { pageContentIds } from './page-text';
import { timeSlice } from './time-slice';

/**
 * Errors for a filter the inspector doesn't decode. PDFium may read the stream, so they say nothing about its data. A filter given by
 * a reference isn't one of them, as it can be Flate.
 */
const UNSUPPORTED_FILTER =
  /^(?:Decoded inspection does not support (?!\/Unsupported indirect filter)|Unsupported inspection stream filter)/;

export interface PageStreamCheck {
  /** The content streams whose data is cut off or damaged. */
  damaged: string[];
  /** False when some streams weren't read, so any of those may be damaged too. */
  complete: boolean;
}

export interface PageStreamCheckRequest {
  cancelled: () => boolean;
  /** Decodes a stream without keeping its data, and gives `incomplete` when that is cut off or damaged. */
  checkStream: (id: string) => Promise<StreamResult>;
  objects: Map<string, PdfObjectRecord>;
  /** The pages to check. One that couldn't be found is undefined, and leaves the check incomplete. */
  pages: (Pick<PdfObjectRecord, 'value'> | undefined)[];
  /** Ends the check at once, without waiting for the stream being decoded. The check then counts as incomplete. */
  stop?: AbortSignal;
}

/** Rejects once `signal` aborts. */
const aborted = (signal?: AbortSignal) => {
  const stopping = new Promise<never>((_, reject) => {
    signal?.addEventListener(
      'abort',
      () => {
        return reject(signal.reason);
      },
      { once: true }
    );
  });

  // The signal can also abort when nothing waits for it any more.
  stopping.catch(() => {
    return undefined;
  });

  return stopping;
};

/** Finds the content streams of `pages` that are cut off or damaged, until it reaches a limit on its work. */
export const checkPageStreams = async (
  { cancelled, checkStream, objects, pages, stop }: PageStreamCheckRequest,
  now = () => {
    return performance.now();
  }
): Promise<PageStreamCheck> => {
  const deadline = now() + PAGE_CHECK_MS;
  const pause = timeSlice(now);
  const stopping = aborted(stop);
  const checked = new Set<string>();
  const damaged: string[] = [];
  let complete = true;
  let decodedBytes = 0;

  const stopped = () => {
    return (
      cancelled() || stop?.aborted || now() >= deadline || decodedBytes >= MAX_PAGE_CHECK_BYTES || damaged.length >= MAX_DAMAGED_STREAMS
    );
  };

  const check = async (id: string) => {
    try {
      const { alreadyDecoded, byteLength = 0, error, incomplete } = await Promise.race([checkStream(id), stopping]);

      decodedBytes += alreadyDecoded ? 0 : byteLength;

      if (incomplete) {
        damaged.push(id);
      } else if (error && !UNSUPPORTED_FILTER.test(error)) {
        complete = false;
      }
    } catch {
      complete = false;
    }
  };

  const uncheckedIds = (page: PageStreamCheckRequest['pages'][number]) => {
    const contents: ReturnType<typeof pageContentIds> = page ? pageContentIds(page, objects) : { complete: false, ids: [] };

    complete &&= contents.complete && !contents.missing && !contents.unread;

    // The parser didn't read these as streams, so there's nothing to decode.
    for (const id of contents.damaged ?? []) {
      if (!checked.has(id)) {
        checked.add(id);
        damaged.push(id);
      }
    }

    return contents.ids.filter((id) => {
      return !checked.has(id);
    });
  };

  for (const page of pages) {
    if (stopped()) {
      return { complete: false, damaged };
    }

    for (const id of uncheckedIds(page)) {
      if (stopped()) {
        return { complete: false, damaged };
      }

      checked.add(id);
      // oxlint-disable-next-line react-doctor/async-await-in-loop -- sequential: the check must stop at its limits and as soon as the search is cancelled.
      await check(id);
    }

    await pause();
  }

  return { complete, damaged };
};
