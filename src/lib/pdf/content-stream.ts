import type { PageListing } from './exploration-trail';
import type { PdfObjectRecord, PdfValue } from './types';

import { hasSubtype, indexedProperty, property, resourceScopes } from './navigation.ts';
/** Lex PDF operands as complete values so strings, arrays and comments cannot invent operators. */
export const contentInstructions = function contentInstructions(
  text: string,
  limit = 1500
): {
  instructions: ContentInstruction[];
  incomplete: boolean;
} {
  const lexer = new ContentLexer(text);
  const instructions: ContentInstruction[] = [];
  let operands: ContentToken[] = [];

  for (let tokenCount = 0; tokenCount < 5000 && instructions.length < limit; tokenCount++) {
    const token = lexer.next();

    if (!token) {
      break;
    }

    if (token.kind !== 'operator') {
      operands.push(token);
      continue;
    }

    if (token.text === 'BI') {
      instructions.push(inlineImageInstruction(operands, token, text.length));

      return { incomplete: true, instructions };
    }

    instructions.push(operatorInstruction(operands, token));
    operands = [];
  }

  if (operands.length && instructions.length < limit) {
    instructions.push(trailingOperandsInstruction(operands));
  }

  return {
    incomplete: lexer.incomplete() || operands.length > 0,
    instructions,
  };
};

const operatorInstruction = function operatorInstruction(operands: ContentToken[], token: ContentToken): ContentInstruction {
  return {
    end: token.end,
    operator: token.text,
    start: operands[0]?.start ?? token.start,
    tokens: [...operands, token],
  };
};

const inlineImageInstruction = function inlineImageInstruction(
  operands: ContentToken[],
  token: ContentToken,
  end: number
): ContentInstruction {
  return {
    ...operatorInstruction(operands, token),
    end,
    warning:
      'The instruction view stops at inline image data because it cannot interpret those bytes. Use Decoded byte text to inspect the remaining bytes.',
  };
};

const trailingOperandsInstruction = function trailingOperandsInstruction(operands: ContentToken[]): ContentInstruction {
  return {
    end: operands[operands.length - 1].end,
    start: operands[0].start,
    tokens: operands,
    warning: 'Trailing operands have no complete operator.',
  };
};

