import type { PageRenderTransform, SearchMatch } from '@embedpdf/engine';
import type { Dispatch, ReactNode, RefObject, SetStateAction } from 'react';

import { localEngine } from '@embedpdf/engine';
import { ChevronLeft, ChevronRight, FileWarning, Info, LoaderCircle, ZoomIn, ZoomOut } from 'lucide-react';
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { Preview, PreviewPages } from '@/lib/pdf/preview-engine';
import type { LoadedPages, PreviewPage } from '@/lib/pdf/preview-page';
import type { PreviewRenderPlan } from '@/lib/pdf/preview-render';

import { PaneScrollArea, ScrollFocusRing } from '@/components/inspector/pane';
import { PreviewPageField } from '@/components/preview-page-field';
import { Button } from '@/components/ui/button';
import { isEngineStartFailure, reloadAdvice } from '@/lib/app-files';
import { plural } from '@/lib/pdf/plural';
import { PREVIEW_DRAW_TIMEOUT_MS, startPreview } from '@/lib/pdf/preview-engine';
import { loadedPages, pageNotLoadedMessage, previewPosition, shownPage } from '@/lib/pdf/preview-page';
import { MAX_PREVIEW_ZOOM, MIN_PREVIEW_ZOOM, previewRenderPlan, previewWidth } from '@/lib/pdf/preview-render';
import { unloadablePage, unloadablePreviewMessage } from '@/lib/pdf/unloadable-page';
import { unopenedPreviewMessage } from '@/lib/pdf/unopened-document';
import { cn } from '@/lib/utils';

/** The engine's refusal of a render over `maxOutputPixels`, made before it allocates the bitmap. */
const isBudgetRefusal = (error: unknown) => {
  return error instanceof Error && (error as { code?: unknown }).code === 'InvalidArg' && /pixel budget/.test(error.message);
};

/**
 * A page whose size the plan can't work out, such as one with no area, is left to the engine at the zoom's width. The engine
 * still refuses a render over the budget.
 */
const renderPlan = (page: PreviewPages[number], zoom: number): PreviewRenderPlan => {
  try {
    return previewRenderPlan(page, page.rotation, zoom);
  } catch {
    return { kind: 'full', width: previewWidth(zoom) };
  }
};

const errorMessage = (error: unknown): string => {
  return error instanceof Error ? error.message : 'The PDF rendering engine could not open this document.';
};

/** Why the document didn't open, in plain terms when that is known, with the engine's own message kept as technical detail. */
const openFailure = (error: unknown) => {
  const pageNumber = unloadablePage(error);

  const plain = pageNumber === undefined ? unopenedPreviewMessage(error) : unloadablePreviewMessage(pageNumber);

  return { error: plain ?? errorMessage(error), technical: plain ? errorMessage(error) : null };
};

/** The opened document, if it belongs to these bytes. A new file shows as opening until its own document arrives. */
const currentDocument = (openedPreview: OpenedPreview | null, bytes: Uint8Array) => {
  if (openedPreview?.bytes !== bytes) {
    return { engineFailed: false, error: null, nextObjectNumber: null, opening: true, pages: EMPTY_PAGES, preview: null, technical: null };
  }

  const { engineFailed, error, nextObjectNumber, pages, preview, technical } = openedPreview;

  return { engineFailed, error, nextObjectNumber, opening: false, pages, preview, technical };
};

/** The rendered image, if it is for the current document, page and zoom. */
const currentRender = (renderedPreview: RenderedPreview | null, request: object) => {
  const rendered = renderedPreview?.request === request ? renderedPreview : null;

  return {
    error: rendered?.error ?? null,
    imageUrl: rendered?.url ?? null,
    refusal: rendered?.problem ?? null,
    rendered,
    transform: rendered?.transform,
  };
};

