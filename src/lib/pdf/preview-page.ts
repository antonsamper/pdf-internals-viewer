import type { ExplorationStep, PageListing } from './exploration-trail';
import type { PdfDocumentInfo, PdfObjectRecord, PdfValue } from './types';

import { dereference, pageNumberOf, segmentValue } from './exploration-trail';
import { treeMembers } from './page-tree-members';

/** A page object that Pages doesn't list, so it has no page number. */
interface UnlistedPage {
  id: string;
}

type KnownPage = number | PageListing | UnlistedPage;

/**
 * Objects selected since the page in `otherwise`, latest last. Nothing the inspector reads says they are pages, but PDFium can still
 * load one as a page, when it reads another copy of the page tree. The preview finds out once PDFium has listed its pages.
 */
interface PossiblePages {
  ids: string[];
  otherwise: KnownPage;
}

/**
 * The page the preview is asked for: PDFium's own number for it, from a search result or the preview's buttons, or a page selected
 * in the inspector. PDFium can give a selected page another number, or not load it.
 */
export type PreviewPage = KnownPage | PossiblePages;

const kidsOf = (value: PdfValue) => {
  if (value.type === 'array') {
    return value.items;
  }

  return value.type === 'dictionary' || value.type === 'stream' ? [segmentValue(value, 'Kids')] : undefined;
};

const targetOf = (value: PdfValue) => {
  return value.type === 'reference' ? Number.parseInt(value.ref, 10) : undefined;
};

const treesByDocument = new WeakMap<PdfDocumentInfo, PageTree>();

/** The document's page tree, read the first time an object needs it. */
const pageTree = (document: PdfDocumentInfo) => {
  let tree = treesByDocument.get(document);

  if (!tree) {
    const byNumber = new Map(
      document.objects.map((object) => {
        return [object.objectNumber, object];
      })
    );
    // References are followed by number whatever generation they give, as Pages does.
    const objects: PageTree['objects'] = {
      get: (ref) => {
        return byNumber.get(Number.parseInt(ref, 10));
      },
    };
    const values = {
      get: (objectNumber: number) => {
        return byNumber.get(objectNumber)?.value;
      },
    };
    const catalogue = document.catalogId ? objects.get(document.catalogId) : undefined;
    const members = document.pageTreeMembers
      ? new Set(document.pageTreeMembers)
      : treeMembers(segmentValue(catalogue?.value, 'Pages'), { kidsOf, objects: values, targetOf });

    tree = { members, objects };
    treesByDocument.set(document, tree);
  }

  return tree;
};

/** Whether an object has this /Type. Its `kind` doesn't follow a /Type that is a reference. */
const hasType = ({ kind, value }: PdfObjectRecord, type: 'Page' | 'Pages', document: PdfDocumentInfo) => {
  const own = segmentValue(value, 'Type');

  if (own?.type !== 'reference') {
    return kind === type;
  }

  const { value: name } = dereference(own, null, pageTree(document).objects);

  return name?.type === 'name' && name.value === type;
};

/** Whether an object names a page tree node as its /Parent. The node can be one the tree doesn't lead to, or lack /Type /Pages. */
const hasNodeAsParent = (value: PdfValue, document: PdfDocumentInfo) => {
  const { members, objects } = pageTree(document);
  const { owner } = dereference(segmentValue(value, 'Parent'), null, objects);
  const parent = owner === null ? undefined : objects.get(owner);

  return (
    parent !== undefined &&
    (hasType(parent, 'Pages', document) || (members.has(parent.objectNumber) && segmentValue(parent.value, 'Kids') !== undefined))
  );
};

/** PDFium reads any dictionary without /Kids in the page tree as a page, so a page can lack /Type /Page. */
const canBePage = ({ value }: PdfObjectRecord) => {
  return value.type === 'dictionary' && !segmentValue(value, 'Kids');
};

/** Whether an object Pages doesn't list is still a page. */
const isUnlistedPage = (object: PdfObjectRecord, document: PdfDocumentInfo) => {
  return (
    hasType(object, 'Page', document) ||
    (canBePage(object) && (pageTree(document).members.has(object.objectNumber) || hasNodeAsParent(object.value, document)))
  );
};

/**
 * Whether an object is a page if PDFium loads one under its number. PDFium can read another copy of the object, which can be a page when
 * the inspector's is something else, such as a font. The inspector can't always tell, so its own copy has to look like a page too.
 */
const isPossiblePage = (object: PdfObjectRecord) => {
  return canBePage(object) && segmentValue(object.value, 'MediaBox') !== undefined;
};

/** The page to preview for an object selected in the inspector, or undefined when nothing the inspector reads says it's a page. */
export const selectedPreviewPage = (
  { id, trail }: { id: string | null; trail?: ExplorationStep[] },
  document: PdfDocumentInfo | null,
  objects: Map<string, PdfObjectRecord>
): PageListing | UnlistedPage | undefined => {
  if (!id || !document) {
    return undefined;
  }

  const number = pageNumberOf(id, document.pages, trail);

  if (number) {
    return { id, number };
  }

  const object = objects.get(id);

  return object && isUnlistedPage(object, document) ? { id } : undefined;
};

