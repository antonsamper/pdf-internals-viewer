import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import type { SitePage } from '../src/lib/site-content';

import { ALL_SAMPLES, EXAMPLE_SAMPLES, SAMPLES, SITE_PAGES, SITE_URL, pageHead, sitePage, structuredData } from '../src/lib/site-content';

const graph = (path: string) => {
  return structuredData(sitePage(path)!)['@graph'] as Array<Record<string, unknown>>;
};

const node = (path: string, type: string) => {
  return graph(path).find((item) => {
    return item['@type'] === type;
  });
};

const trail = (path: string) => {
  return (node(path, 'BreadcrumbList')!.itemListElement as Array<{ item: string; name: string; position: number }>).map(
    ({ item, name, position }) => {
      return [position, name, item];
    }
  );
};

const references = (value: unknown): string[] => {
  if (Array.isArray(value)) {
    return value.flatMap(references);
  }

  if (value && typeof value === 'object') {
    const entries = Object.entries(value);

    if (entries.length === 1 && entries[0][0] === '@id') {
      return [entries[0][1] as string];
    }

    return entries.flatMap(([, child]) => {
      return references(child);
    });
  }

  return [];
};

const metaContent = (head: string, attribute: string) => {
  return head.match(new RegExp(`<meta (?:name|property)="${attribute}" content="([^"]*)" />`))?.[1];
};

const schemaScript = (head: string) => {
  return head.match(/<script type="application\/ld\+json" id="site-schema">([\s\S]*?)<\/script>/)?.[1];
};

const tricky = {
  ...sitePage('/about')!,
  description: 'Quotes "here" & <b>there</b>',
  title: 'A </script> & "title"',
} as unknown as SitePage;

describe('sitePage', () => {
  it('finds a page by its clean path', () => {
    expect(sitePage('/guide')?.heading).toBe('How to inspect a PDF in your browser');
  });

  it('ignores a trailing slash or an .html extension', () => {
    expect(sitePage('/guide/')?.path).toBe('/guide');
    expect(sitePage('/guide.html')?.path).toBe('/guide');
    expect(sitePage('/examples/large-pdf.html')?.path).toBe('/examples/large-pdf');
  });

  it('treats an empty path or a slash as the home page', () => {
    expect(sitePage('')?.path).toBe('/');
    expect(sitePage('/')?.path).toBe('/');
  });

  it('finds nothing for unknown paths', () => {
    expect(sitePage('/missing')).toBeUndefined();
    expect(sitePage('/guides.html/decode-pdf-streams')).toBeUndefined();
    expect(sitePage('/guides')).toBeUndefined();
  });
});

