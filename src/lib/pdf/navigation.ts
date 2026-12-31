import type { PdfObjectRecord, PdfValue } from './types';

import { MAX_HASHED_TEXT } from './limits.ts';

const MAX_KEYS_TO_SEARCH = 64;
const keyIndexes = new WeakMap<PdfValue, Map<string, PdfValue>>();

const entryName = (entry: { key: string }) => {
  return entry.key.startsWith('/') ? entry.key.slice(1) : entry.key;
};

const searchEntries = (entries: { key: string; value: PdfValue }[], key: string) => {
  return entries.find((entry) => {
    return entryName(entry) === key;
  })?.value;
};

/**
 * `property` through a key index built on the first lookup in each dictionary. For keys that come from the document, such as
 * resource names, where one dictionary can be searched thousands of times. The first entry with a key wins, as in `property`.
 */
export const indexedProperty = function indexedProperty(value: PdfValue, key: string): PdfValue | undefined {
  if (value.type !== 'dictionary' && value.type !== 'stream') {
    return undefined;
  }

  if (key.length > MAX_HASHED_TEXT) {
    return searchEntries(value.entries, key);
  }

  let index = keyIndexes.get(value);

  if (!index) {
    index = new Map();
    for (const entry of value.entries) {
      const name = entryName(entry);

      if (name.length <= MAX_HASHED_TEXT && !index.has(name)) {
        index.set(name, entry.value);
      }
    }

    keyIndexes.set(value, index);
  }

  return index.get(key);
};

/**
 * A dictionary's value for a key. The first entry with the key wins. Objects that share an offset share one dictionary, and each
 * is searched for the same keys, so a large dictionary goes through its key index.
 */
export const property = function property(value: PdfValue, key: string): PdfValue | undefined {
  if (value.type !== 'dictionary' && value.type !== 'stream') {
    return undefined;
  }

  return value.entries.length > MAX_KEYS_TO_SEARCH ? indexedProperty(value, key) : searchEntries(value.entries, key);
};

export interface ResourceScope {
  value: PdfValue;
  inheritedFrom?: string;
}

/** The node that owns the resources a page-tree node inherits, or null when its chain ends or loops without any. */
type ResourceOwner = { id: string; value: PdfValue } | null;

const parentNode = (node: PdfObjectRecord, objects: Map<string, PdfObjectRecord>) => {
  const parent = property(node.value, 'Parent');

  return parent?.type === 'reference' ? objects.get(parent.ref) : undefined;
};

/**
 * Finds the `/Resources` each page uses, inherited through `/Parent` when the page has none. Every page-tree node a
 * walk passes is remembered, so pages that share a chain of ancestors read each node once in a pass. `step` is called
 * before reading a node not seen yet; when it returns false the walk stops and returns undefined without remembering
 * the partial chain.
 */
export const resourceScopes = function resourceScopes(
  objects: Map<string, PdfObjectRecord>,
  step: () => boolean = () => {
    return true;
  }
): (page: PdfObjectRecord) => ResourceScope | undefined {
  const owners = new Map<string, ResourceOwner>();
  const settled = (node: PdfObjectRecord | undefined, path: Set<string>): ResourceOwner | undefined => {
    return !node || path.has(node.id) ? null : owners.get(node.id);
  };

  return (page) => {
    const path = new Set<string>();
    let current: PdfObjectRecord | undefined = page;
    let owner = settled(current, path);

    while (owner === undefined && current) {
      if (!step()) {
        return undefined;
      }

      path.add(current.id);
      const resources = property(current.value, 'Resources');

      if (resources) {
        owner = { id: current.id, value: resources };
      } else {
        current = parentNode(current, objects);
        owner = settled(current, path);
      }
    }

    for (const id of path) {
      owners.set(id, owner ?? null);
    }

    return owner ? { value: owner.value, ...(owner.id !== page.id ? { inheritedFrom: owner.id } : {}) } : undefined;
  };
};

export const effectiveResources = function effectiveResources(
  page: PdfObjectRecord,
  objects: Map<string, PdfObjectRecord>
): ResourceScope | undefined {
  return resourceScopes(objects)(page);
};

export const hasSubtype = function hasSubtype(object: PdfObjectRecord, subtype: string): boolean {
  const value = property(object.value, 'Subtype');

  return value?.type === 'name' && value.value === subtype;
};

/** An Objects search names every object, and all of them can lead to one long chain of references. */
const MAX_REFERENCES = 16;

/** A dictionary's value for a key, through references. */
export const resolved = (value: PdfValue, key: string, objects: Map<string, PdfObjectRecord>) => {
  let found = property(value, key);

  for (let step = 0; found?.type === 'reference' && step < MAX_REFERENCES; step++) {
    found = objects.get(found.ref)?.value;
  }

  return found?.type === 'reference' ? undefined : found;
};
