import type { PdfArray, PdfDict, PdfObject, PdfRef as EngineRef } from '@libpdf/core';
import type { ParsedDocument, RebuildEntry, RebuildLimit, XRefEntry } from 'pdf-internals-viewer/inspection';

import { PdfRef, inspectionReadIndirect, inspectionReaderSkippedNumbers, inspectionRebuildScan } from 'pdf-internals-viewer/inspection';

import type { ByteRange, PdfiumRebuild, PdfObjectRecord } from './types';

import { errorMessage, isStream, refId } from './engine-objects.ts';
import {
  MAX_DECODED_BYTES,
  MAX_REBUILD_COMPARISONS,
  MAX_REBUILD_HEADERS,
  MAX_REBUILD_OBJECT_STREAMS,
  MAX_RECOVERY_TRAILERS,
  MAX_XREF_CONFLICT_WARNINGS,
} from './limits.ts';
import { entryText } from './xref-conflicts.ts';

/** What PDFium can't find without the `/XRefStm` entries it skips, which makes it rebuild the cross-references. */
type RebuildReason = PdfiumRebuild['reason'];

/** Why the check is incomplete: a limit of the scan, or too many copies to compare byte by byte. */
type CheckLimit = RebuildLimit | 'comparisons';

type UsedEntry = Exclude<XRefEntry, { type: 'free' }>;

interface Difference {
  objectNumber: number;
  /** The inspector's entry. A number the inspector has no object for is reported when an indexed object refers to it. */
  used?: UsedEntry;
  pdfium: RebuildEntry;
}

/** What PDFium reads differently after a rebuild, for a file where the inspector uses entries PDFium skips. */
export interface RebuildCheck {
  reason: RebuildReason;
  differences: Difference[];
  /** The catalogue PDFium reads, when the last trailer in the file names a different one. */
  root?: string;
  limited: CheckLimit[];
  error?: string;
}

/** PDFium's `kPageMaxNum`. A page tree `/Count` must be below it to be trusted. */
const PDFIUM_MAX_PAGES = 0xfffff;

type Resolve = (value: PdfObject | undefined) => PdfObject | undefined;

const isDict = (value: PdfObject | undefined): value is PdfDict => {
  return value?.type === 'dict' || value?.type === 'stream';
};

/** PDFium's `GetIntegerFor`: a number, or a reference to one, truncated. */
const integer = (value: PdfObject | undefined, resolve: Resolve) => {
  const direct = resolve(value);

  return direct?.type === 'number' ? Math.trunc(direct.value) : 0;
};

/** PDFium's `GetNodeType`: `/Type` decides, and a node without one is a branch when it has `/Kids`. */
const isBranch = (node: PdfDict) => {
  const type = node.getName('Type')?.value;

  return type === 'Pages' || (type !== 'Page' && node.has('Kids'));
};

/** Adds a node's unvisited branch kids to the walk, and says whether it has a leaf kid, which is a page. */
const queueKids = (node: PdfDict, resolve: Resolve, visited: Set<PdfDict>, nodes: PdfDict[]) => {
  const kids = resolve(node.get('Kids'));
  const length = kids?.type === 'array' ? kids.length : 0;

  for (let i = 0; i < length; i++) {
    const kid = resolve((kids as PdfArray).at(i));

    if (!isDict(kid) || visited.has(kid)) {
      continue;
    }

    if (!isBranch(kid)) {
      return true;
    }

    visited.add(kid);
    nodes.push(kid);
  }

  return false;
};

/**
 * Whether PDFium's page count is above zero, as `RetrievePageCount` and `CountPages` work it out: a root without `/Kids` is one
 * page, a node's `/Count` is trusted when it is in range, and otherwise its kids are walked. Each node is visited once.
 */
const hasPage = (pages: PdfDict, resolve: Resolve) => {
  if (!pages.has('Kids')) {
    return true;
  }

  const visited = new Set<PdfDict>([pages]);
  const nodes = [pages];

  for (let node = nodes.pop(); node; node = nodes.pop()) {
    const count = integer(node.get('Count'), resolve);

    if ((count > 0 && count < PDFIUM_MAX_PAGES) || queueKids(node, resolve, visited, nodes)) {
      return true;
    }
  }

  return false;
};

