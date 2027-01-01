import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PdfInspector } from '../src/lib/pdf/inspector';
import { PAGE_CHECK_MS } from '../src/lib/pdf/limits';
import { searchPageText } from '../src/lib/pdf/page-text-search';

const engine = vi.hoisted(() => {
  return {
    destroy: vi.fn(async () => {
      return undefined;
    }),
    open: vi.fn(),
  };
});

/** What the search passed to the engine and the wasm source the engine would resolve. */
const wasm = vi.hoisted(() => {
  return {
    options: undefined as { wasmLoader: () => Promise<ArrayBuffer> } | undefined,
    source: vi.fn(),
  };
});

vi.mock('@embedpdf/engine', () => {
  return {
    localEngine: (options: typeof wasm.options) => {
      wasm.options = options;

      return engine;
    },
    resolveDefaultWasmSource: wasm.source,
  };
});

const never = () => {
  return new Promise<never>(() => {
    return undefined;
  });
};

const blank = {
  close: async () => {
    return undefined;
  },
};
const search = (signal = new AbortController().signal) => {
  return searchPageText(new Uint8Array([1]), 'term', undefined, signal);
};

describe('page text search time limits', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    engine.open.mockReset();
    engine.destroy.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('waits for a slow engine load without starting the search limit', async () => {
    let loaded!: (value: typeof blank) => void;

    engine.open
      .mockReturnValueOnce(
        new Promise((done) => {
          return (loaded = done);
        })
      )
      .mockReturnValueOnce(never());
    const result = search();
    const settled = vi.fn();

    result.catch(settled);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(settled).not.toHaveBeenCalled();
    loaded(blank);
    const timedOut = expect(result).rejects.toThrow('Page text search exceeded 15 seconds. Try a smaller PDF or another search mode.');

    await vi.advanceTimersByTimeAsync(15_000);
    await timedOut;
    expect(engine.destroy).toHaveBeenCalled();
  });

  it('blames the engine when it does not load within 2 minutes', async () => {
    engine.open.mockReturnValueOnce(never());
    const result = expect(search()).rejects.toThrow(
      'The page text engine did not load within 2 minutes. Check your connection and search again.'
    );

    await vi.advanceTimersByTimeAsync(120_000);
    await result;
    expect(engine.open).toHaveBeenCalledTimes(1);
  });

  it('gives the engine only the time it has left to load', async () => {
    engine.open.mockReturnValueOnce(never());
    const result = searchPageText(new Uint8Array([1]), 'term', undefined, new AbortController().signal, { loadMs: 1000 });
    const settled = expect(result).rejects.toThrow(
      'The page text engine did not load within 2 minutes. Check your connection and search again.'
    );

    await vi.advanceTimersByTimeAsync(1000);
    await settled;
  });

  it('blames the engine when it fails to load', async () => {
    engine.open.mockReturnValueOnce(Promise.reject(new Error('engine failed to boot')));
    await expect(search()).rejects.toThrow('The page text engine could not load. Check your connection and search again.');
    expect(engine.open).toHaveBeenCalledTimes(1);
  });

  it('reports a cancellation during the engine load as a cancellation', async () => {
    const controller = new AbortController();

    engine.open.mockReturnValueOnce(
      new Promise((_, reject) => {
        return controller.signal.addEventListener('abort', () => {
          return reject(new Error('engine destroyed'));
        });
      })
    );
    const result = search(controller.signal);

    controller.abort();
    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    expect(engine.destroy).toHaveBeenCalled();
  });
});

const match = (objectNumber: number, start = 0) => {
  return { page: { objectNumber }, start };
};

/** The engine's pages, with their text by object number. The others have none. */
const pageTexts = (texts: Record<number, string | Promise<never>>) => {
  return vi.fn(({ objectNumber }: { objectNumber: number }) => {
    return {
      text: {
        get: async () => {
          return { text: await (texts[objectNumber] ?? '') };
        },
      },
    };
  });
};

