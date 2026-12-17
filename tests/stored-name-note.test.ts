import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { StoredNameNote } from '@/components/stored-name-note';

/** The text of rendered markup. React escapes `<` in text, so every `<` opens a tag. */
const text = (markup: string) => {
  let inTag = false;
  let visible = '';

  for (const character of markup) {
    if (character === '<' || character === '>') {
      inTag = character === '<';
    } else if (!inTag) {
      visible += character;
    }
  }

  return visible;
};

describe('stored name note', () => {
  it('labels the name as cleaned and shows the stored name with hidden characters as code points', () => {
    const markup = renderToStaticMarkup(createElement(StoredNameNote, { storedName: 'report\u202etxt  .exe' }));

    expect(text(markup)).toBe('Name cleaned for saving. Decoded stored name: “report⟨U+202E⟩txt  .exe”');
    // Runs of spaces would collapse without preserved whitespace and look like the cleaned name.
    expect(markup).toContain('whitespace-pre-wrap');
    // Right-to-left letters in the name would otherwise reorder the quotes and punctuation around it.
    expect(markup).toContain('<bdi');
  });
});
