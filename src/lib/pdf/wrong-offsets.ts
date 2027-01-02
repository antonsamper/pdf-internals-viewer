import type { ParsedDocument } from 'pdf-internals-viewer/inspection';

import { PdfRef, inspectionObjectStart } from 'pdf-internals-viewer/inspection';

import { objectHeader } from './numbered-object.ts';
import { inUseEntries } from './object-records.ts';
import { plural } from './plural.ts';

/** How much is read at each offset once all of them together took as many bytes as the file has. Many can lead into one long comment. */
const MAX_HEADER_BYTES = 256;

/** What the offsets in a file's cross-references lead to, by object number. */
export interface IndexOffsets {
  count: number;
  /** Where each object starts that the parser reads from its entry, even when the offset is a few digits into its number. */
  places: Map<number, number>;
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

/**
 * The header an offset leads into, whose number has at most 10 digits. 1 byte into "11 0 obj" is "1 0 obj", which the parser reads as
 * object 11 from that object's entry.
 */
const wholeHeader = (bytes: Uint8Array, header: NonNullable<ReturnType<typeof objectHeader>['header']>) => {
  let { start } = header;

  while (header.start - start < 10 && bytes[start - 1] >= 48 && bytes[start - 1] <= 57) {
    start--;
  }

  return start === header.start ? header : objectHeader(bytes, start).header;
};

export const indexOffsets = (bytes: Uint8Array, parsed: ParsedDocument): IndexOffsets => {
  const all = offsetsIn(parsed);
  const places = new Map<number, number>();
  const wrong = new Map<number, number>();
  let budget = bytes.length;

  for (const [objectNumber, offset] of all) {
    const start = inspectionObjectStart(bytes, offset);
    const { header, reached } = objectHeader(budget > 0 ? bytes : bytes.subarray(0, start + MAX_HEADER_BYTES), start);

    budget -= reached - start;

    const whole = header && wholeHeader(bytes, header);

    if (header?.number !== objectNumber || whole?.number !== objectNumber) {
      wrong.set(objectNumber, offset);
    }

    if (whole?.number === objectNumber) {
      places.set(objectNumber, whole.start);
    }
  }

  return { count: all.size, places, wrong };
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

/**
 * Whether a scan finds the same copy of each object that the parser read from that object's own entry. A copy read through a wrong offset
 * can change when the entries lead to no page, as the page is worth more, or when they are all wrong, as PDFium then scans the file.
 */
export const keepsPlaces = (
  { count, places, wrong }: IndexOffsets,
  read: ReturnType<typeof readEntries>,
  pages: number,
  scanned: ParsedDocument
) => {
  const canChange = !pages || wrong.size === count;

  return read.every(([objectNumber, entry]) => {
    const found = scanned.xref.get(objectNumber);

    if (entry.type === 'compressed') {
      return found?.type === 'compressed' && found.streamObjNum === entry.streamObjNum;
    }

    const place = places.get(objectNumber);

    return place === undefined || (canChange && wrong.has(objectNumber)) || (found?.type === 'uncompressed' && found.offset === place);
  });
};

/** Says how far the wrong offsets are from the objects a scan found, or undefined when it found none of those objects. */
export const wrongOffsetsWarning = ({ count, wrong }: IndexOffsets, scanned: ParsedDocument) => {
  const found = offsetsIn(scanned);
  const distances = [...wrong].flatMap(([objectNumber, offset]) => {
    const place = found.get(objectNumber);

    // The parser gives every offset from 2^53 - 1 up as that one, so how far off it is isn't known.
    return place === undefined ? [] : [offset < Number.MAX_SAFE_INTEGER ? offset - place : Number.NaN];
  });

  if (!distances.length) {
    return undefined;
  }

  const [distance] = distances;
  const isSame = new Set(distances).size === 1;
  const amount = Number.isNaN(distance) ? 'far' : plural(Math.abs(distance), 'byte');
  const fault = isSame ? `${amount} too ${distance < 0 ? 'low' : 'high'}` : 'wrong, by different amounts';
  const wrongCount = distances.length.toLocaleString('en-US');
  const others = wrong.size - distances.length;

  return [
    `Wrong offsets: ${wrongCount} of ${count.toLocaleString('en-US')} offsets in the cross-references ${distances.length === 1 ? 'is' : 'are'} ${fault}.`,
    'The inspector found the objects by scanning the file.',
    ...(others === 1 ? ['1 other offset is wrong too: its object is missing or in an object stream.'] : []),
    ...(others > 1 ? [`${plural(others, 'other offset')} are wrong too: their objects are missing or in object streams.`] : []),
  ].join(' ');
};
