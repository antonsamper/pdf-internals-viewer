import type { PdfDict, PdfObject, PdfStream } from '@libpdf/core';
import type { ParsedDocument, XRefEntry } from 'pdf-internals-viewer/inspection';

import {
  PdfRef,
  inspectionCryptUnread,
  inspectionErrorInDoubt,
  inspectionKeyGeneration,
  inspectionObjectLocation,
  inspectionObjectStart,
  inspectionReadIndirect,
  inspectionReadOnce,
  inspectionResolveDecodeParms,
  inspectionStringCiphertextFaults,
  inspectionStreamCiphertextFaults,
  inspectionViewLocation,
} from 'pdf-internals-viewer/inspection';

import type { ByteRange, PdfObjectRecord, Provenance } from './types';

import { damagedKeywordWarning } from './damaged-keyword.ts';
import { byteText, errorMessage, isStream, refId, streamFilters } from './engine-objects.ts';
import { MAX_DANGLING_WARNINGS, MAX_DISPLAY_BYTES, MAX_DOCUMENT_DANGLING_WARNINGS, MAX_SHARED_BACK_REFERENCES } from './limits.ts';
import { lostData } from './lost-data.ts';
import { lengthResolver } from './numbered-object.ts';
import { plural } from './plural.ts';
import { omittedWarning, valueBudget, valueTree } from './value-tree.ts';
import { rowValueText } from './xref-conflicts.ts';

type InUseEntry = Exclude<XRefEntry, { type: 'free' }>;
type UncompressedEntry = Extract<XRefEntry, { type: 'uncompressed' }>;
type CompressedEntry = Extract<XRefEntry, { type: 'compressed' }>;
export type IndexedEntry = [number, InUseEntry];

/** The part of a record that depends only on the parsed object, so object numbers that share one share this too. */
interface ObjectContent extends Pick<PdfObjectRecord, 'kind' | 'label' | 'references' | 'stream' | 'value'> {
  /** Array items left out of the value. */
  omitted: number;
}

type IndirectRead = ReturnType<typeof inspectionReadIndirect>;

/** State shared by the steps that index the objects of one opened document. */
export interface ObjectIndex {
  bytes: Uint8Array;
  /** By what `contentKey` gives. */
  contents: Map<object, ObjectContent>;
  objects: Map<string, PdfObject>;
  /** Source text by the bytes of the packed object. */
  packedText: Map<Uint8Array, string>;
  parsed: ParsedDocument;
  rawStreams: Map<string, Uint8Array>;
  /** Objects read again for their source range, by where they start. */
  reads: Map<number, { value: IndirectRead } | { error: unknown }>;
  streams: Map<string, PdfStream>;
  warnings: string[];
}

interface SourceLocation {
  provenance: Provenance;
  source: string;
}

const isIndexedEntry = (item: [number, XRefEntry]): item is IndexedEntry => {
  return item[0] > 0 && item[1].type !== 'free';
};

/** Returns the in-use cross-reference entries in object-number order. */
export const inUseEntries = (parsed: ParsedDocument): IndexedEntry[] => {
  return Array.from(parsed.xref)
    .filter(isIndexedEntry)
    .toSorted(([a], [b]) => {
      return a - b;
    });
};

const entryGeneration = (entry: XRefEntry | undefined) => {
  return entry?.type === 'uncompressed' ? entry.generation : 0;
};

const entryId = (number: number, entry: XRefEntry | undefined) => {
  return `${number} ${entryGeneration(entry)}`;
};

/** The indexed object with a number, and its id. Like PDFium, it ignores the generation a reference gives. */
export const objectByNumber = ({ objects, parsed }: ObjectIndex, number: number) => {
  const id = entryId(number, parsed.xref.get(number));

  return { id, object: objects.get(id) };
};

const isValidOffset = (offset: number, length: number) => {
  return Number.isSafeInteger(offset) && offset > 0 && offset < length;
};

