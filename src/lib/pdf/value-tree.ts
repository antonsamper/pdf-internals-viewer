import type { PdfObject } from '@libpdf/core';

import type { PdfValue } from './types';

import { byteText, refId } from './engine-objects.ts';
import { MAX_ARRAY_ITEMS, MAX_DISPLAY_BYTES, MAX_OBJECT_VALUES } from './limits.ts';

const MAX_NESTING_DEPTH = 60;
const MAX_STRING_PREVIEW = 4096;

type ObjectOfType<T extends PdfObject['type']> = Extract<PdfObject, { type: T }>;
type ContainerObject = ObjectOfType<'ref' | 'array' | 'dict' | 'stream'>;
type ScalarObject = Exclude<PdfObject, ContainerObject>;

/** Values one object may still build, and how many array items and dictionary entries it has left out. */
export interface ValueBudget {
  remaining: number;
  omitted: number;
}

export const valueBudget = (): ValueBudget => {
  return { omitted: 0, remaining: MAX_OBJECT_VALUES };
};

const hexText = (bytes: Uint8Array) => {
  const hex = Array.from(bytes.subarray(0, MAX_STRING_PREVIEW), (b) => {
    return b.toString(16).padStart(2, '0');
  }).join('');

  return `<${hex}${bytes.length > MAX_STRING_PREVIEW ? '…' : ''}>`;
};

const stringValue = (object: ObjectOfType<'string'>): PdfValue => {
  const text = object.asString();

  return {
    text: object.format === 'hex' ? hexText(object.bytes) : `(${text.slice(0, MAX_STRING_PREVIEW)})`,
    type: 'string',
    value: text,
  };
};

const rawValue = (object: ObjectOfType<'raw'>): PdfValue => {
  const text = byteText(object.bytes.subarray(0, MAX_DISPLAY_BYTES));

  return { text, type: 'raw', value: text };
};

const scalarValue = (object: ScalarObject): PdfValue => {
  switch (object.type) {
    case 'null':
      return { text: 'null', type: 'null' };
    case 'bool':
      return { text: String(object.value), type: 'boolean', value: object.value };
    case 'number':
      return { text: String(object.value), type: 'number', value: object.value };
    case 'name':
      return { text: `/${object.value}`, type: 'name', value: object.value };
    case 'string':
      return stringValue(object);
    case 'raw':
      return rawValue(object);
  }
};

const referenceValue = (object: ObjectOfType<'ref'>, references: Set<string>): PdfValue => {
  const id = refId(object);

  references.add(id);

  return { ref: id, text: `${id} R`, type: 'reference' };
};

// Values left out of the tree still contribute their references, so the reference index and dangling-reference warnings stay complete.
const collectReferences = (object: PdfObject, references: Set<string>, depth: number) => {
  if (depth > MAX_NESTING_DEPTH) {
    return;
  }

  if (object.type === 'ref') {
    references.add(refId(object));
  } else if (object.type === 'array') {
    for (const item of object.toArray()) {
      collectReferences(item, references, depth + 1);
    }
  } else if (object.type === 'dict' || object.type === 'stream') {
    for (const [, value] of object) {
      collectReferences(value, references, depth + 1);
    }
  }
};

const OMITTED_NOUNS = { entry: ['entry', 'entries'], item: ['item', 'items'] };

/** "1 more item" or "3 more entries", for the text of a value that was cut short. */
export const omittedCount = (omitted: number, noun: keyof typeof OMITTED_NOUNS) => {
  return `${omitted.toLocaleString('en-US')} more ${OMITTED_NOUNS[noun][omitted === 1 ? 0 : 1]}`;
};

const omittedText = (omitted: number, noun: keyof typeof OMITTED_NOUNS) => {
  return omitted ? ` … ${omittedCount(omitted, noun)} left out` : '';
};

const arrayValue = (object: ObjectOfType<'array'>, references: Set<string>, budget: ValueBudget, depth: number): PdfValue => {
  const items: PdfValue[] = [];

  for (const item of object.toArray()) {
    if (items.length < MAX_ARRAY_ITEMS && budget.remaining > 0) {
      items.push(buildValue(item, references, budget, depth + 1));
    } else {
      collectReferences(item, references, depth + 1);
    }
  }

  const omitted = object.length - items.length;

  budget.omitted += omitted;

  return {
    items,
    ...(omitted ? { omitted } : {}),
    text: `[ ${items
      .map((item) => {
        return item.text;
      })
      .join(' ')}${omittedText(omitted, 'item')} ]`,
    type: 'array',
  };
};

const dictionaryValue = (
  object: ObjectOfType<'dict' | 'stream'>,
  references: Set<string>,
  budget: ValueBudget,
  depth: number
): PdfValue => {
  const entries: { key: string; value: PdfValue }[] = [];
  let omitted = 0;

  for (const [key, value] of object) {
    if (budget.remaining > 0) {
      entries.push({ key: key.value, value: buildValue(value, references, budget, depth + 1) });
    } else {
      omitted++;
      collectReferences(value, references, depth + 1);
    }
  }

  budget.omitted += omitted;

  return {
    entries,
    ...(omitted ? { omitted } : {}),
    text: `<<\n${entries
      .map((entry) => {
        return `  /${entry.key} ${entry.value.text.replace(/\n/g, '\n  ')}`;
      })
      .join('\n')}${omitted ? `\n ${omittedText(omitted, 'entry')}` : ''}\n>>`,
    type: object.type === 'stream' ? 'stream' : 'dictionary',
  };
};

const containerValue = (object: ContainerObject, references: Set<string>, budget: ValueBudget, depth: number): PdfValue => {
  if (object.type === 'ref') {
    return referenceValue(object, references);
  }

  if (object.type === 'array') {
    return arrayValue(object, references, budget, depth);
  }

  return dictionaryValue(object, references, budget, depth);
};

const isContainer = (object: PdfObject): object is ContainerObject => {
  return object.type === 'ref' || object.type === 'array' || object.type === 'dict' || object.type === 'stream';
};

const buildValue = (object: PdfObject, references: Set<string>, budget: ValueBudget, depth: number): PdfValue => {
  if (depth > MAX_NESTING_DEPTH) {
    return { text: '[Nesting limit reached]', type: 'raw', value: '[Nesting limit reached]' };
  }

  budget.remaining--;

  return isContainer(object) ? containerValue(object, references, budget, depth) : scalarValue(object);
};

/**
 * Builds the display tree for a PDF object and collects the references it contains.
 * Past the budget, array items and dictionary entries are left out and counted in `budget.omitted`.
 */
export const valueTree = (object: PdfObject, references: Set<string>, budget = valueBudget()): PdfValue => {
  return buildValue(object, references, budget, 0);
};
