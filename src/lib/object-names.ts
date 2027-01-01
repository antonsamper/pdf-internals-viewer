import type { BookmarkSelection } from '@/lib/pdf/bookmark-storage';
import type { EmbeddedDownload } from '@/lib/pdf/downloads';
import type { ExplorationStep } from '@/lib/pdf/exploration-trail';
import type { ObjectRelationship } from '@/lib/pdf/object-context';
import type { PageLookup } from '@/lib/pdf/page-listing';
import type { ResourceEntry } from '@/lib/pdf/resource-catalog';
import type { PdfObjectRecord } from '@/lib/pdf/types';

import { typeLabel } from '@/lib/object-types';
import { visibleStoredName } from '@/lib/pdf/downloads';
import { pageNumberOf } from '@/lib/pdf/exploration-trail';
import { fieldTitle } from '@/lib/pdf/form-fields';
import { referencedPage } from '@/lib/pdf/page-listing';
import { plural } from '@/lib/pdf/plural';
import { resourceKind } from '@/lib/pdf/resource-tools';
import { tagTitle } from '@/lib/pdf/structure-tags';
import { attachmentName, resourceTitle, UNNAMED_FONT } from '@/lib/resource-list';

type Objects = Map<string, PdfObjectRecord>;

/** What a list calls an object, before its number. Both parts are safe to show: cut to length, with hidden characters as code points. */
export interface ObjectTitle {
  name: string;
  /** What the object is, when the name alone doesn't say. */
  type?: string;
}

const fileTitle = (object: PdfObjectRecord, objects: Objects): ObjectTitle | undefined => {
  const filename = attachmentName(object, objects);

  return filename ? { name: visibleStoredName(filename), type: 'Attachment' } : undefined;
};

/** What a page, font, image, attachment, form field or tag is called. Undefined for an object that lists call by its type. */
const ownTitle = (object: PdfObjectRecord, objects: Objects, page?: number): ObjectTitle | undefined => {
  if (page !== undefined) {
    return { name: `Page ${page}` };
  }

  const kind = resourceKind(object);

  if (kind) {
    const name = resourceTitle({ kind, object }, objects);

    return kind === 'Form' ? undefined : kind === 'Font' && name !== UNNAMED_FONT && name !== kind ? { name, type: 'Font' } : { name };
  }

  return fileTitle(object, objects) ?? fieldTitle(object, objects) ?? tagTitle(object, objects);
};

/** Reads only values that are already parsed. `page` is the number to call a page by. */
export const objectTitle = (object: PdfObjectRecord, objects: Objects, page?: number): ObjectTitle => {
  return ownTitle(object, objects, page) ?? { name: resourceKind(object) ?? typeLabel(object.label) };
};

const attachmentTitle = (downloads: EmbeddedDownload[]): ObjectTitle => {
  const [{ filename, storedName }] = downloads;

  return downloads.length > 1
    ? { name: plural(downloads.length, 'attachment') }
    : { name: visibleStoredName(storedName?.trim() ? storedName : filename), type: 'Attachment' };
};

/**
 * A resource's own kind decides: an image that holds attachments is listed once as an image and once for them. A file specification has one
 * name, even when it holds the file twice.
 */
export const resourceName = ({ downloads, kind, object }: ResourceEntry, objects: Objects): ObjectTitle => {
  return kind === 'Attachment' ? (fileTitle(object, objects) ?? attachmentTitle(downloads)) : objectTitle(object, objects);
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

/**
 * The name an opened object is headed with, before its number. Undefined for one without a name of its own, which its number and type head.
 * `attachments` names an object that is only known as an attachment by its row in Resources.
 */
export const openedName = (
  id: string,
  { attachments, objects, pages, trail }: Parameters<typeof linkedName>[1] & { attachments: Map<string, EmbeddedDownload[]> }
) => {
  const object = objects.get(id);

  if (!object) {
    return undefined;
  }

  // Files can be written in the catalogue, but it isn't one of them.
  const downloads = resourceKind(object) || object.kind === 'Catalog' ? undefined : attachments.get(id);

  return ownTitle(object, objects, pageNumberOf(id, pages, trail)) ?? (downloads && attachmentTitle(downloads));
};

/** A trail step as it's shown. The name is worked out each time, because steps are saved in the browser with a place. */
export interface NamedStep {
  /** The key or place in an array the step follows, or the object's number. */
  label: string;
  name?: string;
}

export const namedStep = (step: ExplorationStep, lookup: Omit<Parameters<typeof openedName>[1], 'trail'>): NamedStep => {
  const number = `${step.id} obj`;
  // A step inside an object has that object's id too, but its label is the key.
  const isObject = step.id !== null && (step.page !== undefined || step.label === number);
  const title = isObject ? openedName(step.id!, { ...lookup, trail: [step] }) : undefined;

  return title ? { label: number, name: title.name } : { label: visibleStoredName(step.label) };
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