/** Where the cross-references put each object that couldn't be read, when that is inside the file. */
export const unreadOffsets = (entries: IndexedEntry[], records: Map<string, PdfObjectRecord>, length: number) => {
  return new Map(
    entries.flatMap(([number, entry]) => {
      const id = entryId(number, entry);

      return entry.type === 'uncompressed' && !records.has(id) && isValidOffset(entry.offset, length) ? [[id, entry.offset] as const] : [];
    })
  );
};

// A malformed in-use xref at offset zero may resolve to the engine's
// synthetic null placeholder. It is not an indexed source object.
const invalidOffsetWarning = (entry: InUseEntry, id: string, length: number) => {
  return entry.type === 'uncompressed' && !isValidOffset(entry.offset, length)
    ? `Object ${id} is unavailable: invalid cross-reference offset ${rowValueText(entry.offset)}.`
    : undefined;
};

const resolveObject = (index: ObjectIndex, number: number, entry: InUseEntry) => {
  // The encryption dictionary and the file identifier are never encrypted. The engine finds them by number, whatever generation a
  // reference gives.
  if (entry.type === 'uncompressed' && index.parsed.encryptEntry.stored.includes(number)) {
    return inspectionReadIndirect(index.bytes, entry.offset).value;
  }

  return index.parsed.getObject(PdfRef.of(number, entryGeneration(entry)));
};

/** Says that the object at an entry's offset has another number or generation in its header. */
const identityWarning = (header: { genNum: number; objNum: number }, number: number, generation: number, object?: PdfObject) => {
  const { genNum, objNum } = header;
  const warning = 'Cross-reference target has a different object identity';

  if (objNum !== number) {
    return `${warning}: the entry leads to object ${objNum} ${genNum}, so PDFium can't load this one from it.`;
  }

  const differs = `${warning}: the entry gives generation ${generation}, and the object's header gives ${genNum}.`;
  const key = object && inspectionKeyGeneration(object);

  if (!key) {
    return differs;
  }

  if (key.inDoubt) {
    return `${differs} It was decrypted with generation ${key.generation}, as in PDFium, but nothing shows that this is the right one.`;
  }

  return key.generation === genNum
    ? `${differs} It was decrypted with generation ${genNum}.`
    : `${differs} It was decrypted with generation ${key.generation}, but PDFium uses ${genNum}, which doesn't decrypt it.`;
};

/** The document parser's read of the object at an entry's offset. It gets past faults that a strict read stops at. */
const parserRead = ({ parsed }: ObjectIndex, number: number, entry: UncompressedEntry) => {
  return parsed.getObjectRead(PdfRef.of(number, entry.generation))?.result;
};

const loadObject = (index: ObjectIndex, [number, entry]: IndexedEntry) => {
  const id = entryId(number, entry);

  try {
    const offsetWarning = invalidOffsetWarning(entry, id, index.bytes.length);
    const object = offsetWarning ? undefined : resolveObject(index, number, entry);

    if (offsetWarning) {
      index.warnings.push(offsetWarning);
    } else if (!object) {
      const header = entry.type === 'uncompressed' && parserRead(index, number, entry);

      index.warnings.push(`Object ${id} could not be resolved.`);

      if (header && header.objNum !== number) {
        index.warnings.push(`Object ${id}: ${identityWarning(header, number, entry.generation)}`);
      }
    } else {
      index.objects.set(id, object);
      if (isStream(object)) {
        index.streams.set(id, object);

        // Later byte requests run after the parsed document is released, so references are resolved now.
        inspectionResolveDecodeParms(object, (ref) => {
          return index.parsed.getObject(ref);
        });
      }
    }
  } catch (error) {
    index.warnings.push(`Object ${id}: ${errorMessage(error)}`);
  }
};

