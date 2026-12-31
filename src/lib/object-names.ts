import type { BookmarkSelection } from '@/lib/pdf/bookmark-storage';
import type { ObjectRelationship } from '@/lib/pdf/object-context';
import type { PageLookup } from '@/lib/pdf/page-listing';
import type { ResourceEntry } from '@/lib/pdf/resource-catalog';
import type { PdfObjectRecord } from '@/lib/pdf/types';

import { typeLabel } from '@/lib/object-types';
import { resolveValue } from '@/lib/pdf/content-stream';
import { visibleStoredName } from '@/lib/pdf/downloads';
import { pageNumberOf } from '@/lib/pdf/exploration-trail';
import { property } from '@/lib/pdf/navigation';
import { referencedPage } from '@/lib/pdf/page-listing';
import { plural } from '@/lib/pdf/plural';
import { resourceKind } from '@/lib/pdf/resource-tools';
import { nameText, resourceTitle, UNNAMED_FONT } from '@/lib/resource-list';

type Objects = Map<string, PdfObjectRecord>;

/** What a list calls an object, before its number. Both parts are safe to show: cut to length, with hidden characters as code points. */
export interface ObjectTitle {
  name: string;
  /** What the object is, when the name alone doesn't say. */
  type?: string;
}

const attachmentName = ({ value }: PdfObjectRecord, objects: Objects) => {
  if (resolveValue(property(value, 'EF'), objects)?.type !== 'dictionary') {
    return undefined;
  }

  return ['UF', 'F']
    .map((key) => {
      return nameText(resolveValue(property(value, key), objects));
    })
    .find(Boolean);
};

/** Reads only values that are already parsed. `page` is the number to call a page by. */
export const objectTitle = (object: PdfObjectRecord, objects: Objects, page?: number): ObjectTitle => {
  if (page !== undefined) {
    return { name: `Page ${page}` };
  }

  const kind = resourceKind(object);

  if (kind) {
    const name = resourceTitle({ kind, object }, objects);

    return kind === 'Font' && name !== UNNAMED_FONT && name !== kind ? { name, type: 'Font' } : { name };
  }

  const filename = attachmentName(object, objects);

  return filename ? { name: visibleStoredName(filename), type: 'Attachment' } : { name: typeLabel(object.label) };
};

/** A resource's own kind decides: an image that holds attachments is listed once as an image and once for them. */
export const resourceName = ({ downloads, kind, object }: ResourceEntry, objects: Objects): ObjectTitle => {
  if (kind !== 'Attachment') {
    return objectTitle(object, objects);
  }

  const [{ filename, storedName }] = downloads;

  return downloads.length > 1
    ? { name: plural(downloads.length, 'attachment') }
    : { name: visibleStoredName(storedName?.trim() ? storedName : filename), type: kind };
};

/** Names an object by its id. A page listed more than once takes the number it has on `trail`. */
export const linkedName = (
  id: string,
  { objects, pages, trail }: Pick<PageLookup, 'objects' | 'pages'> & { trail?: Parameters<typeof pageNumberOf>[2] }
): ObjectTitle => {
  const object = objects.get(id);
  const page = pageNumberOf(id, pages, trail);

  if (object) {
    return objectTitle(object, objects, page);
  }

  return { name: page ? `Page ${page}` : 'Unavailable object' };
};

/** Names the object a reference leads to. A page gets the number the reference opens it under. */
export const referencedName = ({ path, targetId: id }: ObjectRelationship, source: PdfObjectRecord, lookup: PageLookup) => {
  return linkedName(id, { ...lookup, trail: [{ id, page: referencedPage(id, source, path, lookup) }] });
};

/** The parts of a bookmark's title, and its whole text as `label`. Undefined for one on bytes or on an object this document doesn't have. */
export const bookmarkName = ({ id, range, tab, trail }: BookmarkSelection, objects: Objects, pages: string[]) => {
  if (range || id === null || !objects.has(id)) {
    return undefined;
  }

  const { name, type } = linkedName(id, { objects, pages, trail });
  const title = { name, number: `${id} obj`, tab: tab === 'properties' ? undefined : tab, type };

  return { label: [name, type, title.number, title.tab].filter(Boolean).join(' · '), title };
};
