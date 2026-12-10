import type { RebuildEntry, XRefConflict, XRefEntry } from 'pdf-internals-viewer/inspection';

import type { XRefConflicts } from './types';

import { MAX_XREF_CONFLICT_WARNINGS } from './limits.ts';

/** Where an entry points, such as "offset 120" or "index 0 of object stream 4". */
export const entryText = (entry: XRefEntry | RebuildEntry) => {
  if (entry.type === 'compressed') {
    return `index ${entry.indexInStream} of object stream ${entry.streamObjNum}`;
  }

  if (entry.type === 'free') {
    return 'a free entry';
  }

  return `offset ${entry.offset}${entry.generation ? `, generation ${entry.generation}` : ''}`;
};

const entryGeneration = (entry: XRefEntry) => {
  return entry.type === 'compressed' ? 0 : entry.generation;
};

const conflictId = ({ objectNumber, stream, table, used }: XRefConflict) => {
  return `${objectNumber} ${entryGeneration(used === 'table' ? table : stream)}`;
};

/** Names for the section's main entries and its /XRefStm stream. A cross-reference stream can carry /XRefStm too. */
const sources = (section: XRefConflict['section']) => {
  return section === 'table'
    ? { main: 'the xref table', other: 'the stream', short: 'table' }
    : { main: 'the main cross-reference stream', other: 'the /XRefStm stream', short: 'main stream' };
};

const usedText = ({ section, used }: XRefConflict) => {
  const { other, short } = sources(section);

  if (used === 'table') {
    return `The ${short} entry is used, as PDFium does. A reader that uses ${other} entry may show a different object.`;
  }

  return (
    `No object can start at the ${short} offset, so ${other} entry is used. ` +
    'PDFium rebuilds the cross-references for such a file instead, and may show a different object.'
  );
};

const conflictWarning = (conflict: XRefConflict) => {
  const { main, other, short } = sources(conflict.section);

  return (
    `Object ${conflictId(conflict)}: ${main} and the /XRefStm cross-reference stream give different objects for this number. ` +
    `The ${short} points to ${entryText(conflict.table)} and ${other} to ${entryText(conflict.stream)}. ${usedText(conflict)}`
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
        'in the main cross-reference entries and the /XRefStm cross-reference stream. The main entries are used unless no object can start at their offset.'
    );
  }

  const count = (matches: (conflict: XRefConflict) => boolean) => {
    return conflicts.filter(matches).length;
  };

  const summary = {
    count: conflicts.length,
    ids: listed.map(conflictId),
    streamCount: count((conflict) => {
      return conflict.used === 'stream';
    }),
    streamSectionCount: count((conflict) => {
      return conflict.section === 'stream';
    }),
  };

  return { summary, warnings };
};