/** Resolves every in-use object. Streams are kept for later byte requests. */
const loadObjects = (index: ObjectIndex, entries: IndexedEntry[]) => {
  for (const entry of entries) {
    loadObject(index, entry);
  }
};

const sourcePreview = (bytes: Uint8Array, start: number, end: number) => {
  const preview = byteText(bytes.subarray(start, Math.min(end, start + MAX_DISPLAY_BYTES)));

  if (end - start <= MAX_DISPLAY_BYTES) {
    return preview;
  }

  return `${preview}\n… Source preview limited to 256 KiB. Inspect original bytes for the full object.`;
};

/**
 * Where the object at an uncompressed xref entry starts and ends, its identity and its raw stream bytes.
 * The document parser records these when it loads the object. Only an object it didn't load, such as the
 * encryption dictionary, is parsed again here.
 */
const indirectLocation = (index: ObjectIndex, number: number, entry: UncompressedEntry) => {
  const recorded = inspectionObjectLocation(number, entry.generation);

  if (recorded) {
    return recorded;
  }

  const result = inspectionReadOnce(index.reads, inspectionObjectStart(index.bytes, entry.offset), () => {
    return inspectionReadIndirect(index.bytes, entry.offset, lengthResolver(index.parsed));
  });

  return { ...result, rawData: isStream(result.value) ? result.value.data : undefined };
};

// Also records the stream's original bytes, which raw reads and stream ranges use.
const fileSource = (index: ObjectIndex, [number, entry]: [number, UncompressedEntry], id: string, warnings: string[]) => {
  const { bytes } = index;
  const header = parserRead(index, number, entry) ?? indirectLocation(index, number, entry);
  const isOwn = header.objNum === number && header.genNum === entry.generation;

  // Added first, as the strict read can fail on a fault elsewhere in the object.
  if (!isOwn) {
    warnings.push(identityWarning(header, number, entry.generation, index.objects.get(id)));
  }

  const result = indirectLocation(index, number, entry);

  if (!isOwn) {
    return undefined;
  }

  if (result.rawData) {
    index.rawStreams.set(id, result.rawData);
  }

  const { end } = result;

  if (end === undefined || end <= entry.offset || end > bytes.length) {
    return undefined;
  }

  return {
    provenance: { range: { end, start: entry.offset }, type: 'file' },
    source: sourcePreview(bytes, entry.offset, end),
  } satisfies SourceLocation;
};

const packedText = ({ packedText: texts }: ObjectIndex, bytes: Uint8Array) => {
  const text = texts.get(bytes) ?? byteText(bytes.subarray(0, MAX_DISPLAY_BYTES));

  texts.set(bytes, text);

  return text;
};

const packedLocation = (stream: PdfStream, index: number, number: number) => {
  try {
    const location = inspectionViewLocation(stream, index, number);

    return { inDoubt: location.inDoubt, location };
  } catch (error) {
    return { error, inDoubt: inspectionErrorInDoubt(error) };
  }
};

// Bytes added, lost or changed anywhere in the encrypted or Flate data can spoil everything after them, and a value from there can
// still parse.
const packedWarning = (containerId: string, lost: 'encrypted' | 'Flate', inDoubt: boolean) => {
  const container = `object stream ${containerId}, whose ${lost} data is cut off or damaged.`;

  if (!inDoubt) {
    return `Packed object may be damaged: it is in ${container}`;
  }

  return `Packed object may be cut off or damaged: it reaches the ${lost === 'Flate' ? 'end of the decoded data' : 'last 32 bytes'} of ${container}`;
};

const compressedSource = (index: ObjectIndex, number: number, entry: CompressedEntry, warnings: string[]): SourceLocation => {
  const containerId = entryId(entry.streamObjNum, index.parsed.xref.get(entry.streamObjNum));
  const stream = index.objects.get(containerId);

  if (!isStream(stream)) {
    throw new Error('Compressed object container is unavailable.');
  }

  const { error, inDoubt, location } = packedLocation(stream, entry.indexInStream, number);

  const lost = lostData(stream);

  if (lost) {
    warnings.push(packedWarning(containerId, lost, inDoubt));
  }

  if (!location) {
    throw error;
  }

  return {
    provenance: { containerId, range: { end: location.end, start: location.start }, type: 'decoded' },
    source: packedText(index, location.bytes),
  };
};

