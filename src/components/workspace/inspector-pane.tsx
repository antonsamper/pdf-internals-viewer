import type { ComponentProps, CSSProperties, MouseEvent, ReactNode } from 'react';

import { BookmarkPlus, Braces, Image, LoaderCircle, Pin, X } from 'lucide-react';
import { lazy, Suspense, useMemo } from 'react';

import type { Pin as PinnedObject } from '@/components/object-comparison';
import type { PdfPreviewProps } from '@/components/pdf-preview';
import type { ActionFilter } from '@/lib/pdf/action-kinds';
import type { PdfActionReport } from '@/lib/pdf/document-actions';
import type { ReadDraws } from '@/lib/pdf/drawn-images';
import type { PdfIssue } from '@/lib/pdf/issues';
import type { ReferenceSource } from '@/lib/pdf/page-listing';
import type { LoadedPages, PreviewPage, PreviewReturn } from '@/lib/pdf/preview-page';
import type { ResourceCategory, ResourceEntry } from '@/lib/pdf/resource-catalog';
import type { ExtractStream, PdfDocumentInfo, PdfObjectRecord, StreamResult } from '@/lib/pdf/types';
import type { ScrollPosition } from '@/lib/scroll-restoration';
import type { ListExpansion } from '@/lib/use-list-expansion';

import { ActionsPanel } from '@/components/actions-panel';
import { LoadingMessage } from '@/components/inspector/loading-message';
import { Notice } from '@/components/inspector/notes';
import { PaneHeading } from '@/components/inspector/pane';
import { PanelBoundary } from '@/components/inspector/panel-boundary';
import { IssuesPanel } from '@/components/issues-panel';
import { ObjectComparison } from '@/components/object-comparison';
import { ResourceBrowser } from '@/components/resource-browser';
import { Button } from '@/components/ui/button';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable';
import { loadAppFile } from '@/lib/app-files';
import { mayMissObjects } from '@/lib/triage-view';
import { cn } from '@/lib/utils';

import type { Section } from './types';
import type { ResourceOrder } from './use-resource-filter';

import { focusInspectorTitle, scrollOpenedView } from './focus-targets';
import { usePressFocus } from './use-press-focus';

const PaneAction = ({ className, ...props }: ComponentProps<typeof Button>) => {
  return <Button variant="ghost" size="sm" className={cn('gap-1.25 text-caption font-medium touch:tap-area', className)} {...props} />;
};

const PdfPreview = lazy(() => {
  return loadAppFile(() => {
    return import('@/components/pdf-preview');
  }).then((module) => {
    return {
      default: module.PdfPreview,
    };
  });
});

export interface InspectorPaneProps {
  actionReport: PdfActionReport;
  busy: boolean;
  bytes: Uint8Array;
  document: PdfDocumentInfo | null;
  filename: string;
  hasRange: boolean;
  inspectorContent: ReactNode;
  issues: PdfIssue[];
  limits: {
    actionCoverageOpen: boolean;
    actionFilter: ActionFilter;
    actionLimit: number;
    issueCoverageOpen: boolean;
    issueDetailsOpen: ReadonlySet<string>;
    issueLimit: number;
    issueListLimits: ReadonlyMap<string, number>;
    resourceLimit: number;
    resourceLists: ListExpansion;
  };
  notice: string | null;
  objectMap: Map<string, PdfObjectRecord>;
  overview: ReactNode;
  pin: PinnedObject | null;
  preview: boolean;
  previewPage: PreviewPage;
  previewPassword: string | undefined;
  previewReturn: PreviewReturn;
  previewSearch: PdfPreviewProps['search'];
  resourceCategory: ResourceCategory;
  resourceEntries: ResourceEntry[];
  attachmentGaps: string[];
  downloadsTruncated: boolean;
  resourceFilter: string;
  resourceOrder: ResourceOrder;
  scrollPositionRef: ScrollPosition;
  section: Section;
  /** The view for Pages and All objects, whose lists are in the explorer. */
  sectionSummary: ReactNode;
  selected: PdfObjectRecord | undefined;
  /** The number the selected object was opened under, if it's a page. */
  selectedPage: number | undefined;
  extractImage: (id: string) => Promise<StreamResult>;
  extractStream: ExtractStream;
  pageOf: (id: string, source: ReferenceSource, path: string[]) => number | undefined;
  readDraws: ReadDraws;
  readStream: (id: string, mode: 'raw' | 'decoded') => Promise<StreamResult>;
  onBookmark: () => void;
  onBrowseResources: () => void;
  onCategoryChange: (category: ResourceCategory) => void;
  onDismissNotice: () => void;
  onFilterChange: (filter: string) => void;
  onActionCoverageOpenChange: (open: boolean) => void;
  onActionsViewChange: ComponentProps<typeof ActionsPanel>['onViewChange'];
  onIssueCoverageOpenChange: (open: boolean) => void;
  onIssueDetailsOpenChange: (id: string, open: boolean) => void;
  onIssueLimitChange: (limit: number) => void;
  onIssueListLimitChange: (id: string, limit: number) => void;
  onNavigate: (id: string, page?: number) => void;
  onOverview: (event: MouseEvent) => void;
  onPageChange: (page: number) => void;
  onPin: (pin: PinnedObject | null) => void;
  onPreviewChange: (preview: boolean) => void;
  /** Closes the preview, and opens what `previewReturn` leads to. */
  onPreviewLeave: () => void;
  onPreviewLoad: (loaded: LoadedPages) => void;
  /** Runs once the preview's code has loaded and its scroll area is on the page. */
  onPreviewShow: () => void;
  onResourceLimitChange: (limit: number) => void;
  onStructure: ComponentProps<typeof IssuesPanel>['onStructure'];
}

