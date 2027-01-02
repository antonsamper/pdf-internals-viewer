import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { InspectorTab } from '@/components/object-inspector';
import type { SearchedText, SearchOutcome, SearchResult } from '@/lib/pdf/document-search';
import type { ExplorationStep } from '@/lib/pdf/exploration-trail';
import type { PageTextLocation, TextSource } from '@/lib/pdf/page-text';
import type { PdfDocumentInfo, PdfObjectRecord, StreamResult } from '@/lib/pdf/types';

import { isBuildGone } from '@/lib/app-files';
import { runDocumentSearch } from '@/lib/pdf/document-search';
import { ENGINE_GONE, ENGINE_LOAD_FAILED } from '@/lib/pdf/engine-load';

import type { Section, Selection } from './types';
import type { usePreviewState } from './use-preview-state';
import type { useSourceReveal } from './use-source-reveal';

interface SearchDeps {
  bytes: Uint8Array;
  document: PdfDocumentInfo | null;
  /** False while a phone shows another pane. The preview can still be open behind it. */
  inspectorShown: boolean;
  objectMap: Map<string, PdfObjectRecord>;
  objects: PdfObjectRecord[];
  preview: ReturnType<typeof usePreviewState>;
  previewPassword: string | undefined;
  reveal: ReturnType<typeof useSourceReveal>;
  navigate: (id: string | null, tab?: InspectorTab, section?: Section, page?: number) => void;
  objectStep: (id: string) => ExplorationStep;
  readStream: (id: string, mode: 'raw' | 'decoded', purpose?: 'check') => Promise<StreamResult>;
  selectRange: (range: { start: number; end: number }) => void;
  setMobilePane: (pane: string) => void;
  visit: (next: Selection) => void;
}

const searchProblem = async (reason: unknown) => {
  const notLoaded = reason instanceof Error && reason.message === ENGINE_LOAD_FAILED;

  return notLoaded && (await isBuildGone()) ? new Error(ENGINE_GONE, { cause: reason }) : reason;
};

