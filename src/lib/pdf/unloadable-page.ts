/**
 * The one-based number, as PDFium counts pages, of the first page it gives no object number, when that is why EmbedPDF failed.
 * EmbedPDF looks up the number of every page before it lists, renders or searches any of them, so one page without a number stops
 * them all. PDFium reports 0 for most pages it can't load, and also for one it does load from a stream. The error doesn't say which.
 */
export const unloadablePage = (error: unknown): number | undefined => {
  if (!(error instanceof Error) || (error as { code?: unknown }).code !== 'MalformedPdf') {
    return undefined;
  }

  const details = (error as { details?: { pageIndex?: unknown; pageObjectNumber?: unknown } }).details;
  const index = details?.pageIndex;

  return details?.pageObjectNumber === 0 && typeof index === 'number' && Number.isInteger(index) && index >= 0 ? index + 1 : undefined;
};

const CAUSES =
  'This can happen when the page tree has a fault, such as a /Count that is too high, a page written as a stream, or a /Kids entry that is missing or isn’t a dictionary. Issues may name the cause, and Limitations lists every cause.';

const noObjectNumber = (pageNumber: number) => {
  return `PDFium gives page ${pageNumber} no object number, by its own count of the pages.`;
};

export const unloadablePreviewMessage = (pageNumber: number) => {
  return `${noObjectNumber(pageNumber)} The preview needs one for every page, so it can’t show any page of this PDF. ${CAUSES}`;
};

export const unloadableSearchMessage = (pageNumber: number) => {
  return `${noObjectNumber(pageNumber)} Page text search needs one for every page, so it can’t search this PDF. ${CAUSES} Other search modes still work.`;
};
