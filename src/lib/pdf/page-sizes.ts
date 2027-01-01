import type { PdfObject, PdfRef } from '@libpdf/core';

import { refId } from './engine-objects.ts';

type Objects = Map<string, PdfObject>;

const isSet = (value: PdfObject | undefined): value is PdfObject => {
  return value !== undefined && value.type !== 'null';
};

/**
 * Whether a page tree node leaves its pages without a size, or the id of the parent that decides. A node that can't be read may have a
 * size. One without a /Parent is taken as a child of the root.
 */
const nodeLacksSize = (id: string, root: string, objects: Objects) => {
  const node = objects.get(id);

  if (node?.type !== 'dict' || isSet(node.get('MediaBox'))) {
    return false;
  }

  const parent = node.get('Parent');

  if (isSet(parent)) {
    return parent.type === 'ref' ? refId(parent) : false;
  }

  return id === root || root;
};

/** Readers also list an object of another type, such as a /Pages node without /Kids. Nobody left the size out of that. */
const isPage = (node: PdfObject | undefined) => {
  const type = node?.type === 'dict' ? node.get('Type') : undefined;

  return !isSet(type) || (type.type === 'name' && type.value === 'Page');
};

/** The places in the list of the pages without a /MediaBox of their own or from a parent. */
const pagesWithoutSize = (pages: string[], root: string, objects: Objects) => {
  const known = new Map<string, boolean>();

  return pages.flatMap((page, index) => {
    const path: string[] = [];
    let answer: boolean | string = page;

    while (typeof answer === 'string') {
      const id: string = answer;

      if (known.has(id)) {
        answer = known.get(id)!;
      } else {
        // Stands until the walk ends, so a loop of parents ends it.
        known.set(id, false);
        path.push(id);
        answer = nodeLacksSize(id, root, objects);
      }
    }

    for (const id of path) {
      known.set(id, answer);
    }

    // A root with no pages is listed as one itself, and Issues says so.
    return answer && page !== root && isPage(objects.get(page)) ? [index] : [];
  });
};

/** One warning for all such pages, about the first. */
export const pageSizeWarnings = (pages: string[], root: PdfRef | undefined, objects: Objects) => {
  const places = root ? pagesWithoutSize(pages, refId(root), objects) : [];

  if (!places.length) {
    return [];
  }

  const [first] = places;
  const subject = `Object ${pages[first]}: page ${(first + 1).toLocaleString('en-US')}`;

  return [
    places.length === 1
      ? `${subject} has no /MediaBox of its own or from the nodes its /Parent leads to.`
      : `${subject} is the first of ${places.length.toLocaleString('en-US')} pages without a /MediaBox of their own or from the nodes their /Parent leads to.`,
  ];
};
