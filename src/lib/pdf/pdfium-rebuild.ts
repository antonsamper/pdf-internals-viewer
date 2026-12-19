import type { PdfArray, PdfDict, PdfObject, PdfRef as EngineRef } from '@libpdf/core';
import type { ParsedDocument, RebuildEntry, RebuildLimit, XRefEntry, XRefStmFault } from 'pdf-internals-viewer/inspection';

import {
  PdfRef,
  inspectionEncryptedObjectStreams,
  inspectionReadIndirect,
  inspectionReaderEntry,
  inspectionReaderSkippedNumbers,
  inspectionPdfiumMaxXRefSize,
  inspectionReaderXRefStmFailure,
  inspectionRebuildScan,
} from 'pdf-internals-viewer/inspection';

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

/** Why PDFium reads objects the inspector doesn't. */
type RebuildReason = PdfiumRebuild['reason'];

/**
 * Why the check is incomplete: a limit of the scan, too many copies to compare byte by byte, or a cross-reference section
 * the inspector couldn't parse, which may hold the entry PDFium keeps for the catalogue.
 */
type CheckLimit = RebuildLimit | 'comparisons' | 'sections';

type UsedEntry = Exclude<XRefEntry, { type: 'free' }>;

/** The file the check reads: its bytes, the inspector's parse and the records it indexed. */
interface RebuildFile {
  bytes: Uint8Array;
  parsed: ParsedDocument;
  records: Iterable<PdfObjectRecord>;
}

interface Difference {
  objectNumber: number;
  /** The inspector's entry. A number the inspector has no object for is reported when an indexed object refers to it. */
  used?: UsedEntry;
  pdfium: RebuildEntry;
}

