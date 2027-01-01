import type { PdfObjectRecord, PdfValue } from './types';

import { resolveValue } from './content-stream';
import { property } from './navigation';
import { trailingData } from './trailing-data';

/** `usage-rights` turns on features in Adobe Reader, and `unused` is one that the form and /Perms don't lead to. */
export type SignatureKind = 'approval' | 'certification' | 'timestamp' | 'usage-rights' | 'unused';

export interface PdfSignature {
  /** The object that holds it: its own, or the field's when it's written there. */
  id: string;
  kind: SignatureKind;
  /** Where the part of the file it covers ends, or why that can't be told. */
  covered: number | string;
}

const HEX_STRING = new Set(new TextEncoder().encode('0123456789abcdefABCDEF\0\t\n\f\r '));

const nameOf = (value: PdfValue | undefined, key: string) => {
  const entry = value && property(value, key);

  return entry?.type === 'name' ? entry.value : undefined;
};

/** /Type is optional, so the other keys of a signature count too. A field or an annotation has /FT or /Subtype. */
const isSignature = (value: PdfValue | undefined): value is PdfValue => {
  return (
    value?.type === 'dictionary' &&
    !property(value, 'FT') &&
    !property(value, 'Subtype') &&
    (['DocTimeStamp', 'Sig'].includes(nameOf(value, 'Type') ?? '') ||
      property(value, 'ByteRange') !== undefined ||
      (property(value, 'Contents') !== undefined && property(value, 'Filter') !== undefined))
  );
};

const fieldKind = (value: PdfValue, objects: Map<string, PdfObjectRecord>): SignatureKind => {
  if (nameOf(value, 'Type') === 'DocTimeStamp' || nameOf(value, 'SubFilter') === 'ETSI.RFC3161') {
    return 'timestamp';
  }

  // PDFBox writes these as references, although the specification wants the values in the signature itself.
  const transforms = resolveValue(property(value, 'Reference'), objects);

  return transforms?.type === 'array' &&
    transforms.items.some((item) => {
      return nameOf(resolveValue(item, objects), 'TransformMethod') === 'DocMDP';
    })
    ? 'certification'
    : 'approval';
};

/** Whether the bytes between two offsets are the object's own /Contents, a hexadecimal string with a value in it. */
const isOwnValue = (bytes: Uint8Array, { provenance }: PdfObjectRecord, start: number, end: number) => {
  if (provenance.type !== 'file' || start < provenance.range.start || end > provenance.range.end) {
    return false;
  }

  const digits = bytes.subarray(start + 1, end - 1);

  return (
    /\/Contents[\0\t\n\f\r ]*$/.test(String.fromCharCode(...bytes.subarray(Math.max(0, start - 32), start))) &&
    String.fromCharCode(bytes[start], bytes[end - 1]) === '<>' &&
    digits.every((byte) => {
      return HEX_STRING.has(byte);
    }) &&
    // Above "0", which fills the space a signature doesn't use. White space comes before it.
    digits.some((byte) => {
      return byte > 0x30;
    })
  );
};

/** The start of the left-out part, its end, and the end of the covered part. Unset when the /ByteRange doesn't fit the file. */
const signedRange = (value: PdfValue, size: number) => {
  const range = property(value, 'ByteRange');
  const numbers = (range?.type === 'array' ? range.items : []).map((item) => {
    return item.type === 'number' && Number.isInteger(item.value) ? item.value : -1;
  });
  const [start, length, resume, rest] = numbers;
  const fits = numbers.length === 4 && start === 0 && length >= 0 && length < resume && rest >= 0 && resume + rest <= size;

  return fits ? [length, resume, resume + rest] : undefined;
};

const coverage = (bytes: Uint8Array, value: PdfValue, record: PdfObjectRecord): number | string => {
  const range = signedRange(value, bytes.length);

  if (!range) {
    return `${record.id} obj doesn’t say which part of the file it covers, or what it says doesn’t fit the file`;
  }

  const [gapStart, gapEnd, end] = range;

  if (!isOwnValue(bytes, record, gapStart, gapEnd)) {
    return `${record.id} obj leaves out something other than the signature itself, or the signature is empty`;
  }

  const { eof, range: afterEof } = trailingData(bytes.subarray(Math.max(0, end - 64), end));

  return eof === undefined || afterEof ? `The part ${record.id} obj covers doesn’t end where a version of the file ends` : end;
};

/** Each signature in the index once, by where it's used. Nothing here checks a signature. */
export const pdfSignatures = (bytes: Uint8Array, objects: Map<string, PdfObjectRecord>, catalogId = ''): PdfSignature[] => {
  // Keyed by dictionary, because object numbers that share an offset share one.
  const found = new Map<PdfValue, PdfSignature>();
  const follow = (holder: PdfObjectRecord | undefined, entry: PdfValue | undefined) => {
    const record = entry?.type === 'reference' ? objects.get(entry.ref) : holder;

    return { record, value: entry?.type === 'reference' ? record?.value : entry };
  };

  const add = (holder: PdfObjectRecord | undefined, entry: PdfValue | undefined, kind?: SignatureKind) => {
    const { record, value } = follow(holder, entry);

    if (record && isSignature(value) && !found.has(value)) {
      found.set(value, { covered: coverage(bytes, value, record), id: record.id, kind: kind ?? fieldKind(value, objects) });
    }
  };

  const catalog = objects.get(catalogId);
  const permissions = follow(catalog, catalog && property(catalog.value, 'Perms'));
  const addPermission = (key: string, kind: SignatureKind) => {
    add(permissions.record, permissions.value && property(permissions.value, key), kind);
  };

  addPermission('DocMDP', 'certification');

  // Only the fields the form leads to: an update can take a field out of the form and leave its object in the file.
  const nodes = [follow(catalog, catalog && property(catalog.value, 'AcroForm'))];
  const seen = new Set<PdfValue>();

  for (const { record, value } of nodes) {
    if (value && !seen.has(value)) {
      seen.add(value);
      add(record, property(value, 'V'));

      for (const entry of value.type === 'array' ? value.items : [property(value, 'Fields'), property(value, 'Kids')]) {
        nodes.push(follow(record, entry));
      }
    }
  }

  // After the fields, so that /Perms can't hide a signature that a field has.
  addPermission('UR3', 'usage-rights');
  addPermission('UR', 'usage-rights');

  for (const record of objects.values()) {
    add(record, record.value, 'unused');
  }

  return [...found.values()];
};
