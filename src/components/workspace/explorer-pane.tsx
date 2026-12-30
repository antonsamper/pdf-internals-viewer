import type { ComponentProps, FocusEvent, KeyboardEvent, Ref, RefObject } from 'react';

import { Braces, ChevronRight, FileCode2, FileWarning, Files, FolderOpen, Layers, LayoutDashboard, ListTree, Zap } from 'lucide-react';
import { useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { PageTreeState } from '@/components/page-tree';
import type { SessionBookmark } from '@/components/session-bookmarks';
import type { ExplorationStep } from '@/lib/pdf/exploration-trail';
import type { PdfIssue } from '@/lib/pdf/issues';
import type { ResourceCategory, ResourceEntry } from '@/lib/pdf/resource-catalog';
import type { PdfDocumentInfo, PdfObjectRecord } from '@/lib/pdf/types';

import { PaneHeading } from '@/components/inspector/pane';
import { SEVERITY_TONE } from '@/components/inspector/severity-tone';
import { PageTree } from '@/components/page-tree';
import { SessionBookmarks } from '@/components/session-bookmarks';
import { Badge } from '@/components/ui/badge';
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

/** The rows listed under the section buttons: the pages, the resources the filter leaves or every object. */
const sectionRows = (
  section: Section,
  document: PdfDocumentInfo | null,
  objectMap: Map<string, PdfObjectRecord>,
  resources: ResourceEntry[],
  objects: PdfObjectRecord[]
): ExplorerRow[] => {
  if (section === 'pages') {
    return (document?.pages ?? [])
      .map((id) => {
        return objectMap.get(id);
      })
      .filter((object): object is PdfObjectRecord => {
        return !!object;
      });
  }

  return section === 'resources' ? resources : objects;
};

const sectionTotals = (
  document: PdfDocumentInfo | null,
  actionTotal: number | undefined,
  resources: ResourceEntry[]
): Partial<Record<Section, number>> => {
  return {
    actions: actionTotal,
    pages: document?.pages.length,
    // A locked document has no objects to find resources in, so its count isn't known.
    resources: document && !document.locked ? resources.length : undefined,
  };
};

const IssueCount = ({ issues, severity }: { issues: PdfIssue[]; severity: 'error' | 'warning' | undefined }) => {
  return (
    <SectionCount
      className={cn(severity && ['rounded-[4px] bg-(--issue-soft) px-1.5 py-0.5 font-[650] text-(--issue-ink)', SEVERITY_TONE[severity]])}
    >
      {
        issues.filter((issue) => {
          return issue.severity !== 'info';
        }).length
      }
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
        'flex items-center gap-2.25 px-2.5 py-2',
        'rounded-[5px] bg-transparent text-left text-detail text-muted-foreground',
        'hover:bg-accent hover:text-foreground',
        active && 'bg-accent font-medium text-accent-foreground shadow-[inset_3px_0_var(--brand-purple)]'
      )}
      aria-current={active ? 'true' : undefined}
      onClick={() => {
        return onChoose(key);
      }}
    >
      <Icon size={15} className={cn(key === 'issues' && issueSeverity && ['text-(--issue-ink)', SEVERITY_TONE[issueSeverity]])} />
      <span>{label}</span>
      {key === 'issues' && <IssueCount issues={issues} severity={issueSeverity} />}
      {COUNTED_SECTIONS.has(key) && <SectionCount>{total ?? '—'}</SectionCount>}
    </button>
  );
};

