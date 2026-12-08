import type { XRefConflict, XRefEntry } from 'pdf-internals-viewer/inspection';

import type { XRefConflicts } from './types';

import { MAX_XREF_CONFLICT_WARNINGS } from './limits.ts';

const entryText = (entry: XRefEntry) => {
  if (entry.type === 'compressed') {
    return `index ${entry.indexInStream} of object stream ${entry.streamObjNum}`;
  }

  if (entry.type === 'free') {
    return 'a free entry';
  }

  return `offset ${entry.offset}${entry.generation ? `, generation ${entry.generation}` : ''}`;
};

/** The table entry is in use whenever the parser records a conflict, so it always names the object that was used. */
const conflictId = ({ objectNumber, table }: XRefConflict) => {
  return `${objectNumber} ${table.type === 'uncompressed' ? table.generation : 0}`;
};

const conflictWarning = (conflict: XRefConflict) => {
  return (
    `Object ${conflictId(conflict)}: the xref table and the /XRefStm cross-reference stream give different objects for this number. ` +
    `The table points to ${entryText(conflict.table)} and the stream to ${entryText(conflict.stream)}. ` +
    'The table entry is used, as PDFium does. A reader that uses the stream entry may show a different object.'
  );
};

/** Document warnings for xref table and `/XRefStm` entries that disagree, and the summary the Actions report reads. */
export const xrefConflictReport = function xrefConflictReport(conflicts: XRefConflict[]): {
  warnings: string[];
  summary?: XRefConflicts;
} {
  if (!conflicts.length) {
    return { warnings: [] };
  }

  const listed = conflicts.slice(0, MAX_XREF_CONFLICT_WARNINGS);
  const warnings = listed.map(conflictWarning);
  const unlisted = conflicts.length - listed.length;

  if (unlisted) {
    warnings.push(
      `Cross-reference conflicts not listed: ${unlisted.toLocaleString('en-US')} more object numbers have different objects ` +
        'in the xref table and the /XRefStm cross-reference stream. The table entries are used.'
    );
  }

  return { summary: { count: conflicts.length, ids: listed.map(conflictId) }, warnings };
};