const PreviewToolbar = ({
  opening,
  pageCount,
  position,
  zoom,
  onNavigate,
  onZoom,
}: {
  opening: boolean;
  pageCount: number;
  position: ReturnType<typeof previewPosition>;
  zoom: number;
  onNavigate: (page: number) => void;
  onZoom: Dispatch<SetStateAction<number>>;
}) => {
  return (
    <div
      className="col-start-2 row-start-1 flex min-h-11 flex-wrap items-center justify-between gap-2 border-b px-3 py-2"
      data-preview-toolbar=""
    >
      <div className="flex items-center gap-1">
        <Button
          aria-label="Previous preview page"
          variant="ghost"
          size="icon-sm"
          disabled={opening || position.previous < 1}
          onClick={() => {
            return onNavigate(position.previous);
          }}
        >
          <ChevronLeft className="size-4" />
        </Button>
        <PreviewPageField count={pageCount} current={position.current} onNavigate={onNavigate} />
        <Button
          aria-label="Next preview page"
          variant="ghost"
          size="icon-sm"
          disabled={opening || position.next > pageCount}
          onClick={() => {
            return onNavigate(position.next);
          }}
        >
          <ChevronRight className="size-4" />
        </Button>
      </div>
      <div className="flex items-center gap-1">
        <Button
          aria-label="Zoom out preview"
          variant="ghost"
          size="icon-sm"
          disabled={opening || zoom <= MIN_PREVIEW_ZOOM}
          onClick={() => {
            return onZoom((value) => {
              return Math.max(MIN_PREVIEW_ZOOM, value - 0.25);
            });
          }}
        >
          <ZoomOut className="size-4" />
        </Button>
        <span className="min-w-10 text-center text-xs tabular-nums">{Math.round(zoom * 100)}%</span>
        <Button
          aria-label="Zoom in preview"
          variant="ghost"
          size="icon-sm"
          disabled={opening || zoom >= MAX_PREVIEW_ZOOM}
          onClick={() => {
            return onZoom((value) => {
              return Math.min(MAX_PREVIEW_ZOOM, value + 0.25);
            });
          }}
        >
          <ZoomIn className="size-4" />
        </Button>
      </div>
    </div>
  );
};

const TechnicalDetails = ({ children }: { children: string }) => {
  return (
    <details className="w-full text-xs text-muted-foreground">
      <summary className="cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-3 focus-visible:outline-ring">
        Technical details
      </summary>
      <pre className="mt-2.5 rounded-[5px] bg-muted p-3 text-left [overflow-wrap:anywhere] whitespace-pre-wrap">{children}</pre>
    </details>
  );
};

const PreviewError = ({ error, technical }: { error: string; technical: string | null }) => {
  return (
    <div role="alert" className="mx-auto flex max-w-sm flex-col items-center gap-3 py-12 text-center">
      <FileWarning className="size-6 text-muted-foreground" aria-hidden="true" />
      <p className="text-sm font-medium">Page preview unavailable</p>
      <p className="text-xs leading-relaxed break-words text-muted-foreground">{error}</p>
      <p className="text-xs leading-relaxed text-muted-foreground">You can continue exploring the objects and original bytes.</p>
      {technical && <TechnicalDetails>{technical}</TechnicalDetails>}
    </div>
  );
};

const formatPoints = (value: number) => {
  return value.toLocaleString('en-US', { maximumFractionDigits: 2 });
};

/** Why the preview shows no image of one page, when other pages still preview. */
const PageWarning = ({ children, title }: { children: ReactNode; title: string }) => {
  return (
    <div role="alert" className="mx-auto flex max-w-sm flex-col items-center gap-3 py-12 text-center">
      <FileWarning className="size-6 text-muted-foreground" aria-hidden="true" />
      <p className="text-sm font-medium">{title}</p>
      <p className="text-xs leading-relaxed text-muted-foreground">{children}</p>
      <p className="text-xs leading-relaxed text-muted-foreground">
        You can preview other pages, or continue exploring the objects and original bytes.
      </p>
    </div>
  );
};

const PageTooLarge = ({ pageNumber, size }: { pageNumber: number; size: { width: number; height: number } | undefined }) => {
  return (
    <PageWarning title="Page too large to preview">
      Page {pageNumber}
      {size && ` is ${formatPoints(size.width)} × ${formatPoints(size.height)} points. It`} can’t be rendered legibly within the preview’s
      pixel limit, even at a lower resolution.
    </PageWarning>
  );
};