/** Reads one complete operand or operator at a time and records whether any value was left unterminated. */
export class ContentLexer {
  private cursor = 0;
  private malformed = false;
  private readonly text: string;
  constructor(text: string) {
    this.text = text;
  }
  /** Skip whitespace and comments, then read the next token, if any. */
  next(): ContentToken | undefined {
    this.skip();

    return this.cursor < this.text.length ? this.value() : undefined;
  }
  /** Goes past the inline image whose `BI` was just read. Returns false when it can't tell where the image ends. */
  skipInlineImage(): boolean {
    const start = this.cursor;
    let token = this.next();

    while (token && token.text !== 'ID') {
      token = this.next();
    }

    // ASCII85 data can have EI at the end of a line, and ends with a marker of its own.
    const ascii85 = /\/(?:A85|ASCII85Decode)\b/.test(this.text.slice(start, this.cursor));
    const from = ascii85 ? this.text.indexOf('~>', this.cursor) : this.cursor + 1;
    // Image data can hold these letters too. Only 15 characters of plain text after them, or the end, show that the image ends there.
    const end = token && from >= 0 ? /EI(?:([\0\s](?:[\t\n\f\r -~]{15}|[\t\n\f\r -~]{0,14}$)|$)|[\0\s])/.exec(this.text.slice(from)) : null;

    this.cursor = end ? from + end.index + 2 : this.text.length;

    return end?.[1] !== undefined;
  }
  incomplete(): boolean {
    return this.malformed || this.cursor < this.text.length;
  }
  private skip() {
    while (this.cursor < this.text.length) {
      if (whitespace(this.text[this.cursor])) {
        this.cursor++;
      } else if (this.text[this.cursor] === '%') {
        this.skipComment();
      } else {
        break;
      }
    }
  }
  private skipComment() {
    while (this.cursor < this.text.length && !/[\r\n]/.test(this.text[this.cursor])) {
      this.cursor++;
    }
  }
  private value(): ContentToken {
    const start = this.cursor;
    const kind = this.readValue(this.text[this.cursor++], start);

    return { end: this.cursor, kind, start, text: this.text.slice(start, this.cursor) };
  }
  private readValue(char: string, start: number): ContentToken['kind'] {
    if (char === '(') {
      this.readString();
    } else if (char === '[') {
      this.readContainer(']');
    } else if (char === '<' && this.text[this.cursor] === '<') {
      this.cursor++;
      this.readContainer('>>');
    } else if (char === '<') {
      this.readHexString();
    } else {
      this.skipRegular();

      return char === '/' ? 'name' : bareTokenKind(this.text.slice(start, this.cursor));
    }

    return 'value';
  }
  private readString() {
    let depth = 1;

    while (this.cursor < this.text.length && depth) {
      const next = this.text[this.cursor++];

      if (next === '\\') {
        this.skipEscape();
      } else if (next === '(') {
        depth++;
      } else if (next === ')') {
        depth--;
      }
    }

    if (depth) {
      this.malformed = true;
    }
  }
  private skipEscape() {
    if (this.text[this.cursor] === '\r' && this.text[this.cursor + 1] === '\n') {
      this.cursor += 2;
    } else if (this.cursor < this.text.length) {
      this.cursor++;
    }
  }
  private readContainer(close: string) {
    // Iteration uses an explicit stack; hostile deeply nested values cannot overflow the call stack.
    const closes = [close];

    while (this.cursor < this.text.length && closes.length) {
      this.skip();
      this.readContainerPart(closes);
    }

    if (closes.length) {
      this.malformed = true;
    }
  }
  private readContainerPart(closes: string[]) {
    const close = closes[closes.length - 1];

    if (this.text.startsWith(close, this.cursor)) {
      this.cursor += close.length;
      closes.pop();
    } else if (this.text[this.cursor] === '[') {
      closes.push(']');
      this.cursor++;
    } else if (this.text.startsWith('<<', this.cursor)) {
      closes.push('>>');
      this.cursor += 2;
    } else if (this.cursor < this.text.length) {
      this.value();
    }
  }
  private readHexString() {
    while (this.cursor < this.text.length && this.text[this.cursor] !== '>') {
      this.cursor++;
    }

    if (this.cursor === this.text.length) {
      this.malformed = true;
    } else {
      this.cursor++;
    }
  }
  private skipRegular() {
    while (this.cursor < this.text.length && !delimiter(this.text[this.cursor])) {
      this.cursor++;
    }
  }
}
const bareTokenKind = function bareTokenKind(raw: string): ContentToken['kind'] {
  if (isNumberToken(raw)) {
    return 'number';
  }

  return /^(true|false|null)$/.test(raw) ? 'value' : 'operator';
};

/**
 * An optional sign, then ASCII digits with at most one decimal point and at least one digit.
 * A single pass: a pattern like `\d+\.?\d*` backtracks quadratically on a long digit run that ends in a letter.
 */
export const isNumberToken = function isNumberToken(raw: string): boolean {
  let digits = 0;
  let point = false;

  for (let index = raw[0] === '+' || raw[0] === '-' ? 1 : 0; index < raw.length; index++) {
    const code = raw.charCodeAt(index);

    if (code >= 48 && code <= 57) {
      digits++;
    } else if (code === 46 && !point) {
      point = true;
    } else {
      return false;
    }
  }

  return digits > 0;
};

export const resolveValue = function resolveValue(
  value: PdfValue | undefined,
  objects: Map<string, PdfObjectRecord>
): PdfValue | undefined {
  const seen = new Set<string>();

  while (value?.type === 'reference') {
    if (seen.has(value.ref)) {
      return undefined;
    }

    seen.add(value.ref);
    value = objects.get(value.ref)?.value;
  }

  return value;
};

