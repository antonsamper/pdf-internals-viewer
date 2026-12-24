import type { ExplorationStep, PageListing } from './exploration-trail';
import type { PdfDocumentInfo, PdfObjectRecord, PdfValue } from './types';

import { dereference, pageNumberOf, segmentValue } from './exploration-trail';

/** A page object that Pages doesn't list, so it has no page number. */
interface UnlistedPage {
  id: string;
}

/**
 * The page the preview is asked for: PDFium's own number for it, from a search result or the preview's buttons, or a page selected
 * in the inspector. PDFium can give a selected page another number, or not load it.
 */
export type PreviewPage = number | PageListing | UnlistedPage;

/** The entries of a /Kids array, or the /Kids of a page tree node. */
const kidsIn = (value: PdfValue) => {
  return value.type === 'array' ? value.items : [segmentValue(value, 'Kids')];
};

/** A document's objects, found by number whatever generation a reference gives, as Pages does. */
const objectsByNumber = ({ objects }: PdfDocumentInfo): PageTree['objects'] => {
  const byNumber = new Map(
    objects.map((object) => {
      return [object.objectNumber, object];
    })
  );

  return {
    get: (ref) => {
      return byNumber.get(Number.parseInt(ref, 10));
    },
  };
};

/** The objects a page tree leads to. A small file can list an object thousands of times, so each one is read once. */
const treeMembers = (root: PdfValue | undefined, objects: PageTree['objects']) => {
  const members = new Set<PdfObjectRecord>();
  const read = new Set<PdfValue>();
  const pending = [root];

  while (pending.length) {
    const value = pending.pop();

    if (value?.type === 'reference') {
      const object = objects.get(value.ref);

      if (object && !members.has(object)) {
        members.add(object);
        pending.push(object.value);
      }
    } else if (value && !read.has(value)) {
      read.add(value);

      for (const kid of kidsIn(value)) {
        pending.push(kid);
      }
    }
  }

  return members;
};

const treesByDocument = new WeakMap<PdfDocumentInfo, PageTree>();

/** The document's page tree, read the first time an object needs it. */
const pageTree = (document: PdfDocumentInfo) => {
  let tree = treesByDocument.get(document);

  if (!tree) {
    const objects = objectsByNumber(document);
    const catalogue = document.catalogId ? objects.get(document.catalogId) : undefined;

    tree = { members: treeMembers(segmentValue(catalogue?.value, 'Pages'), objects), objects };
    treesByDocument.set(document, tree);
  }

  return tree;
};

/** Whether an object names a page tree node as its /Parent. The node can be one the tree doesn't lead to, or lack /Type /Pages. */
const hasNodeAsParent = (value: PdfValue, { members, objects }: PageTree) => {
  const { owner } = dereference(segmentValue(value, 'Parent'), null, objects);
  const parent = owner === null ? undefined : objects.get(owner);

  return parent !== undefined && (parent.kind === 'Pages' || (members.has(parent) && segmentValue(parent.value, 'Kids') !== undefined));
};

/**
 * Whether an object Pages doesn't list is still a page. PDFium reads any dictionary without /Kids in the page tree as one, so a
 * page can lack /Type /Page.
 */
const isUnlistedPage = (object: PdfObjectRecord, document: PdfDocumentInfo) => {
  const { kind, value } = object;

  if (kind === 'Page') {
    return true;
  }

  if (value.type !== 'dictionary' || segmentValue(value, 'Kids')) {
    return false;
  }

  const tree = pageTree(document);

  return tree.members.has(object) || hasNodeAsParent(value, tree);
};

/** The page to preview for an object selected in the inspector, or undefined when the object isn't a page. */
export const selectedPreviewPage = (
  { id, trail }: { id: string | null; trail?: ExplorationStep[] },
  document: PdfDocumentInfo | null,
  objects: Map<string, PdfObjectRecord>
): PreviewPage | undefined => {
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

  if (isListed && loaded[page.number - 1]?.ref.objectNumber === objectNumber) {
    return page.number;
  }

  let earlier = isListed ? earlierListings(page, listed) : 0;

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
 * doesn't load. That page takes no number of PDFium's, so the next page is the one PDFium has under the same number. A page Pages
 * doesn't list has no number either, so it comes after the last page.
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
  members: Set<PdfObjectRecord>;
  objects: { get: (ref: string) => PdfObjectRecord | undefined };
}

type LoadedPages = readonly { ref: { objectNumber: number } }[];

interface PreviewPosition {
  current: number | undefined;
  next: number;
  previous: number;
}
