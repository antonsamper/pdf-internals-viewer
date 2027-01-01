import type { PdfObject, PdfRef as EngineRef, PdfStream } from '@libpdf/core';
import type { ParsedDocument, ReaderEntries, RebuildEntry, RebuildLimit, XRefEntry, XRefStmFault } from 'pdf-internals-viewer/inspection';

import {
  PdfRef,
  inspectionCountsFromHeader,
  inspectionEncryptedObjectStreams,
  inspectionReadIndirect,
  inspectionReaderEntries,
  inspectionReaderEntry,
  inspectionReaderSkippedNumbers,
  inspectionPdfiumMaxXRefSize,
  inspectionReaderXRefStmFailure,
  inspectionSectionsLoad,
  inspectionRebuildScan,
  inspectionDecodeWithin,
  inspectionListedInStream,
  inspectionObjectStart,
  inspectionPackedData,
  inspectionPackedNumbers,
  inspectionPageWalk,
  inspectionStreamCiphertextFaults,
  inspectionStreamMemory,
  inspectionUncounted,
} from 'pdf-internals-viewer/inspection';

import type { NumberedObject } from './numbered-object.ts';
import type { PageCount, Resolve } from './pdfium-page-count.ts';
import type { ByteRange, PdfiumRebuild, PdfObjectRecord } from './types';
import type { PdfiumEntryUse } from './xref-conflicts.ts';

import { errorMessage, isStream, refId } from './engine-objects.ts';
import {
  MAX_DECODED_BYTES,
  MAX_KEPT_OBJECT_BYTES,
  MAX_KEPT_STREAM_BYTES,
  MAX_PACKED_OBJECT_BYTES,
  MAX_PLAIN_FILE_STEPS,
  MAX_PLAIN_TREE_STEPS,
  MAX_REBUILD_COMPARISONS,
  MAX_REBUILD_HEADERS,
  MAX_REBUILD_OBJECT_STREAMS,
  MAX_REBUILD_SEARCHES,
  MAX_REBUILT_NODE_BYTES,
  MAX_REBUILT_NODES,
  MAX_READ_COPY_BYTES,
  MAX_RECOVERY_TRAILERS,
  MAX_XREF_CONFLICT_WARNINGS,
  PDFIUM_PAGE_LIMIT,
} from './limits.ts';
import {
  countObjectStreamNames,
  endsWord,
  followsReferences,
  hasLaterRoot,
  hasOtherHeader,
  hasUnreadHeader,
  indexPairs,
  lengthResolver,
  namesOtherRoot,
  numberedObjectReader,
  objectHeader,
  objectWalk,
  packedIn,
  packedLocation,
  packedValue,
  readBudget,
  readsAlike,
  referencedNumber,
  referencedNumbers,
  startsWithHeader,
  startsWithNumber,
  valueKind,
} from './numbered-object.ts';
import { countFrom, hasPage, isDict } from './pdfium-page-count.ts';
import { checkPlainFile, checkPlainObject, checkPlainPart, syntaxBudget } from './plain-syntax.ts';
import { plural } from './plural.ts';
import { collectReferences } from './value-tree.ts';
import { entryText } from './xref-conflicts.ts';

/** Why PDFium reads objects the inspector doesn't. */
type RebuildReason = PdfiumRebuild['reason'];

/** Why PDFium reads another copy of the catalogue without rebuilding the cross-references. */
type KeptCopyReason = 'generation-objects' | 'unparsed-root' | 'generation-root' | 'older-root' | 'skipped-entry';

/**
 * Why the check is incomplete: a limit of the scan, too many copies to compare byte by byte, a cross-reference section the
 * inspector couldn't parse, which may hold the entry PDFium keeps for the catalogue, too many older entries to follow, a page
 * tree node that the inspector can't read as PDFium does, a number it finds no object
 * for after a rebuild, a file whose layout hides which entries PDFium keeps, one that PDFium may rebuild for a reason the
 * inspector can't settle, an encrypted one, one with a /Root the scan doesn't read as the last trailer's, or one that PDFium's scan may split into
 * other objects.
 */
type CheckLimit =
  | RebuildLimit
  | 'comparisons'
  | 'encrypted'
  | 'sections'
  | 'outranked'
  | 'nodes'
  | 'rebuilt'
  | 'kept'
  | 'layout'
  | 'rebuild'
  | 'repeated'
  | 'roots'
  | 'structure'
  | 'syntaxSteps'
  | 'trailer'
  | 'trailerSteps';

type UsedEntry = Exclude<XRefEntry, { type: 'free' }>;

type RebuildScan = NonNullable<ReturnType<typeof inspectionRebuildScan>>;

/** The file the check reads: its bytes, the inspector's parse and the records it indexed. */
interface RebuildFile {
  bytes: Uint8Array;
  parsed: ParsedDocument;
  records: PdfObjectRecord[];
  /** Whether PDFium may fail to load an `/XRefStm` stream, or read entries from one, without the inspector being able to tell. */
  missed: boolean;
  /** What PDFium's rebuild scan finds in the file. The checks share one scan. */
  scan: () => RebuildScan;
  /** Whether the scan needs no more than a number of steps. */
  scansWithin: (steps: number) => boolean;
  streamAt: ObjectStreamReader | null;
}

interface Difference {
  objectNumber: number;
  /** The inspector's entry. A number the inspector has no object for is reported when an indexed object refers to it. */
  used?: UsedEntry;
  pdfium: RebuildEntry;
  /**
   * Set when PDFium keeps an entry it reads before the inspector's: `copy` when the entry leads to another copy of the object, and
   * `none` when it marks the object free or doesn't lead to it, so PDFium reads none.
   */
  kept?: 'copy' | 'none';
  /** The generation of the entry PDFium keeps, when that marks the object free. `pdfium` is the inspector's entry then. */
  freed?: number;
  /** For a copy PDFium reads without a rebuild, of the catalogue or of an object the inspector takes as free, why it reads that copy. */
  copyReason?: KeptCopyReason;
  /** For an object packed in an object stream that has such an entry, how PDFium reads that stream. */
  stream?: Difference;
  /** Set when the inspector finds no object for a number after a rebuild, but PDFium's scan may. Not reported as a difference. */
  empty?: true;
  /** Set when the rebuild finds no copy and PDFium reads one through an entry it had before. */
  earlier?: true;
  /** Set when PDFium had read this copy on its way to a page, so it keeps it whatever the rebuild finds. */
  read?: true;
}

/** What PDFium reads an object as: `missing` when there is none, and `unknown` when the inspector can't tell. */
type ObjectKind = 'dictionary' | 'reference' | 'other' | 'missing' | 'unknown';

/**
 * Why PDFium has no catalogue after it rebuilds the cross-references. `copy`: the copy the scan gives for the number of the
 * catalogue is no dictionary. `named`: the last trailer names another object, which is none. `direct`: the last trailer's /Root
 * isn't a reference. `reference` says the object is a reference that leads to no dictionary.
 */
type RootFault =
  | { type: 'copy' | 'named'; kind: 'kept' | 'reference' | 'other' | 'missing'; id: string; unsure?: true }
  | { type: 'direct'; unsure?: true };

type NamedFaultKind = Exclude<RootFault, { type: 'direct' }>['kind'];

/** Where PDFium gets to from a usable catalogue after a rebuild, when that isn't a page. */
interface RebuiltPages {
  /** `unknown` when it may read an object on the way that the inspector can't. */
  page: 'none' | 'unknown';
  catalogue: string;
  /** Whether the catalogue gives it a page tree. */
  hasTree: boolean;
  /** The numbers of the objects it reads on the way. */
  read: Set<number>;
  /** Why it may read them otherwise. */
  limited: CheckLimit[];
}

/**
 * What PDFium does when it finds no page after a rebuild. `unopened`: it can't open the file, as it rebuilds the cross-references while it
 * loads them. `empty`: it opens the file without pages, as it only rebuilds them after it finds no catalogue or page. `limit`: it opens
 * the file without pages because it counts too many again. `possible`: the inspector can't tell for certain that it finds none.
 */
type NoPage = Pick<RebuiltPages, 'catalogue' | 'hasTree'> & { result: NonNullable<PdfiumRebuild['noPage']> };

