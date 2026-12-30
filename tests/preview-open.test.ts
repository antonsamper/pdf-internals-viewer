import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { isEngineStartFailure } from '../src/lib/app-files';
import { openPreview } from '../src/lib/pdf/preview-open';
import { suspend } from './suspend';

type Engine = Parameters<typeof openPreview>[0];

const blank = {
  close: async () => {
    return undefined;
  },
};

/** An engine whose first open, of the blank PDF, and second, of the user's file, are settled by the test. */
const fakeEngine = () => {
  const [start, file] = [Promise.withResolvers<unknown>(), Promise.withResolvers<unknown>()];
  const open = vi.fn().mockReturnValueOnce(start.promise).mockReturnValueOnce(file.promise);
  // The real engine rejects the open it was stopped in, with the code it also gives when it can't start.
  const destroy = vi.fn(async () => {
    file.reject(Object.assign(new Error('engine destroyed'), { code: 'RuntimeUnavailable' }));
  });

  return { destroy, engine: { destroy, open } as unknown as Engine, file, open, start };
};

const bytes = new Uint8Array([1, 2, 3]);
const TIMED_OUT = 'PDFium didn’t finish opening this PDF within 60 seconds, so the preview stopped.';

describe('opening a file for the preview', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts the limit once the engine has started, then stops the engine and says why', async () => {
    const { destroy, engine, open, start } = fakeEngine();
    const failed = vi.fn();
    const opening = openPreview(engine, bytes, undefined).catch(failed);

    await vi.advanceTimersByTimeAsync(600_000);
    expect(open).toHaveBeenCalledTimes(1);
    start.resolve(blank);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(open).toHaveBeenCalledTimes(2);
    expect(failed).not.toHaveBeenCalled();
    expect(destroy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await opening;
    expect(failed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: TIMED_OUT }));
    expect(isEngineStartFailure(failed.mock.calls[0]?.[0])).toBe(false);
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('gives a file that opens in time, with its password and a copy of its bytes, and leaves the engine running', async () => {
    const { destroy, engine, file, open, start } = fakeEngine();
    const document = {};
    const opening = openPreview(engine, bytes, 'secret');

    start.resolve(blank);
    await vi.advanceTimersByTimeAsync(59_000);
    file.resolve(document);
    expect(await opening).toBe(document);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(destroy).not.toHaveBeenCalled();
    const [input, options] = open.mock.calls[1] as [{ bytes: ArrayBuffer }, unknown];

    expect(options).toEqual({ password: 'secret' });
    expect(new Uint8Array(input.bytes)).toEqual(bytes);
    expect(input.bytes).not.toBe(bytes.buffer);
  });

  it('does not count the time a phone suspended the page', async () => {
    const { destroy, engine, file, start } = fakeEngine();
    const document = {};
    const opening = openPreview(engine, bytes, undefined);

    start.resolve(blank);
    await vi.advanceTimersByTimeAsync(5000);
    await suspend(600_000);
    expect(destroy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5000);
    file.resolve(document);
    expect(await opening).toBe(document);
  });

  it('still stops a file that never opens after the page was suspended', async () => {
    const { destroy, engine, start } = fakeEngine();
    const failed = vi.fn();

    void openPreview(engine, bytes, undefined).catch(failed);
    start.resolve(blank);
    await vi.advanceTimersByTimeAsync(5000);
    await suspend(600_000);
    // The sleep counts as one second.
    await vi.advanceTimersByTimeAsync(53_999);
    expect(failed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(failed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: TIMED_OUT }));
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('passes on the failure of an engine that does not start', async () => {
    const { engine, open, start } = fakeEngine();
    const failure = Object.assign(new Error('engine failed to boot'), { code: 'RuntimeUnavailable' });

    start.reject(failure);
    await expect(openPreview(engine, bytes, undefined)).rejects.toBe(failure);
    expect(open).toHaveBeenCalledTimes(1);
  });
});
