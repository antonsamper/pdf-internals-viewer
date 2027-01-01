import type { ComponentProps, ReactNode } from 'react';

import { useEffect, useRef } from 'react';

import type { Pin } from '@/components/object-comparison';
import type { PdfActionReport } from '@/lib/pdf/document-actions';
import type { TextSource } from '@/lib/pdf/page-text';
import type { ResourceCategory } from '@/lib/pdf/resource-catalog';
import type { PdfObjectRecord } from '@/lib/pdf/types';

import { pageNumberOf } from '@/lib/pdf/exploration-trail';

import type { Section } from './types';
import type { useBookmarks } from './use-bookmarks';
import type { useDocumentLoader } from './use-document-loader';
import type { useDocumentSearch } from './use-document-search';
import type { useExploration } from './use-exploration';
import type { useObjectType } from './use-object-type';
import type { usePreviewState } from './use-preview-state';
import type { useResourceIndex } from './use-resource-index';

import { focusInspectorTitle, scrollOpenedView } from './focus-targets';
import { InspectorPane } from './inspector-pane';
import { ObjectsSummary } from './objects-summary';
import { OverviewPane } from './overview-pane';
import { PagesSummary } from './pages-summary';
import { SelectedObjectPane } from './selected-object-pane';
import { usePressFocus } from './use-press-focus';
import { usePreviewReturn } from './use-preview-return';