const ObjectRow = ({
  kind,
  object,
  ref,
  selected,
  tabStop,
  top,
  onFocus,
  onNavigate,
}: {
  kind: string;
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
      <span className="flex min-w-0 flex-1 items-baseline gap-2.5">
        <code className="min-w-8 text-foreground">{object.id}</code>
        <span className="overflow-hidden text-caption text-ellipsis whitespace-nowrap">{kind}</span>
      </span>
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
  rows: ExplorerRow[];
  scrollTop: number;
  selectedId: string | null;
  onNavigate: (id: string) => void;
  onScroll: (top: number) => void;
}

const ObjectList = ({ empty, focusedRef, label, rows, scrollTop, selectedId, onNavigate, onScroll }: ObjectListProps) => {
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
      className="min-h-60 flex-1 overflow-auto px-1.75 outline-none"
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
              kind={row.kind}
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
const listCount = (section: Section, document: PdfDocumentInfo | null, rows: ExplorerRow[]) => {
  return section === 'pages' ? (document?.pages.length ?? 0) : rows.length;
};

const emptyListText = (locked: boolean | undefined, filtered: boolean) => {
  if (locked) {
    return 'Object inspection is locked.';
  }

  return filtered ? 'No resources match this filter.' : 'No objects in this section.';
};

export const ExplorerPane = ({
  actionTotal,
  bookmarks,
  bookmarksSaved,
  document,
  issues,
  issueSeverity,
  objectMap,
  objectScroll,
  objects,
  pageTreeState,
  resourceCategory,
  resourceFilter,
  resources,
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
}: {
  actionTotal: number | undefined;
  bookmarks: SessionBookmark<Selection>[];
  bookmarksSaved: boolean;
  document: PdfDocumentInfo | null;
  issues: PdfIssue[];
  issueSeverity: 'error' | 'warning' | undefined;
  objectMap: Map<string, PdfObjectRecord>;
  objectScroll: number;
  objects: PdfObjectRecord[];
  pageTreeState: PageTreeState;
  resourceCategory: ResourceCategory;
  resourceFilter: string;
  resources: ResourceEntry[];
  section: Section;
  selection: Selection;
  onChooseSection: (section: Section) => void;
  onNavigate: (id: string) => void;
  onNoteBookmark: (key: number, note: string) => void;
  onPageNavigate: (id: string, trail: ExplorationStep[]) => void;
  onPageTreeChange: (state: PageTreeState) => void;
  onRemoveBookmark: (key: number) => void;
  onScroll: (top: number) => void;
  onVisitBookmark: (saved: Selection) => void;
}) => {
  const matching = useMemo(() => {
    return matchingResources(resources, objectMap, resourceCategory, resourceFilter);
  }, [resources, objectMap, resourceCategory, resourceFilter]);
  const rows = sectionRows(section, document, objectMap, matching, objects);
  const totals = sectionTotals(document, actionTotal, resources);
  const filtered = section === 'resources' && matching.length < resources.length;
  // A new filter lists other rows, so the list starts again from the stored offset.
  const listKey = section === 'resources' ? `${section} ${resourceCategory} ${resourceFilter}` : section;
  const { focusedRef, paneRef } = useListReplacedFocus(listKey, document);

  return (
    <aside ref={paneRef} className="flex h-full min-h-0 flex-col overflow-y-auto bg-sidebar" aria-label="Structure explorer">
      <PaneHeading>
        <ListTree size={15} />
        <span>Explorer</span>
        <Badge variant="outline" className="ml-auto rounded-[4px] px-1.25 py-0 text-caption leading-[calc(4/3)] text-muted-foreground">
          {objects.length}
        </Badge>
      </PaneHeading>
      <nav className="flex flex-col gap-0.5 px-2.25 py-3.25" aria-label="Document sections">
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
      <div
        className={cn(
          'flex justify-between',
          'mx-3.75 pt-3.25 pb-2.25',
          'text-micro font-medium tracking-[0.06em] text-muted-foreground',
          'border-t'
        )}
      >
        {LIST_HEADINGS[section] ?? 'INDIRECT OBJECTS'}
        <span>{filtered ? `${rows.length} of ${resources.length}` : listCount(section, document, rows)}</span>
      </div>
      {section === 'pages' && document ? (
        <PageTree
          document={document}
          objects={objectMap}
          selectedId={selection.id}
          selectedPage={pageNumberOf(selection.id, document.pages, selection.trail)}
          state={pageTreeState}
          onStateChange={onPageTreeChange}
          onNavigate={onPageNavigate}
        />
      ) : (
        <ObjectList
          key={listKey}
          empty={emptyListText(document?.locked, filtered)}
          focusedRef={focusedRef}
          label={section === 'resources' ? 'Resource objects' : 'Indirect objects'}
          rows={rows}
          scrollTop={objectScroll}
          selectedId={selection.id}
          onNavigate={onNavigate}
          onScroll={onScroll}
        />
      )}
      <SessionBookmarks
        bookmarks={bookmarks}
        saved={bookmarksSaved}
        onVisit={onVisitBookmark}
        onNote={onNoteBookmark}
        onRemove={onRemoveBookmark}
      />
    </aside>
  );
};
