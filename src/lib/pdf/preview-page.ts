import type { PageListing } from './exploration-trail';

/**
 * The page the preview is asked for: PDFium's own number for it, from a search result or the preview's buttons, or a page selected
 * in the inspector. PDFium can give a selected page another number, or not load it.
 */
export type PreviewPage = number | PageListing;

/**
 * PDFium's number for a selected page, or undefined when it doesn't load the page. When the numbers differ, the listings of a page
 * listed more than once are matched in order, so one PDFium doesn't reach isn't taken for an earlier one.
 */
const loadedNumber = ({ id, number }: PageListing, listed: string[], loaded: LoadedPages) => {
  const objectNumber = Number.parseInt(id, 10);

  if (loaded[number - 1]?.ref.objectNumber === objectNumber) {
    return number;
  }

  let earlier = 0;

  for (let index = 0; index < number - 1; index++) {
    if (listed[index] === id) {
      earlier++;
    }
  }

  const index = loaded.findIndex(({ ref }) => {
    return ref.objectNumber === objectNumber && earlier-- === 0;
  });

  return index === -1 ? undefined : index + 1;
};

const around = (current: number): PreviewPosition => {
  return { current, next: current + 1, previous: current - 1 };
};

/**
 * Where the preview is among the pages PDFium loads, and the pages either side. `current` is undefined on a selected page PDFium
 * doesn't load. That page takes no number of PDFium's, so the next page is the one PDFium has under the same number.
 */
export const previewPosition = (page: PreviewPage, listed: string[], loaded: LoadedPages): PreviewPosition => {
  if (typeof page === 'number') {
    return around(Math.max(1, Math.min(page, loaded.length)));
  }

  // Until PDFium has listed its pages, nothing says it doesn't load this one.
  if (!loaded.length) {
    return around(1);
  }

  const current = loadedNumber(page, listed, loaded);

  return current === undefined ? { current, next: page.number, previous: Math.min(page.number - 1, loaded.length) } : around(current);
};

export const pageNotLoadedMessage = ({ id, number }: PageListing, count: number) => {
  return `PDFium doesn’t load page ${number.toLocaleString('en-US')} (${id} obj), so the preview can’t show it. PDFium loads ${count.toLocaleString('en-US')} ${count === 1 ? 'page' : 'pages'} from this PDF. This can happen when the page tree’s /Count is lower than the number of pages it holds, when a /Kids entry leads back up the tree, or when PDFium reads another copy of the page tree.`;
};

type LoadedPages = readonly { ref: { objectNumber: number } }[];

interface PreviewPosition {
  current: number | undefined;
  next: number;
  previous: number;
}
