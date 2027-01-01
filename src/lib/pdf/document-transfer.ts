import type { PdfAction, PdfActionReport, PdfBookmark } from './document-actions';
import type { EmbeddedDownload } from './downloads';
import type { ResourceEntry } from './resource-catalog';
import type { PdfDocumentInfo, PdfObjectRecord, PdfValue } from './types';

import { documentActions } from './document-actions';
import { attachmentScan } from './downloads';
import { resourceCatalog } from './resource-catalog';
import { TextPlaces } from './text-places';
const NO_ACTIONS: PdfActionReport = { actions: [], bookmarks: [], notes: [], total: 0 };

/** Record fields that objects with one offset share. */
const SHARED_FIELDS = ['kind', 'label', 'references', 'referencedBy', 'source', 'stream', 'value'] as const;

type SharedField = (typeof SHARED_FIELDS)[number];

/** A record without the fields an earlier one already sent, with the place of that record for each. */
interface TransferObject {
  /** A number in place of a warning counts the long warnings sent before the one it repeats. */
  object: Omit<PdfObjectRecord, SharedField | 'warnings'> & Partial<Pick<PdfObjectRecord, SharedField>> & { warnings: (number | string)[] };
  same?: Partial<Record<SharedField, number>>;
}

const documentItems = function* documentItems(document: PdfDocumentInfo, shared: SharedFields): Generator<DocumentTransferItem> {
  const { objects, ...header } = document;

  delete header.indexes;
  const objectMap = new Map(
    objects.map((object) => {
      return [object.id, object];
    })
  );

  yield { document: header, type: 'document' };
  for (const object of objects) {
    yield { type: 'object', ...shared.shorten(object) };
  }

  // Built after the objects are sent, so a slow scan runs under a later batch request's timeout, not the parse's.
  const { downloads, gaps, truncated } = attachmentScan(objectMap);
  const resources = resourceCatalog(objectMap, downloads);

  for (const entry of downloads) {
    yield { entry, type: 'download' };
  }

  yield { gaps, truncated, type: 'attachment-gaps' };

  for (const { object, ...entry } of resources) {
    yield { entry: { ...entry, objectId: object.id }, type: 'resource' };
  }

  // Built last, so on a large document the walk runs under a later batch request's timeout, not the parse's.
  // A locked document lists no actions. Unlocking opens it again, which builds them.
  const { actions, bookmarks, ...summary } = document.locked ? NO_ACTIONS : documentActions(document, objectMap);

  for (const action of actions) {
    yield { action, type: 'action' };
  }

  for (const bookmark of bookmarks) {
    yield { bookmark, type: 'bookmark' };
  }

  yield { summary, type: 'action-summary' };
};

export interface InspectionIndexes {
  downloads: [string, EmbeddedDownload[]][];
  /** Objects where attachments may be missing. See `AttachmentScan`. */
  attachmentGaps: string[];
  /** The download index stopped at its row limit. See `AttachmentScan`. */
  downloadsTruncated: boolean;
  resources: (Omit<ResourceEntry, 'object'> & {
    objectId: string;
  })[];
  actions: PdfActionReport;
  /** For each object with a long warning, which of the document's long texts each of its warnings is. Issues reads each text once. */
  longWarnings?: Map<string, (number | undefined)[]>;
}
export type DocumentTransferItem =
  | {
      type: 'document';
      document: Omit<PdfDocumentInfo, 'objects' | 'indexes'>;
    }
  | ({ type: 'object' } & TransferObject)
  | {
      type: 'download';
      entry: InspectionIndexes['downloads'][number];
    }
  | {
      type: 'attachment-gaps';
      gaps: string[];
      truncated: boolean;
    }
  | {
      type: 'resource';
      entry: InspectionIndexes['resources'][number];
    }
  | {
      type: 'action';
      action: PdfAction;
    }
  | {
      type: 'bookmark';
      bookmark: PdfBookmark;
    }
  | {
      type: 'action-summary';
      summary: Omit<PdfActionReport, 'actions' | 'bookmarks'>;
    };
