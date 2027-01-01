import type { PdfObjectRecord, PdfValue } from './types';

import { visibleStoredName } from './downloads';
import { indexedProperty, property, resolved } from './navigation';

type Objects = Map<string, PdfObjectRecord>;

const roleMaps = new WeakMap<Objects, PdfValue | null>();

/** The kind the file's `/RoleMap` gives for one of its own. Lists name every row, so a document is searched for the map once. */
const standardKind = (kind: string, objects: Objects) => {
  let map = roleMaps.get(objects);

  if (map === undefined) {
    const root = [...objects.values()].find((object) => {
      return object.kind === 'StructTreeRoot';
    });

    map = (root && resolved(root.value, 'RoleMap', objects)) ?? null;
    roleMaps.set(objects, map);
  }

  const mapped = map && indexedProperty(map, kind);

  return mapped?.type === 'name' ? mapped.value : kind;
};

/** A tag can leave out its `/Type`. Other dictionaries have an `/S` too, but their `/P`, if any, doesn't lead to a tag. */
const isTag = ({ kind, value }: PdfObjectRecord, objects: Objects) => {
  const parent = property(value, 'Type') ? undefined : resolved(value, 'P', objects);

  return (
    kind === 'StructElem' ||
    (parent && (/^\/Struct(Elem|TreeRoot)$/.test(property(parent, 'Type')?.text ?? '') || (property(parent, 'S') && property(parent, 'P'))))
  );
};

/** Text that is there but can't be read counts, as "no alternative text" has to be true. Text with only invisible characters doesn't. */
const hasAlternative = ({ value }: PdfObjectRecord, objects: Objects) => {
  return ['Alt', 'ActualText'].some((key) => {
    const text = resolved(value, key, objects);

    return text?.type === 'string' ? /[^\s\p{Cf}]/u.test(text.value) : property(value, key) !== undefined && text?.type !== 'null';
  });
};

/** What lists call a tag: the file's own name for its kind, then the standard one if that is another. */
export const tagTitle = (object: PdfObjectRecord, objects: Objects) => {
  const kind = property(object.value, 'S');

  if (kind?.type !== 'name' || !kind.value.trim() || !isTag(object, objects)) {
    return undefined;
  }

  const standard = standardKind(kind.value, objects);
  const name = visibleStoredName(kind.value) + (standard === kind.value ? '' : ` (${visibleStoredName(standard)})`);

  return { name: standard === 'Figure' && !hasAlternative(object, objects) ? `${name}, no alternative text` : name, type: 'Tag' };
};

/** What an opened tag is. */
export const tagSummary = (object: PdfObjectRecord, objects: Objects) => {
  const title = tagTitle(object, objects);

  return title && `A tag: ${title.name}. Tags tell screen readers what each part of a page is, such as a heading or a figure.`;
};