const paneTitle = ({ busy, preview, section, selected }: Pick<InspectorPaneProps, 'busy' | 'preview' | 'section' | 'selected'>) => {
  if (busy) {
    return 'Opening PDF';
  }

  if (preview) {
    return 'Page preview';
  }

  if (selected) {
    return 'Object inspector';
  }

  const titles: Partial<Record<Section, string>> = {
    actions: 'Actions',
    issues: 'Issues',
    objects: 'All objects',
    pages: 'Pages',
    resources: 'Resource browser',
    structure: 'File structure',
  };

  return titles[section] ?? 'Overview';
};

/** Pins the selected object to compare it with the next one, or unpins it. */
const PinAction = ({
  pin,
  selected,
  selectedPage,
  onPin,
}: Pick<InspectorPaneProps, 'pin' | 'selectedPage' | 'onPin'> & { selected: PdfObjectRecord }) => {
  const pinned = pin?.id === selected.id;

  return (
    <PaneAction
      variant={pinned ? 'secondary' : 'ghost'}
      onClick={() => {
        return onPin(pinned ? null : { id: selected.id, page: selectedPage });
      }}
      aria-pressed={pinned}
    >
      <Pin size={14} />
      {pinned ? 'Unpin' : 'Pin to compare'}
    </PaneAction>
  );
};

const RETURN_LABELS = {
  page: 'Inspect page',
  selection: 'Inspect',
  unmatched: 'Close preview',
};

const PreviewAction = ({
  busy,
  bytes,
  document,
  preview,
  previewReturn,
  onPreviewChange,
  onPreviewLeave,
}: Pick<InspectorPaneProps, 'busy' | 'bytes' | 'document' | 'preview' | 'previewReturn' | 'onPreviewChange' | 'onPreviewLeave'>) => {
  const page = previewReturn.kind === 'page' ? ` ${previewReturn.page}` : '';

  return (
    <PaneAction
      // Wide enough for the last page's number, so paging never moves the buttons or wraps the heading.
      className={cn(preview && 'min-w-[calc(var(--digits)*1ch+7.25rem)]')}
      style={{ '--digits': String(document?.pages.length ?? 0).length } as CSSProperties}
      variant={preview ? 'secondary' : 'ghost'}
      disabled={!bytes.length || busy}
      onClick={() => {
        if (preview) {
          onPreviewLeave();
        } else {
          onPreviewChange(true);
        }
      }}
    >
      {preview ? <Braces size={14} /> : <Image size={14} />}
      {preview ? `${RETURN_LABELS[previewReturn.kind]}${page}` : 'Preview'}
    </PaneAction>
  );
};

const PaneActions = (props: InspectorPaneProps) => {
  const { hasRange, section, selected, onBookmark, onBrowseResources } = props;

  return (
    <div
      className={cn(
        'flex items-center gap-1 narrow:flex-wrap touch:gap-y-4',
        // "Browse resources" fits on the same row of most phones without the icons.
        section === 'resources' && selected && 'narrow:max-w480:[&_svg]:hidden',
        // Without their icons, the buttons fit beside the page controls at 640px.
        props.preview && 'flex-wrap narrow:low:max-w760:[&_svg]:hidden'
      )}
    >
      {section === 'resources' && selected && (
        <PaneAction
          // The row has no room for it, and Inspect leads back to it. It stays while it has focus, which hiding it would drop.
          className={cn(props.preview && 'narrow:low:max-w760:not-focus:hidden')}
          onClick={onBrowseResources}
        >
          Browse resources
        </PaneAction>
      )}
      {(selected || hasRange) && (
        <PaneAction onClick={onBookmark}>
          <BookmarkPlus size={14} />
          Save place
        </PaneAction>
      )}
      {selected && <PinAction pin={props.pin} selected={selected} selectedPage={props.selectedPage} onPin={props.onPin} />}
      <PreviewAction {...props} />
    </div>
  );
};

