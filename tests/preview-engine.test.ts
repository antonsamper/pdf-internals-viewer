import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { startPreview } from '../src/lib/pdf/preview-engine';
import { suspend } from './suspend';

type CreateEngine = Parameters<typeof startPreview>[0];
type Page = Parameters<ReturnType<typeof startPreview>['draw']>[0];

const destroyed = () => {
  return Object.assign(new Error('engine destroyed'), { code: 'RuntimeUnavailable' });
};

/**
 * An engine that takes one request at a time, as the real one does. A page draws when the test says so. A cancelled draw leaves
 * the engine busy until the test says that PDFium stopped.
 */
const fakeEngine = () => {
  const draws: { drawn: (image: string) => void; objectNumber: number; stopped: () => void }[] = [];
  const pending = new Set<(reason: unknown) => void>();
  let free = Promise.resolve();
  let gone = false;

  const request = <T>(work: Promise<T>) => {
    const result = Promise.withResolvers<T>();

    pending.add(result.reject);
    work.then(result.resolve, result.reject);

    return result.promise;
  };

  const document = {
    close: vi.fn(async () => {
      return undefined;
    }),
    objectNumbers: {
      take: vi.fn(() => {
        return 100;
      }),
    },
    page: (ref: { objectNumber: number }) => {
      return {
        render: {
          image: () => {
            const [image, idle] = [Promise.withResolvers<string>(), Promise.withResolvers<void>()];

            free = idle.promise;
            draws.push({
              drawn: (url) => {
                image.resolve(url);
                idle.resolve();
              },
              objectNumber: ref.objectNumber,
              stopped: idle.resolve,
            });

            // The caller hears about an abort straight away, whether or not PDFium has stopped.
            return Object.assign(request(image.promise), {
              abort: () => {
                image.reject(new Error('aborted'));
              },
            });
          },
        },
      };
    },
    pages: {
      list: vi.fn(async () => {
        return { pages: [] };
      }),
    },
  };
  const open = vi.fn<(input: { bytes: ArrayBuffer }, options?: { password?: string }) => Promise<typeof document>>(() => {
    return gone
      ? Promise.reject(destroyed())
      : request(
          free.then(() => {
            return document;
          })
        );
  });
  const destroy = vi.fn(async () => {
    gone = true;
    for (const reject of pending) {
      reject(destroyed());
    }
  });

  return { destroy, document, draws, open };
};

const page = (objectNumber: number) => {
  return { ref: { objectNumber }, rotation: 0 } as unknown as Page;
};

const setup = () => {
  const engines: ReturnType<typeof fakeEngine>[] = [];
  const createEngine = vi.fn(() => {
    engines.push(fakeEngine());

    return engines.at(-1);
  });
  const reopenFailed = vi.fn();
  const preview = startPreview(createEngine as unknown as CreateEngine, new Uint8Array([1, 2, 3]), 'open sesame', reopenFailed);

  return { createEngine, engines, preview, reopenFailed };
};

