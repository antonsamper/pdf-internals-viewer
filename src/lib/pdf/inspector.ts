import type { PdfDict, PdfStream } from '@libpdf/core';
import type { ParsedDocument, RecoveryRoot, XRefConflict, XRefEntry } from 'pdf-internals-viewer/inspection';

import {
  InspectionDocumentParser,
  InspectionScanner,
  InspectionXRefParser,
  inspectionClearObjectLocations,
  inspectionOtherCryptFilter,
  inspectionPageWalk,
  inspectionRecoveryReport,
  inspectionReadDecoded,
  inspectionResetDecodedCache,
  inspectionShortRowMessage,
  inspectionStreamFlateFault,
  inspectionXRefConflictList,
} from 'pdf-internals-viewer/inspection';

import type { ObjectIndex } from './object-records.ts';
import type { PreparedPasswordForm } from './prepared-password.ts';
import type {
  ByteRange,
  PdfDocumentInfo,
  PdfiumRebuild,
  PdfObjectRecord,
  RecoveredCatalog,
  RecoveredTrailer,
  StreamResult,
  XRefConflicts,
} from './types';

import { byteText, errorMessage, isStream, refId, streamFilters } from './engine-objects.ts';
import {
  MAX_INPUT_BYTES,
  MAX_DISPLAY_BYTES,
  MAX_OBJECTS,
  MAX_DECODED_BYTES,
  MAX_FILTER_CHAIN,
  MAX_PAGE_TREE_ENTRIES,
  MAX_REPEATED_PAGE_TREE_ENTRIES,
  MAX_REPEATED_PAGE_WARNINGS,
  PDFIUM_MAX_PAGE_DEPTH,
} from './limits.ts';
import { hasOnlyVector, lostData } from './lost-data.ts';
import { indexObjects, inUseEntries, linkRecords } from './object-records.ts';
import { pdfiumReading, pdfiumRebuildReport } from './pdfium-rebuild.ts';
import { preparePassword } from './prepared-password.ts';
import { recoveredCatalogReport } from './recovered-catalog.ts';
import { trailingData } from './trailing-data.ts';
import { omittedWarning, valueBudget, valueTree } from './value-tree.ts';
import { xrefConflictReport } from './xref-conflicts.ts';

export { MAX_INPUT_BYTES } from './limits.ts';

type StreamMode = 'raw' | 'decoded';
type StreamPurpose = 'preview' | 'download' | 'image' | 'size';

/** Details of one opening operation that end up in the document summary. */
interface OpenedDocument {
  bytes: Uint8Array;
  encryptionError: string | undefined;
  filename: string;
  locked: boolean;
  pages: string[];
  repeatedKids?: Int32Array;
  parsed: ParsedDocument;
  pdfiumRebuild?: PdfiumRebuild;
  preparedPassword: PreparedPasswordForm | undefined;
  recoveredCatalog?: RecoveredCatalog;
  recoveredTrailer?: RecoveredTrailer;
  records: Map<string, PdfObjectRecord>;
  startXref: number | undefined;
  warnings: string[];
  xrefConflicts?: XRefConflicts;
  xrefFormat: PdfDocumentInfo['xrefFormat'];
}

const SUPPORTED_DECODE_FILTERS = new Set(['FlateDecode', 'Fl', 'ASCIIHexDecode', 'AHx', 'ASCII85Decode', 'A85']);

/** The filters that change a stream's data. A /Crypt filter only says how it's encrypted, which is dealt with before decoding. */
const decodeFilters = (stream: PdfStream) => {
  const filters = streamFilters(stream);

  return inspectionOtherCryptFilter(stream)
    ? filters
    : filters.filter((filter) => {
        return filter !== 'Crypt';
      });
};

const assertInspectable = (bytes: Uint8Array) => {
  if (bytes.length > MAX_INPUT_BYTES) {
    throw new Error('This file exceeds the 64 MiB inspection limit.');
  }

  if (!bytes.length) {
    throw new Error('This file is empty. Choose a PDF document.');
  }
};

const parseDocument = (bytes: Uint8Array, password: string | undefined) => {
  return new InspectionDocumentParser(new InspectionScanner(bytes), {
    credentials: password,
    lenient: true,
  }).parse();
};

