import type { PdfObjectRecord, PdfValue } from './types';

import { MAX_STORED_NAME_LENGTH, visibleStoredName } from './downloads';
import { hasSubtype, property, resolved } from './navigation';

type Objects = Map<string, PdfObjectRecord>;

/** Bits of `/Ff`. The PDF specification counts them from 1, so its bit 16 is `1 << 15`. Most mean something else for another `/FT`. */
const FLAGS = { combo: 1 << 17, multiline: 1 << 12, password: 1 << 13, pushButton: 1 << 16, radio: 1 << 15, readOnly: 1, required: 2 };

const textOf = (value: PdfValue | undefined): string => {
  return value?.type === 'array'
    ? value.items.map(textOf).filter(Boolean).join(', ')
    : value && 'value' in value && value.type !== 'raw'
      ? String(value.value)
      : '';
};

/** Comments and tags have a `/T` too, so it only counts on a widget or in a tree of fields. */
const isField = ({ value }: PdfObjectRecord) => {
  return (
    !property(value, 'Subtype') &&
    (property(value, 'FT') ?? (property(value, 'T') && (property(value, 'Kids') ?? property(value, 'Parent'))))
  );
};

/** A dictionary's value for a key. One that can't be read stays a reference, and null counts as left out. */
const stored = (dictionary: PdfValue, key: string, objects: Objects) => {
  const value = resolved(dictionary, key, objects) ?? property(dictionary, key);

  return value?.type === 'null' ? undefined : value;
};

/** A field's dictionary, then those of its parents, up to the first that is `known`. Parents can loop. */
const withParents = (field: PdfValue, objects: Objects, known?: WeakMap<PdfValue, unknown>) => {
  const chain = new Set<PdfValue>();
  let next: PdfValue | undefined = field;

  while (next?.type === 'dictionary' && !chain.has(next)) {
    chain.add(next);
    next = known?.has(next) ? undefined : resolved(next, 'Parent', objects);
  }

  return [...chain];
};

const fieldNames = new WeakMap<PdfValue, { name: string; typed: boolean }>();

/**
 * The names of a field and its parents, joined with full stops, and whether any has an `/FT`. An Objects search names every object and
 * fields share their parents, so each is read once. A name can be as long as the file, so it is cut past what is shown.
 */
const fieldName = (field: PdfValue, objects: Objects) => {
  let found = { name: '', typed: false };

  for (const dictionary of withParents(field, objects, fieldNames).toReversed()) {
    const part = stored(dictionary, 'T', objects);
    const own = part?.type === 'string' ? part.value.slice(0, MAX_STORED_NAME_LENGTH + 1) : '';

    found = fieldNames.get(dictionary) ?? {
      name: `${found.name}${found.name && own && '.'}${own}`.slice(0, MAX_STORED_NAME_LENGTH + 1),
      typed: found.typed || stored(dictionary, 'FT', objects) !== undefined,
    };
    fieldNames.set(dictionary, found);
  }

  return found;
};

/** The name of a form field, or of a widget that shows one on a page. Undefined for a widget without a field. */
const readName = (object: PdfObjectRecord, objects: Objects) => {
  const field = hasSubtype(object, 'Widget') || isField(object) ? fieldName(object.value, objects) : undefined;

  return field?.name || field?.typed ? field.name.trim() && field.name : undefined;
};

/** What lists call a field. */
export const fieldTitle = (object: PdfObjectRecord, objects: Objects) => {
  const name = readName(object, objects);

  return name === undefined ? undefined : name ? { name: visibleStoredName(name), type: 'Field' } : { name: 'Unnamed field' };
};

const quoted = (text: string) => {
  return `“${visibleStoredName(text)}”${text.length > MAX_STORED_NAME_LENGTH ? ' (cut short here)' : ''}`;
};

const isOn = (state: string) => {
  return state !== '' && state !== 'Off';
};

/** `state` is what a widget shows, which is how a button says it is on. Undefined for a field that has its widgets in other objects. */
const buttonText = (flags: number, value: string, state: string | undefined) => {
  if (!(flags & FLAGS.radio)) {
    return ['tick box', `It ${isOn(state || value) ? 'is' : 'isn’t'} ticked.`];
  }

  return state === undefined
    ? ['group of radio buttons', isOn(value) ? `The chosen one is ${quoted(value)}.` : 'None is chosen.']
    : ['radio button', `It ${isOn(state) ? 'is' : 'isn’t'} chosen.`];
};

