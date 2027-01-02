import type { ReaderEntries, RebuildEntry, XRefConflict, XRefEntry } from 'pdf-internals-viewer/inspection';

import type { XRefConflicts } from './types';

import { MAX_XREF_CONFLICT_WARNINGS } from './limits.ts';
import { plural } from './plural.ts';

/** The entries PDFium uses: the ones it keeps by its own rules, none when it rebuilds or can't open the file, or why that isn't known. */
export type PdfiumEntryUse =
  | {
      type: 'kept';
      entries: ReaderEntries['entries'];
      /** Whether the entry PDFium keeps for a number leads to the same object as the one the inspector uses. */
      leadsAlike: (objectNumber: number, used: XRefEntry, kept: XRefEntry) => boolean;
    }
  | { type: 'rebuilt' }
  | { type: 'unopened' }
  /** `because` ends a sentence that says the check is incomplete. */
  | { type: 'unknown'; because: string };

/**
 * What PDFium uses for one object number in conflict. `other` is an entry from another section, or none. `alike` says whether
 * PDFium's entry leads to the same object as the inspector's.
 */
type ConflictUse =
  | { type: 'table'; alike: boolean }
  | { type: 'stream'; alike: boolean }
  /** `cut` says that the stream's entry has a value above 32 bits, so PDFium may have read this one from it. */
  | { type: 'other'; entry?: XRefEntry; alike: boolean; cut?: boolean }
  | Exclude<PdfiumEntryUse, { type: 'kept' }>;

/** A value of a cross-reference entry. The parser gives one that a number can't hold exactly as the highest it can. */
export const rowValueText = (value: number) => {
  return value < Number.MAX_SAFE_INTEGER ? String(value) : `${Number.MAX_SAFE_INTEGER} or more`;
};

/** Where an entry points, such as "offset 120" or "index 0 of object stream 4". */
export const entryText = (entry: XRefEntry | RebuildEntry) => {
  if (entry.type === 'compressed') {
    return `index ${rowValueText(entry.indexInStream)} of object stream ${rowValueText(entry.streamObjNum)}`;
  }

  if (entry.type === 'free') {
    return 'a free entry';
  }

  return `offset ${rowValueText(entry.offset)}${entry.generation ? `, generation ${rowValueText(entry.generation)}` : ''}`;
};

const entryGeneration = (entry: XRefEntry) => {
  return entry.type === 'compressed' ? 0 : entry.generation;
};

const conflictId = ({ objectNumber, stream, table, used }: XRefConflict) => {
  return `${objectNumber} ${entryGeneration(used === 'table' ? table : stream)}`;
};

const sameEntry = (a: XRefEntry, b: XRefEntry) => {
  if (a.type === 'compressed' || b.type === 'compressed') {
    return a.type === b.type && entryText(a) === entryText(b);
  }

  return a.type === 'uncompressed' && b.type === 'uncompressed' && a.offset === b.offset && a.generation === b.generation;
};

/** Whether an entry has a value above 32 bits. PDFium reads only the last four bytes of one in a cross-reference stream. */
const isCut = (entry: XRefEntry) => {
  return Object.values(entry).some((value) => {
    return typeof value === 'number' && value > 0xffffffff;
  });
};

const conflictUse = ({ objectNumber, stream, table, used }: XRefConflict, use: PdfiumEntryUse): ConflictUse => {
  if (use.type !== 'kept') {
    return use;
  }

  const kept = use.entries.get(objectNumber);

  if (!kept) {
    return { alike: false, type: 'other' };
  }

  const { entry, from } = kept;
  const inspector = used === 'table' ? table : stream;
  const alike = sameEntry(entry, inspector) || use.leadsAlike(objectNumber, inspector, entry);

  return from ? { alike, type: from } : { alike, cut: isCut(stream), entry, type: 'other' };
};

/** Names for the section's main entries and its /XRefStm stream. A cross-reference stream can carry /XRefStm too. */
const sources = (section: XRefConflict['section']) => {
  return section === 'table'
    ? { main: 'the xref table', other: 'the stream', short: 'table' }
    : { main: 'the main cross-reference stream', other: 'the /XRefStm stream', short: 'main stream' };
};

/**
 * Why PDFium uses the stream's entry, or nothing when the generations in the warning don't show it: PDFium keeps the low 16 bits
 * of a table's generation, so one above 65535 counts as a lower one.
 */
const higherText = ({ stream, table }: XRefConflict) => {
  return entryGeneration(stream) > entryGeneration(table) ? ', because it has a higher generation' : '';
};

/** What PDFium shows through another entry than the inspector's, as the end of a sentence. */
const readText = (alike: boolean) => {
  return alike ? 'and it leads to the same object.' : 'and may show a different object.';
};

/** What PDFium reads through an entry from another section, as a sentence. */
const otherText = ({ alike, cut, entry }: Extract<ConflictUse, { type: 'other' }>) => {
  if (!entry || entry.type === 'free') {
    const kept = entry ? `keeps a free entry with generation ${entry.generation}` : 'has no entry';

    return `PDFium uses neither entry. It ${kept} for this number, so it reads no object.`;
  }

  if (cut) {
    return `PDFium uses neither entry as given here. It keeps ${entryText(entry)} for this number, ${readText(alike)}`;
  }

  return `PDFium uses neither entry. It keeps another one for this number, ${entryText(entry)}, ${readText(alike)}`;
};

