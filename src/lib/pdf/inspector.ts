import type { PdfDict, PdfStream } from '@libpdf/core';
import type {
  EmptyPageTreeEntry,
  PageCountDifference,
  PageCountFault,
  ParsedDocument,
  RecoveryRoot,
  XRefConflict,
  XRefEntry,
} from 'pdf-internals-viewer/inspection';

import {
  InspectionDocumentParser,
  InspectionScanner,
  InspectionXRefParser,
  inspectionClearObjectLocations,
  inspectionCountsFromHeader,
  inspectionDescribeDecoded,
  inspectionOtherCryptFilter,
  inspectionHeaderLeadsToSection,
  inspectionPageWalk,
  inspectionParseByScanning,
  inspectionParseFromHeader,
  inspectionSectionGap,
  inspectionTakePageTreeSources,
  inspectionRecoveryReport,
  inspectionReadDecoded,
  inspectionResetDecodedCache,
  inspectionShortRowMessage,
  inspectionStreamCiphertextFaults,
  inspectionStreamFlateFault,
  inspectionXRefConflictList,
} from 'pdf-internals-viewer/inspection';

import type { ContentDraws } from './content-draws.ts';
import type { ObjectIndex } from './object-records.ts';
import type { ChainUse, UnusedChain } from './pdfium-rebuild.ts';
import type { PreparedPasswordForm } from './prepared-password.ts';
import type {
  ByteRange,
  DocumentDetails,
  PdfDocumentInfo,
  PdfiumRebuild,
  PdfObjectRecord,
  RecoveredCatalog,
  RecoveredTrailer,
  StreamResult,
  XRefConflicts,
} from './types';

import { contentDraws } from './content-draws.ts';
import { cutOffFile, lastObject } from './cut-off-file.ts';
import { warnCutOffRows } from './cut-off-rows.ts';
import { documentDetails } from './document-details.ts';
import { noteEmptyEntries } from './empty-entries.ts';
import { byteText, errorMessage, isStream, refId, streamFilters } from './engine-objects.ts';
import { BASE64_PDF, INCOMPLETE_FILE, MAYBE_INCOMPLETE_FILE, NOT_A_PDF, SAVED_AS_TEXT } from './failure.ts';
import {
  MAX_INPUT_BYTES,
  MAX_DISPLAY_BYTES,
  MAX_DRAWING_BYTES,
  MAX_OBJECTS,
  MAX_DECODED_BYTES,
  MAX_FILTER_CHAIN,
  MAX_DIRECT_PAGES,
  MAX_PAGE_COUNT_WARNINGS,
  MAX_PAGE_TREE_ENTRIES,
  MAX_PLAIN_TREE_STEPS,
  MAX_REPEATED_PAGE_TREE_ENTRIES,
  MAX_REPEATED_PAGE_WARNINGS,
  MAX_STREAM_CHECK_STEP_BYTES,
  PDFIUM_MAX_PAGE_DEPTH,
  PDFIUM_PAGE_LIMIT,
  STREAM_CHECK_MS,
} from './limits.ts';
import { hasOnlyVector, lostData } from './lost-data.ts';
import { indexObjects, inUseEntries, linkRecords, unreadOffsets } from './object-records.ts';
import { pageSizeWarnings } from './page-sizes.ts';
import { parsedTreeMembers } from './page-tree-members.ts';
import { chainUse, followsCount, keepsSections, pdfiumReading, pdfiumRebuildReport, unusedChainWarnings } from './pdfium-rebuild.ts';
import { checkPlainObject, syntaxBudget } from './plain-syntax.ts';
import { plural } from './plural.ts';
import { preparePassword } from './prepared-password.ts';
import { recoveredCatalogReport } from './recovered-catalog.ts';
import { restrictions } from './restrictions.ts';
import { isBase64Pdf, savedAsText } from './saved-as-text.ts';
import { findHeader } from './start-xref.ts';
import { trailingData } from './trailing-data.ts';
import { omittedWarning, valueBudget, valueTree } from './value-tree.ts';
import { indexOffsets, keepsCatalog, keepsPlaces, readEntries, wrongOffsetsWarning } from './wrong-offsets.ts';
import { xrefConflictReport } from './xref-conflicts.ts';

export { MAX_INPUT_BYTES } from './limits.ts';

type StreamMode = 'raw' | 'decoded';
type StreamPurpose = 'preview' | 'download' | 'image' | 'size';

const MAYBE_LOST = "The stream's encrypted data may be cut off or damaged.";
const ONLY_VECTOR = 'The stream has no encrypted data after its initialisation vector, so it may be cut off.';

/** What the parser and pako say about Flate data that nothing could be inflated from. PDFium reads such a stream as empty. */
const NOTHING_INFLATED =
  /^(?:Flate decoding failed$|header crc mismatch$|incorrect |invalid (?:bit|block|code|distance|literal|stored|window)|too many length or distance symbols$|unknown (?:compression method|header flags set)$)/;

interface ParsedFile {
  parsed: ParsedDocument;
  preparedPassword: PreparedPasswordForm | undefined;
  /** Set when PDFium may read the file by sections the inspector left out. */
  unused?: UnusedChain;
  /** Says which offsets are wrong, when the file was scanned because of them. */
  wrongOffsets?: string;
}

