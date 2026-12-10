import type { PdfAction, PdfActionReport } from './document-actions';
import type { EmbeddedDownload } from './downloads';
import type { ByteRange, PdfDocumentInfo, PdfObjectRecord, PdfValue, TrailingData } from './types';

import { resolveValue } from './content-stream';
import { flattenActions, RUNS_SCRIPT } from './document-actions';
import { property } from './navigation';

/** What a triage count links to. */
export type TriageTarget =
  | { type: 'actions' }
  | { type: 'attachments' }
  | { type: 'objects'; ids: string[] }
  | { type: 'range'; range: ByteRange };

export interface TriageRow {
  key: string;
  label: string;
  /** The PDF keys or action types the row counts. */
  detail: string;
  /** Unset when the count can't be read, such as for a locked document. */
  count?: number;
  /** Set when part of the source wasn't read, so the real count may be higher. */
  minimum?: true;
  /** Set when the count is a number of bytes. */
  bytes?: true;
  /** Shown in place of the count, such as "Locked". */
  value?: string;
  target?: TriageTarget;
}

type Objects = Map<string, PdfObjectRecord>;

const EOF_MARKER = [0x25, 0x25, 0x45, 0x4f, 0x46];
// PDF whitespace: NUL, tab, line feed, form feed, carriage return and space.
const WHITESPACE = new Set([0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]);

/** Objects listed for a row that links to objects. The count still covers every one. */
export const MAX_TRIAGE_IDS = 5;

const markerAt = (bytes: Uint8Array, offset: number) => {
  return EOF_MARKER.every((byte, index) => {
    return bytes[offset + index] === byte;
  });
};

export const trailingData = function trailingData(bytes: Uint8Array): TrailingData {
  let eof = bytes.length - EOF_MARKER.length;

  while (eof >= 0 && !markerAt(bytes, eof)) {
    eof--;
  }

  if (eof < 0) {
    return {};
  }

  let start = eof + EOF_MARKER.length;

  while (start < bytes.length && WHITESPACE.has(bytes[start])) {
    start++;
  }

  return start < bytes.length ? { eof, range: { end: bytes.length, start } } : { eof };
};

const objectRow = (key: string, label: string, detail: string, ids: string[]): TriageRow => {
  return {
    count: ids.length,
    detail,
    key,
    label,
    ...(ids.length ? { target: { ids: ids.slice(0, MAX_TRIAGE_IDS), type: 'objects' as const } } : {}),
  };
};

const isDictionary = (value: PdfValue | undefined): value is Extract<PdfValue, { type: 'dictionary' | 'stream' }> => {
  return value?.type === 'dictionary' || value?.type === 'stream';
};

/** Links the object that holds `/XFA`: the interactive form when it is indirect, otherwise the catalogue. */
const xfaRow = (document: PdfDocumentInfo, objects: Objects): TriageRow => {
  const row = objectRow('xfa', 'XFA form', '/AcroForm /XFA', []);
  const catalog = document.catalogId ? objects.get(document.catalogId) : undefined;

  if (!catalog || !isDictionary(catalog.value)) {
    return { ...row, minimum: true };
  }

  const form = property(catalog.value, 'AcroForm');

  if (!form) {
    return row;
  }

  const resolved = resolveValue(form, objects);

  // A missing, looping or unparsable /AcroForm may hold /XFA where the inspector can't see it.
  if (!isDictionary(resolved)) {
    return { ...row, minimum: true };
  }

  return property(resolved, 'XFA')
    ? objectRow('xfa', 'XFA form', '/AcroForm /XFA', [form.type === 'reference' ? form.ref : catalog.id])
    : row;
};

const isAdditional = (action: PdfAction) => {
  return action.entry === '/AA' || action.entry.startsWith('/AA ');
};

