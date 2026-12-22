import type { PdfObjectRecord, PdfValue } from './types';

import { hasSubtype, property } from './navigation';
import { plural } from './plural';

/** Paths listed in each direction, and referencing objects read for the incoming ones. */
const MAX_PATHS = 200;
const MAX_PATH_DEPTH = 32;

/**
 * Walk only the stored value, never follow references into the document graph. With `targetId`, only references to that object are
 * listed and count towards `limit`.
 */
export const referencePaths = function referencePaths(
  object: PdfObjectRecord,
  { limit = MAX_PATHS, targetId }: { limit?: number; targetId?: string } = {}
) {
  // A full list is only incomplete once a further reference turns up, so other values after the last path are still walked.
  const exhausted = () => {
    return remaining <= 0 || (incomplete && links.length >= limit);
  };

  const addLink = function addLink(ref: string) {
    if (links.length >= limit) {
      incomplete = true;
    } else {
      links.push({ path: path.map(pathSegment), sourceId: object.id, targetId: ref });
    }
  };

  const walk = function walk(value: PdfValue) {
    if (--remaining < 0 || (path.length > MAX_PATH_DEPTH && canHoldReference(value))) {
      incomplete = true;

      return;
    }

    if (value.type !== 'reference') {
      walkChildren(value);
    } else if (targetId === undefined || value.ref === targetId) {
      addLink(value.ref);
    }
  };

  /** Returns false once the walk has to stop. */
  const walkChild = function walkChild(key: string | number, value: PdfValue) {
    if (exhausted()) {
      incomplete = true;

      return false;
    }

    path.push(key);
    walk(value);
    path.pop();

    return true;
  };

  const walkChildren = function walkChildren(value: PdfValue) {
    if (value.type === 'array') {
      for (let i = 0; i < value.items.length; i++) {
        if (!walkChild(i, value.items[i])) {
          break;
        }
      }
    } else if (value.type === 'dictionary' || value.type === 'stream') {
      for (const entry of value.entries) {
        if (!walkChild(entry.key, entry.value)) {
          break;
        }
      }
    }
  };

  const links: ObjectRelationship[] = [];
  // Shared by the whole walk and copied only into a link, because most values read for one target aren't references to it.
  const path: (string | number)[] = [];
  let remaining = 5000;
  let incomplete = false;

  walk(object.value);

  return { incomplete, links };
};

const canHoldReference = (value: PdfValue) => {
  return value.type === 'reference' || value.type === 'array' || value.type === 'dictionary' || value.type === 'stream';
};

const pathSegment = (key: string | number) => {
  return typeof key === 'number' ? `[${key}]` : `/${key}`;
};

export const objectRelationships = function objectRelationships(object: PdfObjectRecord, objects: Map<string, PdfObjectRecord>) {
  const outgoing = referencePaths(object);
  const incoming: ObjectRelationship[] = [];
  let incomplete = outgoing.incomplete || object.referencedBy.length > MAX_PATHS;

  for (const id of object.referencedBy.slice(0, MAX_PATHS)) {
    // Each of these objects holds a path, so one left after the list is full means a path is missing.
    if (incoming.length >= MAX_PATHS) {
      incomplete = true;
      break;
    }

    const source = objects.get(id);
    const result = source && referencePaths(source, { limit: MAX_PATHS - incoming.length, targetId: object.id });

    // For the same reason, finding no path means the reference is in a part that wasn't read or kept.
    if (!result?.links.length || result.incomplete) {
      incomplete = true;
    }

    incoming.push(...(result?.links ?? []));
  }

  return { incoming, incomplete, outgoing: outgoing.links };
};

export const objectName = function objectName(id: string, objects: Map<string, PdfObjectRecord>, pages: string[]) {
  const index = pages.indexOf(id);

  return index >= 0 ? `Page ${index + 1}` : (objects.get(id)?.kind ?? 'Unavailable object');
};

export const objectSummary = function objectSummary(
  object: PdfObjectRecord,
  pages: string[],
  incoming: ObjectRelationship[],
  objects: Map<string, PdfObjectRecord>
) {
  return (
    pageTreeSummary(object, pages) ??
    resourceObjectSummary(object) ??
    streamSummary(object, pages, incoming) ??
    referencedSummary(object, pages, incoming, objects)
  );
};

const pageTreeSummary = function pageTreeSummary(object: PdfObjectRecord, pages: string[]) {
  const page = pages.indexOf(object.id);

  if (page >= 0) {
    return `Page ${page + 1} of ${pages.length}. Its dictionary connects the page to drawing instructions, resources, and any annotations.`;
  }

  if (object.kind === 'Catalog') {
    return 'The document’s main entry point. Its dictionary links to the page tree and other document-level features.';
  }

  if (object.kind === 'Pages') {
    return 'A branch of the page tree. It groups pages and can supply inherited page properties and resources.';
  }
};

const resourceObjectSummary = function resourceObjectSummary(object: PdfObjectRecord) {
  if (hasSubtype(object, 'Image')) {
    const width = property(object.value, 'Width'),
      height = property(object.value, 'Height');

    return `An image resource${width?.type === 'number' && height?.type === 'number' ? ` with ${width.value} × ${height.value} pixels` : ''}. A resource reference makes it available; it does not prove the image is drawn.`;
  }

  if (hasSubtype(object, 'Form')) {
    return 'A reusable group of drawing instructions (a form XObject). It can have its own resources; this is different from an interactive form field.';
  }

  if (object.kind === 'Font') {
    const name = property(object.value, 'BaseFont');

    return `A font dictionary${name?.type === 'name' ? ` for ${name.value}` : ''}. It describes how character codes are interpreted and drawn; a reference does not prove the font is used.`;
  }
};

const streamSummary = function streamSummary(object: PdfObjectRecord, pages: string[], incoming: ObjectRelationship[]) {
  if (!object.stream) {
    return undefined;
  }

  const contentPages = incoming
    .filter((link) => {
      return link.path[0] === '/Contents' && pages.includes(link.sourceId);
    })
    .map((link) => {
      return pages.indexOf(link.sourceId) + 1;
    });

  if (!contentPages.length) {
    return 'A stream object: a dictionary of properties followed by data bytes. Raw stream shows stored bytes; Decoded reverses supported encodings. Its role depends on the references and dictionary below.';
  }

  const unique = [...new Set(contentPages)].toSorted((a, b) => {
    return a - b;
  });

  const more = unique.length > 5 ? ` and ${plural(unique.length - 5, 'more page')}` : '';

  return `A content stream referenced by ${unique
    .slice(0, 5)
    .map((n) => {
      return `Page ${n}`;
    })
    .join(', ')}${more}. Its decoded bytes contain page drawing instructions.`;
};

const referencedSummary = function referencedSummary(
  object: PdfObjectRecord,
  pages: string[],
  incoming: ObjectRelationship[],
  objects: Map<string, PdfObjectRecord>
) {
  if (
    object.value.type === 'dictionary' &&
    incoming.some((link) => {
      return link.path.at(-1) === '/Resources';
    })
  ) {
    return 'A resource dictionary referenced through /Resources. It maps resource names to objects available in that context. A listed resource may never be drawn.';
  }

  const owner = incoming[0];

  return owner
    ? `This ${object.value.type} is referenced by ${objectName(owner.sourceId, objects, pages)} through ${owner.path.join(' → ') || 'a direct reference'}. Inspect its properties and connections below to determine its role.`
    : `An indirect ${object.value.type} object. Its role could not be established from the available indexed references; inspect its properties and source below.`;
};

export interface ObjectRelationship {
  sourceId: string;
  targetId: string;
  path: string[];
}
