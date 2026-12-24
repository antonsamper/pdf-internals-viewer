import {
  inspectionObjectStart,
  inspectionObjectStreamShortRowMessage,
  inspectionStructureShortRowList,
} from 'pdf-internals-viewer/inspection';

import type { ObjectIndex } from './object-records.ts';
import type { PdfObjectRecord } from './types';

import { MAX_CUT_ROW_WARNINGS } from './limits.ts';
import { lostData } from './lost-data.ts';

const rowWarning = (stream: string, message: string) => {
  return `Cut-off row in ${stream}: ${message}`;
};

/** The indexed object that starts at an offset, by its number. An older revision's stream may not be indexed. */
const recordAt = ({ bytes, parsed }: ObjectIndex, records: Map<string, PdfObjectRecord>, offset: number, number: number | undefined) => {
  const entry = number === undefined ? undefined : parsed.xref.get(number);

  return entry?.type === 'uncompressed' && inspectionObjectStart(bytes, entry.offset) === offset
    ? records.get(`${number} ${entry.generation}`)
    : undefined;
};

/**
 * Warns about the object streams that objects are read from, and returns their records. This goes by the cross-reference entries,
 * because an object that is packed in the cut-off row may have no record. An entry can name a stream of another type, which no object is
 * read from.
 */
const warnObjectStreams = ({ parsed, streams }: ObjectIndex, records: Map<string, PdfObjectRecord>) => {
  const containers = new Set<number>();
  const warned = new Set<PdfObjectRecord>();

  for (const entry of parsed.xref.values()) {
    if (entry.type === 'compressed') {
      containers.add(entry.streamObjNum);
    }
  }

  for (const [id, stream] of streams) {
    const record = records.get(id);
    const isObjectStream = stream.getName('Type')?.value === 'ObjStm';
    const message = isObjectStream ? inspectionObjectStreamShortRowMessage(stream) : undefined;

    if (message && record && containers.has(record.objectNumber)) {
      const lost = lostData(stream);

      record.warnings.push(
        rowWarning(lost ? `this object stream, whose ${lost} data is cut off or damaged` : 'this object stream', message)
      );
      warned.add(record);
    }
  }

  return warned;
};

/**
 * Warns on the cross-reference and object streams whose data ended partway through a predictor row when the file was read. Returns the
 * warnings for the ones that aren't indexed objects. Run after the objects are indexed.
 */
export const warnCutOffRows = (index: ObjectIndex, records: Map<string, PdfObjectRecord>) => {
  const warned = warnObjectStreams(index, records);
  const warnings: string[] = [];
  const left = [...inspectionStructureShortRowList()]
    .map(([offset, { kind, message, objectNumber }]) => {
      return { kind, message, offset, record: recordAt(index, records, offset, objectNumber) };
    })
    .filter(({ record }) => {
      return !record || !warned.has(record);
    });

  for (const { kind, message, offset, record } of left.slice(0, MAX_CUT_ROW_WARNINGS)) {
    if (record) {
      record.warnings.push(rowWarning(`this ${kind} stream`, message));
    } else {
      warnings.push(rowWarning(`the ${kind} stream at byte offset ${offset.toLocaleString('en-US')}`, message));
    }
  }

  const unlisted = left.length - MAX_CUT_ROW_WARNINGS;

  if (unlisted > 0) {
    warnings.push(
      `Cut-off rows not listed: ${unlisted.toLocaleString('en-US')} more ${unlisted === 1 ? 'stream has' : 'streams have'} one.`
    );
  }

  return warnings;
};