/** What PDFium reads differently after it rebuilds the cross-references, or keeps an older entry for the catalogue. */
export interface RebuildCheck {
  reason: RebuildReason;
  differences: Difference[];
  /** The catalogue PDFium reads, when the last trailer in the file names a different one. */
  root?: string;
  /**
   * The trailer's catalogue number, when PDFium reads another copy of it than the inspector and the last trailer names it
   * too: the cross-references give it no in-use entry, PDFium keeps a free entry for it or an in-use entry with a higher
   * generation, or PDFium keeps an entry from an `/XRefStm` stream the inspector can't parse. Also set when PDFium fails to
   * load an `/XRefStm` stream and the rebuild reads another copy of the catalogue.
   */
  catalogue?: number;
  /** The generation of the free entry PDFium keeps for the catalogue, when it keeps one although the inspector has an in-use entry. */
  freed?: number;
  /** The generation of the in-use entry PDFium keeps for the catalogue over the inspector's, when that entry doesn't lead to it. */
  outranked?: number;
  /** The `/XRefStm` stream PDFium fails to load, which makes it rebuild the cross-references: its offset and why. */
  xrefStm?: { offset: number; fault: XRefStmFault };
  /** Set when the rebuild passes over object streams, because they're encrypted and PDFium rebuilds before it decrypts the file. */
  encrypted?: true;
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

/**
 * Reads an object stream PDFium finds before it decrypts the file: the inspector's copy when the cross-references point there,
 * otherwise a fresh parse. Null when the file's object streams are encrypted, as PDFium can't read them then.
 */
const objectStreamAt = (bytes: Uint8Array, parsed: ParsedDocument) => {
  if (inspectionEncryptedObjectStreams(parsed.securityHandler)) {
    return null;
  }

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

/** Runs PDFium's rebuild scan over the file and lists the objects it would read differently. */
const rebuildCheck = (
  { bytes, parsed, records }: RebuildFile,
  reason: RebuildReason,
  skips: (objectNumber: number) => boolean,
  catalogue?: number
): RebuildCheck => {
  try {
    const list = [...records];
    const used = inUse(parsed);
    const tracked = trackedNumbers(used, list);

    if (catalogue !== undefined) {
      tracked.add(catalogue);
    }

    const scan = inspectionRebuildScan(bytes, streamRanges(list), tracked, objectStreamAt(bytes, parsed), {
      decodedBytes: MAX_DECODED_BYTES,
      headers: MAX_REBUILD_HEADERS,
      objectStreams: MAX_REBUILD_OBJECT_STREAMS,
    });
    const root = parsed.trailer.getRef('Root') as EngineRef | undefined;
    const pdfiumRoot =
      scan.root && scan.root.objectNumber !== root?.objectNumber
        ? refId(PdfRef.of(scan.root.objectNumber, scan.root.generation))
        : undefined;
    const { found, tooMany } = differences({ bytes, parsed, rebuilt: scan.entries, skips, used }, tracked);

    return {
      differences: found,
      limited: tooMany ? [...scan.limited, 'comparisons'] : scan.limited,
      reason,
      ...(scan.skippedStreams ? { encrypted: true as const } : {}),
      ...(pdfiumRoot ? { root: pdfiumRoot } : {}),
    };
  } catch (error) {
    return { differences: [], error: errorMessage(error), limited: [], reason };
  }
};

const generationOf = (entry: XRefEntry | RebuildEntry) => {
  return entry.type === 'compressed' ? 0 : entry.generation;
};

/** Whether the object at an offset is the numbered object, as PDFium checks before it uses an entry. */
const holdsObject = (bytes: Uint8Array, offset: number, objectNumber: number) => {
  try {
    return inspectionReadIndirect(bytes, objectStart(bytes, offset)).objNum === objectNumber;
  } catch {
    return false;
  }
};

/** Whether PDFium reads the object through the entry it keeps: an in-use entry whose offset holds the object, or a packed one. */
const keptEntry = (bytes: Uint8Array, objectNumber: number, kept: XRefEntry | undefined): kept is UsedEntry => {
  return kept?.type === 'compressed' || (kept?.type === 'uncompressed' && holdsObject(bytes, kept.offset, objectNumber));
};

/** Whether a check is complete and names no other catalogue, so a catalogue the scan doesn't find means PDFium can't open the file. */
const settled = (check: RebuildCheck) => {
  return !check.root && !check.limited.length && !check.error;
};

/**
 * For a catalogue the cross-references give no in-use entry, what PDFium reads instead. PDFium may still have an entry: it
 * ignores an xref table's free entry with generation 0 and the `/XRefStm` entries it skips, and then keeps an older entry,
 * and it reads `/XRefStm` streams the inspector can't parse. Otherwise it rebuilds the cross-references by scanning the file.
 * When the scan finds no catalogue either, PDFium can't open the file, and the check stays quiet.
 */
const catalogueWithoutEntry = (
  file: RebuildFile,
  catalogue: number,
  skips: (objectNumber: number) => boolean
): RebuildCheck | undefined => {
  const { complete, entry: kept, unparsed } = inspectionReaderEntry(catalogue);

  if (complete && keptEntry(file.bytes, catalogue, kept)) {
    return {
      catalogue,
      differences: [{ objectNumber: catalogue, pdfium: kept }],
      limited: [],
      reason: unparsed ? 'unparsed-root' : 'older-root',
    };
  }

  const check = rebuildCheck(file, 'unlisted-root', skips, catalogue);
  const limited: CheckLimit[] = complete ? check.limited : [...check.limited, 'sections'];
  const found = check.differences.some(({ objectNumber }) => {
    return objectNumber === catalogue;
  });

  if (!found && settled({ ...check, limited })) {
    return undefined;
  }

  // When the last trailer in the file names another catalogue, PDFium reads that one, and the copy found for this number is
  // only an object PDFium reads differently.
  return { ...check, limited, ...(check.root ? {} : { catalogue }) };
};

const isQuiet = (check: RebuildCheck | undefined): check is undefined => {
  return !check || (!check.differences.length && !check.root && !check.limited.length && !check.error);
};

/**
 * The copy PDFium reads through the catalogue entry it keeps instead of the inspector's: one from an `/XRefStm` stream the
 * inspector can't parse, or an in-use one with a higher generation. A copy at the inspector's entry, or one whose bytes match
 * it exactly, is the same catalogue.
 */
const keptCopy = (
  file: RebuildFile,
  catalogue: number,
  kept: UsedEntry,
  { limited, reason }: { limited: CheckLimit[]; reason: 'unparsed-root' | 'generation-root' }
): RebuildCheck | undefined => {
  const used = file.parsed.xref.get(catalogue) as UsedEntry;
  const same =
    sameLocation(file.bytes, used, kept) ||
    (used.type === 'uncompressed' && kept.type === 'uncompressed' && sameBytes(file.bytes, used.offset, kept.offset, file.parsed));

  return same ? undefined : { catalogue, differences: [{ objectNumber: catalogue, pdfium: kept, used }], limited, reason };
};

/** What PDFium reads after it rebuilds the cross-references because the entry it keeps doesn't lead to the catalogue. */
const keptRebuild = (
  file: RebuildFile,
  catalogue: number,
  skips: (objectNumber: number) => boolean,
  { kept, reason, limited }: { kept?: XRefEntry; reason: RebuildReason; limited: CheckLimit[] }
): RebuildCheck | undefined => {
  const check = rebuildCheck(file, reason, skips, catalogue);

  if (isQuiet(check)) {
    return undefined;
  }

  return {
    ...check,
    limited: [...check.limited, ...limited],
    ...(kept?.type === 'free' ? { freed: kept.generation } : {}),
    ...(kept && reason === 'generation-rebuild' ? { outranked: generationOf(kept) } : {}),
    ...(check.root ? {} : { catalogue }),
  };
};

/**
 * What PDFium reads through an in-use catalogue entry it keeps from a section the inspector parsed: the copy that entry gives
 * when its generation is higher than the inspector's, or a rebuild when the entry doesn't lead to the catalogue. Equal
 * generations leave the inspector's entry in place. PDFium may then still keep another in-use entry, such as the table entry
 * of a hybrid section that the inspector passes over because it can't hold an object, which the conflict warnings cover.
 */
const outrankingEntry = (
  file: RebuildFile,
  catalogue: number,
  skips: (objectNumber: number) => boolean,
  { kept, limited }: { kept: UsedEntry; limited: CheckLimit[] }
): RebuildCheck | undefined => {
  if (generationOf(kept) <= generationOf(file.parsed.xref.get(catalogue) as UsedEntry)) {
    return undefined;
  }

  return keptEntry(file.bytes, catalogue, kept)
    ? keptCopy(file, catalogue, kept, { limited, reason: 'generation-root' })
    : keptRebuild(file, catalogue, skips, { kept, limited, reason: 'generation-rebuild' });
};

/**
 * For a catalogue the inspector has an in-use entry for, what PDFium reads when it keeps another entry. PDFium reads the
 * sections oldest first and doesn't let an in-use entry replace a free or in-use one with a higher generation, so an entry it
 * reads first can outlast the in-use one the inspector uses. It also reads `/XRefStm` streams the inspector can't parse,
 * whose entry may mark the catalogue free or point to another copy. PDFium reads the copy an in-use entry it keeps gives,
 * and when the entry doesn't lead to the catalogue, it rebuilds the cross-references by scanning the file. The check stays
 * quiet when PDFium keeps the inspector's entry, an entry for the same copy, or another in-use entry from a section the
 * inspector parsed with no higher generation, and when the rebuild reads the same objects as the inspector.
 */
const keptCatalogue = (file: RebuildFile, catalogue: number, skips: (objectNumber: number) => boolean): RebuildCheck | undefined => {
  const { complete, entry: kept, unparsed } = inspectionReaderEntry(catalogue);
  const limited: CheckLimit[] = complete ? [] : ['sections'];

  if (unparsed && keptEntry(file.bytes, catalogue, kept)) {
    return keptCopy(file, catalogue, kept, { limited, reason: 'unparsed-root' });
  }

  if (unparsed || kept?.type === 'free') {
    return keptRebuild(file, catalogue, skips, { kept, limited, reason: unparsed ? 'unparsed-rebuild' : 'freed-root' });
  }

  return kept ? outrankingEntry(file, catalogue, skips, { kept, limited }) : undefined;
};

type XRefStmFailure = NonNullable<ReturnType<typeof inspectionReaderXRefStmFailure>>;

/** Whether the inspector has an in-use cross-reference entry for a number. */
const hasEntry = (parsed: ParsedDocument, objectNumber: number) => {
  const entry = parsed.xref.get(objectNumber);

  return entry !== undefined && entry.type !== 'free';
};

/**
 * The check for a catalogue the cross-references give no in-use entry and the scan doesn't find. PDFium then has none and
 * can't open the file, so the objects it would read don't matter. But a scan that passes over encrypted object streams may
 * miss one PDFium read an entry for before the rebuild, which it keeps.
 */
const catalogueNotFound = (
  file: RebuildFile,
  catalogue: number,
  check: RebuildCheck,
  failure: XRefStmFailure
): RebuildCheck | undefined => {
  if (!check.encrypted) {
    return undefined;
  }

  const { complete, entry: kept } = failure.entry(catalogue);

  if (complete && keptEntry(file.bytes, catalogue, kept)) {
    return { ...check, catalogue, differences: [...check.differences, { objectNumber: catalogue, pdfium: kept }] };
  }

  return complete && inspectionReaderEntry(catalogue).complete ? undefined : { ...check, limited: [...check.limited, 'sections'] };
};

/**
 * What PDFium reads after it fails to load an `/XRefStm` stream and rebuilds the cross-references. A different copy of the
 * trailer's catalogue is reported as the catalogue.
 */
const xrefStmRebuild = (file: RebuildFile, failure: XRefStmFailure, skips: (objectNumber: number) => boolean): RebuildCheck | undefined => {
  const catalogue = file.parsed.trailer.getRef('Root')?.objectNumber;
  const check = rebuildCheck(file, 'xrefstm-rebuild', skips, catalogue);

  if (catalogue === undefined) {
    return check;
  }

  const found = check.differences.some(({ objectNumber }) => {
    return objectNumber === catalogue;
  });

  if (found) {
    return check.root ? check : { ...check, catalogue };
  }

  return !hasEntry(file.parsed, catalogue) && settled(check) ? catalogueNotFound(file, catalogue, check, failure) : check;
};

/**
 * The objects PDFium reads differently from the inspector because it rebuilds the cross-references, or keeps an entry the
 * inspector doesn't. PDFium rebuilds them when it fails to load the `/XRefStm` stream of an xref table section other than
 * the oldest, whether or not the inspector could parse that stream. Otherwise it skips some `/XRefStm` entries the inspector
 * uses: the oldest section's, those in a cross-reference stream, and those whose number the same section's table marks free
 * with a non-zero generation. When that leaves it without the catalogue or a page, it rebuilds the cross-references by
 * scanning the file, and the last copy of each object wins. A catalogue the cross-references give no in-use entry has the
 * same effect, and so does an in-use one whose entry PDFium keeps free because of its generation rules or an `/XRefStm`
 * stream the inspector can't parse. The same rules can leave PDFium an in-use entry with a higher generation, and such a
 * stream can give it another entry, for the catalogue. Normal files, where PDFium finds the objects the entries give, report
 * none.
 */
export const pdfiumRebuild = function pdfiumRebuild(
  bytes: Uint8Array,
  parsed: ParsedDocument,
  records: Iterable<PdfObjectRecord>
): RebuildCheck | undefined {
  const root = parsed.trailer.getRef('Root');
  const skipped = new Set(inspectionReaderSkippedNumbers());
  const skips = skippedBy(parsed, skipped);
  const xrefStm = inspectionReaderXRefStmFailure(bytes, objectStreamAt(bytes, parsed), { decodedBytes: MAX_DECODED_BYTES });

  // PDFium rebuilds as soon as it fails to load an /XRefStm stream, before any of the entry rules below apply.
  if (xrefStm) {
    const check = xrefStmRebuild({ bytes, parsed, records }, xrefStm, skips);

    return isQuiet(check) ? undefined : { ...check, xrefStm: { fault: xrefStm.fault, offset: xrefStm.offset } };
  }

  if (root && !hasEntry(parsed, root.objectNumber)) {
    return catalogueWithoutEntry({ bytes, parsed, records }, root.objectNumber, skips);
  }

  const reason = skipped.size ? rebuildReason(parsed, skips) : undefined;

  if (reason) {
    return rebuildCheck({ bytes, parsed, records }, reason, skips);
  }

  return root ? keptCatalogue({ bytes, parsed, records }, root.objectNumber, skips) : undefined;
};

const LIMIT_TEXT: Record<CheckLimit, string> = {
  comparisons: `it reached the inspection limit of ${MAX_REBUILD_COMPARISONS.toLocaleString('en-US')} byte comparisons, so some copies listed may be identical`,
  decodedBytes: `it reached the inspection limit of ${MAX_DECODED_BYTES / 1024 / 1024} MiB of decoded object streams`,
  headers: `it reached the inspection limit of ${MAX_REBUILD_HEADERS.toLocaleString('en-US')} object headers`,
  objectStreams: `it reached the inspection limit of ${MAX_REBUILD_OBJECT_STREAMS.toLocaleString('en-US')} object streams`,
  sections:
    'the inspector could not parse a cross-reference section that PDFium may read, which may change the entry PDFium keeps for the catalogue',
  trailers: `it reached the inspection limit of ${MAX_RECOVERY_TRAILERS.toLocaleString('en-US')} trailers`,
  unreadable: 'the inspector could not read an object stream that PDFium may read, and read no more object streams after it',
};

const REASON_TEXT: Record<'pages' | 'root', string> = {
  pages: 'any page',
  root: 'the catalogue',
};

/** Why PDFium fails to load an `/XRefStm` stream, as the end of a sentence. */
const XREFSTM_FAULT_TEXT: Record<XRefStmFault, string> = {
  missing: 'no object starts at that offset',
  'object-number': 'its object number is 0',
  prev: 'its /Prev is negative',
  size: `its /Size is negative or above ${inspectionPdfiumMaxXRefSize.toLocaleString('en-US')}`,
  stream: "the object there isn't a stream",
  'width-sum': 'its /W widths overflow a 32-bit total, as PDFium reads a negative width as a large unsigned number',
  widths: "its /W isn't an array of at least three widths",
};

/** Why PDFium rebuilds, as the start of a sentence that ends with what it then reads. */
const rebuildCause = (reason: RebuildReason) => {
  if (reason === 'xrefstm-rebuild') {
    return "PDFium can't load an /XRefStm stream, so it rebuilds the cross-references by scanning the file";
  }

  if (reason === 'freed-root') {
    return "PDFium keeps an entry that marks the catalogue free, as it doesn't let an in-use entry replace a free one with a higher generation, so it rebuilds the cross-references by scanning the file";
  }

  if (reason === 'unparsed-rebuild') {
    return `${UNPARSED_REBUILD}, so it rebuilds the cross-references by scanning the file`;
  }

  if (reason === 'generation-rebuild') {
    return `${GENERATION_REBUILD}, so it rebuilds the cross-references by scanning the file`;
  }

  return reason === 'pages' || reason === 'root'
    ? `Without the /XRefStm entries it skips, PDFium can't find ${REASON_TEXT[reason]}, so it rebuilds the cross-references by scanning the file`
    : 'The cross-references give the catalogue no in-use entry, so PDFium rebuilds them by scanning the file';
};

/** The copy a rebuild reads: in an encrypted file it reads no object streams. */
const lastCopy = (check: RebuildCheck) => {
  return check.encrypted ? 'the last copy outside an object stream' : 'the last copy';
};

/** Why a rebuild in an encrypted file reads no object streams, as a sentence after the one naming the copy, or nothing. */
const encryptedScan = (check: RebuildCheck) => {
  return check.encrypted ? ' PDFium scans the file before it decrypts it, so it reads no objects from the encrypted object streams.' : '';
};

/** Why PDFium rebuilds when it keeps the catalogue entry of an `/XRefStm` stream the inspector can't parse. */
const UNPARSED_REBUILD =
  "PDFium keeps the catalogue entry of an /XRefStm stream the inspector couldn't parse, and that entry doesn't lead to the catalogue";

/** Why PDFium rebuilds when it keeps an in-use catalogue entry with a higher generation than the inspector's. */
const GENERATION_REBUILD =
  "PDFium keeps an in-use catalogue entry with a higher generation than the inspector's, and that entry doesn't lead to the catalogue";

/**
 * Whether the rebuild finds no copy of a packed object. The scan adds no packed entries from encrypted object streams, so a
 * packed entry in that case is one the inspector or PDFium read before the rebuild.
 */
const onlyPacked = (check: RebuildCheck, pdfium: RebuildEntry) => {
  return check.encrypted === true && pdfium.type === 'compressed';
};

/** Whether PDFium may have no catalogue after the rebuild, because the copy the inspector uses is only in an encrypted object stream. */
const withoutCatalogue = (check: RebuildCheck, { pdfium, used }: Difference): PdfiumRebuild['withoutCatalogue'] => {
  if (!used || !onlyPacked(check, pdfium)) {
    return undefined;
  }

  return check.reason === 'xrefstm-rebuild' || check.limited.length || check.error ? 'possible' : 'certain';
};

/** The copy of the catalogue a rebuild reads, as the end of a sentence that starts with why it rebuilds. */
const rebuiltCatalogue = (check: RebuildCheck, pdfium: RebuildEntry) => {
  if (!onlyPacked(check, pdfium)) {
    return `and reads ${lastCopy(check)} with the highest generation, at ${entryText(pdfium)}`;
  }

  const incomplete = check.limited.length > 0 || check.error !== undefined;
  const copy = incomplete
    ? 'and the inspector found no copy outside an object stream for it to read'
    : 'and finds no copy outside an object stream';

  if (check.reason === 'xrefstm-rebuild') {
    return `${copy}. If it read the entry, ${entryText(pdfium)}, before the stream failed to load, it keeps that entry, which now leads to a different copy of that object stream. ${incomplete ? 'With neither,' : 'Otherwise'} it has no catalogue and can't open the file`;
  }

  return `${copy}. ${incomplete ? 'Without one, PDFium' : 'It then'} has no catalogue and can't open the file`;
};

/** How PDFium comes to read another copy of a catalogue the inspector has an in-use entry for, as the start of a sentence. */
const keptCause = (check: RebuildCheck, used: UsedEntry, pdfium: RebuildEntry) => {
  if (check.reason === 'unparsed-root') {
    return `An /XRefStm stream the inspector couldn't parse gives the catalogue another entry, which PDFium keeps, at ${entryText(pdfium)}`;
  }

  if (check.reason === 'generation-root') {
    return `It keeps an in-use entry it reads first, with generation ${generationOf(pdfium)}, and doesn't let the in-use entry, generation ${generationOf(used)}, replace it, so it reads the copy the first entry gives, at ${entryText(pdfium)}`;
  }

  if (check.reason === 'xrefstm-rebuild') {
    return `It can't load an /XRefStm stream, so it rebuilds the cross-references by scanning the file ${rebuiltCatalogue(check, pdfium)}`;
  }

  if (check.reason === 'generation-rebuild') {
    return `It keeps an in-use entry it reads first, with generation ${check.outranked}, and doesn't let the in-use entry, generation ${generationOf(used)}, replace it. That entry doesn't lead to the catalogue, so it rebuilds the cross-references by scanning the file ${rebuiltCatalogue(check, pdfium)}`;
  }

  const kept =
    check.freed === undefined
      ? "gives the catalogue an entry that doesn't lead to it"
      : `marks the catalogue free with generation ${check.freed}`;

  return check.reason === 'unparsed-rebuild'
    ? `An /XRefStm stream the inspector couldn't parse ${kept}, and PDFium keeps that entry, so it rebuilds the cross-references by scanning the file ${rebuiltCatalogue(check, pdfium)}`
    : `It keeps an entry that marks the catalogue free with generation ${check.freed} and doesn't let the in-use entry, generation ${generationOf(used)}, replace it, so it rebuilds the cross-references by scanning the file ${rebuiltCatalogue(check, pdfium)}`;
};

/** The warning for a catalogue the inspector has an in-use entry for, when PDFium reads another copy, which the inspector doesn't index. */
const keptWarning = (check: RebuildCheck, difference: Difference & { used: UsedEntry }) => {
  const different = onlyPacked(check, difference.pdfium) ? 'a different catalogue, or none' : 'a different catalogue';

  return (
    `Object ${differenceId(difference)}: PDFium reads ${different}. ${keptCause(check, difference.used, difference.pdfium)}.` +
    `${encryptedScan(check)} The inspector uses the cross-reference entry, ${entryText(difference.used)}.`
  );
};

/** How PDFium reads a catalogue the cross-references give no in-use entry, as a sentence. */
const CATALOGUE_READ: Partial<Record<RebuildReason, string>> = {
  'older-root': "PDFium doesn't apply the entry that marks it free and reads an older entry",
  'unparsed-root': "PDFium reads the entry an /XRefStm stream the inspector couldn't parse gives it",
};

/** The warning for the catalogue itself, when the cross-references give it no in-use entry. */
const catalogueWarning = (check: RebuildCheck, difference: Difference) => {
  const rebuilt = onlyPacked(check, difference.pdfium)
    ? 'finds no copy outside an object stream and keeps the entry it read before'
    : `reads ${lastCopy(check)}`;
  const read =
    CATALOGUE_READ[check.reason] ??
    `PDFium rebuilds the cross-references by scanning the file${onlyPacked(check, difference.pdfium) ? ',' : ' and'} ${rebuilt}`;

  return `Object ${differenceId(difference)}: the cross-references give the catalogue no in-use entry, so the inspector reads none. ${read}, at ${entryText(difference.pdfium)}.${encryptedScan(check)}`;
};

const differenceId = ({ objectNumber, pdfium, used }: Difference) => {
  return `${objectNumber} ${generationOf(used ?? pdfium)}`;
};

/** Whether PDFium may have no object for a packed number: an `/XRefStm` stream it can't load stops it part-way through the entries. */
const mayBeUnread = (check: RebuildCheck, { pdfium }: Difference) => {
  return check.reason === 'xrefstm-rebuild' && onlyPacked(check, pdfium);
};

/** What PDFium reads after the rebuild, as the end of a sentence that starts with why it rebuilds. */
const rebuiltCopy = (check: RebuildCheck, difference: Difference) => {
  const { pdfium, used } = difference;

  if (mayBeUnread(check, difference)) {
    return `and finds no copy outside an object stream. If it read the entry, ${entryText(pdfium)}, before the stream failed to load, it keeps that entry, which now leads to a different copy of that object stream. Otherwise it has no object for this number.`;
  }

  if (onlyPacked(check, pdfium)) {
    return `and keeps the entry it read before, ${entryText(pdfium)}, which now leads to a different copy of that object stream.`;
  }

  return (
    `and takes ${lastCopy(check)}, at ${entryText(pdfium)}${pdfium.type === 'compressed' && used?.type === 'compressed' ? ' in a different copy of that object stream' : ''}.` +
    encryptedScan(check)
  );
};

const differenceWarning = (check: RebuildCheck, difference: Difference) => {
  const { used } = difference;
  const different = `a different object for this number${mayBeUnread(check, difference) ? ', or none' : ''}`;

  return (
    `Object ${differenceId(difference)}: PDFium reads ${used ? different : 'an object for this number, and the inspector has none'}. ` +
    `${rebuildCause(check.reason)} ${rebuiltCopy(check, difference)}` +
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

/** What the Actions report reads from a check: the catalogue and the other objects PDFium reads differently. */
const rebuildSummary = (
  check: RebuildCheck,
  catalogue: Difference | undefined,
  others: Pick<PdfiumRebuild, 'count' | 'ids'>
): PdfiumRebuild => {
  const limited = check.limited.length > 0 || check.error !== undefined;
  const without = catalogue && withoutCatalogue(check, catalogue);

  return {
    ...others,
    reason: check.reason,
    ...(catalogue ? { catalogue: differenceId(catalogue) } : {}),
    ...(without ? { withoutCatalogue: without } : {}),
    ...(check.root ? { root: check.root } : {}),
    ...(limited ? { limited: true as const } : {}),
  };
};

/** Document warnings for a PDFium rebuild check, and the summary the Actions report reads. Quiet when PDFium reads the same objects. */
export const pdfiumRebuildReport = function pdfiumRebuildReport(check: RebuildCheck | undefined): {
  warnings: string[];
  summary?: PdfiumRebuild;
} {
  if (isQuiet(check)) {
    return { warnings: [] };
  }

  // The catalogue comes first, so the warning limit never hides it.
  const catalogue = check.differences.find(({ objectNumber }) => {
    return objectNumber === check.catalogue;
  });
  const others = check.differences.filter((difference) => {
    return difference !== catalogue;
  });
  const listed = others.slice(0, MAX_XREF_CONFLICT_WARNINGS);
  const warnings = [
    ...(check.xrefStm
      ? [
          `PDFium rebuild: PDFium can't load the /XRefStm stream at offset ${check.xrefStm.offset}, because ${XREFSTM_FAULT_TEXT[check.xrefStm.fault]}, so it rebuilds the cross-references by scanning the file and reads the last copy of each object${check.encrypted ? ' outside an object stream' : ''}.`,
        ]
      : []),
    ...(catalogue
      ? [catalogue.used ? keptWarning(check, { ...catalogue, used: catalogue.used }) : catalogueWarning(check, catalogue)]
      : []),
    ...listed.map((difference) => {
      return differenceWarning(check, difference);
    }),
    ...summaryWarnings(check, others.length - listed.length),
  ];

  return {
    summary: rebuildSummary(check, catalogue, { count: others.length, ids: listed.map(differenceId) }),
    warnings,
  };
};