/** Whether PDFium has no entry for a number: it skips the number's entry, or that of the object stream the number is packed in. */
const skippedBy = (parsed: ParsedDocument, skipped: Set<number>) => {
  return (objectNumber: number) => {
    const entry = parsed.xref.get(objectNumber);

    return skipped.has(objectNumber) || (entry?.type === 'compressed' && skipped.has(entry.streamObjNum));
  };
};

/**
 * Why PDFium rebuilds this file's cross-references when the inspector doesn't: PDFium's `TryInit` needs the catalogue and a
 * page count above zero, and the entries it skips leave it without one of them. A file that fails without those entries too is
 * left alone, as the inspector can't read it either.
 */
const rebuildReason = (parsed: ParsedDocument, skips: (objectNumber: number) => boolean): RebuildReason | undefined => {
  const root = parsed.trailer.getRef('Root');

  if (!root) {
    return undefined;
  }

  if (skips(root.objectNumber)) {
    return 'root';
  }

  const inspector: Resolve = (value) => {
    return value?.type === 'ref' ? (parsed.getObject(value) ?? undefined) : value;
  };

  const pdfium: Resolve = (value) => {
    return value?.type === 'ref' && skips(value.objectNumber) ? undefined : inspector(value);
  };

  const catalogue = inspector(root);
  const pages = isDict(catalogue) ? catalogue.get('Pages') : undefined;
  const inspectorPages = inspector(pages);
  const pdfiumPages = pdfium(pages);

  if (!isDict(inspectorPages) || !hasPage(inspectorPages, inspector)) {
    return undefined;
  }

  return isDict(pdfiumPages) && hasPage(pdfiumPages, pdfium) ? undefined : 'pages';
};

/** Where an object's syntax starts: an xref offset may point at whitespace before it. */
const objectStart = (bytes: Uint8Array, offset: number) => {
  let at = offset;

  while (at < bytes.length && [0, 9, 10, 12, 13, 32].includes(bytes[at])) {
    at++;
  }

  return at;
};

const sameLocation = (bytes: Uint8Array, used: XRefEntry, pdfium: RebuildEntry) => {
  if (used.type === 'compressed' || pdfium.type === 'compressed') {
    return (
      used.type === pdfium.type &&
      used.type === 'compressed' &&
      pdfium.type === 'compressed' &&
      used.streamObjNum === pdfium.streamObjNum &&
      used.indexInStream === pdfium.indexInStream
    );
  }

  return used.type === 'uncompressed' && objectStart(bytes, used.offset) === objectStart(bytes, pdfium.offset);
};

/** The object at offset: its bytes from its "N G obj" to its end, or undefined when it doesn't parse. */
const objectBytes = (bytes: Uint8Array, offset: number, parsed: ParsedDocument) => {
  try {
    const start = objectStart(bytes, offset);
    const { end } = inspectionReadIndirect(bytes, start, (ref) => {
      const length = parsed.getObject(ref);

      return length?.type === 'number' ? length.value : null;
    });

    return end === undefined ? undefined : bytes.subarray(start, end);
  } catch {
    return undefined;
  }
};

/** Two copies at different offsets are the same object when their bytes match exactly, header included. */
const sameBytes = (bytes: Uint8Array, first: number, second: number, parsed: ParsedDocument) => {
  const a = objectBytes(bytes, first, parsed);
  const b = objectBytes(bytes, second, parsed);

  return (
    a !== undefined &&
    b?.length === a.length &&
    a.every((byte, i) => {
      return byte === b[i];
    })
  );
};

/** The stream objects the inspector parsed, so the scan skips their data by its real length. */
const streamRanges = (records: Iterable<PdfObjectRecord>) => {
  const ranges: ByteRange[] = [];

  for (const record of records) {
    if (record.stream && record.provenance.type === 'file') {
      ranges.push({ ...record.provenance.range });
    }
  }

  return ranges;
};

const inUse = (parsed: ParsedDocument) => {
  return new Map(
    [...parsed.xref].filter((item): item is [number, UsedEntry] => {
      return item[1].type !== 'free';
    })
  );
};

/** The numbers to check: those the inspector has in use, and those its objects refer to but it has no object for. */
const trackedNumbers = (used: Map<number, UsedEntry>, records: PdfObjectRecord[]) => {
  const tracked = new Set(used.keys());

  for (const record of records) {
    for (const id of record.references) {
      tracked.add(Number.parseInt(id, 10));
    }
  }

  return tracked;
};

