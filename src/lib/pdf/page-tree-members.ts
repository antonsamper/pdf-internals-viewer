import type { PdfObject } from '@libpdf/core';

/** How to read page tree values, which are parsed objects in the worker and display values in the app. */
interface TreeReader<Value> {
  /** The entries of a /Kids array, or the /Kids of a node. Undefined for a value that has neither. */
  kidsOf: (value: Value) => Iterable<Value | undefined> | undefined;
  objects: { get: (objectNumber: number) => Value | undefined };
  /** The number of the object a reference names. Undefined for any other value. */
  targetOf: (value: Value) => number | undefined;
}

/**
 * The numbers of the objects a page tree leads to. Objects are found by number, whatever generation a reference gives, as Pages does.
 * A small file can list an object thousands of times, so each one is read once.
 */
export const treeMembers = <Value extends object>(root: Value | undefined, { kidsOf, objects, targetOf }: TreeReader<Value>) => {
  const members = new Set<number>();
  const read = new Set<Value>();
  const pending: Iterable<Value | undefined>[] = [[root]];
  /** Follows references to a value that isn't one, unless they lead to an object found before. */
  const follow = (entry: Value | undefined) => {
    let value = entry;
    let target = value && targetOf(value);

    while (target !== undefined) {
      value = members.has(target) ? undefined : objects.get(target);

      if (!value) {
        return undefined;
      }

      members.add(target);
      target = targetOf(value);
    }

    return value;
  };

  for (let entries = pending.pop(); entries; entries = pending.pop()) {
    for (const entry of entries) {
      const value = follow(entry);
      const kids = value && kidsOf(value);

      if (kids && !read.has(value)) {
        read.add(value);
        pending.push(kids);
      }
    }
  }

  return members;
};

const parsedKids = (value: PdfObject) => {
  if (value.type === 'array') {
    return value;
  }

  return value.type === 'dict' || value.type === 'stream' ? [value.get('Kids')] : undefined;
};

/** The numbers of the objects a parsed document's page tree leads to, from its objects by id. */
export const parsedTreeMembers = (rootNumber: number | undefined, objects: Map<string, PdfObject>) => {
  const byNumber = new Map(
    [...objects].map(([id, object]) => {
      return [Number.parseInt(id, 10), object];
    })
  );
  const catalogue = rootNumber === undefined ? undefined : byNumber.get(rootNumber);

  // The parser and PDFium also take a stream as the catalogue.
  return treeMembers(catalogue?.type === 'dict' || catalogue?.type === 'stream' ? catalogue.get('Pages') : undefined, {
    kidsOf: parsedKids,
    objects: byNumber,
    targetOf: (value) => {
      return value.type === 'ref' ? value.objectNumber : undefined;
    },
  });
};
