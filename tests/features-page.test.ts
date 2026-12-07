import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = (path: string) => {
  return readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');
};

const features = source('content/features-page.tsx');

// The labels are read from the component sources, so a new explorer section or search mode fails here until /features lists it.
const labels = (path: string, pattern: RegExp) => {
  return [...source(path).matchAll(pattern)].map(([, label]) => {
    return label!;
  });
};

describe('features page', () => {
  it('names every explorer section', () => {
    const sections = labels('components/workspace/explorer-pane.tsx', /\['\w+', \w+, '([^']+)'\]/g);

    expect(sections.length).toBeGreaterThan(5);
    for (const section of sections) {
      expect(features).toContain(section);
    }
  });

  it('describes every search mode', () => {
    const scopes = labels('components/search-scope-select.tsx', /label: '([^']+)', value:/g);

    expect(scopes.length).toBeGreaterThan(3);
    for (const scope of scopes) {
      expect(features).toContain(`<dt>${scope}</dt>`);
    }
  });
});