export const WorkspaceInspector = ({
  actionReport,
  bookmarks,
  exploration,
  loader,
  narrow,
  notice,
  objectMap,
  objects,
  objectType,
  pin,
  preview,
  resourceCategory,
  resourceFilter,
  resources,
  search,
  textSource,
  onCategoryChange,
  onFilterChange,
  onFollowLink,
  onMobilePane,
  onNotice,
  onOpenFile,
  onPin,
  onRevealPage,
}: {
  actionReport: PdfActionReport;
  bookmarks: ReturnType<typeof useBookmarks>;
  exploration: ReturnType<typeof useExploration>;
  loader: ReturnType<typeof useDocumentLoader>;
  narrow: boolean;
  notice: string | null;
  objectMap: Map<string, PdfObjectRecord>;
  objects: PdfObjectRecord[];
  objectType: ReturnType<typeof useObjectType>;
  pin: Pin | null;
  preview: ReturnType<typeof usePreviewState>;
  resourceCategory: ResourceCategory;
  resourceFilter: string;
  resources: ReturnType<typeof useResourceIndex>;
  search: ReturnType<typeof useDocumentSearch>;
  textSource: TextSource | null;
  onCategoryChange: (category: ResourceCategory) => void;
  onFilterChange: (filter: string) => void;
  onFollowLink: ComponentProps<typeof SelectedObjectPane>['onFollowLink'];
  onMobilePane: (pane: string) => void;
  onNotice: (notice: string | null) => void;
  onOpenFile: () => void;
  onPin: (pin: Pin | null) => void;
  /** Scrolls the explorer's page list to a page that was opened by its number. */
  onRevealPage: (page: number) => void;
}) => {
  const { busy, bytes, document, filename } = loader;
  const { navigate, section, selected, selection, viewports } = exploration;
  const { attachmentGaps, downloadIndex, downloadsTruncated, resourceEntries } = resources;
  const { forgetLoaded, leadsTo, setLoaded } = usePreviewReturn({ document, objectMap, preview, selection });
  // The preview's code can still be loading when the click that opened it settles, so its scroll area takes focus once it shows.
  const scrollLoadedPreview = useRef(false);
  // The preview replaces the overview, and leaving a failed preview removes its button. The header's Preview button stays, so it keeps focus.
  const previewFocus = usePressFocus(String(preview.open), focusInspectorTitle, () => {
    scrollOpenedView();
    scrollLoadedPreview.current = preview.open;
  });

  useEffect(() => {
    // The preview can close before it loads. Opening it again with the header's button, which stays, moves no focus.
    if (!preview.open) {
      scrollLoadedPreview.current = false;
    }
  }, [preview.open]);

  const leavePreview = () => {
    if (leadsTo.kind !== 'page') {
      preview.setOpen(false);

      return;
    }

    const { listing, page } = leadsTo;

    if ('number' in listing) {
      navigate(listing.id, 'properties', 'pages', listing.number);
      onRevealPage(listing.number);
    } else {
      navigate(listing.id);
    }

    // The inspector can number the page differently, so this keeps the preview on the number it showed.
    preview.setPage(page);
  };

  const overview = (
    <OverviewPane
      actionReport={actionReport}
      attachmentGaps={attachmentGaps}
      bytes={bytes}
      document={document}
      downloadIndex={downloadIndex}
      downloadsTruncated={downloadsTruncated}
      emptyChecksOpen={viewports.emptyChecksOpen}
      filename={filename}
      inspectionError={loader.inspectionError}
      issues={loader.issues}
      narrow={narrow}
      objectMap={objectMap}
      objects={objects}
      resourceEntries={resourceEntries}
      scrollPositionRef={viewports.inspector}
      section={section}
      unlockError={loader.unlockError}
      unlocking={loader.unlocking}
      onCategoryChange={onCategoryChange}
      onChooseSection={exploration.chooseSection}
      onEmptyChecksOpenChange={(emptyChecksOpen) => {
        return exploration.updateViewports({ emptyChecksOpen });
      }}
      onFilterChange={onFilterChange}
      onFollowReference={exploration.followReference}
      onNavigate={navigate}
      onOpenFile={onOpenFile}
      onPreview={(event) => {
        previewFocus.onClick(event);
        preview.setOpen(true);
      }}
      onSelectRange={exploration.selectRange}
      onShowBytes={() => {
        exploration.selectRange({ end: Math.min(bytes.length, 1), start: 0 });
        onMobilePane('bytes');
      }}
      onUnlock={(password) => {
        void loader.unlock(password).then((unlocked) => {
          // A search of the locked file can have failed for want of the password, or missed what unlocking adds.
          if (unlocked) {
            search.forget();
          }
        });
      }}
    />
  );
  const summaries: Partial<Record<Section, ReactNode>> = {
    objects: (
      <ObjectsSummary
        limit={viewports.objectTypeLimit}
        locked={Boolean(document?.locked)}
        narrow={narrow}
        objects={objects}
        scrollPositionRef={viewports.inspector}
        type={objectType.type}
        onLimitChange={(objectTypeLimit) => {
          return exploration.updateViewports({ objectTypeLimit });
        }}
        onShowList={() => {
          return onMobilePane('explorer');
        }}
        onTypeChange={objectType.change}
      />
    ),
    pages: (
      <PagesSummary
        count={document?.pages.length ?? 0}
        locked={Boolean(document?.locked)}
        report={actionReport}
        scrollPositionRef={viewports.inspector}
        state={viewports.documentBookmarks}
        onOpenPage={(page) => {
          navigate(document!.pages[page - 1], 'properties', 'pages', page);
          onRevealPage(page);
        }}
        onViewportsChange={exploration.updateViewports}
      />
    ),
  };
  const objectInspector = selected ? (
    <SelectedObjectPane
      attachmentGaps={attachmentGaps}
      downloadIndex={downloadIndex}
      downloadsTruncated={downloadsTruncated}
      listExpansion={viewports.inspectorLists}
      objectMap={objectMap}
      pages={document?.pages}
      repeatedKids={document?.repeatedKids}
      scrollPositionRef={viewports.inspector}
      selected={selected}
      tab={selection.tab}
      textSource={textSource}
      title={exploration.title}
      trail={selection.trail}
      extractImage={loader.extractImage}
      extractStream={loader.extractStream}
      readStream={loader.readStream}
      onFollowLink={onFollowLink}
      onFollowReference={exploration.followReference}
      onNavigate={navigate}
      onTabChange={(tab) => {
        return navigate(selected.id, tab);
      }}
    />
  ) : null;

  return (
    <InspectorPane
      actionReport={actionReport}
      attachmentGaps={attachmentGaps}
      busy={busy}
      downloadsTruncated={downloadsTruncated}
      bytes={bytes}
      document={document}
      filename={filename}
      hasRange={Boolean(selection.range)}
      inspectorContent={objectInspector}
      issues={loader.issues}
      limits={viewports}
      notice={notice}
      objectMap={objectMap}
      overview={overview}
      pin={pin}
      preview={preview.open}
      previewPage={preview.page}
      previewPassword={loader.previewPassword}
      previewReturn={leadsTo}
      previewSearch={search.previewSearch}
      resourceCategory={resourceCategory}
      resourceEntries={resourceEntries}
      resourceFilter={resourceFilter}
      resourceOrder={resources.order}
      scrollPositionRef={viewports.inspector}
      section={section}
      sectionSummary={summaries[section]}
      selected={selected}
      selectedPage={pageNumberOf(selection.id, document?.pages ?? [], selection.trail)}
      extractImage={loader.extractImage}
      extractStream={loader.extractStream}
      pageOf={exploration.pageOf}
      readStream={loader.readStream}
      onBookmark={() => {
        return bookmarks.add(selection, document?.pages ?? []);
      }}
      onBrowseResources={() => {
        return navigate(null, 'properties', 'resources');
      }}
      onCategoryChange={onCategoryChange}
      onDismissNotice={() => {
        return onNotice(null);
      }}
      onFilterChange={onFilterChange}
      onActionCoverageOpenChange={(actionCoverageOpen) => {
        return exploration.updateViewports({ actionCoverageOpen });
      }}
      onActionLimitChange={(actionLimit) => {
        return exploration.updateViewports({ actionLimit });
      }}
      onIssueCoverageOpenChange={(issueCoverageOpen) => {
        return exploration.updateViewports({ issueCoverageOpen });
      }}
      onIssueDetailsOpenChange={(id, open) => {
        const issueDetailsOpen = new Set(exploration.viewports.issueDetailsOpen);

        if (open) {
          issueDetailsOpen.add(id);
        } else {
          issueDetailsOpen.delete(id);
        }

        return exploration.updateViewports({ issueDetailsOpen });
      }}
      onIssueLimitChange={(issueLimit) => {
        return exploration.updateViewports({ issueLimit });
      }}
      onIssueListLimitChange={(id, limit) => {
        return exploration.updateViewports({ issueListLimits: new Map(exploration.viewports.issueListLimits).set(id, limit) });
      }}
      onNavigate={(id, page) => {
        return navigate(id, undefined, undefined, page);
      }}
      onOverview={(event) => {
        previewFocus.onClick(event);
        preview.setOpen(false);
        navigate(null, 'properties', 'overview');
      }}
      onPageChange={preview.goTo}
      onPin={onPin}
      onPreviewChange={preview.setOpen}
      onPreviewLeave={leavePreview}
      onPreviewLoad={setLoaded}
      onPreviewShow={() => {
        // Another file's pages, or this one's from before it reopened.
        forgetLoaded();
        if (scrollLoadedPreview.current) {
          scrollOpenedView();
        }
      }}
      onResourceLimitChange={(resourceLimit) => {
        return exploration.updateViewports({ resourceLimit });
      }}
      onStructure={() => {
        return exploration.chooseSection('structure');
      }}
    />
  );
};