const PageTooSlow = ({ pageNumber }: { pageNumber: number }) => {
  return (
    <PageWarning title="Page took too long to draw">
      PDFium didn’t finish drawing page {pageNumber} within {PREVIEW_DRAW_TIMEOUT_MS / 1000} seconds, so the preview stopped it.
    </PageWarning>
  );
};

const ReducedResolution = () => {
  return (
    <p role="status" className="mx-auto mb-3 flex max-w-xl items-start gap-2 text-xs leading-relaxed text-muted-foreground">
      <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      Shown at a lower resolution. At this zoom the page would need more than the preview’s pixel limit.
    </p>
  );
};

/**
 * The engine's own message is written for developers, so it sits under Technical details. Its worker or wasm file may
 * belong to a build that a deploy has since replaced, so the way forward is a reload.
 */
const EngineStartError = ({ error }: { error: string }) => {
  return (
    <div role="alert" className="mx-auto flex max-w-sm flex-col items-center gap-3 py-12 text-center">
      <FileWarning className="size-6 text-muted-foreground" aria-hidden="true" />
      <p className="text-sm font-medium">Page preview unavailable</p>
      <p className="text-xs leading-relaxed text-muted-foreground">The preview couldn't start. {reloadAdvice(window.location.search)}</p>
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          window.location.reload();
        }}
      >
        Reload page
      </Button>
      <p className="text-xs leading-relaxed text-muted-foreground">You can continue exploring the objects and original bytes.</p>
      <TechnicalDetails>{error}</TechnicalDetails>
    </div>
  );
};

const PreviewImage = ({
  alt,
  firstHighlight,
  highlights,
  imageUrl,
  reduced,
  transform,
  zoom,
}: {
  alt: string;
  firstHighlight: RefObject<SVGPolygonElement | null>;
  highlights: string[];
  imageUrl: string;
  reduced: boolean;
  transform: PageRenderTransform | undefined;
  zoom: number;
}) => {
  // A reduced render isn't shown wider than its width in CSS pixels, so a strip page shows as a strip instead of a blur.
  const width = reduced && transform ? `min(${zoom * 100}%, ${transform.width}px)` : `${zoom * 100}%`;

  return (
    <>
      {reduced && <ReducedResolution />}
      <div className="relative mx-auto bg-white shadow-sm" style={{ width }}>
        <img
          src={imageUrl}
          alt={alt}
          draggable={false}
          width={transform?.width}
          height={transform?.height}
          className="block h-auto w-full max-w-none"
        />
        {highlights.length > 0 && transform && (
          <svg
            className="pointer-events-none absolute inset-0 h-full w-full"
            data-pdf-search-highlights
            viewBox={`0 0 ${transform.width} ${transform.height}`}
            aria-hidden="true"
          >
            {highlights.map((points, index) => {
              return (
                <polygon
                  key={index}
                  ref={index === 0 ? firstHighlight : undefined}
                  className="fill-preview-highlight mix-blend-multiply"
                  points={points}
                  fillOpacity={0.4}
                />
              );
            })}
          </svg>
        )}
      </div>
    </>
  );
};

const PreviewBody = ({
  engineFailed,
  error,
  image,
  notLoaded,
  opening,
  pageNumber,
  pageSize,
  problem,
  technical,
}: {
  engineFailed: boolean;
  error: string | null;
  image: ReactNode;
  /** Why PDFium has no page to show for the selected one. */
  notLoaded: string | null;
  opening: boolean;
  pageNumber: number;
  pageSize: { width: number; height: number } | undefined;
  /** Why the selected page shows no image, when other pages still preview. */
  problem: PageProblem;
  technical: string | null;
}) => {
  if (error) {
    return engineFailed ? <EngineStartError error={error} /> : <PreviewError error={error} technical={technical} />;
  }

  if (notLoaded) {
    return <PageWarning title="Page not loaded by PDFium">{notLoaded}</PageWarning>;
  }

  if (problem === 'too-large') {
    return <PageTooLarge pageNumber={pageNumber} size={pageSize} />;
  }

  if (problem === 'too-slow') {
    return <PageTooSlow pageNumber={pageNumber} />;
  }

  if (image) {
    return image;
  }

  return (
    <div role="status" className="flex items-center justify-center gap-2 py-16 text-xs text-muted-foreground">
      <LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
      {opening ? 'Opening local preview…' : 'Rendering page…'}
    </div>
  );
};

