import type { ActionKind } from './action-kinds';
import type { PdfActionReport } from './document-actions';
import type { SignatureKind } from './signatures';
import type { ByteRange, PdfDocumentInfo, PdfObjectRecord, PdfValue, TrailingData } from './types';

import { fileSize } from '../file-size';
import { ACTION_KINDS, actionsOfKind } from './action-kinds';
import { resolveValue } from './content-stream';
import { property } from './navigation';
import { plural } from './plural';
import { pdfSignatures } from './signatures';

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
  /** Set when the value is shown as well as links to the objects. One object is linked from the value itself. */
  counted?: true;
  /** Shown in place of the count, such as "Locked". */
  value?: string;
  target?: TriageTarget;
}

type Objects = Map<string, PdfObjectRecord>;

export const AFTER_SIGNATURE = 'after-signature';
export const CANNOT_TELL = 'Can’t tell';

/** Objects listed for a row that links to objects. The count still covers every one. */
export const MAX_TRIAGE_IDS = 5;
export const MAX_SIGNATURE_IDS = 50;

const objectRow = (key: string, label: string, detail: string, ids: string[], limit = MAX_TRIAGE_IDS): TriageRow => {
  return {
    count: ids.length,
    detail,
    key,
    label,
    ...(ids.length ? { target: { ids: ids.slice(0, limit), type: 'objects' as const } } : {}),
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

/** The kinds after the first have a row only when the file has one. The last two say nothing about what was signed. */
const SIGNATURE_ROWS: [SignatureKind, string, string][] = [
  ['approval', 'Signatures', 'Signed form fields. Empty ones aren’t counted'],
  ['certification', 'Certification signatures', 'They say which later changes are allowed'],
  ['timestamp', 'Document timestamps', 'From a time service. They don’t say who signed'],
  ['usage-rights', 'Usage rights signatures', 'They turn on features in Adobe Reader, and aren’t anyone’s signature on the document'],
  ['unused', 'Signatures not in use', 'The app found no field in the form that leads to them'],
];

const signatureRows = (bytes: Uint8Array, document: PdfDocumentInfo, objects: Objects): TriageRow[] => {
  const signatures = pdfSignatures(bytes, objects, document.catalogId);
  const ofKind = (wanted: SignatureKind) => {
    return signatures.filter(({ kind }) => {
      return kind === wanted;
    });
  };

  const signed = [...ofKind('approval'), ...ofKind('certification')];
  const counts = SIGNATURE_ROWS.map(([kind, label, detail]): TriageRow => {
    const ids = ofKind(kind).map(({ id }) => {
      return id;
    });

    return { ...objectRow(kind, label, detail, ids, MAX_SIGNATURE_IDS), counted: true };
  }).filter(({ count, key }) => {
    return count || (key === 'approval' && !signed.length);
  });

  // A timestamp covers whatever came before it, a change after the signature included, so it only counts where nobody signed.
  const [name, deciding] = signed.length ? ['signature', signed] : ['timestamp', ofKind('timestamp')];

  if (!deciding.length) {
    return counts;
  }

  const row = { key: AFTER_SIGNATURE, label: `After the last ${name}` };
  const unknown = deciding.find(({ covered }) => {
    return typeof covered === 'string';
  });

  // One that can't be told may be the first or the last.
  if (unknown) {
    const target: TriageTarget = { ids: [unknown.id], type: 'objects' };

    return [...counts, { ...row, counted: true, detail: String(unknown.covered), target, value: CANNOT_TELL }];
  }

  const ends = Float64Array.from(deciding, ({ covered }) => {
    return Number(covered);
  }).sort();
  const [first] = ends;
  const last = ends[ends.length - 1];
  const count = bytes.length - last;
  const left = `. The first ${name} doesn’t cover the last ${fileSize(bytes.length - first)} of the file, which is everything after it, later ${name}s included`;
  const earlier = first < last ? left : '';
  const { eof = bytes.length, range } = document.trailingData ?? {};

  // Only white space follows the last %%EOF, and the covered part has that %%EOF in it.
  if (!range && eof < last) {
    const space = count ? ` and ${plural(count, 'byte')} of white space at the end` : '';
    const detail = `The last ${name} covers the whole file, except the ${name} itself${space}${earlier}`;

    return [...counts, { ...row, detail, value: 'Nothing' }];
  }

  const detail = `At the end of the file, outside the part that ${name} covers${earlier}`;
  const target: TriageTarget = { range: { end: bytes.length, start: last }, type: 'range' };

  return [...counts, { ...row, bytes: true, count, detail, target }];
};

/**
 * Counts, in the style of pdfid, of the features to check in a file you don't trust. They describe structure and give no verdict.
 * Action counts cover the sources the Actions panel reads, so an action object nothing points to isn't counted.
 */
export const triageSummary = function triageSummary({
  actions,
  attachments,
  attachmentsPartial,
  bytes,
  document,
  objects,
}: {
  actions: PdfActionReport;
  /** How many attachment cards Resources has. */
  attachments: number;
  attachmentsPartial: boolean;
  bytes: Uint8Array;
  document: PdfDocumentInfo;
  objects: Objects;
}): TriageRow[] {
  const trailing = trailingRow(document.trailingData);

  // The trailing bytes are read from the file itself, so they're counted even while the structure is locked.
  if (document.locked) {
    return [
      { detail: 'Actions, embedded files, signatures, XFA and object streams', key: 'locked', label: 'Structure counts', value: 'Locked' },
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
    ...signatureRows(bytes, document, objects),
    ...actionRows(actions),
    attachmentRow(attachments, attachmentsPartial),
    xfaRow(document, objects),
    objectRow('object-streams', 'Object streams', '/Type /ObjStm', objectStreams),
    trailing,
  ];
};
