import { describe, expect, it, vi } from 'vitest';

import type { PdfObjectRecord, StreamResult } from '../src/lib/pdf/types';

import { MAX_DAMAGED_STREAMS, MAX_PAGE_CHECK_BYTES, PAGE_CHECK_MS } from '../src/lib/pdf/limits';
import { checkPageStreams } from '../src/lib/pdf/page-stream-check';

/** Pages 1 to `count`, each with its own content stream numbered from 101. */
const pagesWithStreams = (count: number) => {
  const pages = Array.from({ length: count }, (_, index) => {
    return {
      id: `${index + 1} 0`,
      value: {
        entries: [{ key: 'Contents', value: { ref: `${index + 101} 0`, text: '', type: 'reference' } }],
        text: '',
        type: 'dictionary',
      },
    } as unknown as PdfObjectRecord;
  });
  const streams = pages.map((_, index) => {
    return { id: `${index + 101} 0`, stream: { filters: ['FlateDecode'], length: 9 } } as unknown as PdfObjectRecord;
  });
  const objects = new Map(
    [...pages, ...streams].map((object) => {
      return [object.id, object];
    })
  );

  return { objects, pages };
};

const result = (fields: Partial<StreamResult>): StreamResult => {
  return { bytes: new Uint8Array(), mode: 'decoded', objectId: '', text: '', truncated: false, ...fields };
};

const atZero = () => {
  return 0;
};

const check = async (
  read: (id: string) => Partial<StreamResult>,
  { cancelled = false, count = 3, now = atZero }: { cancelled?: boolean; count?: number; now?: () => number } = {}
) => {
  const checkStream = vi.fn(async (id: string) => {
    return result(read(id));
  });
  const outcome = await checkPageStreams(
    {
      ...pagesWithStreams(count),
      cancelled: () => {
        return cancelled;
      },
      checkStream,
    },
    now
  );

  return { ...outcome, reads: checkStream.mock.calls.length };
};

describe('checkPageStreams', () => {
  it('stops at once when told to, and keeps what it has found', async () => {
    const stop = new AbortController();
    const checkStream = vi.fn((id: string) => {
      if (id === '101 0') {
        return Promise.resolve(result({ incomplete: true }));
      }

      stop.abort();

      // A stream that takes a long time to decode.
      return new Promise<StreamResult>(() => {
        return undefined;
      });
    });

    const outcome = await checkPageStreams({
      ...pagesWithStreams(3),
      cancelled: () => {
        return false;
      },
      checkStream,
      stop: stop.signal,
    });

    expect(outcome).toEqual({ complete: false, damaged: ['101 0'], whole: new Set() });
    expect(checkStream).toHaveBeenCalledTimes(2);
  });

  it('lists the damaged streams', async () => {
    const outcome = await check((id) => {
      return id === '102 0' ? { incomplete: true } : { byteLength: 5 };
    });

    expect(outcome).toEqual({ complete: true, damaged: ['102 0'], reads: 3, whole: new Set([0, 2]) });
  });

  it.each([
    'Decoded stream exceeds the 32 MiB inspection limit',
    'Decoded inspection stops at chains of 8 filters, and this stream lists 9. Raw stream bytes remain available.',
    'Array buffer allocation failed',
  ])("is incomplete when a stream can't be read: %s", async (error) => {
    expect(
      await check(() => {
        return { error };
      })
    ).toEqual({ complete: false, damaged: [], reads: 3, whole: new Set() });
  });

  it('is complete when a stream has a filter the inspector does not decode', async () => {
    expect(
      await check(() => {
        return { error: 'Decoded inspection does not support /LZWDecode. Raw stream bytes remain available.' };
      })
    ).toEqual({ complete: true, damaged: [], reads: 3, whole: new Set([0, 1, 2]) });
  });

  it('stops at its limit for decoded data, which counts what damaged streams decode to', async () => {
    expect(
      await check((id) => {
        return { byteLength: MAX_PAGE_CHECK_BYTES / 2, ...(id === '101 0' ? { incomplete: true } : {}) };
      })
    ).toEqual({ complete: false, damaged: ['101 0'], reads: 2, whole: new Set([1]) });
  });

  it('leaves streams that were already decoded out of that limit', async () => {
    expect(
      await check(() => {
        return { alreadyDecoded: true, byteLength: MAX_PAGE_CHECK_BYTES };
      })
    ).toEqual({ complete: true, damaged: [], reads: 3, whole: new Set([0, 1, 2]) });
  });

  it('stops once it has found enough damaged streams', async () => {
    const outcome = await check(
      () => {
        return { incomplete: true };
      },
      { count: MAX_DAMAGED_STREAMS + 1 }
    );

    expect(outcome).toMatchObject({ complete: false, reads: MAX_DAMAGED_STREAMS });
    expect(outcome.damaged).toHaveLength(MAX_DAMAGED_STREAMS);
  });

  it('stops at its time limit', async () => {
    let clock = 0;
    const outcome = await check(
      () => {
        clock = PAGE_CHECK_MS;

        return { byteLength: 5 };
      },
      {
        now: () => {
          return clock;
        },
      }
    );

    expect(outcome).toEqual({ complete: false, damaged: [], reads: 1, whole: new Set([0]) });
  });

  it('reads nothing once cancelled', async () => {
    expect(
      await check(
        () => {
          return {};
        },
        { cancelled: true }
      )
    ).toMatchObject({ reads: 0 });
  });
});