/** Keep each response small; a single oversized record is sent on its own.
 * Source/value/provenance are preserved exactly, including strings and unknown keys.
 */
export const TRANSFER_BATCH_CHARACTERS = 128 * 1024;
const TRANSFER_BATCH_ITEMS = 128;
const MAX_SHARED_SCALARS = 100000;
/** Strings that decode alike can still differ in bytes, and a name-tree key compares bytes. */
const sameBytes = (existing: PdfValue, value: PdfValue) => {
  return value.type !== 'string' || (existing.type === 'string' && existing.bytes === value.bytes);
};

const sameScalar = function sameScalar(existing: PdfValue, value: PdfValue): boolean {
  return (
    existing.type === value.type &&
    (value.type === 'null' ||
      ('ref' in value && 'ref' in existing && value.ref === existing.ref) ||
      ('value' in value && 'value' in existing && Object.is(value.value, existing.value))) &&
    sameBytes(existing, value)
  );
};

// Value limits keep records small, but a dictionary can still hold millions of keys.
// Without this, one such record would stop the whole document from opening.
const TOO_LARGE = 'Properties are too large to transfer from the parser.';

const warnTooLarge = (object: TransferObject['object']) => {
  return { ...object, warnings: [...object.warnings, `${TOO_LARGE} This passes an inspection limit; Source still shows the object.`] };
};

const tooLargeToTransfer = (object: TransferObject['object']): TransferObject['object'] => {
  return { ...warnTooLarge(object), value: { text: TOO_LARGE, type: 'raw', value: TOO_LARGE } };
};

// The trailer can also hold a value too large to serialise, such as a name of millions of characters.
const trailerTooLarge = (document: Extract<DocumentTransferItem, { type: 'document' }>['document']) => {
  const text = 'The trailer is too large to transfer from the parser.';

  return {
    ...document,
    trailer: { text, type: 'raw' as const, value: text },
    warnings: [...document.warnings, `${text} This passes an inspection limit; Original bytes still show it.`],
  };
};

/** The serialised length of a transfer item. An object or trailer too large to serialise loses its properties, with a warning. */
const transferLength = (item: DocumentTransferItem): number => {
  try {
    return JSON.stringify(item).length;
  } catch (error) {
    // Chrome and Safari throw a RangeError past the string limit, Firefox an InternalError.
    if (item.type === 'object') {
      item.object = tooLargeToTransfer(item.object);
    } else if (item.type === 'document') {
      item.document = trailerTooLarge(item.document);
    } else {
      throw error;
    }

    return JSON.stringify(item).length;
  }
};

/** Characters below which a field is sent again, as a small field costs less to send than to find. */
const MIN_SHARED_CHARACTERS = 1024;

const characters = (content: NonNullable<PdfObjectRecord[SharedField]>) => {
  if (typeof content === 'string') {
    return content.length;
  }

  // An object id has at least three characters.
  if (Array.isArray(content)) {
    return content.length * 3;
  }

  // Adding up the filters of a stream would cost as much as sending them.
  if ('filters' in content) {
    return Infinity;
  }

  // The text of a nested value says little about its size, as the display limits cut it short.
  return ['array', 'dictionary', 'stream'].includes(content.type) ? Infinity : content.text.length;
};

/**
 * Leaves out of each record what an earlier one already sent. Cloning keeps sharing only inside one batch, so without this every
 * object number with the same offset would send its own copy.
 */