/** An object stream PDFium's scan finds: the inspector's copy when the cross-references point there, otherwise a fresh parse. */
const objectStreamAt = (bytes: Uint8Array, parsed: ParsedDocument) => {
  return (objectNumber: number, offset: number) => {
    const entry = parsed.xref.get(objectNumber);
    const object =
      entry?.type === 'uncompressed' && objectStart(bytes, entry.offset) === offset
        ? (parsed.getObject(PdfRef.of(objectNumber, entry.generation)) ?? undefined)
        : inspectionReadIndirect(bytes, offset, (ref) => {
            const length = parsed.getObject(ref);

            return length?.type === 'number' ? length.value : null;
          }).value;

    return isStream(object) ? object : null;
  };
};

interface Compare {
  bytes: Uint8Array;
  parsed: ParsedDocument;
  skips: (objectNumber: number) => boolean;
  rebuilt: Map<number, RebuildEntry>;
  used: Map<number, UsedEntry>;
}

/** Two uncompressed copies with the same bytes, while comparisons remain. */
const identical = (compare: Compare, used: UsedEntry | undefined, pdfium: RebuildEntry, budget: () => boolean) => {
  return (
    used?.type === 'uncompressed' &&
    pdfium.type === 'uncompressed' &&
    budget() &&
    sameBytes(compare.bytes, used.offset, pdfium.offset, compare.parsed)
  );
};

/** Packed objects whose object stream PDFium reads a different copy of: the same index then holds a different object. */
const inChangedStreams = (found: Difference[], packed: Difference[]) => {
  const streams = new Set(
    found.map(({ objectNumber }) => {
      return objectNumber;
    })
  );

  return packed.filter(({ pdfium }) => {
    return pdfium.type === 'compressed' && streams.has(pdfium.streamObjNum);
  });
};

/** The objects PDFium reads differently, and whether there were too many copies to compare byte by byte. */
const differences = (compare: Compare, tracked: Set<number>) => {
  const found: Difference[] = [];
  const packed: Difference[] = [];
  let compared = 0;
  const budget = () => {
    return compared++ < MAX_REBUILD_COMPARISONS;
  };

  for (const objectNumber of tracked) {
    const used = compare.used.get(objectNumber);
    // Numbers the scan doesn't find keep the entries PDFium read before the rebuild.
    const pdfium = compare.rebuilt.get(objectNumber) ?? (used && !compare.skips(objectNumber) ? used : undefined);

    if (!pdfium) {
      continue;
    }

    if (used && sameLocation(compare.bytes, used, pdfium)) {
      packed.push({ objectNumber, pdfium, used });
    } else if (!identical(compare, used, pdfium, budget)) {
      found.push({ objectNumber, pdfium, used });
    }
  }

  return {
    found: [...found, ...inChangedStreams(found, packed)].sort((a, b) => {
      return a.objectNumber - b.objectNumber;
    }),
    tooMany: compared > MAX_REBUILD_COMPARISONS,
  };
};

/**
 * PDFium skips some `/XRefStm` entries the inspector uses: the oldest section's, those in a cross-reference stream, and those
 * whose number the same section's table marks free with a non-zero generation. When that leaves it without the catalogue or a
 * page, it rebuilds the cross-references by scanning the file, and the last copy of each object wins. This reports the objects
 * it would then read differently. Normal hybrid files, where the rebuild finds the objects the entries give, report none.
 */
export const pdfiumRebuild = function pdfiumRebuild(
  bytes: Uint8Array,
  parsed: ParsedDocument,
  records: Iterable<PdfObjectRecord>
): RebuildCheck | undefined {
  const skipped = new Set(inspectionReaderSkippedNumbers());

  if (!skipped.size) {
    return undefined;
  }

  const skips = skippedBy(parsed, skipped);
  const reason = rebuildReason(parsed, skips);

  if (!reason) {
    return undefined;
  }

  try {
    const list = [...records];
    const used = inUse(parsed);
    const tracked = trackedNumbers(used, list);
    const scan = inspectionRebuildScan(bytes, streamRanges(list), tracked, objectStreamAt(bytes, parsed), {
      decodedBytes: MAX_DECODED_BYTES,
      headers: MAX_REBUILD_HEADERS,
      objectStreams: MAX_REBUILD_OBJECT_STREAMS,
    });
    const root = parsed.trailer.getRef('Root') as EngineRef;
    const pdfiumRoot =
      scan.root && scan.root.objectNumber !== root.objectNumber
        ? refId(PdfRef.of(scan.root.objectNumber, scan.root.generation))
        : undefined;
    const { found, tooMany } = differences({ bytes, parsed, rebuilt: scan.entries, skips, used }, tracked);

    return {
      differences: found,
      limited: tooMany ? [...scan.limited, 'comparisons'] : scan.limited,
      reason,
      ...(pdfiumRoot ? { root: pdfiumRoot } : {}),
    };
  } catch (error) {
    return { differences: [], error: errorMessage(error), limited: [], reason };
  }
};

