import type { PageRef, SearchMatch } from '@embedpdf/engine';

import { localEngine, resolveDefaultWasmSource } from '@embedpdf/engine';

import type { SearchSnippet } from './search-snippet';

import { ENGINE_LOAD_FAILED, ENGINE_LOAD_SLOW, startEngine, withTimeout } from './engine-load';
import { ENGINE_LOAD_TIMEOUT_MS, OPERATION_TIMEOUT_MS, PAGE_CHECK_MS } from './limits';
import { unloadablePage, unloadableSearchMessage } from './unloadable-page';

const SEARCH_TIMED_OUT = `Page text search exceeded ${OPERATION_TIMEOUT_MS / 1000} seconds. Try a smaller PDF or another search mode.`;

/**
 * Downloads the engine's wasm where the engine would, but with `signal`. The engine's own download can't be stopped:
 * destroying it waits for the download to finish first.
 */
const loadWasm = async (signal: AbortSignal) => {
  const source = await resolveDefaultWasmSource({});

  if (source.wasmBinary) {
    return source.wasmBinary;
  }

  const response = await fetch(source.wasmUrl!, { signal });

  if (!response.ok) {
    throw new Error(`The page text engine download failed with HTTP ${response.status}.`);
  }

  return response.arrayBuffer();
};

/** Waits `loadMs` at most for the engine to download and start. The search's own time limit then covers only the user's file. */
const loadEngine = async (engine: ReturnType<typeof localEngine>, signal: AbortSignal, abort: () => void, loadMs: number) => {
  let timedOut = false;

  try {
    await withTimeout(startEngine(engine), loadMs, ENGINE_LOAD_SLOW, () => {
      timedOut = true;
      abort();
    });
  } catch (error) {
    signal.throwIfAborted();
    throw timedOut ? error : new Error(ENGINE_LOAD_FAILED, { cause: error });
  }
};

const MAX_MATCHES = 500;

const addMatch = (hits: Map<number, PageTextHit>, match: SearchMatch, text: string) => {
  const objectNumber = match.page.objectNumber;
  const prior = hits.get(objectNumber);

  if (prior) {
    prior.count++;
    prior.matches.push(match);

    return;
  }

  hits.set(objectNumber, {
    context: match.snippet,
    count: 1,
    matches: [match],
    objectNumber,
    snippet: match.snippet ? `${match.snippet.before}${match.snippet.match}${match.snippet.after}` : text,
  });
};

type EngineDocument = Awaited<ReturnType<ReturnType<typeof localEngine>['open']>>;

/** Pages through the engine's search until MAX_MATCHES matches, grouped by page. */
const collectMatches = async (
  document: EngineDocument,
  text: string,
  signal: AbortSignal,
  bounded: <T>(request: PromiseLike<T>) => Promise<T>
) => {
  const hits = new Map<number, PageTextHit>();
  const found = new Set<string>();
  let cursor: string | undefined;
  let count = 0;
  let limited = false;

  do {
    signal.throwIfAborted();
    // One match past the cap shows whether the search was cut off or had exactly MAX_MATCHES matches.
    const batch = await bounded(
      document.search.query({
        cursor,
        limit: { matches: MAX_MATCHES + 1 - count, pages: 25 },
        matchDiacritics: true,
        snippets: true,
        text,
      })
    );

    for (const match of batch.matches) {
      const place = `${match.page.objectNumber} ${match.start}`;

      if (count === MAX_MATCHES) {
        limited = true;
        break;
      }

      count++;

      // The engine searches a page again each time the page tree lists it, and finds the same text. Those matches still count
      // towards the limit, so a page listed many times can't keep the search going.
      if (found.has(place)) {
        continue;
      }

      found.add(place);

      addMatch(hits, match, text);
    }

    cursor = batch.nextCursor ?? undefined;
  } while (cursor && !limited);

  return { hits: [...hits.values()], limited };
};

