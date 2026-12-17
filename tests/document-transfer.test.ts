import { expect, it, vi } from 'vitest';

import type { PdfDocumentInfo, PdfValue } from '../src/lib/pdf/types';

// @ts-expect-error shared JavaScript fixture generator
import { actionsPdf, attachmentScanPdf } from '../scripts/fixtures/action-fixtures.mjs';
// @ts-expect-error shared JavaScript fixture generator
import { embeddedFilesPdf, compressedPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { documentActions } from '../src/lib/pdf/document-actions';
import { DocumentReceiver, DocumentTransfer, TRANSFER_BATCH_CHARACTERS } from '../src/lib/pdf/document-transfer';
import { attachmentScan, embeddedDownloads } from '../src/lib/pdf/downloads';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { MAX_DOWNLOAD_ENTRIES } from '../src/lib/pdf/limits';
import { resourceCatalog } from '../src/lib/pdf/resource-catalog';

const transferred = (document: PdfDocumentInfo) => {
  const sender = new DocumentTransfer(document);
  const receiver = new DocumentReceiver();
  let done = false;

  while (!done) {
    const batch = structuredClone(sender.next());

    receiver.accept(batch.items);
    done = batch.done;
  }

  return receiver.finish();
};

it.each([embeddedFilesPdf, compressedPdf, actionsPdf])(
  'preserves complete records, source provenance and shared indexes through independently cloned batches',
  async (fixture) => {
    const document = await new PdfInspector().open(fixture().bytes);
    const result = transferred(document);
    const { indexes, ...rest } = result;

    expect(rest).toEqual(document);
    const objects = new Map(
      result.objects.map((object) => {
        return [object.id, object];
      })
    );

    expect(indexes?.downloads).toEqual([...embeddedDownloads(objects)]);
    expect(indexes?.attachmentGaps).toEqual([]);
    expect(indexes?.downloadsTruncated).toBe(false);
    expect(indexes?.resources).toEqual(
      resourceCatalog(objects).map(({ object, ...entry }) => {
        return {
          ...entry,
          objectId: object.id,
        };
      })
    );
    expect(indexes?.actions).toEqual(documentActions(document, objects));
  }
);

it('sends the objects where attachments may be missing', async () => {
  const document = await new PdfInspector().open(attachmentScanPdf('depth', { levels: 28 }).bytes);
  const objects = new Map(
    document.objects.map((object) => {
      return [object.id, object];
    })
  );

  expect(transferred(document).indexes?.attachmentGaps).toEqual(['1 0']);
  expect(attachmentScan(objects).gaps).toEqual(['1 0']);
});

it('sends whether the download list was cut', async () => {
  const document = await new PdfInspector().open(attachmentScanPdf('named').bytes);
  const holder = document.objects.find((object) => {
    return object.id === '6 0';
  })!;
  // Objects that each name the fixture's stream 10 0 under another filename. Each adds two rows: under itself and under the stream.
  const copies = Array.from({ length: MAX_DOWNLOAD_ENTRIES / 2 }, (_, index) => {
    const filename = `copy-${index}.txt`;
    const value: PdfValue = {
      entries: [
        { key: 'F', value: { text: `(${filename})`, type: 'string', value: filename } },
        {
          key: 'EF',
          value: { entries: [{ key: 'F', value: { ref: '10 0', text: '10 0 R', type: 'reference' } }], text: '<<>>', type: 'dictionary' },
        },
      ],
      text: '<<>>',
      type: 'dictionary',
    };

    return { ...holder, id: `${100 + index} 0`, objectNumber: 100 + index, value };
  });

  expect(transferred({ ...document, objects: [...document.objects, ...copies] }).indexes?.downloadsTruncated).toBe(true);
  // Scans and transfers a full download index: about 3.5 seconds on a CI runner, close to the default limit.
}, 30_000);

it('builds the actions report in the sender and leaves it empty while the document is locked', async () => {
  const document = await new PdfInspector().open(actionsPdf().bytes);
  const report = transferred(document).indexes?.actions;

  expect(report?.total).toBeGreaterThan(0);
  expect(report?.notes.length).toBeGreaterThan(0);
  // An annotation it can't resolve leaves part of a page unread.
  expect(report?.partial).toBe(true);
  expect(transferred({ ...document, locked: true }).indexes?.actions).toEqual({ actions: [], notes: [], total: 0 });
});

it('splits large documents without losing object identity, special numbers or Unicode source', async () => {
  const document = await new PdfInspector().open(embeddedFilesPdf().bytes);
  const template = document.objects[0];

  document.objects = Array.from({ length: 900 }, (_, i) => {
    return {
      ...template,
      id: `${i + 1} 0`,
      objectNumber: i + 1,
      referencedBy: [],
      references: [],
      source: '字🙂 é /UnknownKey\n'.repeat(300),
      value: {
        text: String(i),
        type: 'number' as const,
        value: i === 0 ? -0 : i === 1 ? Infinity : i,
      },
    };
  });

  const sender = new DocumentTransfer(document);
  const receiver = new DocumentReceiver();
  let batches = 0;
  let done = false;

  while (!done) {
    const batch = structuredClone(sender.next());

    expect(batch.items.length).toBeLessThanOrEqual(128);
    expect(JSON.stringify(batch.items).length).toBeLessThanOrEqual(TRANSFER_BATCH_CHARACTERS);
    receiver.accept(batch.items);
    batches++;
    done = batch.done;
  }

  expect(batches).toBeGreaterThan(10);
  expect(receiver.finish().objects).toEqual(document.objects);
});

it('keeps a single oversized record intact and rejects missing metadata', async () => {
  const document = await new PdfInspector().open(embeddedFilesPdf().bytes);

  document.objects[0].source = 'x'.repeat(TRANSFER_BATCH_CHARACTERS * 2);
  const sender = new DocumentTransfer(document);
  const receiver = new DocumentReceiver();
  let done = false;
  let oversized = false;

  while (!done) {
    const batch = sender.next();

    if (JSON.stringify(batch.items).length > TRANSFER_BATCH_CHARACTERS) {
      oversized = true;
      expect(batch.items).toHaveLength(1);
    }

    receiver.accept(structuredClone(batch.items));
    done = batch.done;
  }

  expect(oversized).toBe(true);
  expect(receiver.finish().objects).toEqual(document.objects);
  expect(() => {
    return new DocumentReceiver().finish();
  }).toThrow('summary');
});

it('shares immutable scalar leaves across cloned batches without sharing dictionary ownership', async () => {
  const document = await new PdfInspector().open(compressedPdf().bytes);
  const template = document.objects[0];

  document.objects = Array.from({ length: 300 }, (_, i) => {
    return {
      ...template,
      id: `${i + 1} 0`,
      objectNumber: i + 1,
      referencedBy: [],
      references: ['999 0'],
      value: {
        entries: [
          {
            key: 'Type',
            value: { text: '/Example', type: 'name' as const, value: 'Example' },
          },
          {
            key: 'Items',
            value: {
              items: [{ ref: '999 0', text: '999 0 R', type: 'reference' as const }],
              text: '[ 999 0 R ]',
              type: 'array' as const,
            },
          },
        ],
        text: '<< /Type /Example /Items [ 999 0 R ] >>',
        type: 'dictionary' as const,
      },
    };
  });

  const transfer = new DocumentTransfer(document);
  const receiver = new DocumentReceiver();
  let done = false;

  while (!done) {
    const batch = structuredClone(transfer.next());

    receiver.accept(batch.items);
    done = batch.done;
  }

  const result = receiver.finish();

  expect(result.objects).toEqual(document.objects);
  const first = result.objects[0].value;
  const last = result.objects[299].value;

  if (first.type !== 'dictionary' || last.type !== 'dictionary') {
    throw new Error('Expected dictionaries');
  }

  expect(first).not.toBe(last);
  expect(first.entries).not.toBe(last.entries);
  expect(first.entries[0].value).toBe(last.entries[0].value);
  expect(Object.isFrozen(first.entries[0].value)).toBe(true);
  const firstArray = first.entries[1].value;
  const lastArray = last.entries[1].value;

  if (firstArray.type !== 'array' || lastArray.type !== 'array') {
    throw new Error('Expected arrays');
  }

  expect(firstArray).not.toBe(lastArray);
  expect(firstArray.items[0]).toBe(lastArray.items[0]);
});

it('preserves scalar semantics when display text collides, including special numbers and extended fields', async () => {
  const document = await new PdfInspector().open(compressedPdf().bytes);
  const values = [
    { text: '0', type: 'number' as const, value: -0 },
    { text: '0', type: 'number' as const, value: 0 },
    { text: 'NaN', type: 'number' as const, value: NaN },
    { text: 'NaN', type: 'number' as const, value: NaN },
    { text: 'Infinity', type: 'number' as const, value: Infinity },
    { text: 'Infinity', type: 'number' as const, value: -Infinity },
    { text: '(prefix)', type: 'string' as const, value: 'prefix A' },
    { text: '(prefix)', type: 'string' as const, value: 'prefix B' },
    { text: '/Name', type: 'name' as const, value: 'Name' },
    { text: '/Name', type: 'raw' as const, value: '/Name' },
    { ref: '1 0', text: 'same display', type: 'reference' as const },
    { ref: '2 0', text: 'same display', type: 'reference' as const },
    {
      future: 'preserved',
      text: '/Name',
      type: 'name' as const,
      value: 'Name',
    },
  ];
  const receiver = new DocumentReceiver();

  receiver.accept([{ document, type: 'document' }]);
  const records = values.map((value, i) => {
    return {
      ...document.objects[0],
      id: `${i} 0`,
      value,
    };
  });

  for (const object of records) {
    receiver.accept(structuredClone([{ object, type: 'object' }]));
  }

  const result = receiver.finish().objects;

  expect(result).toEqual(records);
  for (const [a, b] of [
    [0, 1],
    [4, 5],
    [6, 7],
    [8, 9],
    [10, 11],
    [8, 12],
  ]) {
    expect(result[a].value).not.toBe(result[b].value);
  }

  expect(result[2].value).toBe(result[3].value);
  const other = new DocumentReceiver();

  other.accept([{ document, type: 'document' }]);
  other.accept(structuredClone([{ object: records[8], type: 'object' }]));
  expect(other.finish().objects[0].value).not.toBe(result[8].value);
});

it('sends an object too large to serialise without its properties, and opens the rest of the document', async () => {
  const document = await new PdfInspector().open(embeddedFilesPdf().bytes);
  const [target] = document.objects;
  const stringify = JSON.stringify;
  const spy = vi.spyOn(JSON, 'stringify').mockImplementation((value, ...rest) => {
    if (value?.type === 'object' && value.object.id === target.id && value.object.value.type !== 'raw') {
      throw new RangeError('Invalid string length');
    }

    return stringify(value, ...rest);
  });

  try {
    const result = transferred(document);
    const received = result.objects.find((object) => {
      return object.id === target.id;
    });

    expect(result.objects).toHaveLength(document.objects.length);
    expect(received?.value).toMatchObject({ type: 'raw', value: 'Properties are too large to transfer from the parser.' });
    expect(received?.warnings.at(-1)).toContain('inspection limit');
    expect(received?.source).toBe(target.source);
  } finally {
    spy.mockRestore();
  }
});

it('sends a trailer too large to serialise as a placeholder, with a warning', async () => {
  const document = await new PdfInspector().open(embeddedFilesPdf().bytes);
  const stringify = JSON.stringify;
  const spy = vi.spyOn(JSON, 'stringify').mockImplementation((value, ...rest) => {
    if (value?.type === 'document' && value.document.trailer.type !== 'raw') {
      throw new RangeError('Invalid string length');
    }

    return stringify(value, ...rest);
  });

  try {
    const result = transferred(document);

    expect(result.trailer).toMatchObject({ type: 'raw', value: 'The trailer is too large to transfer from the parser.' });
    expect(result.warnings.at(-1)).toContain('inspection limit');
    expect(result.objects).toHaveLength(document.objects.length);
  } finally {
    spy.mockRestore();
  }
});