const LIMIT_TEXT: Record<CheckLimit, string> = {
  comparisons: `it reached the inspection limit of ${MAX_REBUILD_COMPARISONS.toLocaleString('en-US')} byte comparisons, so some copies listed may be identical`,
  decodedBytes: `it reached the inspection limit of ${MAX_DECODED_BYTES / 1024 / 1024} MiB of decoded object streams`,
  headers: `it reached the inspection limit of ${MAX_REBUILD_HEADERS.toLocaleString('en-US')} object headers`,
  objectStreams: `it reached the inspection limit of ${MAX_REBUILD_OBJECT_STREAMS.toLocaleString('en-US')} object streams`,
  trailers: `it reached the inspection limit of ${MAX_RECOVERY_TRAILERS.toLocaleString('en-US')} trailers`,
  unreadable: 'the inspector could not read an object stream that PDFium may read, and read no more object streams after it',
};

const REASON_TEXT: Record<RebuildReason, string> = {
  pages: 'any page',
  root: 'the catalogue',
};

const generationOf = (entry: XRefEntry | RebuildEntry) => {
  return entry.type === 'compressed' ? 0 : entry.generation;
};

const differenceId = ({ objectNumber, pdfium, used }: Difference) => {
  return `${objectNumber} ${generationOf(used ?? pdfium)}`;
};

const differenceWarning = (reason: RebuildReason, difference: Difference) => {
  const { pdfium, used } = difference;

  return (
    `Object ${differenceId(difference)}: PDFium reads ${used ? 'a different object for this number' : 'an object for this number, and the inspector has none'}. ` +
    `Without the /XRefStm entries it skips, PDFium can't find ${REASON_TEXT[reason]}, so it rebuilds the cross-references ` +
    `by scanning the file and takes the last copy, at ${entryText(pdfium)}${pdfium.type === 'compressed' && used?.type === 'compressed' ? ' in a different copy of that object stream' : ''}.` +
    (used ? ` The inspector uses the cross-reference entry, ${entryText(used)}.` : '')
  );
};

/** The warnings after the listed differences: how many more there are, another catalogue, and why the check is incomplete. */
const summaryWarnings = (check: RebuildCheck, unlisted: number) => {
  return [
    ...(unlisted
      ? [`PDFium rebuild: ${unlisted.toLocaleString('en-US')} more object numbers that PDFium reads differently are not listed.`]
      : []),
    ...(check.root
      ? [
          `PDFium rebuild: after the rebuild, PDFium reads object ${check.root} as the catalogue, because the last trailer in the file names it.`,
        ]
      : []),
    ...check.limited.map((limit) => {
      return `PDFium rebuild: the check for objects that PDFium reads differently is incomplete, because ${LIMIT_TEXT[limit]}.`;
    }),
    ...(check.error ? [`PDFium rebuild: the check for objects that PDFium reads differently stopped: ${check.error}`] : []),
  ];
};

const isQuiet = (check: RebuildCheck | undefined): check is undefined => {
  return !check || (!check.differences.length && !check.root && !check.limited.length && !check.error);
};

/** Document warnings for a PDFium rebuild check, and the summary the Actions report reads. Quiet when PDFium reads the same objects. */
export const pdfiumRebuildReport = function pdfiumRebuildReport(check: RebuildCheck | undefined): {
  warnings: string[];
  summary?: PdfiumRebuild;
} {
  if (isQuiet(check)) {
    return { warnings: [] };
  }

  const listed = check.differences.slice(0, MAX_XREF_CONFLICT_WARNINGS);
  const warnings = [
    ...listed.map((difference) => {
      return differenceWarning(check.reason, difference);
    }),
    ...summaryWarnings(check, check.differences.length - listed.length),
  ];
  const limited = check.limited.length > 0 || check.error !== undefined;

  return {
    summary: {
      count: check.differences.length,
      ids: listed.map(differenceId),
      reason: check.reason,
      ...(check.root ? { root: check.root } : {}),
      ...(limited ? { limited: true as const } : {}),
    },
    warnings,
  };
};