/** What PDFium reads differently after it rebuilds the cross-references, or keeps an older entry for the catalogue. */
export interface RebuildCheck {
  reason: RebuildReason;
  differences: Difference[];
  /** The catalogue PDFium reads, when the last trailer in the file names a different one. */
  root?: string;
  /**
   * The number of the object PDFium may have kept another copy of from before the rebuild, when that may change the catalogue: the one it
   * takes as the catalogue, the one that object refers to, or the object stream either is packed in.
   */
  keptCopy?: number;
  /**
   * The trailer's catalogue number, when PDFium reads another copy of it than the inspector and the last trailer names it
   * too: the cross-references give it no in-use entry, PDFium keeps a free entry for it or an in-use entry with a higher
   * generation, or PDFium keeps an entry from an `/XRefStm` stream the inspector can't parse. Also set when PDFium fails to
   * load an `/XRefStm` stream and the rebuild reads another copy of the catalogue.
   */
  catalogue?: number;
  /**
   * Set when the copy of the catalogue PDFium keeps isn't a dictionary: `certain` when PDFium can't open the file because of it,
   * and `possible` when the inspector can't tell. The catalogue is then the only difference.
   */
  unusable?: PdfiumRebuild['unusableCatalogue'];
  /** Set when the kept copy is a reference that leads to no dictionary. */
  reference?: true;
  /** Why PDFium finds no catalogue after the rebuild. `unusable` then says whether that is certain. */
  fault?: RootFault;
  /** What the way from the catalogue to a page shows after the rebuild, until `noPage` says what comes of it. */
  pages?: RebuiltPages;
  /** Set when PDFium finds no page after the rebuild, or may find none. */
  noPage?: NoPage;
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

/** Whether PDFium skips the inspector's entry for a number, or that of the object stream the number is packed in. */
const skippedBy = (parsed: ParsedDocument, skipped: Set<number>) => {
  return (objectNumber: number) => {
    const entry = parsed.xref.get(objectNumber);

    return skipped.has(objectNumber) || (entry?.type === 'compressed' && skipped.has(entry.streamObjNum));
  };
};

/**
 * Reads objects by number, each once, whatever generation the references give, as PDFium does. The engine keeps objects by number
 * and generation, so references that differ only in generation would each give another copy of the object, and `hasPage` tells
 * nodes apart by identity.
 */
const objectsByNumber = (parsed: ParsedDocument, objects = new Map<number, PdfObject | undefined>()) => {
  const read = (objectNumber: number) => {
    const entry = parsed.xref.get(objectNumber);

    if (!entry) {
      return undefined;
    }

    const generation = generationOf(entry);
    const object = parsed.getObject(PdfRef.of(objectNumber, generation));
    const header = parsed.getHeaderGeneration(objectNumber);

    // An encrypted object may be keyed on the generation in its header, and then the one in its entry fails to decrypt it.
    return (
      object ?? (header === undefined || header === generation ? undefined : parsed.getObject(PdfRef.of(objectNumber, header))) ?? undefined
    );
  };

  return (objectNumber: number) => {
    if (!objects.has(objectNumber)) {
      objects.set(objectNumber, read(objectNumber));
    }

    return objects.get(objectNumber);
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

  const objectOf = objectsByNumber(parsed);

  const inspector: Resolve = (value) => {
    return value?.type === 'ref' ? objectOf(value.objectNumber) : value;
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

/** Whether two entries give the same place in the same object stream. */
const samePackedPlace = (a: XRefEntry | undefined, b: XRefEntry | undefined) => {
  return a?.type === 'compressed' && b?.type === 'compressed' && a.streamObjNum === b.streamObjNum && a.indexInStream === b.indexInStream;
};

const sameLocation = (bytes: Uint8Array, used: XRefEntry, pdfium: RebuildEntry) => {
  return pdfium.type === 'compressed'
    ? samePackedPlace(used, pdfium)
    : used.type === 'uncompressed' && inspectionObjectStart(bytes, used.offset) === inspectionObjectStart(bytes, pdfium.offset);
};

/** The object that starts at an offset: its bytes from its "N G obj" to its end, or undefined when it doesn't parse. */
const objectBytes = (bytes: Uint8Array, start: number, parsed: ParsedDocument) => {
  try {
    const { end } = inspectionReadIndirect(bytes, start, lengthResolver(parsed));

    return end === undefined ? undefined : bytes.subarray(start, end);
  } catch {
    return undefined;
  }
};

/** How many bytes two arrays have in common at the start. */
const commonLength = (a: Uint8Array, b: Uint8Array) => {
  const length = Math.min(a.length, b.length);
  let at = 0;

  while (at < length && a[at] === b[at]) {
    at++;
  }

  return at;
};

const matchingBytes = (a: Uint8Array | undefined, b: Uint8Array | undefined) => {
  return (
    a !== undefined &&
    b?.length === a.length &&
    a.every((byte, i) => {
      return byte === b[i];
    })
  );
};

/** Reads the bytes of objects at offsets, each once: many entries can point at one large object. */
const objectBytesReader = (bytes: Uint8Array, parsed: ParsedDocument) => {
  const kept = new Map<number, Uint8Array | undefined>();

  return (offset: number) => {
    const start = inspectionObjectStart(bytes, offset);

    if (!kept.has(start)) {
      kept.set(start, objectBytes(bytes, start, parsed));
    }

    return kept.get(start);
  };
};

/**
 * Whether two copies of an object hold the same content. Their headers may give different generations, which only matters in an
 * encrypted file, as the generation is part of the key there.
 */
const sameContent = (parsed: ParsedDocument, a: NumberedObject | undefined, b: NumberedObject | undefined) => {
  return matchingBytes(a?.body, b?.body) && (!parsed.securityHandler || matchingBytes(a?.header, b?.header));
};

/** The inspector's object for an entry. One packed in an object stream has no header, so it never matches a copy in an encrypted file. */
const usedObject = (
  parsed: ParsedDocument,
  objectNumber: number,
  used: UsedEntry,
  { read, spend }: ReturnType<typeof numberedObjectReader>
): NumberedObject | undefined => {
  if (used.type === 'uncompressed') {
    return read(used.offset, objectNumber);
  }

  const location = packedLocation(parsed, objectNumber, used.streamObjNum, used.indexInStream);

  spend(location?.read ?? 0);

  return location && { body: location.bytes, header: new Uint8Array() };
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
const trackedNumbers = (used: Map<number, UsedEntry>, records: Pick<PdfObjectRecord, 'references'>[]) => {
  const tracked = new Set(used.keys());

  // Objects that share an offset share one list.
  const lists = new Set(
    records.map((record) => {
      return record.references;
    })
  );

  for (const references of lists) {
    for (const id of references) {
      tracked.add(Number.parseInt(id, 10));
    }
  }

  return tracked;
};

/** What each byte of a stream's dictionary can take in memory once it is parsed, at about the most. */
const DICTIONARY_BYTE_MEMORY = 100;

/**
 * Parses the stream objects at offsets, each once, and keeps them with what is decoded from them while they fit in
 * `MAX_KEPT_STREAM_BYTES`. One that doesn't fit is given once, and then as null unless it is asked for `again`.
 */
const keptStreams = (bytes: Uint8Array, parsed: ParsedDocument) => {
  const kept = new Map<number, { memory: number; stream: PdfStream | null }>();
  let total = 0;
  let last: number | undefined;

  const parse = (offset: number) => {
    try {
      const { value } = inspectionReadIndirect(bytes, offset, lengthResolver(parsed));

      return isStream(value) ? value : null;
    } catch {
      return null;
    }
  };

  /** Counts what the last stream takes now that its caller has decoded it. */
  const settle = () => {
    const read = last === undefined ? undefined : kept.get(last);

    if (!read?.stream) {
      return;
    }

    const dictionaryBytes = read.stream.data.byteOffset - bytes.byteOffset - (last ?? 0);
    const memory = dictionaryBytes * DICTIONARY_BYTE_MEMORY + inspectionStreamMemory(read.stream);

    total -= read.memory;
    read.memory = total + memory > MAX_KEPT_STREAM_BYTES ? 0 : memory;
    read.stream = read.memory ? read.stream : null;
    total += read.memory;
  };

  return (offset: number, again: boolean) => {
    settle();

    const known = kept.get(offset);
    const read = known && (known.stream || !again) ? known : { memory: 0, stream: parse(offset) };

    kept.set(offset, read);
    last = offset;

    return read.stream;
  };
};

/**
 * Reads an object stream PDFium finds before it decrypts the file: the inspector's copy when the cross-references point there,
 * otherwise its own. Null when the file's object streams are encrypted, as PDFium can't read them then. Only a caller that asks
 * for each stream once passes `again`, which parses one that was too large to keep another time.
 */
const objectStreamReader = (bytes: Uint8Array, parsed: ParsedDocument) => {
  if (inspectionEncryptedObjectStreams(parsed.securityHandler)) {
    return null;
  }

  const keptStream = keptStreams(bytes, parsed);

  return (objectNumber: number, offset: number, again = false) => {
    const entry = parsed.xref.get(objectNumber);

    if (entry?.type !== 'uncompressed' || inspectionObjectStart(bytes, entry.offset) !== offset) {
      return keptStream(offset, again);
    }

    const object = parsed.getObject(PdfRef.of(objectNumber, entry.generation)) ?? undefined;

    return isStream(object) ? object : null;
  };
};

type ObjectStreamReader = NonNullable<ReturnType<typeof objectStreamReader>>;

interface EntryBefore {
  complete: boolean;
  entry?: XRefEntry | RebuildEntry;
}

/** What PDFium had before it rebuilt the cross-references, when it kept entries the inspector doesn't use. */
interface BeforeRebuild {
  /** The objects those entries make differ, by number. */
  kept: Map<number, Difference>;
  /** The numbers of the objects PDFium had read, which the rebuild doesn't replace. */
  loaded: Set<number>;
  /** The numbers of the objects PDFium had looked for without reading one. */
  missing?: number[];
  /** The objects PDFium may have read another copy of than the inspector's or the scan's, when it isn't certain which it had read. */
  doubtful?: Set<number>;
  /** The objects PDFium may have read on its way to a page that the inspector can't read as PDFium does. */
  unread?: Set<number>;
  /** Set when it's certain which objects PDFium had read, so it had no other copy of one. */
  settled?: true;
  /** The entry PDFium had for a number, and whether the inspector read every section PDFium may have read it from. */
  entry: (objectNumber: number) => EntryBefore;
}

interface Compare {
  before?: BeforeRebuild;
  /** The entry PDFium has for a number when it keeps every entry it reads. */
  listed: BeforeRebuild['entry'];
  bytes: Uint8Array;
  /** The bytes of the object at an offset, header included, or undefined when it doesn't parse. */
  bytesAt: (offset: number) => Uint8Array | undefined;
  /** Whether PDFium's entry for a number other than the catalogue's leads to no object. */
  isEmpty: (objectNumber: number, pdfium: RebuildEntry) => boolean;
  /** Whether the object stream at an entry lacks the object where the object's own entry says. */
  lacksPacked: (
    objectNumber: number,
    pdfium: Extract<RebuildEntry, { type: 'compressed' }>,
    stream: XRefEntry | RebuildEntry | undefined
  ) => boolean;
  /** The entries PDFium had when it stopped reading the cross-references, if it stopped before the newest section. */
  oldest?: ReaderEntries['oldest'];
  parsed: ParsedDocument;
  skips: (objectNumber: number) => boolean;
  /** The entries the scan gives the numbers in `scanned`. */
  rebuilt: Map<number, RebuildEntry>;
  scanned: Set<number>;
  /** The entries the scan gives the object streams that those in `rebuilt` lead into. */
  streams: Map<number, RebuildEntry>;
  used: Map<number, UsedEntry>;
}

/**
 * What `differences` may still compare. Stream objects can overlap, so many pairs could compare the same long data. The copies
 * of objects that don't overlap never add up to more than the file.
 */
const comparisonBudget = (bytes: Uint8Array) => {
  let comparisons = 0;
  let remaining = bytes.length;
  let unread = bytes.length;
  let headerBytes = bytes.length;
  const headers = new Map<number, ObjectHeader | undefined>();

  return {
    /** The header of the object at an offset. What that reads has a limit of its own, as many entries can lead to one long comment. */
    header: (offset: number) => {
      if (headerBytes < 0 || headers.has(offset)) {
        return headers.get(offset);
      }

      const { header, reached } = objectHeader(bytes, inspectionObjectStart(bytes, offset));

      headerBytes -= reached - offset;
      headers.set(offset, header);

      return header;
    },
    /** Whether `rawComparer` may still read. It has a limit of its own, as a long string can take it far past the bytes two copies share. */
    mayRead: () => {
      return unread > 0;
    },
    /** Counts bytes `rawComparer` read. */
    read: (count: number) => {
      unread -= count;
    },
    /** Counts bytes compared. */
    spend: (count: number) => {
      remaining -= count;
    },
    /** Whether there may be another comparison. */
    take: () => {
      return ++comparisons <= MAX_REBUILD_COMPARISONS && remaining >= 0;
    },
    tooMany: () => {
      return headerBytes < 0 || comparisons > MAX_REBUILD_COMPARISONS || remaining < 0;
    },
  };
};

type ComparisonBudget = ReturnType<typeof comparisonBudget>;
type ObjectHeader = NonNullable<ReturnType<typeof objectHeader>['header']>;

/** How many bytes of two copies are compared at a time. */
const COMPARED_BYTES = 1024;

/**
 * Compares the object at an offset with the copies at others, without parsing it, which can take many times its size in memory. It is
 * "unclear" when the inspector can't tell from the syntax where the object ends, as for a stream. `common` is how many bytes of the
 * object the copies share, and `read` how many bytes that took. `value` is where the object's value starts, if that is known.
 */
const rawComparer = (bytes: Uint8Array, offset: number, value?: number) => {
  const walk = objectWalk(bytes, offset, value);

  return (other: number): { common: number; read: number; result: 'different' | 'same' | 'unclear' } => {
    for (let from = 0; ; from += COMPARED_BYTES) {
      const chunk = bytes.subarray(offset + from, offset + from + COMPARED_BYTES);
      const common = from + commonLength(chunk, bytes.subarray(other + from, other + from + COMPARED_BYTES));
      const { at, state } = walk(offset + common);

      if (state === 'unclear') {
        return { common, read: common, result: 'unclear' };
      }

      // What follows the last word may differ, but has to end it in the other copy too.
      if (state === 'ended' && at <= offset + common && endsWord(bytes, other + at - offset)) {
        return { common: at - offset, read: at - offset, result: 'same' };
      }

      if (common < from + COMPARED_BYTES) {
        return { common, read: Math.max(common, at - offset), result: 'different' };
      }
    }
  };
};

/** Whether the values at two offsets differ, as far as that shows without parsing them. Past the budget for that it says no. */
const differRaw = ({ bytes }: Compare, a: number, b: number, budget: ComparisonBudget) => {
  if (!budget.mayRead()) {
    return false;
  }

  const { common, read, result } = rawComparer(bytes, a, a)(b);

  budget.read(read);

  if (result === 'different') {
    budget.spend(common);
  }

  return result === 'different';
};

/** Whether the values after two headers are the same. */
const sameValue = (compare: Compare, a: ObjectHeader, b: ObjectHeader, budget: ComparisonBudget) => {
  const { bytes, bytesAt } = compare;

  if (differRaw(compare, a.end, b.end, budget)) {
    return false;
  }

  const value = bytesAt(a.start)?.subarray(a.end - a.start);

  if (!value) {
    return false;
  }

  const common = commonLength(value, bytes.subarray(b.end));

  budget.spend(common);

  return common === value.length && bytesAt(b.start)?.length === b.end - b.start + common;
};

/** The header an entry leads to, unless the object is packed. */
const headerOf = (entry: XRefEntry | RebuildEntry | undefined, budget: ComparisonBudget) => {
  return entry?.type === 'uncompressed' ? budget.header(entry.offset) : undefined;
};

type PackedEntry = Extract<RebuildEntry, { type: 'compressed' }>;

/** Whether two entries lead to one place in one object stream. They can give it different numbers, as its header may not match its entry. */
const isSamePacked = (compare: Compare, used: PackedEntry, pdfium: PackedEntry, budget: ComparisonBudget) => {
  const { before, parsed, streams } = compare;

  // PDFium goes on using an object stream it had read, which may be another copy than the scan's.
  if (used.indexInStream !== pdfium.indexInStream || (before && streamsRead(before).has(pdfium.streamObjNum))) {
    return false;
  }

  const stream = headerOf(parsed.xref.get(used.streamObjNum), budget);

  return stream !== undefined && stream.end === headerOf(streams.get(pdfium.streamObjNum), budget)?.end;
};

/**
 * Whether two entries lead to one object, or to uncompressed copies with the same generation and value, while comparisons remain. The
 * numbers in the headers don't matter: an entry can lead past the first digits of a header or to a comment before it, and the inspector and
 * PDFium decrypt an object by the number of its entry. The inspector may not have parsed PDFium's copy, which can be large, so it is only
 * parsed when the bytes match.
 */
const identical = (compare: Compare, used: UsedEntry | undefined, pdfium: RebuildEntry, budget: ComparisonBudget) => {
  if (used?.type === 'compressed' && pdfium.type === 'compressed') {
    return isSamePacked(compare, used, pdfium, budget);
  }

  const a = headerOf(used, budget);
  const b = headerOf(pdfium, budget);

  if (!a || !b) {
    return false;
  }

  return a.end === b.end || (a.generation === b.generation && budget.take() && sameValue(compare, a, b, budget));
};

/** The object streams PDFium had read before a rebuild, for each state before one. */
const readStreams = new WeakMap<BeforeRebuild, Set<number>>();

/** The numbers of the object streams PDFium had read: those that its entries for the objects it had looked for lead to. */
const streamsRead = (before: BeforeRebuild) => {
  const known = readStreams.get(before);

  if (known) {
    return known;
  }

  const read = new Set<number>();

  for (const objectNumber of [...before.loaded, ...(before.missing ?? [])]) {
    const { entry } = before.entry(objectNumber);

    if (entry?.type === 'compressed') {
      read.add(entry.streamObjNum);
    }
  }

  readStreams.set(before, read);

  return read;
};

/** Whether PDFium goes on using another copy of an object stream than the one at an offset, as it keeps each one it reads. */
const keepsOtherStream = ({ before, bytes }: Compare, streamNumber: number, offset: number) => {
  if (!before || !streamsRead(before).has(streamNumber)) {
    return false;
  }

  const kept = before.entry(streamNumber).entry;

  return !(kept?.type === 'uncompressed' && inspectionObjectStart(bytes, kept.offset) === inspectionObjectStart(bytes, offset));
};

/** Whether PDFium goes on using the inspector's copy of an object stream, whatever the last copy of it is. */
const keepsSharedStream = (compare: Compare, streamNumber: number, offset: number) => {
  const kept = compare.before?.entry(streamNumber).entry;
  const used = compare.used.get(streamNumber);

  return (
    kept !== undefined &&
    kept.type !== 'free' &&
    used !== undefined &&
    keepsOtherStream(compare, streamNumber, offset) &&
    sameLocation(compare.bytes, used, kept)
  );
};

/** Packed objects whose object stream PDFium reads a different copy of: the same index then holds a different object. */
const inChangedStreams = (compare: Compare, found: Difference[], packed: Difference[]) => {
  const streams = new Map(
    found
      .filter(({ objectNumber, pdfium }) => {
        return pdfium.type !== 'uncompressed' || !keepsSharedStream(compare, objectNumber, pdfium.offset);
      })
      .map((difference) => {
        return [difference.objectNumber, difference];
      })
  );

  return packed.flatMap((difference) => {
    const stream = difference.pdfium.type === 'compressed' ? streams.get(difference.pdfium.streamObjNum) : undefined;

    if (!stream) {
      return [];
    }

    // The scan can give a packed object an entry that only fits an earlier copy of its stream.
    return [
      stream.empty || isEmptied(compare, difference.objectNumber, difference.pdfium) ? { ...difference, empty: true as const } : difference,
    ];
  });
};

/**
 * Whether PDFium still reads a number as it did before the rebuild: it had read the object, or it kept an entry for it that the
 * scan doesn't replace. For an object packed in an object stream, the scan must replace neither its entry nor the stream's.
 */
const survivesRebuild = ({ before, rebuilt }: Compare, objectNumber: number) => {
  const kept = before?.kept.get(objectNumber);

  return (
    before?.loaded.has(objectNumber) === true ||
    (kept !== undefined && !rebuilt.has(objectNumber) && !(kept.stream && rebuilt.has(kept.stream.objectNumber)))
  );
};

/** Takes the numbers a rebuild leaves as they were out of `tracked`, and returns the differences among them. */
const takeSurvivors = (compare: Compare, tracked: Set<number>) => {
  const found: Difference[] = [];

  for (const objectNumber of tracked) {
    if (!survivesRebuild(compare, objectNumber)) {
      continue;
    }

    const difference = compare.before?.kept.get(objectNumber);

    tracked.delete(objectNumber);

    if (difference) {
      found.push(difference);
    }
  }

  return found;
};

/** The entry PDFium has for a number after the rebuild. Numbers the scan doesn't find keep the entries PDFium read before it. */
const rebuiltEntry = ({ oldest, rebuilt, skips, used }: Compare, objectNumber: number): RebuildEntry | undefined => {
  if (rebuilt.has(objectNumber) || !oldest) {
    return rebuilt.get(objectNumber) ?? (skips(objectNumber) ? undefined : used.get(objectNumber));
  }

  const entry = oldest.get(objectNumber);

  return entry?.type === 'free' ? undefined : entry;
};

/** Whether PDFium reads no object after the rebuild, through the entry it has for a number or the one for its object stream. */
const isEmptied = (compare: Compare, objectNumber: number, pdfium: RebuildEntry) => {
  if (pdfium.type === 'uncompressed') {
    return compare.isEmpty(objectNumber, pdfium);
  }

  const stream = rebuiltEntry(compare, pdfium.streamObjNum);

  if (stream?.type !== 'uncompressed') {
    return false;
  }

  return keepsOtherStream(compare, pdfium.streamObjNum, stream.offset)
    ? compare.lacksPacked(objectNumber, pdfium, compare.before?.entry(pdfium.streamObjNum).entry)
    : compare.isEmpty(pdfium.streamObjNum, stream) || compare.lacksPacked(objectNumber, pdfium, stream);
};

/** The difference for a number with no object after the rebuild, which is only one when the inspector has an object. */
const emptyDifference = ({ parsed, used }: Compare, objectNumber: number): Difference[] => {
  const entry = used.get(objectNumber);

  return entry && hasObject(parsed, objectNumber, entry) ? [{ empty: true, objectNumber, pdfium: entry, used: entry }] : [];
};

/** How PDFium reads one number after the rebuild, or undefined when it reads the inspector's copy or that isn't known. */
const rebuiltDifference = (compare: Compare, objectNumber: number, budget: ComparisonBudget): Difference[] => {
  const used = compare.used.get(objectNumber);
  const pdfium = rebuiltEntry(compare, objectNumber);

  if (!pdfium) {
    // PDFium can't open the file without a catalogue, so nothing is said about a missing one.
    return compare.oldest && objectNumber !== compare.parsed.trailer.getRef('Root')?.objectNumber
      ? emptyDifference(compare, objectNumber)
      : [];
  }

  if (isEmptied(compare, objectNumber, pdfium)) {
    return emptyDifference(compare, objectNumber);
  }

  return identical(compare, used, pdfium, budget)
    ? []
    : [{ objectNumber, pdfium, used, ...(compare.oldest && !compare.rebuilt.has(objectNumber) ? { earlier: true as const } : {}) }];
};

/** The objects PDFium reads differently, and whether there were too many copies to compare byte by byte. */
const differences = (compare: Compare, tracked: Set<number>) => {
  const found = takeSurvivors(compare, tracked);
  const packed: Difference[] = [];
  const budget = comparisonBudget(compare.bytes);

  for (const objectNumber of tracked) {
    const used = compare.used.get(objectNumber);
    const pdfium = rebuiltEntry(compare, objectNumber);

    if (used && pdfium && sameLocation(compare.bytes, used, pdfium)) {
      packed.push({ objectNumber, pdfium, used });
    } else {
      found.push(...rebuiltDifference(compare, objectNumber, budget));
    }
  }

  return {
    found: [...found, ...inChangedStreams(compare, found, packed)].sort((a, b) => {
      return a.objectNumber - b.objectNumber;
    }),
    tooMany: budget.tooMany(),
  };
};

/** The differences among the objects PDFium had read before the rebuild, which hold whatever the scan finds. */
const loadedDifferences = ({ kept, loaded }: BeforeRebuild) => {
  return [...kept.values()].filter(({ objectNumber }) => {
    return loaded.has(objectNumber);
  });
};

type ScanRoot = RebuildScan['root'];

/** The catalogue the last trailer in the file names, when it isn't the one the inspector reads. */
const otherRoot = (parsed: ParsedDocument, root: ScanRoot) => {
  return root?.ref && root.ref.objectNumber !== parsed.trailer.getRef('Root')?.objectNumber
    ? refId(PdfRef.of(root.ref.objectNumber, root.ref.generation))
    : undefined;
};

/** Whether PDFium may read a trailer after the last one the scan reads, such as one inside an array, that names another catalogue. */
const mayReadLaterRoot = ({ bytes, parsed }: Pick<RebuildFile, 'bytes' | 'parsed'>, root: ScanRoot) => {
  const catalogue = parsed.trailer.getRef('Root')?.objectNumber;

  return root
    ? hasLaterRoot(bytes, root.offset, root.ref?.objectNumber ?? null)
    : catalogue !== undefined && namesOtherRoot(bytes, catalogue);
};

/**
 * Why PDFium may drop the last trailer, as it does with one it can't read, and then go by an earlier one. That matters only when
 * some /Root in the file gives something else than the inspector's catalogue.
 */
const trailerLimits = ({ bytes, parsed }: Pick<RebuildFile, 'bytes' | 'parsed'>, root: ScanRoot): CheckLimit[] => {
  const finding = root ? checkPlainPart(bytes, root.offset) : 'plain';

  if (finding === 'plain' || !hasLaterRoot(bytes, 0, parsed.trailer.getRef('Root')?.objectNumber ?? null)) {
    return [];
  }

  return [finding === 'unusual' ? 'trailer' : 'trailerSteps'];
};

/** The differences left when it isn't known whether PDFium reads an object for every number. */
const withoutUnread = (found: Difference[]) => {
  return found.filter((difference) => {
    return !isUnread(difference);
  });
};

/** Whether a limit leaves open what PDFium reads, and not only whether two copies are identical. */
const isOpen = (limit: CheckLimit) => {
  return limit !== 'comparisons';
};

/**
 * Leaves out the numbers without an object after a rebuild, and says so unless the check is already incomplete. PDFium's scan
 * finds headers the inspector's doesn't, so it may read an object after all. A copy PDFium may have kept only concerns the catalogue.
 */
const afterRebuild = (check: RebuildCheck): RebuildCheck => {
  const differences = withoutUnread(check.differences);
  const known =
    differences.length === check.differences.length ||
    check.limited.some((limit) => {
      return limit !== 'kept' && isOpen(limit);
    });

  return { ...check, differences, limited: known ? check.limited : [...check.limited, 'rebuilt'] };
};

/** Runs PDFium's rebuild scan over the file when its result is first needed, and keeps it. */
const keptScan = ({
  bytes,
  records,
  streamAt,
}: Pick<RebuildFile, 'bytes' | 'records' | 'streamAt'>): Pick<RebuildFile, 'scan' | 'scansWithin'> => {
  let kept: { error: unknown } | { value: RebuildScan } | undefined;
  const objectStream =
    streamAt &&
    ((objectNumber: number, offset: number) => {
      return streamAt(objectNumber, offset, true);
    });

  const run = (steps?: number) => {
    try {
      const value = inspectionRebuildScan(bytes, streamRanges(records), objectStream, {
        decodedBytes: MAX_DECODED_BYTES,
        headers: MAX_REBUILD_HEADERS,
        objectStreams: MAX_REBUILD_OBJECT_STREAMS,
        steps,
      });

      return value ? { value } : undefined;
    } catch (error) {
      return { error };
    }
  };

  return {
    scan: () => {
      kept ??= run();

      if (!kept || 'error' in kept) {
        throw kept?.error;
      }

      return kept.value;
    },
    scansWithin: (steps) => {
      kept ??= run(steps);

      return kept !== undefined;
    },
  };
};

/** An object the scan gives, and where its copy is. A packed object counts as generation 0 in PDFium. */
interface ScannedCopy {
  found?: { generation: number; offset: number };
  objectNumber: number;
}

/** What the object at an entry is, and the number of the object it refers to if it is a reference. */
interface ObjectRead extends ScannedCopy {
  kind: ObjectKind;
  target: number | null;
  /** Set when PDFium keeps another copy of its object stream, so it probably finds no such object. */
  otherStream?: true;
  /** The object stream that holds it. */
  stream?: ScannedCopy;
  /** Set when PDFium may have an entry for it from a section the inspector couldn't read. */
  unlisted?: true;
}

const entriesBefore = ({ complete, entries }: ReaderEntries): BeforeRebuild['entry'] => {
  return (objectNumber) => {
    return { complete, entry: entries.get(objectNumber)?.entry };
  };
};

/** The entries PDFium has when it keeps them all. Finding them goes through every section, so that is done once, when one is needed. */
const listedEntries = (): BeforeRebuild['entry'] => {
  let entryOf: BeforeRebuild['entry'] | undefined;

  return (objectNumber) => {
    entryOf ??= entriesBefore(inspectionReaderEntries());

    return entryOf(objectNumber);
  };
};

/** The entry PDFium had for a number before the rebuild, without a free one. */
const entryBefore = ({ before, listed, oldest }: Compare, objectNumber: number): EntryBefore => {
  const found = oldest ? { complete: true, entry: oldest.get(objectNumber) } : (before?.entry ?? listed)(objectNumber);
  const kept = before?.kept.get(objectNumber);
  const { complete, entry }: EntryBefore = kept ? { complete: true, entry: kept.freed === undefined ? kept.pdfium : undefined } : found;

  return entry?.type === 'free' ? { complete } : { complete, entry };
};

/** The entry PDFium has after the rebuild for any number, including those the check doesn't compare. */
const entryAfterRebuild = (file: RebuildFile, compare: Compare, objectNumber: number): EntryBefore => {
  const rebuilt =
    survivesRebuild(compare, objectNumber) || compare.scanned.has(objectNumber)
      ? compare.rebuilt
      : file.scan().entries(new Set([objectNumber]));
  const scanned = survivesRebuild(compare, objectNumber) ? undefined : rebuilt.get(objectNumber);

  return scanned ? { complete: true, entry: scanned } : entryBefore(compare, objectNumber);
};

const readPacked = (
  file: RebuildFile,
  compare: Compare,
  objectNumber: number,
  entry: Extract<RebuildEntry, { type: 'compressed' }>
): ObjectRead => {
  const { entry: after } = entryAfterRebuild(file, compare, entry.streamObjNum);
  const found = after?.type === 'uncompressed' ? after : undefined;

  if (found && keepsOtherStream(compare, entry.streamObjNum, found.offset)) {
    return { kind: 'unknown', objectNumber, otherStream: true, target: null };
  }

  const stream: ScannedCopy = { found, objectNumber: entry.streamObjNum };
  const packed = found && packedBytesAt(file, objectNumber, entry, found);

  // A stream the inspector can't read may still hold the object for PDFium.
  return packed
    ? {
        found: { generation: 0, offset: found.offset },
        kind: valueKind(packed, 0) ?? 'unknown',
        objectNumber,
        stream,
        target: referencedNumber(packed, 0),
      }
    : { kind: 'unknown', objectNumber, stream, target: null };
};

const readUncompressed = (
  { bytes, parsed }: RebuildFile,
  objectNumber: number,
  entry: Extract<RebuildEntry, { type: 'uncompressed' }>
): ObjectRead => {
  const reader = numberedObjectReader(bytes, parsed, MAX_KEPT_OBJECT_BYTES);

  return {
    found: entry,
    kind: reader.kind(entry.offset, objectNumber) ?? 'missing',
    objectNumber,
    target: reader.referenced(entry.offset, objectNumber),
  };
};

const readAfterRebuild = (file: RebuildFile, compare: Compare, objectNumber: number): ObjectRead => {
  const { complete, entry } = entryAfterRebuild(file, compare, objectNumber);

  if (entry?.type === 'compressed') {
    return readPacked(file, compare, objectNumber, entry);
  }

  return entry?.type === 'uncompressed'
    ? readUncompressed(file, objectNumber, entry)
    : { kind: 'missing', objectNumber, target: null, ...(complete ? {} : { unlisted: true as const }) };
};

/**
 * What PDFium reads after the rebuild for the catalogue, and the objects read to find out. It follows a reference to an object,
 * but not to another reference.
 */
const rebuiltKind = (file: RebuildFile, compare: Compare, objectNumber: number): { kind: ObjectKind; reads: ObjectRead[] } => {
  const first = readAfterRebuild(file, compare, objectNumber);

  if (first.target === null) {
    return { kind: first.kind, reads: [first] };
  }

  const led = readAfterRebuild(file, compare, first.target);
  const known = led.kind === 'dictionary' || led.kind === 'unknown';

  return { kind: known ? led.kind : 'reference', reads: [first, led] };
};

/**
 * Whether PDFium's scan may read another copy of one of the objects, or of the object stream it is in: the file has structure
 * PDFium may split up differently, or a header the inspector's scan doesn't read. The rebuild doesn't replace an object PDFium
 * had read, whatever the scan finds.
 */
const mayReadOthers = ({ bytes }: RebuildFile, compare: Compare, irregular: boolean, reads: ObjectRead[]) => {
  return reads.some(({ stream, unlisted, ...copy }) => {
    const copies = stream ? [copy, stream] : [copy];

    return (
      !survivesRebuild(compare, copy.objectNumber) &&
      (irregular ||
        unlisted ||
        copies.some(({ found, objectNumber }) => {
          return hasUnreadHeader(bytes, objectNumber, found);
        }))
    );
  });
};

/** What the scan found, and what PDFium had read before it. */
interface RebuildState {
  found: Difference[];
  /** Whether PDFium's scan may find other objects than the inspector's. */
  irregular: boolean;
  /** Whether PDFium had read the catalogue. */
  loaded: boolean;
  root: ScanRoot;
}

/**
 * The object to check as the catalogue after a rebuild: the one the last trailer names, or the copy the scan gives. A catalogue
 * PDFium had read before the rebuild stays, and a copy the inspector uses too isn't checked.
 */
const rebuiltRoot = (
  { parsed }: RebuildFile,
  { found, loaded, root }: RebuildState
): { id: string; type: 'copy' | 'named' } | undefined => {
  const named = otherRoot(parsed, root);

  if (named) {
    return { id: named, type: 'named' };
  }

  const copy = found.find(({ objectNumber }) => {
    return objectNumber === parsed.trailer.getRef('Root')?.objectNumber;
  });

  return copy && !loaded ? { id: differenceId(copy), type: 'copy' } : undefined;
};

type RootFindings = Pick<RebuildCheck, 'fault' | 'keptCopy' | 'limited' | 'pages'>;

/** Whether the file has a header for a number that doesn't start a copy with the same bytes as the one at an entry, when there is one. */
const hasOtherObject = ({ bytes }: Compare, { found, objectNumber }: ScannedCopy, isSame: (offset: number) => boolean) => {
  return hasOtherHeader(bytes, objectNumber, found ? inspectionObjectStart(bytes, found.offset) : -1, (offset) => {
    return found !== undefined && isSame(offset);
  });
};

/** Whether the file has another copy of an object than the one at an entry. One that may be another counts. */
const hasOtherCopy = (compare: Compare, copy: ScannedCopy) => {
  const { bytes } = compare;
  const budget = comparisonBudget(bytes);
  const compareWith = rawComparer(bytes, inspectionObjectStart(bytes, copy.found?.offset ?? 0));

  return hasOtherObject(compare, copy, (offset) => {
    if (!budget.take()) {
      return false;
    }

    const { common, result } = compareWith(offset);

    budget.spend(common);

    return result === 'same';
  });
};

/** Whether the file has another copy of an object stream than the one at an entry. */
const hasOtherStream = (compare: Compare, stream: ScannedCopy) => {
  const budget = comparisonBudget(compare.bytes);

  return hasOtherObject(compare, stream, (offset) => {
    const copy = { generation: 0, offset, type: 'uncompressed' as const };

    return stream.found !== undefined && identical(compare, { ...stream.found, type: 'uncompressed' }, copy, budget);
  });
};

/**
 * Whether PDFium may read an object stream the scan didn't: the scan can't read every one, or passes over one in a comment, which an
 * entry can still lead PDFium to. PDFium decrypts nothing while it loads the cross-references, so it reads no encrypted one.
 */
const hasUnreadStream = ({ bytes, scan }: RebuildFile) => {
  const { encryptedStreams, objectStreams } = scan();

  return countObjectStreamNames(bytes) > objectStreams.length + encryptedStreams;
};

/**
 * Whether PDFium may have another copy of an object than the one read, in or out of an object stream. A section the inspector couldn't
 * read may list a packed one.
 */
const mayHaveOtherCopy = (file: RebuildFile, compare: Compare, { found, objectNumber, stream }: ObjectRead) => {
  if (hasOtherCopy(compare, stream ? { objectNumber } : { found, objectNumber })) {
    return true;
  }

  const isListed =
    inspectionListedInStream(objectNumber, stream?.objectNumber) ||
    (!entryBefore(compare, objectNumber).complete && countObjectStreamNames(file.bytes) > 0);

  return isListed && (file.streamAt !== null || hasUnreadStream(file));
};

/**
 * Which of the numbers PDFium may have looked up while it loaded the cross-references. It reads what keys such as /Length and /Prev refer
 * to then, so any reference counts, also one from an object in an object stream.
 */
const lookedUp = (file: RebuildFile, objectNumbers: Set<number>) => {
  const { bytes, scan, streamAt } = file;
  let followed: boolean | undefined;

  const isFollowed = () => {
    followed ??= followsReferences(bytes);

    return followed;
  };

  const found = objectNumbers.size ? referencedNumbers(bytes, objectNumbers, { isFollowed }) : objectNumbers;

  if (found.size === objectNumbers.size) {
    return found;
  }

  if (hasUnreadStream(file)) {
    return objectNumbers;
  }

  const budget = readBudget();

  for (const { objectNumber, offset } of scan().objectStreams) {
    // One too large to keep isn't parsed again.
    const stream = streamAt?.(objectNumber, offset);

    if (!stream) {
      return objectNumbers;
    }

    const { data, starts } = inspectionPackedData(stream);

    for (const number of referencedNumbers(data, objectNumbers, { budget, isFollowed, packed: starts })) {
      found.add(number);
    }
  }

  return found;
};

/** An object PDFium may have read another copy of, and the numbers it may have looked up to read it, or null when it can't be ruled out. */
interface KeptCandidate {
  lookups: Set<number> | null;
  objectNumber: number;
}

/** The object stream an object is packed in, when the file has another copy of it. PDFium reads it to look up any object in it. */
const streamCandidates = (compare: Compare, { objectNumber, stream }: ObjectRead, encrypted: boolean): KeptCandidate[] => {
  // PDFium keeps an encrypted stream it read before it could decrypt it, and finds no objects in it.
  if (!stream?.found || !(encrypted || hasOtherStream(compare, stream))) {
    return [];
  }

  const lookups = entryBefore(compare, objectNumber).complete
    ? inspectionPackedNumbers(stream.objectNumber).add(stream.objectNumber)
    : null;

  return [{ lookups, objectNumber: stream.objectNumber }];
};

/**
 * The number of the object PDFium may have read another copy of before the rebuild, if any: one of those read, or the object stream one
 * is packed in. It then keeps that copy.
 */
const mayBeKept = (file: RebuildFile, compare: Compare, reads: ObjectRead[], encrypted = false) => {
  const candidates = reads.flatMap((read): KeptCandidate[] => {
    const { objectNumber } = read;

    return [
      ...(mayHaveOtherCopy(file, compare, read) ? [{ lookups: new Set([objectNumber]), objectNumber }] : []),
      ...streamCandidates(compare, read, encrypted),
    ];
  });
  // Every pass over the file takes long in a large one, so one looks for all the numbers.
  const found = lookedUp(
    file,
    new Set(
      candidates.flatMap(({ lookups }) => {
        return [...(lookups ?? [])];
      })
    )
  );

  return candidates.find(({ lookups }) => {
    return (
      !lookups ||
      [...lookups].some((number) => {
        return found.has(number);
      })
    );
  })?.objectNumber;
};

/** The findings when the inspector can't tell what PDFium takes the object to check as the catalogue for, or whether it reads it. */
const unknownRoot = (root: NonNullable<ReturnType<typeof rebuiltRoot>>, kept: boolean): RootFindings => {
  return kept ? { fault: { ...root, kind: 'kept' }, limited: ['kept'] } : { limited: ['nodes'] };
};

/** The findings when PDFium may have kept another copy of the numbered object from before the rebuild, or none without a number. */
const keptFindings = (keptCopy: number | undefined): RootFindings => {
  return keptCopy === undefined ? { limited: [] } : { keptCopy, limited: ['kept'] };
};

/**
 * The findings when the inspector knows what the object to check as the catalogue is. `kept` is the number of the object PDFium may have
 * kept another copy of from before the rebuild, and `unsure` says that its scan may read another one.
 */
const knownRoot = (
  root: NonNullable<ReturnType<typeof rebuiltRoot>>,
  kind: Exclude<ObjectKind, 'unknown'>,
  { kept, unsure }: { kept: number | undefined; unsure: boolean }
): RootFindings => {
  const findings = keptFindings(kept);

  if (kind !== 'dictionary') {
    return { fault: { ...root, kind, ...(unsure ? { unsure } : {}) }, limited: findings.limited };
  }

  return { ...findings, limited: [...(unsure ? ['structure' as const] : []), ...findings.limited] };
};

/** Why the object to check as the catalogue isn't one, if so, and whether PDFium may read another copy of it. */
const objectFault = (
  file: RebuildFile,
  compare: Compare,
  irregular: boolean,
  root: NonNullable<ReturnType<typeof rebuiltRoot>>
): RootFindings => {
  const { kind, reads } = rebuiltKind(file, compare, Number.parseInt(root.id, 10));
  const encrypted = inspectionEncryptedObjectStreams(file.parsed.securityHandler);

  // `withoutCatalogue` covers a copy the inspector only has through an entry PDFium doesn't, or in an encrypted object stream.
  const covered = kind === 'unknown' ? encrypted : !reads[0].found;

  if (root.type === 'copy' && covered) {
    const findings = keptFindings(mayBeKept(file, compare, reads, encrypted));

    // It doesn't cover a copy that refers to a packed object the inspector can't read.
    return kind === 'unknown' && reads.length > 1 ? { ...findings, limited: [...findings.limited, 'nodes'] } : findings;
  }

  if (kind === 'unknown') {
    return unknownRoot(root, root.type === 'named' && reads.at(-1)?.otherStream === true);
  }

  // Of the objects PDFium read on its way to the catalogue or a page, the check already has the copy it keeps.
  const unsettled =
    kind === 'dictionary'
      ? reads
      : reads.filter(({ objectNumber }) => {
          return !compare.before?.loaded.has(objectNumber);
        });

  return knownRoot(root, kind, {
    kept: mayBeKept(file, compare, unsettled, encrypted),
    unsure: mayReadOthers(file, compare, irregular, reads),
  });
};

/** An entry for an object, and the one for the object stream it is packed in. */
interface CopyEntries {
  entry?: XRefEntry | RebuildEntry;
  stream?: XRefEntry | RebuildEntry;
}

/** The object at an entry, or undefined when the inspector can't read it. One packed in an object stream has no header. */
const copyAt = (
  file: RebuildFile,
  objectNumber: number,
  { entry, stream }: CopyEntries,
  reader: NumberedReader
): NumberedObject | undefined => {
  if (entry?.type === 'uncompressed') {
    return reader.read(entry.offset, objectNumber);
  }

  const body =
    entry?.type === 'compressed' && stream?.type === 'uncompressed' ? packedBytesAt(file, objectNumber, entry, stream) : undefined;

  return body && { body, header: new Uint8Array() };
};

/** Whether entries lead to one copy of an object, or to copies with the same content. */
const isSameCopy = (
  file: RebuildFile,
  objectNumber: number,
  a: CopyEntries,
  b: CopyEntries,
  reader = numberedObjectReader(file.bytes, file.parsed, MAX_KEPT_OBJECT_BYTES)
) => {
  const isSameEntry = (one: CopyEntries['entry'], other: CopyEntries['entry']) => {
    return one !== undefined && other !== undefined && other.type !== 'free' && sameLocation(file.bytes, one, other);
  };

  return (
    (isSameEntry(a.entry, b.entry) && (a.entry?.type === 'uncompressed' || isSameEntry(a.stream, b.stream))) ||
    sameContent(file.parsed, copyAt(file, objectNumber, a, reader), copyAt(file, objectNumber, b, reader))
  );
};

/** Whether PDFium's entry for an object it had read before the rebuild, which it keeps, leads to another copy than the one the check gives. */
const keepsOtherCopy = (file: RebuildFile, compare: Compare, target: number, found: Difference[]) => {
  const given = found.find(({ objectNumber }) => {
    return objectNumber === target;
  });

  // The check gives the copy PDFium kept.
  if (given?.kept || given?.copyReason || given?.read) {
    return false;
  }

  const kept = withStream(entryBefore(compare, target).entry, (objectNumber) => {
    return entryBefore(compare, objectNumber).entry;
  });
  const reported = withStream(given?.pdfium ?? file.parsed.xref.get(target), (objectNumber) => {
    return given ? entryAfterRebuild(file, compare, objectNumber).entry : file.parsed.xref.get(objectNumber);
  });

  return !isSameCopy(file, target, kept, reported);
};

/**
 * Whether PDFium may read another copy of the trailer's catalogue than the check gives, when that copy isn't checked: PDFium had read the
 * catalogue before the rebuild, or the scan gives the copy the inspector uses.
 */
const uncheckedCopy = (file: RebuildFile, compare: Compare, { found, loaded }: RebuildState): RootFindings => {
  const catalogue = file.parsed.trailer.getRef('Root')?.objectNumber;

  if (catalogue === undefined || (loaded && compare.before?.settled)) {
    return { limited: [] };
  }

  const { reads } = rebuiltKind(file, compare, catalogue);
  // PDFium had also read the object a catalogue that is a reference leads to.
  const kept = loaded
    ? reads.find(({ objectNumber }) => {
        return entryBefore(compare, objectNumber).entry && keepsOtherCopy(file, compare, objectNumber, found);
      })
    : undefined;

  if (kept) {
    return keptFindings(kept.objectNumber);
  }

  // `withoutCatalogue` covers a catalogue in an encrypted object stream, and one the scan doesn't find.
  const isRead = reads[0].kind === 'unknown' ? !inspectionEncryptedObjectStreams(file.parsed.securityHandler) : reads[0].found;

  return keptFindings(isRead ? mayBeKept(file, compare, reads) : undefined);
};

/** Why PDFium has no catalogue after a rebuild, if it has none, and why the inspector may not be able to tell. */
const rootFault = (file: RebuildFile, compare: Compare, state: RebuildState): RootFindings => {
  if (state.root && !state.root.ref) {
    return { fault: { type: 'direct', ...(state.irregular ? { unsure: true } : {}) }, limited: [] };
  }

  const root = rebuiltRoot(file, state);

  return root ? objectFault(file, compare, state.irregular, root) : uncheckedCopy(file, compare, state);
};

/** What a rebuild does for the catalogue: the object the last trailer names, or why PDFium has none or the inspector can't tell. */
const rootFindings = (file: RebuildFile, compare: Compare, state: RebuildState): RootFindings & Pick<RebuildCheck, 'root'> => {
  if (mayReadLaterRoot(file, state.root)) {
    return { limited: ['roots'] };
  }

  const limited = trailerLimits(file, state.root);

  if (limited.length) {
    return { limited };
  }

  const root = otherRoot(file.parsed, state.root);
  const findings = rootFault(file, compare, state);
  const catalogue = root === undefined ? file.parsed.trailer.getRef('Root')?.objectNumber : Number.parseInt(root, 10);
  const pages = findings.fault || catalogue === undefined ? undefined : rebuiltPages(file, compare, catalogue, state.found);

  return {
    ...findings,
    ...(root ? { root } : {}),
    ...(pages ? { pages: { ...pages, limited: [...pages.limited, ...(state.irregular ? ['structure' as const] : [])] } } : {}),
  };
};

/** Why it isn't certain which copies PDFium had read, when it had read another one than the inspector's or than the scan's. */
const readDoubts = (
  found: Difference[],
  { before, readBefore, unsure = [] }: Pick<Partial<RebuildStart>, 'before' | 'readBefore' | 'unsure'>
) => {
  const differs = found.some(({ objectNumber }) => {
    return readBefore?.loaded.has(objectNumber) || readBefore?.unread?.has(objectNumber);
  });

  return differs || (before ?? readBefore)?.doubtful?.size ? unsure : [];
};

/**
 * Runs PDFium's rebuild scan over the file and lists the objects it would read differently. `loaded` says it had read the catalogue,
 * and `readBefore` gives the objects it had read when `before` doesn't. `unsure` says why it may not have read them, which matters
 * only when there is another copy of one.
 */
const rebuildCheck = (
  file: RebuildFile,
  reason: RebuildReason,
  skips: (objectNumber: number) => boolean,
  {
    before,
    catalogue,
    loaded = false,
    oldest,
    readBefore,
    unsure,
  }: Partial<RebuildStart> & { catalogue?: number; oldest?: ReaderEntries['oldest'] } = {}
): RebuildCheck => {
  const { bytes, parsed, records } = file;

  try {
    const used = inUse(parsed);
    const tracked = trackedNumbers(used, records);

    if (catalogue !== undefined) {
      tracked.add(catalogue);
    }

    const scan = file.scan();
    const reader = numberedObjectReader(bytes, parsed, MAX_KEPT_OBJECT_BYTES);
    const isEmpty: Compare['isEmpty'] = (objectNumber, pdfium) => {
      return (
        pdfium.type === 'uncompressed' &&
        objectNumber !== parsed.trailer.getRef('Root')?.objectNumber &&
        !reader.exhausted() &&
        !reader.holds(pdfium.offset, objectNumber)
      );
    };

    const bytesAt = objectBytesReader(bytes, parsed);
    const rebuilt = scan.entries(tracked);
    const streams = [...rebuilt.values()].flatMap((entry) => {
      return entry.type === 'compressed' ? [entry.streamObjNum] : [];
    });
    const compare: Compare = {
      before,
      bytes,
      bytesAt,
      isEmpty,
      lacksPacked: packedCheck(file, MAY_LACK_PACKED.includes(reason)),
      listed: listedEntries(),
      oldest,
      parsed,
      rebuilt,
      scanned: tracked,
      skips,
      streams: scan.entries(new Set(streams)),
      used,
    };
    const { found, tooMany } = differences(compare, tracked);
    const { limited, ...root } = rootFindings(
      file,
      { ...compare, before: before ?? readBefore },
      { found, irregular: scan.irregular, loaded, root: scan.root }
    );

    return afterRebuild({
      differences: found,
      limited: [
        ...new Set([
          ...scan.limited,
          ...(tooMany ? ['comparisons' as const] : []),
          ...limited,
          ...readDoubts(found, { before, readBefore, unsure }),
        ]),
      ],
      reason,
      ...(scan.skippedStreams ? { encrypted: true as const } : {}),
      ...root,
    });
  } catch (error) {
    return { differences: before ? loadedDifferences(before) : [], error: errorMessage(error), limited: [], reason };
  }
};

/** The rebuilds of ordinary files, whose object streams PDFium may read in another way than the inspector. */
const MAY_LACK_PACKED: RebuildReason[] = ['first-entry', 'missing-root', 'no-pages', 'page-limit'];

/** What an object stream holds, as PDFium reads its index. */
interface PackedIndex {
  /** Whether PDFium reads nothing past `numbers`. Otherwise the inspector can't tell what else the stream holds. */
  complete: boolean;
  /** The number at each place, or null when PDFium reads no object there. */
  numbers: (number | null)[];
}

const EMPTY_INDEX: PackedIndex = { complete: true, numbers: [] };
const UNREADABLE_INDEX: PackedIndex = { complete: false, numbers: [] };

/**
 * The index of a decoded object stream. PDFium takes it from the start of the data, whatever `/First` says, and only from a stream that
 * gives its type, `/N` and `/First` directly.
 */
const packedIndex = (stream: PdfStream, data: Uint8Array): PackedIndex => {
  const [count, first] = ['N', 'First'].map((key) => {
    const value = stream.get(key);

    return value?.type === 'number' && value.isInteger() && value.value >= 0 ? value.value : undefined;
  });

  if (stream.getName('Type')?.value !== 'ObjStm' || count === undefined || first === undefined) {
    return EMPTY_INDEX;
  }

  const { complete, end, pairs } = indexPairs(data, count);

  // The first object then starts within the index.
  if (first < end) {
    return UNREADABLE_INDEX;
  }

  return {
    complete,
    numbers: pairs.map(({ number, offset }) => {
      return offset >= 0 && first + offset < data.length ? number : null;
    }),
  };
};

type CipherName = 'RC4' | 'AES-128' | 'AES-256';

/** What an unlocked file's security handler has, which the parser's declarations leave out. */
interface FileDecrypter {
  decryptStream: (data: Uint8Array, objectNumber: number, generation: number) => Uint8Array;
  encryptDict: { keyLengthBits: number; revision: number; version: number };
  handlers: { streamHandler: { algorithm: CipherName | 'NONE' } };
}

/**
 * Whether the dictionary of a stream that starts at an offset has a point. PDFium reads nothing from an object stream with `/N 3.0`,
 * which the parser gives as 3. Few of these dictionaries have a point at all.
 */
const mayHaveDecimals = (bytes: Uint8Array, offset: number, { data }: PdfStream) => {
  return bytes.subarray(offset, data.byteOffset - bytes.byteOffset).includes(0x2e);
};

/** A stream decrypted as PDFium does once it has the key, whatever crypt filter the stream itself names. */
const decryptedStream = ({ parsed }: RebuildFile, value: PdfStream, objectNumber: number, generation: number) => {
  if (!parsed.securityHandler) {
    return null;
  }

  const data = (parsed.securityHandler as FileDecrypter).decryptStream(value.data, objectNumber, generation);
  const Stream = value.constructor as typeof PdfStream;

  return new Stream(value, data);
};

/**
 * Checks whether object streams lack what entries say. The inspector can't tell for a stream it can't read, an index with unusual syntax
 * or data past the limit, which is what the scan of the file may decode. `unsure` is the answer then.
 */
const packedCheck = (file: RebuildFile, unsure: boolean): Compare['lacksPacked'] => {
  const { bytes, parsed, streamAt } = file;
  /** By the offset of the object stream, as many objects can share one. */
  const known = new Map<number, PackedIndex>();
  let left = MAX_DECODED_BYTES;

  const streamOf = (value: PdfStream, objectNumber: number, generation: number, offset: number) => {
    if (streamAt) {
      return streamAt(objectNumber, offset);
    }

    // The data of several streams can overlap, so decrypting them can take more than the file's length.
    left -= value.data.length;

    return decryptedStream(file, value, objectNumber, generation);
  };

  const decodedIndex = (stream: PdfStream | null) => {
    const data = stream && inspectionDecodeWithin(stream, left);

    left -= stream ? (data?.length ?? left) : 0;

    return stream && data ? packedIndex(stream, data) : UNREADABLE_INDEX;
  };

  const indexAt = (streamNumber: number, generation: number, offset: number) => {
    if (left <= 0) {
      return UNREADABLE_INDEX;
    }

    try {
      const { end, value } = inspectionReadIndirect(bytes, offset, lengthResolver(parsed));

      if (!isStream(value)) {
        return end === undefined ? UNREADABLE_INDEX : EMPTY_INDEX;
      }

      return mayHaveDecimals(bytes, offset, value) ? UNREADABLE_INDEX : decodedIndex(streamOf(value, streamNumber, generation, offset));
    } catch {
      // A damaged stream may have inflated to all that was left before it failed. Halving that bounds what many of them take.
      left = Math.floor(left / 2);

      return UNREADABLE_INDEX;
    }
  };

  return (objectNumber, { indexInStream, streamObjNum }, stream) => {
    if (stream?.type !== 'uncompressed') {
      return false;
    }

    const offset = inspectionObjectStart(bytes, stream.offset);
    const index = known.get(offset) ?? indexAt(streamObjNum, stream.generation, offset);

    known.set(offset, index);

    if (index.numbers[indexInStream] === objectNumber) {
      return false;
    }

    // The object can also be at another place, which the rebuild then gives PDFium.
    return index.complete || unsure;
  };
};

const generationOf = (entry: XRefEntry | RebuildEntry) => {
  return entry.type === 'compressed' ? 0 : entry.generation;
};

/** The highest generation PDFium reads. It takes only the low 16 bits from an xref table, and skips a stream's in-use row with a higher one. */
const MAX_GENERATION = 65_535;

const hasHigherGeneration = (kept: UsedEntry, used: UsedEntry) => {
  return generationOf(kept) > generationOf(used);
};

/** Whether the inspector has an object for a number, as its own entry may lead nowhere or to a body it shows as null. */
const hasObject = (parsed: ParsedDocument, objectNumber: number, used: UsedEntry) => {
  try {
    const object = parsed.getObject(PdfRef.of(objectNumber, generationOf(used)));

    // The parser reads the first object of the file at offset 0, which the inspector doesn't show.
    return object !== null && object.type !== 'null' && !(used.type === 'uncompressed' && used.offset === 0);
  } catch {
    return false;
  }
};

/** Whether the object at an offset is the numbered object, as PDFium checks before it uses an entry. */
const holdsObject = ({ bytes, parsed }: RebuildFile, offset: number, objectNumber: number) => {
  return numberedObjectReader(bytes, parsed).holds(offset, objectNumber);
};

/** Whether PDFium reads the object through the entry it keeps: an in-use entry whose offset holds the object, or a packed one. */
const keptEntry = (file: RebuildFile, objectNumber: number, kept: XRefEntry | undefined): kept is UsedEntry => {
  return kept?.type === 'compressed' || (kept?.type === 'uncompressed' && holdsObject(file, kept.offset, objectNumber));
};

/**
 * Whether a check names no other catalogue and nothing kept the scan from finding one, so a catalogue it doesn't find means
 * PDFium can't open the file. A number without an object after the rebuild, a copy PDFium kept, or one that may be identical doesn't
 * matter then.
 */
const settled = (check: RebuildCheck, others: CheckLimit[] = []) => {
  const allowed = new Set<CheckLimit>(['comparisons', 'rebuilt', 'kept', ...others]);

  const complete = check.limited.every((limit) => {
    return allowed.has(limit);
  });

  return !check.root && complete && !check.error;
};

/**
 * What PDFium reads for a number after a rebuild: its bytes, undefined when there is no object, or "unreadable" when the inspector can't
 * read it or can't tell. `before` gives the entries PDFium still has, for the numbers the scan doesn't find.
 */
const bodyAfterRebuild = (file: RebuildFile, before: (objectNumber: number) => XRefEntry | undefined) => {
  const reader = numberedObjectReader(file.bytes, file.parsed, MAX_KEPT_OBJECT_BYTES);
  const lacksPacked = packedCheck(file, false);

  const entryOf = (number: number) => {
    return (
      file
        .scan()
        .entries(new Set([number]))
        .get(number) ?? before(number)
    );
  };

  return (number: number) => {
    const entries = withStream(entryOf(number), entryOf);
    const { entry, stream } = entries;
    const isThere =
      entry?.type === 'compressed'
        ? stream?.type === 'uncompressed' && keptEntry(file, entry.streamObjNum, stream) && !lacksPacked(number, entry, stream)
        : keptEntry(file, number, entry);

    return isThere ? (copyAt(file, number, entries, reader)?.body ?? 'unreadable') : undefined;
  };
};

/**
 * The check, unless it finds no catalogue for PDFium after the rebuild. PDFium then can't open the file, so the other objects it would
 * read don't matter. When the inspector can't read what PDFium finds, the check is incomplete.
 */
const unlessLacksCatalogue = (
  file: RebuildFile,
  { objectNumber }: EngineRef,
  check: RebuildCheck,
  before: (objectNumber: number) => XRefEntry | undefined
) => {
  // The catalogue is read here, so it doesn't matter that the check couldn't read it or the pages it leads to.
  if (check.fault || !settled(check, ['nodes'])) {
    return check;
  }

  const bodyOf = bodyAfterRebuild(file, before);
  const body = bodyOf(objectNumber);
  const target = body instanceof Uint8Array ? referencedNumber(body, 0) : null;
  const catalogue = target === null ? body : bodyOf(target);

  if (catalogue === 'unreadable') {
    return { ...check, limited: [...new Set([...check.limited, 'nodes' as const])] };
  }

  return catalogue && valueKind(catalogue, 0) === 'dictionary' ? check : undefined;
};

/** Whether PDFium takes the catalogue from the number the inspector does, as far as the check can tell. */
const keepsRoot = (check: RebuildCheck) => {
  return (
    !check.root &&
    !check.limited.some((limit) => {
      return limit === 'roots' || limit === 'trailer' || limit === 'trailerSteps';
    })
  );
};

/** Why PDFium may keep another entry than the one worked out from the sections. */
const sectionLimits = (complete: boolean, repeated: boolean): CheckLimit[] => {
  return [...(complete ? [] : ['sections' as const]), ...(repeated ? ['repeated' as const] : [])];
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
  const { complete, entry: kept, repeated, unparsed } = inspectionReaderEntry(catalogue);

  if (complete && keptEntry(file, catalogue, kept)) {
    const reason = unparsed ? 'unparsed-root' : 'older-root';

    return {
      catalogue,
      differences: [{ copyReason: reason, objectNumber: catalogue, pdfium: kept }],
      limited: sectionLimits(complete, repeated),
      reason,
    };
  }

  const check = rebuildCheck(file, 'unlisted-root', skips, { catalogue });
  const limited: CheckLimit[] = complete ? check.limited : [...check.limited, 'sections'];
  const found = check.differences.some(({ objectNumber }) => {
    return objectNumber === catalogue;
  });

  if (!found && settled({ ...check, limited })) {
    return undefined;
  }

  // When the last trailer in the file names another catalogue, PDFium reads that one, and the copy found for this number is
  // only an object PDFium reads differently.
  return { ...check, limited, ...(keepsRoot(check) ? { catalogue } : {}) };
};

const isQuiet = (check: RebuildCheck | undefined): check is undefined => {
  return (
    !check ||
    (!check.differences.length && !check.root && !check.fault && !check.pages && !check.noPage && !check.limited.length && !check.error)
  );
};

/**
 * The copy PDFium reads through the catalogue entry it keeps instead of the inspector's: one from an `/XRefStm` stream the
 * inspector can't parse, or an older in-use one. A copy at the inspector's entry, or one with the same
 * content, is the same catalogue.
 */
const keptCopy = (
  file: RebuildFile,
  catalogue: number,
  kept: UsedEntry,
  { copyReason, limited, reason }: { copyReason?: KeptCopyReason; limited: CheckLimit[]; reason: RebuildReason & KeptCopyReason }
): RebuildCheck | undefined => {
  const used = file.parsed.xref.get(catalogue) as UsedEntry;

  const reader = numberedObjectReader(file.bytes, file.parsed);
  const entries = copyReason === 'skipped-entry' ? inspectionReaderEntries() : undefined;
  const copy = sameLocation(file.bytes, used, kept) ? undefined : keptObject(file, catalogue, kept, reader, entries);
  const same =
    sameLocation(file.bytes, used, kept) ||
    (copy && copy !== 'unreadable' && sameContent(file.parsed, usedObject(file.parsed, catalogue, used, reader), copy));

  return same
    ? undefined
    : { catalogue, differences: [{ copyReason: copyReason ?? reason, objectNumber: catalogue, pdfium: kept, used }], limited, reason };
};

/** What PDFium reads after it rebuilds the cross-references because the entry it keeps doesn't lead to the catalogue. */
const keptRebuild = (
  file: RebuildFile,
  catalogue: number,
  skips: (objectNumber: number) => boolean,
  { kept, reason, limited }: { kept?: XRefEntry; reason: RebuildReason; limited: CheckLimit[] }
): RebuildCheck => {
  const check = rebuildCheck(file, reason, skips, { catalogue });

  if (isQuiet(check)) {
    return check;
  }

  return {
    ...check,
    limited: [...check.limited, ...limited],
    ...(kept?.type === 'free' ? { freed: kept.generation } : {}),
    ...(kept && reason === 'generation-rebuild' ? { outranked: generationOf(kept) } : {}),
    ...(keepsRoot(check) ? { catalogue } : {}),
  };
};

/** Whether PDFium is known to use the entries the inspector works out for it, without a rebuild. */
const keepsAllEntries = (file: RebuildFile) => {
  return !inspectionReaderEntries().repeated && usesEntries(file, 'kept');
};

/**
 * What PDFium reads through an in-use catalogue entry it keeps from a section the inspector parsed: the copy that entry gives
 * when its generation is higher than the inspector's, or a rebuild when the entry doesn't lead to the catalogue. PDFium also
 * reads the copy another entry gives when it skips or replaces the inspector's. Otherwise, equal
 * generations leave the inspector's entry in place. PDFium may then still keep another in-use entry, such as the table entry
 * of a hybrid section that the inspector passes over because it can't hold an object, which the conflict warnings cover.
 */
const outrankingEntry = (
  file: RebuildFile,
  catalogue: number,
  skips: (objectNumber: number) => boolean,
  { kept, limited }: { kept: UsedEntry; limited: CheckLimit[] }
): RebuildCheck | undefined => {
  const used = file.parsed.xref.get(catalogue) as UsedEntry;

  if (skipsEntry(catalogue, used, kept) && !countsFromStart(file) && keptEntry(file, catalogue, kept)) {
    return keptCopy(file, catalogue, kept, { copyReason: 'skipped-entry', limited, reason: 'generation-root' });
  }

  if (!hasHigherGeneration(kept, used) && (generationOf(used) <= MAX_GENERATION || !keepsAllEntries(file))) {
    return undefined;
  }

  return keptEntry(file, catalogue, kept)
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
 * inspector parsed that no generation rule makes it keep, and when the rebuild reads the same objects as the inspector.
 */
const keptCatalogue = (file: RebuildFile, catalogue: number, skips: (objectNumber: number) => boolean): RebuildCheck | undefined => {
  const { complete, entry: kept, repeated, unparsed } = inspectionReaderEntry(catalogue);
  const limited = sectionLimits(complete, repeated);

  if (unparsed && keptEntry(file, catalogue, kept)) {
    return keptCopy(file, catalogue, kept, { limited, reason: 'unparsed-root' });
  }

  if (unparsed || kept?.type === 'free') {
    return keptRebuild(file, catalogue, skips, { kept, limited, reason: unparsed ? 'unparsed-rebuild' : 'freed-root' });
  }

  return kept ? outrankingEntry(file, catalogue, skips, { kept, limited }) : undefined;
};

/** The objects other than the catalogue for which PDFium keeps an entry it reads before the inspector's. */
interface Outranked {
  /** By object number, so the page check can follow the copies PDFium reads. */
  differences: Map<number, Difference>;
  limited: CheckLimit[];
}

type Outranking = Pick<Difference, 'copyReason' | 'freed' | 'pdfium' | 'used'>;

type ReaderEntry = NonNullable<ReturnType<ReaderEntries['entries']['get']>>;

/**
 * The entry PDFium keeps over the inspector's. It ignores a table's free entry with generation 0, so it can keep an in-use one that
 * the inspector takes as free. Free entries with generation 65535 are left out: Word writes them in the oldest section for objects that
 * a later one then gives.
 */
const outrankingOf = (used: XRefEntry, kept: XRefEntry | undefined): Outranking | undefined => {
  if (!kept || kept.type === 'free') {
    return kept && used.type !== 'free' && kept.generation < MAX_GENERATION ? { freed: kept.generation, pdfium: used, used } : undefined;
  }

  if (used.type === 'free') {
    return { copyReason: 'generation-objects', pdfium: kept };
  }

  return hasHigherGeneration(kept, used) || generationOf(used) > MAX_GENERATION ? { pdfium: kept, used } : undefined;
};

/**
 * Whether PDFium skips or replaces the inspector's entry, so the generations don't say why it keeps another: an `/XRefStm`
 * entry, a stream's row that a later one replaces, or a packed one whose object stream has a higher number than PDFium has
 * entries for.
 */
const skipsEntry = (objectNumber: number, used: XRefEntry, kept?: XRefEntry, skipped = new Set(inspectionReaderSkippedNumbers())) => {
  const outranks = used.skipped === 'late' ? outrankingOf(used, kept) : kept?.type === 'free';

  return skipped.has(objectNumber) || (used.skipped !== undefined && !outranks);
};

/**
 * The other in-use entry PDFium keeps for a number whose entry it skips or replaces. One from the same section's table or
 * `/XRefStm` stream leads nowhere, and the conflict warnings cover it. An entry for the same place changes nothing, unless PDFium
 * reads another copy of its object stream, which `packedInOutranked` covers. PDFium keeps no entries when it can't find them by their offsets.
 */
const skippedOutranking = (file: RebuildFile, used: XRefEntry, kept: ReaderEntry | undefined): Outranking | undefined => {
  const isOther = kept && !countsFromStart(file) && !kept.from && !sameOffset(kept.entry, used) && !samePackedPlace(kept.entry, used);

  return used.type !== 'free' && isOther && kept.entry.type !== 'free'
    ? { copyReason: 'skipped-entry', pdfium: kept.entry, used }
    : undefined;
};

/** The decoded object streams whose whole length counted towards a limit. */
const countedStreams = new WeakSet<ArrayBufferLike>();

/** Whether PDFium may read an object stream. It can also read one whose number is the last trailer's /Size or higher. */
const mayReadStream = (file: RebuildFile, streamNumber: number, entries: ReaderEntries, reader: NumberedReader) => {
  const size = file.parsed.trailer.get('Size');
  const isBelowSize = size?.type === 'number' && streamNumber < size.value;

  return !isBelowSize || keptStreamEntry(file, streamNumber, entries, reader) !== undefined;
};

/**
 * The object at an entry PDFium keeps, `unreadable` when only PDFium may read it from its object stream, or undefined when there is none.
 * Without `entries` no object stream is read.
 */
const keptObject = (file: RebuildFile, objectNumber: number, kept: RebuildEntry, reader: NumberedReader, entries?: ReaderEntries) => {
  if (kept.type === 'uncompressed') {
    return reader.read(kept.offset, objectNumber);
  }

  const body = entries && keptPackedBytes(file, objectNumber, kept, entries, reader);

  if (!body) {
    return !entries || mayReadStream(file, kept.streamObjNum, entries, reader) ? 'unreadable' : undefined;
  }

  // An object stream without a filter is a view of the file.
  const isCounted = body.buffer === file.bytes.buffer || countedStreams.has(body.buffer);

  reader.spend(isCounted ? body.length : body.buffer.byteLength);
  countedStreams.add(body.buffer);

  return { body, header: new Uint8Array(), value: packedValue(file.parsed, objectNumber, body) ?? undefined };
};

/** Whether both readers get the same object, or none, from the inspector's entry and an in-use one that PDFium keeps. */
const readsSame = ({ parsed }: RebuildFile, { objectNumber, used }: Difference, copy: NumberedObject, reader: NumberedReader) => {
  const isNull = !copy.value || copy.value.type === 'null';

  return used && (!isNull || hasObject(parsed, objectNumber, used))
    ? sameContent(parsed, usedObject(parsed, objectNumber, used, reader), copy)
    : isNull;
};

/** The difference for an object PDFium reads none for, unless the inspector has none either. */
const unreadDifference = ({ parsed }: RebuildFile, objectNumber: number, outranking: Outranking): Difference | undefined => {
  const { used } = outranking;

  return used && hasObject(parsed, objectNumber, used) ? { ...outranking, kept: 'none', objectNumber } : undefined;
};

/**
 * How an object differs in PDFium when an outranking entry gives it, or undefined when both readers get the same object, or none.
 * Without `entries` no object stream is read.
 */
const outrankedDifference = (
  file: RebuildFile,
  objectNumber: number,
  outranking: Outranking,
  entries: ReaderEntries | undefined,
  reader: NumberedReader
): Difference | 'unreadable' | undefined => {
  const { freed, pdfium, used } = outranking;

  if (freed !== undefined) {
    return unreadDifference(file, objectNumber, outranking);
  }

  if (used?.type === 'uncompressed' && pdfium.type === 'uncompressed' && reader.start(used.offset) === reader.start(pdfium.offset)) {
    return undefined;
  }

  const copy = keptObject(file, objectNumber, pdfium, reader, entries);

  if (!copy || copy === 'unreadable') {
    return copy ?? unreadDifference(file, objectNumber, outranking);
  }

  const difference: Difference = { ...outranking, kept: 'copy', objectNumber };

  return readsSame(file, difference, copy, reader) ? undefined : difference;
};

/** Whether PDFium has the same packed entry for a number as the inspector. */
const sharesPackedEntry = (used: XRefEntry, kept: XRefEntry | undefined) => {
  return (
    used.type === 'compressed' &&
    kept?.type === 'compressed' &&
    used.streamObjNum === kept.streamObjNum &&
    used.indexInStream === kept.indexInStream
  );
};

/** Objects packed in an object stream that PDFium reads another copy of, or none: the same index then holds another object, or nothing. */
const packedInOutranked = (parsed: ParsedDocument, entries: ReaderEntries['entries'], streams: Map<number, Difference>) => {
  const packed: Difference[] = [];

  for (const [objectNumber, used] of streams.size ? parsed.xref : []) {
    const stream = used.type === 'compressed' && !streams.has(objectNumber) ? streams.get(used.streamObjNum) : undefined;

    if (stream?.used && used.type === 'compressed' && sharesPackedEntry(used, entries.get(objectNumber)?.entry)) {
      packed.push({ kept: stream.kept, objectNumber, pdfium: used, stream, used });
    }
  }

  return packed;
};

/** The numbers of the objects the inspector has in use, and of those that they or the trailer need. */
const neededNumbers = ({ parsed, records }: RebuildFile) => {
  const used = inUse(parsed);
  const references = new Set<string>();

  collectReferences(parsed.trailer, references);

  used.forEach((entry) => {
    return entry.type === 'compressed' && references.add(String(entry.streamObjNum));
  });

  return trackedNumbers(used, [...records, { references: [...references] }]);
};

/**
 * The entries PDFium keeps over the inspector's for objects other than the catalogue. Those that don't follow from two in-use generations,
 * or from an entry PDFium skips, only count when PDFium is known to use its entries, as the page count otherwise says what it reads. An
 * object the inspector takes as free only counts when something needs it, as an ordinary update may free the others. Entries from
 * `/XRefStm` streams the inspector can't parse, and numbers whose `/XRefStm` entry PDFium skips without another one in use, are left out.
 */
const outrankings = (file: RebuildFile, catalogue: number, readers: ReaderEntries) => {
  const skipped = new Set(inspectionReaderSkippedNumbers());

  const needsEntries = ([, { copyReason, freed, pdfium, used }]: [number, Outranking]) => {
    const isCertain = copyReason === 'skipped-entry' || (used && hasHigherGeneration(pdfium as UsedEntry, used));

    return freed !== undefined || !isCertain;
  };

  const found = [...file.parsed.xref].flatMap(([objectNumber, used]): [number, Outranking][] => {
    const kept = readers.entries.get(objectNumber);

    if (objectNumber === catalogue || kept?.unparsed) {
      return [];
    }

    const outranking = skipsEntry(objectNumber, used, kept?.entry, skipped)
      ? skippedOutranking(file, used, kept)
      : outrankingOf(used, kept?.entry);

    return outranking ? [[objectNumber, outranking]] : [];
  });
  const tracked = found.some(needsEntries) && keepsAllEntries(file) ? neededNumbers(file) : new Set<number>();

  return found.filter((item) => {
    return !needsEntries(item) || tracked.has(item[0]);
  });
};

/**
 * The objects other than the catalogue for which PDFium keeps an entry it reads before the inspector's, which then doesn't replace it,
 * and the objects packed in an object stream among them. An entry for the same copy, or for one with the same content, changes nothing.
 */
const outrankedObjects = (file: RebuildFile, catalogue: number, readers: ReaderEntries): Outranked => {
  const { complete, entries, repeated } = readers;
  const found = new Map<number, Difference>();
  const limited = new Set<CheckLimit>();
  const reader = numberedObjectReader(file.bytes, file.parsed, MAX_KEPT_OBJECT_BYTES);
  let checked = 0;

  for (const [objectNumber, outranking] of outrankings(file, catalogue, readers)) {
    if (checked++ >= MAX_REBUILD_COMPARISONS || reader.exhausted()) {
      limited.add('outranked');
      break;
    }

    const difference = outrankedDifference(file, objectNumber, outranking, limited.size ? undefined : readers, reader);

    if (difference === 'unreadable') {
      limited.add(difference);
    } else if (difference) {
      found.set(objectNumber, difference);
    }
  }

  const packed = packedInOutranked(file.parsed, entries, found).map((difference): [number, Difference] => {
    return [difference.objectNumber, difference];
  });
  const isSkipped = [...found.values()].some(({ copyReason }) => {
    return copyReason === 'skipped-entry';
  });
  const sections = found.size ? sectionLimits(complete, repeated) : [];

  return {
    differences: new Map([...found, ...packed]),
    limited: [...limited, ...(isSkipped ? entryLimits(file, readers) : sections)],
  };
};

/** What following the entries PDFium keeps from the catalogue to a page shows. */
interface KeptPages {
  /** `none` only when PDFium is known to find no page. `unknown` when it may read a node the inspector can't. */
  page: 'found' | 'none' | 'unknown';
  /** Why the answer is unknown. */
  limited: CheckLimit[];
  /** The numbers of the objects PDFium reads on the way. It keeps those objects when it then rebuilds the cross-references. */
  loaded: Set<number>;
  /** The numbers of the objects on the way that the inspector can't read as PDFium does. */
  unread: Set<number>;
  /** Whether the catalogue PDFium reads isn't a dictionary. */
  unusable: boolean;
}

const sameOffset = (a: XRefEntry | undefined, b: XRefEntry | undefined) => {
  return a?.type === 'uncompressed' && b?.type === 'uncompressed' && a.offset === b.offset;
};

/** An object packed in an object stream: its bytes, how many bytes were read to find them, and its value unless it can't be read. */
interface PackedObject {
  bytes: Uint8Array;
  read: number;
  value: PdfObject | null;
}

/** Where PDFium reads objects from. */
interface ObjectSource {
  /** PDFium's entry for a number, undefined when it has none that leads to an object, or `unknown` when only PDFium can tell. */
  entryOf: (objectNumber: number) => RebuildEntry | 'unknown' | undefined;
  /** The object at a packed entry, or undefined when the inspector can't read it as PDFium does. */
  packed: (objectNumber: number, entry: Extract<RebuildEntry, { type: 'compressed' }>) => PackedObject | undefined;
  /** Gets the entries for the numbers an object refers to, when each search for one takes long. */
  prepare?: (value: PdfObject) => void;
  /** Whether to go on through an object that is itself a reference. What that leads to isn't certain. */
  follows?: true;
  /** Whether to give an object that is itself a reference as it is, where PDFium goes no further and so finds no node or number. */
  settles?: true;
}

type NumberedReader = ReturnType<typeof numberedObjectReader>;

/** Reads through the entries PDFium keeps, before any rebuild. */
const keptSource = (
  { parsed }: RebuildFile,
  kept: Map<number, Difference>,
  { entries }: ReaderEntries,
  reader: NumberedReader
): ObjectSource => {
  const entryOf = (objectNumber: number) => {
    const difference = kept.get(objectNumber);
    const entry = difference?.pdfium ?? entries.get(objectNumber)?.entry;

    return difference?.kept === 'none' || entry?.type === 'free' ? undefined : entry;
  };

  /** Whether PDFium reads an object stream: its offset must lead to its number, which must be below the trailer's /Size. */
  const holdsStream = (streamNumber: number) => {
    const entry = entryOf(streamNumber);
    const size = parsed.trailer.get('Size');

    return (
      entry?.type === 'uncompressed' && size?.type === 'number' && streamNumber < size.value && reader.holds(entry.offset, streamNumber)
    );
  };

  return {
    entryOf,
    /** The inspector's object, when PDFium reads it from the same place in the same object stream. */
    packed: (objectNumber, { indexInStream, streamObjNum }) => {
      const shared =
        sharesPackedEntry({ indexInStream, streamObjNum, type: 'compressed' }, parsed.xref.get(objectNumber)) &&
        sameOffset(parsed.xref.get(streamObjNum), entries.get(streamObjNum)?.entry) &&
        holdsStream(streamObjNum);
      const location = shared ? packedLocation(parsed, objectNumber, streamObjNum, indexInStream) : undefined;

      return location && { bytes: location.bytes, read: location.read, value: parsed.getObject(PdfRef.of(objectNumber, 0)) };
    },
  };
};

/** The numbers of the objects that a page tree node, or an array of its kids, refers to on the way to a page. */
const pageReferences = (value: PdfObject) => {
  const kids = isDict(value) ? value.get('Kids') : value;
  const values: (PdfObject | undefined)[] = isDict(value) ? [value.get('Pages'), value.get('Count'), kids] : [];

  for (let i = 0; kids?.type === 'array' && i < kids.length; i++) {
    values.push(kids.at(i));
  }

  return values.flatMap((item) => {
    return item?.type === 'ref' ? [item.objectNumber] : [];
  });
};

/** Reads through the entries PDFium has after a rebuild. */
const rebuiltSource = (file: RebuildFile, compare: Compare): ObjectSource => {
  const searched = new Map<number, RebuildEntry | undefined>();
  let searches = 0;

  const isKnown = (objectNumber: number) => {
    return survivesRebuild(compare, objectNumber) || compare.scanned.has(objectNumber) || searched.has(objectNumber);
  };

  /** Every search goes through all the headers in the file, so one looks for many numbers. */
  const search = (objectNumbers: number[]) => {
    const missing = new Set(
      objectNumbers.filter((objectNumber) => {
        return !isKnown(objectNumber);
      })
    );

    if (!missing.size || searches >= MAX_REBUILD_SEARCHES) {
      return;
    }

    searches++;

    const entries = file.scan().entries(missing);

    for (const objectNumber of missing) {
      searched.set(objectNumber, entries.get(objectNumber));
    }
  };

  const entryOf: ObjectSource['entryOf'] = (objectNumber) => {
    search([objectNumber]);

    if (!isKnown(objectNumber)) {
      return 'unknown';
    }

    const scanned = survivesRebuild(compare, objectNumber) ? undefined : (compare.rebuilt.get(objectNumber) ?? searched.get(objectNumber));

    if (scanned) {
      return scanned;
    }

    const { complete, entry } = entryBefore(compare, objectNumber);

    return complete ? (entry as RebuildEntry | undefined) : 'unknown';
  };

  /** PDFium goes on using an object stream it had read. */
  const streamEntry = (streamNumber: number) => {
    const { before } = compare;

    return before && streamsRead(before).has(streamNumber) ? before.entry(streamNumber).entry : entryOf(streamNumber);
  };

  return {
    entryOf,
    follows: true,
    packed: (objectNumber, entry) => {
      const stream = streamEntry(entry.streamObjNum);
      const bytes = stream !== 'unknown' && stream?.type === 'uncompressed' ? packedBytesAt(file, objectNumber, entry, stream) : undefined;

      return bytes && { bytes, read: bytes.length, value: packedValue(file.parsed, objectNumber, bytes) };
    },
    prepare: (value) => {
      search(pageReferences(value).slice(0, MAX_REBUILT_NODES));
    },
  };
};

/**
 * Reads the objects on the way to a page, and records which of them the inspector can't read. `isExact` says whether it read all the
 * others exactly as PDFium does.
 */
const pathReader = (
  file: RebuildFile,
  sourceOf: (reader: NumberedReader) => ObjectSource,
  { maxBytes, maxObjects = Infinity }: { maxBytes?: number; maxObjects?: number } = {}
) => {
  const reader = numberedObjectReader(file.bytes, file.parsed, maxBytes ?? MAX_KEPT_OBJECT_BYTES, maxBytes);
  const source = sourceOf(reader);
  const objects = new Map<number, PdfObject | undefined>();
  const limited = new Set<CheckLimit>();
  /** The objects on the way that the inspector can't read as PDFium does. */
  const unread = new Set<number>();
  /** The objects that are themselves a reference, which the walk went on through. */
  const followed = new Set<number>();
  /** The bytes of the packed objects read, kept for the check that PDFium reads them alike. */
  const packedObjects = new Map<number, Uint8Array>();

  /** The object at PDFium's entry, without a value when only PDFium can tell, or undefined when there is none. */
  const readEntry = (objectNumber: number): { value?: PdfObject | null } | undefined => {
    const entry = source.entryOf(objectNumber);

    if (entry === 'unknown') {
      return {};
    }

    if (entry?.type !== 'compressed') {
      return entry && reader.read(entry.offset, objectNumber);
    }

    const packed = source.packed(objectNumber, entry);

    if (packed) {
      reader.spend(packed.read);
      packedObjects.set(objectNumber, packed.bytes);
    }

    return { value: packed?.value };
  };

  /** The object PDFium reads, `unread` when only PDFium can tell, or undefined when there is none. */
  const read = (objectNumber: number) => {
    const object = readEntry(objectNumber);
    const value = object?.value;

    // PDFium follows an object that is itself a reference, and the inspector doesn't.
    return object && (!value || (value.type === 'ref' && !source.settles)) ? 'unread' : (value ?? undefined);
  };

  /** What an object that is itself a reference leads to, when the source goes on through one. */
  const follow = (objectNumber: number) => {
    const value = source.follows && readEntry(objectNumber)?.value;
    const target = value && value.type === 'ref' ? read(value.objectNumber) : undefined;

    if (target === 'unread' || !target) {
      return undefined;
    }

    followed.add(objectNumber);

    return target;
  };

  /** The object the walk goes on with, or undefined when there is none or the inspector can't tell. */
  const readNext = (objectNumber: number) => {
    const stopped = reader.exhausted() || objects.size >= maxObjects;
    const object = stopped ? 'unread' : read(objectNumber);

    if (object !== 'unread') {
      return object;
    }

    limited.add(reader.exhausted() ? 'outranked' : 'nodes');
    unread.add(objectNumber);

    return stopped ? undefined : follow(objectNumber);
  };

  const resolve: Resolve = (value) => {
    if (value?.type !== 'ref') {
      return value;
    }

    // The walk tells nodes apart by identity, so each object is read once.
    if (!objects.has(value.objectNumber)) {
      const known = readNext(value.objectNumber);

      objects.set(value.objectNumber, known);

      if (known) {
        source.prepare?.(known);
      }
    }

    return objects.get(value.objectNumber);
  };

  const readsExactly = (objectNumber: number) => {
    const entry = source.entryOf(objectNumber);
    const packedBytes = packedObjects.get(objectNumber);

    if (!entry || entry === 'unknown') {
      return false;
    }

    return entry.type === 'compressed'
      ? packedBytes !== undefined && readsAlike(packedBytes)
      : !reader.exhausted() && reader.isExact(entry.offset, objectNumber);
  };

  const loaded = () => {
    return splitFound(objects).loaded;
  };

  return {
    followed,
    isExact: () => {
      return loaded().every(readsExactly);
    },
    limited,
    loaded,
    /** The numbers there was no object for. */
    missing: () => {
      return splitFound(objects).missing;
    },
    prepare: (value: PdfObject) => {
      source.prepare?.(value);
    },
    resolve,
    unread,
  };
};

type PathReader = ReturnType<typeof pathReader>;

/** Follows a catalogue to a page. */
const followPages = ({ resolve }: { resolve: Resolve }, root: EngineRef) => {
  const catalogue = resolve(root);
  const reference = isDict(catalogue) ? catalogue.get('Pages') : undefined;
  const pages = resolve(reference);
  const hasTree = isDict(pages);

  return {
    catalogue,
    found: hasTree && hasPage(pages, resolve),
    hasTree,
    /** The number of the page tree root, when the catalogue refers to one. */
    tree: reference?.type === 'ref' ? reference.objectNumber : undefined,
  };
};

/** Whether the walk went on through a reference where PDFium may not: it does for the page tree root, but not for its nodes or counts. */
const isDoubtful = ({ followed }: PathReader, tree: number | undefined) => {
  return [...followed].some((objectNumber) => {
    return objectNumber !== tree;
  });
};

/**
 * Why it isn't known whether PDFium finds a page: a node the inspector can't read, or one it may read differently. A page found
 * through a malformed node still counts when PDFium reads an object through every entry in `kept`, as no warning then depends
 * on it, unless `strict` is set.
 */
const pageLimits = (
  { isExact, limited }: PathReader,
  found: boolean,
  kept: Map<number, Difference>,
  { complete, strict }: { complete: boolean; strict: boolean }
): CheckLimit[] => {
  if (found && !strict && ![...kept.values()].some(isUnread)) {
    return [];
  }

  if (!found && (limited.size || !complete)) {
    return limited.size ? [...limited] : ['sections'];
  }

  return isExact() ? [] : ['nodes'];
};

/** Follows the entries PDFium keeps from the catalogue to a page. */
const keptPages = (
  file: RebuildFile,
  root: EngineRef,
  kept: Map<number, Difference>,
  entries: ReaderEntries,
  strict = false
): KeptPages => {
  const reader = pathReader(file, (numbered) => {
    const source = keptSource(file, kept, entries, numbered);

    /** The copy PDFium's entry gives, when that isn't the inspector's. Reading it counts its bytes. */
    const otherCopy = (objectNumber: number, entry: RebuildEntry) => {
      const copy = keptObject(file, objectNumber, entry, numbered, entries);

      return copy && copy !== 'unreadable' && copy.body ? { bytes: copy.body, read: 0, value: copy.value ?? null } : undefined;
    };

    return {
      ...source,
      packed: (objectNumber, entry) => {
        return source.packed(objectNumber, entry) ?? otherCopy(objectNumber, entry);
      },
    };
  });
  const { catalogue, found } = followPages(reader, root);
  const limited = pageLimits(reader, found, kept, { complete: entries.complete, strict });
  const known = found ? 'found' : 'none';

  return {
    limited,
    loaded: new Set(reader.loaded()),
    page: limited.length ? 'unknown' : known,
    unread: reader.unread,
    unusable: catalogue !== undefined && !isDict(catalogue),
  };
};

/** Says which numbers PDFium reads the inspector's copy of after the rebuild. */
const sharedCopies = ({ bytes, parsed }: RebuildFile, compare: Compare, found: Difference[]) => {
  const { before, rebuilt, used } = compare;
  const differs = new Set(
    found.map(({ objectNumber }) => {
      return objectNumber;
    })
  );

  const sharesStream = (streamNumber: number) => {
    const kept = before && streamsRead(before).has(streamNumber) ? before.entry(streamNumber).entry : undefined;
    const inspector = used.get(streamNumber);

    return !kept || (kept.type !== 'free' && inspector !== undefined && sameLocation(bytes, inspector, kept));
  };

  /** The engine takes whatever object is at an index in an object stream. PDFium reads none there when its number is another one. */
  const isInStream = (objectNumber: number, { indexInStream, streamObjNum }: Extract<XRefEntry, { type: 'compressed' }>) => {
    return sharesStream(streamObjNum) && packedLocation(parsed, objectNumber, streamObjNum, indexInStream) !== undefined;
  };

  return (objectNumber: number) => {
    const entry = parsed.xref.get(objectNumber);

    return (
      !differs.has(objectNumber) &&
      !before?.doubtful?.has(objectNumber) &&
      (rebuilt.has(objectNumber) || survivesRebuild(compare, objectNumber)) &&
      (entry?.type !== 'compressed' || isInStream(objectNumber, entry))
    );
  };
};

/**
 * Whether PDFium finds a page after the rebuild, going by the inspector's objects where it reads the same copies. Unlike the walk through
 * PDFium's copies, that has no limits, so a large page tree both share leaves no doubt.
 */
const findsSharedPage = (file: RebuildFile, reader: PathReader, isShared: (objectNumber: number) => boolean, root: EngineRef) => {
  const objectOf = objectsByNumber(file.parsed);
  const shared = new Map<number, PdfObject | undefined>();

  const readShared = (objectNumber: number) => {
    const object = objectOf(objectNumber);

    // Many nodes can share one long /Kids array, so each object is prepared once.
    if (object) {
      reader.prepare(object);
    }

    shared.set(objectNumber, object);

    return object;
  };

  const resolve: Resolve = (value) => {
    if (value?.type !== 'ref') {
      return value;
    }

    if (shared.has(value.objectNumber)) {
      return shared.get(value.objectNumber);
    }

    return isShared(value.objectNumber) ? readShared(value.objectNumber) : reader.resolve(value);
  };

  try {
    const { found, tree } = followPages({ resolve }, root);

    return found && !isDoubtful(reader, tree);
  } catch {
    return false;
  }
};

/** Follows PDFium's copies from a catalogue to a page. Undefined when they lead to one, or the catalogue isn't a dictionary. */
const walkRebuilt = (reader: PathReader, root: EngineRef): Pick<RebuiltPages, 'hasTree' | 'limited' | 'page'> | undefined => {
  const { catalogue, found, hasTree, tree } = followPages(reader, root);
  const isUnknown = reader.limited.size > 0;

  if (found ? !isDoubtful(reader, tree) : !(isDict(catalogue) || isUnknown)) {
    return undefined;
  }

  return { hasTree, limited: isUnknown || reader.isExact() ? [] : ['nodes'], page: isUnknown ? 'unknown' : 'none' };
};

/** Names a catalogue as the warnings about its copies do: with the generation in the inspector's entry, or the copy's without one. */
const catalogueId = ({ parsed }: RebuildFile, objectNumber: number, generation = 0) => {
  const used = parsed.xref.get(objectNumber);

  return refId(PdfRef.of(objectNumber, used && used.type !== 'free' ? generationOf(used) : generation));
};

/**
 * Where PDFium gets to after a rebuild from the object it takes as the catalogue, or undefined when it finds a page, or no usable
 * catalogue, which other checks cover.
 */
const rebuiltPages = (file: RebuildFile, compare: Compare, objectNumber: number, differs: Difference[]): RebuiltPages | undefined => {
  const { kind, reads } = rebuiltKind(file, compare, objectNumber);
  const last = reads[reads.length - 1];

  // The walk reads an object packed in a stream that PDFium keeps another copy of.
  if (kind !== 'dictionary' && !(kind === 'unknown' && last.otherStream)) {
    return undefined;
  }

  const root = PdfRef.of(last.objectNumber, 0);
  const reader = pathReader(
    file,
    () => {
      return rebuiltSource(file, compare);
    },
    { maxBytes: MAX_REBUILT_NODE_BYTES, maxObjects: MAX_REBUILT_NODES }
  );

  const walked = findsSharedPage(file, reader, sharedCopies(file, compare, differs), root) ? undefined : walkRebuilt(reader, root);

  if (!walked) {
    return undefined;
  }

  const read = reads.map((item) => {
    return item.objectNumber;
  });

  return {
    catalogue: catalogueId(file, objectNumber, reads[0].found?.generation),
    ...walked,
    read: new Set([...read, ...reader.loaded()]),
  };
};

/** Names the catalogue's difference. When the last trailer names another catalogue, PDFium reads that one after it rebuilds. */
const withCatalogue = (check: RebuildCheck, root: EngineRef): RebuildCheck => {
  const differs = check.differences.some(({ objectNumber }) => {
    return objectNumber === root.objectNumber;
  });

  return differs && keepsRoot(check) ? { ...check, catalogue: root.objectNumber } : check;
};

/** Names the catalogue's difference when PDFium keeps a copy it had read before the rebuild. It then rebuilds because that has no page. */
const withReadCatalogue = (check: RebuildCheck, root: EngineRef): RebuildCheck => {
  const read = check.differences.some((difference) => {
    return difference.read && difference.objectNumber === root.objectNumber;
  });

  return read ? withCatalogue({ ...check, reason: check.reason === 'root' ? 'pages' : check.reason }, root) : check;
};

/** What PDFium reads when it keeps the entries in `kept`: their objects, or the result of a rebuild when it finds no page. */
const keptCheck = (
  file: RebuildFile,
  root: EngineRef,
  kept: Map<number, Difference>,
  { entries, reason, skips }: { entries: ReaderEntries; reason: RebuildReason; skips: (objectNumber: number) => boolean }
): RebuildCheck => {
  const { limited, loaded, page, unusable } = keptPages(file, root, kept, entries);
  const unchanged: RebuildCheck = { differences: [...kept.values()], limited, reason };

  if (page !== 'none') {
    return unchanged;
  }

  const { copies, unread } = readCopies(file, loaded, entries, kept);
  const rebuilt = rebuildCheck(file, 'generation-pages', skips, {
    before: { doubtful: unread, entry: entriesBefore(entries), kept: new Map([...copies, ...kept]), loaded },
    catalogue: root.objectNumber,
    loaded: loaded.has(root.objectNumber),
    unsure: ['nodes'],
  });

  // PDFium still has a catalogue that isn't a dictionary after the rebuild, and can't open the file unless the last trailer names another.
  return unusable && !rebuilt.root && !rebuilt.fault ? afterRebuild({ ...rebuilt, ...unchanged, limited: rebuilt.limited }) : rebuilt;
};

/**
 * Whether PDFium keeps the entries it reads. It first checks that the first in-use entry of the oldest section, when that is
 * an xref table, leads to its object number, and otherwise reads no newer table and rebuilds. When a section couldn't be parsed,
 * it may be the oldest one, so nothing is known about the check.
 */
const keepsEntries = ({ bytes }: RebuildFile, { complete, first }: ReaderEntries) => {
  return !complete || !first || (first.entry.type === 'uncompressed' && startsWithNumber(bytes, first.entry.offset, first.objectNumber));
};

/** Whether the offsets count from the start of a file with bytes before its header, where PDFium finds no cross-references by them. */
const countsFromStart = ({ bytes }: RebuildFile) => {
  return !(startsWithHeader(bytes) || inspectionCountsFromHeader());
};

/**
 * Whether the file's layout hides which entries PDFium keeps. PDFium takes a packed first entry's stream number as an offset,
 * so `keepsEntries` can pass for one. It counts offsets from the header, which only matters when the parser didn't.
 */
const hidesEntries = (file: RebuildFile, { first, renumbered }: ReaderEntries) => {
  return renumbered || countsFromStart(file) || first?.entry.type === 'compressed';
};

/** What PDFium reads through the entries in `kept`, or after it rebuilds, as far as the file's layout shows which it does. */
const entriesCheck: typeof keptCheck = (file, root, kept, { entries, reason, skips }) => {
  if (hidesEntries(file, entries)) {
    return { differences: [...kept.values()], limited: ['layout'], reason };
  }

  return keepsEntries(file, entries)
    ? keptCheck(file, root, kept, { entries, reason, skips })
    : rebuildCheck(file, 'first-entry', skips, { catalogue: root.objectNumber, oldest: entries.oldest });
};

/**
 * What PDFium reads through the in-use entries it keeps for any object, the catalogue included. When PDFium finds no page
 * through its entries, it rebuilds the cross-references. `copy` is the check for a catalogue PDFium reads another copy of. One
 * that has no higher generation isn't followed on its own, as the rebuild's warnings name the generations.
 */
const keptObjects = (
  file: RebuildFile,
  root: EngineRef,
  copy: RebuildCheck | undefined,
  skips: (objectNumber: number) => boolean
): RebuildCheck | undefined => {
  const entries = inspectionReaderEntries();
  const outranked = outrankedObjects(file, root.objectNumber, entries);
  const { differences: copies, limited, reason }: RebuildCheck = copy ?? { differences: [], limited: [], reason: 'generation-objects' };
  const limits = [...new Set([...limited, ...outranked.limited])];

  if (!outranked.differences.size && reason !== 'generation-root') {
    return { ...copy, differences: copies, limited: limits, reason };
  }

  const catalogue = copies.map((difference): [number, Difference] => {
    return [difference.objectNumber, { ...difference, kept: 'copy' }];
  });
  // The inspector's catalogue may be packed in one of the streams, but PDFium reads the catalogue through the entry it keeps for it.
  const kept = new Map([...catalogue, ...outranked.differences, ...catalogue]);
  const check = entriesCheck(file, root, kept, { entries, reason, skips });
  // PDFium may then rebuild the cross-references or have another entry, and read an object after all. Having too many older
  // entries to check only leaves some out.
  const unknown = limits.includes('sections') || check.limited.some(isOpen);

  return withCatalogue(
    {
      ...check,
      differences: unknown ? withoutUnread(check.differences) : check.differences,
      limited: [...new Set([...limits, ...check.limited])],
    },
    root
  );
};

/** Where PDFium reads an object stream: its entry must lead to its number, which must be below the trailer's /Size. */
const keptStreamEntry = (file: RebuildFile, streamNumber: number, { entries }: ReaderEntries, reader?: NumberedReader) => {
  const { holds } = reader ?? numberedObjectReader(file.bytes, file.parsed);
  const entry = entries.get(streamNumber)?.entry;
  const size = file.parsed.trailer.get('Size');
  const listed = size?.type === 'number' && streamNumber < size.value;

  return listed && entry?.type === 'uncompressed' && holds(entry.offset, streamNumber) ? entry : undefined;
};

/** The bytes of an object packed in the object stream at an entry, when the inspector can read it. */
const packedBytesAt = (
  { parsed, streamAt }: Pick<RebuildFile, 'parsed' | 'streamAt'>,
  objectNumber: number,
  { indexInStream, streamObjNum }: Extract<RebuildEntry, { type: 'compressed' }>,
  entry: Extract<RebuildEntry, { type: 'uncompressed' }>
) => {
  if (sameOffset(parsed.xref.get(streamObjNum), entry)) {
    return packedLocation(parsed, objectNumber, streamObjNum, indexInStream, MAX_PACKED_OBJECT_BYTES)?.bytes;
  }

  try {
    const stream = streamAt?.(streamObjNum, entry.offset);

    return stream
      ? inspectionUncounted(() => {
          return packedIn(stream, indexInStream, objectNumber, MAX_PACKED_OBJECT_BYTES)?.bytes;
        })
      : undefined;
  } catch {
    return undefined;
  }
};

/** The bytes of an object packed in the object stream PDFium's entry for that stream leads to, when the inspector can read it. */
const keptPackedBytes = (
  file: RebuildFile,
  objectNumber: number,
  packed: Extract<RebuildEntry, { type: 'compressed' }>,
  entries: ReaderEntries,
  reader?: NumberedReader
) => {
  const entry = keptStreamEntry(file, packed.streamObjNum, entries, reader);

  return entry && packedBytesAt(file, objectNumber, packed, entry);
};

/**
 * What PDFium takes the catalogue copy it keeps for, and whether the inspector reads that copy exactly as PDFium does. The kind
 * is undefined when the copy is packed in an object stream the inspector can't read as PDFium does.
 */
const keptCopyKind = (file: RebuildFile, catalogue: number, kept: RebuildEntry, entries: ReaderEntries) => {
  if (kept.type === 'compressed') {
    const bytes = keptPackedBytes(file, catalogue, kept, entries);

    return { exact: bytes !== undefined && readsAlike(bytes), kind: bytes && valueKind(bytes, 0) };
  }

  const reader = numberedObjectReader(file.bytes, file.parsed, MAX_KEPT_OBJECT_BYTES);

  return { exact: reader.isExact(kept.offset, catalogue), kind: reader.kind(kept.offset, catalogue) };
};

/** What a reference leads to: the object number, and what PDFium reads for it before any rebuild. */
interface ReferenceTarget {
  kind: ObjectKind;
  objectNumber: number;
}

/** What PDFium reads through the entry it keeps for a number, before any rebuild. */
const keptKind = (file: RebuildFile, objectNumber: number, entries: ReaderEntries): ObjectKind => {
  const entry = entries.entries.get(objectNumber)?.entry;

  if (entry?.type === 'compressed') {
    const bytes = keptPackedBytes(file, objectNumber, entry, entries);

    return (bytes && valueKind(bytes, 0)) ?? 'unknown';
  }

  return entry?.type === 'uncompressed'
    ? (numberedObjectReader(file.bytes, file.parsed, MAX_KEPT_OBJECT_BYTES).kind(entry.offset, objectNumber) ?? 'missing')
    : 'missing';
};

/** Where the catalogue copy PDFium keeps leads when it is a reference, or undefined when it isn't one. */
const keptReference = (file: RebuildFile, catalogue: number, kept: RebuildEntry, entries: ReaderEntries): ReferenceTarget | undefined => {
  const packed = kept.type === 'compressed' ? keptPackedBytes(file, catalogue, kept, entries) : undefined;
  const objectNumber =
    kept.type === 'compressed'
      ? packed && referencedNumber(packed, 0)
      : numberedObjectReader(file.bytes, file.parsed, MAX_KEPT_OBJECT_BYTES).referenced(kept.offset, catalogue);

  return typeof objectNumber === 'number' ? { kind: keptKind(file, objectNumber, entries), objectNumber } : undefined;
};

/**
 * Why PDFium may read the file otherwise than the inspector, whatever the other checks say. Only plain syntax rules that out, so
 * the inspector never says for certain that PDFium can't open a file without this.
 */
const syntaxLimits = ({ bytes, parsed, streamAt }: RebuildFile): CheckLimit[] => {
  // PDFium reads the password and the encryption settings first, and may stop there.
  if (parsed.isEncrypted) {
    return ['encrypted'];
  }

  const finding = checkPlainFile(bytes, (objectNumber, offset, maxBytes) => {
    try {
      const stream = streamAt?.(objectNumber, offset, true);

      return stream ? (inspectionDecodeWithin(stream, maxBytes) ?? 'limit') : undefined;
    } catch {
      return undefined;
    }
  });

  return finding === 'plain' ? [] : [finding === 'unusual' ? 'structure' : 'syntaxSteps'];
};

/**
 * Why a kept catalogue copy that is a reference is reported without a scan of the file, if it is. A file that takes the scan more steps
 * than the syntax check has would seldom leave anything certain, and the scan could take much longer than opening it. `known` has the
 * limits that already leave it open, and `rebuilds` says PDFium's rebuild is worked out anyway.
 */
const unscannedLimits = (
  file: RebuildFile,
  { known, leadsTo, rebuilds }: { known: CheckLimit[]; leadsTo: ReferenceTarget | undefined; rebuilds: boolean }
): CheckLimit[] => {
  const scans = !known.length || leadsTo?.kind === 'missing';

  return leadsTo && !rebuilds && scans && !file.scansWithin(MAX_PLAIN_FILE_STEPS) ? ['syntaxSteps'] : [];
};

/** Why the inspector may not have the entries PDFium keeps for a file it reads the sections of. */
const entryLimits = (file: RebuildFile, entries: ReaderEntries): CheckLimit[] => {
  return [
    ...(entries.complete ? [] : ['sections' as const]),
    ...(hidesEntries(file, entries) ? ['layout' as const] : []),
    ...(entries.repeated ? ['repeated' as const] : []),
    ...(entries.looped || file.missed ? ['rebuild' as const] : []),
  ];
};

/**
 * PDFium may read a trailer the inspector's scan passes over, such as one inside an array that never closes. That is already
 * settled when the last trailer's /Root isn't a reference.
 */
const rootLimits = (file: RebuildFile, catalogue: number, fault: RootFault | undefined): CheckLimit[] => {
  const known = fault?.type === 'direct' && !fault.unsure;

  return !known && namesOtherRoot(file.bytes, catalogue) ? ['roots'] : [];
};

/** Why PDFium may still find the object that a catalogue copy it keeps refers to when it rebuilds the cross-references. */
const missingLimits = ({ fault, limited }: RebuildCheck): CheckLimit[] => {
  const unsure = fault?.unsure ? ['structure' as const] : [];

  return [
    ...limited.filter((limit) => {
      return isOpen(limit) && limit !== 'rebuilt';
    }),
    ...unsure,
  ];
};

/** What PDFium had looked for before a rebuild for a catalogue copy it keeps: the catalogue, and the object the copy refers to. */
const lookedFor = (catalogue: number, leadsTo: ReferenceTarget | undefined): Pick<BeforeRebuild, 'loaded' | 'missing'> => {
  if (!leadsTo) {
    return { loaded: new Set([catalogue]) };
  }

  return leadsTo.kind === 'missing'
    ? { loaded: new Set([catalogue]), missing: [leadsTo.objectNumber] }
    : { loaded: new Set([catalogue, leadsTo.objectNumber]) };
};

/**
 * Whether the object that a catalogue copy PDFium keeps refers to is missing before the rebuild, and the rebuild gives PDFium a
 * dictionary for it, or may do so.
 */
const findsMissing = (
  file: RebuildFile,
  entries: ReaderEntries,
  skips: (objectNumber: number) => boolean,
  { catalogue, leadsTo }: { catalogue: number; leadsTo: ReferenceTarget | undefined }
) => {
  if (leadsTo?.kind !== 'missing') {
    return false;
  }

  const { bytes, parsed } = file;
  const before: BeforeRebuild = {
    entry: entriesBefore(entries),
    kept: new Map(),
    loaded: new Set(),
    missing: [catalogue, leadsTo.objectNumber],
  };
  const isEmpty = () => {
    return false;
  };

  try {
    const compare: Compare = {
      before,
      bytes,
      bytesAt: objectBytesReader(bytes, parsed),
      isEmpty,
      lacksPacked: packedCheck(file, false),
      listed: before.entry,
      parsed,
      rebuilt: new Map(),
      scanned: new Set(),
      skips,
      streams: new Map(),
      used: new Map(),
    };
    const { kind } = readAfterRebuild(file, compare, leadsTo.objectNumber);

    return kind === 'dictionary' || kind === 'unknown';
  } catch {
    // The rebuild check then reports the error.
    return false;
  }
};

/** A rebuild check when the last trailer's /Root isn't a reference, as PDFium then has no catalogue whatever else it finds. */
const withoutReference = (check: RebuildCheck) => {
  return check.fault?.type === 'direct' ? check : undefined;
};

/** The limit that says why PDFium may not read the object the last trailer names. */
const NAMED_FAULT_LIMIT: Record<NamedFaultKind, CheckLimit> = { kept: 'kept', missing: 'rebuilt', other: 'nodes', reference: 'nodes' };

/**
 * What PDFium reads when it can't use the catalogue copy it keeps and the last trailer names another object. `exact` says whether
 * the inspector reads that copy exactly as PDFium does.
 */
const namedAfterRebuild = (
  { fault, ...rebuilt }: RebuildCheck,
  { exact, objectNumber, reason }: { exact: boolean; objectNumber: number; reason: RebuildReason }
): RebuildCheck => {
  // PDFium's scan accepts object headers the inspector's doesn't, so it may find a dictionary after all.
  if (fault?.type === 'named') {
    const limited = [...new Set([NAMED_FAULT_LIMIT[fault.kind], ...rebuilt.limited])];

    return { ...rebuilt, catalogue: objectNumber, limited, reason, root: undefined, unusable: 'possible' };
  }

  // Syntax the two parsers split differently may also hide that trailer from PDFium.
  return { ...rebuilt, limited: [...new Set([...rebuilt.limited, ...(exact ? [] : ['nodes' as const])])] };
};

/** Adds the other objects PDFium reads differently, which matter only if it opens the file after all. */
const withOthers = (
  check: RebuildCheck,
  { differences: found, encrypted, limited }: Pick<RebuildCheck, 'differences' | 'encrypted' | 'limited'>
): RebuildCheck => {
  if (check.unusable === 'certain') {
    return check;
  }

  const others = found.filter(({ objectNumber }) => {
    return objectNumber !== check.catalogue;
  });

  return {
    ...check,
    differences: [...check.differences, ...others],
    ...(encrypted ? { encrypted } : {}),
    limited: [...new Set([...check.limited, ...limited])],
  };
};

/**
 * What PDFium does when the catalogue copy it keeps isn't a dictionary. It finds no catalogue, rebuilds the cross-references, and
 * still has that copy for the number. So it can't open the file, unless the last trailer names another object that is a
 * dictionary, which it then reads as the catalogue. `exact` says whether the inspector reads the copy exactly as PDFium does.
 * `leadsTo` is set when the copy is a reference. PDFium looks for a missing object again after the rebuild, so the result is
 * undefined when the scan finds a dictionary for it, but an object PDFium had read stays as it was.
 * `rebuilds` says PDFium rebuilds even if it keeps another copy, so what the scan finds holds when that isn't known.
 */
const unusableCatalogue = (
  file: RebuildFile,
  { differences: [copy], reason }: RebuildCheck,
  {
    entries,
    exact,
    leadsTo,
    rebuilds,
    skips,
  }: { entries: ReaderEntries; exact: boolean; leadsTo?: ReferenceTarget; rebuilds: boolean; skips: (objectNumber: number) => boolean }
): RebuildCheck | undefined => {
  const { objectNumber } = copy;
  const catalogue: Difference = { ...copy, kept: 'copy' };
  const unusable = (known: CheckLimit[], error?: string): RebuildCheck => {
    const limited = known.length || error !== undefined ? known : syntaxLimits(file);
    const unusableAs = limited.length || error !== undefined ? 'possible' : 'certain';

    return {
      catalogue: objectNumber,
      differences: [catalogue],
      error,
      limited,
      reason,
      ...(leadsTo ? { reference: true as const } : {}),
      unusable: unusableAs,
    };
  };

  const outranked = outrankedObjects(file, objectNumber, entries);
  const kept = { differences: withoutUnread([...outranked.differences.values()]), limited: outranked.limited };
  const known = entryLimits(file, entries);
  const unscanned = unscannedLimits(file, { known, leadsTo, rebuilds });
  const limits = [...known, ...unscanned];
  const found = !unscanned.length && findsMissing(file, entries, skips, { catalogue: objectNumber, leadsTo });

  if (limits.length && !rebuilds) {
    return found ? undefined : withOthers(unusable(limits), kept);
  }

  const before: BeforeRebuild = {
    entry: entriesBefore(entries),
    kept: new Map([[objectNumber, catalogue], ...outranked.differences]),
    ...lookedFor(objectNumber, leadsTo),
  };
  const rebuilt = rebuildCheck(file, 'unusable-root', skips, { before, catalogue: objectNumber });

  if (rebuilt.root) {
    return namedAfterRebuild(
      { ...rebuilt, limited: [...limits, ...rebuilt.limited, ...outranked.limited] },
      { exact, objectNumber, reason }
    );
  }

  if (found) {
    return withoutReference(rebuilt);
  }

  const open = [
    ...limits,
    ...(leadsTo?.kind === 'missing' ? missingLimits(rebuilt) : []),
    ...rootLimits(file, objectNumber, rebuilt.fault),
  ];
  const check = unusable([...new Set(open)], rebuilt.error);

  return withOthers(check, rebuilds ? { ...rebuilt, limited: [...rebuilt.limited, ...outranked.limited] } : kept);
};

type XRefStmFailure = Extract<ReturnType<typeof inspectionReaderXRefStmFailure>, { fault: XRefStmFault }>;

/** Whether the inspector has an in-use cross-reference entry for a number. */
const hasEntry = (parsed: ParsedDocument, objectNumber: number) => {
  const entry = parsed.xref.get(objectNumber);

  return entry !== undefined && entry.type !== 'free';
};

/** The reasons for which PDFium reads the catalogue through an entry it keeps, so it uses the other entries it keeps too. */
const KEPT_ROOT_REASONS: RebuildReason[] = ['generation-root', 'older-root', 'unparsed-root'] satisfies KeptCopyReason[];

/** Whether what PDFium reads for the catalogue is a dictionary, or may be one. */
const mayBeCatalogue = (kind: ObjectKind | undefined) => {
  return kind === undefined || kind === 'dictionary' || kind === 'unknown';
};

/** The rebuild PDFium makes when the first in-use entry of the oldest table doesn't lead to its object. */
const firstEntryCheck = (
  file: RebuildFile,
  root: EngineRef,
  skips: (objectNumber: number) => boolean,
  { oldest }: Pick<ReaderEntries, 'oldest'>
) => {
  return withCatalogue(rebuildCheck(file, 'first-entry', skips, { catalogue: root.objectNumber, oldest }), root);
};

/** What PDFium takes the catalogue copy it keeps for, and what it does when that copy neither is nor leads to a dictionary. */
const keptCopyCheck = (
  file: RebuildFile,
  root: EngineRef,
  catalogue: RebuildCheck,
  { rebuilds, skips }: { rebuilds: boolean; skips: (objectNumber: number) => boolean }
) => {
  const entries = inspectionReaderEntries();
  const { pdfium } = catalogue.differences[0];
  const { exact, kind } = keptCopyKind(file, root.objectNumber, pdfium, entries);
  const leadsTo = kind === 'reference' ? keptReference(file, root.objectNumber, pdfium, entries) : undefined;
  const read = kind === 'reference' ? leadsTo?.kind : kind;

  if (mayBeCatalogue(read)) {
    return { kind };
  }

  if (hidesEntries(file, entries) || keepsEntries(file, entries)) {
    return { check: unusableCatalogue(file, catalogue, { entries, exact, leadsTo, rebuilds, skips }), kind };
  }

  // The caller scans the file anyway for a copy with a higher generation.
  const scans = catalogue.reason === 'generation-root' || !unscannedLimits(file, { known: [], leadsTo, rebuilds }).length;

  return scans ? { check: firstEntryCheck(file, root, skips, entries), kind } : { kind };
};

/**
 * What PDFium does when it keeps a catalogue copy that isn't a dictionary, in a file whose skipped `/XRefStm` entries leave it
 * without the catalogue or a page. It reads the catalogue before it looks for a page. Undefined when there is no such copy.
 */
const unusableBeforeRebuild = (file: RebuildFile, root: EngineRef, skips: (objectNumber: number) => boolean) => {
  // An entry that leads to no copy makes PDFium rebuild, which the caller's check covers with one scan of the file.
  const catalogue = readsCatalogue(file, root) ? keptCatalogue(file, root.objectNumber, skips) : undefined;

  return catalogue && keptCopyCheck(file, root, catalogue, { rebuilds: true, skips }).check;
};

/** Whether PDFium reads a catalogue through the entry it keeps for it. It keeps that object when it rebuilds the cross-references. */
const readsCatalogue = (file: RebuildFile, root: EngineRef) => {
  const { entry } = inspectionReaderEntry(root.objectNumber);

  return entry?.type === 'compressed'
    ? keptStreamEntry(file, entry.streamObjNum, inspectionReaderEntries()) !== undefined
    : keptEntry(file, root.objectNumber, entry);
};

/** An entry with the one for the object stream it is packed in. */
const withStream = (entry: CopyEntries['entry'], entryOf: (objectNumber: number) => CopyEntries['entry']): CopyEntries => {
  return { entry, stream: entry?.type === 'compressed' ? entryOf(entry.streamObjNum) : undefined };
};

/**
 * PDFium's entry for a number, when that or the object stream it leads into gives another place than the inspector's. It compares
 * offsets as they are, because looking for the object after one can go through a long run of whitespace.
 */
const otherEntry = ({ parsed }: RebuildFile, { entries }: ReaderEntries, objectNumber: number): RebuildEntry | undefined => {
  const isElsewhere = (id: number) => {
    const entry = entries.get(id)?.entry;

    return entry?.type === 'uncompressed' && !sameOffset(entry, parsed.xref.get(id));
  };

  const entry = entries.get(objectNumber)?.entry;

  if (entry?.type === 'compressed') {
    return !samePackedPlace(entry, parsed.xref.get(objectNumber)) || isElsewhere(entry.streamObjNum) ? entry : undefined;
  }

  return entry?.type === 'uncompressed' && isElsewhere(objectNumber) ? entry : undefined;
};

/**
 * The copies PDFium read on its way to a page and keeps, where they aren't the inspector's or already in `known`. `unread` has the
 * objects left when the limits are used up, as many entries can lead to one large object or a long run of whitespace.
 */
const readCopies = (file: RebuildFile, loaded: Set<number>, readers: ReaderEntries, known?: Map<number, Difference>) => {
  const { xref } = file.parsed;
  const reader = numberedObjectReader(file.bytes, file.parsed, MAX_READ_COPY_BYTES);
  const copies = new Map<number, Difference>();
  const unread = new Set<number>();
  let compared = 0;

  const entryOf = (objectNumber: number) => {
    return readers.entries.get(objectNumber)?.entry;
  };

  for (const objectNumber of loaded) {
    const entry = known?.has(objectNumber) ? undefined : otherEntry(file, readers, objectNumber);
    const used = xref.get(objectNumber);

    if (!entry) {
      continue;
    }

    if (reader.exhausted() || compared >= MAX_REBUILT_NODES) {
      unread.add(objectNumber);
      continue;
    }

    compared++;

    const inspector = withStream(used, (streamNumber) => {
      return xref.get(streamNumber);
    });

    if (!isSameCopy(file, objectNumber, inspector, withStream(entry, entryOf), reader)) {
      copies.set(objectNumber, { objectNumber, pdfium: entry, read: true, ...(used && used.type !== 'free' ? { used } : {}) });
    }
  }

  return { copies, unread };
};

/** Whether PDFium's entry for a number, and for the object stream that leads into, may give it an object. */
const mayLeadToObject = ({ entries }: ReaderEntries, objectNumber: number) => {
  const entry = entries.get(objectNumber)?.entry;
  const holder = entry?.type === 'compressed' ? entries.get(entry.streamObjNum)?.entry : entry;

  return holder?.type === 'uncompressed';
};

/** What a rebuild starts from. See `rebuildCheck`. */
interface RebuildStart {
  before?: BeforeRebuild;
  loaded: boolean;
  readBefore?: BeforeRebuild;
  /** Why the inspector may not know which objects PDFium had read. */
  unsure?: CheckLimit[];
}

/**
 * What a rebuild for a missing catalogue or page starts from: the objects PDFium had read on its way to a page. It had read none
 * when it stopped at the oldest section.
 */
const readOnTheWay = (file: RebuildFile, root: EngineRef): RebuildStart => {
  const entries = inspectionReaderEntries();

  if (!keepsEntries(file, entries)) {
    const entry: BeforeRebuild['entry'] = (objectNumber) => {
      return { complete: true, entry: entries.oldest.get(objectNumber) };
    };

    return { loaded: false, readBefore: { entry, kept: new Map(), loaded: new Set() } };
  }

  const loaded = readsCatalogue(file, root);

  try {
    const { limited, loaded: read, page, unread: unknown, unusable } = keptPages(file, root, new Map(), entries, true);

    // PDFium keeps a catalogue that isn't a dictionary too, and may then not open the file. The check for a kept copy says so.
    if (unusable) {
      return { loaded };
    }

    const readBefore = { entry: entriesBefore(entries), kept: new Map<number, Difference>(), loaded: read };
    const { copies, unread } = readCopies(file, read, entries);
    const unreadable = [...unknown].filter((objectNumber) => {
      return mayLeadToObject(entries, objectNumber);
    });
    const unsure = [
      ...entryLimits(file, entries),
      ...limited,
      ...(page === 'found' ? ['rebuild' as const] : []),
      ...(unread.size ? ['nodes' as const] : []),
    ];

    return unsure.length
      ? {
          loaded,
          readBefore: {
            ...readBefore,
            doubtful: new Set([
              ...copies.keys(),
              ...unread,
              ...unreadable.filter((objectNumber) => {
                return otherEntry(file, entries, objectNumber);
              }),
            ]),
            unread: new Set(unreadable),
          },
          unsure,
        }
      : { before: { ...readBefore, kept: copies }, loaded };
  } catch {
    return { loaded };
  }
};

/** What PDFium reads when it keeps other entries than the inspector. A rebuild the catalogue causes replaces the entries it kept. */
const keptEntries = (file: RebuildFile, root: EngineRef, skips: (objectNumber: number) => boolean) => {
  const listed = hasEntry(file.parsed, root.objectNumber);
  const catalogue = (listed ? keptCatalogue : catalogueWithoutEntry)(file, root.objectNumber, skips);

  if (!catalogue) {
    return listed ? keptObjects(file, root, catalogue, skips) : undefined;
  }

  if (!KEPT_ROOT_REASONS.includes(catalogue.reason)) {
    return catalogue;
  }

  const { check, kind } = keptCopyCheck(file, root, catalogue, { rebuilds: false, skips });

  if (check) {
    return check;
  }

  // For a copy with a higher generation, following it to a page says whether the inspector can read it.
  const unread = kind !== 'dictionary' && catalogue.reason !== 'generation-root';

  return keptObjects(file, root, unread ? { ...catalogue, limited: [...catalogue.limited, 'nodes'] } : catalogue, skips);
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

  if (complete && keptEntry(file, catalogue, kept)) {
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
  const readBefore = { entry: failure.entry, kept: new Map<number, Difference>(), loaded: new Set<number>() };
  const check = rebuildCheck(file, 'xrefstm-rebuild', skips, { catalogue, readBefore });

  if (catalogue === undefined) {
    return check;
  }

  const found = check.differences.some(({ objectNumber }) => {
    return objectNumber === catalogue;
  });

  if (found) {
    return keepsRoot(check) ? { ...check, catalogue } : check;
  }

  return !hasEntry(file.parsed, catalogue) && settled(check) ? catalogueNotFound(file, catalogue, check, failure) : check;
};

/** The reasons for which PDFium reads other objects without rebuilding the cross-references. */
const KEPT_REASONS: RebuildReason[] = [...KEPT_ROOT_REASONS, 'generation-objects'];

/** Why PDFium rebuilds after a count of the pages that gives it none. */
const COUNT_REASONS = { limit: 'page-limit', none: 'no-pages' } as const satisfies Partial<Record<PageCount, RebuildReason>>;

/** Whether PDFium rebuilds because of the number of pages it counts, and not because of the entries it reads. */
export const followsCount = (reason: RebuildReason | undefined) => {
  return reason === 'no-pages' || reason === 'page-limit';
};

/** What PDFium's count of the pages comes to through the entries it keeps, and what it has looked for by then. */
interface CountedPages {
  count: PageCount;
  /** The numbers of the objects it had read, which it keeps when it rebuilds. */
  loaded: Set<number>;
  /** The numbers it had found no object for. It looks for those again after a rebuild. */
  missing: number[];
}

/** The object streams that hold any of these objects. */
const containersOf = ({ entries }: ReaderEntries, objectNumbers: Iterable<number>) => {
  return new Set(
    [...objectNumbers].flatMap((objectNumber) => {
      const entry = entries.get(objectNumber)?.entry;

      return entry?.type === 'compressed' ? [entry.streamObjNum] : [];
    })
  );
};

/** Works something out once for each file. */
const oncePerFile = <T>(work: (file: RebuildFile, root: EngineRef) => T) => {
  const known = new WeakMap<RebuildFile, { value: T }>();

  return (file: RebuildFile, root: EngineRef) => {
    const result = known.get(file) ?? { value: work(file, root) };

    known.set(file, result);

    return result.value;
  };
};

/**
 * What PDFium's count comes to when it reads the inspector's objects, and those objects. Most files need no more than their root's
 * /Count for that.
 */
const inspectorCount = oncePerFile(({ parsed }, root) => {
  const objects = new Map<number, PdfObject | undefined>();
  const objectOf = objectsByNumber(parsed, objects);

  return {
    ...countFrom(root, (value) => {
      return value?.type === 'ref' ? objectOf(value.objectNumber) : value;
    }),
    objects,
  };
});

/** The decoded data of an object stream, or undefined when its encrypted data is damaged, as PDFium may then read other data. */
const packedData = ({ parsed }: RebuildFile, streamNumber: number, generation: number) => {
  const stream = parsed.getObject(PdfRef.of(streamNumber, generation)) ?? undefined;

  return isStream(stream) && !inspectionStreamCiphertextFaults(stream) ? inspectionPackedData(stream).data : undefined;
};

/** Whether the objects PDFium read, and the object streams they are packed in, are written in a way that it reads as the inspector does. */
const arePlainObjects = (file: RebuildFile, { entries }: ReaderEntries, loaded: Set<number>, containers: Set<number>) => {
  const budget = syntaxBudget(MAX_PLAIN_TREE_STEPS, true);

  const isPlain = (offset: number, data?: Uint8Array) => {
    return checkPlainObject(file.bytes, inspectionObjectStart(file.bytes, offset), data, budget) === 'plain';
  };

  return (
    [...loaded].every((objectNumber) => {
      const entry = entries.get(objectNumber)?.entry;

      return entry?.type === 'compressed' || (entry?.type === 'uncompressed' && isPlain(entry.offset));
    }) &&
    [...containers].every((objectNumber) => {
      const entry = entries.get(objectNumber)?.entry;
      const data = entry?.type === 'uncompressed' ? packedData(file, objectNumber, entry.generation) : undefined;

      return entry?.type === 'uncompressed' && data !== undefined && isPlain(entry.offset, data);
    })
  );
};

/** The numbers that lead to an object, and those that lead to none. */
const splitFound = (objects: Map<number, PdfObject | undefined>) => {
  const loaded: number[] = [];
  const missing: number[] = [];

  for (const [objectNumber, object] of objects) {
    (object ? loaded : missing).push(objectNumber);
  }

  return { loaded, missing };
};

/** Whether PDFium's entries lead it to the inspector's objects, and to none where the inspector has none. */
const leadToObjects = (file: RebuildFile, entries: ReaderEntries, objects: Map<number, PdfObject | undefined>) => {
  const reader = numberedObjectReader(file.bytes, file.parsed, MAX_KEPT_OBJECT_BYTES);
  const { entryOf, packed } = keptSource(file, new Map(), entries, reader);

  return [...objects].every(([objectNumber, object]) => {
    const entry = entryOf(objectNumber);

    if (!object || !entry || entry === 'unknown') {
      return !object && !entry;
    }

    return entry.type === 'compressed'
      ? packed(objectNumber, entry) !== undefined
      : sameOffset(file.parsed.xref.get(objectNumber), entry) && reader.holds(entry.offset, objectNumber);
  });
};

/** Counts the pages through the entries PDFium keeps. Its count is the inspector's when it reads the same objects for that. */
const countEntries = (file: RebuildFile, root: EngineRef, entries: ReaderEntries): CountedPages => {
  const { count, objects } = inspectorCount(file, root);

  if (leadToObjects(file, entries, objects)) {
    const { loaded, missing } = splitFound(objects);

    return { count, loaded: new Set(loaded), missing };
  }

  const reader = pathReader(file, (numbered) => {
    const source = keptSource(file, new Map(), entries, numbered);

    /** Whether the entry for an object stream leads to no object with its number, so PDFium finds nothing packed in it. */
    const lacksStream = (streamNumber: number) => {
      const entry = entries.entries.get(streamNumber)?.entry;

      return entry?.type === 'uncompressed' && !numbered.exhausted() && !numbered.holds(entry.offset, streamNumber);
    };

    return {
      ...source,
      entryOf: (objectNumber) => {
        const entry = entries.entries.get(objectNumber)?.entry;

        return entry?.type === 'compressed' && lacksStream(entry.streamObjNum) ? undefined : source.entryOf(objectNumber);
      },
      settles: true,
    };
  });
  const { count: counted } = countFrom(root, reader.resolve);

  return { count: reader.limited.size ? 'unknown' : counted, loaded: new Set(reader.loaded()), missing: reader.missing() };
};

/**
 * What PDFium's count comes to through the entries it keeps. That it finds no page, or too many, is unknown unless it certainly reads
 * each object on the way so.
 */
const keptCount = oncePerFile((file, root): CountedPages => {
  const entries = inspectionReaderEntries();
  const counted = countEntries(file, root, entries);
  const { count, loaded } = counted;
  const isKnown =
    count === 'pages' ||
    count === 'unknown' ||
    (keepsLoaded(file, entries) && arePlainObjects(file, entries, loaded, containersOf(entries, loaded)));

  return isKnown ? counted : { ...counted, count: 'unknown' };
});

/**
 * The encryption settings PDFium reads: the values it needs, and every object with a part of them. They're read straight from the file,
 * as a read through the parser can add warnings to the file's list, for example when a reference has the wrong generation.
 */
const encryptionSettings = oncePerFile(({ bytes, parsed }) => {
  const { value } = parsed.encryptEntry;
  const encrypt = value?.type === 'null' ? undefined : value;
  const { entries } = inspectionReaderEntries();
  const { read } = numberedObjectReader(bytes, parsed, MAX_KEPT_OBJECT_BYTES);

  const valueOf = (value: PdfObject | undefined) => {
    if (value?.type !== 'ref') {
      return value;
    }

    // PDFium follows a reference in the dictionary only when the dictionary is an object of its own.
    const entry = encrypt?.type === 'ref' ? entries.get(value.objectNumber)?.entry : undefined;

    // The inspector decrypts the file with its own copy, so another one says nothing about what PDFium does.
    return entry?.type === 'uncompressed' && sameOffset(parsed.xref.get(value.objectNumber), entry)
      ? read(entry.offset, value.objectNumber)?.value
      : undefined;
  };

  const valueIn = (dictionary: PdfObject | undefined, key: string) => {
    return isDict(dictionary) ? valueOf(dictionary.get(key)) : undefined;
  };

  const nameIn = (dictionary: PdfObject | undefined, key: string) => {
    const name = valueIn(dictionary, key);

    return name?.type === 'name' ? name.value : undefined;
  };

  /** The number at a key, undefined without the key, or NaN for another value, as the inspector can't tell what PDFium makes of that. */
  const numberIn = (dictionary: PdfObject | undefined, key: string) => {
    const number = valueIn(dictionary, key);

    if (!isDict(dictionary) || !dictionary.has(key)) {
      return undefined;
    }

    return number?.type === 'number' ? number.value : Number.NaN;
  };

  const settings = valueOf(encrypt);
  const filters = valueIn(settings, 'CF');
  const [streams, strings] = ['StmF', 'StrF'].map((key) => {
    return nameIn(settings, key);
  });
  const [streamFilter, stringFilter] = [streams, strings].map((name) => {
    return name === undefined ? undefined : valueIn(filters, name);
  });

  return {
    // The inspector takes this name for the boolean. PDFium doesn't, and gets another key.
    hasOddKey: nameIn(settings, 'EncryptMetadata') === 'false',
    length: numberIn(settings, 'Length'),
    // PDFium needs one filter for streams and strings.
    method: streams === strings ? nameIn(streamFilter, 'CFM') : undefined,
    ownLength: numberIn(streamFilter, 'Length'),
    read: [encrypt, settings, filters, streamFilter, stringFilter],
  };
});

/** The bits of a key length that is in bytes when it is below 40. */
const inBits = (length: number) => {
  return length < 40 ? 8 * length : length;
};

/** The bits of the key PDFium decrypts a file with. A crypt filter's own /Length comes first, for version 4 only. */
const keyBits = (version: number, length: number | undefined, ownLength: number | undefined) => {
  if (version < 4) {
    return version === 1 ? 40 : (length ?? 40);
  }

  if (version === 4) {
    return inBits(ownLength === undefined || ownLength === 0 ? (length ?? 128) : ownLength);
  }

  return inBits(length ?? 256);
};

const CIPHERS: Partial<Record<string, CipherName>> = { AESV2: 'AES-128', AESV3: 'AES-256', V2: 'RC4' };

/** Whether PDFium takes a key of these bits for a cipher, and it's the inspector's key. */
const takesKey = (cipher: CipherName, bits: number, { keyLengthBits, revision, version }: FileDecrypter['encryptDict']) => {
  if (version === 5) {
    return revision === 6 && cipher === 'AES-256' && bits === 256;
  }

  // The key comes from an MD5 hash, so it never has more than 128 bits.
  return revision < 5 && bits === Math.min(keyLengthBits, 128) && (cipher === 'RC4' || (cipher === 'AES-128' && bits === 128));
};

/**
 * Whether PDFium is known to open a file that the inspector could decrypt, or that isn't encrypted. PDFium rejects some settings that
 * the inspector accepts. It opens the file when it gets the same key and cipher from them. Settings that few files have don't count.
 */
const isDecrypted = oncePerFile((file, root) => {
  const { hasOddKey, length, method, ownLength, read } = encryptionSettings(file, root);
  const [encrypt, settings] = read;

  if (!file.parsed.securityHandler || !settings || hasOddKey) {
    return !encrypt;
  }

  const { encryptDict, handlers } = file.parsed.securityHandler as FileDecrypter;
  const [, identifier] = file.parsed.encryptEntry.stored;

  // PDFium can take other settings or another file identifier when it rebuilds.
  if (file.parsed.encryptEntry.hasLaterStream) {
    return false;
  }

  // After a rebuild, PDFium doesn't follow a reference to the file identifier, which these keys need.
  if (identifier !== undefined && encryptDict.revision < 5) {
    return false;
  }

  const cipher = encryptDict.version < 4 ? 'RC4' : CIPHERS[method ?? ''];

  // The inspector doesn't follow a reference to a cipher's name.
  return cipher === handlers.streamHandler.algorithm && takesKey(cipher, keyBits(encryptDict.version, length, ownLength), encryptDict);
});

/** Whether PDFium's count is known to give it no pages, or too many, so it rebuilds the cross-references if it opens the file. */
const countsNoPages = (file: RebuildFile, root: EngineRef) => {
  const { count } = keptCount(file, root);

  return count === 'none' || count === 'limit';
};

/**
 * The numbers of the objects PDFium reads for the encryption settings, before it looks for the catalogue. Streams on the way to a page
 * add none, as those with plain syntax give their /Length and other settings directly.
 */
const encryptionNumbers = (file: RebuildFile, root: EngineRef) => {
  const references = new Set<string>();

  for (const value of encryptionSettings(file, root).read) {
    if (value) {
      collectReferences(value, references);
    }
  }

  const numbers = [...references].map((id) => {
    return Number.parseInt(id, 10);
  });

  // The file identifier can be an object too.
  const [, identifier] = file.parsed.encryptEntry.stored;

  return identifier === undefined ? numbers : [...numbers, identifier];
};

/** Whether PDFium's rebuild certainly finds nothing for the numbers, so it goes on without objects for them. */
const staysMissing = (file: RebuildFile, objectNumbers: number[]) => {
  if (!objectNumbers.length) {
    return true;
  }

  const scan = file.scan();

  if (scan.limited.length || hasUnreadStream(file) || scan.entries(new Set(objectNumbers)).size) {
    return false;
  }

  // Each search for a header goes through the whole file.
  return objectNumbers.length > MAX_REBUILD_SEARCHES
    ? !scan.irregular && !syntaxLimits(file).length
    : objectNumbers.every((objectNumber) => {
        return !hasOtherHeader(file.bytes, objectNumber, -1, () => {
          return false;
        });
      });
};

/** Whether PDFium certainly takes the same object as the catalogue after a rebuild. */
const keepsCatalogue = (file: RebuildFile, { objectNumber }: EngineRef) => {
  if (!hasLaterRoot(file.bytes, 0, objectNumber)) {
    return true;
  }

  const scan = file.scan();

  return isCertainScan(file, scan) && scan.root?.ref?.objectNumber === objectNumber;
};

/** Whether PDFium counts pages, or a rebuild that follows its count changes nothing that count depends on. */
const settlesTree = (file: RebuildFile, root: EngineRef, found: Difference[]) => {
  const { count, loaded, missing } = keptCount(file, root);

  if (count === 'unknown' || count !== inspectorCount(file, root).count) {
    return false;
  }

  if (count === 'pages') {
    return true;
  }

  const readsOthers = found.some(({ objectNumber }) => {
    return loaded.has(objectNumber);
  });

  // An object packed in a stream with a wrong entry is found once the rebuild finds that stream.
  const needed = new Set([...missing, ...containersOf(inspectionReaderEntries(), missing)]);

  return !readsOthers && keepsCatalogue(file, root) && staysMissing(file, [...needed]);
};

/**
 * What PDFium reads after it rebuilds the cross-references because of its count. It keeps every object it had read, and the rebuild
 * replaces the entries of the others that it finds. `known` has the objects PDFium reads differently through the entries it had.
 */
const countRebuild = (
  file: RebuildFile,
  root: EngineRef,
  skips: (objectNumber: number) => boolean,
  { count, known, loaded, missing }: CountedPages & { count: keyof typeof COUNT_REASONS; known: Difference[] }
) => {
  const entries = inspectionReaderEntries();
  const read = new Set([...loaded, ...encryptionNumbers(file, root)]);
  const kept = new Map(
    known.map((difference) => {
      return [difference.objectNumber, difference];
    })
  );
  const { copies, unread } = readCopies(file, read, entries, kept);
  const lacksRoot = missing.includes(root.objectNumber);
  const { pages, ...rebuilt } = rebuildCheck(file, lacksRoot ? 'missing-root' : COUNT_REASONS[count], skips, {
    before: {
      doubtful: unread,
      entry: entriesBefore(entries),
      kept: new Map([...copies, ...kept]),
      loaded: read,
      settled: true,
    },
    catalogue: root.objectNumber,
    loaded: !lacksRoot,
    unsure: ['nodes'],
  });
  const found = withCatalogue(rebuilt, root);
  // PDFium keeps a catalogue it had read, whatever the rebuild finds.
  const check = lacksRoot
    ? unlessLacksCatalogue(file, root, found, (objectNumber) => {
        return entries.entries.get(objectNumber)?.entry;
      })
    : found;

  // Nothing is said about a rebuild that leaves everything as it was.
  if (isQuiet(check) || !(pages || count === 'limit')) {
    return check;
  }

  // PDFium counts the pages the same way again.
  if (settlesTree(file, root, known)) {
    const { hasTree } = inspectorCount(file, root);
    const result = pages ? ('empty' as const) : ('limit' as const);

    return { ...check, noPage: { catalogue: catalogueId(file, root.objectNumber), hasTree, result } };
  }

  return pages ? { ...check, pages } : check;
};

/** Whether a check says that PDFium keeps its entries, with nothing left open. */
const keepsKnownEntries = ({ error, limited, reason, unusable }: RebuildCheck) => {
  return KEPT_REASONS.includes(reason) && !unusable && !error && !limited.some(isOpen);
};

/**
 * What PDFium reads when it keeps the entries it loads, once it has counted the pages: it rebuilds the cross-references when it counts
 * none, or too many. `check` has what it reads through those entries. Where the count isn't known, or PDFium may not open the file, that
 * stays as it is.
 */
const withPageCount = (
  file: RebuildFile,
  root: EngineRef,
  skips: (objectNumber: number) => boolean,
  check: RebuildCheck | undefined
): RebuildCheck | undefined => {
  if (check && !keepsKnownEntries(check)) {
    return check;
  }

  try {
    const { count, ...counted } = keptCount(file, root);

    return (count === 'none' || count === 'limit') && isDecrypted(file, root)
      ? countRebuild(file, root, skips, { ...counted, count, known: check?.differences ?? [] })
      : check;
  } catch {
    // The page tree has a warning of its own for an object that can't be read.
    return check;
  }
};

/** Whether PDFium ends up with the page tree the inspector reads, if it reads the inspector's objects at first. */
const keepsTree = (file: RebuildFile, check: RebuildCheck | undefined) => {
  const root = file.parsed.trailer.getRef('Root');

  try {
    return root !== undefined && settlesTree(file, root, check?.differences ?? []);
  } catch {
    return false;
  }
};

/**
 * The objects PDFium reads differently from the inspector because it rebuilds the cross-references, or keeps an entry the
 * inspector doesn't. PDFium rebuilds them when it fails to load the `/XRefStm` stream of an xref table section other than
 * the oldest, whether or not the inspector could parse that stream. Otherwise it skips some `/XRefStm` entries the inspector
 * uses: the oldest section's, those in a cross-reference stream, and those whose number the same section's table marks free
 * with a non-zero generation. When that, and the other entries it then keeps, leave it without the catalogue or a page, it
 * rebuilds the cross-references by scanning the file, and the last copy of each object wins. A catalogue the
 * cross-references give no in-use entry has the same effect, and so does an in-use one whose
 * entry PDFium keeps free because of its generation rules or an `/XRefStm`
 * stream the inspector can't parse. The same rules can leave PDFium an in-use entry with a higher generation, and such a
 * stream can give it another entry, for the catalogue. When the copy that entry gives is neither a dictionary nor a
 * reference, the check says so instead of reporting that PDFium finds no page. For other objects, PDFium reads the copy an
 * outranking in-use entry gives, or none when it doesn't lead to the object, and rebuilds when that leaves it no page. Normal
 * files, where PDFium finds the objects the entries give, report none.
 */
const rebuildOrKept = (file: RebuildFile, xrefStm: XRefStmFailure | undefined): RebuildCheck | undefined => {
  const { parsed } = file;
  const root = parsed.trailer.getRef('Root');
  const skipped = new Set(inspectionReaderSkippedNumbers());
  const skips = skippedBy(parsed, skipped);

  // PDFium rebuilds as soon as it fails to load an /XRefStm stream, before any of the entry rules below apply.
  if (xrefStm) {
    const check = xrefStmRebuild(file, xrefStm, skips);

    return isQuiet(check) ? undefined : { ...check, xrefStm: { fault: xrefStm.fault, offset: xrefStm.offset } };
  }

  if (!root) {
    return undefined;
  }

  const entries = inspectionReaderEntries();

  // PDFium checks this entry as soon as it has read the oldest section, so none of the entry rules below apply either.
  if (dropsEntries(file, entries)) {
    return unlessLacksCatalogue(file, root, firstEntryCheck(file, root, skips, entries), (objectNumber) => {
      return entries.oldest.get(objectNumber);
    });
  }

  const reason = hasEntry(parsed, root.objectNumber) && skipped.size ? rebuildReason(parsed, skips) : undefined;

  // The other entries may still lead PDFium to a page. It then doesn't rebuild.
  return reason && !usesEntries(file, 'kept')
    ? (unusableBeforeRebuild(file, root, skips) ?? withReadCatalogue(rebuildCheck(file, reason, skips, readOnTheWay(file, root)), root))
    : withPageCount(file, root, skips, keptEntries(file, root, skips));
};

const unknownUse = (limit: keyof typeof USE_LIMIT_TEXT): PdfiumEntryUse => {
  return { because: USE_LIMIT_TEXT[limit], type: 'unknown' };
};

/**
 * Says whether the entry PDFium keeps for a number leads to the inspector's object: the same copy, or one with the same
 * content. Past the limits on copies and bytes it says no, as it does when PDFium finds no object there.
 */
const copyComparer = ({ bytes, parsed }: RebuildFile) => {
  const reader = numberedObjectReader(bytes, parsed, MAX_KEPT_OBJECT_BYTES);
  let compared = 0;

  return (objectNumber: number, used: XRefEntry, kept: XRefEntry) => {
    if (used.type === 'free' || kept.type !== 'uncompressed' || compared++ >= MAX_REBUILD_COMPARISONS || reader.exhausted()) {
      return false;
    }

    const copy = reader.read(kept.offset, objectNumber);

    if (copy && used.type === 'uncompressed' && reader.start(used.offset) === reader.start(kept.offset)) {
      return true;
    }

    return sameContent(parsed, copy && usedObject(parsed, objectNumber, used, reader), copy);
  };
};

/** Why the inspector may not have the entries PDFium keeps, or undefined when it does. */
const hiddenBy = (file: RebuildFile, entries: ReaderEntries, missed: boolean) => {
  if (!entries.complete) {
    return 'sections';
  }

  if (missed) {
    return 'xrefStm';
  }

  if (entries.looped) {
    return 'rebuild';
  }

  return hidesEntries(file, entries) ? 'layout' : undefined;
};

/**
 * Whether PDFium is known to drop its entries and rebuild because of the first one in the oldest table. When a section lists a number
 * twice, that may not be the row PDFium checks.
 */
const dropsEntries = (file: RebuildFile, entries: ReaderEntries) => {
  return !hiddenBy(file, entries, file.missed) && !entries.repeated && !keepsEntries(file, entries);
};

/**
 * Whether PDFium uses the entries it keeps, as they lead it to a page, or rebuilds the cross-references, for a file whose
 * `/XRefStm` streams it loads. `missed` says PDFium may read entries from a stream that the inspector didn't.
 */
const loadedUse = (file: RebuildFile, missed: boolean): PdfiumEntryUse => {
  const root = file.parsed.trailer.getRef('Root');
  const entries = inspectionReaderEntries();
  const hidden = hiddenBy(file, entries, missed);

  if (hidden || !root) {
    return unknownUse(hidden ?? 'rebuild');
  }

  if (!keepsEntries(file, entries)) {
    return { type: 'rebuilt' };
  }

  if (countsNoPages(file, root)) {
    return isDecrypted(file, root) ? { type: 'rebuilt' } : unknownUse('rebuild');
  }

  const { limited, page } = keptPages(file, root, new Map(), entries, true);

  if (page === 'unknown') {
    return unknownUse(limited.includes('outranked') ? 'bytes' : 'nodes');
  }

  return page === 'none' ? { type: 'rebuilt' } : { entries: entries.entries, leadsAlike: copyComparer(file), type: 'kept' };
};

/** Whether `check`, which the PDFium warnings come from, says PDFium does something else with its entries than `type`. */
const contradicts = (check: RebuildCheck | undefined, type: 'kept' | 'rebuilt') => {
  if (!check) {
    return false;
  }

  // PDFium rebuilds when it can't use the catalogue it keeps. A check that found no difference doesn't say PDFium keeps its entries.
  return !check.unusable && KEPT_REASONS.includes(check.reason) ? type === 'rebuilt' && check.differences.length > 0 : type === 'kept';
};

/** The entries PDFium uses, or unknown when the PDFium warnings say otherwise, so the two never disagree. */
const entryUse = (file: RebuildFile, { check, missed }: { check?: RebuildCheck; missed: boolean }): PdfiumEntryUse => {
  const use = loadedUse(file, missed);

  return (use.type === 'kept' || use.type === 'rebuilt') && contradicts(check, use.type) ? unknownUse('rebuild') : use;
};

/** Whether PDFium is known to find a page through the entries it keeps, or to find none. Reading a page tree node can throw. */
const usesEntries = (file: RebuildFile, type: 'kept' | 'rebuilt') => {
  try {
    return loadedUse(file, file.missed).type === type;
  } catch {
    return false;
  }
};

/**
 * The limits that leave open whether PDFium finds a catalogue after a rebuild, or whether it rebuilds at all. It always rebuilds
 * when it can't load an `/XRefStm` stream. The entries it skips only make it rebuild when no older ones lead it to a page.
 */
const faultLimits = (file: RebuildFile, { limited, reason }: RebuildCheck): CheckLimit[] => {
  const open = limited.filter((limit) => {
    return limit !== 'rebuilt' && limit !== 'comparisons';
  });

  if (reason === 'xrefstm-rebuild') {
    return open;
  }

  const rebuilds = (reason !== 'pages' && reason !== 'root') || usesEntries(file, 'rebuilt');

  return [...open, ...entryLimits(file, inspectionReaderEntries()), ...(rebuilds ? [] : ['rebuild' as const])];
};

/** Why PDFium may open the file after all. The syntax only matters when nothing else leaves it open. */
const openLimits = (file: RebuildFile, check: RebuildCheck, known: CheckLimit[]): CheckLimit[] => {
  const limits = [...faultLimits(file, check), ...known];

  return limits.length || check.error ? limits : syntaxLimits(file);
};

/**
 * Says that PDFium can't open the file when a rebuild leaves it no catalogue. The other objects it reads differently matter only
 * when that isn't certain.
 */
const withFault = (file: RebuildFile, check: RebuildCheck | undefined): RebuildCheck | undefined => {
  if (!check?.fault) {
    return check;
  }

  const { fault, root: _, ...rest } = check;
  const catalogue = fault.type === 'copy' ? file.parsed.trailer.getRef('Root')?.objectNumber : undefined;
  const limits = openLimits(file, check, fault.unsure ? ['structure'] : []);
  const certain = !limits.length && !check.error;
  const differences = check.differences.filter(({ objectNumber }) => {
    return !certain || objectNumber === catalogue;
  });

  return {
    ...rest,
    catalogue,
    differences,
    fault,
    limited: certain ? [] : [...new Set([...check.limited, ...limits])],
    unusable: certain ? 'certain' : 'possible',
  };
};

const SCAN_LIMITS: CheckLimit[] = [
  'decodedBytes',
  'filters',
  'headers',
  'objectStreams',
  'trailers',
  'unreadable',
] satisfies RebuildLimit[];

/** Whether a limit kept the scan from finding every object. */
const isScanLimit = (limit: CheckLimit) => {
  return SCAN_LIMITS.includes(limit);
};

/**
 * Whether PDFium rebuilds the cross-references while it loads them. It then can't open a file without a page. When it rebuilds because it
 * finds no catalogue or page, it opens one.
 */
const rebuildsWhileLoading = (file: RebuildFile, { reason }: RebuildCheck) => {
  return reason === 'xrefstm-rebuild' || !keepsEntries(file, inspectionReaderEntries());
};

/**
 * What PDFium does with a file when it finds no page from the catalogue it has after a rebuild. When it can't open the file, the only
 * other objects that matter are those it reads on the way.
 */
const pagelessResult = (file: RebuildFile, check: RebuildCheck, pages: RebuiltPages): Partial<RebuildCheck> => {
  const { catalogue, hasTree, read } = pages;
  const limits = openLimits(file, check, pages.limited);

  if (limits.length || check.error) {
    return { limited: [...new Set([...check.limited, ...limits])], noPage: { catalogue, hasTree, result: 'possible' } };
  }

  if (!rebuildsWhileLoading(file, check)) {
    return { noPage: { catalogue, hasTree, result: 'empty' } };
  }

  const differences = check.differences.filter(({ objectNumber }) => {
    return read.has(objectNumber);
  });

  return {
    differences,
    // Past this limit, a listed copy may be the same as the inspector's.
    limited: differences.length && check.limited.includes('comparisons') ? ['comparisons'] : [],
    noPage: { catalogue, hasTree, result: 'unopened' },
    // PDFium rebuilds before it looks for the catalogue, whatever its entry for that is.
    reason: check.reason === 'xrefstm-rebuild' ? check.reason : 'first-entry',
  };
};

/** Says what PDFium does when a rebuild leaves it a catalogue but no page, or that the inspector can't tell. */
const withNoPage = (file: RebuildFile, check: RebuildCheck | undefined): RebuildCheck | undefined => {
  if (!check?.pages) {
    return check;
  }

  const { pages, ...rest } = check;

  // A scan that stopped early may have passed over a copy that leads to a page.
  if (check.unusable || check.limited.some(isScanLimit)) {
    return rest;
  }

  // PDFium doesn't rebuild for a missing catalogue or page when the entries it keeps lead it to one.
  if ((check.reason === 'pages' || check.reason === 'root') && usesEntries(file, 'kept')) {
    return rest;
  }

  if (pages.page === 'unknown') {
    return { ...rest, limited: [...new Set([...check.limited, 'nodes' as const])] };
  }

  return { ...rest, ...pagelessResult(file, check, pages) };
};

/**
 * What PDFium does with the cross-reference sections of a parse the inspector is unsure about: keeps them because they lead it to a page,
 * rebuilds them, or `unknown`. `loaded` has the entries of the objects it reads before it rebuilds, as it keeps those objects.
 */
export type ChainUse = { type: 'kept' | 'unknown' } | { loaded: Map<number, XRefEntry>; type: 'rebuilt' };

const pagesUse = (file: RebuildFile, root: EngineRef, entries: ReaderEntries): ChainUse => {
  const { loaded, page } = keptPages(file, root, new Map(), entries, true);
  const containers = containersOf(entries, loaded);
  // PDFium may read a damaged object stream otherwise.
  const arePlain = [...containers].every((objectNumber) => {
    const entry = entries.entries.get(objectNumber)?.entry;

    return entry?.type === 'uncompressed' && checkPlainPart(file.bytes, entry.offset) === 'plain';
  });

  if (!arePlain || page === 'unknown') {
    return { type: 'unknown' };
  }

  // PDFium can find a page by an entry the inspector can't use. The inspector shows more of such a file by a rebuild.
  // It also rebuilds when its count of the pages gets too high, as it then has none.
  if (page === 'found') {
    return { type: file.parsed.getPages().length > 0 && !inspectionPageWalk().pageCount?.overLimit ? 'kept' : 'unknown' };
  }

  return {
    loaded: new Map(
      [...loaded, ...containers].flatMap((objectNumber): [number, XRefEntry][] => {
        const entry = entries.entries.get(objectNumber)?.entry;

        return entry ? [[objectNumber, entry]] : [];
      })
    ),
    type: 'rebuilt',
  };
};

/** What PDFium does with the sections of a parse, before it looks for a page. */
const sectionsUse = (file: RebuildFile, entries: ReaderEntries): ChainUse => {
  const { bytes, streamAt } = file;
  const load = inspectionSectionsLoad(bytes, (offset) => {
    return checkPlainPart(bytes, offset) === 'plain';
  });

  if (!load) {
    return load === false ? { loaded: new Map(), type: 'rebuilt' } : { type: 'unknown' };
  }

  const xrefStm = inspectionReaderXRefStmFailure(bytes, streamAt, { decodedBytes: MAX_DECODED_BYTES });

  if (xrefStm && 'fault' in xrefStm) {
    return { loaded: new Map(), type: 'rebuilt' };
  }

  // The inspector's index leaves out the entries only PDFium can read.
  const hasUnparsed = [...entries.entries.values()].some(({ unparsed }) => {
    return unparsed;
  });

  if (hasUnparsed || entries.repeated || hiddenBy(file, entries, Boolean(xrefStm))) {
    return { type: 'unknown' };
  }

  return keepsEntries(file, entries) ? { type: 'kept' } : { loaded: new Map(), type: 'rebuilt' };
};

/** Whether the trailer or an object the inspector reads refers to one of these objects, or is packed in one. */
const refersToAny = (parsed: ParsedDocument, objectNumbers: number[]) => {
  const wanted = new Set(objectNumbers);

  if (!wanted.size) {
    return false;
  }

  const references = new Set<string>();

  collectReferences(parsed.trailer, references);

  // The settings can come from an older trailer.
  for (const objectNumber of parsed.encryptEntry.stored) {
    references.add(String(objectNumber));
  }

  for (const [objectNumber, entry] of inUse(parsed)) {
    // A packed object needs its object stream too.
    if (entry.type === 'compressed') {
      references.add(String(entry.streamObjNum));
    }

    const object = parsed.getObject(PdfRef.of(objectNumber, generationOf(entry)));

    if (object) {
      collectReferences(object, references);
    }
  }

  return [...references].some((id) => {
    return wanted.has(Number.parseInt(id, 10));
  });
};

/**
 * Whether the inspector reads no object for a number that something refers to or is packed in, although PDFium does. PDFium ignores a
 * table's free entry with generation 0, so it still has the entry from an older section.
 */
const losesObject = (parsed: ParsedDocument, { entries }: ReaderEntries) => {
  const used = inUse(parsed);

  return refersToAny(
    parsed,
    [...entries].flatMap(([objectNumber, { entry }]) => {
      return entry.type === 'free' || used.has(objectNumber) ? [] : [objectNumber];
    })
  );
};

/** What the checks of the sections need, without the inspector's records. */
const sectionsFile = (bytes: Uint8Array, parsed: ParsedDocument, streamAt: ObjectStreamReader | null): RebuildFile => {
  return { bytes, missed: false, parsed, records: [], ...keptScan({ bytes, records: [], streamAt }), streamAt };
};

/**
 * Whether PDFium can skip an object the file uses because its number, or its object stream's, isn't below /Size. Some writers leave only
 * the newest cross-reference stream out of /Size, which nothing refers to.
 */
const skipsObject = (parsed: ParsedDocument, { entries }: ReaderEntries) => {
  const size = parsed.trailer.get('Size');

  return (
    size?.type !== 'number' ||
    refersToAny(
      parsed,
      [...entries].flatMap(([objectNumber, { entry }]) => {
        return entry.type !== 'free' && objectNumber >= size.value ? [objectNumber] : [];
      })
    )
  );
};

/** Whether PDFium is known to load every section and to keep the entries, for every object the file uses. */
const keepsLoaded = (file: RebuildFile, entries: ReaderEntries) => {
  return sectionsUse(file, entries).type === 'kept' && !skipsObject(file.parsed, entries);
};

/**
 * Whether PDFium is known to keep the cross-reference entries it loads. When it rebuilds them by scanning the file, it can find objects
 * that the entries mark free or leave out. It can still rebuild later, if the entries lead it to no page.
 */
export const keepsSections = (bytes: Uint8Array, parsed: ParsedDocument) => {
  try {
    return keepsLoaded(sectionsFile(bytes, parsed, objectStreamReader(bytes, parsed)), inspectionReaderEntries());
  } catch {
    return false;
  }
};

/** Works out `ChainUse` for a parse. PDFium asks for a locked file's password before it looks for a page. */
export const chainUse = (bytes: Uint8Array, parsed: ParsedDocument, locked: boolean): ChainUse => {
  const root = parsed.trailer.getRef('Root');
  const file = sectionsFile(bytes, parsed, locked ? null : objectStreamReader(bytes, parsed));
  const entries = inspectionReaderEntries();
  const use = sectionsUse(file, entries);

  if (use.type !== 'kept') {
    return use;
  }

  // Without a security handler, no password would open the file. A rebuild may find the encryption entries these sections missed.
  if (locked) {
    return parsed.securityHandler ? use : { type: 'unknown' };
  }

  return root && !losesObject(parsed, entries) ? pagesUse(file, root, entries) : { type: 'unknown' };
};

/** Whether PDFium's rebuild is known to find what the inspector's scan finds, the last trailer included. */
const isCertainScan = (file: Pick<RebuildFile, 'bytes' | 'parsed'>, scan: ReturnType<ReturnType<typeof keptScan>['scan']>) => {
  return (
    !scan.limited.length &&
    !scan.irregular &&
    !scan.skippedStreams &&
    !mayReadLaterRoot(file, scan.root) &&
    !trailerLimits(file, scan.root).length
  );
};

/** Whether PDFium's rebuild gives the inspector's copy of every object, and of those PDFium read before it. */
const rebuildsAlike = (bytes: Uint8Array, parsed: ParsedDocument, records: PdfObjectRecord[], loaded: Map<number, XRefEntry>) => {
  const streamAt = objectStreamReader(bytes, parsed);
  const scan = keptScan({ bytes, records, streamAt }).scan();

  if (!isCertainScan({ bytes, parsed }, scan)) {
    return false;
  }

  const used = inUse(parsed);
  const rebuilt = scan.entries(new Set([...trackedNumbers(used, records), ...loaded.keys()]));
  const isRebuilt = (entry: XRefEntry | undefined, objectNumber: number) => {
    const pdfium = rebuilt.get(objectNumber);

    return entry && pdfium ? sameLocation(bytes, entry, pdfium) : !entry && !pdfium;
  };

  return (
    scan.root?.ref?.objectNumber === parsed.trailer.getRef('Root')?.objectNumber &&
    [...rebuilt.keys(), ...used.keys()].every((objectNumber) => {
      return isRebuilt(used.get(objectNumber), objectNumber);
    }) &&
    [...loaded].every(([objectNumber, entry]) => {
      return isRebuilt(entry, objectNumber);
    })
  );
};

/**
 * Why the inspector didn't use the sections PDFium may read: offsets that count from the header, a gap that an offset leads to, or
 * offsets that don't lead to their objects.
 */
export interface UnusedChain {
  cause: 'gap' | 'header' | 'offsets';
  use: ChainUse;
}

/** Says that PDFium may read other copies of objects than the inspector, which didn't use the sections PDFium may read. */
export const unusedChainWarnings = (bytes: Uint8Array, parsed: ParsedDocument, records: PdfObjectRecord[], { cause, use }: UnusedChain) => {
  try {
    // The scan takes as long as a rebuild, so a file read from the start, which PDFium doesn't read that way, goes without it.
    if (parsed.recoveredViaBruteForce && use.type === 'rebuilt' && rebuildsAlike(bytes, parsed, records, use.loaded)) {
      return [];
    }
  } catch {
    // The scan gives no answer, so the copies may differ.
  }

  if (cause === 'gap') {
    const does = parsed.recoveredViaBruteForce
      ? 'so it rebuilt the cross-references by scanning the file'
      : 'but a scan of the file found less, so it used the sections';

    return [
      `Cross-reference sections: whitespace or a comment comes before a section, so the offset that leads there may be wrong. The inspector can't tell that PDFium reads the file by its sections, ${does}. PDFium may read different copies of objects.`,
    ];
  }

  if (cause === 'offsets') {
    return [
      "Cross-reference sections: some offsets are wrong, and the inspector can't tell whether PDFium scans the file and finds the same objects. PDFium may read fewer objects, or different copies of them.",
    ];
  }

  const does = parsed.recoveredViaBruteForce ? 'rebuilt the cross-references by scanning the file' : 'counts from the start of the file';

  return [
    `Cross-reference offsets: the file has bytes before its %PDF header, and PDFium counts offsets from the header. That count leads to a cross-reference section, but the inspector can't tell that PDFium reads the file by it, so it ${does}. PDFium may read different copies of objects.`,
  ];
};

/** What PDFium reads differently from the inspector, and which cross-reference entries it uses, worked out on demand. */
export const pdfiumReading = function pdfiumReading(bytes: Uint8Array, parsed: ParsedDocument, records: PdfObjectRecord[]) {
  const streamAt = objectStreamReader(bytes, parsed);
  const xrefStm = inspectionReaderXRefStmFailure(bytes, streamAt, { decodedBytes: MAX_DECODED_BYTES });
  const failure = xrefStm && 'fault' in xrefStm ? xrefStm : undefined;
  const file: RebuildFile = {
    bytes,
    missed: xrefStm !== undefined && !failure,
    parsed,
    records,
    ...keptScan({ bytes, records, streamAt }),
    streamAt,
  };
  const check = withNoPage(file, withFault(file, rebuildOrKept(file, failure)));

  return {
    check,
    entryUse: (): PdfiumEntryUse => {
      if (check?.unusable === 'certain' || check?.noPage?.result === 'unopened') {
        return { type: 'unopened' };
      }

      if (failure) {
        return { type: 'rebuilt' };
      }

      try {
        return entryUse(file, { check, missed: file.missed });
      } catch {
        return unknownUse('rebuild');
      }
    },
    /** Whether PDFium ends up with the inspector's page tree, unless something else says that it reads other objects. */
    keepsTree: () => {
      return keepsTree(file, check);
    },
  };
};

const LIMIT_TEXT: Record<CheckLimit, string> = {
  comparisons: `it reached the inspection limit of ${MAX_REBUILD_COMPARISONS.toLocaleString('en-US')} byte comparisons, or compared as many bytes as the file has, so some copies listed may be identical`,
  decodedBytes: `it reached the inspection limit of ${MAX_DECODED_BYTES / 1024 / 1024} MiB of decoded object streams`,
  encrypted: 'the file is encrypted, so PDFium may ask for a password or stop before it looks for the catalogue',
  filters: 'the inspector passed over an object stream with several filters or a predictor, which PDFium may read',
  headers: `it reached the inspection limit of ${MAX_REBUILD_HEADERS.toLocaleString('en-US')} object headers`,
  kept: "PDFium may have read another copy of the object it takes as the catalogue, of one that object refers to, or of the object stream it is packed in, before the rebuild. It keeps what it read, so it may read a different catalogue, or have none if that copy isn't a dictionary",
  layout:
    'the file has bytes before its header and offsets that count from the start of the file, an xref table that PDFium numbers differently, or an oldest xref table whose first in-use entry is for an object in an object stream, so the inspector cannot tell which entries PDFium keeps',
  nodes:
    'the inspector could not read the catalogue or a page tree node the way PDFium does, so it cannot tell whether PDFium finds a page',
  objectStreams: `it reached the inspection limit of ${MAX_REBUILD_OBJECT_STREAMS.toLocaleString('en-US')} object streams`,
  outranked: `it reached the inspection limit of ${MAX_REBUILD_COMPARISONS.toLocaleString('en-US')} entries that PDFium keeps over the inspector's, or ${MAX_KEPT_OBJECT_BYTES / 1024 / 1024} MiB of the objects they lead to, so other objects that PDFium reads through such entries may not be listed`,
  rebuild: 'the inspector cannot tell whether PDFium rebuilds the cross-references',
  rebuilt:
    "the inspector finds no object for a number PDFium reads after it rebuilds, and PDFium's scan accepts object headers the inspector's does not, so it cannot tell whether PDFium reads one",
  repeated: 'a cross-reference section lists an object number more than once, so the inspector cannot tell which entry PDFium keeps',
  roots: 'the file has another /Root that the inspector does not read as the last trailer, so it cannot tell which catalogue PDFium reads',
  sections: 'the inspector could not parse a cross-reference section that PDFium may read, which may change the entries PDFium keeps',
  structure: 'the file has unusual syntax that PDFium may read differently, so PDFium may find another catalogue or another copy of it',
  syntaxSteps:
    'checking the syntax of the file takes more than the inspection limits allow, so PDFium may find another catalogue or another copy of it',
  trailer:
    'the last trailer in the file has unusual syntax, so PDFium may pass over it and read a different catalogue from the one it names',
  trailerSteps:
    'checking the syntax of the last trailer in the file takes more than the inspection limits allow, so PDFium may pass over it and read a different catalogue from the one it names',
  trailers: `it reached the inspection limit of ${MAX_RECOVERY_TRAILERS.toLocaleString('en-US')} trailers`,
  unreadable: 'the inspector could not read an object stream that PDFium may read, and read no more object streams after it',
};

/** Why it isn't known which entries PDFium uses, as the end of a sentence. */
export const USE_LIMIT_TEXT = {
  bytes: `the check read ${MAX_KEPT_OBJECT_BYTES / 1024 / 1024} MiB of objects without reaching a page`,
  layout: LIMIT_TEXT.layout,
  nodes: LIMIT_TEXT.nodes,
  rebuild: LIMIT_TEXT.rebuild,
  sections: LIMIT_TEXT.sections,
  xrefStm: 'the inspector cannot tell which entries PDFium reads from a cross-reference stream',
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

/** The /XRefStm stream PDFium can't load, with why when no other warning says so. */
const unloadedStream = ({ unusable, xrefStm }: Pick<RebuildCheck, 'unusable' | 'xrefStm'>) => {
  return xrefStm && unusable === 'certain'
    ? `the /XRefStm stream at offset ${xrefStm.offset}, because ${XREFSTM_FAULT_TEXT[xrefStm.fault]}`
    : 'an /XRefStm stream';
};

/** Why PDFium rebuilds when it keeps the catalogue entry of an `/XRefStm` stream the inspector can't parse. */
const UNPARSED_REBUILD =
  "PDFium keeps the catalogue entry of an /XRefStm stream the inspector couldn't parse, and that entry doesn't lead to the catalogue";

/** Why PDFium rebuilds when it keeps an in-use catalogue entry over the inspector's. */
const GENERATION_REBUILD =
  "PDFium keeps an in-use catalogue entry it reads before the one the inspector uses, and that entry doesn't lead to the catalogue";

/** Why PDFium rebuilds when it keeps entries over the inspector's and finds no page. */
const GENERATION_PAGES = 'PDFium keeps entries it reads before the ones the inspector uses, and finds no page through the entries it has';

/** What makes PDFium rebuild, where that needs no more than the reason, as the start of a sentence. */
const REBUILD_CAUSES: Partial<Record<RebuildReason, string>> = {
  'first-entry': "The first in-use entry of the oldest xref table doesn't lead to its object, so PDFium",
  'freed-root':
    "PDFium keeps an entry that marks the catalogue free, as it doesn't let an in-use entry replace a free one with a higher generation, so it",
  'generation-pages': `${GENERATION_PAGES}, so it`,
  'generation-rebuild': `${GENERATION_REBUILD}, so it`,
  'missing-root': "The catalogue's cross-reference entry doesn't lead to it, so PDFium",
  'no-pages': 'PDFium counts no pages, so it',
  'page-limit': `PDFium's own count of the pages reaches ${PDFIUM_PAGE_LIMIT.toLocaleString('en-US')}, which is too many for it, so it`,
  pages: "Without the /XRefStm entries it skips, PDFium can't find any page, so it",
  root: "Without the /XRefStm entries it skips, PDFium can't find the catalogue, so it",
  'unparsed-rebuild': `${UNPARSED_REBUILD}, so it`,
  'unusable-root': "The catalogue copy PDFium keeps isn't a dictionary, so it",
};

/** Why PDFium rebuilds, as the start of a sentence that ends with what it then reads. */
const rebuildCause = (reason: RebuildReason, check: Pick<RebuildCheck, 'unusable' | 'xrefStm'>) => {
  const cause = reason === 'xrefstm-rebuild' ? `PDFium can't load ${unloadedStream(check)}, so it` : REBUILD_CAUSES[reason];

  return cause
    ? `${cause} rebuilds the cross-references by scanning the file`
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

/** Says that PDFium passes over the inspector's entry for one it reads first, as the end of a clause. */
const refusal = (used: UsedEntry) => {
  const generation = generationOf(used);

  return `doesn't let the in-use entry, generation ${generation}${generation > MAX_GENERATION ? `, which is above ${MAX_GENERATION}` : ''}, replace it`;
};

/** Why PDFium keeps another entry for a number, as the start of a sentence. */
const SKIPPED_ENTRY = 'It keeps another in-use entry instead of the one the inspector uses';

/** Why PDFium reads a copy of the catalogue without a rebuild, as a sentence without its full stop. */
const copyCause = (reason: KeptCopyReason, used: UsedEntry, pdfium: RebuildEntry) => {
  if (reason === 'skipped-entry') {
    return `${SKIPPED_ENTRY}, so it reads the copy that entry gives, at ${entryText(pdfium)}`;
  }

  return reason === 'unparsed-root'
    ? `An /XRefStm stream the inspector couldn't parse gives the catalogue another entry, which PDFium keeps, at ${entryText(pdfium)}`
    : `It keeps an in-use entry it reads first, with generation ${generationOf(pdfium)}, and ${refusal(used)}, so it reads the copy the first entry gives, at ${entryText(pdfium)}`;
};

/**
 * Whether the rebuild finds no copy of a packed object. The scan adds no packed entries from encrypted object streams, so a
 * packed entry in that case is one the inspector or PDFium read before the rebuild.
 */
const onlyPacked = (check: RebuildCheck, { copyReason, earlier, pdfium, read, stream }: Difference) => {
  return check.encrypted === true && pdfium.type === 'compressed' && !copyReason && !earlier && !read && !stream;
};

/** The rebuilds before which PDFium had read an entry for the catalogue, which it keeps when the scan finds no copy. */
const KEEPS_CATALOGUE: RebuildReason[] = ['first-entry', 'generation-pages', 'missing-root', 'no-pages', 'page-limit'];

/** Whether PDFium may have no catalogue after the rebuild, because the copy the inspector uses is only in an encrypted object stream. */
const withoutCatalogue = (check: RebuildCheck, difference: Difference): PdfiumRebuild['withoutCatalogue'] => {
  if (!difference.used || !onlyPacked(check, difference)) {
    return undefined;
  }

  return check.reason === 'xrefstm-rebuild' || KEEPS_CATALOGUE.includes(check.reason) || check.limited.length || check.error
    ? 'possible'
    : 'certain';
};

/** The entry PDFium read before the rebuild and keeps, as the scan finds no copy, as the end of a sentence without its full stop. */
const earlierCopy = (pdfium: RebuildEntry) => {
  return `and, as the scan finds no copy of the object, keeps the entry it read before, at ${entryText(pdfium)}`;
};

/** The copy PDFium read on its way to a page and keeps, as the end of a sentence without its full stop. */
const readCopy = (pdfium: RebuildEntry) => {
  return `but keeps the copy it read before that, at ${entryText(pdfium)}`;
};

/** The packed entry PDFium read before the rebuild and keeps, as the end of a sentence without its full stop. */
const keptPacked = (pdfium: RebuildEntry) => {
  return `and keeps the entry it read before, ${entryText(pdfium)}, which now leads to a different copy of that object stream`;
};

/** What a rebuild leaves PDFium when the scan finds no copy of the catalogue outside encrypted object streams, as the end of a sentence. */
const noCopyOutsideStreams = (check: RebuildCheck, pdfium: RebuildEntry) => {
  const incomplete = check.limited.length > 0 || check.error !== undefined;
  const copy = incomplete
    ? 'and the inspector found no copy outside an object stream for it to read'
    : 'and finds no copy outside an object stream';

  if (check.reason === 'xrefstm-rebuild') {
    return `${copy}. If it read the entry, ${entryText(pdfium)}, before the stream failed to load, it keeps that entry, which now leads to a different copy of that object stream. ${incomplete ? 'With neither,' : 'Otherwise'} it has no catalogue and can't open the file`;
  }

  return `${copy}. ${incomplete ? 'Without one, PDFium' : 'It then'} has no catalogue and can't open the file`;
};

/** Whether the scan gives the catalogue copy, but PDFium may have kept another one from before the rebuild. */
const mayKeepAnother = (check: RebuildCheck, difference: Difference) => {
  return (
    check.keptCopy !== undefined &&
    !difference.copyReason &&
    !difference.earlier &&
    !difference.read &&
    !difference.stream &&
    !onlyPacked(check, difference)
  );
};

/** The copy the scan gives when PDFium may have kept another one, as a new sentence without its full stop, after the one it follows. */
const unlessKept = (check: RebuildCheck, { pdfium }: Difference) => {
  const highest = generationOf(pdfium) ? ' with the highest generation' : '';

  return `. ${lastCopy(check).replace(/^t/, 'T')}${highest} is at ${entryText(pdfium)}, and PDFium reads that one unless it kept another copy of object ${check.keptCopy} from before the rebuild`;
};

/** The copy of the catalogue a rebuild reads, as what follows a sentence without its full stop that says why it rebuilds. */
const rebuiltCatalogue = (check: RebuildCheck, difference: Difference) => {
  const { earlier, pdfium, read } = difference;

  if (earlier || read) {
    return ` ${read ? readCopy(pdfium) : earlierCopy(pdfium)}`;
  }

  if (mayKeepAnother(check, difference)) {
    return unlessKept(check, difference);
  }

  if (!onlyPacked(check, difference)) {
    return ` and reads ${lastCopy(check)} with the highest generation, at ${entryText(pdfium)}`;
  }

  return ` ${KEEPS_CATALOGUE.includes(check.reason) ? keptPacked(pdfium) : noCopyOutsideStreams(check, pdfium)}`;
};

/** How PDFium comes to read another copy of a catalogue the inspector has an in-use entry for, as the start of a sentence. */
const keptCause = (check: RebuildCheck, difference: Difference & { used: UsedEntry }) => {
  const { copyReason, pdfium, used } = difference;

  if (copyReason) {
    return copyCause(copyReason, used, pdfium);
  }

  const read = rebuiltCatalogue(check, difference);

  if ([...KEEPS_CATALOGUE, 'pages', 'root'].includes(check.reason)) {
    return `${rebuildCause(check.reason, check)}${read}`;
  }

  if (check.reason === 'xrefstm-rebuild') {
    return `It can't load ${unloadedStream(check)}, so it rebuilds the cross-references by scanning the file${read}`;
  }

  if (check.reason === 'generation-rebuild') {
    return `It keeps an in-use entry it reads first, with generation ${check.outranked}, and ${refusal(used)}. That entry doesn't lead to the catalogue, so it rebuilds the cross-references by scanning the file${read}`;
  }

  const kept =
    check.freed === undefined
      ? "gives the catalogue an entry that doesn't lead to it"
      : `marks the catalogue free with generation ${check.freed}`;

  return check.reason === 'unparsed-rebuild'
    ? `An /XRefStm stream the inspector couldn't parse ${kept}, and PDFium keeps that entry, so it rebuilds the cross-references by scanning the file${read}`
    : `It keeps an entry that marks the catalogue free with generation ${check.freed} and ${refusal(used)}, so it rebuilds the cross-references by scanning the file${read}`;
};

/** The warning for a catalogue the inspector has an in-use entry for, when PDFium reads another copy, which the inspector doesn't index. */
const keptWarning = (check: RebuildCheck, difference: Difference & { used: UsedEntry }) => {
  const reads = check.keptCopy === undefined ? 'reads' : 'may read';

  if (difference.stream) {
    return `Object ${differenceId(difference)}: PDFium ${reads} a different catalogue, or none. ${packedRead(difference.stream, difference.used)}`;
  }

  const different = onlyPacked(check, difference) ? 'a different catalogue, or none' : 'a different catalogue';

  return (
    `Object ${differenceId(difference)}: PDFium ${reads} ${different}. ${keptCause(check, difference)}.` +
    `${difference.copyReason ? '' : encryptedScan(check)} The inspector uses the cross-reference entry, ${entryText(difference.used)}.`
  );
};

/** How PDFium reads an object the cross-references give no in-use entry, the catalogue unless it is `generation-objects`, as a sentence. */
const CATALOGUE_READ: Partial<Record<RebuildReason | KeptCopyReason, string>> = {
  'generation-objects':
    'PDFium ignores the free entry with generation 0 that a newer xref table gives, and keeps the in-use entry it reads first',
  'older-root': "PDFium doesn't apply the entry that marks it free and reads an older entry",
  'unparsed-root': "PDFium reads the entry an /XRefStm stream the inspector couldn't parse gives it",
};

/** How PDFium comes to read a catalogue the cross-references give no in-use entry, as sentences. */
const unlistedCause = (check: RebuildCheck, difference: Difference) => {
  const packed = onlyPacked(check, difference);
  const at = `, at ${entryText(difference.pdfium)}`;
  const rebuilt = packed
    ? `, finds no copy outside an object stream and keeps the entry it read before${at}`
    : ` and reads ${lastCopy(check)}${at}`;
  const listed = CATALOGUE_READ[difference.copyReason ?? check.reason];
  const read = listed
    ? `${listed}${at}`
    : `PDFium rebuilds the cross-references by scanning the file${mayKeepAnother(check, difference) ? unlessKept(check, difference) : rebuilt}`;

  return `the cross-references give the catalogue no in-use entry, so the inspector reads none. ${read}.${difference.copyReason ? '' : encryptedScan(check)}`;
};

/** Says which object PDFium may have kept another copy of from before the rebuild. */
const keptText = (keptCopy: number) => {
  return `PDFium may have read another copy of object ${keptCopy} before the rebuild, and it then keeps that one.`;
};

/** The warning for the catalogue itself, when the cross-references give it no in-use entry. */
const catalogueWarning = (check: RebuildCheck, difference: Difference) => {
  return `Object ${differenceId(difference)}: ${unlistedCause(check, difference)}`;
};

/** Why a copy of the catalogue is no use to PDFium, as a sentence. */
const uselessCopy = (reference: boolean) => {
  return `That copy ${reference ? "is a reference that doesn't lead to a dictionary" : "isn't a dictionary"}, so PDFium can't use it as the catalogue.`;
};

/** Whether PDFium opens a file it finds no usable catalogue in. */
const opensText = (check: RebuildCheck) => {
  return check.unusable === 'certain' ? "can't open the file" : 'may not open the file';
};

/** The warning for a copy of the catalogue that a rebuild gives PDFium and that it can't use. */
const rebuiltFaultWarning = (check: RebuildCheck, difference: Difference, reference: boolean) => {
  const { used } = difference;
  const cause = used
    ? `${keptCause(check, { ...difference, used })}.${encryptedScan(check)}`
    : `${check.xrefStm ? `${rebuildCause(check.reason, check)}. ` : ''}${unlistedCause(check, difference).replace(/^t/, 'T')}`;
  const inspector = used ? ` The inspector uses the cross-reference entry, ${entryText(used)}.` : '';

  return `Object ${differenceId(difference)}: PDFium ${opensText(check)} after it rebuilds the cross-references. ${cause} ${uselessCopy(reference)}${inspector}`;
};

/** The warning for a last trailer whose /Root gives PDFium no catalogue after a rebuild. */
const trailerFaultWarning = (check: RebuildCheck, fault: Exclude<RootFault, { type: 'copy' }>) => {
  const trailer =
    fault.type === 'direct'
      ? "The /Root of the last trailer in the file isn't a reference, so PDFium finds no catalogue"
      : `The last trailer in the file names object ${fault.id} as the catalogue, ${NAMED_FAULT_TEXT[fault.kind]}`;

  return `PDFium rebuild: PDFium ${opensText(check)} after it rebuilds the cross-references. ${rebuildCause(check.reason, check)}. ${trailer}.`;
};

/** What PDFium does without a page, as the end of a sentence that says it finds none, or may find none. */
const NO_PAGE_TEXT: Record<Exclude<NoPage['result'], 'limit'>, string> = {
  empty: 'finds no page after it rebuilds the cross-references, and opens the file without pages',
  possible: 'may find no page after it rebuilds the cross-references, and may then open the file without pages or not at all',
  unopened: "finds no page after it rebuilds the cross-references, so it can't open the file",
};

/** The warning for a catalogue that gives PDFium no page after a rebuild. */
const noPageWarning = (check: RebuildCheck, { catalogue, hasTree, result }: NoPage) => {
  if (result === 'limit') {
    return `PDFium rebuild: PDFium still counts too many pages after it rebuilds the cross-references, and opens the file without pages. ${rebuildCause(check.reason, check)}.`;
  }

  const named = check.root
    ? `The last trailer in the file names object ${check.root} as the catalogue`
    : `The catalogue is object ${catalogue}`;
  const leads = hasTree ? 'but the page tree it leads to has no page' : "but that object doesn't lead to a page tree";

  return `PDFium rebuild: PDFium ${NO_PAGE_TEXT[result]}. ${rebuildCause(check.reason, check)}. ${named}, ${leads}.`;
};

/** Why PDFium can't use the object the last trailer names, as the end of a sentence. */
const NAMED_FAULT_TEXT: Record<NamedFaultKind, string> = {
  kept: 'but before the rebuild PDFium may have read another copy of that object, of one it refers to, or of the object stream it is packed in',
  missing: 'but the inspector finds no such object',
  other: "but that object isn't a dictionary",
  reference: "but that object is a reference that doesn't lead to a dictionary",
};

/** The warning for a copy of the catalogue that PDFium keeps and can't use, as it isn't a dictionary. */
const unusableWarning = (check: RebuildCheck, { copyReason = 'generation-root', ...difference }: Difference) => {
  const { pdfium, used } = difference;
  const cause = used
    ? copyCause(copyReason, used, pdfium)
    : `The cross-references give the catalogue no in-use entry, so the inspector reads none. ${CATALOGUE_READ[copyReason]}, at ${entryText(pdfium)}`;
  const inspector = used ? ` The inspector uses the cross-reference entry, ${entryText(used)}.` : '';

  return `Object ${differenceId(difference)}: PDFium ${opensText(check)}. ${cause}. ${uselessCopy(check.reference === true)}${inspector}`;
};

const catalogueText = (check: RebuildCheck, catalogue: Difference) => {
  if (check.fault?.type === 'copy') {
    return rebuiltFaultWarning(check, catalogue, check.fault.kind === 'reference');
  }

  if (check.unusable) {
    return unusableWarning(check, catalogue);
  }

  const warning = catalogue.used ? keptWarning(check, { ...catalogue, used: catalogue.used }) : catalogueWarning(check, catalogue);

  return check.keptCopy === undefined || mayKeepAnother(check, catalogue) ? warning : `${warning} ${keptText(check.keptCopy)}`;
};

const differenceId = ({ objectNumber, pdfium, used }: Difference) => {
  return `${objectNumber} ${generationOf(used ?? pdfium)}`;
};

/** How PDFium reads the object stream an object is packed in, when it keeps another entry for the stream. */
const packedRead = (stream: Difference, used: UsedEntry) => {
  const read = stream.kept === 'copy' ? `reads another copy of that stream, at ${entryText(stream.pdfium)}` : "can't read that stream";

  return `The object is at ${entryText(used)}, and PDFium ${read}, because it keeps another entry for it than the inspector.`;
};

/** What PDFium reads through an entry it keeps over the inspector's, or through the object stream that entry gives. */
const outrankedRead = ({ copyReason = 'generation-root', freed, kept, pdfium, stream }: Difference, used: UsedEntry) => {
  if (stream) {
    const read = kept === 'copy' ? 'a different object for this number, or none' : 'no object for this number';

    return `PDFium reads ${read}. ${packedRead(stream, used)}`;
  }

  const inspector = `The inspector uses the cross-reference entry, ${entryText(used)}.`;

  if (freed !== undefined) {
    return `PDFium reads no object for this number. It keeps an entry it reads first, which marks the object free with generation ${freed}, and ${refusal(used)}. ${inspector}`;
  }

  if (kept !== 'copy' && copyReason === 'skipped-entry') {
    return `PDFium reads no object for this number. ${SKIPPED_ENTRY}, and that entry, at ${entryText(pdfium)}, doesn't lead to the object. ${inspector}`;
  }

  return kept === 'copy'
    ? `PDFium reads a different object for this number. ${copyCause(copyReason, used, pdfium)}. ${inspector}`
    : `PDFium reads no object for this number. It keeps an in-use entry it reads first, with generation ${generationOf(pdfium)}, and ${refusal(used)}, and the first entry, at ${entryText(pdfium)}, doesn't lead to the object. ${inspector}`;
};

/** Whether PDFium may have no object for a packed number: an `/XRefStm` stream it can't load stops it part-way through the entries. */
const mayBeUnread = (check: RebuildCheck, difference: Difference) => {
  return check.reason === 'xrefstm-rebuild' && onlyPacked(check, difference);
};

/** What PDFium reads after the rebuild, as the end of a sentence that starts with why it rebuilds. */
const rebuiltCopy = (check: RebuildCheck, difference: Difference) => {
  const { earlier, pdfium, read, used } = difference;

  if (earlier || read) {
    return `${read ? readCopy(pdfium) : earlierCopy(pdfium)}.`;
  }

  if (mayBeUnread(check, difference)) {
    return `and finds no copy outside an object stream. If it read the entry, ${entryText(pdfium)}, before the stream failed to load, it keeps that entry, which now leads to a different copy of that object stream. Otherwise it has no object for this number.`;
  }

  if (onlyPacked(check, difference)) {
    return `${keptPacked(pdfium)}.`;
  }

  return (
    `and takes ${lastCopy(check)}, at ${entryText(pdfium)}${pdfium.type === 'compressed' && used?.type === 'compressed' ? ' in a different copy of that object stream' : ''}.` +
    encryptedScan(check)
  );
};

const differenceWarning = (check: RebuildCheck, difference: Difference) => {
  const { used } = difference;
  const different = `a different object for this number${mayBeUnread(check, difference) ? ', or none' : ''}`;

  if (difference.kept && used) {
    return `Object ${differenceId(difference)}: ${outrankedRead(difference, used)}`;
  }

  // An object a table frees with generation 0, or a catalogue PDFium read before the rebuild, when the last trailer names another one.
  if (difference.copyReason) {
    return `Object ${differenceId(difference)}: PDFium reads an object for this number, and the inspector has none. ${CATALOGUE_READ[difference.copyReason]}, at ${entryText(difference.pdfium)}.`;
  }

  return (
    `Object ${differenceId(difference)}: PDFium reads ${used ? different : 'an object for this number, and the inspector has none'}. ` +
    `${rebuildCause(check.unusable && !check.fault ? 'unusable-root' : check.reason, check)} ${rebuiltCopy(check, difference)}` +
    (used ? ` The inspector uses the cross-reference entry, ${entryText(used)}.` : '') +
    (check.keptCopy === difference.objectNumber ? ` ${keptText(check.keptCopy)}` : '')
  );
};

/** What PDFium reads as the catalogue when the last trailer names another object, as the end of a warning. */
const otherRootText = ({ keptCopy }: RebuildCheck, root: string) => {
  return keptCopy === undefined
    ? `PDFium reads object ${root} as the catalogue, because the last trailer in the file names it.`
    : `PDFium may read a different catalogue. The last trailer in the file names object ${root}. ${keptText(keptCopy)}`;
};

/**
 * The warnings after the listed differences: how many more there are, another catalogue, and why the check is incomplete. `named` says
 * that a listed one already gives the object PDFium may have kept another copy of.
 */
const summaryWarnings = (check: RebuildCheck, unlisted: number, named: boolean) => {
  const kept = check.keptCopy === undefined || check.root || named ? '' : ` ${keptText(check.keptCopy)}`;

  return [
    ...(unlisted
      ? [
          `PDFium rebuild: ${plural(unlisted, 'more object number that PDFium reads differently is', 'more object numbers that PDFium reads differently are')} not listed.`,
        ]
      : []),
    ...(check.root && check.noPage?.result !== 'unopened'
      ? [`PDFium rebuild: after the rebuild, ${otherRootText(check, check.root)}`]
      : []),
    ...check.limited.map((limit) => {
      return `PDFium rebuild: the check for objects that PDFium reads differently is incomplete, because ${LIMIT_TEXT[limit]}.${limit === 'kept' ? kept : ''}`;
    }),
    ...(check.error ? [`PDFium rebuild: the check for objects that PDFium reads differently stopped: ${check.error}`] : []),
  ];
};

/** How many differences there are, and the ids of the first ones, up to the warning limit. */
const idSummary = (list: Difference[]) => {
  return { count: list.length, ids: list.slice(0, MAX_XREF_CONFLICT_WARNINGS).map(differenceId) };
};

/** Whether PDFium reads no object for a number, rather than another one. */
const isUnread = (difference: Difference) => {
  return difference.kept === 'none' || difference.empty !== undefined;
};

/** What the Actions report reads about a catalogue PDFium reads differently. */
const catalogueSummary = (check: RebuildCheck, catalogue: Difference): Pick<PdfiumRebuild, 'catalogue' | 'withoutCatalogue'> => {
  const without = withoutCatalogue(check, catalogue);

  return { catalogue: differenceId(catalogue), ...(without ? { withoutCatalogue: without } : {}) };
};

/** What the Actions report reads from a check: the catalogue and the other objects PDFium reads differently. */
const rebuildSummary = (
  check: RebuildCheck,
  catalogue: Difference | undefined,
  others: Pick<PdfiumRebuild, 'count' | 'ids' | 'unread'>
): PdfiumRebuild => {
  const limited = check.limited.length > 0 || check.error !== undefined;

  return {
    ...others,
    reason: check.reason,
    ...(catalogue ? catalogueSummary(check, catalogue) : {}),
    ...(check.unusable ? { unusableCatalogue: check.unusable } : {}),
    ...(check.fault ? { unusableAfterRebuild: faultSource(check.fault) } : {}),
    ...(check.noPage ? { noPage: check.noPage.result } : {}),
    ...(check.root ? { root: check.root } : {}),
    ...(check.keptCopy === undefined ? {} : { keptCopy: check.keptCopy }),
    ...(limited ? { limited: true as const } : {}),
  };
};

/** The warning for an /XRefStm stream PDFium can't load, unless the one that says PDFium can't open the file has the details. */
const xrefStmWarnings = (check: RebuildCheck) => {
  if (!check.xrefStm || check.unusable === 'certain') {
    return [];
  }

  const { fault, offset } = check.xrefStm;

  return [
    `PDFium rebuild: PDFium can't load the /XRefStm stream at offset ${offset}, because ${XREFSTM_FAULT_TEXT[fault]}, so it rebuilds the cross-references by scanning the file and reads the last copy of each object${check.encrypted ? ' outside an object stream' : ''}.`,
  ];
};

/** What the report gives as the source of a fault. */
const faultSource = (fault: RootFault): NonNullable<PdfiumRebuild['unusableAfterRebuild']> => {
  if (fault.type === 'copy') {
    return 'copy';
  }

  return fault.type === 'named' && fault.kind === 'kept' ? 'kept' : 'trailer';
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
  const namesKept =
    catalogue !== undefined ||
    listed.some(({ objectNumber }) => {
      return objectNumber === check.keptCopy;
    });
  const warnings = [
    ...xrefStmWarnings(check),
    ...(check.fault && check.fault.type !== 'copy' ? [trailerFaultWarning(check, check.fault)] : []),
    ...(check.noPage ? [noPageWarning(check, check.noPage)] : []),
    ...(catalogue ? [catalogueText(check, catalogue)] : []),
    ...listed.map((difference) => {
      return differenceWarning(check, difference);
    }),
    ...summaryWarnings(check, others.length - listed.length, namesKept),
  ];
  const unread = others.filter(isUnread);
  const differing = others.filter((difference) => {
    return !isUnread(difference);
  });

  return {
    summary: rebuildSummary(check, catalogue, {
      ...idSummary(differing),
      ...(unread.length ? { unread: idSummary(unread) } : {}),
    }),
    warnings,
  };
};