const locateSource = (index: ObjectIndex, [number, entry]: IndexedEntry, id: string, warnings: string[]) => {
  try {
    return entry.type === 'uncompressed'
      ? fileSource(index, [number, entry], id, warnings)
      : compressedSource(index, number, entry, warnings);
  } catch (error) {
    warnings.push(errorMessage(error));

    return undefined;
  }
};

const unverifiedSource = (text: string): SourceLocation => {
  return {
    provenance: { reason: 'The parser could not verify an exact source range.', type: 'unknown' },
    source: text,
  };
};

const dictionaryOf = (object: PdfObject) => {
  return object.type === 'dict' || object.type === 'stream' ? object : undefined;
};

export const objectLabel = (object: PdfObject) => {
  const dictionary = dictionaryOf(object);
  const kind = dictionary?.getName('Type')?.value ?? (object.type === 'stream' ? 'Stream' : object.type);
  const subtype = dictionary?.getName('Subtype')?.value;

  return { kind, label: subtype ? `${kind} · ${subtype}` : kind };
};

// Raw stream bytes have a file range only when they are a view of the input.
const streamRange = (original: Uint8Array, bytes: Uint8Array): ByteRange | undefined => {
  if (original.buffer !== bytes.buffer) {
    return undefined;
  }

  const start = original.byteOffset - bytes.byteOffset;

  return { end: start + original.byteLength, start };
};

// Only the number in the object's header has the original bytes. The others share one set of details, as the filters can fill the file.
const streamDetails = ({ stream }: ObjectContent, original: Uint8Array | undefined, bytes: Uint8Array) => {
  if (!stream) {
    return {};
  }

  return { stream: original ? { ...stream, length: original.length, range: streamRange(original, bytes) } : stream };
};

type StreamFaults = NonNullable<ReturnType<typeof inspectionStreamCiphertextFaults>>;

// Bytes left out after validly padded blocks are usually extra, such as an end-of-line that /Length counts. Without valid
// padding, the data was more likely cut off.
const streamCiphertextWarning = (stream: PdfStream, { bare, dropped, invalid }: StreamFaults) => {
  if (bare) {
    return 'Encrypted stream data truncated: the stream has a 16-byte AES initialisation vector and no ciphertext after it. The decrypted stream is empty.';
  }

  if (!dropped) {
    return "Encrypted stream padding invalid: the AES ciphertext doesn't end in valid padding, so the data may be cut off or damaged. All the decrypted blocks are kept.";
  }

  const leftOut =
    `Encrypted stream data truncated: the AES ciphertext isn't a whole number of 16-byte blocks, so its last ` +
    `${plural(dropped, 'byte was', 'bytes were')} left out and not decrypted.`;

  if (invalid) {
    return `${leftOut} The whole blocks don't end in valid padding, so the stream was probably cut off, or it was never encrypted.`;
  }

  if (!stream.data.length) {
    return `${leftOut} The decrypted stream is empty.`;
  }

  return `${leftOut} The blocks before them decrypt with valid padding, so the left-out bytes are probably extra data after the encrypted stream, such as an end-of-line that /Length counts.`;
};

type StringFaults = NonNullable<ReturnType<typeof inspectionStringCiphertextFaults>>;