const SelectedObjectView = ({
  inspectorContent,
  objectMap,
  pageOf,
  pin,
  selected,
  selectedPage,
  onNavigate,
  onPin,
}: InspectorPaneProps) => {
  const pinned = pin ? objectMap.get(pin.id) : undefined;
  const unpin = () => {
    return onPin(null);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden [&>section]:flex-1">
      {pinned ? (
        // As in the workspace layout, the library's own `touch-action` would stop pinch zoom here.
        <ResizablePanelGroup className="touch-auto!" orientation="vertical">
          <ResizablePanel className="touch-auto!" defaultSize="40%" minSize="20%">
            <PanelBoundary label="the comparison" resetKey={`${pinned.id} ${selected!.id}`} moveOn={{ label: 'Unpin', onClick: unpin }}>
              <ObjectComparison
                pinned={pinned}
                pinnedPage={pin?.page}
                current={selected!}
                currentPage={selectedPage}
                objects={objectMap}
                pageOf={pageOf}
                onUnpin={unpin}
                onNavigate={onNavigate}
              />
            </PanelBoundary>
          </ResizablePanel>
          <ResizableHandle
            withHandle
            className={cn(
              'shrink-0 cursor-row-resize border-y bg-muted',
              'hover:bg-accent focus-visible:bg-accent aria-[orientation=horizontal]:h-3 [&>div]:bg-muted-foreground'
            )}
            aria-label="Resize comparison and inspector"
            title="Drag to resize · use arrow keys when focused"
          />
          <ResizablePanel className="touch-auto!" defaultSize="60%" minSize="25%">
            {inspectorContent}
          </ResizablePanel>
        </ResizablePanelGroup>
      ) : (
        inspectorContent
      )}
    </div>
  );
};

const LoadingView = () => {
  return (
    <section
      className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-auto px-6 py-8 text-center"
      aria-label="Opening PDF"
    >
      <LoaderCircle size={32} className="mb-5 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" aria-hidden="true" />
      <h1 className="mb-2.5 text-heading font-medium">Opening PDF…</h1>
      <p className="max-w-[38ch] text-small leading-[1.8] text-muted-foreground">
        Reading objects and building the document structure. Larger documents can take a few seconds.
      </p>
    </section>
  );
};

const NO_PAGES: string[] = [];

const PreviewView = ({
  bytes,
  document,
  filename,
  previewPage,
  previewPassword,
  previewReturn,
  previewSearch,
  onPageChange,
  onPreviewLoad,
  onPreviewShow,
}: InspectorPaneProps) => {
  return (
    <Suspense fallback={<LoadingMessage>Loading EmbedPDF…</LoadingMessage>}>
      <PdfPreview
        bytes={bytes}
        fileName={filename}
        listedPages={document?.pages ?? NO_PAGES}
        password={previewPassword}
        page={previewPage}
        onLoad={onPreviewLoad}
        onPageChange={onPageChange}
        onShow={onPreviewShow}
        search={previewSearch}
        unmatchedPage={previewReturn.kind === 'unmatched' ? previewReturn.page : undefined}
      />
    </Suspense>
  );
};

