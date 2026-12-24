import type { PageTextLocation, PageTextSourceList } from '@/lib/pdf/page-text';
import type { PageTextHit } from '@/lib/pdf/page-text-search';
import type { SearchSnippet } from '@/lib/pdf/search-snippet';
import type { PdfDocumentInfo, PdfObjectRecord, PdfValue, StreamResult } from '@/lib/pdf/types';

import { ENGINE_LOAD_FAILED, ENGINE_LOAD_SLOW, withTimeout } from '@/lib/pdf/engine-load';
import { ENGINE_LOAD_TIMEOUT_MS, PAGE_TEXT_MAPPING_MS } from '@/lib/pdf/limits';
import { pageTextSearchState, pageTextSourceList } from '@/lib/pdf/page-text';
import { plural } from '@/lib/pdf/plural';
import { byteSearchSnippet } from '@/lib/pdf/search-snippet';

export type SearchResult = {
  label: string;
  detail: string;
  snippet?: SearchSnippet;
  id?: string;
  range?: { start: number; end: number };
  pageText?: PageTextLocation;
};

export interface SearchRequest {
  bytes: Uint8Array;
  document: PdfDocumentInfo | null;
  objectMap: Map<string, PdfObjectRecord>;
  objects: PdfObjectRecord[];
  password: string | undefined;
  scope: string;
  signal: AbortSignal;
  term: string;
  /** False once the search was cancelled or replaced by a newer one. */
  isCurrent: () => boolean;
  /** Page-text search only: true while its engine loads, then false once the search itself starts. */
  onEngineLoading?: (loading: boolean) => void;
  readStream: (id: string, mode: 'raw' | 'decoded') => Promise<StreamResult>;
}

/** Results plus an explanatory note; null when the search stopped being current. */
export type SearchOutcome = { found: SearchResult[]; message: string } | null;

const MAX_RESULTS = 500;

const pageTextResult = (
  hit: PageTextHit,
  pageId: string,
  pageNumber: number,
  { contentsLimited, limited, mappingStopped, sources }: PageTextSourceList
): SearchResult => {
  return {
    detail: `${hit.count} text match${hit.count === 1 ? '' : 'es'}`,
    label: `Page ${pageNumber}`,
    pageText: {
      contentsLimited,
      count: hit.count,
      mappingStopped,
      matches: hit.matches,
      pageId,
      pageNumber,
      snippet: hit.snippet,
      sources,
      sourcesLimited: limited,
    },
    snippet: hit.context ?? {
      after: '',
      before: '',
      match: hit.snippet,
    },
  };
};

/**
 * Scopes collect one result past MAX_RESULTS, so a search with exactly MAX_RESULTS matches is not reported as cut off.
 * Each result is one match.
 */
const capResults = (found: SearchResult[]) => {
  const limited = found.length > MAX_RESULTS;

  return { found: found.slice(0, MAX_RESULTS), notice: limited ? `Showing the first ${MAX_RESULTS} matches. Narrow your search.` : '' };
};

/** The page-text note when no limit was reached. The results panel shows other notes open. */
export const PAGE_TEXT_COVERAGE =
  'Results are grouped by page. Source locations cover supported fonts and direct page streams; candidate streams are labelled. Scans without a text layer need OCR.';

/** Page-text results are pages, and the search stops at MAX_RESULTS text matches rather than pages. */
const pageTextNote = (limited: boolean, pages: number, mappingStopped: boolean, incompleteStreams: number) => {
  return [
    limited && `Showing ${pages} page${pages === 1 ? '' : 's'} for the first ${MAX_RESULTS} text matches.`,
    mappingStopped &&
      `Source mapping stopped at its ${PAGE_TEXT_MAPPING_MS / 1000}-second limit, so results may be partial: some pages list incomplete or no source locations.`,
    incompleteStreams &&
      `${plural(incompleteStreams, 'stream')} on these pages ${incompleteStreams === 1 ? 'is' : 'are'} cut off or damaged, so results may be partial.`,
    PAGE_TEXT_COVERAGE,
  ]
    .filter(Boolean)
    .join(' ');
};

/** Pages by object number, the first record of each, as PDFium identifies the pages it found text on. */
const pagesByNumber = (objects: PdfObjectRecord[]) => {
  const pages = new Map<number, PdfObjectRecord>();

  for (const object of objects) {
    if (object.kind === 'Page' && !pages.has(object.objectNumber)) {
      pages.set(object.objectNumber, object);
    }
  }

  return pages;
};

