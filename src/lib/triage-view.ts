import type { TriageRow } from '@/lib/pdf/triage';
import type { PdfDocumentInfo, PdfObjectRecord } from '@/lib/pdf/types';

import { fileSize } from '@/lib/file-size';
import { diagnosticIssue } from '@/lib/pdf/issues';
import { AFTER_SIGNATURE, CANNOT_TELL } from '@/lib/pdf/triage';

const UNCLASSIFIED = diagnosticIssue('').title;

/** The object a document warning is about, at the start of the warning. */
const WARNED_OBJECT = /^Object (\d+ \d+)(?::| )/;

/**
 * Warnings that mean an object may be missing although the one with the warning is in the index: a stream of entries or objects is cut
 * off, an entry leads to another object, or a stream is read as a plain dictionary. Most other object warnings hide nothing.
 */
const HIDES_OBJECT =
  /^(?:Cut-off rows? |Cross-reference target has a different object identity|Object stream index does not match xref|Damaged stream keyword: )/;

/** What the parser puts right by itself: it finds the header after other bytes, and the real end of a stream. */
const REPAIRED = /^(?:PDF header found at offset \d+ |Object parse warning at offset \d+: Stream \/Length \S+ does not point at endstream)/;

const losesObjects = (warning: string, objects: Map<string, PdfObjectRecord>) => {
  const id = WARNED_OBJECT.exec(warning)?.[1];

  if (id) {
    return !objects.has(id);
  }

  if (REPAIRED.test(warning)) {
    return false;
  }

  if (HIDES_OBJECT.test(warning) || warning.startsWith('Page tree:')) {
    return true;
  }

  const { severity, title } = diagnosticIssue(warning);

  // A warning the inspector has no words for may be about a part of the file it couldn't read.
  return severity === 'error' || severity === 'limitation' || title === UNCLASSIFIED;
};

/**
 * Whether the objects in the index may not be all the file has. Recovery finds objects by scanning, and an object that can't be
 * read isn't in the index at all, so a count of zero says nothing about what it held.
 */
export const mayMissObjects = (document: PdfDocumentInfo, objects: Map<string, PdfObjectRecord>): boolean => {
  return (
    document.recovered ||
    document.cutOff !== undefined ||
    document.warnings.some((warning) => {
      return losesObjects(warning, objects);
    }) ||
    document.objects.some((object) => {
      return object.warnings.some((warning) => {
        return HIDES_OBJECT.test(warning);
      });
    })
  );
};

/** Marks each count read from the object index as a minimum. The bytes after the last `%%EOF` are read from the file itself. */
export const asMinimums = (rows: TriageRow[]): TriageRow[] => {
  return rows.map((row) => {
    if (row.key === AFTER_SIGNATURE && row.count) {
      const { key, label } = row;

      return { detail: 'Part of the file couldn’t be read, so a later one may be missing', key, label, value: CANNOT_TELL };
    }

    return row.count === undefined || row.bytes ? row : { ...row, minimum: true };
  });
};

export const countText = (row: Pick<TriageRow, 'bytes' | 'count' | 'minimum' | 'value'>) => {
  if (row.value !== undefined) {
    return row.value;
  }

  if (row.count === undefined) {
    return '—';
  }

  const count = row.bytes ? fileSize(row.count) : row.count.toLocaleString('en-US');

  if (!row.minimum) {
    return count;
  }

  return row.count === 0 ? 'None found, check incomplete' : `At least ${count}`;
};

const foundNothing = (row: TriageRow) => {
  return row.count === 0 && !row.minimum && row.value === undefined;
};

/** Only a check that ran in full and counted zero found nothing. One that was cut short or couldn't run stays with the results. */
export const splitTriage = (rows: TriageRow[]): { empty: TriageRow[]; shown: TriageRow[] } => {
  return {
    empty: rows.filter(foundNothing),
    shown: rows.filter((row) => {
      return !foundNothing(row);
    }),
  };
};