const UNSHOWN = 'What it contains can’t be shown here.';

const contentsText = (value: PdfValue | undefined) => {
  const text = textOf(value);

  if (text) {
    return `It contains ${quoted(text)}.`;
  }

  return !value || value.type === 'string' || (value.type === 'array' && !value.items.length) ? 'It is empty.' : UNSHOWN;
};

const signatureText = (value: PdfValue | undefined) => {
  return value?.type === 'dictionary' ? 'It holds a signature, which isn’t checked here.' : value ? UNSHOWN : 'It hasn’t been signed.';
};

/** With `/Opt`, the value of a group of buttons is a place in that list, which has the text of each. */
const buttonValue = (value: PdfValue | undefined, options: PdfValue | undefined) => {
  const text = textOf(value);
  const option = options?.type === 'array' && !options.omitted && /^\d+$/.test(text) ? textOf(options.items[Number(text)]) : '';

  return option || text;
};

/** A choice can be stored as a code, with the text people see in `/Opt`. That text is given when only one option has the code. */
const choiceText = (value: PdfValue | undefined, options: PdfValue | undefined) => {
  const code = textOf(value);
  const chosen = (options?.type === 'array' && !options.omitted ? options.items : []).filter((option) => {
    return textOf(option.type === 'array' ? option.items[0] : option) === code;
  });
  const shown = code && chosen.length === 1 && chosen[0].type === 'array' ? textOf(chosen[0].items[1]) : '';

  return shown && shown !== code ? `It contains ${quoted(shown)}, stored as ${quoted(code)}.` : contentsText(value);
};

/** What a field is, and a sentence for what it contains. */
const fieldText = (type: string, flags: number, state: string | undefined, value?: PdfValue, options?: PdfValue) => {
  switch (type) {
    case 'Btn':
      return flags & FLAGS.pushButton ? ['button'] : buttonText(flags, buttonValue(value, options), state);
    case 'Ch':
      return [flags & FLAGS.combo ? 'choice field' : 'list', choiceText(value, options)];
    case 'Sig':
      return ['signature field', signatureText(value)];
    case 'Tx':
      return flags & FLAGS.password
        ? ['password field', 'What it contains isn’t repeated here.']
        : [flags & FLAGS.multiline ? 'text field with several lines' : 'text field', contentsText(value)];
    default:
      // Only a field that holds others can do without a type.
      return [state === undefined ? 'group of form fields' : 'form field'];
  }
};

/** What an opened field is, what it contains and whether people can change it. */
export const fieldSummary = (object: PdfObjectRecord, objects: Objects) => {
  const name = readName(object, objects);

  if (name === undefined) {
    return undefined;
  }

  const chain = withParents(object.value, objects);

  /** The field's own value for a key, or that of the nearest parent with one. */
  const inherited = (key: string) => {
    return chain
      .map((dictionary) => {
        return stored(dictionary, key, objects);
      })
      .find(Boolean);
  };

  const settings = inherited('Ff');
  const lastParent = stored(chain[chain.length - 1], 'Parent', objects);
  // Without all the flags, it could be a password field. They can also be in a parent that can't be read.
  const hasFlags = settings ? settings.type === 'number' : !lastParent || lastParent.type === 'dictionary';
  const flags = Number(textOf(settings));
  const state = hasSubtype(object, 'Widget') ? textOf(resolved(object.value, 'AS', objects)) : undefined;
  const [kind, contents] = fieldText(textOf(inherited('FT')), flags, state, inherited('V'), inherited('Opt'));

  return [
    `A ${kind} ${name ? `named ${quoted(name)}` : 'without a name'}.`,
    hasFlags ? contents : UNSHOWN,
    flags & FLAGS.readOnly && 'It is read-only, so readers won’t let people change it.',
    flags & FLAGS.required && 'It is required: it has to be filled in before the form is sent.',
  ]
    .filter(Boolean)
    .join(' ');
};
