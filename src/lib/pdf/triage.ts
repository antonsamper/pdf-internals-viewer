import type { ActionKind } from './action-kinds';
import type { PdfActionReport } from './document-actions';
import type { ByteRange, PdfDocumentInfo, PdfObjectRecord, PdfValue, TrailingData } from './types';

import { ACTION_KINDS, actionsOfKind } from './action-kinds';
import { resolveValue } from './content-stream';
import { property } from './navigation';

/** What a triage count links to. */
export type TriageTarget =
  | { type: 'actions'; kind: ActionKind }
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

/** Objects listed for a row that links to objects. The count still covers every one. */
export const MAX_TRIAGE_IDS = 5;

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

const ACTION_ROWS: [ActionKind, string][] = [
  ['opening', '/OpenAction and document-level scripts'],
  ['additional', '/AA entries'],
  ['scripts', '/JavaScript actions and other /JS scripts'],
  ['launch', '/Launch'],
  ['form-data', '/SubmitForm and /ImportData'],
  ['web-links', '/URI actions'],
  ['other-files', '/GoToR and /GoToE'],
];

const actionRows = (report: PdfActionReport): TriageRow[] => {
  return ACTION_ROWS.map(([kind, detail]) => {
    const count = actionsOfKind(report.actions, kind).length;

    return {
      count,
      detail,
      key: kind,
      label: ACTION_KINDS[kind].label,
      ...(report.partial ? { minimum: true as const } : {}),
      ...(count ? { target: { kind, type: 'actions' as const } } : {}),
    };
  });
};

const attachmentRow = (count: number, mayMiss: boolean): TriageRow => {
  return {
    count,
    detail: 'Objects with files in /EF, and other /EmbeddedFile streams',
    key: 'attachments',
    label: 'Attachments',
    ...(mayMiss ? { minimum: true as const } : {}),
    ...(count ? { target: { type: 'attachments' as const } } : {}),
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
  attachments,
  attachmentsPartial,
  document,
  objects,
}: {
  actions: PdfActionReport;
  /** How many attachment cards Resources has. */
  attachments: number;
  attachmentsPartial: boolean;
  document: PdfDocumentInfo;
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
    attachmentRow(attachments, attachmentsPartial),
    xfaRow(document, objects),
    objectRow('object-streams', 'Object streams', '/Type /ObjStm', objectStreams),
    trailing,
  ];
};
