import { CSPProvider } from '@base-ui/react/csp-provider';
import { useMemo, useRef, useState } from 'react';

import type { Pin } from '@/components/object-comparison';
import type { RevealedPage } from '@/components/page-tree';
import type { Selection } from '@/components/workspace/types';
import type { SitePath } from '@/lib/site-content';

import { HomePage } from '@/components/home/home-page';
import { PanelBoundary } from '@/components/inspector/panel-boundary';
import { TooltipProvider } from '@/components/ui/tooltip';
import { BytePane } from '@/components/workspace/byte-pane';
import { DropOverlay } from '@/components/workspace/drop-overlay';
import { ErrorBanner } from '@/components/workspace/error-banner';
import { ExplorerPane } from '@/components/workspace/explorer-pane';
import { FileInput } from '@/components/workspace/file-input';
import { OpeningAnnouncer } from '@/components/workspace/opening-announcer';
import { SearchResultsPanel } from '@/components/workspace/search-results-panel';
import { emptyPageTree } from '@/components/workspace/types';
import { useArrival } from '@/components/workspace/use-arrival';
import { useBookmarks } from '@/components/workspace/use-bookmarks';
import { useDocumentLoader } from '@/components/workspace/use-document-loader';
import { useDocumentSearch } from '@/components/workspace/use-document-search';
import { useExploration } from '@/components/workspace/use-exploration';
import { useFileDrop } from '@/components/workspace/use-file-drop';
import { useMobilePane } from '@/components/workspace/use-mobile-pane';
import { useObjectType } from '@/components/workspace/use-object-type';
import { useOpeningFocus } from '@/components/workspace/use-opening-focus';
import { usePreviewState } from '@/components/workspace/use-preview-state';
import { useResourceFilter } from '@/components/workspace/use-resource-filter';
import { useResourceIndex } from '@/components/workspace/use-resource-index';
import { useSourceReveal } from '@/components/workspace/use-source-reveal';
import { useInitialSample, useWorkspaceShortcuts } from '@/components/workspace/use-workspace-shortcuts';
import { WorkspaceContent, WorkspaceFooter } from '@/components/workspace/workspace-content';
import { WorkspaceHeader } from '@/components/workspace/workspace-header';
import { WorkspaceInspector } from '@/components/workspace/workspace-inspector';
import { WorkspaceLayout } from '@/components/workspace/workspace-layout';
import { WorkspaceToolbar } from '@/components/workspace/workspace-toolbar';
import { sitePage } from '@/lib/site-content';
import { replaceSampleParam, useSiteRoute } from '@/lib/site-route';
import { DownloadNoticesContext } from '@/lib/use-download-notices';

const NO_ACTIONS = { actions: [], bookmarks: [], notes: [], total: 0 };

const App = ({ initialPath = '/' }: { initialPath?: SitePath }) => {
  const [session, setSession] = useState({ id: 0, path: initialPath });

  return (
    <PdfWorkspace
      key={session.id}
      initialPath={session.path}
      // The other public pages are static and ignore `?sample=`, so About does too.
      openInitialSample={session.id === 0 && initialPath === '/'}
      onSessionEnd={() => {
        return setSession((current) => {
          return {
            id: current.id + 1,
            path: sitePage(window.location.pathname)?.path ?? '/',
          };
        });
      }}
    />
  );
};