class SharedFields {
  /** The place of the record that sent each value, list or set of stream details. */
  private sent = new Map<PdfObjectRecord[SharedField], number>();
  /** The same for the texts of each field, by the value of the records that have them. Records that share a text share the value. */
  private sentTexts = new Map<PdfValue, Partial<Record<SharedField | 'warnings', TextPlaces>>>();
  private longWarnings = 0;
  /** Places of records whose value was too large to send. */
  private tooLarge = new Set<number>();
  private count = 0;
  shorten(record: PdfObjectRecord): TransferObject {
    const same = Object.fromEntries(
      SHARED_FIELDS.flatMap((field) => {
        const from = this.placeOf(record, field);

        return from === undefined ? [] : [[field, from]];
      })
    ) as Partial<Record<SharedField, number>>;
    const unsent = Object.fromEntries(
      Object.keys(same).map((field) => {
        return [field, undefined];
      })
    );

    this.count++;

    const object = { ...record, ...unsent, warnings: this.shortenWarnings(record) };

    if (!Object.keys(same).length) {
      return { object };
    }

    return { object: same.value !== undefined && this.tooLarge.has(same.value) ? warnTooLarge(object) : object, same };
  }
  private textsOf(value: PdfValue, field: SharedField | 'warnings') {
    const fields = this.sentTexts.get(value) ?? {};
    const texts = (fields[field] ??= new TextPlaces());

    this.sentTexts.set(value, fields);

    return texts;
  }
  private placeOf(record: PdfObjectRecord, field: SharedField) {
    const content = record[field];

    if (content === undefined || characters(content) < MIN_SHARED_CHARACTERS) {
      return undefined;
    }

    if (typeof content === 'string') {
      return this.textsOf(record.value, field).find(content, this.count);
    }

    const place = this.sent.get(content);

    if (place === undefined) {
      this.sent.set(content, this.count);
    }

    return place;
  }
  /** A warning can quote a word as long as the file. */
  private shortenWarnings({ value, warnings }: PdfObjectRecord) {
    return warnings.map((warning) => {
      if (warning.length < MIN_SHARED_CHARACTERS) {
        return warning;
      }

      const place = this.textsOf(value, 'warnings').find(warning, this.longWarnings);

      if (place === undefined) {
        this.longWarnings++;
      }

      return place ?? warning;
    });
  }
  /** Notes that the last record's value was too large to send, so the records that share it say so too. */
  lastTooLarge() {
    this.tooLarge.add(this.count - 1);
  }
}

/** Pull protocol: only one bounded batch is in flight. Each acknowledgement
 * creates a new browser task, giving rendering and cancellation a chance to run.
 * Keep structured cloning so numbers and optional fields retain their exact values.
 */