const actionRows = (report: PdfActionReport): TriageRow[] => {
  const all = flattenActions(report.actions);
  const scripts = all.filter((action) => {
    return action.sensitive === RUNS_SCRIPT;
  }).length;
  const ofType = (...types: string[]) => {
    const wanted = new Set(types);

    return all.filter((action) => {
      return action.type !== undefined && wanted.has(action.type);
    }).length;
  };

  const opening = report.actions.filter((action) => {
    return action.trigger === 'When the document opens' && !action.destination;
  }).length;
  const rows: [string, string, string, number][] = [
    ['opening', 'Run when the document opens', '/OpenAction and document-level scripts', opening],
    ['additional', 'Additional actions', '/AA entries', report.actions.filter(isAdditional).length],
    ['scripts', 'Scripts', '/JavaScript actions and other /JS scripts', scripts],
    ['launch', 'Launch actions', '/Launch', ofType('Launch')],
    ['form-data', 'Form data actions', '/SubmitForm and /ImportData', ofType('SubmitForm', 'ImportData')],
    ['web-links', 'Web links', '/URI actions', ofType('URI')],
    ['other-files', 'Links to other files', '/GoToR and /GoToE', ofType('GoToR', 'GoToE')],
  ];

  return rows.map(([key, label, detail, count]) => {
    return {
      count,
      detail,
      key,
      label,
      ...(report.partial ? { minimum: true as const } : {}),
      ...(count ? { target: { type: 'actions' as const } } : {}),
    };
  });
};

const attachmentRow = (downloads: Map<string, EmbeddedDownload[]>, gaps: string[]): TriageRow => {
  const streams = new Set<string>();

  for (const list of downloads.values()) {
    for (const item of list) {
      if (item.kind === 'attachment') {
        streams.add(item.streamId);
      }
    }
  }

  return {
    count: streams.size,
    detail: 'Streams named by /EF or typed /EmbeddedFile',
    key: 'attachments',
    label: 'Embedded files',
    ...(gaps.length ? { minimum: true as const } : {}),
    ...(streams.size ? { target: { type: 'attachments' as const } } : {}),
  };
};

const trailingRow = (trailing: TrailingData | undefined): TriageRow => {
  const row = { detail: 'Bytes past the last %%EOF, after whitespace', key: 'after-eof', label: 'Data after the end' };

  if (!trailing) {
    return row;
  }

  if (trailing.eof === undefined) {
    return { ...row, value: 'No %%EOF marker' };
  }

  if (!trailing.range) {
    return { ...row, bytes: true, count: 0 };
  }

  const length = trailing.range.end - trailing.range.start;

  return { ...row, bytes: true, count: length, target: { range: trailing.range, type: 'range' } };
};

/**
 * Counts, in the style of pdfid, of the features to check in a file you don't trust. They describe structure and give no verdict.
 * Action counts cover the sources the Actions panel reads, so an action object nothing points to isn't counted.
 */
export const triageSummary = function triageSummary({
  actions,
  attachmentGaps,
  document,
  downloads,
  objects,
}: {
  actions: PdfActionReport;
  attachmentGaps: string[];
  document: PdfDocumentInfo;
  downloads: Map<string, EmbeddedDownload[]>;
  objects: Objects;
}): TriageRow[] {
  const trailing = trailingRow(document.trailingData);

  // The trailing bytes are read from the file itself, so they're counted even while the structure is locked.
  if (document.locked) {
    return [
      { detail: 'Actions, embedded files, XFA and object streams', key: 'locked', label: 'Structure counts', value: 'Locked' },
      trailing,
    ];
  }

  const objectStreams = [...objects.values()]
    .filter((object) => {
      return object.kind === 'ObjStm';
    })
    .map((object) => {
      return object.id;
    });

  return [
    ...actionRows(actions),
    attachmentRow(downloads, attachmentGaps),
    xfaRow(document, objects),
    objectRow('object-streams', 'Object streams', '/Type /ObjStm', objectStreams),
    trailing,
  ];
};