describe('public page structured data', () => {
  it('uses the schema.org vocabulary', () => {
    expect(structuredData(sitePage('/')!)['@context']).toBe('https://schema.org');
  });

  it('lists the site, author, app, source code and page on the home page, with no breadcrumbs', () => {
    expect(
      graph('/').map((item) => {
        return item['@type'];
      })
    ).toEqual(['WebSite', 'Person', 'WebApplication', 'SoftwareSourceCode', 'WebPage']);
  });

  it('describes the site, its author, the app and its source code', () => {
    expect(graph('/').slice(0, 4)).toEqual([
      {
        '@id': 'https://pdf-internals-viewer.pages.dev/#website',
        '@type': 'WebSite',
        name: 'PDF Internals',
        url: 'https://pdf-internals-viewer.pages.dev/',
      },
      {
        '@id': 'https://pdf-internals-viewer.pages.dev/#author',
        '@type': 'Person',
        name: 'Anton Samper',
        url: 'https://github.com/antonsamper',
      },
      {
        '@id': 'https://pdf-internals-viewer.pages.dev/#application',
        '@type': 'WebApplication',
        applicationCategory: 'DeveloperApplication',
        author: { '@id': 'https://pdf-internals-viewer.pages.dev/#author' },
        description: sitePage('/')!.description,
        isAccessibleForFree: true,
        name: 'PDF Internals',
        operatingSystem: 'Web browser',
        url: 'https://pdf-internals-viewer.pages.dev/',
      },
      {
        '@id': 'https://pdf-internals-viewer.pages.dev/#source',
        '@type': 'SoftwareSourceCode',
        codeRepository: 'https://github.com/antonsamper/pdf-internals-viewer',
        license: 'https://github.com/antonsamper/pdf-internals-viewer/blob/main/LICENSE',
        name: 'PDF Internals source code',
        targetProduct: { '@id': 'https://pdf-internals-viewer.pages.dev/#application' },
      },
    ]);
  });

  it('describes the same site, author, app and source code on every page', () => {
    for (const page of SITE_PAGES) {
      expect(graph(page.path).slice(0, 4)).toEqual(graph('/').slice(0, 4));
    }
  });

  it('describes each page with its own address, title and description', () => {
    expect(node('/privacy', 'WebPage')).toEqual({
      '@id': `${SITE_URL}/privacy#page`,
      '@type': 'WebPage',
      about: { '@id': `${SITE_URL}/#application` },
      description: sitePage('/privacy')!.description,
      isPartOf: { '@id': `${SITE_URL}/#website` },
      name: sitePage('/privacy')!.title,
      url: `${SITE_URL}/privacy`,
    });
  });

  it('points every reference at a node in the same graph', () => {
    for (const page of SITE_PAGES) {
      const nodes = graph(page.path);
      const ids = nodes.map((item) => {
        return item['@id'];
      });
      const referenced = references(
        nodes.map(({ '@id': _id, ...rest }) => {
          return rest;
        })
      );

      expect(referenced.length).toBeGreaterThanOrEqual(4);
      expect(new Set(ids).size).toBe(ids.length);
      for (const id of referenced) {
        expect(ids).toContain(id);
      }
    }
  });

  it('describes the home page as a web page without breadcrumbs', () => {
    expect(node('/', 'WebPage')).toMatchObject({ '@id': `${SITE_URL}/#page`, name: sitePage('/')!.title });
    expect(node('/', 'BreadcrumbList')).toBeUndefined();
  });

  it('gives the breadcrumb list its own id and list items', () => {
    expect(node('/guides/decode-pdf-streams', 'BreadcrumbList')).toEqual({
      '@id': `${SITE_URL}/guides/decode-pdf-streams#breadcrumbs`,
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', item: `${SITE_URL}/`, name: 'PDF Internals', position: 1 },
        { '@type': 'ListItem', item: `${SITE_URL}/guide`, name: 'Guide', position: 2 },
        {
          '@type': 'ListItem',
          item: `${SITE_URL}/guides/decode-pdf-streams`,
          name: sitePage('/guides/decode-pdf-streams')!.heading,
          position: 3,
        },
      ],
    });
  });

  it('gives overview pages a two-step breadcrumb and no article details', () => {
    const page = node('/who-its-for', 'WebPage');

    expect(page).not.toHaveProperty('author');
    expect(page).not.toHaveProperty('dateModified');
    expect(trail('/who-its-for')).toEqual([
      [1, 'PDF Internals', `${SITE_URL}/`],
      [2, sitePage('/who-its-for')!.heading, `${SITE_URL}/who-its-for`],
    ]);
  });

  it('keeps the guide and examples indexes as plain web pages', () => {
    for (const path of ['/guide', '/examples']) {
      expect(node(path, 'WebPage')).not.toHaveProperty('dateModified');
      expect(node(path, 'TechArticle')).toBeUndefined();
      expect(trail(path)).toHaveLength(2);
    }
  });

  it('marks guides as authored articles under the guide', () => {
    expect(node('/guides/decode-pdf-streams', 'TechArticle')).toMatchObject({
      author: { '@id': `${SITE_URL}/#author` },
      dateModified: '2026-11-14',
    });
    expect(trail('/guides/decode-pdf-streams')).toEqual([
      [1, 'PDF Internals', `${SITE_URL}/`],
      [2, 'Guide', `${SITE_URL}/guide`],
      [3, sitePage('/guides/decode-pdf-streams')!.heading, `${SITE_URL}/guides/decode-pdf-streams`],
    ]);
  });

  it('marks examples as authored articles under the examples', () => {
    expect(node('/examples/large-pdf', 'TechArticle')).toMatchObject({ dateModified: '2026-11-15' });
    expect(trail('/examples/large-pdf')[1]).toEqual([2, 'Examples', `${SITE_URL}/examples`]);
  });
});