/** A document whose matches arrive in batches of `size`, with `total` matches in all. */
const documentWith = (total: number, size: number) => {
  const query = vi.fn(async ({ cursor, limit }: { cursor?: string; limit: { matches: number } }) => {
    const start = Number(cursor ?? 0);
    const end = Math.min(total, start + Math.min(size, limit.matches));

    return {
      matches: Array.from({ length: end - start }, (_, index) => {
        return match(((start + index) % 3) + 1, start + index);
      }),
      nextCursor: end < total ? String(end) : null,
    };
  });

  return {
    objectNumbers: {
      take: () => {
        return 100;
      },
    },
    page: pageTexts({}),
    pages: {
      list: async () => {
        return {
          pages: [1, 2, 3].map((objectNumber) => {
            return { ref: { objectNumber } };
          }),
        };
      },
    },
    search: { query },
  };
};

describe('page text search match limit', () => {
  beforeEach(() => {
    engine.open.mockReset();
  });

  it.each([
    [500, 100, false],
    [500, 500, false],
    [501, 100, true],
    [501, 500, true],
  ])('%i matches in batches of %i is limited: %s', async (total, size, limited) => {
    engine.open.mockResolvedValueOnce(blank).mockResolvedValueOnce(documentWith(total, size));
    const result = await search();

    expect(result.limited).toBe(limited);
    expect(
      result.hits.reduce((sum, hit) => {
        return sum + hit.count;
      }, 0)
    ).toBe(500);
  });
});

describe('page text search page numbers', () => {
  it.each([100, null])('gives the first number PDFium makes up (%s)', async (first) => {
    engine.open.mockReset();
    engine.open.mockResolvedValueOnce(blank).mockResolvedValueOnce({
      ...documentWith(0, 1),
      objectNumbers: {
        take: () => {
          return first;
        },
      },
    });

    expect((await search()).nextObjectNumber).toBe(first);
  });
});

/** A document whose search returns `batches` one after another. */
const documentReturning = (...batches: object[][]) => {
  const query = vi.fn(async ({ cursor }: { cursor?: string }) => {
    const index = Number(cursor ?? 0);

    return { matches: batches[index] ?? [], nextCursor: index + 1 < batches.length ? String(index + 1) : null };
  });

  return { ...documentWith(0, 1), search: { query } };
};

const snippetMatch = (objectNumber: number, start: number, before: string, text: string, after: string) => {
  return { page: { objectNumber }, snippet: { after, before, match: text }, start };
};

