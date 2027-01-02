import type { ContentDraws } from './content-draws';
import type { InspectionIndexes, DocumentTransferItem } from './document-transfer';

/** Serializable inspection data. Ranges are zero-based and half-open. */
export interface ByteRange {
  start: number;
  end: number;
}
export type PdfValue =
  | { type: 'null'; text: string }
  | { type: 'boolean'; value: boolean; text: string }
  | { type: 'number'; value: number; text: string }
  | { type: 'name'; value: string; text: string }
  | { type: 'raw'; value: string; text: string }
  | {
      type: 'string';
      value: string;
      text: string;
      /** The bytes, one character each, when decoding changed them. Set for strings up to 4,096 bytes, so keys compare by bytes. */
      bytes?: string;
    }
  | { type: 'reference'; ref: string; text: string }
  | {
      type: 'array';
      items: PdfValue[];
      /** Items left out past the value limits. Their references are still indexed. */ omitted?: number;
      text: string;
    }
  | {
      type: 'dictionary' | 'stream';
      entries: { key: string; value: PdfValue }[];
      text: string;
    };
export type Provenance =
  | { type: 'file'; range: ByteRange }
  | {
      type: 'decoded';
      containerId: string;
      range: ByteRange;
      containerRange?: ByteRange;
    }
  | { type: 'unknown'; reason: string };
