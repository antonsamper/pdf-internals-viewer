import { PDFIUM_MAX_PAGE_DEPTH } from './limits';

/**
 * The one-based number of the first page PDFium couldn't load, when that is why EmbedPDF failed. EmbedPDF looks up every
 * page before it lists, renders or searches any of them, so one page that doesn't load stops them all. PDFium reports such
 * a page with object number 0, and EmbedPDF rejects it as a direct object.
 */
export const unloadablePage = (error: unknown): number | undefined => {
  if (!(error instanceof Error) || (error as { code?: unknown }).code !== 'MalformedPdf') {
    return undefined;
  }

  const details = (error as { details?: { pageIndex?: unknown; pageObjectNumber?: unknown } }).details;
  const index = details?.pageIndex;

  return details?.pageObjectNumber === 0 && typeof index === 'number' && Number.isInteger(index) && index >= 0 ? index + 1 : undefined;
};

const CAUSES = `PDFium can fail this way when the page tree’s /Count is higher than the number of pages it holds, when a /Kids entry is missing, leads back up the tree or reaches its page through another reference, or when a /Pages node with /Kids is ${PDFIUM_MAX_PAGE_DEPTH.toLocaleString('en-US')} levels below the root.`;

export const unloadablePreviewMessage = (pageNumber: number) => {
  return `PDFium can’t load page ${pageNumber} of this PDF. The preview opens a file only when PDFium loads every page, so it can’t show any page of this one. ${CAUSES}`;
};

export const unloadableSearchMessage = (pageNumber: number) => {
  return `PDFium can’t load page ${pageNumber} of this PDF. Page text search runs only when PDFium loads every page, so it can’t search this file. ${CAUSES} Other search modes still work.`;
};
