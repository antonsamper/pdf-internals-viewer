import { ArrowRight, ChevronDown, Search, X } from 'lucide-react';

import { SearchScopeSelect } from '@/components/search-scope-select';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PAGE_TEXT_COVERAGE } from '@/lib/pdf/document-search';
import { cn } from '@/lib/utils';

import type { useDocumentSearch } from './use-document-search';

/** Two rows at 360px and below: the results toggle shares the second row with the scope, or the scope fills it. */
const formClass = (hasResults: boolean) => {
  return cn(
    'flex items-center',
    'min-h-8.5 w-1/2 max-w-150',
    'gap-1 py-0.5 pr-1 pl-2 text-muted-foreground',
    'rounded-sm border',
    'has-[input:focus]:border-ring has-[input:focus]:shadow-[0_0_0_2px_color-mix(in_oklch,var(--ring)_20%,transparent)]',
    'narrow:grid narrow:h-auto narrow:w-full narrow:max-w-none narrow:gap-x-1.5 narrow:gap-y-2 narrow:py-1 narrow:pr-1 narrow:pl-2.5',
    // Leaves room for the pane buttons, which move up beside it.
    'narrow:low:mt-0.75 narrow:low:py-0 narrow:low:min-w600:w-[calc(100%---spacing(65))]',
    'max-w360:grid-cols-[18px_minmax(0,1.3fr)_minmax(0,1fr)_auto]',
    "w360-w900:grid-cols-[18px_minmax(0,1fr)_auto_auto] w360-w900:[grid-template-areas:'icon_query_mode_submit']",
    hasResults
      ? "max-w360:[grid-template-areas:'icon_query_query_submit'_'mode_mode_results_results']"
      : "max-w360:[grid-template-areas:'icon_query_query_submit'_'mode_mode_mode_mode']"
  );
};

/** From 361px to 900px the results toggle sits inside the field, so the query keeps room on its right. */
const queryPadding = (query: string, hasResults: boolean) => {
  if (hasResults) {
    return 'w360-w900:pr-22';
  }

  return query ? 'w360-w900:pr-9' : '';
};

const inputClass = (query: string, hasResults: boolean) => {
  return cn(
    'h-7 flex-1 px-1 py-0 [grid-area:query]',
    'text-small text-foreground',
    'bg-transparent',
    'rounded-none border-0',
    'focus-visible:ring-0',
    // The text field is 44px tall without making its 36px row taller.
    'narrow:-my-1 narrow:h-11 narrow:text-reading supports-[-webkit-touch-callout:none]:narrow:text-subheading',
    'dark:bg-transparent',
    query && 'max-w360:pr-9',
    queryPadding(query, hasResults)
  );
};

const resultUnit = (count: number, scope: string) => {
  const plural = count !== 1;

  if (scope === 'pageText') {
    return plural ? 'pages' : 'page';
  }

  return plural ? 'matches' : 'match';
};

const ResultsToggle = ({
  count,
  onToggle,
  open,
  resultsId,
  scope,
}: {
  count: number;
  onToggle: () => void;
  open: boolean;
  resultsId: string;
  scope: string;
}) => {
  return (
    <Button
      size="xs"
      variant="ghost"
      type="button"
      aria-label="Show search results"
      title="Open search results"
      data-search-show=""
      className={cn(
        'whitespace-nowrap',
        // The tap area grows to the left, over the query's padding, because the clear button is on the right.
        'narrow:tap-area w360-w900:before:-right-px w360-w900:before:left-auto w360-w900:before:translate-x-0',
        'narrow:h-9 narrow:min-w-9 narrow:justify-between narrow:rounded-sm narrow:border-0 narrow:bg-muted narrow:text-body narrow:text-foreground',
        'narrow:hover:bg-muted narrow:aria-expanded:bg-accent narrow:aria-expanded:hover:bg-accent',
        'narrow:dark:hover:bg-muted narrow:aria-expanded:dark:hover:bg-accent',
        'max-w360:w-full max-w360:px-2.5 max-w360:[grid-area:results]',
        'w360-w900:z-1 w360-w900:mr-10.5 w360-w900:h-6.5 w360-w900:min-w-0 w360-w900:gap-0.5 w360-w900:self-center w360-w900:justify-self-end w360-w900:rounded-[13px] w360-w900:px-2 w360-w900:[grid-area:query]'
      )}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-controls={open ? resultsId : undefined}
      onClick={onToggle}
    >
      <span className="w360-w900:hidden">Results</span>{' '}
      <span className="max-w360:mr-auto narrow:text-small narrow:text-muted-foreground">
        {count.toLocaleString('en-US')} <span className="w360-w900:hidden">{resultUnit(count, scope)}</span>
      </span>
      <ChevronDown size={12} />
    </Button>
  );
};