const truncatedStringsWarning = ({ bytes, cut, empty, strings }: StringFaults) => {
  const one = strings === 1;
  const leftOut = one
    ? `its last ${plural(bytes, 'byte was', 'bytes were')}`
    : `the ${plural(bytes, 'byte')} after their whole blocks were`;
  const cutOff = one
    ? "The whole blocks don't end in valid padding, so the string was probably cut off."
    : `The whole blocks of ${cut} of them don't end in valid padding, so the data was probably cut off.`;
  const nothing = one
    ? 'The decrypted string is empty.'
    : `${plural(empty, 'of the decrypted strings is', 'of the decrypted strings are')} empty.`;

  return [
    `Encrypted string data truncated: the AES ciphertext of ${plural(strings, 'string')} in this object isn't a whole number of ` +
      `16-byte blocks, so ${leftOut} left out and not decrypted.`,
    ...(cut ? [cutOff] : []),
    ...(empty ? [nothing] : []),
  ].join(' ');
};

const bareStringsWarning = ({ bare }: StringFaults) => {
  return (
    `Encrypted string data truncated: ${plural(bare, 'string in this object has', 'strings in this object have')} a 16-byte AES ` +
    `initialisation vector and no ciphertext after it. The decrypted ${bare === 1 ? 'string is' : 'strings are'} empty.`
  );
};

// The data may have been cut off at the end of a block, or never encrypted, so the warning doesn't say which.
const unpaddedStringsWarning = ({ unpadded }: StringFaults) => {
  return (
    `Encrypted string padding invalid: the AES ciphertext of ${plural(unpadded, 'string')} in this object doesn't end in valid ` +
    `padding, so the data may be cut off or damaged. All the decrypted blocks are shown.`
  );
};

// The inspector lists the objects in it, so without this nothing would show that PDFium uses other copies of them.
const cryptObjectStreamWarnings = (object: PdfObject) => {
  const unread = isStream(object) && object.getName('Type')?.value === 'ObjStm' && inspectionCryptUnread(object);

  return unread
    ? [
        "PDFium can't read this object stream because of its /Crypt filter, so it reads none of the objects packed in it and may use other copies of them.",
      ]
    : [];
};

/** What went wrong with an object's own encrypted stream data and strings. */
const ciphertextWarnings = (object: PdfObject) => {
  const stream = isStream(object) ? object : undefined;
  const streamFaults = stream && inspectionStreamCiphertextFaults(stream);
  const strings = inspectionStringCiphertextFaults(object);

  return [
    ...(streamFaults ? [streamCiphertextWarning(stream, streamFaults)] : []),
    ...(strings?.strings ? [truncatedStringsWarning(strings)] : []),
    ...(strings?.bare ? [bareStringsWarning(strings)] : []),
    ...(strings?.unpadded ? [unpaddedStringsWarning(strings)] : []),
  ];
};

// The parser gives equal references and names one object, wherever they are in the file, and so for booleans and nulls.
const INTERNED_TYPES = new Set(['bool', 'name', 'null', 'ref']);

/** What only the object numbers that share an offset have in common. */
const contentKey = ({ parsed }: ObjectIndex, object: PdfObject, [number, entry]: IndexedEntry) => {
  return INTERNED_TYPES.has(object.type) ? parsed.getObjectRead(PdfRef.of(number, entryGeneration(entry))) : object;
};

const objectContent = (index: ObjectIndex, object: PdfObject, item: IndexedEntry) => {
  const { contents } = index;
  const key = contentKey(index, object, item);
  const known = key && contents.get(key);

  if (known) {
    return known;
  }

  const references = new Set<string>();
  const budget = valueBudget();
  const value = valueTree(object, references, budget);
  const stream = isStream(object) ? { filters: streamFilters(object), length: object.data.length, range: undefined } : undefined;
  const content = { ...objectLabel(object), omitted: budget.omitted, references: [...references], stream, value };

  if (key) {
    contents.set(key, content);
  }

  return content;
};

/** The /Length of a dictionary, from the objects already loaded. */
const lengthOf = ({ objects }: ObjectIndex, dictionary: PdfDict) => {
  const value = dictionary.get('Length');
  const length = value?.type === 'ref' ? objects.get(refId(value)) : value;

  return length?.type === 'number' ? length.value : undefined;
};

