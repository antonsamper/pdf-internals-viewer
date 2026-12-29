import type { PageRenderTransform, SearchMatch } from '@embedpdf/engine';
import type { Dispatch, ReactNode, RefObject, SetStateAction } from 'react';

import { localEngine } from '@embedpdf/engine';
import { ChevronLeft, ChevronRight, FileWarning, Info, LoaderCircle, ZoomIn, ZoomOut } from 'lucide-react';
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { PreviewPage } from '@/lib/pdf/preview-page';
import type { PreviewRenderPlan } from '@/lib/pdf/preview-render';

import { PaneScrollArea } from '@/components/inspector/pane';
import { Button } from '@/components/ui/button';
import { isEngineStartFailure, reloadAdvice } from '@/lib/app-files';
import { MAX_RENDER_PIXELS } from '@/lib/pdf/limits';
import { loadedPages, pageNotLoadedMessage, previewPosition, shownPage } from '@/lib/pdf/preview-page';
import { MAX_PREVIEW_ZOOM, MIN_PREVIEW_ZOOM, previewRenderPlan, previewWidth } from '@/lib/pdf/preview-render';
import { unloadablePage, unloadablePreviewMessage } from '@/lib/pdf/unloadable-page';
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

  return pageNumber === undefined
    ? { error: errorMessage(error), technical: null }
    : { error: unloadablePreviewMessage(pageNumber), technical: errorMessage(error) };
};

/** The opened document, if it belongs to these bytes. A new file shows as opening until its own document arrives. */
const currentDocument = (openedPreview: OpenedPreview | null, bytes: Uint8Array) => {
  if (openedPreview?.bytes !== bytes) {
    return { document: null, engineFailed: false, error: null, nextObjectNumber: null, opening: true, pages: EMPTY_PAGES, technical: null };
  }

  const { document, engineFailed, error, nextObjectNumber, pages, technical } = openedPreview;

  return { document, engineFailed, error, nextObjectNumber, opening: false, pages, technical };
};

/** The rendered image, if it is for the current document, page and zoom. */
const currentRender = (renderedPreview: RenderedPreview | null, request: object) => {
  const rendered = renderedPreview?.request === request ? renderedPreview : null;

  return {
    error: rendered?.error ?? null,
    imageUrl: rendered?.url ?? null,
    overBudget: rendered?.overBudget ?? false,
    rendered,
    transform: rendered?.transform,
  };
};

