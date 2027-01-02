import type { ContentToken } from './content-stream';
import type { PdfObjectRecord, PdfValue } from './types';

import { resolveValue } from './content-stream';
import { nameOf } from './font-encoding';
import { property, resolved } from './navigation';

type Objects = Map<string, PdfObjectRecord>;
const numberIn = (value: PdfValue | undefined, objects: Objects) => {
  const found = resolveValue(value, objects);

  return found?.type === 'number' ? found.value : NaN;
};

const itemsIn = (value: PdfValue | undefined, objects: Objects) => {
  const found = resolveValue(value, objects);

  return found?.type === 'array' ? found.items : undefined;
};

/** Reads a list of `first [width …]` and `first last width`, or nothing when it can't be read whole or is too long for the `budget`. */
const listedWidths = (items: (PdfValue | undefined)[], objects: Objects, budget: { codes: number }) => {
  const widths = new Map<number, number>();

  for (let at = 0; at < items.length;) {
    const first = numberIn(items[at], objects);
    const list = itemsIn(items[at + 1], objects);
    const count = list ? list.length : numberIn(items[at + 1], objects) - first + 1;

    if (!(first >= 0 && count >= 0 && count <= budget.codes)) {
      return undefined;
    }

    budget.codes -= count;

    for (let i = 0; i < count; i++) {
      widths.set(first + i, numberIn(list ? list[i] : items[at + 2], objects));
    }

    at += list ? 2 : 3;
  }

  return widths;
};

/** A font's widths as parts of `unit` times its size. Codes that aren't listed have the `standard` width. NaN is one that isn't known. */
export const codeWidths = (font: PdfValue, objects: Objects, budget: { codes: number }) => {
  const descendant = resolveValue(itemsIn(property(font, 'DescendantFonts'), objects)?.[0], objects);

  if (!descendant) {
    // Only a Type 3 font has a scale of its own.
    const matrix = itemsIn(property(font, 'FontMatrix'), objects);
    const listed = listedWidths([property(font, 'FirstChar'), property(font, 'Widths')], objects, budget);

    return { codeBytes: 1, listed, standard: NaN, unit: matrix ? numberIn(matrix[0], objects) : 0.001 };
  }

  const [list, width] = [property(descendant, 'W'), property(descendant, 'DW')];
  const listed = listedWidths(list ? (itemsIn(list, objects) ?? [list]) : [], objects, budget);

  // Other encodings can write downwards.
  const unit = nameOf(resolved(font, 'Encoding', objects)) === 'Identity-H' ? 0.001 : NaN;

  return { codeBytes: 2, listed, standard: width ? numberIn(width, objects) : 1000, unit };
};

const START = [1, 0, 0, 1, 0, 0];
const multiply = ([a, b, c, d, e, f]: number[], [A, B, C, D, E, F]: number[]) => {
  return [a * A + b * C, a * B + b * D, c * A + d * C, c * B + d * D, e * A + f * C + E, e * B + f * D + F];
};

/** Whether text at `start` goes on from `end`: same direction, size and baseline, and closer than a space. Distances are parts of the font size. */
const goesOn = (end: number[], start: number[]) => {
  const [a, b, c, d] = end;
  const [x, y] = [start[4] - end[4], start[5] - end[5]];
  const gap = (x * d - y * c) / (a * d - b * c);
  const rise = (y * a - x * b) / (a * d - b * c);
  const sameShape = Math.hypot(start[0] - a, start[1] - b, start[2] - c, start[3] - d) <= Math.hypot(a, b, c, d) / 1000;

  return sameShape && gap >= -0.15 && gap <= 0.1 && Math.abs(rise) <= 0.05;
};

const INITIAL = { charSpace: 0, leading: 0, matrix: START, rise: 0, size: NaN, stretch: 100, wordSpace: 0 };
/** Where text starts, with its direction and size. */
const place = (text: number[], { matrix, rise, size, stretch }: typeof INITIAL) => {
  return multiply([(size * stretch) / 100, 0, 0, size, 0, rise], multiply(text, matrix));
};

/** Operators whose last operand sets one value. */
const PARAMETERS = new Map(Object.entries({ TL: 'leading', Tc: 'charSpace', Tf: 'size', Ts: 'rise', Tw: 'wordSpace', Tz: 'stretch' }));

/** Follows where a stream draws text. A missing operand or width makes the position NaN, and no text goes on from there. */
export class TextPosition {
  private state = INITIAL;
  private readonly stack: (typeof INITIAL)[] = [];
  private line = START;
  private text = START;
  /** Where the last letter ended. */
  private end = START;
  private moved = false;
  /** Whether the text drawn since the last break has right-to-left letters. */
  private rightToLeft = false;
  read(operator = '', tokens: ContentToken[] = []) {
    const numbers = tokens.slice(0, -1).map((token) => {
      return token.kind === 'number' ? Number(token.text) : NaN;
    });
    const parameter = PARAMETERS.get(operator);

    if (parameter) {
      this.state = { ...this.state, [parameter]: numbers.at(-1) };
    } else if (operator === 'cm') {
      this.state = { ...this.state, matrix: multiply(numbers.slice(-6), this.state.matrix) };
    } else if (operator === 'q') {
      this.stack.push(this.state);
    } else if (operator === 'Q') {
      this.state = this.stack.pop() ?? INITIAL;
    } else {
      this.startLine(operator, numbers);
    }
  }
  /** Draws a string. Returns whether it goes on from the last: nothing moved it, or it moved to where the last letter ended. */
  draw(codes: { value: number }[], { codeBytes, listed, standard, unit }: ReturnType<typeof codeWidths>, rightToLeft = false) {
    const { charSpace, wordSpace } = this.state;
    const continues = this.followsOn(rightToLeft);
    let width = 0;
    let space = 0;

    for (let i = 0; i < codes.length; i += codeBytes) {
      const code = codeBytes === 1 ? codes[i].value : codes[i].value * 256 + codes[i + 1]?.value;

      width += listed ? (listed.get(code) ?? standard) : NaN;
      space += charSpace + (codeBytes === 1 && code === 32 ? wordSpace : 0);
    }

    this.advance(width * unit, space - charSpace);
    this.end = place(this.text, this.state);
    this.advance(0, charSpace);
    this.moved = false;

    return continues;
  }
  /** Moves along the line by a multiple of the font size and a length. */
  advance(sizes: number, space = 0) {
    this.text = multiply([1, 0, 0, 1, ((sizes * this.state.size + space) * this.state.stretch) / 100, 0], this.text);
  }
  private followsOn(rightToLeft: boolean) {
    const followsOn = !this.moved || (!rightToLeft && !this.rightToLeft && goesOn(this.end, place(this.text, this.state)));

    this.rightToLeft = rightToLeft || (followsOn && this.rightToLeft);

    return followsOn;
  }
  private startLine(operator: string, numbers: number[]) {
    const nextLine = ['T*', "'", '"'].includes(operator);
    const [x, y] = nextLine ? [0, -this.state.leading] : numbers.slice(-2);

    if (operator === 'TD') {
      this.state = { ...this.state, leading: -y };
    } else if (operator === '"') {
      this.state = { ...this.state, charSpace: numbers[1], wordSpace: numbers[0] };
    }

    if (operator === 'BT' || operator === 'Tm') {
      this.line = operator === 'BT' ? START : numbers.slice(-6);
    } else if (nextLine || operator === 'Td' || operator === 'TD') {
      this.line = multiply([1, 0, 0, 1, x, y], this.line);
    } else {
      return;
    }

    this.text = this.line;
    this.moved = true;
  }
}