const resetParserState = () => {
  inspectionResetDecodedCache();
  inspectionClearObjectLocations();
};

const preparedPasswordForm = (parsed: ParsedDocument): PreparedPasswordForm => {
  return (parsed.encryption?.revision ?? 0) < 5 ? 'nfc' : 'saslprep';
};

/**
 * Parses with the password as typed and, when that leaves the file locked, tries its prepared form: SASLprep for AES-256,
 * NFC for revisions 2 to 4. The typed password goes first so a file from a writer that doesn't prepare it still opens.
 */
const parseWithPassword = (bytes: Uint8Array, password: string | undefined) => {
  const parsed = parseDocument(bytes, password);

  if (password === undefined || parsed.isAuthenticated || !parsed.securityHandler) {
    return { parsed, preparedPassword: undefined };
  }

  const form = preparedPasswordForm(parsed);
  const prepared = preparePassword(password, form);

  // Checking the password costs far less than a parse, so a wrong password doesn't parse the file twice. Objects the
  // locked parse already read weren't decrypted, so a password that unlocks the file parses it again.
  if (prepared === undefined || prepared === password || !parsed.authenticate(prepared)) {
    return { parsed, preparedPassword: undefined };
  }

  // The parser keeps module state for the document it read last, so the second parse replaces the first one's result.
  resetParserState();
  const retried = parseDocument(bytes, prepared);

  return { parsed: retried, preparedPassword: retried.isAuthenticated ? form : undefined };
};

const findStartXref = (bytes: Uint8Array) => {
  try {
    return new InspectionXRefParser(new InspectionScanner(bytes)).findStartXRef();
  } catch {
    return undefined;
  }
};

const xrefFormat = (parsed: ParsedDocument): PdfDocumentInfo['xrefFormat'] => {
  // A recovered file's trailer and object index come from a scan, so whatever startxref points at was not what the parser read.
  if (parsed.recoveredViaBruteForce) {
    return 'rebuilt';
  }

  // Without recovery, the trailer is the section the parser read at startxref: a cross-reference stream or an xref table.
  if (isStream(parsed.trailer)) {
    return 'stream';
  }

  return parsed.trailer.has('XRefStm') ? 'hybrid' : 'table';
};

const encryptionError = (parsed: ParsedDocument, locked: boolean) => {
  return locked && !parsed.securityHandler ? 'The encryption information is invalid or unsupported. Try an unencrypted copy.' : undefined;
};

const documentWarnings = (parsed: ParsedDocument, locked: boolean, lockedReason: string | undefined) => {
  const warnings = parsed.warnings.slice();

  if (locked) {
    warnings.push(
      lockedReason ?? 'Encrypted document: a password is required for structure inspection. Original file bytes remain available.'
    );
  }

  if (parsed.isEncrypted && !locked) {
    warnings.push(
      'Encrypted document unlocked locally. Properties and decoded streams are decrypted; source, raw streams, and file offsets refer to the original encrypted bytes.'
    );
  }

  if (parsed.recoveredViaBruteForce) {
    warnings.push('Recovered structure: cross-reference information was invalid. Object locations and relationships may be incomplete.');
  }

  return warnings;
};

const streamList = ({ count, first }: { count: number; first: string }) => {
  return count === 1 ? `object stream ${first} obj` : `${count.toLocaleString('en-US')} object streams, starting with ${first} obj,`;
};

/** What a recovery couldn't read or read only by decrypting. A locked file's object streams can't be read until it's unlocked. */
const recoveredStreamWarnings = (recovery: RecoveryRoot | null, locked: boolean) => {
  const warnings: string[] = [];

  if (recovery?.unreadStreams && !locked) {
    const they = recovery.unreadStreams.count === 1 ? 'it' : 'they';

    warnings.push(
      `Recovered structure: the objects stored in ${streamList(recovery.unreadStreams)} are missing, because ${they} could not be read while the cross-references were rebuilt.`
    );
  }

  // PDFium's rebuild reads object streams before it decrypts the file, so it doesn't find the objects stored in them.
  if (recovery?.decryptedStreams) {
    warnings.push(
      `Recovered structure: the objects stored in ${streamList(recovery.decryptedStreams)} were read by decrypting ${recovery.decryptedStreams.count === 1 ? 'it' : 'them'}. PDFium rebuilds the cross-references before it decrypts the file, so it does not read them.`
    );
  }

  return warnings;
};