/** Details of one opening operation that end up in the document summary. */
interface OpenedDocument {
  bytes: Uint8Array;
  details?: DocumentDetails;
  encryptionError: string | undefined;
  filename: string;
  locked: boolean;
  pageNodes?: Map<number, number>;
  pages: string[];
  pageTreeMembers?: number[];
  repeatedKids?: Int32Array;
  parsed: ParsedDocument;
  pdfiumRebuild?: PdfiumRebuild;
  preparedPassword: PreparedPasswordForm | undefined;
  recoveredCatalog?: RecoveredCatalog;
  recoveredTrailer?: RecoveredTrailer;
  records: Map<string, PdfObjectRecord>;
  startXref: number | undefined;
  uncountedPage?: string;
  warnings: string[];
  xrefConflicts?: XRefConflicts;
  xrefFormat: PdfDocumentInfo['xrefFormat'];
}

const ASCII_FILTERS = new Set(['ASCIIHexDecode', 'AHx', 'ASCII85Decode', 'A85']);
const SUPPORTED_DECODE_FILTERS = new Set(['FlateDecode', 'Fl', ...ASCII_FILTERS]);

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
const parseWithPassword = (bytes: Uint8Array, password: string | undefined, parse = parseDocument) => {
  const parsed = parse(bytes, password);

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
  const retried = parse(bytes, prepared);

  return { parsed: retried, preparedPassword: retried.isAuthenticated ? form : undefined };
};

const isLocked = (parsed: ParsedDocument) => {
  return parsed.isEncrypted && !parsed.isAuthenticated;
};

/** Parses by offsets that count from a header with other bytes before it. Gives undefined when that leads to no section. */
const parseFromHeader = (bytes: Uint8Array, password: string | undefined) => {
  try {
    const header = parseWithPassword(bytes, password, inspectionParseFromHeader);

    return { header, use: chainUse(bytes, header.parsed, isLocked(header.parsed)) };
  } catch {
    return inspectionHeaderLeadsToSection(bytes) ? { header: undefined, use: { type: 'unknown' } as const } : undefined;
  }
};

const gapUse = (bytes: Uint8Array, parsed: ParsedDocument): ChainUse => {
  try {
    return chainUse(bytes, parsed, isLocked(parsed));
  } catch {
    return { type: 'unknown' };
  }
};

const pagesIn = (parsed: ParsedDocument) => {
  try {
    return parsed.getPages().length;
  } catch {
    return 0;
  }
};

/** Undefined when the scan finds no objects. */
const parseByScanning = (bytes: Uint8Array, password: string | undefined) => {
  try {
    return parseWithPassword(bytes, password, inspectionParseByScanning);
  } catch {
    return undefined;
  }
};

/**
 * Whether what Issues says about a recovery holds for a file PDFium read entries from. PDFium keeps those, so it can still open the file
 * without the last trailer's catalogue, and read objects in encrypted object streams.
 */
const recoversAsPdfium = ({ trailer }: ParsedDocument) => {
  const recovery = inspectionRecoveryReport();
  const root = trailer.getRef('Root');

  return !recovery?.decryptedStreams && !recoveredCatalogReport(recovery, root && refId(root)).warnings.length;
};

/**
 * Scans a file when its offsets lead to no page or most are wrong. Keeps the result only when it finds an object whose offset is wrong, has
 * no fewer pages or objects, and has the catalogue and the same copy of each object the offsets lead to. Other files aren't scanned.
 */
const scanWrongOffsets = (bytes: Uint8Array, password: string | undefined, result: ParsedFile): ParsedFile => {
  const { parsed } = result;
  // A file with too many objects is refused later, so it isn't worth the work.
  const offsets = isLocked(parsed) || inUseEntries(parsed).length > MAX_OBJECTS ? undefined : indexOffsets(bytes, parsed);

  if (!offsets?.wrong.size) {
    return result;
  }

  const pages = pagesIn(parsed);

  if (pages && offsets.wrong.size * 2 <= offsets.count) {
    return result;
  }

  const read = readEntries(parsed);
  const unused: UnusedChain = { cause: 'offsets', use: gapUse(bytes, parsed) };

  const isBetter = (scanned: ParsedDocument) => {
    return (
      !isLocked(scanned) &&
      recoversAsPdfium(scanned) &&
      keepsCatalog(parsed, read, scanned) &&
      keepsPlaces(offsets, read, pages, scanned) &&
      inUseEntries(scanned).length <= MAX_OBJECTS &&
      pagesIn(scanned) >= pages &&
      readEntries(scanned).length >= read.length
    );
  };

  resetParserState();

  const scanned = parseByScanning(bytes, password);
  const wrongOffsets = scanned && wrongOffsetsWarning(offsets, scanned.parsed);

  if (wrongOffsets && isBetter(scanned.parsed)) {
    return { ...scanned, unused, wrongOffsets };
  }

  resetParserState();

  return parseWithPassword(bytes, password);
};

/**
 * Parses a file by offsets that count from its start. One that leads to whitespace or a comment before a section can be slightly wrong, and
 * the offsets in the section with it. So such a file is scanned, unless PDFium is known to use its sections.
 */
const parseFromStart = (bytes: Uint8Array, password: string | undefined): ParsedFile => {
  const result = parseWithPassword(bytes, password);

  if (result.parsed.recoveredViaBruteForce) {
    return result;
  }

  const gap = inspectionSectionGap();

  if (!gap) {
    return scanWrongOffsets(bytes, password, result);
  }

  const use = gapUse(bytes, result.parsed);

  if (use.type === 'kept') {
    return result;
  }

  const unused: UnusedChain = { cause: 'gap', use };
  // With an exact startxref, the offsets in the newest section are likely to be right.
  const pages = gap === 'other' ? pagesIn(result.parsed) : 0;

  resetParserState();

  const scanned = parseByScanning(bytes, password);

  // A scan can find no objects, and leaves out those in a damaged object stream, which the sections still give.
  if (scanned && (pages === 0 || pagesIn(scanned.parsed) >= pages)) {
    return { ...scanned, unused };
  }

  resetParserState();

  return { ...parseWithPassword(bytes, password), unused };
};