/** The references a value lists, looking inside arrays nested directly in it but not into the objects it references. */
const listedReferences = function listedReferences(value: PdfValue | undefined): string[] {
  const references: string[] = [];
  const pending = value ? [value] : [];

  for (let next = pending.pop(); next; next = pending.pop()) {
    if (next.type === 'reference') {
      references.push(next.ref);
    } else if (next.type === 'array') {
      for (const item of next.items) {
        pending.push(item);
      }
    }
  }

  return references;
};

/**
 * The objects that lead to a content stream from the given references, the stream included. One walk reads each object once,
 * recording which objects list it, then traces the stream back through those lists.
 */
const referencesReaching = function referencesReaching(id: string, starts: string[], objects: Map<string, PdfObjectRecord>): Set<string> {
  const owners = new Map<string, Set<string>>();
  const visited = new Set<string>();
  const pending = [...starts];

  for (let ref = pending.pop(); ref !== undefined; ref = pending.pop()) {
    if (ref === id || visited.has(ref)) {
      continue;
    }

    visited.add(ref);

    for (const child of listedReferences(objects.get(ref)?.value)) {
      owners.set(child, (owners.get(child) ?? new Set()).add(ref));
      pending.push(child);
    }
  }

  const reaching = new Set([id]);

  for (const ref of reaching) {
    for (const owner of owners.get(ref) ?? []) {
      reaching.add(owner);
    }
  }

  return reaching;
};

/**
 * Which pages reach a content stream through their `/Contents`, by index. A `/Contents` entry may be an indirect array, and
 * pages can share those arrays or list one many times, so the pages share one walk.
 */
const pagesDrawing = function pagesDrawing(id: string, pages: string[], objects: Map<string, PdfObjectRecord>): boolean[] {
  const roots = new Map<string, string[]>();

  for (const page of new Set(pages)) {
    const value = objects.get(page)?.value;

    roots.set(page, value ? listedReferences(property(value, 'Contents')) : []);
  }

  const reaching = referencesReaching(id, [...roots.values()].flat(), objects);

  return pages.map((page) => {
    return (roots.get(page) ?? []).some((ref) => {
      return reaching.has(ref);
    });
  });
};

export const resourceContexts = function resourceContexts(
  object: PdfObjectRecord,
  objects: Map<string, PdfObjectRecord>,
  pages: string[],
  contextPage?: PageListing
): ResourceContext[] {
  if (hasSubtype(object, 'Form')) {
    const own = property(object.value, 'Resources');

    if (own) {
      return [
        {
          id: object.id,
          label: `Form ${object.id} resources`,
          path: ['/Resources'],
          resources: own,
        },
      ];
    }

    // A nearest page in the navigation trail does not prove the resource scope of
    // an invocation through nested forms. Never guess at a missing form dictionary.
    return [
      {
        id: 'unknown-form',
        label: 'Form invocation context unknown',
        path: [],
      },
    ];
  }

  const drawing = pagesDrawing(object.id, pages, objects);
  const scopeOf = resourceScopes(objects);
  const listed = new Set<string>();
  const contexts = pages.flatMap((id, index) => {
    const page = objects.get(id);

    // A page listed more than once has the same resources each time, so it's offered once.
    if (!page || !drawing[index] || listed.has(id)) {
      return [];
    }

    listed.add(id);

    return [
      {
        id,
        label: `Page ${id === contextPage?.id ? contextPage.number : index + 1} resources`,
        path: ['/Resources'],
        resources: scopeOf(page)?.value,
      },
    ];
  });

  if (contextPage) {
    contexts.sort((a, b) => {
      return Number(b.id === contextPage.id) - Number(a.id === contextPage.id);
    });
  }

  return contexts;
};

