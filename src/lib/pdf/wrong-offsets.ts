import type { ParsedDocument } from 'pdf-internals-viewer/inspection';

import { PdfRef, inspectionObjectStart } from 'pdf-internals-viewer/inspection';

import { objectHeader } from './numbered-object.ts';
import { inUseEntries } from './object-records.ts';
import { plural } from './plural.ts';

/** How much is read at each offset once all of them together took as many bytes as the file has. Many can lead into one long comment. */
const MAX_HEADER_BYTES = 256;

/** The offsets a file's cross-references give, by object number, and those that don't lead to their object. */
export interface IndexOffsets {
  all: Map<number, number>;
  wrong: Map<number, number>;
}

/** Leaves out entries with offset 0, which macOS writes for objects that were never in the file. */
const usableEntries = (parsed: ParsedDocument) => {
  return inUseEntries(parsed).filter(([, entry]) => {
    return entry.type === 'compressed' || entry.offset > 0;
  });
};

const offsetsIn = (parsed: ParsedDocument) => {
  return new Map(
    usableEntries(parsed).flatMap(([objectNumber, entry]): [number, number][] => {
      return entry.type === 'uncompressed' ? [[objectNumber, entry.offset]] : [];
    })
  );
};

export const indexOffsets = (bytes: Uint8Array, parsed: ParsedDocument): IndexOffsets => {
  const all = offsetsIn(parsed);
  const wrong = new Map<number, number>();
  let budget = bytes.length;

  for (const [objectNumber, offset] of all) {
    const start = inspectionObjectStart(bytes, offset);
    const { header, reached } = objectHeader(budget > 0 ? bytes : bytes.subarray(0, start + MAX_HEADER_BYTES), start);

    budget -= reached - start;

    if (header?.number === objectNumber) {
      // The offset can lead to whitespace or a comment before the object.
      all.set(objectNumber, header.start);
    } else {
      wrong.set(objectNumber, offset);
    }
  }

  return { all, wrong };
};

/** The entries that lead the parser to an object, which may be another than the entry is for. */
export const readEntries = (parsed: ParsedDocument) => {
  return usableEntries(parsed).filter(([objectNumber, entry]) => {
    try {
      return parsed.getObject(PdfRef.of(objectNumber, entry.type === 'uncompressed' ? entry.generation : 0));
    } catch {
      return false;
    }
  });
};

/** Whether a scan takes the catalogue the trailer names, if the parser read one there. PDFium can keep that one and run its actions. */
export const keepsCatalog = (parsed: ParsedDocument, read: ReturnType<typeof readEntries>, scanned: ParsedDocument) => {
  const root = parsed.trailer.getRef('Root')?.objectNumber;

  return (
    !read.some(([number]) => {
      return number === root;
    }) || scanned.trailer.getRef('Root')?.objectNumber === root
  );
};

/** Whether a scan finds each object the parser read, unless its offset is wrong, where the cross-references give it. */
export const keepsPlaces = ({ all, wrong }: IndexOffsets, read: ReturnType<typeof readEntries>, scanned: ParsedDocument) => {
  return read.every(([objectNumber, entry]) => {
    const found = scanned.xref.get(objectNumber);

    if (entry.type === 'compressed') {
      return found?.type === 'compressed' && found.streamObjNum === entry.streamObjNum;
    }

    return !all.has(objectNumber) || wrong.has(objectNumber) || (found?.type === 'uncompressed' && found.offset === all.get(objectNumber));
  });
};

/** Says how far the wrong offsets are from the objects a scan found, or undefined when it found none of those objects. */
export const wrongOffsetsWarning = ({ all, wrong }: IndexOffsets, scanned: ParsedDocument) => {
  const found = offsetsIn(scanned);
  const distances = [...wrong].flatMap(([objectNumber, offset]) => {
    const place = found.get(objectNumber);

    return place === undefined ? [] : [offset - place];
  });

  if (!distances.length) {
    return undefined;
  }

  const [distance] = distances;
  const isSame = new Set(distances).size === 1;
  const fault = isSame ? `${plural(Math.abs(distance), 'byte')} too ${distance > 0 ? 'high' : 'low'}` : 'wrong, by different amounts';
  const count = distances.length.toLocaleString('en-US');
  const others = wrong.size - distances.length;

  return [
    `Wrong offsets: ${count} of ${all.size.toLocaleString('en-US')} offsets in the cross-references ${distances.length === 1 ? 'is' : 'are'} ${fault}.`,
    'The inspector found the objects by scanning the file.',
    ...(others === 1 ? ['1 other offset is wrong too: its object is missing or in an object stream.'] : []),
    ...(others > 1 ? [`${plural(others, 'other offset')} are wrong too: their objects are missing or in object streams.`] : []),
  ].join(' ');
};