describe('page text search results', () => {
  beforeEach(() => {
    engine.open.mockReset();
    engine.destroy.mockClear();
  });

  it('says in plain terms when PDFium gives a page no object number, and keeps the engine error as the cause', async () => {
    const failure = Object.assign(new Error('page at index 2 is a direct (non-indirect) PDF object'), {
      code: 'MalformedPdf',
      details: { pageIndex: 2, pageObjectNumber: 0 },
    });

    engine.open.mockResolvedValueOnce(blank).mockResolvedValueOnce({
      objectNumbers: { take: vi.fn() },
      pages: {
        list: async () => {
          throw failure;
        },
      },
    });
    const result = search();

    await expect(result).rejects.toThrow(
      /^PDFium gives page 3 no object number, by its own count of the pages\. Page text search needs one for every page/
    );
    await expect(result).rejects.toHaveProperty('cause', failure);
    expect(engine.destroy).toHaveBeenCalled();
  });

  it('starts the engine on a valid blank PDF and closes it', async () => {
    const close = vi.fn(async () => {
      return undefined;
    });

    engine.open.mockResolvedValueOnce({ close }).mockResolvedValueOnce(documentReturning());
    await search();
    const [{ bytes, kind }] = engine.open.mock.calls[0] as [{ bytes: ArrayBuffer; kind: string }];
    const blankDocument = await new PdfInspector().open(new Uint8Array(bytes));

    expect(kind).toBe('bytes');
    const text = new TextDecoder().decode(bytes);

    expect(text.startsWith('%PDF-')).toBe(true);
    expect(blankDocument).toMatchObject({ recovered: false, warnings: [] });
    expect(blankDocument.pages).toHaveLength(1);
    expect(blankDocument.trailer).toMatchObject({
      entries: expect.arrayContaining([{ key: 'Size', value: expect.objectContaining({ value: blankDocument.objects.length + 1 }) }]),
    });
    const offsets = Array.from(text.matchAll(/^(\d{10}) 00000 n $/gm), ([, offset]) => {
      return Number(offset);
    });

    expect(
      offsets.map((offset, index) => {
        return text.startsWith(`${index + 1} 0 obj`, offset);
      })
    ).toEqual(
      blankDocument.objects.map(() => {
        return true;
      })
    );
    expect(close).toHaveBeenCalled();
  });

  it('opens exactly the given bytes with the password', async () => {
    const file = new Uint8Array([9, 9, 1, 2, 3, 9]).subarray(2, 5);

    engine.open.mockResolvedValueOnce(blank).mockResolvedValueOnce(documentReturning());
    await searchPageText(file, 'term', 'secret', new AbortController().signal);

    const [{ bytes, kind }, options] = engine.open.mock.calls[1] as [{ bytes: ArrayBuffer; kind: string }, unknown];

    expect(kind).toBe('bytes');
    expect(new Uint8Array(bytes)).toEqual(new Uint8Array([1, 2, 3]));
    expect(options).toEqual({ password: 'secret' });
  });

  it('groups matches by page, with the first match as the context', async () => {
    const first = snippetMatch(2, 2, 'a ', 'term', ' b');
    const second = snippetMatch(1, 2, 'c ', 'term', ' d');
    const third = snippetMatch(2, 9, 'e ', 'term', ' f');

    engine.open.mockResolvedValueOnce(blank).mockResolvedValueOnce(documentReturning([first, second], [third]));
    const result = await search();

    expect(result.limited).toBe(false);
    expect(result.hits).toEqual([
      { context: first.snippet, count: 2, matches: [first, third], objectNumber: 2, snippet: 'a term b' },
      { context: second.snippet, count: 1, matches: [second], objectNumber: 1, snippet: 'c term d' },
    ]);
  });

  it('counts a match once on a page the page tree lists more than once', async () => {
    const [first, second] = [match(3, 4), match(3, 12)];

    // PDFium searches the page once for each time it's listed.
    engine.open
      .mockResolvedValueOnce(blank)
      .mockResolvedValueOnce(documentReturning([first, second], [match(3, 4), match(3, 12), match(4, 4)]));
    const result = await search();

    expect(
      result.hits.map(({ count, matches, objectNumber }) => {
        return { count, matches, objectNumber };
      })
    ).toEqual([
      { count: 2, matches: [first, second], objectNumber: 3 },
      { count: 1, matches: [match(4, 4)], objectNumber: 4 },
    ]);
  });

  it('counts the matches on repeats towards the match limit, so a page listed many times cannot keep the search going', async () => {
    const batch = Array.from({ length: 100 }, (_, index) => {
      return match(3, index);
    });
    const document = documentReturning(
      ...Array.from({ length: 1000 }, () => {
        return batch;
      })
    );

    engine.open.mockResolvedValueOnce(blank).mockResolvedValueOnce(document);
    const result = await search();

    expect(result.limited).toBe(true);
    expect(result.hits[0].count).toBe(100);
    expect(document.search.query).toHaveBeenCalledTimes(6);
  });

  it('falls back to the search term when the engine gives no snippet', async () => {
    engine.open.mockResolvedValueOnce(blank).mockResolvedValueOnce(documentReturning([match(3)]));
    const result = await search();

    expect(result.hits).toEqual([{ context: undefined, count: 1, matches: [match(3)], objectNumber: 3, snippet: 'term' }]);
  });

  it('maps page objects to page numbers', async () => {
    engine.open.mockResolvedValueOnce(blank).mockResolvedValueOnce(documentReturning());
    const result = await search();

    expect(result.pages).toEqual(
      new Map([
        [1, 1],
        [2, 2],
        [3, 3],
      ])
    );
  });

  it('gives a page the page tree lists more than once its first number', async () => {
    const document = {
      ...documentReturning(),
      pages: {
        list: async () => {
          return {
            pages: [3, 3, 4].map((objectNumber) => {
              return { ref: { objectNumber } };
            }),
          };
        },
      },
    };

    engine.open.mockResolvedValueOnce(blank).mockResolvedValueOnce(document);
    const result = await search();

    expect(Object.fromEntries(result.pages)).toEqual({ 3: 1, 4: 3 });
    expect(result.repeated).toBe(true);
  });

  it('asks the engine for snippets of the exact term, and never for more matches than it can show', async () => {
    const document = documentWith(1000, 300);

    engine.open.mockResolvedValueOnce(blank).mockResolvedValueOnce(document);
    await search();

    expect(document.search.query).toHaveBeenCalledWith(expect.objectContaining({ matchDiacritics: true, snippets: true, text: 'term' }));
    expect(
      document.search.query.mock.calls.map(([{ limit }]) => {
        return limit.matches;
      })
    ).toEqual([501, 201]);
  });

  it('shuts the engine down once the search is done, and ignores a later cancellation', async () => {
    const controller = new AbortController();

    engine.open.mockResolvedValueOnce(blank).mockResolvedValueOnce(documentReturning([match(1)]));
    await search(controller.signal);
    expect(engine.destroy).toHaveBeenCalledTimes(1);
    controller.abort();
    expect(engine.destroy).toHaveBeenCalledTimes(1);
  });

  it('still returns its results when the engine fails to shut down', async () => {
    engine.open.mockResolvedValueOnce(blank).mockResolvedValueOnce(documentReturning([match(1)]));
    engine.destroy.mockRejectedValueOnce(new Error('worker gone'));

    await expect(search()).resolves.toMatchObject({ limited: false });
  });
});

