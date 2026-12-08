import type { RecoveryRoot } from 'pdf-internals-viewer/inspection';

import { inspectionMaxRecoveryTrailers } from 'pdf-internals-viewer/inspection';

import type { RecoveredCatalog } from './types';

const trailerName = ({ kind, offset }: { kind: 'trailer' | 'stream'; offset: number }) => {
  return kind === 'stream' ? `the cross-reference stream at offset ${offset}` : `the trailer at offset ${offset}`;
};

const rejectedText = ({ count, kind, offset, reason, root }: NonNullable<RecoveredCatalog['rejected']>) => {
  const problem =
    reason === 'missing' ? 'which is not in the file' : 'which is not a catalogue: a dictionary whose /Pages points to a dictionary';
  const others = count - 1;
  const before = others === 1 ? 'The trailer before it names' : `The ${others.toLocaleString('en-US')} trailers before it name`;
  const more = others ? ` ${before} no usable catalogue either.` : '';

  const last = kind === 'stream' ? `a cross-reference stream at offset ${offset}` : `at offset ${offset}`;

  return `The last readable trailer, ${last}, names ${root} obj as /Root, ${problem}.${more}`;
};

/**
 * What a recovery fell back on when the last readable trailer couldn't give the catalogue, read by `reader`, such as
 * "Actions". Undefined when the /Root of the last readable trailer was used.
 */
export const recoveredCatalogFallback = function recoveredCatalogFallback(
  recovered: RecoveredCatalog | undefined,
  catalogId: string | undefined,
  reader: string
): string | undefined {
  if (!recovered || (recovered.source === 'trailer' && !recovered.rejected)) {
    return undefined;
  }

  const reason = recovered.rejected ? rejectedText(recovered.rejected) : 'No readable trailer names a /Root.';
  const limited = recovered.limited ? ` Only the last ${inspectionMaxRecoveryTrailers.toLocaleString('en-US')} trailers were checked.` : '';
  const id = catalogId ?? 'no object';
  const used = {
    pages: `The file has no catalogue either, so ${reader} reads ${id} obj, the first page tree found by scanning the file.`,
    scan: `${reader} reads ${id} obj, the first catalogue found by scanning the file.`,
    trailer: `${reader} reads ${id} obj, the /Root of ${recovered.trailer ? trailerName(recovered.trailer) : 'an earlier trailer'}.`,
  }[recovered.source];

  return `${reason}${limited} ${used} PDFium does not open such a file.`;
};

/** The document warning and the summary the Actions report reads, for a file recovered by scanning. */
export const recoveredCatalogReport = function recoveredCatalogReport(
  recovery: RecoveryRoot | null,
  catalogId: string | undefined
): { warnings: string[]; summary?: RecoveredCatalog } {
  if (!recovery) {
    return { warnings: [] };
  }

  const summary: RecoveredCatalog = {
    source: recovery.source,
    ...(recovery.trailer ? { trailer: recovery.trailer } : {}),
    ...(recovery.rejected ? { rejected: recovery.rejected } : {}),
    ...(recovery.limited ? { limited: true as const } : {}),
  };
  const fallback = recoveredCatalogFallback(summary, catalogId, 'The inspector');

  return { summary, warnings: fallback ? [`Recovered catalogue: ${fallback}`] : [] };
};
