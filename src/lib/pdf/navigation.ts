import type { PdfObjectRecord, PdfValue } from './types';
export const property = function property(value: PdfValue, key: string): PdfValue | undefined {
  return value.type === 'dictionary' || value.type === 'stream'
    ? value.entries.find((entry) => {
        return entry.key.replace(/^\//, '') === key;
      })?.value
    : undefined;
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