export class DocumentTransfer {
  private items: Generator<DocumentTransferItem>;
  private queued: DocumentTransferItem | undefined;
  private queuedLength = 0;
  private shared = new SharedFields();
  constructor(document: PdfDocumentInfo) {
    this.items = documentItems(document, this.shared);
  }
  /** Measured once: an item that doesn't fit this batch waits for the next one. */
  private measured(item: DocumentTransferItem) {
    const value = item.type === 'object' ? item.object.value : undefined;

    this.queuedLength = transferLength(item);

    if (item.type === 'object' && item.object.value !== value) {
      this.shared.lastTooLarge();
    }

    return item;
  }
  next(): {
    items: DocumentTransferItem[];
    done: boolean;
  } {
    const batch: DocumentTransferItem[] = [];
    let characters = 2;
    let done = false;

    while (batch.length < TRANSFER_BATCH_ITEMS) {
      if (this.queued === undefined) {
        const item = this.items.next();

        if (item.done) {
          done = true;
          break;
        }

        this.queued = this.measured(item.value);
      }

      const length = this.queuedLength;

      if (batch.length && characters + length + 1 > TRANSFER_BATCH_CHARACTERS) {
        break;
      }

      batch.push(this.queued);
      characters += length + 1;
      this.queued = undefined;
    }

    return { done, items: batch };
  }
}
/** Build once, before publishing the document to React. No partial graph escapes. */
export class DocumentReceiver {
  // Only scalar leaves are pooled. Dictionaries and arrays stay independent, except between records the sender says are the
  // same, and the pool itself is released before publishing the graph.
  private values = new Map<string, PdfValue>();
  private share(value: PdfValue): PdfValue {
    if (value.type === 'array') {
      for (let i = 0; i < value.items.length; i++) {
        value.items[i] = this.share(value.items[i]);
      }
    } else if (value.type === 'dictionary' || value.type === 'stream') {
      for (const entry of value.entries) {
        entry.value = this.share(entry.value);
      }
    } else {
      return this.shareScalar(value);
    }

    return value;
  }
  private shareScalar(value: PdfValue): PdfValue {
    // Preserve any future/extended fields rather than silently merging them.
    if (Object.keys(value).length !== (value.type === 'null' ? 2 : value.type === 'string' && value.bytes !== undefined ? 4 : 3)) {
      return value;
    }

    const existing = this.values.get(value.text);

    if (existing && sameScalar(existing, value)) {
      return existing;
    }

    // The displayed text is the lookup key, but never the equality test: long
    // strings may have the same truncated display and different full values.
    if (!existing && this.values.size < MAX_SHARED_SCALARS) {
      this.values.set(value.text, Object.freeze(value));
    }

    return value;
  }
  /** Fills in the fields an earlier record already sent. */
  private complete({ object, same = {} }: TransferObject): PdfObjectRecord {
    const field = <F extends SharedField>(name: F) => {
      const from = same[name];

      return (from === undefined ? object : this.objects[from])[name] as PdfObjectRecord[F];
    };

    const stream = field('stream');
    const value = field('value');

    return {
      ...object,
      kind: field('kind'),
      label: field('label'),
      referencedBy: field('referencedBy'),
      references: field('references'),
      source: field('source'),
      ...(stream && { stream }),
      value: same.value === undefined ? this.share(value) : value,
      warnings: this.completeWarnings(object),
    };
  }
  private longWarnings: string[] = [];
  private completeWarnings({ id, warnings }: TransferObject['object']) {
    const longTexts = warnings.map((warning) => {
      if (typeof warning === 'number') {
        return warning;
      }

      return warning.length < MIN_SHARED_CHARACTERS ? undefined : this.longWarnings.push(warning) - 1;
    });

    if (
      longTexts.some((place) => {
        return place !== undefined;
      })
    ) {
      this.indexes.longWarnings ??= new Map();
      this.indexes.longWarnings.set(id, longTexts);
    }

    return warnings.map((warning) => {
      return typeof warning === 'number' ? this.longWarnings[warning] : warning;
    });
  }
  private header: Omit<PdfDocumentInfo, 'objects' | 'indexes'> | undefined;
  private objects: PdfObjectRecord[] = [];
  private indexes: InspectionIndexes = {
    actions: { actions: [], bookmarks: [], notes: [], total: 0 },
    attachmentGaps: [],
    downloads: [],
    downloadsTruncated: false,
    resources: [],
  };
  accept(items: DocumentTransferItem[]): void {
    for (const item of items) {
      switch (item.type) {
        case 'document':
          this.header = item.document;
          this.header.trailer = this.share(this.header.trailer);
          break;
        case 'object':
          this.objects.push(this.complete(item));
          break;
        case 'download':
          this.indexes.downloads.push(item.entry);
          break;
        case 'attachment-gaps':
          this.indexes.attachmentGaps = item.gaps;
          this.indexes.downloadsTruncated = item.truncated;
          break;
        case 'resource':
          this.indexes.resources.push(item.entry);
          break;
        case 'action':
          this.indexes.actions.actions.push(item.action);
          break;
        case 'bookmark':
          this.indexes.actions.bookmarks.push(item.bookmark);
          break;
        case 'action-summary':
          Object.assign(this.indexes.actions, item.summary);
          break;
      }
    }
  }
  finish(): PdfDocumentInfo {
    if (!this.header) {
      throw new Error('The document transfer did not include its summary.');
    }

    this.values.clear();

    return { ...this.header, indexes: this.indexes, objects: this.objects };
  }
}