/** What PDFium does when it doesn't use one of the two entries, or when that isn't known, as a sentence. */
const neitherText = (use: Exclude<ConflictUse, { type: 'table' } | { type: 'stream' }>) => {
  if (use.type === 'rebuilt') {
    return 'PDFium rebuilds the cross-references by scanning the file instead, and may show a different object.';
  }

  if (use.type === 'unopened') {
    return "PDFium can't open the file, so it shows neither object.";
  }

  return use.type === 'unknown' ? `The check for the entry PDFium uses is incomplete, because ${use.because}.` : otherText(use);
};

/** Which entry the inspector uses and which one PDFium does, when the inspector uses the main one. */
const mainUsedText = (conflict: XRefConflict, use: ConflictUse) => {
  const { other, short } = sources(conflict.section);

  if (use.type === 'table') {
    return `The ${short} entry is used, as PDFium does. A reader that uses ${other} entry may show a different object.`;
  }

  const pdfium = use.type === 'stream' ? `PDFium uses ${other} entry${higherText(conflict)}, ${readText(use.alike)}` : neitherText(use);

  return `The inspector uses the ${short} entry. ${pdfium}`;
};

/** Which entry the inspector uses and which one PDFium does, when no object can start at the main entry's offset. */
const streamUsedText = (conflict: XRefConflict, use: ConflictUse) => {
  const { other, short } = sources(conflict.section);
  const used = `No object can start at the ${short} offset, so ${other} entry is used.`;

  if (use.type === 'table') {
    return `${used} PDFium uses the ${short} entry, so it reads no object for this number.`;
  }

  return `${used} ${use.type === 'stream' ? `PDFium uses it too${higherText(conflict)}.` : neitherText(use)}`;
};

const conflictWarning = (conflict: XRefConflict, use: ConflictUse) => {
  const { main, other, short } = sources(conflict.section);

  return (
    `Object ${conflictId(conflict)}: ${main} and the /XRefStm cross-reference stream give different objects for this number. ` +
    `The ${short} points to ${entryText(conflict.table)} and ${other} to ${entryText(conflict.stream)}. ` +
    (conflict.used === 'table' ? mainUsedText : streamUsedText)(conflict, use)
  );
};

/** The conflicts where PDFium uses another entry than the inspector, or why there is no such list. Undefined when there are none. */
const pdfiumSummary = (conflicts: XRefConflict[], uses: ConflictUse[]): XRefConflicts['pdfium'] => {
  const types = new Set(
    uses.map(({ type }) => {
      return type;
    })
  );

  // These hold for the whole file, so every conflict has the same one.
  for (const type of ['rebuilt', 'unknown', 'unopened'] as const) {
    if (types.has(type)) {
      return type;
    }
  }

  const differing = conflicts.filter(({ used }, index) => {
    return uses[index].type !== used;
  });
  const alike = uses.every((use) => {
    return 'alike' in use && use.alike;
  });

  return differing.length
    ? {
        count: differing.length,
        ids: differing.slice(0, MAX_XREF_CONFLICT_WARNINGS).map(conflictId),
        ...(alike ? { alike } : {}),
      }
    : undefined;
};

/** Counts the conflicts past the warning limit, and those among them where PDFium uses another entry than the inspector. */
const unlistedWarning = (conflicts: XRefConflict[], uses: ConflictUse[]) => {
  const pdfium = pdfiumSummary(conflicts, uses);
  const which = typeof pdfium === 'object' && (conflicts.length === 1 ? 'it' : `${pdfium.count.toLocaleString('en-US')} of them`);
  const differing = which ? ` PDFium uses another entry for ${which}.` : '';

  return (
    `Cross-reference conflicts not listed: ${plural(conflicts.length, 'more object number has', 'more object numbers have')} different objects ` +
    `in the main cross-reference entries and the /XRefStm cross-reference stream. The main entries are used unless no object can start at their offset.${differing}`
  );
};

/** A locked file's objects can't be read, so the PDFium check doesn't run. */
const lockedUse = (): PdfiumEntryUse => {
  return { because: "the file is locked, so the inspector can't read the objects that decide it", type: 'unknown' };
};

/**
 * Document warnings for xref table and `/XRefStm` entries that disagree, and the summary the Actions report reads. `entryUse`
 * gives the entries PDFium uses. It is only called when there are conflicts, and is left out for a locked file.
 */
export const xrefConflictReport = function xrefConflictReport(
  conflicts: XRefConflict[],
  entryUse: () => PdfiumEntryUse = lockedUse
): {
  warnings: string[];
  summary?: XRefConflicts;
} {
  if (!conflicts.length) {
    return { warnings: [] };
  }

  const use = entryUse();
  const uses = conflicts.map((conflict) => {
    return conflictUse(conflict, use);
  });
  const listed = conflicts.slice(0, MAX_XREF_CONFLICT_WARNINGS);
  const warnings = listed.map((conflict, index) => {
    return conflictWarning(conflict, uses[index]);
  });

  if (conflicts.length > listed.length) {
    warnings.push(unlistedWarning(conflicts.slice(listed.length), uses.slice(listed.length)));
  }

  const count = (matches: (conflict: XRefConflict) => boolean) => {
    return conflicts.filter(matches).length;
  };

  const pdfium = pdfiumSummary(conflicts, uses);

  const summary = {
    count: conflicts.length,
    ids: listed.map(conflictId),
    streamCount: count((conflict) => {
      return conflict.used === 'stream';
    }),
    streamSectionCount: count((conflict) => {
      return conflict.section === 'stream';
    }),
    ...(pdfium ? { pdfium } : {}),
  };

  return { summary, warnings };
};
