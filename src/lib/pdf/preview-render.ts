import type { PdfRotation } from '@embedpdf/engine';

import { pageTransform } from '@embedpdf/engine';

import { MAX_RENDER_PIXELS, MAX_RENDER_SIDE } from './limits';

export const MIN_PREVIEW_ZOOM = 0.5;
export const MAX_PREVIEW_ZOOM = 2;

/** The render width the preview asks for at a zoom: 1000 pixels at 100%, fitted to the pane by CSS. */
export const previewWidth = (zoom: number) => {
  return Math.min(2400, Math.round(1000 * zoom));
};

export type PreviewRenderPlan =
  | { kind: 'full'; width: number }
  | { kind: 'reduced'; width: number; requestedWidth: number }
  | { kind: 'too-large'; requestedWidth: number };

const fitsBudget = ({ width, height }: { width: number; height: number }) => {
  return width * height <= MAX_RENDER_PIXELS && width <= MAX_RENDER_SIDE && height <= MAX_RENDER_SIDE;
};

/**
 * The width to render a page at for a zoom, within the preview's pixel budget. A page that fits renders at the zoom's width.
 * One that doesn't renders narrower, as long as the image stays at least as wide as the page is in points (72 dpi) or as wide
 * as the 50% zoom would render it, whichever is less. Below that the text isn't legible, so the page isn't rendered. Throws for a
 * page size without a finite, positive area.
 */
export const previewRenderPlan = (page: Parameters<typeof pageTransform>[0], rotation: PdfRotation, zoom: number): PreviewRenderPlan => {
  const { width: pageWidth, height: pageHeight } = page.size;

  if (!(pageWidth > 0 && pageHeight > 0 && Number.isFinite(pageWidth) && Number.isFinite(pageHeight))) {
    throw new RangeError(`The page size ${pageWidth} × ${pageHeight} has no area to fit.`);
  }

  const requestedWidth = previewWidth(zoom);
  const sizeAt = (width: number) => {
    return pageTransform(page, { rotation, viewport: { kind: 'width', width } });
  };

  const requested = sizeAt(requestedWidth);

  if (fitsBudget(requested)) {
    return { kind: 'full', width: requestedWidth };
  }

  const aspect = requested.height / requested.width;
  const pointWidth = pageTransform(page, { rotation, viewport: { kind: 'scale', scale: 1 } }).width;
  const minimumWidth = Math.max(1, Math.min(pointWidth, previewWidth(MIN_PREVIEW_ZOOM)));
  const estimate = Math.floor(Math.min(requestedWidth, Math.sqrt(MAX_RENDER_PIXELS / aspect), MAX_RENDER_SIDE / aspect));

  // The estimate ignores rounding of the height, so it can be a pixel or two over the budget.
  for (let width = estimate; width >= minimumWidth; width--) {
    if (fitsBudget(sizeAt(width))) {
      return { kind: 'reduced', requestedWidth, width };
    }
  }

  return { kind: 'too-large', requestedWidth };
};
