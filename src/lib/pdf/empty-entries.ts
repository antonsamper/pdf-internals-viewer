/** In-use cross-reference entries that point to byte 0, where no object can start. macOS leaves some for objects it never wrote. */
import type { PdfObject } from '@libpdf/core';

import { inspectionOlderTrailers, inspectionRebuildScan } from 'pdf-internals-viewer/inspection';

import type { ObjectIndex } from './object-records.ts';
import type { PdfObjectRecord } from './types';

import { MAX_DECODED_BYTES, MAX_REBUILD_HEADERS, MAX_REBUILD_OBJECT_STREAMS } from './limits.ts';
import { objectLabel } from './object-records.ts';

type Records = Map<string, PdfObjectRecord>;

const MAX_LISTED = 100;
/** The keys that hold the accessibility tags together. Other keys of a tag can lead to an attachment. */
const TAG_KEYS = new Set(['A', 'ClassMap', 'IDTree', 'K', 'P', 'ParentTree', 'RoleMap']);

/** The object number in a warning about an entry that points to byte 0, or 0. The scan doesn't look for much longer numbers. */
const emptyNumber = (warning: string) => {
  return Number(/^Object (\d{1,7}) \d+ is unavailable: invalid cross-reference offset 0\.$/.exec(warning)?.[1] ?? 0);
};

/** Whether the file may hold one of the objects after all, on its own or in an object stream. The scan reads the file once. */
const mayBeInFile = ({ bytes, streams }: ObjectIndex, records: Records, numbers: Set<number>) => {
  const ranges = [...records.values()].flatMap(({ provenance, stream }) => {
    return stream && provenance.type === 'file' ? [{ ...provenance.range }] : [];
  });
  const objectStream = (number: number, offset: number) => {
    const provenance = records.get(`${number} 0`)?.provenance;

    return (provenance?.type === 'file' && provenance.range.start === offset && streams.get(`${number} 0`)) || null;
  };

  const limits = { decodedBytes: MAX_DECODED_BYTES, headers: MAX_REBUILD_HEADERS, objectStreams: MAX_REBUILD_OBJECT_STREAMS };
  const scan = inspectionRebuildScan(bytes, ranges, objectStream, limits);

  return !scan || scan.limited.length > 0 || scan.entries(numbers).size > 0;
};

/** Whether every other object was read in full, and none of these is in the file. The dictionary of an /XRefStm stream isn't read. */
const losesNothing = (index: ObjectIndex, records: Records, numbers: Set<number>, entryCount: number) => {
  return (
    records.size + numbers.size === entryCount &&
    !index.parsed.warnings.length &&
    !index.warnings.join().includes('Cut-off row') &&
    [index.parsed, ...inspectionOlderTrailers(index.parsed.trailer)].every(({ trailer }) => {
      return !trailer.has('XRefStm');
    }) &&
    [...records.values()].every(({ warnings }) => {
      return !warnings.length;
    }) &&
    !mayBeInFile(index, records, numbers)
  );
};

/** What refers to each object number, whatever the generation: an accessibility tag, by its id, or null for anything else. */
const usersOf = ({ objects, parsed }: ObjectIndex) => {
  const users = new Map<number, string | null>();
  const add = (object: PdfObject, id: string, isTag: boolean) => {
    if (object.type === 'ref') {
      users.set(object.objectNumber, isTag && users.get(object.objectNumber) !== null ? id : null);
    } else if (object.type === 'array') {
      for (const item of object.toArray()) {
        add(item, id, isTag);
      }
    } else if (object.type === 'dict' || object.type === 'stream') {
      const isElement = /^Struct(?:Elem|TreeRoot)$/.test(objectLabel(object).label);

      for (const [key, value] of object) {
        add(value, id, isElement && TAG_KEYS.has(key.value));
      }
    }
  };

  for (const [id, object] of objects) {
    add(object, id, false);
  }

  for (const { trailer } of [parsed, ...inspectionOlderTrailers(parsed.trailer)]) {
    add(trailer, 'trailer', false);
  }

  return users;
};

const listed = (numbers: number[]) => {
  return `${numbers.slice(0, MAX_LISTED).join(', ')}${numbers.length > MAX_LISTED ? ` and ${(numbers.length - MAX_LISTED).toLocaleString('en-US')} more` : ''}`;
};

/** Puts a note in place of the warnings about entries nothing refers to, and one for those only the tags do. Gives the second kind. */
export const noteEmptyEntries = (index: ObjectIndex, records: Records, entryCount: number) => {
  const numbers = new Set(index.warnings.map(emptyNumber).filter(Boolean));
  const tagged = new Set<number>();
  const unused = new Set<number>();

  if (!numbers.size || !losesNothing(index, records, numbers, entryCount)) {
    return tagged;
  }

  const users = usersOf(index);

  for (const warning of index.warnings.splice(0)) {
    const number = emptyNumber(warning);
    const user = users.get(number);

    if (!number || user === null) {
      index.warnings.push(warning);
    } else {
      (user ? tagged : unused).add(number);
    }
  }

  if (unused.size) {
    index.warnings.push(
      `Unused index entries, by object number: ${listed([...unused])}. They point to byte 0, and nothing refers to them.`
    );
  }

  if (tagged.size) {
    const from = `Object ${users.get([...tagged][0])}: the accessibility tags refer to objects that aren't in the file, by number`;

    index.warnings.push(`${from}: ${listed([...tagged])}. Their index entries point to byte 0.`);
  }

  return tagged;
};