/** The page-text search code is fetched on first use, so loading it counts towards the engine loading limit. */
const loadPageTextSearch = async (signal: AbortSignal, deadline: number) => {
  let timedOut = false;

  try {
    const stopped = new Promise<never>((_, reject) => {
      signal.addEventListener(
        'abort',
        () => {
          return reject(signal.reason);
        },
        { once: true }
      );
    });
    const module = await withTimeout(
      Promise.race([import('@/lib/pdf/page-text-search'), stopped]),
      deadline - Date.now(),
      ENGINE_LOAD_SLOW,
      () => {
        timedOut = true;
      }
    );

    return module.searchPageText;
  } catch (error) {
    signal.throwIfAborted();
    throw timedOut ? error : new Error(ENGINE_LOAD_FAILED, { cause: error });
  }
};

const searchPageText = async (request: SearchRequest): Promise<SearchOutcome> => {
  const { bytes, document, isCurrent, objectMap, objects, onEngineLoading, password, readStream, signal, term } = request;

  if (!document || document.locked) {
    throw new Error('Unlock the PDF before searching page text.');
  }

  const deadline = Date.now() + ENGINE_LOAD_TIMEOUT_MS;

  onEngineLoading?.(true);
  const runPageSearch = await loadPageTextSearch(signal, deadline);
  const pageSearch = await runPageSearch(bytes, term, password, signal, {
    deadline,
    onEngineReady: () => {
      return onEngineLoading?.(false);
    },
  });
  const streamCache = new Map<string, Promise<StreamResult>>();
  let incompleteStreams = 0;
  const readDecoded = async (id: string) => {
    const result = await readStream(id, 'decoded');

    if (result.incomplete) {
      incompleteStreams++;
    }

    return result;
  };

  const cachedRead = (id: string) => {
    if (!streamCache.has(id)) {
      streamCache.set(id, readDecoded(id));
    }

    return streamCache.get(id)!;
  };

  const state = pageTextSearchState(objectMap);
  const pages = pagesByNumber(objects);
  const found: SearchResult[] = [];
  let mappingStopped = false;

  for (const hit of pageSearch.hits) {
    if (!isCurrent()) {
      return null;
    }

    const page = pages.get(hit.objectNumber);

    if (!page) {
      continue;
    }

    // oxlint-disable-next-line react-doctor/async-await-in-loop -- sequential: every page reads streams through the shared cache and must stop as soon as the search is cancelled.
    const list = await pageTextSourceList(
      page,
      objectMap,
      term,
      cachedRead,
      document.encrypted,
      () => {
        return !isCurrent();
      },
      state
    );

    mappingStopped ||= list.mappingStopped;

    list.sources.sort((a, b) => {
      return Number(Boolean(b.ranges.length)) - Number(Boolean(a.ranges.length));
    });

    found.push(pageTextResult(hit, page.id, pageSearch.pages.get(hit.objectNumber) ?? document.pages.indexOf(page.id) + 1, list));
  }

  if (!isCurrent()) {
    return null;
  }

  return {
    found,
    message: pageTextNote(pageSearch.limited, found.length, mappingStopped, incompleteStreams),
  };
};

