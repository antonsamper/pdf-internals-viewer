import type { ComponentProps } from 'react';

import { Braces, ChevronRight, FileCode2, FileWarning, Files, FolderOpen, Layers, LayoutDashboard, ListTree, Zap } from 'lucide-react';
import { useEffectEvent, useLayoutEffect, useMemo, useRef } from 'react';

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
  selected,
  top,
  onNavigate,
}: {
  kind: string;
  object: PdfObjectRecord;
  selected: boolean;
  top: number;
  onNavigate: (id: string) => void;
}) => {
  return (
    <button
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
        ]
      )}
      style={{ height: OBJECT_ROW_HEIGHT, top }}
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

const ObjectList = ({
  empty,
  rows,
  scrollTop,
  selectedId,
  onNavigate,
  onScroll,
}: {
  empty: string;
  rows: ExplorerRow[];
  scrollTop: number;
  selectedId: string | null;
  onNavigate: (id: string) => void;
  onScroll: (top: number) => void;
}) => {
  const listStart = Math.max(0, Math.floor(scrollTop / OBJECT_ROW_HEIGHT) - 5);
  const listRef = useRef<HTMLDivElement>(null);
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
      className="min-h-60 flex-1 overflow-auto px-1.75"
      data-object-list
      onScroll={(event) => {
        return onScroll(event.currentTarget.scrollTop);
      }}
    >
      <div className="relative" style={{ height: rows.length * OBJECT_ROW_HEIGHT }}>
        {rows.slice(listStart, listStart + 45).map((row, index) => {
          const object = 'object' in row ? row.object : row;

          return (
            <ObjectRow
              // An image or form with associated files is listed as an attachment too.
              key={`${row.kind} ${object.id}`}
              kind={row.kind}
              object={object}
              selected={selectedId === object.id}
              top={(listStart + index) * OBJECT_ROW_HEIGHT}
              onNavigate={onNavigate}
            />
          );
        })}
      </div>
      {!rows.length && <p className="px-2 py-4 text-xs text-muted-foreground">{empty}</p>}
    </div>
  );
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

  return (
    <aside className="flex h-full min-h-0 flex-col overflow-y-auto bg-sidebar" aria-label="Structure explorer">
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
          // A new filter lists other rows, so the list starts again from the stored offset.
          key={section === 'resources' ? `${section} ${resourceCategory} ${resourceFilter}` : section}
          empty={emptyListText(document?.locked, filtered)}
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