const ClearButton = ({ onClear }: { onClear: () => void }) => {
  return (
    <Button
      size="icon-sm"
      variant="ghost"
      aria-label="Clear search"
      title="Clear query and results"
      className="narrow:tap-area narrow:z-1 narrow:size-9 narrow:justify-self-end narrow:[grid-area:query]"
      type="button"
      onClick={onClear}
    >
      <X size={14} />
    </Button>
  );
};

/**
 * A page text search's note, for screen readers. It stays empty until the search and its check of the pages have ended, and when the
 * note only has the text that is the same for every search.
 */
const finalNote = ({ checking, interrupted, message, results, resultsScope, searching }: ReturnType<typeof useDocumentSearch>) => {
  const ended = results && resultsScope === 'pageText' && !searching && !checking && !interrupted;

  return ended && message !== PAGE_TEXT_COVERAGE ? message : '';
};

export const SearchForm = ({ busy, search }: { busy: boolean; search: ReturnType<typeof useDocumentSearch> }) => {
  const {
    activeMatchRef,
    clear,
    formRef,
    inputRef,
    open,
    query,
    results,
    resultsId,
    resultsScope,
    run,
    scope,
    searching,
    setOpen,
    setQuery,
    setScope,
  } = search;
  const hasResults = results !== null;

  return (
    <form
      ref={formRef}
      className={formClass(hasResults)}
      onSubmit={(event) => {
        event.preventDefault();
        void run();
      }}
    >
      <Search className="flex-[0_0_18px] [grid-area:icon]" size={14} />
      <Input
        className={inputClass(query, hasResults)}
        ref={inputRef}
        aria-label="Search document"
        placeholder="Search document…"
        value={query}
        type="text"
        enterKeyHint="search"
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        onClick={() => {
          if (results !== null) {
            setOpen(true);
          }
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            setOpen(false);
          }

          if (event.key === 'ArrowDown' && results?.length && !searching) {
            event.preventDefault();
            setOpen(true);

            requestAnimationFrame(() => {
              return activeMatchRef.current?.focus({
                preventScroll: true,
              });
            });
          }
        }}
        onChange={(event) => {
          const value = event.target.value;

          if (value.trim()) {
            setQuery(value);
            if (results !== null) {
              setOpen(true);
            }
          } else {
            clear();
          }
        }}
      />
      <SearchScopeSelect
        value={scope}
        onValueChange={(nextScope) => {
          setScope(nextScope);
          if (nextScope !== scope && query.trim()) {
            void run(nextScope);
          }
        }}
      />
      <Button
        size="icon-sm"
        variant="ghost"
        type="submit"
        aria-label="Run search"
        title="Run search"
        className={cn(
          '[grid-area:submit]',
          'narrow:tap-area narrow:h-9 narrow:min-w-9 narrow:bg-[color-mix(in_oklch,var(--primary)_16%,transparent)] narrow:bg-clip-border narrow:font-semibold narrow:text-(--brand-red-ink)',
          'narrow:enabled:hover:bg-[color-mix(in_oklch,var(--primary)_26%,transparent)] narrow:enabled:hover:text-(--brand-red-ink)',
          'narrow:dark:enabled:hover:bg-[color-mix(in_oklch,var(--primary)_26%,transparent)]',
          'max-w360:w-auto max-w360:px-2.5',
          'w360-w900:w-9 w360-w900:p-0'
        )}
        disabled={searching || busy}
        aria-busy={searching}
      >
        <ArrowRight className="max-w360:hidden" size={14} />
        <span className="hidden max-w360:inline">Search</span>
      </Button>
      {results !== null && (
        <ResultsToggle
          count={results.length}
          open={open}
          resultsId={resultsId}
          scope={resultsScope}
          onToggle={() => {
            return setOpen(!open);
          }}
        />
      )}
      {query && (
        <ClearButton
          onClear={() => {
            clear();
            inputRef.current?.focus();
          }}
        />
      )}
      {/* Outside the results, which can be closed before the check ends and would read the note again when opened. */}
      <span className="sr-only" role="status" data-search-announcement="">
        {finalNote(search)}
      </span>
    </form>
  );
};