export const explainInstruction = function explainInstruction(instruction: ContentInstruction): string {
  if (instruction.warning) {
    return instruction.warning;
  }

  if (
    instruction.operator === 'Tf' &&
    instruction.tokens.length === 3 &&
    instruction.tokens[0].kind === 'name' &&
    instruction.tokens[1].kind === 'number'
  ) {
    return `Select font ${instruction.tokens[0].text} at size ${instruction.tokens[1].text}.`;
  }

  return explanations.get(instruction.operator ?? '') ?? 'Unknown or unsupported operator; inspect the decoded bytes.';
};

export const resourceCategory = function resourceCategory(
  operator: string | undefined,
  operandIndex: number,
  operandCount: number
): string | undefined {
  const resource = resourceOperands.get(operator ?? '');

  if (!resource) {
    return undefined;
  }

  const index = resource.operand === 'last' ? operandCount - 1 : resource.operand;

  return operandIndex === index ? resource.category : undefined;
};

/** The operand that names a resource for each operator that uses one. Operators come from the document, so look them up in a Map. */
const resourceOperands = new Map<string, { category: string; operand: number | 'last' }>([
  ['Tf', { category: 'Font', operand: 0 }],
  ['Do', { category: 'XObject', operand: 0 }],
  ['gs', { category: 'ExtGState', operand: 0 }],
  ['sh', { category: 'Shading', operand: 0 }],
  ['cs', { category: 'ColorSpace', operand: 0 }],
  ['CS', { category: 'ColorSpace', operand: 0 }],
  ['scn', { category: 'Pattern', operand: 'last' }],
  ['SCN', { category: 'Pattern', operand: 'last' }],
  ['BDC', { category: 'Properties', operand: 1 }],
  ['DP', { category: 'Properties', operand: 1 }],
]);

/** Resolved category dictionaries by resource dictionary, for each objects map, so each token's lookup skips the reference chain. */
const resourceGroups = new WeakMap<Map<string, PdfObjectRecord>, WeakMap<PdfValue, Map<string, PdfValue | undefined>>>();

const resourceGroup = (resources: PdfValue | undefined, category: string, objects: Map<string, PdfObjectRecord>) => {
  if (!resources) {
    return undefined;
  }

  const byResources = resourceGroups.get(objects) ?? new WeakMap<PdfValue, Map<string, PdfValue | undefined>>();
  const byCategory = byResources.get(resources) ?? new Map<string, PdfValue | undefined>();

  resourceGroups.set(objects, byResources);
  byResources.set(resources, byCategory);
  if (!byCategory.has(category)) {
    const dictionary = resolveValue(resources, objects);

    byCategory.set(category, resolveValue(dictionary && indexedProperty(dictionary, category), objects));
  }

  return byCategory.get(category);
};

export const namedResource = function namedResource(
  context: Pick<ResourceContext, 'resources'> | undefined,
  category: string,
  name: string,
  objects: Map<string, PdfObjectRecord>
):
  | {
      value: PdfValue;
      id?: string;
    }
  | undefined {
  const group = resourceGroup(context?.resources, category, objects);
  const decodedName = name.replace(/^\//, '').replace(/#([\da-f]{2})/gi, (_, hex: string) => {
    return String.fromCharCode(parseInt(hex, 16));
  });
  const entry = group && indexedProperty(group, decodedName);

  if (!entry) {
    return undefined;
  }

  return {
    value: entry,
    ...(entry.type === 'reference' && objects.has(entry.ref) ? { id: entry.ref } : {}),
  };
};

export interface ContentToken {
  text: string;
  start: number;
  end: number;
  kind: 'name' | 'number' | 'value' | 'operator';
}
export interface ContentInstruction {
  start: number;
  end: number;
  tokens: ContentToken[];
  operator?: string;
  warning?: string;
}
const whitespace = (char: string) => {
  return char === '\0' || /[\t\n\f\r ]/.test(char);
};

const delimiter = (char: string) => {
  return !char || whitespace(char) || /[()[\]<>/%]/.test(char);
};