/**
 * Parses a file by the count its offsets use. Writers count from the header or from the start of the file, and PDFium from the header.
 * So that count is only kept when PDFium is known to use it.
 */
const parseCounted = (bytes: Uint8Array, password: string | undefined): ParsedFile => {
  const { header, use } = parseFromHeader(bytes, password) ?? {};

  if (header && use?.type === 'kept') {
    return header;
  }

  resetParserState();

  const result = parseFromStart(bytes, password);

  return use ? { ...result, unused: { cause: 'header', use } } : result;
};

/** What the parser says about a file without an object it can start from. */
const NO_OBJECTS = 'Could not recover PDF structure: no objects found';

/** Why a file the parser found nothing in can't be opened, when its bytes say more than the parser does. */
const emptyFileError = (bytes: Uint8Array, error: unknown) => {
  const textDamage = savedAsText(bytes);

  if (textDamage) {
    return new Error(`${SAVED_AS_TEXT} ${textDamage}`, { cause: error });
  }

  if (isBase64Pdf(bytes)) {
    return new Error(`${BASE64_PDF} Decode it, then open the result.`, { cause: error });
  }

  if (!errorMessage(error).includes(NO_OBJECTS)) {
    return error;
  }

  const trailing = trailingData(bytes);
  const cut = cutOffFile(bytes, trailing);

  if (cut) {
    return new Error(`${cut.certain ? INCOMPLETE_FILE : MAYBE_INCOMPLETE_FILE} ${cut.warning}`, { cause: error });
  }

  // The last part of a real PDF can have an end marker without a header or an object.
  return findHeader(bytes) === -1 && trailing.eof === undefined && !lastObject(bytes, 0)
    ? new Error(`${NOT_A_PDF} It has no %PDF header and no objects.`, { cause: error })
    : error;
};