export interface PdfObjectRecord {
  id: string;
  objectNumber: number;
  generation: number;
  kind: string;
  label: string;
  value: PdfValue;
  source: string;
  provenance: Provenance;
  references: string[];
  referencedBy: string[];
  stream?: { length: number; filters: string[]; range?: ByteRange };
  /** Set on a dictionary that seems to be a stream whose `stream` keyword is damaged. The parser doesn't read its data. */
  damagedKeyword?: true;
  warnings: string[];
}
export type DetailKey = 'Title' | 'Author' | 'Producer' | 'CreationDate' | 'ModDate';
/** Why a value can't be shown: its references lead to no value, or to one of another type. */
export type DetailProblem = 'unresolved' | { found: string };
/** The start of a text string, decoded from its bytes. Hidden characters are still in it, so show it through `visibleDetail`. */
export interface DetailText {
  text: string;
  /** Set when the string goes on after `text`. */
  cut?: true;
  /** The encoding some of the bytes aren't valid in. U+FFFD stands for them in `text`. */
  invalid?: 'PDFDocEncoding' | 'UTF-8' | 'UTF-16';
}
export type DocumentDetail = {
  key: DetailKey;
  /** The object that holds the value, when the dictionary refers to one. */
  id?: string;
} & (DetailText | { problem: DetailProblem });
export interface DocumentDetails {
  /** The values the document information dictionary has. A key it leaves out isn't listed. */
  details: DocumentDetail[];
  /**
   * Set when the newest trailer has no /Info, so another one named the dictionary: one from an earlier version of the file, or one that
   * comes later in the file, as in a linearised file.
   */
  from?: 'earlier-version' | 'other-trailer';
  /** The dictionary's object. Unset when the trailer holds the dictionary itself. */
  id?: string;
  /** Set when an update that left out the file's encryption settings saved the dictionary or a value, so decrypting it probably garbles it. */
  mayBeGarbled?: true;
  /** Why the dictionary couldn't be read. A locked file still says that it has one. */
  problem?: 'locked' | DetailProblem;
}
export interface PdfDocumentInfo {
  filename: string;
  size: number;
  version: string;
  catalogVersion?: string;
  encrypted: boolean;
  locked: boolean;
  encryptionError?: string;
  /** The form that unlocked the file when the typed password didn't: SASLprep for AES-256 files, NFC for older encryption. */
  preparedPassword?: 'nfc' | 'saslprep';
  /** What the file asks readers not to allow, in plain words. Unset when it asks for nothing, and while it's locked. */
  restrictions?: string[];
  recovered: boolean;
  catalogId?: string;
  /** Unset when no trailer names a document information dictionary, or one without any of the details. */
  details?: DocumentDetails;
  pages: string[];
  /**
   * The /Kids entries that list a page the page tree lists more than once, sorted by the first three of the five numbers for each:
   * the object that holds the array, as its value or as its /Kids, the entry's index, the page number, and the pages listed before
   * and after that visit to the array.
   */
  repeatedKids?: Int32Array;
  /** How many /Type /Page dictionaries with /Kids the page tree has in each object, by object number. `pages` doesn't list them. */
  pageNodes?: Map<number, number>;
  /** The first page found that `pages` leaves out because it is past the number of pages PDFium counts: its object, or its place. */
  uncountedPage?: string;
  /**
   * The numbers of the objects the page tree leads to. Set when some object's value leaves out array items, as the app can't find
   * the page tree's objects from the values then.
   */
  pageTreeMembers?: number[];
  objects: PdfObjectRecord[];
  /** Where the index puts each object that couldn't be read, when that is inside the file. */
  unreadOffsets?: Map<string, number>;
  indexes?: InspectionIndexes;
  trailer: PdfValue;
  warnings: string[];
  xrefFormat: 'table' | 'stream' | 'hybrid' | 'rebuilt';
  startXref?: number;
  /**
   * Object numbers whose in-use xref table entry and `/XRefStm` entry disagree in one section. The table entry is used, unless
   * no object can start at its offset.
   */
  xrefConflicts?: XRefConflicts;
  /** Whether the parser counted cross-reference offsets from a header with other bytes before it. The offsets here are places in the file. */
  xrefFromHeader?: true;
  /** How recovery chose the catalogue, for a file whose cross-references were rebuilt by scanning it. */
  recoveredCatalog?: RecoveredCatalog;
  /** Which trailers in the file the values of the trailer recovery builds come from, for a file recovered by scanning it. */
  recoveredTrailer?: RecoveredTrailer;
  /** Objects PDFium reads differently: it rebuilds the cross-references of this file, or keeps other entries than the inspector. */
  pdfiumRebuild?: PdfiumRebuild;
  trailingData?: TrailingData;
  /** Set when the end of the file is missing, or may be when it isn't `certain`. */
  cutOff?: { certain: boolean };
}
export interface PdfiumRebuild {
  /**
   * Why PDFium reads objects the inspector doesn't. `root` and `pages`: without the `/XRefStm` entries it skips, it can't
   * find the catalogue or any page, even through other ones, so it rebuilds the cross-references. `unlisted-root`: they give the
   * catalogue no in-use entry, so it rebuilds them. `older-root`: they give it none, but PDFium keeps an older entry.
   * `freed-root`: they give it one, but PDFium keeps a free entry with a higher generation, so it rebuilds them.
   * `unparsed-root`: PDFium keeps another entry for the catalogue from an `/XRefStm` stream the inspector can't parse.
   * `unparsed-rebuild`: it keeps such an entry, which marks the catalogue free or doesn't lead to it, so it rebuilds them.
   * `generation-root`: the cross-references give it an in-use entry, but PDFium keeps another in-use one, which
   * leads to another copy. `generation-rebuild`: it keeps such an entry, which doesn't lead to the catalogue, so it rebuilds them.
   * `generation-objects`: PDFium keeps other entries, in use or free, for other objects only, and reads other copies or none.
   * `generation-pages`: PDFium keeps such entries and finds no page, so it rebuilds them.
   * `unusable-root`: the copy of the catalogue PDFium keeps isn't a dictionary, so it rebuilds them and reads the catalogue the
   * last trailer names.
   * `first-entry`: there are such entries, but the first in-use entry of the oldest xref table doesn't lead to its object, so
   * PDFium drops them all and rebuilds the cross-references.
   * `missing-root`: the entry for the catalogue leads to no object, so PDFium rebuilds them.
   * `xrefstm-rebuild`: PDFium fails to load the `/XRefStm` stream of a section other than the oldest, so it rebuilds them.
   * `no-pages`: PDFium reads the page tree through the entries it has and counts no pages, so it rebuilds them. `page-limit`: its
   * count reaches the number it can't open, so it does the same.
   */
  reason:
    | 'root'
    | 'pages'
    | 'unlisted-root'
    | 'older-root'
    | 'freed-root'
    | 'unparsed-root'
    | 'unparsed-rebuild'
    | 'generation-root'
    | 'generation-rebuild'
    | 'generation-objects'
    | 'generation-pages'
    | 'unusable-root'
    | 'first-entry'
    | 'missing-root'
    | 'xrefstm-rebuild'
    | 'no-pages'
    | 'page-limit';
  /** The copy of the trailer's catalogue PDFium reads, when it isn't the one the cross-reference entries give. */
  catalogue?: string;
  /**
   * Set when PDFium may have no catalogue, or has none and can't open the file: the one the inspector uses is packed in an
   * encrypted object stream, which a rebuild doesn't read.
   */
  withoutCatalogue?: 'possible' | 'certain';
  /**
   * Set when the catalogue PDFium ends up with is neither a dictionary nor a reference to one: `certain` when PDFium can't open the file because of it,
   * and `possible` when the inspector can't tell.
   */
  unusableCatalogue?: 'possible' | 'certain';
  /**
   * Set with `unusableCatalogue` when the cause is what PDFium finds after a rebuild rather than a copy it keeps: `copy` when the
   * scan gives a copy of the catalogue that is no dictionary, `trailer` when the /Root of the last trailer leads to none, and `kept`
   * when PDFium may have read another copy of the object it names before the rebuild.
   */
  unusableAfterRebuild?: 'copy' | 'kept' | 'trailer';
  /**
   * Set when PDFium finds a catalogue after a rebuild but no page: `unopened` when it can't open the file because of it, `empty` when it
   * opens the file without pages, `limit` when it does so because it counts too many again, and `possible` when the inspector can't tell
   * for certain that it finds none.
   */
  noPage?: 'empty' | 'limit' | 'possible' | 'unopened';
  /** The number of an object PDFium may have kept another copy of from before a rebuild, when that may change the catalogue it reads. */
  keptCopy?: number;
  /** Ids of the other objects the inspector uses where PDFium reads another, up to the warning limit. */
  ids: string[];
  /** All such other object numbers, listed or not. */
  count: number;
  /** The object numbers the inspector uses for which PDFium reads no object: how many, and their ids up to the warning limit. */
  unread?: { ids: string[]; count: number };
  /** The catalogue PDFium reads, when the last trailer in the file names a different one. */
  root?: string;
  /** Set when the check stopped early or couldn't read something, so other objects may differ too. */
  limited?: true;
}
/** The file's last `%%EOF` marker and the bytes after it. */
export interface TrailingData {
  /** Offset of the last `%%EOF`. Unset when the file has none. */
  eof?: number;
  /** From the first byte after `%%EOF` that isn't PDF whitespace to the end of the file. Unset when there is none. */
  range?: ByteRange;
}
export interface RecoveredCatalog {
  /**
   * `trailer`: the `/Root` of a readable trailer. `scan`: the first catalogue the scan found, as no trailer names a usable one.
   * `pages`: the first page tree the scan found, as the file has no catalogue either.
   */
  source: 'trailer' | 'scan' | 'pages';
  /** The trailer whose `/Root` was used. `stream` is a cross-reference stream dictionary. */
  trailer?: { offset: number; kind: 'trailer' | 'stream' };
  /** Set when the file has more trailers than recovery checks, so the earliest ones were not read. */
  limited?: true;
  /** Readable trailers after the one used, or all of them, whose `/Root` names no usable catalogue. The last one in the file is described. */
  rejected?: { count: number; offset: number; kind: 'trailer' | 'stream'; root: string; reason: 'missing' | 'not-catalog' };
  /**
   * Set when the catalogue or its page tree comes from an encrypted object stream, which PDFium's rebuild reads before it
   * decrypts the file. `unusable`: PDFium then has no usable catalogue and doesn't open the file. `other`: it reads another copy.
   */
  encryptedRoot?: 'unusable' | 'other';
}
/**
 * The trailer the parser builds for a file recovered by scanning. Its `/Size` is computed and its `/Root` follows
 * `RecoveredCatalog`. The other keys are copied from trailers in the file.
 */