/** The issues, actions or resources section, or null for a section without its own view. */
const SectionView = (props: InspectorPaneProps & { document: PdfDocumentInfo }) => {
  const { attachmentGaps, document, downloadsTruncated, filename, issues, limits, objectMap, section, scrollPositionRef } = props;
  // Overview shows its counts as minimums for the same reasons.
  const mayMiss = useMemo(() => {
    return mayMissObjects(document, objectMap);
  }, [document, objectMap]);

  if (section === 'issues') {
    return (
      <IssuesPanel
        key={filename}
        issues={issues}
        coverageOpen={limits.issueCoverageOpen}
        onCoverageOpenChange={props.onIssueCoverageOpenChange}
        detailsOpen={limits.issueDetailsOpen}
        onDetailsOpenChange={props.onIssueDetailsOpenChange}
        limit={limits.issueLimit}
        onLimitChange={props.onIssueLimitChange}
        listLimits={limits.issueListLimits}
        onListLimitChange={props.onIssueListLimitChange}
        scrollPositionRef={scrollPositionRef}
        locked={document.locked}
        recovered={document.recovered}
        onNavigate={props.onNavigate}
        onStructure={props.onStructure}
      />
    );
  }

  if (section === 'actions') {
    return (
      <ActionsPanel
        key={filename}
        locked={document.locked}
        recovered={document.recovered}
        report={props.actionReport}
        partial={mayMiss || Boolean(props.actionReport.partial)}
        coverageOpen={limits.actionCoverageOpen}
        onCoverageOpenChange={props.onActionCoverageOpenChange}
        filter={limits.actionFilter}
        limit={limits.actionLimit}
        onViewChange={props.onActionsViewChange}
        scrollPositionRef={scrollPositionRef}
        readStream={props.readStream}
        onNavigate={props.onNavigate}
      />
    );
  }

  if (section === 'resources') {
    return (
      <ResourceBrowser
        scrollPositionRef={scrollPositionRef}
        limit={limits.resourceLimit}
        listExpansion={limits.resourceLists}
        onLimitChange={props.onResourceLimitChange}
        document={document}
        objectMap={objectMap}
        extractStream={props.extractStream}
        extractImage={props.extractImage}
        readDraws={props.readDraws}
        resources={props.resourceEntries}
        attachmentGaps={attachmentGaps}
        incomplete={props.resourceCategory === 'Attachment' && (mayMiss || downloadsTruncated || attachmentGaps.length > 0)}
        downloadsTruncated={downloadsTruncated}
        category={props.resourceCategory}
        onCategoryChange={props.onCategoryChange}
        filter={props.resourceFilter}
        onFilterChange={props.onFilterChange}
        order={props.resourceOrder}
        onNavigate={props.onNavigate}
      />
    );
  }

  return null;
};

const SECTION_VIEWS = new Set<Section>(['issues', 'actions', 'resources']);

const InspectorBody = (props: InspectorPaneProps) => {
  const { busy, bytes, document, overview, preview, section, selected } = props;

  if (busy) {
    return <LoadingView />;
  }

  if (preview && bytes.length) {
    return <PreviewView {...props} />;
  }

  if (selected) {
    return <SelectedObjectView {...props} />;
  }

  if (document && props.sectionSummary) {
    return props.sectionSummary;
  }

  if (document && SECTION_VIEWS.has(section)) {
    return <SectionView {...props} document={document} />;
  }

  return overview;
};

const overviewShown = ({ busy, preview, section, selected }: InspectorPaneProps) => {
  return !busy && !preview && !selected && section === 'overview';
};

export const InspectorPane = (props: InspectorPaneProps) => {
  // Opening an object or section replaces the pressed control, or reuses it for another object. Changing tab keeps both. A repeated
  // page is one object under several numbers.
  const pressFocus = usePressFocus(`${props.section} ${props.selected?.id} ${props.selectedPage}`, focusInspectorTitle, scrollOpenedView);

  return (
    <main
      className={cn(
        'flex h-full min-h-0 flex-col overflow-hidden',
        // The heading and the preview's toolbar share the first row.
        'narrow:low:has-data-preview-toolbar:grid',
        'narrow:low:grid-cols-[minmax(0,1fr)_auto] narrow:low:grid-rows-[auto_auto_minmax(0,1fr)]'
      )}
      aria-label="Document inspection"
      aria-busy={props.busy}
      {...pressFocus}
    >
      <PaneHeading
        className={cn(
          'justify-between narrow:h-auto narrow:flex-wrap narrow:gap-1.5 narrow:py-1.5',
          props.preview && 'h-auto flex-wrap gap-y-1.5 py-1.5 narrow:low:pr-0'
        )}
      >
        {/* The title takes focus, not the pane: clicking text in a focusable pane would focus it and stop Page Down scrolling the view. */}
        <span className={cn('focus:outline-none', props.preview && 'narrow:low:sr-only')} data-inspector-title="" tabIndex={-1}>
          {paneTitle(props)}
        </span>
        <PaneActions {...props} />
      </PaneHeading>
      {props.notice && (
        <Notice role="status" className="col-span-full row-start-2">
          <span>{props.notice}</span>
          <button
            className="ml-auto bg-transparent"
            aria-label="Dismiss notice"
            onClick={() => {
              // Focus moves here, not when the notice clears, because a pointer click on a link clears it too and shouldn't move focus.
              focusInspectorTitle();
              props.onDismissNotice();
            }}
          >
            <X size={14} />
          </button>
        </Notice>
      )}
      <PanelBoundary
        label="this view"
        resetKey={[props.filename, props.busy, props.preview, props.selected?.id, props.section].join(' ')}
        moveOn={overviewShown(props) ? undefined : { label: 'Show overview', onClick: props.onOverview }}
      >
        <InspectorBody {...props} />
      </PanelBoundary>
    </main>
  );
};