describe('the text of the pages after a search without a match', () => {
  const searchPages = (page: ReturnType<typeof pageTexts>, signal?: AbortSignal) => {
    engine.open
      .mockReset()
      .mockResolvedValueOnce(blank)
      .mockResolvedValueOnce({ ...documentReturning(), page });

    return search(signal);
  };

  it('tells the pages without text from the first page with some', async () => {
    const result = await searchPages(pageTexts({ 1: ' \n', 2: 'Second', 3: 'Third' }));

    expect(result.read).toEqual({ blank: [1], first: { objectNumber: 2, text: 'Second' }, unread: 0 });
  });

  it('is not read when the search has a match', async () => {
    const document = documentReturning([match(1)]);

    engine.open.mockReset().mockResolvedValueOnce(blank).mockResolvedValueOnce(document);
    expect((await search()).read).toBeUndefined();
    expect(document.page).not.toHaveBeenCalled();
  });

  it('keeps the search when a page fails, and counts the pages it did not read', async () => {
    const result = await searchPages(pageTexts({ 1: 'First', 2: Promise.reject(new Error('page failed')) }));

    expect(result.read).toEqual({ blank: [], first: { objectNumber: 1, text: 'First' }, unread: 2 });
  });

  it('stops at its time limit', async () => {
    let clock = 0;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => {
      return clock;
    });
    const page = pageTexts({});
    const readPage = page.getMockImplementation()!;

    page.mockImplementation((ref) => {
      clock = PAGE_CHECK_MS;

      return readPage(ref);
    });

    try {
      expect((await searchPages(page)).read).toEqual({ blank: [1], first: undefined, unread: 2 });
    } finally {
      now.mockRestore();
    }
  });

  it('ends with the search when that is cancelled', async () => {
    const controller = new AbortController();
    const page = pageTexts({});

    page.mockImplementationOnce(() => {
      controller.abort();
      throw new Error('engine destroyed');
    });

    await expect(searchPages(page, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('page text search cancellation', () => {
  beforeEach(() => {
    engine.open.mockReset();
    engine.destroy.mockClear();
  });

  it('does not start the engine for a search cancelled before it began', async () => {
    const controller = new AbortController();

    controller.abort();
    await expect(search(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(engine.open).not.toHaveBeenCalled();
  });

  it('shuts the loading engine down as soon as the search is cancelled', async () => {
    const controller = new AbortController();

    // Like the real engine, a pending request fails once the engine is destroyed.
    engine.open.mockReturnValueOnce(
      new Promise((_, reject) => {
        engine.destroy.mockImplementationOnce(async () => {
          reject(new Error('engine destroyed'));
        });
      })
    );
    const result = search(controller.signal);
    const settled = vi.fn();

    result.catch(settled);
    controller.abort();

    await vi.waitFor(() => {
      expect(settled).toHaveBeenCalledWith(expect.objectContaining({ name: 'AbortError' }));
    });
  });

  it.each([
    ['between batches', '1'],
    ['during the last batch', null],
  ])('stops when cancelled %s', async (_, nextCursor) => {
    const controller = new AbortController();
    const query = vi.fn(async () => {
      if (controller.signal.aborted) {
        throw new Error('engine destroyed');
      }

      controller.abort();

      return { matches: [match(1)], nextCursor };
    });

    engine.open.mockResolvedValueOnce(blank).mockResolvedValueOnce({ ...documentWith(0, 1), search: { query } });
    await expect(search(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });
});

/** Starts a search whose engine load never finishes, and returns the engine's wasm loader. */
const loader = (signal = new AbortController().signal) => {
  engine.open.mockReturnValueOnce(never());
  const result = search(signal);

  result.catch(() => {
    return undefined;
  });

  return wasm.options!.wasmLoader;
};

describe('page text engine download', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    engine.open.mockReset();
    wasm.source.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('uses the bundled wasm when there is one', async () => {
    const binary = new ArrayBuffer(4);
    const fetch = vi.fn();

    vi.stubGlobal('fetch', fetch);
    wasm.source.mockResolvedValueOnce({ wasmBinary: binary });

    await expect(loader()()).resolves.toBe(binary);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('downloads the wasm otherwise', async () => {
    const binary = new ArrayBuffer(4);
    const fetch = vi.fn(async () => {
      return {
        arrayBuffer: async () => {
          return binary;
        },
        ok: true,
        status: 200,
      };
    });

    vi.stubGlobal('fetch', fetch);
    wasm.source.mockResolvedValueOnce({ wasmUrl: 'https://example.test/engine.wasm' });

    await expect(loader()()).resolves.toBe(binary);
    expect(fetch).toHaveBeenCalledWith('https://example.test/engine.wasm', expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });

  it('reports a failed download with its HTTP status', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        return { ok: false, status: 404 };
      })
    );
    wasm.source.mockResolvedValueOnce({ wasmUrl: 'https://example.test/engine.wasm' });

    await expect(loader()()).rejects.toThrow('The page text engine download failed with HTTP 404.');
  });

  it.each([
    ['the search is cancelled', 0],
    ['the engine does not load in time', 120_000],
  ])('stops the download when %s', async (_, wait) => {
    const controller = new AbortController();
    const fetch = vi.fn<(url: string, init: { signal: AbortSignal }) => Promise<never>>(never);

    vi.stubGlobal('fetch', fetch);
    wasm.source.mockResolvedValueOnce({ wasmUrl: 'https://example.test/engine.wasm' });

    void loader(controller.signal)().catch(() => {
      return undefined;
    });

    await vi.advanceTimersByTimeAsync(0);
    const download = fetch.mock.calls[0]![1].signal;

    expect(download.aborted).toBe(false);
    if (wait) {
      await vi.advanceTimersByTimeAsync(wait);
    } else {
      controller.abort();
    }

    expect(download.aborted).toBe(true);
  });
});