const inspectableEntries = (parsed: ParsedDocument) => {
  const entries = inUseEntries(parsed);

  if (entries.length > MAX_OBJECTS) {
    throw new Error('This PDF exceeds the 100,000 object inspection limit.');
  }

  return entries;
};

/** Says which pages PDFium doesn't load, because it stops reading the page tree at a /Pages node too deep for it. */
const pdfiumDepthWarning = (pages: string[], pdfiumPages: number | null) => {
  if (pdfiumPages === null || pdfiumPages >= pages.length) {
    return undefined;
  }

  const after = pages.length - pdfiumPages - 1;
  const which = `page ${(pdfiumPages + 1).toLocaleString('en-US')}${after ? ` or the ${after.toLocaleString('en-US')} ${after === 1 ? 'page' : 'pages'} after it` : ''}`;

  return `Object ${pages[pdfiumPages]}: PDFium stops reading the page tree at a /Pages node ${PDFIUM_MAX_PAGE_DEPTH.toLocaleString('en-US')} levels below the root, so it doesn't load ${which}.`;
};

/** Page numbers one repeated-page warning gives before it counts the rest. */
const REPEATED_PAGE_NUMBERS = 5;

/** Names each page the page tree lists more than once, with its page numbers. */
const repeatedPageWarnings = (pages: string[]) => {
  const numbers = new Map<string, number[]>();

  pages.forEach((id, index) => {
    const listed = numbers.get(id);

    if (listed) {
      listed.push(index + 1);
    } else {
      numbers.set(id, [index + 1]);
    }
  });

  const repeated = [...numbers].filter(([, listed]) => {
    return listed.length > 1;
  });
  const warnings = repeated.slice(0, MAX_REPEATED_PAGE_WARNINGS).map(([id, listed]) => {
    const shown = listed.slice(0, REPEATED_PAGE_NUMBERS).map((number) => {
      return number.toLocaleString('en-US');
    });
    const more = listed.length - shown.length;
    const last = more ? `${more.toLocaleString('en-US')} more` : shown.pop();

    return `Object ${id}: the page tree lists this page ${listed.length.toLocaleString('en-US')} times, as pages ${shown.join(', ')} and ${last}.`;
  });

  if (repeated.length > warnings.length) {
    warnings.push(`Repeated pages not listed: ${(repeated.length - warnings.length).toLocaleString('en-US')}.`);
  }

  return warnings;
};

/** The parser's /Kids entries for repeated pages, in the form of `PdfDocumentInfo.repeatedKids`. */
const repeatedKids = (pages: string[], { kidsEntries, kidsVisits }: ReturnType<typeof inspectionPageWalk>) => {
  const seen = new Set<string>();
  const repeated = new Set<string>();

  for (const id of pages) {
    (seen.has(id) ? repeated : seen).add(id);
  }

  const listed = pages
    .map((_, index) => {
      return index;
    })
    .filter((index) => {
      return repeated.has(pages[index]) && kidsEntries[index * 3] >= 0;
    })
    .toSorted((a, b) => {
      return kidsEntries[a * 3] - kidsEntries[b * 3] || kidsEntries[a * 3 + 1] - kidsEntries[b * 3 + 1] || a - b;
    });
  const entries = new Int32Array(listed.length * 5);

  listed.forEach((index, position) => {
    const { after, before } = kidsVisits[kidsEntries[index * 3 + 2]];

    // A walk that stopped at its limit never left the arrays it was in.
    entries.set([kidsEntries[index * 3], kidsEntries[index * 3 + 1], index + 1, before, Math.min(after, pages.length)], position * 5);
  });

  return entries.length ? { repeatedKids: entries } : {};
};