export interface RecoveredTrailer {
  /** Each copied key, in the order `/Encrypt`, `/ID`, `/Info`, with the trailer it came from. `stream` is a cross-reference stream dictionary. */
  keys: { key: 'Encrypt' | 'ID' | 'Info'; offset: number; kind: 'trailer' | 'stream' }[];
}
export interface XRefConflicts {
  /** Ids of the objects used, up to the warning limit. */
  ids: string[];
  /** All conflicts, listed or not. */
  count: number;
  /** Conflicts where the table offset can't hold an object, so the stream entry is used. */
  streamCount: number;
  /** Conflicts whose main entries came from a cross-reference stream carrying `/XRefStm`, not from an xref table. */
  streamSectionCount: number;
  /**
   * Unset when PDFium uses the same entries as the inspector. Otherwise the conflicts where it uses another entry, or
   * `rebuilt` when it rebuilds the cross-references, or `unknown` when the check couldn't tell, or
   * `unopened` when PDFium can't open the file. `alike` is
   * set when each of those other entries leads to the same object as the inspector's.
   */
  pdfium?: 'rebuilt' | 'unknown' | 'unopened' | { ids: string[]; count: number; alike?: true };
}
export interface StreamResult {
  objectId: string;
  mode: 'raw' | 'decoded';
  bytes: Uint8Array;
  text: string;
  truncated: boolean;
  encoding?: 'jpeg';
  byteLength?: number;
  error?: string;
  /**
   * A problem found while decoding that left the decoded bytes usable, such as a cut-off last predictor row. A download, image or size
   * read has one only for such a row, because it fails when data was lost.
   */
  warning?: string;
  /** True when the decoded bytes come from encrypted or Flate data that is cut off or damaged. */
  incomplete?: true;
  /** True when a check used data that was already decoded, so it took no work. */
  alreadyDecoded?: true;
}
export type ParserRequest =
  | {
      requestId: number;
      type: 'open';
      password?: string;
      bytes: Uint8Array;
      filename: string;
    }
  | { requestId: number; type: 'open-next' }
  | {
      requestId: number;
      type: 'stream';
      objectId: string;
      mode: 'raw' | 'decoded';
      purpose?: 'preview' | 'download' | 'image' | 'size' | 'check';
    }
  | { requestId: number; type: 'draws'; objectIds: string[] };
export type ParserResponse =
  | {
      requestId: number;
      type: 'opened-batch';
      items: DocumentTransferItem[];
      done: boolean;
    }
  | { requestId: number; type: 'stream'; result: StreamResult }
  | { requestId: number; type: 'draws'; result: ContentDraws }
  | { requestId: number; type: 'error'; error: string };

/** Reads a stream's decoded bytes for a download, or only its decoded size. `signal` cancels a size read that has not started. */
export type ExtractStream = (id: string, purpose?: 'download' | 'size', signal?: AbortSignal) => Promise<StreamResult>;