describe('pageHead', () => {
  it('sets the title, description and canonical address of the page', () => {
    const head = pageHead(sitePage('/privacy')!);

    expect(head).toContain('<title>Privacy and Browser Storage · PDF Internals</title>');
    expect(metaContent(head, 'description')).toBe(sitePage('/privacy')!.description);
    expect(head).toContain('<link rel="canonical" href="https://pdf-internals-viewer.pages.dev/privacy" />');
    expect(metaContent(head, 'og:url')).toBe('https://pdf-internals-viewer.pages.dev/privacy');
  });

  it('shares the same title, description and 2:1 image on social cards', () => {
    const page = sitePage('/guide')!;
    const head = pageHead(page);

    expect(metaContent(head, 'og:title')).toBe(page.title);
    expect(metaContent(head, 'twitter:title')).toBe(page.title);
    expect(metaContent(head, 'og:description')).toBe(page.description);
    expect(metaContent(head, 'twitter:description')).toBe(page.description);
    expect(metaContent(head, 'og:image')).toBe('https://pdf-internals-viewer.pages.dev/brand/pdf-internals-social.png');
    expect(metaContent(head, 'og:image:width')).toBe('1280');
    expect(metaContent(head, 'og:image:height')).toBe('640');
    expect(metaContent(head, 'twitter:image')).toBe(metaContent(head, 'og:image'));
    expect(metaContent(head, 'og:image:alt')).toContain('Read-only PDF inspector that runs in your browser');
    expect(metaContent(head, 'twitter:image:alt')).toBe(metaContent(head, 'og:image:alt'));
    expect(metaContent(head, 'og:site_name')).toBe('PDF Internals');
    expect(metaContent(head, 'twitter:card')).toBe('summary_large_image');
  });

  it('declares the social image at the size of the file it points to', () => {
    const head = pageHead(sitePage('/')!);
    const png = readFileSync(`public${new URL(metaContent(head, 'og:image')!).pathname}`);

    expect(String(png.readUInt32BE(16))).toBe(metaContent(head, 'og:image:width'));
    expect(String(png.readUInt32BE(20))).toBe(metaContent(head, 'og:image:height'));
  });

  it('marks guides and examples as articles and other pages as websites', () => {
    expect(metaContent(pageHead(sitePage('/guides/decode-pdf-streams')!), 'og:type')).toBe('article');
    expect(metaContent(pageHead(sitePage('/examples/large-pdf')!), 'og:type')).toBe('article');
    expect(metaContent(pageHead(sitePage('/examples')!), 'og:type')).toBe('website');
    expect(metaContent(pageHead(sitePage('/')!), 'og:type')).toBe('website');
  });

  it('escapes HTML in the title and description', () => {
    const head = pageHead(tricky);

    expect(head).toContain('<title>A &lt;/script&gt; &amp; &quot;title&quot;</title>');
    expect(metaContent(head, 'description')).toBe('Quotes &quot;here&quot; &amp; &lt;b&gt;there&lt;/b&gt;');
    expect(metaContent(head, 'og:title')).toBe('A &lt;/script&gt; &amp; &quot;title&quot;');
    expect(pageHead(sitePage('/')!)).toContain('<title>PDF Internals — Inspect PDF Objects, Streams &amp; Hex</title>');
  });

  it('embeds the structured data so a title cannot close its script', () => {
    const script = schemaScript(pageHead(tricky));

    expect(script).not.toContain('<');
    expect(JSON.parse(script!)).toEqual(structuredData(tricky));
  });
});

describe('samples', () => {
  it('offers the starter samples first, then the example samples', () => {
    expect(ALL_SAMPLES).toEqual([...SAMPLES, ...EXAMPLE_SAMPLES]);
  });

  it('gives every sample a unique id and a file the site serves', () => {
    const ids = ALL_SAMPLES.map((sample) => {
      return sample.id;
    });

    expect(new Set(ids).size).toBe(ids.length);
    for (const sample of ALL_SAMPLES) {
      expect(existsSync(new URL(`../public/samples/${sample.file}`, import.meta.url))).toBe(true);
    }
  });
});