const pageTree = (parsed: ParsedDocument, locked: boolean, warnings: string[]): Pick<OpenedDocument, 'pages' | 'repeatedKids'> => {
  if (locked) {
    return { pages: [] };
  }

  try {
    const pages = parsed.getPages().map(refId);
    const walk = inspectionPageWalk();
    const pdfium = pdfiumDepthWarning(pages, walk.pdfiumPages);

    if (walk.stopped) {
      warnings.push(
        `Page tree: the walk stopped at the inspection limit of ${MAX_PAGE_TREE_ENTRIES.toLocaleString('en-US')} /Kids entries, so the page list may be incomplete.`
      );
    }

    if (walk.repeatsStopped) {
      warnings.push(
        `Page tree: the walk reached the inspection limit of ${MAX_REPEATED_PAGE_TREE_ENTRIES.toLocaleString('en-US')} /Kids entries in /Pages nodes or /Kids arrays used more than once, so the page list leaves out some repeated pages, and the pages after them may have different numbers in other readers.`
      );
    }

    warnings.push(...repeatedPageWarnings(pages));

    if (pdfium) {
      warnings.push(pdfium);
    }

    return { pages, ...repeatedKids(pages, walk) };
  } catch (error) {
    warnings.push(`Page tree: ${errorMessage(error)}`);

    return { pages: [] };
  }
};

const recoveryFields = ({ recoveredCatalog, recoveredTrailer }: OpenedDocument) => {
  return { ...(recoveredCatalog ? { recoveredCatalog } : {}), ...(recoveredTrailer ? { recoveredTrailer } : {}) };
};

const documentInfo = (opened: OpenedDocument): PdfDocumentInfo => {
  const { bytes, parsed } = opened;
  const root = parsed.trailer.getRef('Root');
  const catalog = opened.locked ? null : parsed.getCatalog();
  const trailerBudget = valueBudget();
  const trailer = valueTree(parsed.trailer, new Set(), trailerBudget);

  if (trailerBudget.omitted) {
    opened.warnings.push(omittedWarning(trailerBudget.omitted, 'the trailer'));
  }

  return {
    catalogId: root ? refId(root) : undefined,
    catalogVersion: catalog?.getName('Version')?.value,
    encrypted: parsed.isEncrypted,
    encryptionError: opened.encryptionError,
    filename: opened.filename,
    locked: opened.locked,
    objects: [...opened.records.values()],
    pages: opened.pages,
    ...(opened.repeatedKids ? { repeatedKids: opened.repeatedKids } : {}),
    ...(opened.preparedPassword ? { preparedPassword: opened.preparedPassword } : {}),
    recovered: parsed.recoveredViaBruteForce,
    ...(opened.pdfiumRebuild ? { pdfiumRebuild: opened.pdfiumRebuild } : {}),
    ...recoveryFields(opened),
    size: bytes.length,
    startXref: opened.startXref,
    trailer,
    trailingData: trailingData(bytes),
    version: parsed.version,
    warnings: [...new Set([...opened.warnings, ...parsed.warnings])],
    ...(opened.xrefConflicts ? { xrefConflicts: opened.xrefConflicts } : {}),
    xrefFormat: opened.xrefFormat,
  };
};

const assertImageStream = (object: PdfStream, purpose: StreamPurpose) => {
  if (purpose !== 'image') {
    return;
  }

  const subtype = object.get('Subtype');

  if (subtype?.type !== 'name' || subtype.value !== 'Image') {
    throw new Error('This object is not an image stream.');
  }
};

const isNativeJpeg = (filters: string[], mode: StreamMode, purpose: StreamPurpose) => {
  return purpose === 'image' && mode === 'decoded' && filters.length === 1 && ['DCTDecode', 'DCT'].includes(filters[0]);
};

const assertDecodable = (filters: string[]) => {
  if (filters.length > MAX_FILTER_CHAIN) {
    throw new Error(
      `Decoded inspection stops at chains of ${MAX_FILTER_CHAIN} filters, and this stream lists ${filters.length}. Raw stream bytes remain available.`
    );
  }

  const unsupported = filters.find((filter) => {
    return !SUPPORTED_DECODE_FILTERS.has(filter);
  });

  if (unsupported) {
    throw new Error(`Decoded inspection does not support /${unsupported}. Raw stream bytes remain available.`);
  }
};

const assertDeliverable = (data: Uint8Array, mode: StreamMode, purpose: StreamPurpose) => {
  if (data.length > MAX_DECODED_BYTES && mode === 'decoded') {
    throw new Error('Decoded stream exceeds the 32 MiB inspection limit.');
  }

  if (purpose !== 'preview' && mode !== 'decoded') {
    throw new Error('Downloads require decoded stream bytes.');
  }
};