const PdfWorkspace = ({
  initialPath,
  openInitialSample: shouldOpenInitialSample,
  onSessionEnd,
}: {
  initialPath: SitePath;
  openInitialSample: boolean;
  onSessionEnd: () => void;
}) => {
  const { path, about, goHome, followLink } = useSiteRoute(initialPath);
  const input = useRef<HTMLInputElement>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const preview = usePreviewState();
  const [pageTreeState, setPageTreeState] = useState(emptyPageTree);
  const [revealedPage, setRevealedPage] = useState<RevealedPage | null>(null);
  const [objectScroll, setObjectScroll] = useState(0);
  const [pin, setPin] = useState<Pin | null>(null);
  const resourceFilter = useResourceFilter(() => {
    setObjectScroll(0);
  });
  const objectType = useObjectType(() => {
    setObjectScroll(0);
  });
  const { mobilePane, narrow, setMobilePane } = useMobilePane();
  const reveal = useSourceReveal();
  const bookmarks = useBookmarks();
  const loader = useDocumentLoader({
    closeAll: () => {
      return closeAll();
    },
    goHome,
    loadBookmarks: bookmarks.load,
    path,
    setNotice,
  });
  const { busy, bytes, checking, document, filename } = loader;
  const opening = busy || checking;
  const openLocal = (file: File) => {
    return void loader.open(file);
  };

  const drop = useFileDrop(openLocal);
  const objects = useMemo(() => {
    return document?.objects ?? [];
  }, [document]);
  const objectMap = useMemo(() => {
    return new Map(
      objects.map((object) => {
        return [object.id, object];
      })
    );
  }, [objects]);
  // The parser worker builds the report, and leaves it empty for a locked document.
  const actionReport = useMemo(() => {
    return document?.indexes?.actions ?? NO_ACTIONS;
  }, [document]);
  const onArrive = useArrival({ document, objectMap, preview, reveal, setNotice, setObjectScroll, setRevealedPage });
  const resources = useResourceIndex(document, objectMap, resourceFilter.order);
  const exploration = useExploration({
    attachments: resources.attachments,
    document,
    objectMap,
    objects,
    onArrive,
    setMobilePane,
    setNotice,
  });
  const { navigate, section, selection, viewports } = exploration;
  const search = useDocumentSearch({
    bytes,
    document,
    navigate,
    objectMap,
    objectStep: exploration.objectStep,
    objects,
    previewPassword: loader.previewPassword,
    readStream: loader.readStream,
    reveal,
    selectRange: exploration.selectRange,
    setMobilePane,
    setPreview: preview.setOpen,
    setPreviewPage: preview.setPage,
    visit: exploration.visit,
  });
  const closeAll = () => {
    loader.closeDocument();
    search.reset();
    reveal.clear();
    exploration.reset();
    bookmarks.reset();
    setNotice(null);
    preview.reset();
    setObjectScroll(0);
    setPageTreeState(emptyPageTree());
    setRevealedPage(null);
    setPin(null);
    resourceFilter.reset();
    objectType.reset();
  };

  const endSession = () => {
    closeAll();
    replaceSampleParam();
    // Unmount the document owner so React's previous render, memoised graphs
    // and event-handler closures cannot retain a closed PDF until another update.
    onSessionEnd();
  };

  const openFile = () => {
    return input.current?.click();
  };

  const hasWorkspace = bytes.length > 0 || busy;
  // The toolbar shows the error itself. The home page and public pages have no toolbar, so they get a banner.
  const toolbarShown = hasWorkspace && path === '/';

  useOpeningFocus({ busy, checking, error: loader.error, hasWorkspace, unlocking: loader.unlocking });

  useWorkspaceShortcuts(openFile, search.inputRef, search.setOpen);

  useInitialSample(shouldOpenInitialSample, (file) => {
    return void loader.sample(file);
  });

  const showOverview = {
    label: 'Show overview',
    onClick: () => {
      preview.setOpen(false);
      navigate(null, 'properties', 'overview');
    },
  };
  const explorer = (
    <PanelBoundary label="the explorer" resetKey={`${filename} ${section}`} moveOn={showOverview}>
      <ExplorerPane
        actionTotal={document && !document.locked ? actionReport.total : undefined}
        bookmarks={bookmarks.bookmarks}
        bookmarksSaved={bookmarks.saved}
        document={document}
        issues={loader.issues}
        issueSeverity={loader.issueSeverity}
        objectMap={objectMap}
        objectScroll={objectScroll}
        objects={objects}
        objectType={objectType.type}
        pageTreeState={pageTreeState}
        resourceCategory={resourceFilter.category}
        resourceFilter={resourceFilter.text}
        largestFirst={resourceFilter.order.largestFirst}
        resources={resources.resourceEntries}
        revealedPage={revealedPage}
        section={section}
        selection={selection}
        onChooseSection={exploration.chooseSection}
        onNavigate={(id) => {
          return navigate(id);
        }}
        onNoteBookmark={bookmarks.setNote}
        onPageNavigate={(id, trail) => {
          exploration.visit({ id, section: 'pages', tab: 'properties', trail });
          setMobilePane('inspector');
        }}
        onPageTreeChange={setPageTreeState}
        onRemoveBookmark={bookmarks.remove}
        onScroll={setObjectScroll}
        onVisitBookmark={(saved: Selection, page) => {
          exploration.visit(saved);
          setRevealedPage(page ? { page } : null);
          setMobilePane(saved.range ? 'bytes' : 'inspector');
        }}
      />
    </PanelBoundary>
  );
  const { byteReveal, textSource } = reveal;
  const byteView = (
    <BytePane
      activeResult={search.activeResult}
      bytes={bytes}
      objectId={selection.id}
      range={exploration.selectedRange}
      rangeObject={exploration.rangeObject}
      revealKey={byteReveal}
      scrollPositionRef={viewports.bytes}
      textSource={textSource}
      onByteSelect={exploration.selectByte}
    />
  );
  const inspector = (
    <PanelBoundary label="the inspector" resetKey={`${filename} ${section} ${selection.id}`} moveOn={showOverview}>
      <DownloadNoticesContext value={viewports.downloadNotices}>
        <WorkspaceInspector
          actionReport={actionReport}
          bookmarks={bookmarks}
          exploration={exploration}
          loader={loader}
          narrow={narrow}
          notice={notice}
          objectMap={objectMap}
          objects={objects}
          objectType={objectType}
          pin={pin}
          preview={preview}
          resourceCategory={resourceFilter.category}
          resourceFilter={resourceFilter.text}
          resources={resources}
          search={search}
          textSource={textSource}
          onCategoryChange={resourceFilter.changeCategory}
          onFilterChange={resourceFilter.changeText}
          onFollowLink={followLink}
          onMobilePane={setMobilePane}
          onNotice={setNotice}
          onOpenFile={openFile}
          onPin={setPin}
          onRevealPage={(page) => {
            setRevealedPage({ page });
          }}
        />
      </DownloadNoticesContext>
    </PanelBoundary>
  );

  return (
    // Base UI's inline <style> tags would break the style-src policy in public/_headers.
    <CSPProvider disableStyleElements>
      <TooltipProvider delay={250}>
        <div className="flex h-dvh flex-col overflow-hidden bg-background text-foreground" data-app-shell="" {...drop.handlers}>
          <FileInput ref={input} onFile={openLocal} />
          <OpeningAnnouncer busy={opening} error={loader.error} issues={loader.issues} opening={loader.opening} />
          <WorkspaceHeader
            busy={busy}
            byteCount={bytes.length}
            filename={filename}
            narrow={narrow}
            path={path}
            onClose={endSession}
            onFollowLink={followLink}
            onHome={() => {
              if (document) {
                navigate(null, 'properties', 'overview');
              }
            }}
            onOpenFile={openFile}
          />
          {loader.error && !toolbarShown && <ErrorBanner message={loader.error} onDismiss={loader.dismissError} />}
          <WorkspaceContent
            about={about}
            empty={
              <HomePage
                onFollowLink={followLink}
                onOpenFile={openFile}
                onSample={(file) => {
                  return void loader.sample(file);
                }}
              />
            }
            path={path}
            showWorkspace={hasWorkspace}
            workspace={
              <>
                <WorkspaceToolbar
                  busy={busy}
                  canGoBack={exploration.canGoBack}
                  canGoForward={exploration.canGoForward}
                  error={loader.error}
                  opening={opening}
                  search={search}
                  section={section}
                  trail={exploration.trail}
                  onCancelOpening={checking ? loader.cancelCheck : endSession}
                  onDismissError={loader.dismissError}
                  onSelectStep={exploration.selectTrailStep}
                  onTravel={exploration.travel}
                />
                <SearchResultsPanel search={search} textSource={textSource} />
                <WorkspaceLayout
                  bytes={byteView}
                  explorer={explorer}
                  inspector={inspector}
                  mobilePane={mobilePane}
                  narrow={narrow}
                  onMobilePane={setMobilePane}
                />
              </>
            }
            onFollowLink={followLink}
          />
          <WorkspaceFooter
            busy={busy}
            byteCount={bytes.length}
            document={document}
            objectCount={objects.length}
            path={path}
            onFollowLink={followLink}
          />
          {drop.dragging && <DropOverlay />}
        </div>
      </TooltipProvider>
    </CSPProvider>
  );
};

export default App;
