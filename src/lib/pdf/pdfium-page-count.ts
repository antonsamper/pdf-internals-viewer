import type { PdfArray, PdfDict, PdfObject, PdfRef as EngineRef } from '@libpdf/core';

import { inspectionPdfiumSafePageLevels } from 'pdf-internals-viewer/inspection';

import { MAX_PAGE_TREE_ENTRIES, MAX_REPEATED_PAGE_TREE_ENTRIES, PDFIUM_PAGE_LIMIT } from './limits.ts';

/** Gives what a value refers to, or the value itself when it isn't a reference. */
export type Resolve = (value: PdfObject | undefined) => PdfObject | undefined;

/**
 * What PDFium's count of the pages comes to: a number it opens the file with, none, or one that reaches its limit. It rebuilds the
 * cross-references for the last two. `unknown` when the count takes too many steps, or goes so deep that PDFium may run out of stack.
 */
export type PageCount = 'limit' | 'none' | 'pages' | 'unknown';

export const isDict = (value: PdfObject | undefined): value is PdfDict => {
  return value?.type === 'dict' || value?.type === 'stream';
};

/** PDFium's `GetIntegerFor`: a number, or a reference to one, kept as a 32-bit float and truncated. `true` counts as 1. */
const integer = (value: PdfObject | undefined, resolve: Resolve) => {
  const direct = resolve(value);

  if (direct?.type === 'bool') {
    return direct.value ? 1 : 0;
  }

  return direct?.type === 'number' ? Math.trunc(Math.fround(direct.value)) : 0;
};

/** A node's own /Count when PDFium trusts it, or 0. */
const trustedCount = (node: PdfDict, resolve: Resolve) => {
  const count = integer(node.get('Count'), resolve);

  return count > 0 && count < PDFIUM_PAGE_LIMIT ? count : 0;
};

/** PDFium's `GetNodeType`: `/Type` decides, and a node without one is a branch when it has `/Kids`. */
const isBranch = (node: PdfDict) => {
  const type = node.getName('Type')?.value;

  return type === 'Pages' || (type !== 'Page' && node.has('Kids'));
};

/**
 * Adds a node's unvisited branch kids to the walk, and says whether it has a leaf kid, which is a page. Nodes can share one
 * indirect /Kids array, so each array is read once: reading it again would find no page and no unvisited kid.
 */
const queueKids = (node: PdfDict, resolve: Resolve, visited: Set<PdfDict | PdfArray>, nodes: PdfDict[]) => {
  const kids = resolve(node.get('Kids'));
  const length = kids?.type === 'array' && !visited.has(kids) ? kids.length : 0;

  if (length) {
    visited.add(kids as PdfArray);
  }

  for (let i = 0; i < length; i++) {
    const kid = resolve((kids as PdfArray).at(i));

    if (!isDict(kid) || visited.has(kid)) {
      continue;
    }

    if (!isBranch(kid)) {
      return true;
    }

    visited.add(kid);
    nodes.push(kid);
  }

  return false;
};

/**
 * Whether PDFium's page count is above zero, as `RetrievePageCount` and `CountPages` work it out: a root without `/Kids` is one
 * page, a node's `/Count` is trusted when it is in range, and otherwise its kids are walked. Each node is visited once. It stops at
 * the first page, so it doesn't notice a count that reaches PDFium's limit.
 */
export const hasPage = (pages: PdfDict, resolve: Resolve) => {
  if (!pages.has('Kids')) {
    return true;
  }

  const visited = new Set<PdfDict | PdfArray>([pages]);
  const nodes = [pages];

  for (let node = nodes.pop(); node; node = nodes.pop()) {
    if (trustedCount(node, resolve) || queueKids(node, resolve, visited, nodes)) {
      return true;
    }
  }

  return false;
};

/** Ends a count early, with what it comes to. */
class CountStopped extends Error {
  readonly result: PageCount;
  constructor(result: PageCount) {
    super(result);
    this.result = result;
  }
}

/**
 * Counts the pages under a node as `CountPages` does, reading objects in the same order and no further than it does. PDFium writes the
 * total into each node it finishes, so it doesn't go through one with pages again. It skips a node it is inside, so one without pages
 * can have some when it is reached another way.
 */
const pageCounter = (resolve: Resolve) => {
  const totals = new Map<PdfDict, number>();
  const inside = new Set<PdfDict>();
  /** The nodes that had no page the first time, but may have some now. */
  const again = new Set<PdfDict>();
  let skips = 0;
  let steps = 0;
  let repeated = 0;

  const countKid = (kid: PdfObject | undefined) => {
    if (!isDict(kid)) {
      return 0;
    }

    if (inside.has(kid)) {
      skips++;

      return 0;
    }

    return isBranch(kid) ? countNode(kid) : 1;
  };

  const countKids = (kids: PdfArray, isRepeat: boolean) => {
    let total = 0;

    for (let i = 0; i < kids.length; i++) {
      repeated += isRepeat ? 1 : 0;

      if (++steps > 2 * MAX_PAGE_TREE_ENTRIES || repeated > MAX_REPEATED_PAGE_TREE_ENTRIES) {
        throw new CountStopped('unknown');
      }

      total += countKid(resolve(kids.at(i)));

      if (total >= PDFIUM_PAGE_LIMIT) {
        throw new CountStopped('limit');
      }
    }

    return total;
  };

  const countNode = (node: PdfDict): number => {
    const known = totals.get(node) ?? (trustedCount(node, resolve) || undefined);
    const kids = known === undefined ? resolve(node.get('Kids')) : undefined;

    if (kids?.type !== 'array') {
      return known ?? 0;
    }

    if (inside.size > inspectionPdfiumSafePageLevels) {
      throw new CountStopped('unknown');
    }

    const skipsBefore = skips;

    inside.add(node);

    const total = countKids(kids, again.has(node));

    inside.delete(node);

    if (total || skips === skipsBefore) {
      totals.set(node, total);
    } else {
      again.add(node);
    }

    return total;
  };

  return countNode;
};

/** What PDFium's count comes to for a page tree root. */
const countPages = (pages: PdfDict, resolve: Resolve): PageCount => {
  if (!pages.has('Kids')) {
    return 'pages';
  }

  try {
    return pageCounter(resolve)(pages) ? 'pages' : 'none';
  } catch (error) {
    if (error instanceof CountStopped) {
      return error.result;
    }

    throw error;
  }
};

/** Follows two references, as PDFium does to the catalogue and the page tree root. It follows one everywhere else in the tree. */
const resolveTwice = (value: PdfObject | undefined, resolve: Resolve) => {
  const first = resolve(value);

  return first?.type === 'ref' ? resolve(first) : first;
};

/**
 * What PDFium's count of the pages comes to from a catalogue, and whether the catalogue leads to a page tree. Without an object for the
 * catalogue it has none to count. The count is `unknown` when the object isn't a dictionary. `resolve` has to follow one reference only,
 * and give an object that is itself a reference as it is.
 */
export const countFrom = (root: EngineRef, resolve: Resolve): { count: PageCount; hasTree: boolean } => {
  const catalogue = resolveTwice(root, resolve);

  if (!isDict(catalogue)) {
    return { count: resolve(root) ? 'unknown' : 'none', hasTree: false };
  }

  const pages = resolveTwice(catalogue.get('Pages'), resolve);

  return isDict(pages) ? { count: countPages(pages, resolve), hasTree: true } : { count: 'none', hasTree: false };
};