export const useDocumentSearch = (deps: SearchDeps) => {
  const { document, preview, reveal, setMobilePane } = deps;
  const inputRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const activeMatchRef = useRef<HTMLButtonElement | null>(null);
  const resultsId = useId();
  const requestId = useRef(0);
  const abort = useRef<AbortController | null>(null);
  /** Ends the check of the pages. Set once the search has shown its matches. */
  const checkAbort = useRef<AbortController | null>(null);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState('objects');
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [activeResult, setActiveResult] = useState<number | null>(null);
  const [searching, setSearching] = useState(false);
  /** True from when a page-text search shows its matches until it has checked their pages for cut-off or damaged streams. */
  const [checking, setChecking] = useState(false);
  const [leftOut, setLeftOut] = useState(0);
  const [searchedText, setSearchedText] = useState<SearchedText>();
  const [engineLoading, setEngineLoading] = useState(false);
  const [cancelRequest, setCancelRequest] = useState(0);
  const [cancelReady, setCancelReady] = useState(0);
  const [searchingScope, setSearchingScope] = useState('objects');
  const [resultsScope, setResultsScope] = useState('objects');
  const [searchingQuery, setSearchingQuery] = useState('');
  const [resultsQuery, setResultsQuery] = useState<string | null>(null);
  const [interrupted, setInterrupted] = useState<'cancelled' | 'failed' | null>(null);
  const [sourceLocationsPage, setSourceLocationsPage] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [failures, setFailures] = useState(0);
  /** A search failed and no result was chosen since, so the results show its message at their top instead of the active result. */
  const showFailure = useRef(false);

  useEffect(() => {
    if (!open) {
      return;
    }

    let settle: ReturnType<typeof setTimeout> | undefined;
    const frame = requestAnimationFrame(() => {
      const item = activeMatchRef.current?.closest<HTMLElement>('[data-search-result-item]');

      if (!item) {
        return;
      }

      if (showFailure.current) {
        item.closest('[data-search-results-body]')?.scrollTo({ behavior: 'instant', top: 0 });

        return;
      }

      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      item.scrollIntoView({
        behavior: reduced ? 'instant' : 'smooth',
        block: 'nearest',
        inline: 'nearest',
      });
      if (reduced) {
        return;
      }

      // WebKit sometimes drops a smooth scroll without moving the list at all, so finish the job instantly.
      const body = item.closest('[data-search-results-body]');
      const start = body?.scrollTop;

      settle = setTimeout(() => {
        if (!body || body.scrollTop !== start) {
          return;
        }

        const card = item.getBoundingClientRect();
        const frameBox = body.getBoundingClientRect();

        if (card.top < frameBox.top || card.bottom > frameBox.bottom) {
          item.scrollIntoView({ behavior: 'instant', block: 'nearest', inline: 'nearest' });
        }
      }, 600);
    });

    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(settle);
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- scroll the active result into view when results or the active index change, and a failure when there is a new one.
  }, [activeResult, failures, results, open]);

  const running = searching || checking;

  useEffect(() => {
    if (!running) {
      return;
    }

    const timer = setTimeout(() => {
      return setCancelReady(cancelRequest);
    }, 600);

    return () => {
      return clearTimeout(timer);
    };
  }, [running, cancelRequest]);

  useEffect(() => {
    return () => {
      abort.current?.abort();
    };
  }, []);

  const previewSearch = useMemo(() => {
    return resultsScope === 'pageText' && resultsQuery
      ? {
          matches:
            results?.flatMap((result) => {
              return result.pageText?.matches ?? [];
            }) ?? [],
          query: resultsQuery,
        }
      : undefined;
  }, [resultsScope, resultsQuery, results]);

  const stop = () => {
    requestId.current++;
    abort.current?.abort();
  };

  const selectTextSource = (location: PageTextLocation, source: TextSource) => {
    const object = deps.objectMap.get(source.id);

    deps.visit({
      id: source.id,
      notice: source.ranges.length
        ? 'Matching source text located. Byte highlights exclude intervening PDF operators.'
        : 'Page text found; this is a candidate content stream. Exact text bytes could not be mapped.',
      range: source.originalRanges?.[0] ?? object?.stream?.range,
      section: 'pages',
      tab: 'decoded',
      trail: [deps.objectStep(location.pageId), deps.objectStep(source.id)],
    });
    reveal.setTextSource(source);
    reveal.reveal();
    preview.setPage(location.pageNumber);
    setMobilePane('bytes');
  };

  const selectResult = (result: SearchResult, index: number, resultScope = resultsScope) => {
    showFailure.current = false;
    setActiveResult(index);
    if (result.pageText) {
      const location = result.pageText;

      if (location.sources.length) {
        selectTextSource(location, location.sources[0]);
      } else {
        deps.navigate(location.pageId, 'properties', 'pages', location.pageNumber);
      }

      preview.setPage(location.pageNumber);
    } else if (result.id) {
      deps.navigate(result.id, resultScope === 'decoded' ? 'decoded' : 'properties', undefined, result.page);
    } else if (result.range) {
      deps.selectRange(result.range);
    }

    reveal.reveal();
  };

  const openResultPreview = (result: SearchResult, index: number) => {
    selectResult(result, index);
    preview.setPage(result.pageText!.pageNumber);
    preview.setOpen(true);
    setMobilePane('inspector');
  };

  /** Someone who searches page text from the preview, or steps through its matches there, stays in it. */
  const chooseResult = (result: SearchResult, index: number, resultScope = resultsScope) => {
    if (preview.open && deps.inspectorShown && result.pageText) {
      openResultPreview(result, index);
    } else {
      selectResult(result, index, resultScope);
    }
  };

  // `search` completes asynchronously and must select with the latest closures.
  const chooseLatest = useRef(chooseResult);

  useLayoutEffect(() => {
    chooseLatest.current = chooseResult;
  });

  const move = (direction: number) => {
    if (!results?.length) {
      return;
    }

    const index = ((activeResult ?? (direction > 0 ? -1 : 0)) + direction + results.length) % results.length;

    chooseResult(results[index], index);
  };

  /** Drops the results and any search still running, and keeps the query. */
  const forget = () => {
    stop();
    setSearching(false);
    setChecking(false);
    setResults(null);
    setOpen(false);
    setResultsQuery(null);
    setInterrupted(null);
    setActiveResult(null);
    setSourceLocationsPage(null);
    setMessage('');
  };

  const clear = () => {
    reveal.clear();
    forget();
    setQuery('');
  };

  const cancel = () => {
    // Not `checking`: a click can come after the matches arrive but before they render.
    if (checkAbort.current) {
      // The search then ends with the matches it has shown and a note that not every page was checked.
      checkAbort.current.abort();

      return;
    }

    stop();
    setSearching(false);
    setInterrupted('cancelled');
    setMessage('');
  };

  /** Marks a new search as running while the completed results stay visible. */
  const begin = (searchScope: string, term: string) => {
    const token = ++requestId.current;

    setCancelRequest(token);
    abort.current?.abort();
    const controller = new AbortController();
    const checkController = new AbortController();

    abort.current = controller;
    checkAbort.current = null;
    showFailure.current = false;
    setOpen(true);
    setSearching(true);
    setChecking(false);
    setEngineLoading(false);
    setSearchingScope(searchScope);
    setSearchingQuery(term);
    setInterrupted(null);

    // Keep the completed results and their scope/selection together until the
    // replacement is ready. Only the status changes while a search is running.
    setResults((current) => {
      return current ?? [];
    });

    return { checkController, signal: controller.signal, token };
  };

  const show = ({ found, leftOut: missing = 0, message: note }: NonNullable<SearchOutcome>, searchScope: string, term: string) => {
    setResults(found);
    setLeftOut(missing);
    setSearchedText(undefined);
    setSourceLocationsPage(null);
    setResultsScope(searchScope);
    setResultsQuery(term);
    reveal.setTextSource(null);
    setActiveResult(null);
    if (found.length) {
      chooseLatest.current(found[0], 0, searchScope);
    }

    setMessage(note);
    setSearching(false);
  };

  const fail = (reason: unknown) => {
    setChecking(false);
    showFailure.current = true;

    setFailures((count) => {
      return count + 1;
    });

    setInterrupted('failed');
    setMessage(reason instanceof Error ? reason.message : 'Search failed.');
    setSearching(false);
  };

  const isUnderWay = (searchScope: string, term: string) => {
    return running && searchScope === searchingScope && term === searchingQuery;
  };

  const run = async (nextScope?: string) => {
    const searchScope = nextScope ?? scope;
    const term = query.trim();

    if (!term) {
      clear();

      return;
    }

    if (isUnderWay(searchScope, term)) {
      setOpen(true);

      return;
    }

    const { checkController, signal, token } = begin(searchScope, term);
    let shown = false;

    try {
      const outcome = await runDocumentSearch({
        bytes: deps.bytes,
        checkStream: (id) => {
          return deps.readStream(id, 'decoded', 'check');
        },
        document,
        isCurrent: () => {
          return token === requestId.current;
        },
        objectMap: deps.objectMap,
        objects: deps.objects,
        onEngineLoading: (loading) => {
          if (token === requestId.current) {
            setEngineLoading(loading);
          }
        },
        onFound: (matches) => {
          if (token === requestId.current) {
            shown = true;
            checkAbort.current = checkController;
            show(matches, searchScope, term);
            setChecking(true);
          }
        },
        password: deps.previewPassword,
        readStream: deps.readStream,
        scope: searchScope,
        signal,
        stopCheck: checkController.signal,
        term,
      });

      if (!outcome || token !== requestId.current) {
        return;
      }

      // Showing the matches again would undo what the reader has selected since.
      if (!shown) {
        show(outcome, searchScope, term);
      }

      setMessage(outcome.message);
      setSearchedText(outcome.searchedText);
      setChecking(false);
    } catch (reason) {
      const problem = await searchProblem(reason);

      if (token === requestId.current) {
        fail(problem);
      }
    }
  };

  return {
    activeMatchRef,
    activeResult,
    cancel,
    cancelReady,
    cancelRequest,
    checking,
    clear,
    displayedScope: searching || interrupted ? searchingScope : resultsScope,
    engineLoading,
    forget,
    formRef,
    inputRef,
    interrupted,
    leftOut,
    message,
    move,
    open,
    openResultPreview,
    previewSearch,
    query,
    reset: () => {
      forget();
      setQuery('');
    },
    results,
    resultsId,
    resultsQuery,
    resultsScope,
    run,
    scope,
    searchAsPageText: () => {
      setScope('pageText');
      void run('pageText');
    },
    searchedText,
    searching,
    searchingQuery,
    selectResult: chooseResult,
    selectSource: (location: PageTextLocation, source: TextSource, index: number) => {
      setActiveResult(index);
      selectTextSource(location, source);
    },
    setOpen,
    setQuery,
    setScope,
    showPrevious: resultsQuery !== null && (searching || interrupted !== null || query.trim() !== resultsQuery),
    sourceLocationsPage,
    stop,
    toggleSources: (pageId: string) => {
      return setSourceLocationsPage(sourceLocationsPage === pageId ? null : pageId);
    },
  };
};
