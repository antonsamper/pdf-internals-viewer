import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

import { SessionBookmarks } from '@/components/session-bookmarks';

it('counts saved places with a comma between thousands', () => {
  const bookmarks = Array.from({ length: 1200 }, (_, index) => {
    return { key: index + 1, label: `${index + 1} 0 obj`, note: '', selection: null };
  });
  const markup = renderToStaticMarkup(
    createElement(SessionBookmarks<null>, { bookmarks, onNote: vi.fn(), onRemove: vi.fn(), onUndo: vi.fn(), onVisit: vi.fn(), saved: true })
  );

  expect(markup).toMatch(/Saved places <span[^>]*>1,200<\/span>/);
});