/** Checks what follows a dictionary that `endobj` doesn't follow. Only the object whose number is in the header gets the warning. */
const keywordWarning = (index: ObjectIndex, object: PdfObject, [number, entry]: IndexedEntry) => {
  if (object.type !== 'dict' || entry.type !== 'uncompressed') {
    return undefined;
  }

  const read = parserRead(index, number, entry);

  return read?.objNum === number && read.end === undefined && read.stop !== undefined && read.dictEnd !== undefined
    ? damagedKeywordWarning(index.bytes, { dictionaryEnd: read.dictEnd, token: read.stop }, lengthOf(index, object))
    : undefined;
};

const buildRecord = (index: ObjectIndex, item: IndexedEntry): PdfObjectRecord | undefined => {
  const [number, entry] = item;
  const id = entryId(number, entry);
  const object = index.objects.get(id);

  if (!object) {
    return undefined;
  }

  const warnings: string[] = [];
  const content = objectContent(index, object, item);
  const { kind, label, omitted, references, value } = content;

  if (omitted) {
    warnings.push(omittedWarning(omitted, 'this object'));
  }

  const location = locateSource(index, item, id, warnings);
  const { provenance, source } = location ?? unverifiedSource(value.text);
  // An object with a location ends in `endobj`.
  const damagedKeyword = location ? undefined : keywordWarning(index, object, item);

  warnings.push(...ciphertextWarnings(object), ...cryptObjectStreamWarnings(object), ...(damagedKeyword ? [damagedKeyword] : []));

  return {
    generation: entryGeneration(entry),
    id,
    kind,
    label,
    objectNumber: number,
    provenance,
    referencedBy: [],
    references,
    source,
    ...streamDetails(content, index.rawStreams.get(id), index.bytes),
    value,
    ...(damagedKeyword ? { damagedKeyword: true as const } : {}),
    warnings,
  };
};

/** Builds a display record for every loaded object. Run after `loadObjects`. */
const buildRecords = (index: ObjectIndex, entries: IndexedEntry[]) => {
  const records = new Map<string, PdfObjectRecord>();

  for (const entry of entries) {
    const record = buildRecord(index, entry);

    if (record) {
      records.set(record.id, record);
    }
  }

  return records;
};

/**
 * Indexes the objects of one opened document in two passes. Every object is
 * loaded first, so compressed objects can find their container stream.
 */
export const indexObjects = (index: ObjectIndex, entries: IndexedEntry[]) => {
  loadObjects(index, entries);

  return buildRecords(index, entries);
};

const linkContainerRange = (record: PdfObjectRecord, records: Map<string, PdfObjectRecord>) => {
  if (record.provenance.type !== 'decoded') {
    return;
  }

  const container = records.get(record.provenance.containerId);

  if (container?.provenance.type === 'file') {
    record.provenance.containerRange = container.provenance.range;
  }
};

// An array can list millions of missing references, and a file can spread them over thousands of objects,
// so only the first ones get a warning each and every object counts the rest in one warning.
const warnDangling = (record: PdfObjectRecord, dangling: string[], listed: { count: number }) => {
  const shown = Math.min(dangling.length, MAX_DANGLING_WARNINGS, MAX_DOCUMENT_DANGLING_WARNINGS - listed.count);
  const unlisted = dangling.length - shown;

  listed.count += shown;

  for (const id of dangling.slice(0, shown)) {
    record.warnings.push(`Dangling or unresolved reference: ${id} R`);
  }

  if (unlisted) {
    record.warnings.push(
      `Dangling or unresolved references not listed: ${unlisted.toLocaleString('en-US')}. ` +
        `Warnings list the first ${MAX_DANGLING_WARNINGS.toLocaleString('en-US')} of each object ` +
        `and ${MAX_DOCUMENT_DANGLING_WARNINGS.toLocaleString('en-US')} in all.`
    );
  }
};