const parseFile = (bytes: Uint8Array, password: string | undefined) => {
  try {
    return parseCounted(bytes, password);
  } catch (error) {
    throw emptyFileError(bytes, error);
  }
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

const ENCRYPT_PLACES = { section: 'cross-reference section', stream: '/XRefStm stream', trailer: 'trailer' };

/** Says when the newest trailer doesn't give the encryption settings that decrypt the file. */
const encryptEntryWarnings = ({ encryptEntry: { source }, securityHandler }: ParsedDocument) => {
  return securityHandler && source
    ? [
        `Encryption settings: the newest trailer has no /Encrypt, so the inspector uses the one from the ${ENCRYPT_PLACES[source.place]} at offset ${source.offset}. It decrypts the whole file with that one, so anything that an update saved unencrypted may be unreadable.`,
      ]
    : [];
};

const documentWarnings = (parsed: ParsedDocument, locked: boolean, lockedReason: string | undefined, wrongOffsets?: string) => {
  const warnings = [...parsed.warnings, ...encryptEntryWarnings(parsed)];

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
    warnings.push(
      wrongOffsets ?? 'Recovered structure: cross-reference information was invalid. Object locations and relationships may be incomplete.'
    );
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
  const which = `page ${pdfiumPages + 1}${after ? ` or the ${after.toLocaleString('en-US')} ${after === 1 ? 'page' : 'pages'} after it` : ''}`;

  return `Object ${pages[pdfiumPages]}: PDFium stops reading the page tree at a /Pages node ${PDFIUM_MAX_PAGE_DEPTH.toLocaleString('en-US')} levels below the root, so it doesn't load ${which}.`;
};

/** Page numbers one repeated-page warning gives before it counts the rest. */
const REPEATED_PAGE_NUMBERS = 5;

/** The pages the page tree lists more than once, in the order it first lists them. */
const repeatedPages = (pages: string[]) => {
  const seen = new Set<string>();
  const repeated = new Set<string>();

  for (const id of pages) {
    if (seen.has(id)) {
      repeated.add(id);
    } else {
      seen.add(id);
    }
  }

  return repeated.size
    ? new Set(
        [...seen].filter((id) => {
          return repeated.has(id);
        })
      )
    : repeated;
};

/** Names each page the page tree lists more than once, with its page numbers. */
const repeatedPageWarnings = (pages: string[], repeated: Set<string>) => {
  if (!repeated.size) {
    return [];
  }

  // A small file can repeat 100,000 pages, so only the ones named here get a list of their numbers.
  const numbers = new Map(
    [...repeated].slice(0, MAX_REPEATED_PAGE_WARNINGS).map((id): [string, number[]] => {
      return [id, []];
    })
  );

  pages.forEach((id, index) => {
    numbers.get(id)?.push(index + 1);
  });

  const warnings = [...numbers].map(([id, listed]) => {
    const shown = listed.slice(0, REPEATED_PAGE_NUMBERS);
    const more = listed.length - shown.length;
    const last = more ? `${more.toLocaleString('en-US')} more` : shown.pop();

    return `Object ${id}: the page tree lists this page ${listed.length.toLocaleString('en-US')} times, as pages ${shown.join(', ')} and ${last}.`;
  });

  if (repeated.size > warnings.length) {
    warnings.push(`Repeated pages not listed: ${(repeated.size - warnings.length).toLocaleString('en-US')}.`);
  }

  return warnings;
};

const unlistedFaults = (what: string, { count, first }: { count: number; first: unknown[] }) => {
  return count > first.length ? [`${what} not listed: ${(count - first.length).toLocaleString('en-US')}.`] : [];
};

const kidsFault = (reference: boolean) => {
  return reference ? 'leads to another reference instead of an array' : "isn't an array and doesn't lead to one";
};

/** What PDFium makes of the /Kids entries and nodes it reads differently. `certain` is false when it may read other copies of them. */
const kidsWarnings = ({ indirectEntries, pageNodes, rootPage, unreadKids }: ReturnType<typeof inspectionPageWalk>, certain: boolean) => {
  const cannot = certain ? "can't" : 'may not';
  const finds = certain ? 'finds' : 'may find';

  return [
    ...(rootPage
      ? [
          `Object ${rootPage.place}: /Kids ${kidsFault(rootPage.reference)}. This page tree root is a /Type /Page object, so Pages lists the object itself.${rootPage.empty ? ` PDFium ${finds} no pages, because /Count doesn't give any.` : ''}`,
        ]
      : []),
    ...indirectEntries.first.map(({ page, place, target, through }) => {
      const listed = page === null ? '' : ` (page ${page} in Pages)`;

      return `Object ${place}: ${through} leads to ${target} through another reference. PDFium follows only one reference here, so it ${cannot} load any page from this entry${listed}.`;
    }),
    ...unlistedFaults('/Kids entries that lead through another reference', indirectEntries),
    ...unreadKids.first.map(({ place, reference }) => {
      return `Object ${place}: /Kids ${kidsFault(reference)}, so Pages lists no page from it. PDFium may not load it either.`;
    }),
    ...unlistedFaults('/Pages nodes without a readable /Kids array', unreadKids),
    ...pageNodes.first.map((place) => {
      return `Object ${place}: this /Type /Page object has /Kids, so it is read as a /Pages node and not listed as a page.`;
    }),
    ...unlistedFaults('/Type /Page objects read as /Pages nodes', pageNodes),
  ];
};

const exactCount = (value: number) => {
  // Rounding a fraction could give the number of pages it differs from.
  return value.toLocaleString('en-US', { maximumFractionDigits: 20 });
};

const ENTRY_FAULTS: Record<EmptyPageTreeEntry['fault'], string> = {
  array: 'is an array',
  bool: 'is a boolean',
  free: 'is marked free',
  loop: 'leads into a loop of references',
  missing: 'is missing',
  name: 'is a name',
  null: 'is null',
  number: 'is a number',
  stream: 'is a /Type /Pages stream without /Kids',
  string: 'is a string',
  unread: "can't be read",
};

/** What a /Kids entry that gives no page leads to, such as "6 0 leads to 7 0, which is a number". */
const entryFault = ({ fault, target, through }: EmptyPageTreeEntry) => {
  const leads = through && target ? `${through} leads to ${target}, which` : (through ?? target ?? 'this entry');

  return `${leads} ${ENTRY_FAULTS[fault]}`;
};

/** What PDFium makes of an entry it gets no page from. */
const entryEffect = (entry: EmptyPageTreeEntry, certain: boolean) => {
  if (!certain || !entry.certain) {
    return 'PDFium may not load a page here.';
  }

  if (entry.page !== null) {
    return `PDFium can't load page ${entry.page}, which it counts here.`;
  }

  return `PDFium can't load a page here${entry.past ? ', but it has all its pages before this entry' : ''}.`;
};

/** A page PDFium reads from a stream has no object number, and the preview engine needs one for every page. */
const STREAM_PAGE_MAY_FAIL = ', so the page preview and page text search may not work.';

/** What becomes of an entry that leads to a stream PDFium takes for a page. */
const streamEffect = (entry: EmptyPageTreeEntry, certain: boolean) => {
  if (certain && entry.page !== null) {
    return `. PDFium loads page ${entry.page} from it, but the page preview and page text search can't.`;
  }

  return certain && entry.certain && entry.past ? ', but PDFium has all its pages before this entry.' : STREAM_PAGE_MAY_FAIL;
};

const rootWarning = (
  { isStream, loads, place, ...root }: NonNullable<ReturnType<typeof inspectionPageWalk>['rootWithoutKids']>,
  certain: boolean
) => {
  const fault = `Object ${place}: the page tree root ${isStream ? 'is a stream without' : 'has no'} /Kids`;
  const isCertain = certain && root.certain;

  if (loads) {
    return `${fault}${isCertain ? ". PDFium loads it as page 1, but the page preview and page text search can't." : STREAM_PAGE_MAY_FAIL}`;
  }

  return `${fault}${isCertain ? ". PDFium counts it as page 1 and can't load it." : ', so PDFium may not load a page here.'}`;
};

/** Names what PDFium counts as a page but it or the preview can't load: some /Kids entries, and a root without /Kids. */
const emptyEntryWarnings = ({ emptyEntries, rootWithoutKids, streamEntries }: ReturnType<typeof inspectionPageWalk>, certain: boolean) => {
  return [
    ...(rootWithoutKids ? [rootWarning(rootWithoutKids, certain)] : []),
    ...emptyEntries.first.map((entry) => {
      return `Object ${entry.place}: ${entryFault(entry)}, so ${entryEffect(entry, certain)}`;
    }),
    ...unlistedFaults('/Kids entries without a page', emptyEntries),
    ...streamEntries.first.map((entry) => {
      return `Object ${entry.place}: ${entry.target} is a stream without /Kids${streamEffect(entry, certain)}`;
    }),
    ...unlistedFaults('/Kids entries that lead to a stream', streamEntries),
  ];
};

const listedPages = ({ leaf, max, min }: PageCountFault, tooHigh: boolean) => {
  if (leaf) {
    return 'this node has no /Kids';
  }

  const count = tooHigh ? max : min;
  const about = max === min ? '' : tooHigh ? 'at most ' : 'at least ';

  return `the page tree lists ${count ? `${about}${plural(count, 'page', 'pages')}` : 'no pages'} under this node`;
};

const leftOutPages = ({ firstLeftOut, leftOut, repeatLeftOut }: PageCountDifference) => {
  if (repeatLeftOut !== null) {
    return [`Pages leaves out a repeat of ${repeatLeftOut}`];
  }

  return firstLeftOut === null
    ? []
    : [`Pages leaves out ${firstLeftOut}${leftOut > 1 ? ` and ${plural(leftOut - 1, 'other page', 'other pages')}` : ''}`];
};

const unreachedPages = ({ listedFrom, listedFromUnsure }: PageCountDifference, pages: string[], certain: boolean) => {
  if (listedFromUnsure) {
    return [`it ${certain ? "doesn't" : 'may not'} reach every page`];
  }

  if (listedFrom === null) {
    return [];
  }

  const after = pages.length - listedFrom - 1;
  const more = after ? ` or the ${plural(after, 'page', 'pages')} after it` : '';

  return [`it ${certain ? "doesn't" : 'may not'} reach page ${listedFrom + 1} in Pages (${pages[listedFrom]})${more}`];
};

/** What PDFium makes of a page tree whose page count isn't the number of pages in it. */
const pageCountEffect = (difference: PageCountDifference, pages: string[], certain: boolean) => {
  const { count, overLimit, unloadable } = difference;

  if (overLimit) {
    const limit = exactCount(PDFIUM_PAGE_LIMIT);
    const [leavesOut] = leftOutPages(difference);
    const also = leavesOut ? ` ${leavesOut}.` : '';

    return certain
      ? `PDFium's own count of the pages reaches ${limit}, which is too many for it, so it finds no pages.${also}`
      : `PDFium's own count of the pages may reach ${limit}, which is too many for it, and then it finds no pages.${also}`;
  }

  const takes = `PDFium ${certain ? 'takes' : 'may take'} this page tree to have ${count ? plural(count, 'page', 'pages') : 'no pages'}`;

  return unloadable === null
    ? `${takes}, so ${[...unreachedPages(difference, pages, certain), ...leftOutPages(difference)].join(', and ')}.`
    : `${takes}, so it ${certain ? "can't" : 'may not'} load page ${unloadable}.`;
};

/** A difference without a wrong /Count that explains it, such as one from a loop or from too many pages for PDFium. */
const uncausedWarning = ({ overLimit, place, rootCount }: PageCountDifference, effect: string) => {
  const ignored =
    overLimit && rootCount !== null && rootCount >= PDFIUM_PAGE_LIMIT
      ? `/Count is ${exactCount(rootCount)}, which PDFium ignores because it is too high. `
      : '';

  return `Object ${place}: ${ignored}${effect}`;
};

/** Whether a wrong /Count that PDFium uses can cause the difference: only one that is too high makes PDFium count too many pages. */
const countCauses = ({ overLimit, overLimitByCount, unloadable }: PageCountDifference) => {
  return ({ count, max }: PageCountFault) => {
    return overLimit ? overLimitByCount && count > max : count > max === (unloadable !== null);
  };
};

/**
 * Names the nodes whose /Count isn't the number of pages under them, and says what the wrong count means for PDFium. That goes with the
 * first count PDFium uses that can cause it, so one fault gives one warning. PDFium can also miscount without a wrong /Count.
 */
const pageCountWarnings = (
  { countFaults, pageCount, usedCountFaults }: ReturnType<typeof inspectionPageWalk>,
  pages: string[],
  certain: boolean
) => {
  const effect = pageCount ? pageCountEffect(pageCount, pages, certain) : '';
  const faults = [...usedCountFaults.first, ...countFaults.first].slice(0, MAX_PAGE_COUNT_WARNINGS);
  const cause = pageCount ? usedCountFaults.first.find(countCauses(pageCount)) : undefined;
  const warnings = faults.map((fault) => {
    const wrong = `Object ${fault.place}: /Count is ${exactCount(fault.count)}, but ${listedPages(fault, fault.count > fault.max)}.`;

    return fault === cause ? `${wrong} ${effect}` : wrong;
  });

  return [
    ...(pageCount && !cause && !pageCount.explained ? [uncausedWarning(pageCount, effect)] : []),
    ...warnings,
    ...unlistedFaults('Wrong /Count values', { count: usedCountFaults.count + countFaults.count, first: faults }),
  ];
};

/** The parser's /Kids entries for repeated pages, in the form of `PdfDocumentInfo.repeatedKids`. */
const repeatedKids = (pages: string[], repeated: Set<string>, { kidsEntries, kidsVisits }: ReturnType<typeof inspectionPageWalk>) => {
  if (!repeated.size) {
    return {};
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

/** Says where the walk stopped or left pages out. */
const walkLimitWarnings = ({ directStopped, repeatsStopped, stopped }: ReturnType<typeof inspectionPageWalk>) => {
  return [
    ...(stopped
      ? [
          `Page tree: the walk stopped at the inspection limit of ${MAX_PAGE_TREE_ENTRIES.toLocaleString('en-US')} /Kids entries, so the page list may be incomplete.`,
        ]
      : []),
    ...(repeatsStopped
      ? [
          `Page tree: the walk reached the inspection limit of ${MAX_REPEATED_PAGE_TREE_ENTRIES.toLocaleString('en-US')} /Kids entries in /Pages nodes or /Kids arrays used more than once, so the page list leaves out some repeated pages, and the pages after them may have different numbers in other readers.`,
        ]
      : []),
    ...(directStopped
      ? [
          `Page tree: the walk reached the inspection limit of ${MAX_DIRECT_PAGES.toLocaleString('en-US')} pages written directly in /Kids arrays, so the page list leaves out the rest of them, and the pages after them may have different numbers in other readers.`,
        ]
      : []),
  ];
};

/**
 * Whether PDFium reads the same copies of the page tree's objects, as far as the inspector can tell. Before the walk, a warning names
 * PDFium only where it may read others. It may also rebuild cross-references that are damaged or don't count from the header. Where the
 * encryption settings come from doesn't change the copies.
 */
const readsSameCopies = (parsed: ParsedDocument, warnings: string[]) => {
  return (
    !parsed.recoveredViaBruteForce &&
    ![...warnings, ...parsed.warnings].some((warning) => {
      return !warning.startsWith('Encryption settings:') && /PDFium|PDF header|xref/i.test(warning);
    })
  );
};

/** Whether every object the page tree walk read is written in a way that PDFium reads the same. */
const isPlainTree = (sources: ReturnType<typeof inspectionTakePageTreeSources>) => {
  const budget = syntaxBudget(MAX_PLAIN_TREE_STEPS, true);

  for (const source of sources) {
    if (!source || checkPlainObject(source.bytes, source.offset, source.decoded, budget) !== 'plain') {
      return false;
    }
  }

  return true;
};

/** Whether a warning about the walk can say what PDFium does for certain, if every object it read has plain syntax. */
const needsPlainTree = ({
  depthPastCount,
  emptyEntries,
  pageCount,
  rootWithoutKids,
  streamEntries,
}: ReturnType<typeof inspectionPageWalk>) => {
  return (
    (pageCount !== null && (pageCount.certain || depthPastCount)) ||
    rootWithoutKids?.certain ||
    [...emptyEntries.first, ...streamEntries.first].some((entry) => {
      return entry.certain;
    })
  );
};

/** What PDFium makes of the objects in the page tree. */
interface TreeReading {
  /** Whether PDFium ends up with the inspector's page tree, also when it rebuilds the cross-references because of its page count. */
  keepsTree: () => boolean;
  /** The warnings that may say that PDFium reads other objects than the inspector. */
  warnings: string[];
}

/** Whether PDFium is known to read the objects the walk did. It's only worked out when a warning depends on it. */
const readsSameTree = (
  walk: ReturnType<typeof inspectionPageWalk>,
  bytes: Uint8Array,
  parsed: ParsedDocument,
  { keepsTree, warnings }: TreeReading
) => {
  const isUsed = walk.rootPage !== null || walk.indirectEntries.count > 0 || needsPlainTree(walk);

  return Boolean(isUsed) && readsSameCopies(parsed, warnings) && keepsSections(bytes, parsed) && keepsTree();
};

/**
 * What is certain about how PDFium reads the page tree: that it reads the same objects the same way, its page count, and that it has
 * all those pages before the tree gets too deep for it. PDFium may run out of stack first, which makes only the count uncertain.
 */
const treeCertainty = (
  walk: ReturnType<typeof inspectionPageWalk>,
  sources: ReturnType<typeof inspectionTakePageTreeSources>,
  certain: boolean
) => {
  const isPlain = Boolean(certain && needsPlainTree(walk) && isPlainTree(sources));

  return {
    isCountCertain: isPlain && walk.pageCount !== null && walk.pageCount.certain,
    isPlain,
    stopsBeforeDepth: isPlain && walk.pageCount !== null && walk.depthPastCount,
  };
};

const pageTree = (
  bytes: Uint8Array,
  parsed: ParsedDocument,
  { locked, objects, reading, warnings }: { locked: boolean; objects: ObjectIndex['objects']; reading: TreeReading; warnings: string[] }
): Pick<OpenedDocument, 'pageNodes' | 'pages' | 'repeatedKids' | 'uncountedPage'> => {
  if (locked) {
    return { pages: [] };
  }

  try {
    const refs = parsed.getPages();
    const walk = inspectionPageWalk();
    const sources = inspectionTakePageTreeSources();
    // A page written directly in a /Kids array has no object number, so its place stands in for one.
    const pages = refs.map((ref, index) => {
      return walk.directPages.get(index) ?? refId(ref);
    });
    const certain = readsSameTree(walk, bytes, parsed, reading);
    const { isCountCertain, isPlain, stopsBeforeDepth } = treeCertainty(walk, sources, certain);
    const pdfium = stopsBeforeDepth ? undefined : pdfiumDepthWarning(pages, walk.pdfiumPages);
    const repeated = repeatedPages(pages);

    warnings.push(
      ...walkLimitWarnings(walk),
      ...repeatedPageWarnings(pages, repeated),
      ...kidsWarnings(walk, certain),
      ...emptyEntryWarnings(walk, isPlain),
      ...pageCountWarnings(walk, pages, isCountCertain),
      ...pageSizeWarnings(pages, parsed.getCatalog()?.getRef('Pages'), objects)
    );

    if (pdfium) {
      warnings.push(pdfium);
    }

    return {
      pages,
      ...repeatedKids(pages, repeated, walk),
      pageNodes: walk.pageNodeCounts.size ? walk.pageNodeCounts : undefined,
      ...(walk.uncountedPage ? { uncountedPage: walk.uncountedPage } : {}),
    };
  } catch (error) {
    warnings.push(`Page tree: ${errorMessage(error)}`);

    return { pages: [] };
  }
};

/** The page tree's objects, when the values the app gets leave out array items that can lead to some of them. */
const cutTreeMembers = ({ contents, objects, parsed }: ObjectIndex): Pick<OpenedDocument, 'pageTreeMembers'> => {
  const isCut = [...contents.values()].some(({ omitted }) => {
    return omitted > 0;
  });

  return isCut ? { pageTreeMembers: [...parsedTreeMembers(parsed.trailer.getRef('Root')?.objectNumber, objects)] } : {};
};

const recoveryFields = ({ recoveredCatalog, recoveredTrailer }: OpenedDocument) => {
  return { ...(recoveredCatalog ? { recoveredCatalog } : {}), ...(recoveredTrailer ? { recoveredTrailer } : {}) };
};

const headerCountField = (parsed: ParsedDocument) => {
  return !parsed.recoveredViaBruteForce && inspectionCountsFromHeader() ? { xrefFromHeader: true as const } : {};
};

/** Data lost when the file was saved as text, or a missing end, can explain the other warnings, so its own comes first. */
const endFields = (bytes: Uint8Array, warnings: string[]): Pick<PdfDocumentInfo, 'cutOff' | 'trailingData' | 'warnings'> => {
  const trailing = trailingData(bytes);
  const cut = cutOffFile(bytes, trailing);

  // Another download doesn't bring back what a file lost when it was saved as text, so that goes before a missing end.
  const cause = savedAsText(bytes) ?? cut?.warning;

  return {
    ...(cut ? { cutOff: { certain: cut.certain } } : {}),
    trailingData: trailing,
    warnings: cause === undefined ? warnings : [cause, ...warnings],
  };
};

const restrictionField = ({ encryption }: ParsedDocument, locked: boolean): Pick<PdfDocumentInfo, 'restrictions'> => {
  const asked = encryption && !locked ? restrictions(encryption.permissionsRaw, encryption.revision) : [];

  return asked.length ? { restrictions: asked } : {};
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
    details: opened.details,
    encrypted: parsed.isEncrypted,
    encryptionError: opened.encryptionError,
    filename: opened.filename,
    locked: opened.locked,
    objects: [...opened.records.values()],
    pageNodes: opened.pageNodes,
    pageTreeMembers: opened.pageTreeMembers,
    pages: opened.pages,
    ...(opened.repeatedKids ? { repeatedKids: opened.repeatedKids } : {}),
    ...(opened.preparedPassword ? { preparedPassword: opened.preparedPassword } : {}),
    ...restrictionField(parsed, opened.locked),
    recovered: parsed.recoveredViaBruteForce,
    ...(opened.pdfiumRebuild ? { pdfiumRebuild: opened.pdfiumRebuild } : {}),
    ...recoveryFields(opened),
    size: bytes.length,
    startXref: opened.startXref,
    trailer,
    uncountedPage: opened.uncountedPage,
    version: parsed.version,
    ...endFields(bytes, [...new Set([...opened.warnings, ...parsed.warnings])]),
    ...(opened.xrefConflicts ? { xrefConflicts: opened.xrefConflicts } : {}),
    ...headerCountField(parsed),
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
      `Decoded inspection stops at chains of ${MAX_FILTER_CHAIN} filters, and this stream lists ${filters.length.toLocaleString('en-US')}. Raw stream bytes remain available.`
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
    throw new Error(`${ONLY_VECTOR}${outcome}`);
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

/** Data of an ASCII filter that decodes to nothing: at most its end marker. */
const EMPTY_ASCII = /^\s*(?:~?>)?\s*$/;

const isEmptyAscii = (object: PdfStream) => {
  const [first] = decodeFilters(object);

  if (!ASCII_FILTERS.has(first)) {
    return false;
  }

  // White space can come first. When there is nothing else, -1 leaves the last byte of it.
  const data = object.data.subarray(
    object.data.findIndex((byte) => {
      return byte > 32;
    })
  );

  return data.length <= 8 && EMPTY_ASCII.test(byteText(data));
};

const isLineEnd = (data: Uint8Array) => {
  return (
    data.length <= 2 &&
    data.every((byte) => {
      return byte === 10 || byte === 13;
    })
  );
};

/**
 * Whether a stream was written without data. Its /Length can still count an end-of-line, which isn't valid Flate data. In an
 * encrypted file, that can be in the original bytes, `raw`, or in the decrypted ones. An ASCII filter can add its end marker.
 */
const isBlank = (object: PdfStream, raw: Uint8Array | undefined) => {
  return (raw && isLineEnd(raw)) || (!inspectionStreamCiphertextFaults(object)?.lost && (isLineEnd(object.data) || isEmptyAscii(object)));
};

/**
 * Whether encrypted data without valid padding says too little: a filter given by a reference can be Flate, and a crypt filter the
 * inspector doesn't support can have been decrypted with the wrong key.
 */
const hasUnreadFilter = (object: PdfStream) => {
  return decodeFilters(object).some((filter) => {
    return filter === 'Crypt' || filter === 'Unsupported indirect filter';
  });
};

/**
 * What decoding a stream shows, without its bytes: its size, the notes a preview would have, and `incomplete` also when nothing could
 * be inflated from its data. A stream that may or may not be cut off gives an error without `incomplete`. Checking leaves nothing
 * behind, so it can go through all of a document's streams.
 */
const checkedStream = (object: PdfStream, raw: Uint8Array | undefined): Partial<StreamResult> => {
  if (hasOnlyVector(object)) {
    return { error: ONLY_VECTOR };
  }

  if (isBlank(object, raw)) {
    return { byteLength: 0 };
  }

  try {
    assertDecodable(decodeFilters(object));

    return inspectionDescribeDecoded(
      object,
      (data, alreadyDecoded) => {
        return { byteLength: data.length, ...(alreadyDecoded ? { alreadyDecoded } : {}), ...decodedNotes(object) };
      },
      { ms: STREAM_CHECK_MS, stepBytes: MAX_STREAM_CHECK_STEP_BYTES }
    );
  } catch (error) {
    const message = errorMessage(error);

    if (NOTHING_INFLATED.test(message)) {
      return { error: message, incomplete: true };
    }

    if (lostData(object) === 'encrypted' && !hasUnreadFilter(object)) {
      return { error: lostDataNote(object, 'encrypted'), incomplete: true };
    }

    // The data can be whole despite this, but only decoding it would tell.
    return { error: inspectionStreamCiphertextFaults(object)?.lost ? MAYBE_LOST : message };
  }
};

/** A content stream's text, without keeping its data. It throws when some of it can't be read by `until`, or doesn't fit in `room`. */
const contentText = (object: PdfStream | undefined, raw: Uint8Array | undefined, room: number, until: number) => {
  if (!isStream(object) || hasOnlyVector(object)) {
    throw new Error('This object is not an available stream.');
  }

  if (isBlank(object, raw)) {
    return '';
  }

  assertDecodable(decodeFilters(object));

  return inspectionDescribeDecoded(
    object,
    (data) => {
      if (lostData(object) || data.length > room || performance.now() > until) {
        throw new Error('Some of the content was not read.');
      }

      return byteText(data);
    },
    { ms: until - performance.now(), stepBytes: MAX_STREAM_CHECK_STEP_BYTES }
  );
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

  const conflicts = xrefConflictReport(conflictList, pdfium?.entryUse);
  const rebuild = pdfiumRebuildReport(pdfium?.check);

  return {
    conflicts,
    keepsTree: () => {
      return pdfium?.keepsTree() ?? false;
    },
    rebuild,
    // A rebuild that follows the page count comes after PDFium has read the page tree, and `keepsTree` says what it changes there.
    treeWarnings: [...conflicts.warnings, ...(followsCount(rebuild.summary?.reason) ? [] : rebuild.warnings)],
  };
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
    const { parsed, preparedPassword, unused, wrongOffsets } = parseFile(bytes, password);

    this.encrypted = parsed.isEncrypted;
    const startXref = findStartXref(bytes);
    const locked = isLocked(parsed);
    const lockedReason = encryptionError(parsed, locked);
    const warnings = documentWarnings(parsed, locked, lockedReason, wrongOffsets);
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

    warnings.push(...warnCutOffRows(index, records));
    linkRecords(records, noteEmptyEntries(index, records, entries.length));
    // A recovered file's index already comes from a scan, and a locked one has no objects to compare. Running after indexing
    // means the objects the check reads are already parsed.
    const { conflicts, keepsTree, rebuild, treeWarnings } = pdfiumReports({ bytes, conflictList, locked, parsed, records });
    const unusedWarnings = unused ? unusedChainWarnings(bytes, parsed, [...records.values()], unused) : [];
    const reading: TreeReading = { keepsTree, warnings: [...warnings, ...treeWarnings, ...unusedWarnings] };

    warnings.push(...rebuild.warnings, ...unusedWarnings);
    // The conflicts are about the file as a whole, so they come before the warnings about its objects.
    warnings.splice(conflictsAt, 0, ...conflicts.warnings);

    const info = documentInfo({
      bytes,
      details: documentDetails(index, locked),
      encryptionError: lockedReason,
      filename,
      locked,
      ...pageTree(bytes, parsed, { locked, objects: index.objects, reading, warnings }),
      ...cutTreeMembers(index),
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
    const unread = unreadOffsets(locked ? [] : entries, records, bytes.length);

    return unread.size ? { ...info, unreadOffsets: unread } : info;
  }
  readStream(objectId: string, mode: StreamMode, purpose: StreamPurpose | 'check' = 'preview'): StreamResult {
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

    if (purpose === 'check') {
      return { ...result, ...checkedStream(object, this.rawStreams.get(objectId)) };
    }

    try {
      return { ...result, ...this.streamBytes(objectId, object, mode, purpose) };
    } catch (error) {
      return { ...result, error: errorMessage(error) };
    }
  }
  /** What a page's content streams, or one form, draw. A page's streams are read as one. */
  readDraws(objectIds: string[]): ContentDraws {
    const until = performance.now() + STREAM_CHECK_MS;
    let text = '';

    try {
      for (const id of objectIds) {
        text += `${contentText(this.streams.get(id), this.rawStreams.get(id), MAX_DRAWING_BYTES - text.length, until)}\n`;
      }
    } catch {
      return { complete: false, draws: [] };
    }

    return contentDraws(text);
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
