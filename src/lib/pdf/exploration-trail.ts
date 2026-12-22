import type { PdfObjectRecord, PdfValue } from './types';

export const extendExplorationTrail = function extendExplorationTrail(
  trail: ExplorationStep[],
  source: ExplorationStep,
  target: ExplorationStep,
  path: string[] = [],
  owners?: (string | null)[]
): ExplorationStep[] {
  const prefix = trail.length ? trail : [source];

  return [
    ...prefix,
    ...path.map((label, index) => {
      return {
        id: owners?.[index] ?? source.id,
        label,
      };
    }),
    target,
  ];
};

/** Follow a chain of references to the value it ends at, and the object that holds it. */
export const dereference = (value: PdfValue | undefined, owner: string | null, objects: Pick<Map<string, PdfObjectRecord>, 'get'>) => {
  let current = value;
  let currentOwner = owner;
  const seen = new Set<string>();

  while (current?.type === 'reference' && !seen.has(current.ref)) {
    seen.add(current.ref);
    currentOwner = current.ref;
    current = objects.get(current.ref)?.value;
  }

  return { owner: currentOwner, value: current };
};

export const segmentValue = (value: PdfValue | undefined, segment: string): PdfValue | undefined => {
  if (value?.type === 'dictionary' || value?.type === 'stream') {
    return value.entries.find((entry) => {
      return entry.key.replace(/^\//, '') === segment.replace(/^\//, '');
    })?.value;
  }

  if (value?.type === 'array') {
    return value.items[Number(segment.replace(/^\[|\]$/g, ''))];
  }

  return undefined;
};

/** Associate each path segment with the object that actually contains its key. */
export const referencePathOwners = function referencePathOwners(
  value: PdfValue,
  path: string[],
  objects: Map<string, PdfObjectRecord>,
  sourceId: string | null
): (string | null)[] {
  let current: PdfValue | undefined = value;
  let owner = sourceId;

  return path.map((segment) => {
    const resolved = dereference(current, owner, objects);

    owner = resolved.owner;
    current = segmentValue(resolved.value, segment);

    return owner;
  });
};

/** A visited route through the PDF graph, never a claim of unique ownership. */
export interface ExplorationStep {
  id: string | null;
  label: string;
  /** The page number, from 1, a page was opened under. A page the page tree lists more than once has several. */
  page?: number;
}

/** A page and one of its page numbers. */
export interface PageListing {
  id: string;
  number: number;
}

const firstNumbersByList = new WeakMap<string[], Map<string, number>>();

/**
 * The first number of each page in a list. The inspector names hundreds of links and trail steps at a time, and a small file can
 * list a million pages, so the list is read once.
 */
const firstPageNumbers = (pages: string[]) => {
  let numbers = firstNumbersByList.get(pages);

  if (!numbers) {
    numbers = new Map();

    for (const [index, id] of pages.entries()) {
      if (!numbers.has(id)) {
        numbers.set(id, index + 1);
      }
    }

    firstNumbersByList.set(pages, numbers);
  }

  return numbers;
};

/** The number a page was opened under: the one on the nearest trail step that gives one, or the page's first. */
export const pageNumberOf = function pageNumberOf(
  id: string | null,
  pages: string[],
  trail: Pick<ExplorationStep, 'id' | 'page'>[] = []
): number | undefined {
  const opened = trail.findLast((step) => {
    // A saved bookmark can hold a number this page list doesn't give the page.
    return step.page !== undefined && step.id === id && pages[step.page - 1] === id;
  });

  return opened?.page ?? (id === null ? undefined : firstPageNumbers(pages).get(id));
};

/** The nearest page on the trail. */
export const trailPage = function trailPage(pages: string[], trail: ExplorationStep[] = []): PageListing | undefined {
  const id = trail.findLast((step) => {
    return pageNumberOf(step.id, pages) !== undefined;
  })?.id;

  return id ? { id, number: pageNumberOf(id, pages, trail)! } : undefined;
};