const PreviewFooter = ({
  hasPage,
  matchCount,
  search,
  unmatchedPage,
}: {
  hasPage: boolean;
  matchCount: number;
  search: PdfPreviewProps['search'];
  unmatchedPage: number | undefined;
}) => {
  return (
    <div
      className={cn(
        'col-span-full row-start-4 border-t px-3 py-2 text-detail text-muted-foreground',
        unmatchedPage === undefined && 'low:sr-only'
      )}
    >
      {search && hasPage && (
        <p role="status" className="break-words">
          {plural(matchCount, 'text match', 'text matches')} on this page for “{search.query}”
        </p>
      )}
      {unmatchedPage !== undefined && (
        <p>Page {unmatchedPage} can’t be opened in the inspector, because the inspector has no page object for it.</p>
      )}
      <p className={cn(unmatchedPage !== undefined && 'low:hidden')}>
        Rendered locally with EmbedPDF · preview positions are not file offsets
      </p>
    </div>
  );
};

/** Renders the listed page within the pixel budget, and keeps the image for the render identity it was made for. */
const usePageImage = (preview: Preview | null, listedPage: PreviewPages[number] | undefined, zoom: number, renderIdentity: object) => {
  const [renderedPreview, setRenderedPreview] = useState<RenderedPreview | null>(null);
  const plan = useMemo(() => {
    return listedPage ? renderPlan(listedPage, zoom) : null;
  }, [listedPage, zoom]);

  useEffect(() => {
    if (!preview || !listedPage || !plan || plan.kind === 'too-large') {
      return;
    }

    let active = true;
    let image: {
      url: string;
      revoke(): void;
    } | null = null;
    let imageRequest: {
      abort(): void;
    } | null = null;
    const drawing = preview.draw(listedPage, plan.width);

    void drawing.image
      .then(async (renderedImage) => {
        if (!active) {
          return;
        }

        if (!renderedImage) {
          setRenderedPreview({ error: null, problem: 'too-slow', request: renderIdentity, url: null });

          return;
        }

        const pending = renderedImage.objectUrl();

        imageRequest = pending;
        const nextImage = await pending;

        if (!active) {
          nextImage.revoke();

          return;
        }

        image = nextImage;
        setRenderedPreview({
          error: null,
          problem: null,
          request: renderIdentity,
          transform: renderedImage.transform,
          url: nextImage.url,
        });
      })
      .catch((reason: unknown) => {
        if (active) {
          const refused = isBudgetRefusal(reason);

          setRenderedPreview({
            error: refused ? null : errorMessage(reason),
            problem: refused ? 'too-large' : null,
            request: renderIdentity,
            url: null,
          });
        }
      });

    return () => {
      active = false;
      drawing.cancel();
      imageRequest?.abort();
      image?.revoke();
    };
  }, [listedPage, plan, preview, renderIdentity]);

  const { error, imageUrl, refusal, rendered, transform } = currentRender(renderedPreview, renderIdentity);
  const problem = plan?.kind === 'too-large' ? plan.kind : refusal;

  return {
    error,
    imageUrl,
    problem,
    reduced: plan?.kind === 'reduced',
    rendering: preview !== null && listedPage !== undefined && rendered === null && !problem,
    transform,
  };
};

/**
 * Whether the area has anything to scroll, which decides if Tab stops on it. A page being drawn briefly takes no room, so the
 * last answer stands until it shows.
 */
const useScrollable = (busy: boolean, content: string | null) => {
  const ref = useRef<HTMLDivElement>(null);
  const [scrollable, setScrollable] = useState(false);
  const measure = useEffectEvent(() => {
    const area = ref.current;

    if (area && !busy) {
      setScrollable(area.scrollHeight > area.clientHeight || area.scrollWidth > area.clientWidth);
    }
  });

  useLayoutEffect(() => {
    measure();
  }, [busy, content]);

  useEffect(() => {
    const observer = new ResizeObserver(() => {
      measure();
    });

    observer.observe(ref.current!);

    return () => {
      observer.disconnect();
    };
  }, []);

  return { ref, scrollable };
};

