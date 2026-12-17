import { describe, expect, it, vi } from 'vitest';

import type { StreamResult } from '../src/lib/pdf/types';

import { sizeQueue } from '../src/lib/pdf/size-queue';

const size = (objectId: string, byteLength: number): StreamResult => {
  return { byteLength, bytes: new Uint8Array(), mode: 'decoded', objectId, text: '', truncated: false };
};

/** A size reader whose reads stay pending until the test settles them. */
const controlledReader = () => {
  const pending = new Map<string, { reject: (error: Error) => void; resolve: (result: StreamResult) => void }>();
  const read = vi.fn((id: string) => {
    return new Promise<StreamResult>((resolve, reject) => {
      pending.set(id, { reject, resolve });
    });
  });

  return { pending, read };
};

const settle = () => {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
};

describe('download size queue', () => {
  it('reads each stream once and shares the result with later callers', async () => {
    const { pending, read } = controlledReader();
    const sizeOf = sizeQueue(read);
    const first = sizeOf('5 0');
    const second = sizeOf('5 0');

    pending.get('5 0')!.resolve(size('5 0', 12));
    await expect(Promise.all([first, second])).resolves.toEqual([size('5 0', 12), size('5 0', 12)]);
    await expect(sizeOf('5 0')).resolves.toEqual(size('5 0', 12));
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('keeps a size error for later callers instead of reading the stream again', async () => {
    const { pending, read } = controlledReader();
    const sizeOf = sizeQueue(read);
    const failed = { ...size('5 0', 0), byteLength: undefined, error: 'Decoded stream exceeds the 32 MiB inspection limit.' };
    const first = sizeOf('5 0');

    pending.get('5 0')!.resolve(failed);
    await first;
    await expect(sizeOf('5 0')).resolves.toEqual(failed);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('reads the next stream only once the one before it has finished', async () => {
    const { pending, read } = controlledReader();
    const sizeOf = sizeQueue(read);
    const first = sizeOf('5 0');
    const second = sizeOf('6 0');

    expect(
      read.mock.calls.map(([id]) => {
        return id;
      })
    ).toEqual(['5 0']);
    pending.get('5 0')!.resolve(size('5 0', 1));
    await first;
    await settle();
    expect(
      read.mock.calls.map(([id]) => {
        return id;
      })
    ).toEqual(['5 0', '6 0']);
    pending.get('6 0')!.resolve(size('6 0', 2));
    await expect(second).resolves.toEqual(size('6 0', 2));
  });

  it('drops a waiting read once every caller has cancelled it', async () => {
    const { pending, read } = controlledReader();
    const sizeOf = sizeQueue(read);
    const unmounted = new AbortController();
    const first = sizeOf('5 0');
    const dropped = sizeOf('6 0', unmounted.signal);
    const kept = sizeOf('7 0');

    unmounted.abort();
    await expect(dropped).rejects.toBe(unmounted.signal.reason);
    pending.get('5 0')!.resolve(size('5 0', 1));
    await first;
    await settle();
    expect(
      read.mock.calls.map(([id]) => {
        return id;
      })
    ).toEqual(['5 0', '7 0']);
    pending.get('7 0')!.resolve(size('7 0', 3));
    await expect(kept).resolves.toEqual(size('7 0', 3));
  });

  it('keeps a waiting read while another caller still wants it', async () => {
    const { pending, read } = controlledReader();
    const sizeOf = sizeQueue(read);
    const unmounted = new AbortController();
    const first = sizeOf('5 0');
    const cancelled = sizeOf('6 0', unmounted.signal);
    const shown = sizeOf('6 0');

    unmounted.abort();
    await expect(cancelled).rejects.toBe(unmounted.signal.reason);
    pending.get('5 0')!.resolve(size('5 0', 1));
    await first;
    await settle();
    pending.get('6 0')!.resolve(size('6 0', 2));
    await expect(shown).resolves.toEqual(size('6 0', 2));
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('rejects at once for a caller that has already cancelled, without reading', async () => {
    const { read } = controlledReader();
    const unmounted = new AbortController();

    unmounted.abort();
    await expect(sizeQueue(read)('5 0', unmounted.signal)).rejects.toBe(unmounted.signal.reason);
    expect(read).not.toHaveBeenCalled();
  });

  it('reads a stream again after a read that failed outright', async () => {
    const { pending, read } = controlledReader();
    const sizeOf = sizeQueue(read);
    const failed = sizeOf('5 0');

    pending.get('5 0')!.reject(new Error('PDF inspection was cancelled.'));
    await expect(failed).rejects.toThrow('PDF inspection was cancelled.');
    await settle();
    const retried = sizeOf('5 0');

    pending.get('5 0')!.resolve(size('5 0', 4));
    await expect(retried).resolves.toEqual(size('5 0', 4));
    expect(read).toHaveBeenCalledTimes(2);
  });
});
