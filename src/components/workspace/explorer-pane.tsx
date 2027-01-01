import type { ComponentProps, FocusEvent, KeyboardEvent, ReactNode, Ref, RefObject } from 'react';

import { Braces, ChevronRight, FileCode2, FileWarning, Files, FolderOpen, Layers, LayoutDashboard, ListTree, Zap } from 'lucide-react';
import { useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { PageTreeState, RevealedPage } from '@/components/page-tree';
import type { SessionBookmark } from '@/components/session-bookmarks';
import type { ObjectTitle } from '@/lib/object-names';
import type { ExplorationStep } from '@/lib/pdf/exploration-trail';
import type { PdfIssue } from '@/lib/pdf/issues';
import type { ResourceCategory, ResourceEntry } from '@/lib/pdf/resource-catalog';
import type { PdfDocumentInfo, PdfObjectRecord } from '@/lib/pdf/types';

import { ObjectName } from '@/components/inspector/object-name';
import { PaneHeading } from '@/components/inspector/pane';
import { SEVERITY_TONE } from '@/components/inspector/severity-tone';
import { PageTree } from '@/components/page-tree';
import { SessionBookmarks } from '@/components/session-bookmarks';
import { Badge } from '@/components/ui/badge';
import { bookmarkName, linkedName, resourceName } from '@/lib/object-names';
import { objectsOfType, typeLabel } from '@/lib/object-types';
import { pageNumberOf } from '@/lib/pdf/exploration-trail';
import { matchingResources } from '@/lib/resource-list';
import { cn } from '@/lib/utils';

import type { Section, Selection } from './types';

// The object list is virtualised: rows are positioned from this pixel height, so it also sets each row's height.
const OBJECT_ROW_HEIGHT = 42;
const DRAWN_ROWS = 45;

const SectionCount = ({ className, ...props }: ComponentProps<'span'>) => {
  return <span className={cn('ml-auto text-caption tabular-nums', className)} {...props} />;
};

const SECTIONS = [
  ['overview', LayoutDashboard, 'Overview'],
  ['catalog', FolderOpen, 'Document catalogue'],
  ['pages', Files, 'Pages'],
  ['resources', Layers, 'Resources'],
  ['objects', Braces, 'All objects'],
  ['structure', FileCode2, 'File structure'],
  ['issues', FileWarning, 'Issues'],
  ['actions', Zap, 'Actions'],
] as const;

const COUNTED_SECTIONS = new Set<Section>(['pages', 'resources', 'actions']);

const LIST_HEADINGS: Partial<Record<Section, string>> = { pages: 'PAGE CONNECTIONS', resources: 'RESOURCE OBJECTS' };

/** A resource's own kind tells images from forms, which are both `XObject` as objects. */
type ExplorerRow = PdfObjectRecord | ResourceEntry;

/** The rows listed under the section buttons: the resources or objects the section's filter leaves, or every object. */
const useSectionRows = ({
  objectMap,
  objects,
  objectType,
  resourceCategory,
  resourceFilter,
  resources,
  section,
}: Pick<ExplorerPaneProps, 'objectMap' | 'objects' | 'objectType' | 'resourceCategory' | 'resourceFilter' | 'resources' | 'section'>): {
  /** The type the rows are filtered by, or null when they hold every type. */
  filteredType: string | null;
  key: string;
  rows: ExplorerRow[];
  total: number;
} => {
  const matching = useMemo(() => {
    return matchingResources(resources, objectMap, resourceCategory, resourceFilter);
  }, [resources, objectMap, resourceCategory, resourceFilter]);
  const typed = useMemo(() => {
    return objectsOfType(objects, objectType);
  }, [objects, objectType]);

  // A new filter lists other rows, so the list starts again from the stored offset.
  if (section === 'resources') {
    return { filteredType: null, key: `${section} ${resourceCategory} ${resourceFilter}`, rows: matching, total: resources.length };
  }

  return section === 'objects' && objectType !== null
    ? { filteredType: objectType, key: `${section} ${objectType}`, rows: typed, total: objects.length }
    : { filteredType: null, key: section, rows: objects, total: objects.length };
};

const sectionTotals = (
  document: PdfDocumentInfo | null,
  actionTotal: number | undefined,
  resources: ResourceEntry[]
): Partial<Record<Section, number>> => {
  return {
    actions: actionTotal,
    // A locked document has no pages or objects to read, so these counts aren't known.
    pages: document && !document.locked ? document.pages.length : undefined,
    resources: document && !document.locked ? resources.length : undefined,
  };
};

const IssueCount = ({ issues, severity }: { issues: PdfIssue[]; severity: 'error' | 'warning' | undefined }) => {
  return (
    <SectionCount
      className={cn(severity && ['rounded-[4px] bg-(--issue-soft) px-1.5 py-0.5 font-[650] text-(--issue-ink)', SEVERITY_TONE[severity]])}
    >
      {issues
        .filter((issue) => {
          return issue.severity !== 'info';
        })
        .length.toLocaleString('en-US')}
    </SectionCount>
  );
};

const SectionButton = ({
  active,
  entry: [key, Icon, label],
  issues,
  issueSeverity,
  total,
  onChoose,
}: {
  active: boolean;
  entry: (typeof SECTIONS)[number];
  issues: PdfIssue[];
  issueSeverity: 'error' | 'warning' | undefined;
  total: number | undefined;
  onChoose: (section: Section) => void;
}) => {
  return (
    <button
      className={cn(
        'flex items-center gap-2.25 px-2.5 py-1.5 narrow:min-h-11',
        'rounded-[5px] bg-transparent text-left text-detail text-muted-foreground',
        'hover:bg-accent hover:text-foreground',
        active && [
          'bg-accent font-medium text-accent-foreground shadow-[inset_3px_0_var(--brand-purple)]',
          // Forced colours drop the background and the shadow.
          'forced-colors:border-l-3 forced-colors:pl-1.75',
        ]
      )}
      aria-current={active ? 'true' : undefined}
      onClick={() => {
        return onChoose(key);
      }}
    >
      <Icon size={15} className={cn(key === 'issues' && issueSeverity && ['text-(--issue-ink)', SEVERITY_TONE[issueSeverity]])} />
      <span>{label}</span>
      {key === 'issues' && <IssueCount issues={issues} severity={issueSeverity} />}
      {COUNTED_SECTIONS.has(key) && <SectionCount>{total?.toLocaleString('en-US') ?? '—'}</SectionCount>}
    </button>
  );
};

/**
 * A row's name, then its object's number, on one line when they fit and two when they don't. The numbers end at the same edge, so a list
 * in number order can still be read down by number.
 */
const RowName = ({ id, name, type }: ObjectTitle & { id: string }) => {
  return (
    <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2.5">
      <ObjectName
        className={cn(
          'max-w-full truncate text-small font-medium whitespace-pre text-foreground',
          // The fields of a form can all start with the same parents, so a long name loses its start. The inner bdi keeps its own direction.
          type === 'Field' && '[direction:rtl]'
        )}
      >
        <bdi>{name}</bdi>
      </ObjectName>
      <span className="ml-auto flex max-w-full items-baseline text-caption whitespace-pre">
        {type && <span className="truncate whitespace-pre">{type} · </span>}
        {/* A number over ten characters, such as 8388607 65535, only fits a 180px pane in smaller text. */}
        <code className={cn('shrink-0 text-foreground', id.length > 10 ? 'text-caption' : 'text-small')}>{id} obj</code>
      </span>
    </span>
  );
};

const ObjectRow = ({
  name,
  object,
  ref,
  selected,
  tabStop,
  top,
  onFocus,
  onNavigate,
}: {
  name: ObjectTitle;
  object: PdfObjectRecord;
  ref: Ref<HTMLButtonElement> | undefined;
  selected: boolean;
  tabStop: boolean;
  top: number;
  onFocus: () => void;
  onNavigate: (id: string) => void;
}) => {
  return (
    <button
      ref={ref}
      className={cn(
        'absolute flex w-full items-center',
        'gap-2.5 px-2.25 text-left text-muted-foreground',
        'rounded-[4px] bg-transparent',
        'hover:bg-accent hover:text-foreground',
        // Rows are absolutely positioned, so a later row would paint over an outline drawn outside this one.
        'focus-visible:-outline-offset-2',
        selected && [
          'bg-accent text-accent-foreground',
          'hover:text-accent-foreground',
          '[outline:1px_solid_var(--border)] [outline-offset:-1px]',
          'focus-visible:outline-2 focus-visible:outline-ring',
        ]
      )}
      style={{ height: OBJECT_ROW_HEIGHT, top }}
      aria-current={selected ? 'true' : undefined}
      tabIndex={tabStop ? 0 : -1}
      onFocus={onFocus}
      onClick={() => {
        return onNavigate(object.id);
      }}
    >
      <Braces size={14} />
      <RowName id={object.id} {...name} />
      {object.provenance.type === 'decoded' ? <Layers size={12} aria-label="Inside object stream" /> : <ChevronRight size={12} />}
    </button>
  );
};

const rowObject = (row: ExplorerRow) => {
  return 'object' in row ? row.object : row;
};

/** Where each key moves focus. `page` is the number of rows Page Up and Page Down pass. */
const ROW_MOVES = new Map<string, (index: number, last: number, page: number) => number>([
  [
    'ArrowDown',
    (index, last) => {
      return Math.min(last, index + 1);
    },
  ],
  [
    'ArrowUp',
    (index) => {
      return Math.max(0, index - 1);
    },
  ],
  [
    'End',
    (_index, last) => {
      return last;
    },
  ],
  [
    'Home',
    () => {
      return 0;
    },
  ],
  // Chromium's own Page Down scrolls on for a while, which would take a row that an arrow key focuses meanwhile out of view.
  [
    'PageDown',
    (index, last, page) => {
      return Math.min(last, index + page);
    },
  ],
  [
    'PageUp',
    (index, _last, page) => {
      return Math.max(0, index - page);
    },
  ],
]);

/** The row that last had focus, and the object that was open then. */
type FocusedRow = { index: number; row: ExplorerRow; selectedId: string | null };

/**
 * The row Tab goes to: the one that has focus or had it last, until another object opens. Then it's the open object's row, or the
 * first row in view when the list has none.
 */
const tabStopIndex = (
  rows: ExplorerRow[],
  focused: FocusedRow | null,
  hasFocus: boolean,
  { scrollTop, selectedId }: { scrollTop: number; selectedId: string | null }
) => {
  // An image with associated files has two rows, so the open object's own row can be either.
  if (
    focused &&
    rows[focused.index] === focused.row &&
    (hasFocus || focused.selectedId === selectedId || rowObject(focused.row).id === selectedId)
  ) {
    return focused.index;
  }

  const selected = rows.findIndex((row) => {
    return rowObject(row).id === selectedId;
  });

  return selected < 0 ? Math.min(rows.length - 1, Math.ceil(scrollTop / OBJECT_ROW_HEIGHT)) : selected;
};

/** The rows around the ones in view, and the tab stop: removing a focused row would drop focus, and Tab needs one to go to. */
const drawnRows = (count: number, scrollTop: number, tabStop: number) => {
  const start = Math.max(0, Math.floor(scrollTop / OBJECT_ROW_HEIGHT) - 5);
  const length = Math.max(0, Math.min(DRAWN_ROWS, count - start));
  const drawn = Array.from({ length }, (_, index) => {
    return start + index;
  });

  if (tabStop < 0 || drawn.includes(tabStop)) {
    return drawn;
  }

  return tabStop < start ? [tabStop, ...drawn] : [...drawn, tabStop];
};

/** The list is one tab stop. Keys move focus between its rows, and only Enter, Space or a click opens one. */
const useRowFocus = ({
  focusedRef,
  rows,
  scrollTop,
  selectedId,
  onScroll,
}: Pick<ObjectListProps, 'focusedRef' | 'onScroll' | 'rows' | 'scrollTop' | 'selectedId'>) => {
  const [focused, setFocused] = useState<FocusedRow | null>(null);
  const [hasFocus, setHasFocus] = useState(false);
  const moved = useRef(false);
  const tabStopRef = useRef<HTMLButtonElement>(null);
  const tabStop = useMemo(() => {
    return tabStopIndex(rows, focused, hasFocus, { scrollTop, selectedId });
  }, [rows, focused, hasFocus, scrollTop, selectedId]);
  const holdRow = (index: number) => {
    setFocused({ index, row: rows[index], selectedId });
  };

  const followMove = useEffectEvent(() => {
    const row = tabStopRef.current;

    if (!moved.current || !row) {
      return;
    }

    moved.current = false;
    // Firefox shows no outline for focus from a script after a mouse click, unless it is asked to.
    row.focus({ focusVisible: true, preventScroll: true });
    // The browser's own scroll on focus can centre the row.
    row.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    // The rows around it are drawn in the same frame.
    onScroll(row.closest('[data-object-list]')!.scrollTop);
  });

  useLayoutEffect(() => {
    followMove();
  }, [focused]);

  return {
    listProps: {
      onBlur: (event: FocusEvent) => {
        // Switching to another window also sends `blur`, but the row has focus again when the reader comes back.
        if (document.activeElement !== event.target) {
          focusedRef.current = false;
          setHasFocus(false);
        }
      },
      onKeyDown: (event: KeyboardEvent) => {
        const move = event.altKey || event.ctrlKey || event.metaKey ? undefined : ROW_MOVES.get(event.key);

        if (!move || !rows.length) {
          return;
        }

        // One row fewer than fit, so the last one in view stays in view.
        const page = Math.max(1, Math.floor(event.currentTarget.clientHeight / OBJECT_ROW_HEIGHT) - 1);

        event.preventDefault();
        moved.current = true;
        holdRow(move(tabStop, rows.length - 1, page));
      },
    },
    rowProps: (index: number) => {
      return {
        onFocus: () => {
          focusedRef.current = true;
          setHasFocus(true);
          holdRow(index);
        },
        ref: index === tabStop ? tabStopRef : undefined,
        tabStop: index === tabStop,
      };
    },
    tabStop,
  };
};

interface ObjectListProps {
  empty: string;
  /** Set while a row has focus. */
  focusedRef: RefObject<boolean>;
  label: string;
  objects: Map<string, PdfObjectRecord>;
  pages: string[];
  rows: ExplorerRow[];
  scrollTop: number;
  selectedId: string | null;
  /** The open object's trail, which has the number a page was opened under. */
  trail: ExplorationStep[] | undefined;
  onNavigate: (id: string) => void;
  onScroll: (top: number) => void;
}

const ObjectList = ({
  empty,
  focusedRef,
  label,
  objects,
  pages,
  rows,
  scrollTop,
  selectedId,
  trail,
  onNavigate,
  onScroll,
}: ObjectListProps) => {
  const listRef = useRef<HTMLDivElement>(null);
  const { listProps, rowProps, tabStop } = useRowFocus({ focusedRef, onScroll, rows, scrollTop, selectedId });
  // The rows drawn follow the stored offset, but a remounted list starts at the top, for example when the workspace
  // comes back after a public page. The browser clamps an offset past the end without a scroll event, so report
  // where the list landed.
  const restoreScroll = useEffectEvent((list: HTMLDivElement) => {
    list.scrollTop = scrollTop;

    if (list.scrollTop !== scrollTop) {
      onScroll(list.scrollTop);
    }
  });

  useLayoutEffect(() => {
    if (listRef.current) {
      restoreScroll(listRef.current);
    }
  }, []);

  return (
    <div
      ref={listRef}
      className="min-h-50 flex-1 overflow-auto px-1.75 outline-none narrow:min-h-60"
      data-object-list
      role="group"
      aria-label={rows.length ? `${label}. Use arrow keys to move; Enter to open an object.` : label}
      // Firefox makes every scroll area a tab stop of its own without this.
      tabIndex={-1}
      onScroll={(event) => {
        return onScroll(event.currentTarget.scrollTop);
      }}
      {...listProps}
    >
      <div className="relative" style={{ height: rows.length * OBJECT_ROW_HEIGHT }}>
        {drawnRows(rows.length, scrollTop, tabStop).map((index) => {
          const row = rows[index];
          const object = rowObject(row);

          return (
            <ObjectRow
              // An image or form with associated files is listed as an attachment too.
              key={`${row.kind} ${object.id}`}
              name={
                'object' in row
                  ? resourceName(row, objects)
                  : // Another row opens its page under the first number, whatever the trail says.
                    linkedName(row.id, { objects, pages, trail: row.id === selectedId ? trail : undefined })
              }
              object={object}
              selected={selectedId === object.id}
              top={index * OBJECT_ROW_HEIGHT}
              onNavigate={onNavigate}
              {...rowProps(index)}
            />
          );
        })}
      </div>
      {!rows.length && <p className="px-2 py-4 text-xs text-muted-foreground">{empty}</p>}
    </div>
  );
};

/**
 * Another section or filter replaces the list. Assistive technology can press those controls without moving focus from a row,
 * which would then be lost, so it moves to the new list's row, or to the section's button when there is no such list. Another
 * document replaces the list too, but `useOpeningFocus` moves focus then.
 */
const useListReplacedFocus = (listKey: string, openDocument: PdfDocumentInfo | null) => {
  const paneRef = useRef<HTMLElement>(null);
  const focusedRef = useRef(false);
  const listedDocument = useRef(openDocument);

  useLayoutEffect(() => {
    if (listedDocument.current !== openDocument) {
      listedDocument.current = openDocument;
      focusedRef.current = false;
    }

    if (!focusedRef.current || (document.activeElement && document.activeElement !== document.body)) {
      return;
    }

    focusedRef.current = false;
    const target =
      paneRef.current?.querySelector<HTMLElement>('[data-object-list] [tabindex="0"]') ??
      paneRef.current?.querySelector<HTMLElement>('nav [aria-current]');

    target?.focus({ preventScroll: true });
  }, [listKey, openDocument]);

  return { focusedRef, paneRef };
};

/** Pages can be written directly in the page tree, so there can be more of them than page objects. */
const listCount = (section: Section, document: PdfDocumentInfo | null, shown: number, total: number) => {
  if (document?.locked) {
    return '—';
  }

  if (section === 'pages') {
    return (document?.pages.length ?? 0).toLocaleString('en-US');
  }

  return shown < total ? `${shown.toLocaleString('en-US')} of ${total.toLocaleString('en-US')}` : total.toLocaleString('en-US');
};

/** `type` is the one the list is filtered by, or null for every type. */
const ListHeading = ({ children, count, type }: { children: ReactNode; count: ReactNode; type: string | null }) => {
  return (
    <div
      className={cn(
        'flex flex-wrap justify-between gap-x-3 whitespace-nowrap',
        'mx-3.75 pt-3.25 pb-2.25',
        // A whole number of pixels, or the last row of the list below is cut off by half of one.
        'text-micro leading-3.5 font-medium tracking-[0.06em] text-muted-foreground',
        'border-t'
      )}
    >
      {children}
      <span className="flex min-w-0 flex-wrap">
        {type !== null && (
          <span className="flex min-w-0">
            <bdi className="truncate">{typeLabel(type)}</bdi>
            <span className="shrink-0 whitespace-pre"> · </span>
          </span>
        )}
        <span>{count}</span>
      </span>
    </div>
  );
};

const emptyListText = (locked: boolean | undefined, filtered: boolean) => {
  if (locked) {
    return 'Object inspection is locked.';
  }

  return filtered ? 'No resources match this filter.' : 'No objects in this section.';
};

interface ExplorerPaneProps {
  actionTotal: number | undefined;
  bookmarks: SessionBookmark<Selection>[];
  bookmarksSaved: boolean;
  document: PdfDocumentInfo | null;
  issues: PdfIssue[];
  issueSeverity: 'error' | 'warning' | undefined;
  objectMap: Map<string, PdfObjectRecord>;
  objectScroll: number;
  objects: PdfObjectRecord[];
  /** The type All objects lists, or null for every type. */
  objectType: string | null;
  pageTreeState: PageTreeState;
  resourceCategory: ResourceCategory;
  resourceFilter: string;
  /** Whether the resources are in order of size, which starts their list again. */
  largestFirst: boolean;
  resources: ResourceEntry[];
  revealedPage: RevealedPage | null;
  section: Section;
  selection: Selection;
  onChooseSection: (section: Section) => void;
  onNavigate: (id: string) => void;
  onNoteBookmark: (key: number, note: string) => void;
  onPageNavigate: (id: string, trail: ExplorationStep[]) => void;
  onPageTreeChange: (state: PageTreeState) => void;
  onRemoveBookmark: (key: number) => void;
  onScroll: (top: number) => void;
  /** `page` is the number of the page the bookmark is on, which can be the one already open. */
  onVisitBookmark: (saved: Selection, page: number | undefined) => void;
}

const NO_PAGES: string[] = [];

export const ExplorerPane = ({
  actionTotal,
  bookmarks,
  bookmarksSaved,
  document,
  issues,
  issueSeverity,
  largestFirst,
  objectMap,
  objectScroll,
  objects,
  objectType,
  pageTreeState,
  resourceCategory,
  resourceFilter,
  resources,
  revealedPage,
  section,
  selection,
  onChooseSection,
  onNavigate,
  onNoteBookmark,
  onPageNavigate,
  onPageTreeChange,
  onRemoveBookmark,
  onScroll,
  onVisitBookmark,
}: ExplorerPaneProps) => {
  const { filteredType, key, rows, total } = useSectionRows({
    objectMap,
    objectType,
    objects,
    resourceCategory,
    resourceFilter,
    resources,
    section,
  });
  const totals = sectionTotals(document, actionTotal, resources);
  const pages = document?.pages ?? NO_PAGES;
  const { focusedRef, paneRef } = useListReplacedFocus(key, document);
  // A saved label has only the object's number, so names from the file aren't kept in the browser's storage.
  const namedBookmarks = useMemo(() => {
    return bookmarks.map((bookmark) => {
      return { ...bookmark, ...bookmarkName(bookmark.selection, objectMap, pages) };
    });
  }, [bookmarks, objectMap, pages]);

  return (
    <aside ref={paneRef} className="flex h-full min-h-0 flex-col overflow-y-auto bg-sidebar" aria-label="Structure explorer">
      <PaneHeading>
        <ListTree size={15} />
        <span>Explorer</span>
        <Badge variant="outline" className="ml-auto rounded-[4px] px-1.25 py-0 text-caption leading-[calc(4/3)] text-muted-foreground">
          {document?.locked ? '—' : objects.length.toLocaleString('en-US')}
        </Badge>
      </PaneHeading>
      <nav className="flex flex-col gap-0.5 px-2.25 py-2 narrow:grid narrow:grid-cols-2" aria-label="Document sections">
        {SECTIONS.map((entry) => {
          return (
            <SectionButton
              key={entry[0]}
              active={section === entry[0]}
              entry={entry}
              issues={issues}
              issueSeverity={issueSeverity}
              total={totals[entry[0]]}
              onChoose={onChooseSection}
            />
          );
        })}
      </nav>
      <ListHeading count={listCount(section, document, rows.length, total)} type={filteredType}>
        {LIST_HEADINGS[section] ?? 'INDIRECT OBJECTS'}
      </ListHeading>
      {section === 'pages' && document ? (
        <PageTree
          document={document}
          focusedRef={focusedRef}
          objects={objectMap}
          revealed={revealedPage}
          selectedId={selection.id}
          selectedPage={pageNumberOf(selection.id, document.pages, selection.trail)}
          state={pageTreeState}
          onStateChange={onPageTreeChange}
          onNavigate={onPageNavigate}
        />
      ) : (
        <ObjectList
          key={`${key} ${largestFirst}`}
          empty={emptyListText(document?.locked, rows.length < total)}
          focusedRef={focusedRef}
          label={section === 'resources' ? 'Resource objects' : 'Indirect objects'}
          objects={objectMap}
          pages={pages}
          rows={rows}
          scrollTop={objectScroll}
          selectedId={selection.id}
          trail={selection.trail}
          onNavigate={onNavigate}
          onScroll={onScroll}
        />
      )}
      <SessionBookmarks
        bookmarks={namedBookmarks}
        saved={bookmarksSaved}
        onVisit={(saved) => {
          return onVisitBookmark(saved, pageNumberOf(saved.id, pages, saved.trail));
        }}
        onNote={onNoteBookmark}
        onRemove={onRemoveBookmark}
      />
    </aside>
  );
};
