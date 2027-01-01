import { ContentLexer } from './content-stream.ts';
import { MAX_PAGE_DRAWS } from './limits.ts';

/** The part of a transformation matrix that sets size, rotation and slant. The offset is left out, as it only sets the place. */
export type Transform = [a: number, b: number, c: number, d: number];

export interface ContentDraws {
  /** The images and forms that `Do` draws, by resource name. */
  draws: { matrix: Transform; name: string }[];
  /** False when some of the content couldn't be read. Nothing is listed then. */
  complete: boolean;
}

/** `inner` applied first, then `outer`. */
export const transformed = ([a, b, c, d]: Transform, outer: Transform): Transform => {
  return [a * outer[0] + b * outer[2], a * outer[1] + b * outer[3], c * outer[0] + d * outer[2], c * outer[1] + d * outer[3]];
};

/** Follows the instructions that change or use the matrix. */
class DrawReader {
  readonly draws: ContentDraws['draws'] = [];
  private matrix: Transform = [1, 0, 0, 1];
  private readonly saved: Transform[] = [];
  /** Returns false when the draws after this instruction can't be known. */
  follow(operator: string, operands: string[], lexer: ContentLexer): boolean {
    switch (operator) {
      case 'q':
        this.saved.push(this.matrix);

        return true;
      case 'Q':
        this.matrix = this.saved.pop() ?? this.matrix;

        return true;
      case 'cm':
        return this.transform(operands.slice(-6).map(Number));
      case 'Do':
        return this.draw(operands.at(-1) ?? '');
      case 'BI':
        return lexer.skipInlineImage();
      default:
        return true;
    }
  }
  private transform(numbers: number[]) {
    this.matrix = transformed(numbers.slice(0, 4) as Transform, this.matrix);

    // A name or a string among the operands isn't a number either.
    return numbers.length === 6 && numbers.every(Number.isFinite);
  }
  private draw(name: string) {
    this.draws.push({ matrix: this.matrix, name });

    return this.draws.length <= MAX_PAGE_DRAWS;
  }
}

/** Every image and form that content draws, with its matrix from the start of the content. */
export const contentDraws = (text: string): ContentDraws => {
  const lexer = new ContentLexer(text);
  const reader = new DrawReader();
  let operands: string[] = [];

  for (let token = lexer.next(); token; token = lexer.next()) {
    if (token.kind !== 'operator') {
      operands.push(token.text);
    } else if (reader.follow(token.text, operands, lexer)) {
      operands = [];
    } else {
      return { complete: false, draws: [] };
    }
  }

  return lexer.incomplete() ? { complete: false, draws: [] } : { complete: true, draws: reader.draws };
};