describe('drawing pages for the preview', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('stops a page after 60 seconds, and draws others in the same engine when PDFium stops', async () => {
    const { engines, preview } = setup();
    const settled = vi.fn();
    const slow = preview.draw(page(3), 1000);

    void slow.image.then(settled);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledExactlyOnceWith(null);

    engines[0]!.draws[0]!.stopped();
    const next = preview.draw(page(4), 1000);

    await vi.advanceTimersByTimeAsync(600);
    engines[0]!.draws[1]!.drawn('page 4');
    expect(await next.image).toBe('page 4');
    await vi.advanceTimersByTimeAsync(600_000);
    expect(engines).toHaveLength(1);
    expect(engines[0]!.destroy).not.toHaveBeenCalled();
  });

  it('opens the file again with its password when PDFium does not stop, numbering its pages as before', async () => {
    const { engines, preview } = setup();
    const slow = preview.draw(page(3), 1000);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(await slow.image).toBeNull();
    const next = preview.draw(page(4), 1000);

    await vi.advanceTimersByTimeAsync(4999);
    expect(engines).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(engines).toHaveLength(2);
    expect(engines[0]!.destroy).toHaveBeenCalledTimes(1);

    const [first, second] = engines as [ReturnType<typeof fakeEngine>, ReturnType<typeof fakeEngine>];

    // The first open is of the blank PDF that shows the engine has started.
    expect(second.open.mock.calls[1]?.[1]).toEqual({ password: 'open sesame' });
    expect(new Uint8Array(second.open.mock.calls[1]![0].bytes)).toEqual(new Uint8Array([1, 2, 3]));

    for (const { document } of [first, second]) {
      const { list } = document.pages;
      const { take } = document.objectNumbers;

      expect(take).toHaveBeenCalledTimes(1);
      expect(take.mock.invocationCallOrder[0]).toBeLessThan(list.mock.invocationCallOrder[0]!);
    }

    second.draws[0]!.drawn('page 4');
    expect(await next.image).toBe('page 4');
  });

  it('waits longer for PDFium to stop in a file that was slow to open', async () => {
    const { engines, preview } = setup();
    const { document, open } = engines[0]!;

    // The blank PDF is already open, so these are for the file.
    open.mockImplementationOnce(() => {
      return new Promise((resolve) => {
        setTimeout(resolve, 8000, document);
      });
    });

    document.pages.list.mockImplementationOnce(() => {
      return new Promise((resolve) => {
        setTimeout(resolve, 12_000, { pages: [] });
      });
    });

    await vi.advanceTimersByTimeAsync(20_000);
    const left = preview.draw(page(3), 1000);

    left.image.catch(vi.fn());
    await vi.advanceTimersByTimeAsync(0);
    left.cancel();
    await vi.advanceTimersByTimeAsync(19_999);
    expect(engines).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(engines).toHaveLength(2);
  });

  it('does not wait longer for PDFium to stop because the page was suspended while the file opened', async () => {
    const { engines, preview } = setup();
    const { document, open } = engines[0]!;

    open.mockImplementationOnce(() => {
      return new Promise((resolve) => {
        setTimeout(resolve, 2000, document);
      });
    });

    await vi.advanceTimersByTimeAsync(500);
    await suspend(50_000);
    const left = preview.draw(page(3), 1000);

    left.image.catch(vi.fn());
    await vi.advanceTimersByTimeAsync(0);
    left.cancel();
    await vi.advanceTimersByTimeAsync(4999);
    expect(engines).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(engines).toHaveLength(2);
  });

  it('does not draw a page again at a size that took too long, but tries another size', async () => {
    const { engines, preview } = setup();
    const slow = preview.draw(page(3), 1000);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(await slow.image).toBeNull();
    engines[0]!.draws[0]!.stopped();

    expect(await preview.draw(page(3), 1000).image).toBeNull();
    const smaller = preview.draw(page(3), 500);

    await vi.advanceTimersByTimeAsync(0);
    expect(engines[0]!.draws).toHaveLength(2);
    engines[0]!.draws[1]!.drawn('smaller');
    expect(await smaller.image).toBe('smaller');
  });

  it('gives a page its full time after a cancelled one that PDFium was slow to stop', async () => {
    const { engines, preview } = setup();
    const left = preview.draw(page(3), 1000);
    const cancelled = vi.fn();

    left.image.catch(cancelled);
    await vi.advanceTimersByTimeAsync(50_000);
    left.cancel();
    const settled = vi.fn();
    const next = preview.draw(page(4), 1000);

    void next.image.then(settled);
    await vi.advanceTimersByTimeAsync(4000);
    expect(engines[0]!.draws).toHaveLength(1);
    engines[0]!.draws[0]!.stopped();
    await vi.advanceTimersByTimeAsync(59_999);
    expect(engines[0]!.draws).toHaveLength(2);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledExactlyOnceWith(null);
    expect(cancelled).toHaveBeenCalledTimes(1);

    // The page that was left can still be drawn.
    engines[0]!.draws[1]!.stopped();
    const back = preview.draw(page(3), 1000);

    await vi.advanceTimersByTimeAsync(0);
    engines[0]!.draws[2]!.drawn('page 3');
    expect(await back.image).toBe('page 3');
  });

  it('never draws a page that was cancelled while it waited', async () => {
    const { engines, preview } = setup();

    preview.draw(page(3), 1000).cancel();
    const next = preview.draw(page(4), 1000);

    await vi.advanceTimersByTimeAsync(0);
    expect(
      engines[0]!.draws.map((draw) => {
        return draw.objectNumber;
      })
    ).toEqual([4]);
    engines[0]!.draws[0]!.drawn('page 4');
    expect(await next.image).toBe('page 4');
    // Cancelling a finished draw has nothing to stop.
    next.cancel();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(engines).toHaveLength(1);
    expect(engines[0]!.open).toHaveBeenCalledTimes(2);
  });

  it('says when the file cannot be opened again', async () => {
    const { createEngine, engines, preview, reopenFailed } = setup();
    const slow = preview.draw(page(3), 1000);

    await vi.advanceTimersByTimeAsync(60_000);
    await slow.image;
    const failure = new Error('engine failed to boot');

    createEngine.mockImplementationOnce(() => {
      const engine = fakeEngine();

      engine.open.mockRejectedValue(failure);
      engines.push(engine);

      return engine;
    });

    await vi.advanceTimersByTimeAsync(5000);
    expect(reopenFailed).toHaveBeenCalledExactlyOnceWith(failure);
  });

  it('opens nothing again once the preview is closed', async () => {
    const { engines, preview } = setup();
    const slow = preview.draw(page(3), 1000);

    await vi.advanceTimersByTimeAsync(60_000);
    await slow.image;
    preview.close();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(engines).toHaveLength(1);
    expect(engines[0]!.destroy).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      'PDFium cannot open the file',
      ({ open }: ReturnType<typeof fakeEngine>) => {
        // The blank PDF is already open, so this is for the file.
        open.mockRejectedValueOnce(new Error('no pages'));
      },
      'no pages',
    ],
    [
      'opening the file takes too long',
      ({ open }: ReturnType<typeof fakeEngine>) => {
        open.mockReturnValueOnce(new Promise(vi.fn()));
      },
      'within 60 seconds',
    ],
    [
      'PDFium cannot list the pages',
      ({ document }: ReturnType<typeof fakeEngine>) => {
        document.pages.list.mockRejectedValueOnce(new Error('no page list'));
      },
      'no page list',
    ],
  ])('leaves no timer behind when %s', async (_, fail, message) => {
    const { engines, preview } = setup();
    const failed = vi.fn();

    preview.opened.catch(failed);
    fail(engines[0]!);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(failed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: expect.stringContaining(message) }));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('leaves no timer behind when the preview closes while PDFium lists the pages', async () => {
    const { engines, preview } = setup();

    preview.opened.catch(vi.fn());
    engines[0]!.document.pages.list.mockReturnValue(new Promise(vi.fn()));
    await vi.advanceTimersByTimeAsync(3000);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    preview.close();
    await vi.advanceTimersByTimeAsync(1000);
    expect(vi.getTimerCount()).toBe(0);
  });
});