export interface ResourceContext {
  id: string;
  label: string;
  resources?: PdfValue;
  path: string[];
}
/** Operators come from the document, so look them up in a Map: a plain object would answer `__proto__` or `toString` with an inherited property. */
const explanations = new Map<string, string>([
  ['"', 'Set spacing, move to the next line and show text.'],
  ["'", 'Move to the next line and show text.'],
  ['B', 'Fill and stroke the path.'],
  ['B*', 'Fill using even-odd, then stroke.'],
  ['BDC', 'Begin marked content with properties.'],
  ['BI', 'Begin inline image data.'],
  ['BMC', 'Begin marked content.'],
  ['BT', 'Begin a text object.'],
  ['BX', 'Begin a compatibility section.'],
  ['CS', 'Set stroke colour space.'],
  ['DP', 'Mark a point with properties.'],
  ['Do', 'Paint an image or form XObject.'],
  ['EMC', 'End marked content.'],
  ['ET', 'End the text object.'],
  ['EX', 'End a compatibility section.'],
  ['F', 'Fill the path using the nonzero rule.'],
  ['G', 'Set stroke grey.'],
  ['J', 'Set the line cap style.'],
  ['K', 'Set stroke CMYK colour.'],
  ['M', 'Set the miter limit.'],
  ['MP', 'Mark a point in the content.'],
  ['Q', 'Restore the graphics state.'],
  ['RG', 'Set stroke RGB colour.'],
  ['S', 'Stroke the path.'],
  ['SC', 'Set stroke colour.'],
  ['SCN', 'Set stroke colour or pattern.'],
  ['T*', 'Move to the next text line.'],
  ['TD', 'Move the text position and set line spacing (leading).'],
  ['TJ', 'Draw each string in order, using the numbers to adjust spacing without adding characters.'],
  ['TL', 'Set the spacing between text lines (leading).'],
  ['Tc', 'Set character spacing.'],
  ['Td', 'Move the text position.'],
  ['Tf', 'Select a font and size.'],
  ['Tj', 'Show a text string using the current font encoding.'],
  ['Tm', 'Set the text matrix.'],
  ['Tr', 'Set text rendering mode.'],
  ['Ts', 'Set the vertical offset of text from its baseline (text rise).'],
  ['Tw', 'Set word spacing.'],
  ['Tz', 'Set horizontal text scaling.'],
  ['W', 'Clip using the nonzero rule.'],
  ['W*', 'Clip using the even-odd rule.'],
  ['b', 'Close, fill and stroke the path.'],
  ['b*', 'Close, fill using even-odd, then stroke.'],
  ['c', 'Add a cubic Bézier curve.'],
  [
    'cm',
    'Combine this matrix with the current transformation matrix to change the coordinate system (for example, scale, rotate, or move it).',
  ],
  ['cs', 'Set fill colour space.'],
  ['d', 'Set the dash pattern.'],
  ['f', 'Fill the path using the nonzero rule.'],
  ['f*', 'Fill the path using the even-odd rule.'],
  ['g', 'Set fill grey.'],
  ['gs', 'Apply an extended graphics state resource.'],
  ['h', 'Close the current subpath.'],
  ['i', 'Set flatness tolerance.'],
  ['j', 'Set the line join style.'],
  ['k', 'Set fill CMYK colour.'],
  ['l', 'Add a line segment.'],
  ['m', 'Begin a path at this point.'],
  ['n', 'End the path without painting.'],
  ['q', 'Save the graphics state.'],
  ['re', 'Append a rectangle to the path.'],
  ['rg', 'Set fill RGB colour.'],
  ['ri', 'Set rendering intent.'],
  ['s', 'Close and stroke the path.'],
  ['sc', 'Set fill colour.'],
  ['scn', 'Set fill colour or pattern.'],
  ['sh', 'Paint a shading resource.'],
  ['v', 'Add a curve with the first control point at the current point.'],
  ['w', 'Set line width.'],
  ['y', 'Add a curve with the final control point at its endpoint.'],
]);
