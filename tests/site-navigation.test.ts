import { describe, expect, it } from 'vitest';

import type { SitePath } from '../src/lib/site-content';

import { SITE_PAGES } from '../src/lib/site-content';
import { CONTENT_GROUPS, contentType, navigationLabel, relatedPages } from '../src/lib/site-navigation';

const linkedPaths = () => {
  return CONTENT_GROUPS.flatMap((group) => {
    return group.items.map(([href]) => {
      return href;
    });
  });
};

const pathsExceptHome = SITE_PAGES.map((page) => {
  return page.path;
}).filter((path) => {
  return path !== '/';
});

const groupOf = (prefix: string) => {
  return CONTENT_GROUPS.filter((group) => {
    return group.items.some(([href]) => {
      return href.startsWith(prefix);
    });
  }).map((group) => {
    return group.label;
  });
};

const headings = (path: SitePath) => {
  return relatedPages(path).map((page) => {
    return page.heading;
  });
};

describe('site navigation groups', () => {
  it('lists the groups in reading order', () => {
    expect(
      CONTENT_GROUPS.map((group) => {
        return group.label;
      })
    ).toEqual(['Overview', 'Guides', 'Examples', 'Reference']);
  });

  it('links every public page except home exactly once', () => {
    expect(linkedPaths().toSorted()).toEqual(pathsExceptHome.toSorted());
  });

  it('gives every link a distinct, non-empty label', () => {
    const labels = CONTENT_GROUPS.flatMap((group) => {
      return group.items.map(([, label]) => {
        return label;
      });
    });

    expect(labels.every(Boolean)).toBe(true);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('puts guides and examples under their own groups', () => {
    expect(groupOf('/guides/')).toEqual(['Guides']);
    expect(groupOf('/examples/')).toEqual(['Examples']);
  });
});

describe('navigationLabel', () => {
  it('uses the navigation label for the breadcrumb of a linked page', () => {
    expect(navigationLabel('/guide')).toBe('Getting started');
    expect(navigationLabel('/examples/opening-action')).toBe('PDF actions and OpenAction');
    expect(navigationLabel('/limitations')).toBe('Supported features and limitations');
  });

  it('matches each linked page to its own label', () => {
    for (const group of CONTENT_GROUPS) {
      for (const [href, label] of group.items) {
        expect(navigationLabel(href)).toBe(label);
      }
    }
  });

  it('falls back to the site name for the home page', () => {
    expect(navigationLabel('/')).toBe('PDF Internals');
  });
});

describe('contentType', () => {
  it('names the kind of page in the singular', () => {
    expect(contentType('/about')).toBe('Overview');
    expect(contentType('/guide')).toBe('Guide');
    expect(contentType('/guides/decode-pdf-streams')).toBe('Guide');
    expect(contentType('/examples')).toBe('Example');
    expect(contentType('/examples/large-pdf')).toBe('Example');
    expect(contentType('/privacy')).toBe('Reference');
  });

  it('treats the unlinked home page as an overview', () => {
    expect(contentType('/')).toBe('Overview');
  });
});

describe('relatedPages', () => {
  it('returns the related pages in order with their headings', () => {
    expect(headings('/about')).toEqual([
      'Who is PDF Internals for?',
      'Why use a PDF inspector instead of a PDF viewer?',
      'How to inspect a PDF in your browser',
    ]);
    expect(
      relatedPages('/guides/search-bookmark-compare').map((page) => {
        return page.path;
      })
    ).toEqual(['/examples/find-text-source', '/guides/inspect-pdf-objects', '/privacy']);
  });

  it('suggests three other existing pages for every page except home', () => {
    for (const path of pathsExceptHome) {
      const related = relatedPages(path);
      const paths = related.map((page) => {
        return page.path;
      });

      expect(related).toHaveLength(3);
      expect(related.every(Boolean)).toBe(true);
      expect(paths).not.toContain(path);
      expect(paths).not.toContain('/');
      expect(new Set(paths).size).toBe(3);
    }
  });

  it('suggests nothing for the home page', () => {
    expect(relatedPages('/')).toEqual([]);
  });
});