/** The page to preview after selecting an object, given the one before. Selecting something that can't be a page keeps that one. */
export const previewPageAfter = (
  earlier: PreviewPage,
  selection: Parameters<typeof selectedPreviewPage>[0],
  document: PdfDocumentInfo | null,
  objects: Map<string, PdfObjectRecord>
): PreviewPage => {
  const page = selectedPreviewPage(selection, document, objects);
  const object = selection.id ? objects.get(selection.id) : undefined;

  if (page || !object || !isPossiblePage(object)) {
    return page ?? earlier;
  }

  const { ids, otherwise } = typeof earlier === 'object' && 'ids' in earlier ? earlier : { ids: [], otherwise: earlier };
  const others = ids.filter((id) => {
    return id !== object.id;
  });

  return { ids: [...others, object.id], otherwise };
};

/** The page to show, once PDFium has listed its pages: the last selected object that it loads as a page, or the page before them. */
export const shownPage = (page: PreviewPage, loaded: LoadedPages): KnownPage => {
  if (typeof page === 'number' || !('ids' in page)) {
    return page;
  }

  const numbers = new Set(loaded);
  const id = page.ids.findLast((possible) => {
    return numbers.has(Number.parseInt(possible, 10));
  });

  return id === undefined ? page.otherwise : { id };
};

/**
 * The object number of each page PDFium loads. PDFium makes up a number, from `nextObjectNumber` on, for a page written directly in
 * a /Kids array. The inspector can index an object PDFium doesn't know under the same number, so those pages get undefined.
 */
export const loadedPages = (pages: readonly { ref: { objectNumber: number } }[], nextObjectNumber: number | null): LoadedPages => {
  return pages.map(({ ref: { objectNumber } }) => {
    return nextObjectNumber === null || objectNumber < nextObjectNumber ? objectNumber : undefined;
  });
};

/** How many times Pages lists a page before the listing that was selected. */
const earlierListings = ({ id, number }: PageListing, listed: string[]) => {
  let earlier = 0;

  for (let index = 0; index < number - 1; index++) {
    if (listed[index] === id) {
      earlier++;
    }
  }

  return earlier;
};

/**
 * PDFium's number for a selected page, or undefined when it doesn't load the page. When the numbers differ, the listings of a page
 * listed more than once are matched in order, so one PDFium doesn't reach isn't taken for an earlier one.
 */
const loadedNumber = (page: PageListing | UnlistedPage, listed: string[], loaded: LoadedPages) => {
  const objectNumber = Number.parseInt(page.id, 10);
  const isListed = 'number' in page;

  if (isListed && loaded[page.number - 1] === objectNumber) {
    return page.number;
  }

  let earlier = isListed ? earlierListings(page, listed) : 0;

  const index = loaded.findIndex((number) => {
    return number === objectNumber && earlier-- === 0;
  });

  return index === -1 ? undefined : index + 1;
};

const around = (current: number): PreviewPosition => {
  return { current, next: current + 1, previous: current - 1 };
};

/**
 * Where the preview is among the pages PDFium loads, and the pages either side. `current` is undefined on a selected page PDFium
 * doesn't load. That page takes no number of PDFium's, so the next page is the one PDFium has under the same number. A page Pages
 * doesn't list has no number either, so it comes after the last page.
 */
export const previewPosition = (page: KnownPage, listed: string[], loaded: LoadedPages): PreviewPosition => {
  if (typeof page === 'number') {
    return around(Math.max(1, Math.min(page, loaded.length)));
  }

  // Until PDFium has listed its pages, nothing says it doesn't load this one.
  if (!loaded.length) {
    return around(1);
  }

  const current = loadedNumber(page, listed, loaded);

  if (current !== undefined) {
    return around(current);
  }

  const number = 'number' in page ? page.number : loaded.length + 1;

  return { current, next: number, previous: Math.min(number - 1, loaded.length) };
};

export const pageNotLoadedMessage = (page: PageListing | UnlistedPage, count: number) => {
  const loads = `PDFium loads ${count.toLocaleString('en-US')} ${count === 1 ? 'page' : 'pages'} from this PDF.`;

  if (!('number' in page)) {
    return `Pages doesn’t list ${page.id} obj and PDFium doesn’t load it as a page, so the preview can’t show it. ${loads} This can happen when no /Kids entry in the page tree leads to the page, when the page comes after the number of pages in the page tree’s /Count, or when it has /Kids of its own.`;
  }

  return `PDFium doesn’t load page ${page.number.toLocaleString('en-US')} (${page.id} obj), so the preview can’t show it. ${loads} This can happen when the page tree’s /Count is lower than the number of pages it holds, when a /Kids entry leads back up the tree, or when PDFium reads another copy of the page tree.`;
};

interface PageTree {
  members: Set<number>;
  objects: { get: (ref: string) => PdfObjectRecord | undefined };
}

type LoadedPages = readonly (number | undefined)[];

interface PreviewPosition {
  current: number | undefined;
  next: number;
  previous: number;
}
