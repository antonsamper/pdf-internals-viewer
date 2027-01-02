import type { PageStreamCheck } from '@/lib/pdf/page-stream-check';
import type { PageTextLocation, PageTextSourceList } from '@/lib/pdf/page-text';
import type { PagesRead, PageTextHit } from '@/lib/pdf/page-text-search';
import type { SearchSnippet } from '@/lib/pdf/search-snippet';
import type { PdfDocumentInfo, PdfObjectRecord, PdfValue, StreamResult } from '@/lib/pdf/types';

import { loadAppFile } from '@/lib/app-files';
import { objectTitle } from '@/lib/object-names';
import { typeLabel } from '@/lib/object-types';
import { startAwakeTimer } from '@/lib/pdf/awake-timer';
import { directPageOwner } from '@/lib/pdf/direct-page';
import { visibleStoredName } from '@/lib/pdf/downloads';
import { ENGINE_LOAD_FAILED, ENGINE_LOAD_SLOW, withTimeout } from '@/lib/pdf/engine-load';
import { pageNumberOf } from '@/lib/pdf/exploration-trail';
import { ENGINE_LOAD_TIMEOUT_MS, PAGE_TEXT_MAPPING_MS } from '@/lib/pdf/limits';
import { property } from '@/lib/pdf/navigation';
import { checkPageStreams } from '@/lib/pdf/page-stream-check';
import { pageTextSearchState, pageTextSourceList } from '@/lib/pdf/page-text';
import { plural } from '@/lib/pdf/plural';
import { byteSearchSnippet } from '@/lib/pdf/search-snippet';

export type SearchResult = {
  label: string;
  detail: string;
  /** What the object is, by name where the file gives one. */
  name?: string;
  snippet?: SearchSnippet;
  id?: string;
  /** The number to open a page under, for one the page tree lists more than once. */
  page?: number;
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
  /** Page-text search only: the matches, before the check for cut-off or damaged streams. The outcome then has the final note. */
  onFound?: (outcome: NonNullable<SearchOutcome>) => void;
  readStream: (id: string, mode: 'raw' | 'decoded') => Promise<StreamResult>;
  /** Page-text search only: whether a stream decodes, without its bytes. It doesn't count towards the decoded data a document can hold. */
  checkStream: (id: string) => Promise<StreamResult>;
  /** Page-text search only: ends that check early. The search keeps its matches and says that not every page was checked. */
  stopCheck?: AbortSignal;
}

/** What a page-text search that found nothing can say about the text of the pages it searched. */
export interface SearchedText {
  /** Pages without text. */
  blank: number;
  /** Whether the PDF has form fields that hold text, which the search doesn't read. */
  formFields: boolean;
  /** Pages asked for their text. The others were searched too, but came after a time limit or a failure. */
  pages: number;
  partial: boolean;
  /** The start of the first text, as it copies. Its page has no number when the inspector can't tell which one it is. */
  sample?: { page?: number; text: string };
  /** Pages that may have text the search couldn't read. */
  unknown: number;
}

/** Results plus an explanatory note; null when the search stopped being current. */
export type SearchOutcome = {
  found: SearchResult[];
  /** Page-text search only: set once a search without a match has checked its pages. */
  searchedText?: SearchedText;
  /** Page-text search only: how many matches aren't listed, because the inspector can't tell which page they are on. */
  leftOut?: number;
  message: string;
} | null;

const MAX_RESULTS = 500;

