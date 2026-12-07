import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = (path: string) => {
  return readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');
};

const features = source('content/features-page.tsx');

// The labels are read from the component sources, so a new explorer section or search mode fails here until /features lists it.
const labels = (text: string, pattern: RegExp) => {
  return [...text.matchAll(pattern)].map(([, label]) => {
    return label!;
  });
};

/** The source between `start` and the next `end`, so a label elsewhere in the file can't satisfy a check. */
const block = (text: string, start: string, end: string) => {
  const from = text.indexOf(start);

  expect(from, `${start} not found`).toBeGreaterThanOrEqual(0);

  return text.slice(from, text.indexOf(end, from));
};

describe('features page', () => {
  it('lists every explorer section, in order', () => {
    const sections = labels(
      block(source('components/workspace/explorer-pane.tsx'), 'const SECTIONS', '] as const;'),
      /\[\s*'\w+',\s*\w+,\s*'([^']+)'\s*\]/g
    );
    const entry = block(features, '<dt>Explorer sections</dt>', '</dd>').replace(/\s+/g, ' ');
    const listed = entry
      .slice(entry.indexOf('<dd>') + 4, entry.indexOf('.'))
      .trim()
      .split(/, | and /);

    expect(sections.length).toBeGreaterThan(5);
    expect(listed).toEqual(sections);
  });

  it('describes every search mode', () => {
    const scopes = labels(block(source('components/search-scope-select.tsx'), 'const scopes', '];'), /label: '([^']+)'/g);

    expect(scopes.length).toBeGreaterThan(3);
    for (const scope of scopes) {
      expect(features).toContain(`<dt>${scope}</dt>`);
    }
  });
});