/** A page PDFium doesn't load has no place among the pages it does. */
const pagePlace = (current: number | undefined, count: number) => {
  if (!count) {
    return 'No page';
  }

  return current === undefined ? `${count} ${count === 1 ? 'page' : 'pages'}` : `${current} / ${count}`;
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
    <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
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
        <span className="min-w-20 text-center text-xs tabular-nums" aria-live="polite">
          {pagePlace(position.current, pageCount)}
        </span>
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
  technical,
  tooLarge,
}: {
  engineFailed: boolean;
  error: string | null;
  image: ReactNode;
  /** Why PDFium has no page to show for the selected one. */
  notLoaded: string | null;
  opening: boolean;
  pageNumber: number;
  pageSize: { width: number; height: number } | undefined;
  technical: string | null;
  tooLarge: boolean;
}) => {
  if (error) {
    return engineFailed ? <EngineStartError error={error} /> : <PreviewError error={error} technical={technical} />;
  }

  if (notLoaded) {
    return <PageWarning title="Page not loaded by PDFium">{notLoaded}</PageWarning>;
  }

  if (tooLarge) {
    return <PageTooLarge pageNumber={pageNumber} size={pageSize} />;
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

const PreviewFooter = ({ hasPage, matchCount, search }: { hasPage: boolean; matchCount: number; search: PdfPreviewProps['search'] }) => {
  return (
    <div className="border-t px-3 py-2 text-detail text-muted-foreground">
      {search && hasPage && (
        <p role="status" className="break-words">
          {matchCount} text {matchCount === 1 ? 'match' : 'matches'} on this page for “{search.query}”
        </p>
      )}
      <p>Rendered locally with EmbedPDF · preview positions are not file offsets</p>
    </div>
  );
};

/** Renders the listed page within the pixel budget, and keeps the image for the render identity it was made for. */
const usePageImage = (
  document: PreviewDocument | null,
  listedPage: PreviewPages[number] | undefined,
  zoom: number,
  renderIdentity: object
) => {
  const [renderedPreview, setRenderedPreview] = useState<RenderedPreview | null>(null);
  const plan = useMemo(() => {
    return listedPage ? renderPlan(listedPage, zoom) : null;
  }, [listedPage, zoom]);

  useEffect(() => {
    if (!document || !listedPage || !plan || plan.kind === 'too-large') {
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
    const request = document.page(listedPage.ref).render.image({
      // The plan keeps the image within the budget; the engine checks it again before it allocates the bitmap.
      maxOutputPixels: MAX_RENDER_PIXELS,
      rotation: listedPage.rotation,
      viewport: { kind: 'width', width: plan.width },
    });

    void request
      .then(async (renderedImage) => {
        if (!active) {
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
          overBudget: false,
          request: renderIdentity,
          transform: renderedImage.transform,
          url: nextImage.url,
        });
      })
      .catch((reason: unknown) => {
        if (active) {
          const refused = isBudgetRefusal(reason);

          setRenderedPreview({ error: refused ? null : errorMessage(reason), overBudget: refused, request: renderIdentity, url: null });
        }
      });

    return () => {
      active = false;
      request.abort();
      imageRequest?.abort();
      image?.revoke();
    };
  }, [document, listedPage, plan, renderIdentity]);

  const { error, imageUrl, overBudget, rendered, transform } = currentRender(renderedPreview, renderIdentity);
  const tooLarge = plan?.kind === 'too-large' || overBudget;

  return {
    error,
    imageUrl,
    reduced: plan?.kind === 'reduced',
    rendering: document !== null && listedPage !== undefined && rendered === null && !tooLarge,
    tooLarge,
    transform,
  };
};

/** Read-only local rendering. Never save/rewrite these bytes for the inspector. */
export const PdfPreview = ({ bytes, fileName, listedPages, password, page, onPageChange, onShow, search }: PdfPreviewProps) => {
  const navigate = (nextPage: number) => {
    const next = Math.max(1, Math.min(nextPage, pages.length));

    setLocalPage(next);
    onPageChange?.(next);
  };

  const [openedPreview, setOpenedPreview] = useState<OpenedPreview | null>(null);
  const [localPage, setLocalPage] = useState(1);
  const [zoom, setZoom] = useState(1);
  const firstHighlight = useRef<SVGPolygonElement | null>(null);
  const { document, engineFailed, error: openError, nextObjectNumber, opening, pages, technical } = currentDocument(openedPreview, bytes);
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
    return { document, page: currentPage, zoom };
  }, [document, currentPage, zoom]);
  const loadedPage = currentPage === undefined ? undefined : pages[currentPage - 1];
  const {
    error: renderError,
    imageUrl,
    reduced,
    rendering,
    tooLarge,
    transform,
  } = usePageImage(document, loadedPage, zoom, renderIdentity);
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
    // Creating here is safe under Strict Mode's setup/cleanup/setup cycle.
    const engine = localEngine();
    let active = true;
    let openedDocument: PreviewDocument | null = null;
    // Always copy: an engine may transfer its input to its worker. The hex
    // inspector must retain its own original, non-detached byte buffer.
    const request = engine.open({ bytes: bytes.slice().buffer, kind: 'bytes' }, { password });

    void request
      .then(async (openedDoc) => {
        openedDocument = openedDoc;
        if (!active) {
          return;
        }

        // PDFium numbers a page without an object of its own from here on.
        const nextNumber = openedDoc.objectNumbers.take();
        const listed = await openedDoc.pages.list();

        if (!active) {
          return;
        }

        setLocalPage(1);
        setZoom(1);
        setOpenedPreview({
          bytes,
          document: openedDoc,
          engineFailed: false,
          error: listed.pages.length === 0 ? 'This PDF has no renderable pages.' : null,
          nextObjectNumber: nextNumber,
          pages: listed.pages,
          technical: null,
        });
      })
      .catch((reason: unknown) => {
        if (active) {
          setOpenedPreview({
            bytes,
            document: null,
            engineFailed: isEngineStartFailure(reason),
            ...openFailure(reason),
            nextObjectNumber: null,
            pages: EMPTY_PAGES,
          });
        }
      });

    return () => {
      active = false;
      request.abort();
      // Explicit close releases document resources; destroy also terminates the
      // dedicated worker, including a renderer stuck on a malformed document.
      if (openedDocument) {
        void openedDocument.close().catch(() => {
          return undefined;
        });
      }

      void engine.destroy().catch(() => {
        return undefined;
      });
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- engine is recreated only when the document bytes or password change.
  }, [bytes, password]);

  return (
    <section aria-label="Rendered page preview" className="flex h-full min-h-0 flex-col">
      <PreviewToolbar opening={opening} pageCount={pages.length} position={position} zoom={zoom} onNavigate={navigate} onZoom={setZoom} />

      <PaneScrollArea className="relative bg-muted/40 p-5" aria-busy={opening || rendering}>
        <PreviewBody
          engineFailed={engineFailed}
          error={error}
          notLoaded={notLoaded}
          opening={opening}
          pageNumber={currentPage ?? 1}
          pageSize={loadedPage?.size}
          technical={technical}
          tooLarge={tooLarge}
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
      </PaneScrollArea>

      <PreviewFooter hasPage={loadedPage !== undefined} matchCount={searchMatches.length} search={search} />
    </section>
  );
};

type PreviewDocument = Awaited<ReturnType<ReturnType<typeof localEngine>['open']>>;
type PreviewPages = Awaited<ReturnType<PreviewDocument['pages']['list']>>['pages'];
type OpenedPreview = {
  bytes: Uint8Array;
  document: PreviewDocument | null;
  engineFailed: boolean;
  /** The lowest object number PDFium can make up for a page. Null when the document didn't open. */
  nextObjectNumber: number | null;
  pages: PreviewPages;
  error: string | null;
  /** The engine's own message, when `error` puts it in plain terms. */
  technical: string | null;
};
type RenderedPreview = {
  request: object;
  url: string | null;
  error: string | null;
  overBudget: boolean;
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
  onPageChange?: (pageNumber: number) => void;
  /** Runs when the preview first appears, before its page has rendered. */
  onShow?: () => void;
  /** Completed page-text search matches, in EmbedPDF page coordinates. */
  search?: {
    query: string;
    matches: SearchMatch[];
  };
}
