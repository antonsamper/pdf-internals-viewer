import type { PdfObject } from '@libpdf/core';

import type { PdfValue } from './types';

import { byteText, refId } from './engine-objects.ts';
import { MAX_ARRAY_ITEMS, MAX_DISPLAY_BYTES, MAX_OBJECT_VALUES, MIN_ARRAY_ITEMS } from './limits.ts';

const MAX_NESTING_DEPTH = 60;
const MAX_STRING_PREVIEW = 4096;

type ObjectOfType<T extends PdfObject['type']> = Extract<PdfObject, { type: T }>;
type ContainerObject = ObjectOfType<'ref' | 'array' | 'dict' | 'stream'>;
type ScalarObject = Exclude<PdfObject, ContainerObject>;

/** Characters of display text kept across all the arrays and dictionaries of one object. */
const MAX_OBJECT_TEXT = 4 * MAX_DISPLAY_BYTES;

/** What one object may still build: values before later array items are left out, and display text. */
export interface ValueBudget {
  remaining: number;
  omitted: number;
  text: number;
}

export const valueBudget = (): ValueBudget => {
  return { omitted: 0, remaining: MAX_OBJECT_VALUES, text: MAX_OBJECT_TEXT };
};

const hexText = (bytes: Uint8Array) => {
  const hex = Array.from(bytes.subarray(0, MAX_STRING_PREVIEW), (b) => {
    return b.toString(16).padStart(2, '0');
  }).join('');

  return `<${hex}${bytes.length > MAX_STRING_PREVIEW ? '…' : ''}>`;
};

// windows-1252 as the Encoding Standard defines it gives every byte its own character.
const byteDecoder = new TextDecoder('windows-1252');

/** The bytes as text, kept only when decoding changed them and the string is short enough to be a key. */
const keyBytes = (object: ObjectOfType<'string'>, text: string) => {
  if (object.bytes.length > MAX_STRING_PREVIEW) {
    return {};
  }

  const bytes = byteDecoder.decode(object.bytes);

  return bytes === text ? {} : { bytes };
};

const stringValue = (object: ObjectOfType<'string'>): PdfValue => {
  const text = object.asString();

  return {
    // Decoding drops some bytes and reads a byte order mark, so two different keys can share one decoded value.
    ...keyBytes(object, text),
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
      return {
        text: `/${object.value.slice(0, MAX_STRING_PREVIEW)}${object.value.length > MAX_STRING_PREVIEW ? '…' : ''}`,
        type: 'name',
        value: object.value,
      };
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

// Values left out of the tree still contribute their references, so the reference index and the dangling-reference count stay complete.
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

/** "1 item" or "3,000 items". */
export const itemCount = (count: number) => {
  return `${count.toLocaleString('en-US')} item${count === 1 ? '' : 's'}`;
};

/** "1 more item" or "3 more items", for an array that was cut short. */
export const moreItems = (count: number) => {
  return `${count.toLocaleString('en-US')} more item${count === 1 ? '' : 's'}`;
};

/** The warning for a value whose arrays were cut short. It names the limit, so the Issues list shows it as an inspection limit. */
export const omittedWarning = (omitted: number, subject: string) => {
  return (
    `Properties leave out ${omitted.toLocaleString('en-US')} array items of ${subject}, past the inspection limit ` +
    `of ${MAX_ARRAY_ITEMS.toLocaleString('en-US')} items per array and ${MAX_OBJECT_VALUES.toLocaleString('en-US')} values per object. ` +
    'References in them are still indexed.'
  );
};

// A container's text repeats all of its children's text, so without a limit per container and per object
// the text of a deeply nested object grows with its depth, past what a string can hold.
const joinTexts = (texts: string[], separator: string, budget: ValueBudget) => {
  const limit = Math.min(MAX_DISPLAY_BYTES, budget.text);
  let text = '';

  for (let index = 0; index < texts.length; index++) {
    if (text.length >= limit) {
      text += `${index ? separator : ''}… (display text limit)`;
      break;
    }

    text += index ? `${separator}${texts[index]}` : texts[index];
  }

  budget.text -= text.length;

  return text;
};

// Past the budget an array still keeps its first plain items, so a small array such as /MediaBox or /Kids is never emptied by
// values before it. Nested arrays and dictionaries are left out, which keeps the total bounded.
const keepsPastBudget = (item: PdfObject, index: number) => {
  return index < MIN_ARRAY_ITEMS && item.type !== 'array' && item.type !== 'dict' && item.type !== 'stream';
};

const arrayValue = (object: ObjectOfType<'array'>, references: Set<string>, budget: ValueBudget, depth: number): PdfValue => {
  const items: PdfValue[] = [];

  for (const item of object.toArray()) {
    if (items.length < MAX_ARRAY_ITEMS && (budget.remaining > 0 || keepsPastBudget(item, items.length))) {
      items.push(buildValue(item, references, budget, depth + 1));
    } else {
      collectReferences(item, references, depth + 1);
    }
  }

  const omitted = object.length - items.length;
  const texts = items.map((item) => {
    return item.text;
  });

  budget.omitted += omitted;

  return {
    items,
    ...(omitted ? { omitted } : {}),
    text: `[ ${joinTexts(omitted ? [...texts, `… ${moreItems(omitted)} left out`] : texts, ' ', budget)} ]`,
    type: 'array',
  };
};

// Dictionary entries are always kept, even past the budget, so a key such as /OpenAction can't be pushed out by values before it.
const dictionaryValue = (
  object: ObjectOfType<'dict' | 'stream'>,
  references: Set<string>,
  budget: ValueBudget,
  depth: number
): PdfValue => {
  const entries = Array.from(object, ([key, value]) => {
    return {
      key: key.value,
      value: buildValue(value, references, budget, depth + 1),
    };
  });
  const texts = entries.map((entry) => {
    return `  /${entry.key} ${entry.value.text.replace(/\n/g, '\n  ')}`;
  });

  return {
    entries,
    text: `<<\n${joinTexts(texts, '\n', budget)}\n>>`,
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
 * Past the budget, array items are left out and counted in `budget.omitted`.
 */
export const valueTree = (object: PdfObject, references: Set<string>, budget = valueBudget()): PdfValue => {
  return buildValue(object, references, budget, 0);
};