const pageTextResult = (
  hit: PageTextHit,
  pageId: string,
  pageNumber: number,
  { contentsLimited, limited, mappingStopped, sources }: PageTextSourceList
): SearchResult => {
  return {
    detail: plural(hit.count, 'text match', 'text matches'),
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

interface LeftOut {
  matches: number;
  pages: number;
}

/** `without` follows the number of pages, such as ` without objects of their own`. */
const leftOutNote = ({ matches, pages }: LeftOut, without = '') => {
  return (
    matches > 0 &&
    `${plural(matches, 'text match', 'text matches')} on ${plural(pages, 'page')}${without} ${matches === 1 ? 'is' : 'are'} left out, because the inspector can’t tell which page in Pages ${matches === 1 ? 'it is' : 'they are'} on.`
  );
};

/** Page-text results are pages, and the search stops at MAX_RESULTS text matches rather than pages. */
const pageTextNote = ({
  damagedStreams,
  leftOut,
  limited,
  mappingStopped,
  pages,
  unchecked,
}: {
  damagedStreams: number;
  /** Matches on pages without an object of their own, and on objects the inspector doesn't read as pages. */
  leftOut: { direct: LeftOut; other: LeftOut };
  limited: boolean;
  mappingStopped: boolean;
  pages: number;
  unchecked: boolean;
}) => {
  return [
    limited && `Showing ${plural(pages, 'page')} for the first ${MAX_RESULTS} text matches.`,
    leftOutNote(leftOut.direct, leftOut.direct.pages === 1 ? ' without an object of its own' : ' without objects of their own'),
    leftOutNote(leftOut.other),
    mappingStopped &&
      `Source mapping stopped at its ${PAGE_TEXT_MAPPING_MS / 1000}-second limit, so results may be partial: some pages list incomplete or no source locations.`,
    damagedStreams &&
      `${plural(damagedStreams, 'stream')} on the pages searched ${damagedStreams === 1 ? 'is' : 'are'} cut off or damaged, so results may be partial.`,
    unchecked && 'Not every page was checked for cut-off or damaged streams, so results may be partial.',
    // Without a match there are no results to explain, and the panel says what the pages hold.
    (pages > 0 || leftOut.direct.matches + leftOut.other.matches > 0) && PAGE_TEXT_COVERAGE,
  ]
    .filter(Boolean)
    .join(' ');
};

/** An array's item, unless the value limits cut the array short, as it can have lost items from its middle. */
const itemAt = (value: PdfValue | undefined, index: number) => {
  return value?.type === 'array' && !value.omitted ? value.items[index] : undefined;
};

/** A direct page's place that gives every step to it. The place of a very deep one leaves some out. */
const FULL_PLACE = /^\d+ \d+ (?:(?:\/Kids)?\[\d+\])+$/;

/** The dictionary of a page written directly in a /Kids array, from its place, such as `2 0 /Kids[1]/Kids[0]`. */
const directPage = (place: string, objects: Map<string, PdfObjectRecord>) => {
  if (!FULL_PLACE.test(place)) {
    return undefined;
  }

  let value = objects.get(directPageOwner(place) ?? '')?.value;

  for (const [, kids, index] of place.matchAll(/(\/Kids)?\[(\d+)\]/g)) {
    value = itemAt(value && kids ? property(value, 'Kids') : value, Number(index));
  }

  return value?.type === 'dictionary' ? { value } : undefined;
};

type PageSearch = {
  hits: PageTextHit[];
  limited: boolean;
  nextObjectNumber: number | null;
  pages: Map<number, number>;
  repeated: boolean;
};

/**
 * The number of the last page the engine searched. A search that stopped at its match limit didn't get past the last page it found a
 * match on, and its note already says so. When the page tree lists a page more than once, the match can be on any of those
 * listings, so every page counts as searched.
 */
const lastSearched = ({ hits, limited, pages: numbers, repeated }: PageSearch) => {
  if (!limited || repeated) {
    return Infinity;
  }

  return hits.reduce((last, { objectNumber }) => {
    return Math.max(last, numbers.get(objectNumber) ?? 0);
  }, 0);
};

/** Whether PDFium made up an object number. It does so for a page written directly in a /Kids array, which has none. */
const isMadeUp = (objectNumber: number, { nextObjectNumber }: PageSearch) => {
  return nextObjectNumber !== null && objectNumber >= nextObjectNumber;
};

/** The pages PDFium means by their object numbers. The inspector can index an object under a number that PDFium made up for a page. */
const pagesByNumber = ({ nextObjectNumber }: PageSearch, listed: string[], objects: Map<string, PdfObjectRecord>) => {
  const places = new Set(listed);

  return new Map(
    [...objects.values()]
      .filter(({ id, kind, objectNumber }) => {
        return nextObjectNumber !== null && objectNumber < nextObjectNumber && (places.has(id) || kind === 'Page');
      })
      .map((object) => {
        return [object.objectNumber, object];
      })
  );
};

/** The pages the engine searched by object number, in page order, with undefined for one that isn't found. */
const searchedPages = (
  search: PageSearch,
  byNumber: Map<number, PdfObjectRecord>,
  listed: string[],
  objects: Map<string, PdfObjectRecord>
) => {
  const last = lastSearched(search);
  // With another count, PDFium's page numbers can lead to the wrong places in the list.
  const sameCount = search.pages.size === new Set(listed).size;

  return [...search.pages]
    .filter(([, number]) => {
      return number <= last;
    })
    .toSorted(([, a], [, b]) => {
      return a - b;
    })
    .map(([objectNumber, number]) => {
      if (!isMadeUp(objectNumber, search)) {
        return { objectNumber, page: byNumber.get(objectNumber) };
      }

      // The position doesn't prove which page it is, as PDFium can read another copy of the /Kids array. It's enough to choose the
      // streams to check, but not to list a match.
      return { objectNumber, page: sameCount ? directPage(listed[number - 1] ?? '', objects) : undefined };
    });
};

/** Whether any field is for text or a choice. Widgets show what they hold even in a PDF without an /AcroForm, so that isn't needed. */
const hasFormFields = (objects: PdfObjectRecord[]) => {
  return objects.some(({ value }) => {
    const type = property(value, 'FT');

    return type?.type === 'name' && (type.value === 'Tx' || type.value === 'Ch');
  });
};

/** A page that gave no text may still have some when its data is damaged, or when that wasn't checked. */
const searchedText = (
  { blank, first, unread }: PagesRead,
  whole: Set<number>,
  pages: Map<number, number>,
  byNumber: Map<number, PdfObjectRecord>,
  objects: PdfObjectRecord[]
): SearchedText => {
  const known = blank.filter((objectNumber) => {
    return whole.has(objectNumber);
  });

  return {
    blank: known.length,
    formFields: hasFormFields(objects),
    pages: pages.size - unread,
    partial: unread > 0,
    sample: first && {
      page: byNumber.has(first.objectNumber) ? pages.get(first.objectNumber) : undefined,
      text: visibleStoredName(first.text.trim().replace(/[\t\r\n\p{Zs}]+/gu, ' ')),
    },
    unknown: blank.length - known.length,
  };
};

/** The page-text search code is fetched on first use, so loading it counts towards the engine loading limit. */
const loadPageTextSearch = async (signal: AbortSignal) => {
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
    const code = loadAppFile(() => {
      return import('@/lib/pdf/page-text-search');
    });
    const module = await withTimeout(Promise.race([code, stopped]), ENGINE_LOAD_TIMEOUT_MS, ENGINE_LOAD_SLOW, () => {
      timedOut = true;
    });

    return module.searchPageText;
  } catch (error) {
    signal.throwIfAborted();
    throw timedOut ? error : new Error(ENGINE_LOAD_FAILED, { cause: error });
  }
};

/** Lists the pages with a match and maps the matches to their sources; null when the search stopped being current. */
const listMatches = async (
  { isCurrent, objectMap, readStream, term }: SearchRequest,
  document: PdfDocumentInfo,
  pageSearch: PageSearch,
  byNumber: Map<number, PdfObjectRecord>
) => {
  const streamCache = new Map<string, Promise<StreamResult>>();
  const damaged = new Set<string>();
  const readDecoded = async (id: string) => {
    const result = await readStream(id, 'decoded');

    if (result.incomplete) {
      damaged.add(id);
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
  const found: SearchResult[] = [];
  const leftOut = { direct: { matches: 0, pages: 0 }, other: { matches: 0, pages: 0 } };
  let mappingStopped = false;

  for (const hit of pageSearch.hits) {
    if (!isCurrent()) {
      return null;
    }

    const page = byNumber.get(hit.objectNumber);

    if (!page) {
      const group = isMadeUp(hit.objectNumber, pageSearch) ? leftOut.direct : leftOut.other;

      group.matches += hit.count;
      group.pages++;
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

  return isCurrent() ? { damaged, found, leftOut, mappingStopped } : null;
};

const searchPageText = async (request: SearchRequest): Promise<SearchOutcome> => {
  const { bytes, checkStream, document, isCurrent, objectMap, onEngineLoading, onFound, password, signal, stopCheck, term } = request;

  if (!document || document.locked) {
    throw new Error('Unlock the PDF before searching page text.');
  }

  const stopClock = startAwakeTimer(Number.POSITIVE_INFINITY);

  onEngineLoading?.(true);
  const runPageSearch = await loadPageTextSearch(signal).finally(stopClock);
  const pageSearch = await runPageSearch(bytes, term, password, signal, {
    loadMs: ENGINE_LOAD_TIMEOUT_MS - stopClock(),
    onEngineReady: () => {
      return onEngineLoading?.(false);
    },
  });
  const byNumber = pagesByNumber(pageSearch, document.pages, objectMap);
  const matches = await listMatches(request, document, pageSearch, byNumber);

  if (!matches) {
    return null;
  }

  const { damaged, found, leftOut, mappingStopped } = matches;
  const outcome = (check: Pick<PageStreamCheck, 'complete' | 'damaged'>) => {
    return {
      found,
      leftOut: leftOut.direct.matches + leftOut.other.matches,
      message: pageTextNote({
        damagedStreams: new Set([...damaged, ...check.damaged]).size,
        leftOut,
        limited: pageSearch.limited,
        mappingStopped,
        pages: found.length,
        unchecked: !check.complete,
      }),
    };
  };

  onFound?.(outcome({ complete: true, damaged: [] }));

  const searched = searchedPages(pageSearch, byNumber, document.pages, objectMap);
  const check = await checkPageStreams({
    cancelled: () => {
      return !isCurrent();
    },
    checkStream,
    objects: objectMap,
    pages: searched.map(({ page }) => {
      return page;
    }),
    stop: stopCheck,
  });

  if (!isCurrent()) {
    return null;
  }

  const { pages, read } = pageSearch;
  const whole = new Set(
    [...check.whole].map((index) => {
      return searched[index].objectNumber;
    })
  );

  return { ...outcome(check), searchedText: read && searchedText(read, whole, pages, byNumber, request.objects) };
};

/** A page opens under the number its result shows: the first in Pages, unless the term gives another. */
const objectResult = (
  object: PdfObjectRecord,
  { document, objectMap }: SearchRequest,
  page = pageNumberOf(object.id, document?.pages ?? [])
): SearchResult => {
  const { name } = objectTitle(object, objectMap, page);
  const type = typeLabel(object.label);

  return {
    // The type the search looked in, unless the name already says it.
    detail: type === name || (page !== undefined && type === 'Page') ? '' : type,
    id: object.id,
    label: `${object.id} obj`,
    name,
    ...(page === undefined ? {} : { page }),
  };
};

/** The page a term such as `Page 12` names, by its number in Pages. A page written directly in the page tree has no object to open. */
const namedPage = (term: string, request: SearchRequest): SearchResult | undefined => {
  const number = Number(/^page\s+(\d+)$/i.exec(term)?.[1]);
  const id = request.document?.pages[number - 1];
  const object = id === undefined ? undefined : request.objectMap.get(id);

  return object && objectResult(object, request, number);
};

/**
 * Tells whether the name or type a list shows for an object has the term. Digits alone aren't looked for, because image sizes and font
 * names are full of them. `namedPage` finds pages, so that "page 1" doesn't list page 10.
 */
const titleSearch = ({ document, objectMap, scope, term }: SearchRequest) => {
  const needle = term.toLowerCase();
  // Sizes read "1200 × 800", which is hard to type.
  const size = needle.replace(/(\d)\s*[x×]\s*(?=\d)/g, '$1 × ');
  const pages = document?.pages ?? [];
  const searched = scope === 'objects' && /[^\d\s]/.test(term);

  return (object: PdfObjectRecord) => {
    if (!searched || pageNumberOf(object.id, pages) !== undefined) {
      return false;
    }

    const { name, type = '' } = objectTitle(object, objectMap);
    const title = `${name}\n${type}`.toLowerCase();

    return title.includes(needle) || title.includes(size);
  };
};

/** The object that a term such as `17 0 obj` names, written as headings write it. */
const headedId = (term: string) => {
  const [, objectNumber, generation] = /^(\d+)\s+(\d+)\s*obj$/i.exec(term) ?? [];

  return objectNumber && `${objectNumber} ${generation}`;
};

const searchObjects = (request: SearchRequest): SearchOutcome => {
  const { objects, scope, term } = request;
  const needle = term.toLowerCase();
  const headed = headedId(term);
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

    return name.matches || id === headed || `${id} ${id} r ${name.start}`.includes(needle);
  };

  const hasTitle = titleSearch(request);
  const page = scope === 'objects' ? namedPage(term, request) : undefined;
  const found: SearchResult[] = page ? [page] : [];
  const titled: PdfObjectRecord[] = [];

  for (const object of objects) {
    if (object.id === page?.id) {
      continue;
    }

    if (scope === 'keys' ? objectHasKey(object.value) : objectNamed(object)) {
      found.push(objectResult(object, request));
    } else if (hasTitle(object)) {
      titled.push(object);
    }

    if (found.length > MAX_RESULTS) {
      break;
    }
  }

  // Objects found by number or type come first.
  found.push(
    ...titled.slice(0, MAX_RESULTS + 1 - found.length).map((object) => {
      return objectResult(object, request);
    })
  );

  const { found: shown, notice } = capResults(found);

  return { found: shown, message: notice };
};

/** Whether a search of the stream's text can miss some of its data. */
const isPartial = ({ error, incomplete, truncated }: StreamResult) => {
  return error || incomplete || truncated;
};

const searchDecoded = async ({ isCurrent, objects, readStream, term }: SearchRequest): Promise<SearchOutcome> => {
  const found: SearchResult[] = [];
  const lowered = term.toLowerCase();
  let skipped = 0;

  for (const object of objects.filter(({ damagedKeyword, stream }) => {
    return damagedKeyword || stream;
  })) {
    if (!isCurrent()) {
      return null;
    }

    // The parser read this stream as a plain dictionary, so there is no data to search.
    if (object.damagedKeyword) {
      skipped++;
      continue;
    }

    try {
      // oxlint-disable-next-line react-doctor/async-await-in-loop -- sequential: streams are decoded one at a time so cancellation and the result limit apply immediately.
      const result = await readStream(object.id, 'decoded');

      if (isPartial(result)) {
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
    detail: plural(length, 'original file byte'),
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
