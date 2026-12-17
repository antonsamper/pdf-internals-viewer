import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { AttachmentGapNote, DownloadLimitText } from '@/components/attachment-gap-note';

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

const note = (gaps: string[]) => {
  return text(
    renderToStaticMarkup(
      createElement(AttachmentGapNote, {
        gaps,
        onNavigate: () => {
          return undefined;
        },
      })
    )
  );
};

describe('attachment gap note', () => {
  it('names one object', () => {
    expect(note(['1 0'])).toBe(
      'Attachments may be missing. Part of object 1 0 obj is past the inspection limit, and files stored there directly aren&#x27;t listed.'
    );
  });

  it('joins several objects and counts those past the first five', () => {
    expect(note(['1 0', '2 0'])).toContain('Parts of objects 1 0 obj and 2 0 obj are past the inspection limit');
    expect(note(['1 0', '2 0', '3 0'])).toContain('Parts of objects 1 0 obj, 2 0 obj and 3 0 obj are past');
    expect(note(['1 0', '2 0', '3 0', '4 0', '5 0', '6 0', '7 0'])).toContain(
      'Parts of objects 1 0 obj, 2 0 obj, 3 0 obj, 4 0 obj, 5 0 obj and 2 more are past'
    );
  });
});

describe('download limit note', () => {
  it('gives the row limit', () => {
    expect(text(renderToStaticMarkup(createElement(DownloadLimitText)))).toBe(
      'Downloads may be missing from this file. The download list stops at 200,000 entries, and attachments and fonts found after that aren&#x27;t listed.'
    );
  });
});