/** Records with one references list, which is every record whose object number shares an offset. */
interface ReferenceGroup {
  dangling: string[];
  /** Places of the records in the index. */
  members: number[];
}

/** Groups the records by references list, and gives the groups that refer to each indexed object. */
const referenceGroups = (list: PdfObjectRecord[], records: Map<string, PdfObjectRecord>, noted: Set<number>) => {
  const groups = new Map<string[], ReferenceGroup>();
  const sources = new Map<string, ReferenceGroup[]>();

  for (const [place, { references }] of list.entries()) {
    const known = groups.get(references);

    if (known) {
      known.members.push(place);
      continue;
    }

    const group: ReferenceGroup = { dangling: [], members: [place] };

    groups.set(references, group);

    for (const id of references) {
      if (!records.has(id)) {
        group.dangling.push(...(noted.has(Number.parseInt(id, 10)) ? [] : [id]));
      } else if (!sources.get(id)?.push(group)) {
        sources.set(id, [group]);
      }
    }
  }

  return { groups, sources };
};

const ascending = (a: number, b: number) => {
  return a - b;
};

/** Lists the records that refer to an object, in index order, within what is left for numbers that share an offset. */
const backReferences = (groups: ReferenceGroup[], list: PdfObjectRecord[], budget: { remaining: number }) => {
  const repeated = groups.reduce((total, { members }) => {
    return total + members.length - 1;
  }, 0);
  const omitted = repeated > budget.remaining ? repeated : 0;

  budget.remaining -= repeated - omitted;

  const places = groups.flatMap(({ members }) => {
    return omitted ? members.slice(0, 1) : members;
  });

  return {
    ids: places.toSorted(ascending).map((place) => {
      return list[place].id;
    }),
    omitted,
  };
};

/** A short key for a list of groups. Two lists can have the same key, so compare the groups too. */
const groupsKey = (groups: ReferenceGroup[]) => {
  let first = 0;
  let second = 0;

  for (const { members } of groups) {
    first = Math.imul(first ^ members[0], 0x01000193);
    second = Math.imul(second + members[0], 0x5bd1e995) + 1;
  }

  return `${groups.length} ${first} ${second}`;
};

const isSameList = (a: ReferenceGroup[], b: ReferenceGroup[]) => {
  return (
    a.length === b.length &&
    a.every((group, index) => {
      return group === b[index];
    })
  );
};

/** Fills in back-references, dangling-reference warnings and container ranges. */
export const linkRecords = (records: Map<string, PdfObjectRecord>, noted: Set<number>) => {
  const list = [...records.values()];
  const { groups, sources } = referenceGroups(list, records, noted);
  const listed = { count: 0 };
  const budget = { remaining: MAX_SHARED_BACK_REFERENCES };
  // Objects that the same groups refer to share one list. An object that refers to thousands of others gives them all the same one.
  const known = new Map<string, ReturnType<typeof backReferences> & { from: ReferenceGroup[] }>();

  for (const record of list) {
    const from = sources.get(record.id);

    linkContainerRange(record, records);
    warnDangling(record, groups.get(record.references)?.dangling ?? [], listed);

    if (from) {
      const key = groupsKey(from);
      const shared = known.get(key);
      const { ids, omitted } = shared && isSameList(shared.from, from) ? shared : backReferences(from, list, budget);

      known.set(key, { from, ids, omitted });
      record.referencedBy = ids;

      if (omitted) {
        record.warnings.push(
          `Referenced by leaves out ${plural(omitted, 'object that shares', 'objects that share')} an offset with one it lists, past the ` +
            `inspection limit of ${MAX_SHARED_BACK_REFERENCES.toLocaleString('en-US')} such entries in all.`
        );
      }
    }
  }
};