const searchObjects = ({ objects, scope, term }: SearchRequest): SearchOutcome => {
  const needle = term.toLowerCase();
  const hasKey = (value: PdfValue): boolean => {
    if (value.type === 'dictionary' || value.type === 'stream') {
      return value.entries.some((entry) => {
        return entry.key.toLowerCase().includes(needle.replace(/^\//, '')) || hasKey(entry.value);
      });
    }

    return value.type === 'array' && value.items.some(hasKey);
  };

  // Objects that share an offset share one value, so it's searched once.
  const searched = new Map<PdfValue, boolean>();
  const objectHasKey = (value: PdfValue) => {
    const matches = searched.get(value) ?? hasKey(value);

    searched.set(value, matches);

    return matches;
  };

  // They share a label and kind too, which can be as long as the file.
  const names = new Map<PdfValue, { kind: string; label: string; matches: boolean; start: string }>();
  const objectNamed = ({ id, kind, label, value }: PdfObjectRecord) => {
    let name = names.get(value);

    if (name?.kind !== kind || name.label !== label) {
      const text = `${label} ${kind}`.toLowerCase();

      name = { kind, label, matches: text.includes(needle), start: text.slice(0, needle.length) };
      names.set(value, name);
    }

    return name.matches || `${id} ${id} r ${name.start}`.includes(needle);
  };

  const found: SearchResult[] = [];

  for (const object of objects) {
    const matches = scope === 'keys' ? objectHasKey(object.value) : objectNamed(object);

    if (!matches) {
      continue;
    }

    found.push({
      detail: object.label,
      id: object.id,
      label: `${object.id} obj`,
    });
    if (found.length > MAX_RESULTS) {
      break;
    }
  }

  const { found: shown, notice } = capResults(found);

  return { found: shown, message: notice };
};

const searchDecoded = async ({ isCurrent, objects, readStream, term }: SearchRequest): Promise<SearchOutcome> => {
  const found: SearchResult[] = [];
  const lowered = term.toLowerCase();
  let skipped = 0;

  for (const object of objects.filter((candidate) => {
    return candidate.stream;
  })) {
    if (!isCurrent()) {
      return null;
    }

    try {
      // oxlint-disable-next-line react-doctor/async-await-in-loop -- sequential: streams are decoded one at a time so cancellation and the result limit apply immediately.
      const result = await readStream(object.id, 'decoded');

      if (result.error || result.truncated || result.incomplete) {
        skipped++;
      }

      const at = result.text.toLowerCase().indexOf(lowered);

      if (at >= 0) {
        found.push({
          detail: 'Decoded stream text',
          id: object.id,
          label: `${object.id} obj`,
          snippet: byteSearchSnippet(result.bytes, at, at + term.length),
        });
      }
    } catch {
      skipped++;
    }

    if (found.length > MAX_RESULTS) {
      break;
    }
  }

  const partial = skipped ? `${plural(skipped, 'stream')} unsupported or incomplete. Results are partial.` : '';
  const { found: shown, notice } = capResults(found);

  return { found: shown, message: [notice, partial].filter(Boolean).join(' ') };
};

/** The bytes to find; throws when the term is not valid for the scope. */
const byteNeedle = (scope: string, term: string) => {
  const compact = term.replace(/\s/g, '');

  if (scope === 'hex' && (!/^[\da-f]+$/i.test(compact) || compact.length % 2)) {
    throw new Error('Enter complete hex bytes, for example 25 50 44 46.');
  }

  if (
    scope === 'text' &&
    [...term].some((character) => {
      return character.charCodeAt(0) > 255;
    })
  ) {
    throw new Error('Original byte-text search accepts Latin-1 characters (0–255). Use decoded search for stream content.');
  }

  return scope === 'hex'
    ? Uint8Array.from(compact.match(/../g) ?? [], (pair) => {
        return parseInt(pair, 16);
      })
    : Uint8Array.from(term, (character) => {
        return character.charCodeAt(0);
      });
};

/** Compares the rest of the needle once its first byte has matched. */
const matchesAt = (bytes: Uint8Array, needle: Uint8Array, offset: number) => {
  for (let index = 1; index < needle.length; index++) {
    if (bytes[offset + index] !== needle[index]) {
      return false;
    }
  }

  return true;
};

const byteResult = (bytes: Uint8Array, offset: number, length: number, hex: boolean): SearchResult => {
  return {
    detail: `${length} original file byte${length === 1 ? '' : 's'}`,
    label: `0x${offset.toString(16).toUpperCase()}`,
    range: { end: offset + length, start: offset },
    snippet: byteSearchSnippet(bytes, offset, offset + length, hex),
  };
};

const searchBytes = async ({ bytes, isCurrent, scope, term }: SearchRequest): Promise<SearchOutcome> => {
  const needle = byteNeedle(scope, term);
  const found: SearchResult[] = [];

  for (let offset = 0; offset <= bytes.length - needle.length; offset++) {
    if (offset % 100000 === 0) {
      // oxlint-disable-next-line react-doctor/async-await-in-loop -- yields to the event loop periodically so a long scan stays cancellable.
      await new Promise((resolve) => {
        return setTimeout(resolve, 0);
      });

      if (!isCurrent()) {
        return null;
      }
    }

    if (bytes[offset] !== needle[0] || !matchesAt(bytes, needle, offset)) {
      continue;
    }

    found.push(byteResult(bytes, offset, needle.length, scope === 'hex'));
    if (found.length > MAX_RESULTS) {
      break;
    }
  }

  const { found: shown, notice } = capResults(found);

  return { found: shown, message: notice };
};

/** Runs one document search; scope-specific validation errors are thrown. */
export const runDocumentSearch = (request: SearchRequest): Promise<SearchOutcome> | SearchOutcome => {
  switch (request.scope) {
    case 'pageText':
      return searchPageText(request);
    case 'objects':
    case 'keys':
      return searchObjects(request);
    case 'decoded':
      return searchDecoded(request);
    default:
      return searchBytes(request);
  }
};
