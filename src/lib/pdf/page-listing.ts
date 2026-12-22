import type { ExplorationStep } from './exploration-trail';
import type { PdfDocumentInfo, PdfObjectRecord, PdfValue } from './types';

import { dereference, pageNumberOf, segmentValue, trailPage } from './exploration-trail.ts';

/** One time the page tree led to a /Kids entry: the entry's page number, and the pages listed before and after that visit to the array. */
interface Listing {
  page: number;
  before: number;
  after: number;
}

/** The value a reference is in. The trailer has no id. */
export interface ReferenceSource {
  id: string | null;
  value: PdfValue;
}

export interface PageLookup extends Pick<PdfDocumentInfo, 'pages' | 'repeatedKids'> {
  objects: Map<string, PdfObjectRecord>;
  trail?: ExplorationStep[];
}

/** The listings of one /Kids entry, in page order. `repeatedKids` is sorted and can hold a million of them, so it is searched in place. */
const listingsOf = (repeatedKids: Int32Array, holder: number, index: number) => {
  let low = 0;
  let high = repeatedKids.length / 5;

  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    const order = repeatedKids[middle * 5] - holder || repeatedKids[middle * 5 + 1] - index;

    if (order < 0) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }

  const listings: Listing[] = [];

  for (let at = low * 5; repeatedKids[at] === holder && repeatedKids[at + 1] === index; at += 5) {
    listings.push({ after: repeatedKids[at + 4], before: repeatedKids[at + 3], page: repeatedKids[at + 2] });
  }

  return listings;
};

/** The array entry a path of keys and indexes ends at, when an object holds the array as its value or as its /Kids. */
const kidsEntry = (source: ReferenceSource, path: string[], objects: Map<string, PdfObjectRecord>) => {
  const index = /^\[(\d+)\]$/.exec(path.at(-1) ?? '')?.[1];

  if (index === undefined) {
    return undefined;
  }

  const { owner, value } = path.slice(0, -1).reduce(
    (current, segment) => {
      return dereference(segmentValue(current.value, segment), current.owner, objects);
    },
    dereference(source.value, source.id, objects)
  );
  const holder = owner === null ? undefined : objects.get(owner)?.value;

  return owner !== null && value && (value === holder || value === segmentValue(holder, 'Kids'))
    ? { holder: Number.parseInt(owner, 10), index: Number(index) }
    : undefined;
};

/**
 * The page number a reference to a page leads to, for a page the page tree may list more than once. An entry of a /Kids array has
 * its own number. When the tree leads to the array more than once, the visit the trail's page came from counts, or else the first.
 * Any other reference to the page keeps the number it was opened under.
 */
export const referencedPage = function referencedPage(
  id: string,
  source: ReferenceSource,
  path: string[],
  { objects, pages, repeatedKids, trail }: PageLookup
): number | undefined {
  const entry = repeatedKids && kidsEntry(source, path, objects);
  const listings = entry ? listingsOf(repeatedKids, entry.holder, entry.index) : [];

  if (!listings.length) {
    return pageNumberOf(id, pages, trail);
  }

  if (listings.length === 1) {
    return listings[0].page;
  }

  const opened = trailPage(pages, trail)?.number ?? 0;
  const visits = listings.filter(({ after, before }) => {
    return opened > before && opened <= after;
  });

  // A node can sit inside another that shares its array. The smallest visit is the one the page came from.
  return visits.reduce((nearest, visit) => {
    return visit.after - visit.before < nearest.after - nearest.before ? visit : nearest;
  }, visits[0] ?? listings[0]).page;
};