/** Which pages have text. The search itself doesn't say, so a search with no match asks the engine again. */
const readPages = async (
  document: EngineDocument,
  pages: { ref: PageRef }[],
  signal: AbortSignal,
  bounded: <T>(request: PromiseLike<T>, limit: number) => Promise<T>
): Promise<PagesRead> => {
  const deadline = performance.now() + PAGE_CHECK_MS;
  const unread = new Set(
    pages.map(({ ref }) => {
      return ref.objectNumber;
    })
  );
  const blank: number[] = [];
  let first: PagesRead['first'];

  try {
    for (const { ref } of pages) {
      signal.throwIfAborted();

      const left = deadline - performance.now();

      if (left <= 0) {
        break;
      }

      // The page tree can list a page more than once.
      if (!unread.has(ref.objectNumber)) {
        continue;
      }

      // oxlint-disable-next-line react-doctor/async-await-in-loop -- sequential: the engine reads one page at a time, and this must stop at its limit.
      const { text } = await bounded(document.page(ref).text.get(), left);

      unread.delete(ref.objectNumber);

      if (text.trim()) {
        first ??= { objectNumber: ref.objectNumber, text };
      } else {
        blank.push(ref.objectNumber);
      }
    }
  } catch {
    // The search is complete without this, so only a cancellation ends it.
    signal.throwIfAborted();
  }

  return { blank, first, unread: unread.size };
};

export interface EngineLoad {
  /** How long the engine has to load. The caller takes off the time it spent importing this module. */
  loadMs?: number;
  /** Called once the engine has loaded and the search itself starts. */
  onEngineReady?: () => void;
}

/** A short-lived local engine, terminated on cancellation or completion. */
export const searchPageText = async function searchPageText(
  bytes: Uint8Array,
  text: string,
  password: string | undefined,
  signal: AbortSignal,
  { loadMs = ENGINE_LOAD_TIMEOUT_MS, onEngineReady }: EngineLoad = {}
) {
  // A malformed file must not leave the search UI waiting on a stuck worker.
  const bounded = <T>(request: PromiseLike<T>, limit = OPERATION_TIMEOUT_MS) => {
    return withTimeout(request, limit, SEARCH_TIMED_OUT, abort);
  };

  const download = new AbortController();
  const engine = localEngine({
    wasmLoader: () => {
      return loadWasm(download.signal);
    },
  });
  const abort = () => {
    download.abort();

    void engine.destroy().catch(() => {
      return undefined;
    });
  };

  signal.addEventListener('abort', abort, { once: true });
  try {
    signal.throwIfAborted();
    await loadEngine(engine, signal, abort, loadMs);
    onEngineReady?.();
    const document = await bounded(engine.open({ bytes: bytes.slice().buffer, kind: 'bytes' }, { password }));
    // PDFium numbers a page without an object of its own from here on. The numbers below belong to objects in the file.
    const nextObjectNumber = document.objectNumbers.take();
    const listed = await bounded(document.pages.list());
    // The page tree can list a page more than once. The later of two equal keys wins, so reversing keeps the first number.
    const pages = new Map(
      listed.pages
        .map((page, index): [number, number] => {
          return [page.ref.objectNumber, index + 1];
        })
        .toReversed()
    );
    const { hits, limited } = await collectMatches(document, text, signal, bounded);

    signal.throwIfAborted();
    const read = hits.length ? undefined : await readPages(document, listed.pages, signal, bounded);

    return { hits, limited, nextObjectNumber, pages, read, repeated: pages.size < listed.pages.length };
  } catch (error) {
    const pageNumber = unloadablePage(error);

    throw pageNumber === undefined ? error : new Error(unloadableSearchMessage(pageNumber), { cause: error });
  } finally {
    signal.removeEventListener('abort', abort);

    await engine.destroy().catch(() => {
      return undefined;
    });
  }
};

export interface PageTextHit {
  objectNumber: number;
  count: number;
  snippet: string;
  context?: SearchSnippet;
  matches: SearchMatch[];
}

/** What the pages hold, by object number, after a search found nothing. */
export interface PagesRead {
  /** The pages without text. */
  blank: number[];
  /** The first page with text. */
  first?: { objectNumber: number; text: string };
  /** How many pages a time limit or a failure left out. */
  unread: number;
}
