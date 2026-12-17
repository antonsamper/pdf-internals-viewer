import type { RecoveryRoot } from 'pdf-internals-viewer/inspection';

import type { RecoveredCatalog, RecoveredTrailer } from './types';

import { MAX_RECOVERY_TRAILERS } from './limits.ts';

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

const encryptedRootText = (encryptedRoot: NonNullable<RecoveredCatalog['encryptedRoot']>, id: string, reader: string) => {
  const pdfium = encryptedRoot === 'unusable' ? 'does not open such a file' : 'reads another copy';

  return `The catalogue or its page tree is in an encrypted object stream. ${reader} reads ${id} obj after decrypting the stream. PDFium rebuilds the cross-references before it decrypts the file, so it ${pdfium}.`;
};

const trailerFallbackText = (recovered: RecoveredCatalog, id: string, reader: string) => {
  const reason = recovered.rejected ? rejectedText(recovered.rejected) : 'No readable trailer names a /Root.';
  const limited = recovered.limited ? ` Only the last ${MAX_RECOVERY_TRAILERS.toLocaleString('en-US')} trailers were checked.` : '';
  const used = {
    pages: `The file has no catalogue either, so ${reader} reads ${id} obj, the first page tree found by scanning the file.`,
    scan: `${reader} reads ${id} obj, the first catalogue found by scanning the file.`,
    trailer: `${reader} reads ${id} obj, the /Root of ${recovered.trailer ? trailerName(recovered.trailer) : 'an earlier trailer'}.`,
  }[recovered.source];

  return `${reason}${limited} ${used} PDFium does not open such a file.`;
};

/**
 * What a recovery fell back on when the last readable trailer couldn't give the catalogue, read by `reader`, such as
 * "Actions", or how PDFium reads the catalogue differently when it or its page tree is in an encrypted object stream.
 * Undefined when the /Root of the last readable trailer was used as PDFium uses it.
 */
export const recoveredCatalogFallback = function recoveredCatalogFallback(
  recovered: RecoveredCatalog | undefined,
  catalogId: string | undefined,
  reader: string
): string | undefined {
  const id = catalogId ?? 'no object';

  if (recovered?.encryptedRoot) {
    return encryptedRootText(recovered.encryptedRoot, id, reader);
  }

  if (!recovered || (recovered.source === 'trailer' && !recovered.rejected)) {
    return undefined;
  }

  return trailerFallbackText(recovered, id, reader);
};

const keyList = (keys: string[]) => {
  const names = keys.map((key) => {
    return `/${key}`;
  });

  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
};

/** Where the /Root of the trailer the parser built for a recovered file comes from. */
const rootSource = (recovered: RecoveredCatalog, id: string) => {
  const checked = recovered.limited
    ? `none of the last ${MAX_RECOVERY_TRAILERS.toLocaleString('en-US')} trailers, the ones checked,`
    : 'no readable trailer';
  const passed = recovered.rejected ? ', as the last readable trailer names no usable catalogue' : '';

  return {
    pages: `/Root is ${id} obj, the first page tree found by scanning the file, as the scan found no catalogue.`,
    scan: `/Root is ${id} obj, the first catalogue found by scanning the file, as ${checked} names a usable one.`,
    trailer: `/Root is ${id} obj, the object whose number ${recovered.trailer ? trailerName(recovered.trailer) : 'an earlier trailer'} names${passed}.`,
  }[recovered.source];
};

/** Where each value of the trailer the parser built for a recovered file comes from, as sentences. */
export const recoveredTrailerNote = function recoveredTrailerNote(
  recovered: RecoveredCatalog | undefined,
  trailer: RecoveredTrailer | undefined,
  catalogId: string | undefined
): string {
  const root = recovered && rootSource(recovered, catalogId ?? 'no object');
  const sources = new Map<string, { keys: string[]; kind: 'trailer' | 'stream'; offset: number }>();

  for (const { key, kind, offset } of trailer?.keys ?? []) {
    const source = sources.get(`${kind} ${offset}`);

    if (source) {
      source.keys.push(key);
    } else {
      sources.set(`${kind} ${offset}`, { keys: [key], kind, offset });
    }
  }

  const copied = [...sources.values()].map((source) => {
    return `${keyList(source.keys)} ${source.keys.length > 1 ? 'come' : 'comes'} from ${trailerName(source)}.`;
  });

  return [
    'The parser built this dictionary when it rebuilt the cross-references by scanning the file, so it is not in the file.',
    '/Size is the highest object number found, plus one.',
    ...(root ? [root] : []),
    ...copied,
  ].join(' ');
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
    ...(recovery.encryptedRoot ? { encryptedRoot: recovery.encryptedRoot } : {}),
  };
  const fallback = recoveredCatalogFallback(summary, catalogId, 'The inspector');

  return { summary, warnings: fallback ? [`Recovered catalogue: ${fallback}`] : [] };
};