// A file saved from such data would look whole, and so would its size.
const assertWhole = (object: PdfStream, purpose: StreamPurpose) => {
  if (purpose === 'preview') {
    return;
  }

  const outcome = purpose === 'size' ? '' : ' No file was downloaded.';

  const lost = lostData(object);

  if (lost) {
    throw new Error(`The stream's ${lost} data is cut off or damaged.${outcome}`);
  }

  if (hasOnlyVector(object)) {
    throw new Error(`The stream has no encrypted data after its initialisation vector, so it may be cut off.${outcome}`);
  }
};

const lostDataNote = (object: PdfStream, lost: 'encrypted' | 'Flate') => {
  if (lost === 'encrypted') {
    return "The stream's encrypted data is cut off or damaged, so some of its decoded data may be missing or wrong.";
  }

  const reason = inspectionStreamFlateFault(object)?.reason;

  return reason
    ? `The stream's Flate data is damaged (${reason}), so some of its decoded data may be missing or wrong.`
    : "The stream's Flate data ends before its end marker, so it was probably cut off and some of its decoded data may be missing.";
};

/** What to show beside a stream's decoded bytes. */
const decodedNotes = (object: PdfStream) => {
  const lost = lostData(object);
  const notes = [
    ...(lost ? [lostDataNote(object, lost)] : []),
    ...(inspectionShortRowMessage(object) ? [inspectionShortRowMessage(object)] : []),
  ];

  return { ...(lost ? { incomplete: true as const } : {}), ...(notes.length ? { warning: notes.join(' ') } : {}) };
};

const deliveredBytes = (data: Uint8Array, purpose: StreamPurpose) => {
  if (purpose === 'size') {
    return new Uint8Array();
  }

  return purpose === 'preview' ? data.slice(0, MAX_DISPLAY_BYTES) : data.slice();
};

const deliveredStream = (data: Uint8Array, purpose: StreamPurpose, nativeJpeg: boolean) => {
  const bytes = deliveredBytes(data, purpose);

  return {
    byteLength: data.length,
    bytes,
    text: purpose === 'preview' ? byteText(bytes) : '',
    truncated: purpose !== 'size' && data.length > bytes.length,
    ...(nativeJpeg ? { encoding: 'jpeg' as const } : {}),
  };
};

/** What PDFium reads differently, and the conflicting entries with the ones PDFium uses. Neither applies to a recovered file. */
const pdfiumReports = ({
  bytes,
  conflictList,
  locked,
  parsed,
  records,
}: {
  bytes: Uint8Array;
  conflictList: XRefConflict[];
  locked: boolean;
  parsed: ParsedDocument;
  records: Map<string, PdfObjectRecord>;
}) => {
  const pdfium = locked || parsed.recoveredViaBruteForce ? undefined : pdfiumReading(bytes, parsed, [...records.values()]);

  return { conflicts: xrefConflictReport(conflictList, pdfium?.entryUse), rebuild: pdfiumRebuildReport(pdfium?.check) };
};

