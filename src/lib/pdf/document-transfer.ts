import type { PdfAction, PdfActionReport } from './document-actions';
import type { EmbeddedDownload } from './downloads';
import type { ResourceEntry } from './resource-catalog';
import type { PdfDocumentInfo, PdfObjectRecord, PdfValue } from './types';

import { documentActions } from './document-actions';
import { attachmentScan } from './downloads';
import { resourceCatalog } from './resource-catalog';
const NO_ACTIONS: PdfActionReport = { actions: [], notes: [], total: 0 };
const documentItems = function* documentItems(document: PdfDocumentInfo): Generator<DocumentTransferItem> {
  const { objects, ...header } = document;

  delete header.indexes;
  const objectMap = new Map(
    objects.map((object) => {
      return [object.id, object];
    })
  );

  yield { document: header, type: 'document' };
  for (const object of objects) {
    yield { object, type: 'object' };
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
  const { actions, notes, partial, total } = document.locked ? NO_ACTIONS : documentActions(document, objectMap);

  for (const action of actions) {
    yield { action, type: 'action' };
  }

  yield { notes, ...(partial ? { partial } : {}), total, type: 'action-summary' };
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
}
export type DocumentTransferItem =
  | {
      type: 'document';
      document: Omit<PdfDocumentInfo, 'objects' | 'indexes'>;
    }
  | {
      type: 'object';
      object: PdfObjectRecord;
    }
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
      type: 'action-summary';
      notes: string[];
      partial?: true;
      total: number;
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
const tooLargeToTransfer = (object: PdfObjectRecord): PdfObjectRecord => {
  const text = 'Properties are too large to transfer from the parser.';

  return {
    ...object,
    value: { text, type: 'raw', value: text },
    warnings: [...object.warnings, `${text} This passes an inspection limit; Source still shows the object.`],
  };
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

/** Pull protocol: only one bounded batch is in flight. Each acknowledgement
 * creates a new browser task, giving rendering and cancellation a chance to run.
 * Keep structured cloning so numbers and optional fields retain their exact values.
 */
export class DocumentTransfer {
  private items: Generator<DocumentTransferItem>;
  private queued: DocumentTransferItem | undefined;
  private queuedLength = 0;
  constructor(document: PdfDocumentInfo) {
    this.items = documentItems(document);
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

        this.queued = item.value;
        // Measured once: an item that doesn't fit this batch waits for the next one.
        this.queuedLength = transferLength(this.queued);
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
  // Only scalar leaves are shared. Dictionary/array ownership and reference paths
  // stay independent, and the pool itself is released before publishing the graph.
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
  private header: Omit<PdfDocumentInfo, 'objects' | 'indexes'> | undefined;
  private objects: PdfObjectRecord[] = [];
  private indexes: InspectionIndexes = {
    actions: { actions: [], notes: [], total: 0 },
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
          item.object.value = this.share(item.object.value);
          this.objects.push(item.object);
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
        case 'action-summary':
          this.indexes.actions.notes = item.notes;
          this.indexes.actions.total = item.total;

          if (item.partial) {
            this.indexes.actions.partial = true;
          }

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