/**
 * The part of the preview that scrolls. The browser's own keys scroll it while it has focus. It always has a `tabindex`, because
 * removing one takes focus away, and a page can start to fit while the area has focus.
 */
const PageScrollArea = ({ busy, children, content }: { busy: boolean; children: ReactNode; content: string | null }) => {
  const { ref, scrollable } = useScrollable(busy, content);

  return (
    <div className="relative col-span-full row-start-3 flex min-h-0 flex-1 flex-col">
      <PaneScrollArea
        ref={ref}
        className="peer relative bg-muted/40 p-5 outline-none"
        role="group"
        aria-label="Rendered page"
        aria-busy={busy}
        tabIndex={scrollable ? 0 : -1}
      >
        {children}
      </PaneScrollArea>
      <ScrollFocusRing
        className={cn(
          // The page is white in every theme, and the ring is light in dark mode. The border shows 2px of the pane's colour between them.
          'peer-focus-visible:border-4 peer-focus-visible:border-background',
          'peer-data-scroll-target:border-0',
          'forced-colors:peer-focus-visible:border-[Canvas]'
        )}
      />
    </div>
  );
};

/** Read-only local rendering. Never save/rewrite these bytes for the inspector. */
export const PdfPreview = ({
  bytes,
  fileName,
  listedPages,
  password,
  page,
  onLoad,
  onPageChange,
  onShow,
  search,
  unmatchedPage,
}: PdfPreviewProps) => {
  const navigate = (nextPage: number) => {
    const next = Math.max(1, Math.min(nextPage, pages.length));

    setLocalPage(next);
    onPageChange?.(next);
  };

  const [openedPreview, setOpenedPreview] = useState<OpenedPreview | null>(null);
  const [localPage, setLocalPage] = useState(1);
  const [zoom, setZoom] = useState(1);
  const firstHighlight = useRef<SVGPolygonElement | null>(null);
  const { engineFailed, error: openError, nextObjectNumber, opening, pages, preview, technical } = currentDocument(openedPreview, bytes);
  const requested = page ?? localPage;
  const { position, requestedPage } = useMemo(() => {
    const loaded = loadedPages(pages, nextObjectNumber);
    const shown = shownPage(requested, loaded);

    return { position: previewPosition(shown, listedPages, loaded), requestedPage: shown };
  }, [requested, listedPages, nextObjectNumber, pages]);
  const currentPage = position.current;
  const notLoaded =
    currentPage === undefined && typeof requestedPage !== 'number' ? pageNotLoadedMessage(requestedPage, pages.length) : null;
  const renderIdentity = useMemo(() => {
    return { page: currentPage, preview, zoom };
  }, [preview, currentPage, zoom]);
  const loadedPage = currentPage === undefined ? undefined : pages[currentPage - 1];
  const { error: renderError, imageUrl, problem, reduced, rendering, transform } = usePageImage(preview, loadedPage, zoom, renderIdentity);
  const error = openError ?? renderError;
  const searchMatches = useMemo(() => {
    return (
      search?.matches.filter((match) => {
        return match.page.objectNumber === loadedPage?.ref.objectNumber;
      }) ?? []
    );
  }, [search, loadedPage]);
  const highlights = useMemo(() => {
    if (!transform) {
      return [];
    }

    return searchMatches.flatMap((match) => {
      return match.segments.map((segment) => {
        const quad = transform.pageToPixels(segment.quad);

        return [quad.upperLeft, quad.upperRight, quad.lowerRight, quad.lowerLeft]
          .map((point) => {
            return `${point.x},${point.y}`;
          })
          .join(' ');
      });
    });
  }, [searchMatches, transform]);

  const show = useEffectEvent(() => {
    onShow?.();
  });

  const reportPages = useEffectEvent((loaded: LoadedPages) => {
    onLoad?.(loaded);
  });

  useLayoutEffect(() => {
    show();
  }, []);

  useEffect(() => {
    if (!highlights.length) {
      return;
    }

    const frame = requestAnimationFrame(() => {
      firstHighlight.current?.scrollIntoView({
        block: 'nearest',
        inline: 'nearest',
      });
    });

    return () => {
      return cancelAnimationFrame(frame);
    };
  }, [highlights]);

  useEffect(() => {
    let active = true;

    const fail = (reason: unknown) => {
      if (active) {
        reportPages([]);
        setOpenedPreview({
          bytes,
          engineFailed: isEngineStartFailure(reason),
          ...openFailure(reason),
          nextObjectNumber: null,
          pages: EMPTY_PAGES,
          preview: null,
        });
      }
    };

    // Creating the engine here is safe under Strict Mode's setup/cleanup/setup cycle.
    const started = startPreview(localEngine, bytes, password, fail);

    void started.opened
      .then(({ nextObjectNumber: nextNumber, pages: listed }) => {
        if (!active) {
          return;
        }

        setLocalPage(1);
        setZoom(1);
        reportPages(loadedPages(listed, nextNumber));
        setOpenedPreview({
          bytes,
          engineFailed: false,
          error: listed.length === 0 ? 'This PDF has no renderable pages.' : null,
          nextObjectNumber: nextNumber,
          pages: listed,
          preview: started,
          technical: null,
        });
      })
      .catch(fail);

    return () => {
      active = false;
      started.close();
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- engine is recreated only when the document bytes or password change.
  }, [bytes, password]);

  return (
    <section aria-label="Rendered page preview" className="flex h-full min-h-0 flex-col narrow:low:contents">
      <PreviewToolbar opening={opening} pageCount={pages.length} position={position} zoom={zoom} onNavigate={navigate} onZoom={setZoom} />

      <PageScrollArea busy={opening || rendering} content={imageUrl}>
        <PreviewBody
          engineFailed={engineFailed}
          error={error}
          notLoaded={notLoaded}
          opening={opening}
          pageNumber={currentPage ?? 1}
          pageSize={loadedPage?.size}
          problem={problem}
          technical={technical}
          image={
            imageUrl && (
              <PreviewImage
                alt={`${fileName}, page ${currentPage}`}
                firstHighlight={firstHighlight}
                highlights={highlights}
                imageUrl={imageUrl}
                reduced={reduced}
                transform={transform}
                zoom={zoom}
              />
            )
          }
        />
      </PageScrollArea>

      <PreviewFooter hasPage={loadedPage !== undefined} matchCount={searchMatches.length} search={search} unmatchedPage={unmatchedPage} />
    </section>
  );
};

type OpenedPreview = {
  bytes: Uint8Array;
  engineFailed: boolean;
  /** The lowest object number PDFium can make up for a page. Null when the document didn't open. */
  nextObjectNumber: number | null;
  pages: PreviewPages;
  /** Null when the document didn't open. */
  preview: Preview | null;
  error: string | null;
  /** The engine's own message, when `error` puts it in plain terms. */
  technical: string | null;
};
/** `too-large` pages can't fit the pixel budget, and `too-slow` ones take PDFium too long to draw. */
type PageProblem = 'too-large' | 'too-slow' | null;
type RenderedPreview = {
  request: object;
  url: string | null;
  error: string | null;
  problem: PageProblem;
  transform?: PageRenderTransform;
};
const EMPTY_PAGES: PreviewPages = [];

export interface PdfPreviewProps {
  bytes: Uint8Array;
  fileName: string;
  /** The pages the inspector lists, which PDFium can number differently. */
  listedPages: string[];
  password?: string;
  /** The page to show, independently controlled from object selection. */
  page?: PreviewPage;
  /** Receives the pages PDFium loads, once it has listed them, or none when the document can't be shown. */
  onLoad?: (loaded: LoadedPages) => void;
  onPageChange?: (pageNumber: number) => void;
  /** Runs when the preview first appears, before its page has rendered. */
  onShow?: () => void;
  /** Completed page-text search matches, in EmbedPDF page coordinates. */
  search?: {
    query: string;
    matches: SearchMatch[];
  };
  /** The number of the page shown, when the inspector has no object to open for it. */
  unmatchedPage?: number;
}