/** Read-only adapter around a pinned established parser; no PDF writing occurs. */
export class PdfInspector {
  private encrypted = false;
  private streams = new Map<string, PdfStream>();
  private rawStreams = new Map<string, Uint8Array>();
  async open(bytes: Uint8Array, filename = 'document.pdf', password?: string): Promise<PdfDocumentInfo> {
    assertInspectable(bytes);
    this.streams.clear();
    this.rawStreams.clear();
    resetParserState();
    const { parsed, preparedPassword } = parseWithPassword(bytes, password);

    this.encrypted = parsed.isEncrypted;
    const startXref = findStartXref(bytes);
    const locked = parsed.isEncrypted && !parsed.isAuthenticated;
    const lockedReason = encryptionError(parsed, locked);
    const warnings = documentWarnings(parsed, locked, lockedReason);
    // A recovered file's object index comes from a scan, not from the cross-reference sections the conflicts were read from.
    const conflictList = parsed.recoveredViaBruteForce ? [] : inspectionXRefConflictList();
    const conflictsAt = warnings.length;

    // The recovery record is module state shared by every document this worker opens, so it is read only for a recovered one.
    const recovery = parsed.recoveredViaBruteForce ? inspectionRecoveryReport() : null;
    const root = parsed.trailer.getRef('Root');
    const recovered = recoveredCatalogReport(recovery, root && refId(root));

    warnings.push(...recovered.warnings, ...recoveredStreamWarnings(recovery, locked));
    const entries = inspectableEntries(parsed);
    // Object graphs and display records belong to this opening operation only.
    // After delivery the worker needs just streams for subsequent byte requests.
    const index: ObjectIndex = {
      bytes,
      contents: new Map(),
      encryptRef: parsed.trailer.getRef('Encrypt'),
      objects: new Map(),
      packedText: new Map(),
      parsed,
      rawStreams: this.rawStreams,
      reads: new Map(),
      streams: this.streams,
      warnings,
    };
    let records: Map<string, PdfObjectRecord>;

    try {
      records = locked ? new Map<string, PdfObjectRecord>() : indexObjects(index, entries);
    } finally {
      inspectionClearObjectLocations();
    }

    linkRecords(records);
    // A recovered file's index already comes from a scan, and a locked one has no objects to compare. Running after indexing
    // means the objects the check reads are already parsed.
    const { conflicts, rebuild } = pdfiumReports({ bytes, conflictList, locked, parsed, records });

    warnings.push(...rebuild.warnings);
    // The conflicts are about the file as a whole, so they come before the warnings about its objects.
    warnings.splice(conflictsAt, 0, ...conflicts.warnings);

    return documentInfo({
      bytes,
      encryptionError: lockedReason,
      filename,
      locked,
      ...pageTree(parsed, locked, warnings),
      parsed,
      pdfiumRebuild: rebuild.summary,
      preparedPassword,
      records,
      recoveredCatalog: recovered.summary,
      recoveredTrailer: recovery ? { keys: recovery.trailerKeys } : undefined,
      startXref,
      warnings,
      xrefConflicts: conflicts.summary,
      xrefFormat: xrefFormat(parsed),
    });
  }
  readStream(objectId: string, mode: StreamMode, purpose: StreamPurpose = 'preview'): StreamResult {
    const object = this.streams.get(objectId);
    const result: StreamResult = {
      bytes: new Uint8Array(),
      mode,
      objectId,
      text: '',
      truncated: false,
    };

    if (!isStream(object)) {
      return { ...result, error: 'This object is not an available stream.' };
    }

    try {
      return { ...result, ...this.streamBytes(objectId, object, mode, purpose) };
    } catch (error) {
      return { ...result, error: errorMessage(error) };
    }
  }
  private streamBytes(objectId: string, object: PdfStream, mode: StreamMode, purpose: StreamPurpose) {
    const filters = decodeFilters(object);

    assertImageStream(object, purpose);

    const nativeJpeg = isNativeJpeg(filters, mode, purpose);

    // Image codecs can be passthrough in the underlying engine; never label their data decoded.
    if (mode === 'decoded' && !nativeJpeg) {
      assertDecodable(filters);
    }

    assertWhole(object, purpose);

    const data = this.streamData(objectId, object, mode, nativeJpeg);

    // Only decoding shows whether Flate data is whole.
    assertWhole(object, purpose);
    assertDeliverable(data, mode, purpose);

    return { ...deliveredStream(data, purpose, nativeJpeg), ...(mode === 'decoded' && !nativeJpeg ? decodedNotes(object) : {}) };
  }
  private streamData(objectId: string, object: PdfStream, mode: StreamMode, nativeJpeg: boolean) {
    if (nativeJpeg) {
      return object.data;
    }

    if (mode === 'decoded') {
      return inspectionReadDecoded(object);
    }

    const raw = this.rawStreams.get(objectId);

    if (!raw && this.encrypted) {
      throw new Error('Original encrypted stream bytes could not be located. Inspect the original file bytes.');
    }

    return raw ?? object.data;
  }
}
export const inspectPdf = (bytes: Uint8Array, filename?: string) => {
  return new PdfInspector().open(bytes, filename);
};

export type { ByteRange, XRefEntry, PdfDict };
