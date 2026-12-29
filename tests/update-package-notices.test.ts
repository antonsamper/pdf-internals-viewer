import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

// @ts-expect-error Node ESM scripts have no declaration file.
import { buildToolPackages, shippedPackages } from '../scripts/check-package-notices.mjs';
// @ts-expect-error Node ESM scripts have no declaration file.
import { run, updateNotices } from '../scripts/update-package-notices.mjs';

type Files = Record<string, string>;

const NOTICES = 'public/THIRD-PARTY-NOTICES.txt';
const SOURCES = 'public/licenses/notice-sources.json';
const RULE = '='.repeat(72);
const DATE = '2030-02-03';

const section = (headings: string[], text: string) => {
  return `${RULE}\n${headings.join('\n')}\n${RULE}\n\n${text}\n\n`;
};

const note = (text: string) => {
  return `THIRD-PARTY NOTICES\n${text}\n\nMore about the notices.\n\n`;
};

const manifest = (name: string, version: string, more = {}) => {
  return JSON.stringify({ license: 'MIT', name, version, ...more });
};

const viteLicence = (list: string) => {
  return `# Vite core license\n\nVite licence\n\n# Licenses of bundled dependencies\n\n${list}\n`;
};

const NOTE = `Inventory recorded 2030-01-01 from the installed packages; alpha and\n@scope/beta re-recorded 2030-01-02; copied-code and vite added 2030-01-03.`;
// Kept by hand: no package heading, extra blank lines and trailing spaces.
const BY_HAND = section(['copied-code — adapted in Vite', 'Source: https://example.com/copied'], 'Copied licence  \n\n');
const ALPHA = section(['@scope/beta@2.0.0 — LICENSE', 'alpha@1.0.0 — LICENSE'], 'Shared licence');
const TOOLS =
  section(['rolldown@1.0.0 — LICENSE'], 'Rolldown licence') + section(['vite@8.0.0 — LICENSE.md'], '# Vite core license\n\nVite licence');

const INSTALLED: Files = {
  'index.html': '<script type="module" src="/main.js"></script>',
  'main.js': "import 'alpha'; import '@scope/beta';",
  'node_modules/@scope/beta/LICENSE': 'Shared licence\n',
  'node_modules/@scope/beta/index.js': 'console.log("beta");',
  'node_modules/@scope/beta/package.json': manifest('@scope/beta', '2.0.0'),
  'node_modules/alpha/LICENSE': 'Shared licence\n',
  'node_modules/alpha/index.js': 'console.log("alpha");',
  'node_modules/alpha/package.json': manifest('alpha', '1.0.0'),
  'node_modules/rolldown/LICENSE': 'Rolldown licence\n',
  'node_modules/rolldown/package.json': manifest('rolldown', '1.0.0'),
  'node_modules/vite/LICENSE.md': viteLicence('MIT'),
  'node_modules/vite/package.json': manifest('vite', '8.0.0', { dependencies: { rolldown: '*' } }),
  'package.json': '{"name":"app","version":"0.0.1"}',
};

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { force: true, recursive: true });
  }
});

const project = (files: Files) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'update-notices-')));

  roots.push(root);

  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }

  return root;
};

/** Update the notices for these installed files, with alpha and beta in the build. */
const update = (files: Files, notices: string, sources: string, options: { accepted?: string[]; date?: string } = {}) => {
  const root = project(files);
  const shipped = ['alpha', '@scope/beta'].flatMap((name) => {
    return files[`node_modules/${name}/package.json`] ? [join(root, 'node_modules', name, 'index.js')] : [];
  });

  return updateNotices({
    date: DATE,
    installed: [...shippedPackages(shipped, root), ...buildToolPackages(['vite/preload-helper.js'], root)],
    notices,
    projectRoot: root,
    sources,
    ...options,
  }) as { messages: string[]; notices: string; reviews: { key: string; missing: string[]; reasons: string[] }[]; sources: string };
};

const EVERYTHING = ['alpha@1.0.0', '@scope/beta@2.0.0', 'vite@8.0.0', 'rolldown@1.0.0'];
const START = note(NOTE) + ALPHA + TOOLS + BY_HAND;
const EMPTY = `${JSON.stringify({ packages: [], recordedAt: '2030-01-01', texts: [] }, null, 2)}\n`;

/** The records that match `START`. */
const startSources = () => {
  return update(INSTALLED, START, EMPTY, { accepted: EVERYTHING }).sources;
};

const updateFrom = (changes: Files, options: { accepted?: string[]; date?: string; notices?: string; removed?: string[] } = {}) => {
  const { notices = START, removed = [], ...rest } = options;
  const files = Object.fromEntries(
    Object.entries({ ...INSTALLED, ...changes }).filter(([path]) => {
      return !removed.some((prefix) => {
        return prefix.endsWith('/') ? path.startsWith(prefix) : path === prefix;
      });
    })
  );

  return { files, ...update(files, notices, startSources(), rest) };
};

const noteOf = (text: string) => {
  return text.slice(text.indexOf('Inventory'), text.indexOf('\n\n')).replaceAll('\n', ' ');
};

const embedpdf = (version: string, ...names: string[]) => {
  return Object.fromEntries(
    names.flatMap((name) => {
      return [
        [`node_modules/@embedpdf/${name}/LICENSE`, 'EmbedPDF licence'],
        [`node_modules/@embedpdf/${name}/package.json`, manifest(`@embedpdf/${name}`, version)],
      ];
    })
  );
};

const needs = (...names: string[]) => {
  return {
    'node_modules/alpha/package.json': manifest('alpha', '1.0.0', {
      dependencies: Object.fromEntries(
        names.map((name) => {
          return [`@embedpdf/${name}`, '*'];
        })
      ),
    }),
  };
};

describe('updateNotices', () => {
  it('changes nothing when the notices match', () => {
    const result = updateFrom({});

    expect(result).toMatchObject({ messages: [], notices: START, reviews: [], sources: startSources() });
  });

  it('updates versions, records and the note after an upgrade, and leaves everything else as it was', () => {
    const { files, messages, notices, reviews, sources } = updateFrom({ 'node_modules/alpha/package.json': manifest('alpha', '1.1.0') });

    expect(reviews).toEqual([]);
    expect(messages).toEqual(['alpha: changed from 1.0.0 to 1.1.0.']);
    expect(notices).toBe(
      note(
        'Inventory recorded 2030-01-01 from the installed packages; @scope/beta\nre-recorded 2030-01-02; copied-code and vite added 2030-01-03; alpha\nre-recorded 2030-02-03.'
      ) +
        ALPHA.replace('alpha@1.0.0', 'alpha@1.1.0') +
        TOOLS +
        BY_HAND
    );
    expect(sources).toBe(
      startSources()
        .replace('"key": "alpha@1.0.0"', '"key": "alpha@1.1.0"')
        .replaceAll(/("(?:name|package)": "alpha",\n\s+"version": ")1\.0\.0/g, '$11.1.0')
    );
    // Another day, so a rerun that touched the note would show.
    expect(update(files, notices, sources, { date: '2030-02-04' })).toMatchObject({ messages: [], notices, sources });
  });

  it('keeps one entry when a package is updated twice in a day', () => {
    const first = updateFrom({
      'node_modules/@scope/beta/package.json': manifest('@scope/beta', '2.1.0'),
      'node_modules/alpha/package.json': manifest('alpha', '1.1.0'),
    });
    const second = update(
      { ...first.files, 'node_modules/@scope/beta/package.json': manifest('@scope/beta', '2.2.0') },
      first.notices,
      first.sources
    );

    expect(second.notices).toBe(first.notices.replace('beta@2.1.0', 'beta@2.2.0'));
  });

  it("records a new hash without a review when only the part of Vite's licence that isn't published changed", () => {
    const { messages, notices, reviews, sources } = updateFrom({
      'node_modules/vite/LICENSE.md': viteLicence('MIT and ISC'),
      'node_modules/vite/package.json': manifest('vite', '8.1.0', { dependencies: { rolldown: '*' } }),
    });

    expect(reviews).toEqual([]);
    expect(messages.join('\n')).toContain('LICENSE.md changed, but only outside the part in the notices');
    expect(notices).toContain(section(['vite@8.1.0 — LICENSE.md'], '# Vite core license\n\nVite licence'));
    expect(notices).not.toContain('ISC');
    expect(sources).not.toBe(startSources());
    expect(noteOf(notices)).toContain('copied-code added 2030-01-03; vite re-recorded 2030-02-03.');
  });

  it.each([
    ["Vite's own licence", 'Vite licence', 'Vite licence, with a condition'],
    ['the heading that ends it', '# Licenses of bundled dependencies', '# Bundled code'],
  ])('stops when %s changes', (_, from, to) => {
    const { reviews } = updateFrom({ 'node_modules/vite/LICENSE.md': viteLicence('MIT').replace(from, to) });

    expect(reviews).toEqual([
      { key: 'vite@8.0.0', missing: [], reasons: [expect.stringContaining('LICENSE.md differs from the text under "vite@8.0.0')] },
    ]);
  });

  it('records a new hash without a review when only the line endings changed', () => {
    const { messages, notices, reviews } = updateFrom({ 'node_modules/alpha/LICENSE': 'Shared licence\r\n' });

    expect(reviews).toEqual([]);
    expect(messages.join('\n')).toContain('changed only in its line endings');
    expect(notices.slice(notices.indexOf(RULE))).toBe(START.slice(START.indexOf(RULE)));
  });

  it.each<[string, Files, string]>([
    ['a changed text', { 'node_modules/alpha/LICENSE': 'Other licence' }, 'LICENSE differs from the text under "alpha@1.0.0 — LICENSE"'],
    ['an added notice file', { 'node_modules/alpha/NOTICE': 'Extra notice' }, 'NOTICE is not in the notices'],
    [
      'another licence name with the same text',
      { 'node_modules/alpha/package.json': manifest('alpha', '1.1.0', { license: 'GPL-3.0' }) },
      'gives the licence as "GPL-3.0", and public/licenses/notice-sources.json has "MIT"',
    ],
  ])('stops for %s, and changes nothing until it is accepted', (_, changes, reason) => {
    const { files, notices, reviews, sources } = updateFrom(changes);

    expect(reviews).toEqual([{ key: expect.stringMatching(/^alpha@/), missing: [], reasons: [expect.stringContaining(reason)] }]);
    expect({ notices, sources }).toEqual({ notices: START, sources: startSources() });

    const accepted = update(files, START, startSources(), { accepted: [reviews[0].key] });

    expect(accepted.reviews).toEqual([]);
    expect(accepted.notices).not.toBe(START);
    expect(update(files, accepted.notices, accepted.sources)).toMatchObject({ messages: [], reviews: [] });
  });

  it('gives an accepted text its own section, with its indent, and leaves the old text to the packages that share it', () => {
    const { notices } = updateFrom({ 'node_modules/alpha/LICENSE': '\r\n    Alpha title\r\n\r\nTerms\r\n' }, { accepted: ['alpha@1.0.0'] });

    expect(notices.slice(notices.indexOf(RULE))).toBe(
      section(['@scope/beta@2.0.0 — LICENSE'], 'Shared licence') +
        section(['alpha@1.0.0 — LICENSE'], '    Alpha title\n\nTerms') +
        TOOLS +
        BY_HAND
    );
  });

  it("publishes only the first part of Vite's licence once a change to it is accepted", () => {
    const licence = viteLicence('MIT').replace('Vite licence', 'New Vite licence');
    const { notices } = updateFrom({ 'node_modules/vite/LICENSE.md': licence }, { accepted: ['vite@8.0.0'] });

    expect(notices).toContain(section(['vite@8.0.0 — LICENSE.md'], '# Vite core license\n\nNew Vite licence') + BY_HAND);
  });

  it('still stops for the other package when only one is accepted', () => {
    const texts = { 'node_modules/@scope/beta/LICENSE': 'Beta licence', 'node_modules/alpha/LICENSE': 'Alpha licence' };
    const { notices, reviews } = updateFrom(texts, { accepted: ['alpha@1.0.0'] });

    expect(reviews).toEqual([expect.objectContaining({ key: '@scope/beta@2.0.0' })]);
    expect(notices).toBe(START);
  });

  it('never adds a package to a section kept by hand', () => {
    const copied = section(['copied-code — adapted in Vite', 'gamma@3.0.0 — LICENSE'], 'Gamma licence');
    const gamma = { 'node_modules/gamma/LICENSE': 'Gamma licence', 'node_modules/gamma/package.json': manifest('gamma', '3.0.0') };
    const { notices } = updateFrom(
      {
        ...gamma,
        'node_modules/alpha/LICENSE': 'Gamma licence',
        'node_modules/alpha/package.json': manifest('alpha', '1.0.0', { dependencies: { gamma: '*' } }),
      },
      { accepted: ['alpha@1.0.0', 'gamma@3.0.0'], notices: START + copied }
    );

    expect(notices.endsWith(BY_HAND + copied)).toBe(true);
    expect(notices).toContain(section(['alpha@1.0.0 — LICENSE'], 'Gamma licence'));
  });

  it('refuses a licence text that would break the notices apart', () => {
    const text = `Terms\n\n${section(['Part two — more terms'], 'More')}`;

    expect(() => {
      return updateFrom({ 'node_modules/alpha/LICENSE': text }, { accepted: ['alpha@1.0.0'] });
    }).toThrow('The updated notices would still be wrong, so nothing was changed');
  });

  it('stops when a package drops a text, and removes it once accepted', () => {
    const both = updateFrom({ 'node_modules/alpha/NOTICE': 'Extra notice' }, { accepted: ['alpha@1.0.0'] });
    const files = { ...INSTALLED, 'node_modules/alpha/package.json': manifest('alpha', '1.1.0') };

    expect(both.notices).toContain(section(['alpha@1.0.0 — NOTICE'], 'Extra notice'));
    expect(update(files, both.notices, both.sources).reviews).toEqual([
      { key: 'alpha@1.1.0', missing: [], reasons: [expect.stringContaining('no longer publishes the text under "alpha@1.0.0 — NOTICE"')] },
    ]);
    expect(update(files, both.notices, both.sources, { accepted: ['alpha@1.1.0'] }).notices).not.toContain('Extra notice');
  });

  it.each([
    ['no licence file', {}, ['node_modules/alpha/LICENSE'], 'has no licence file'],
    ['an empty one', { 'node_modules/alpha/LICENSE': '\n' }, [], 'LICENSE is empty'],
  ])('stops for a package with %s, even when it is accepted', (_, changes, removed, reason) => {
    const { reviews } = updateFrom(changes, { accepted: ['alpha@1.0.0'], removed });

    expect(reviews).toEqual([expect.objectContaining({ key: 'alpha@1.0.0', missing: [expect.stringContaining(reason)] })]);
  });

  it('reports a dropped text even when another text takes over its file name', () => {
    const both = updateFrom({ 'node_modules/alpha/LICENSE-MIT': 'MIT text' }, { accepted: ['alpha@1.0.0'] });
    const { reviews } = update(
      { ...INSTALLED, 'node_modules/alpha/LICENSE': 'MIT text', 'node_modules/alpha/package.json': manifest('alpha', '1.1.0') },
      both.notices,
      both.sources
    );

    expect(reviews).toEqual([
      { key: 'alpha@1.1.0', missing: [], reasons: [expect.stringContaining('no longer publishes the text under "alpha@1.0.0 — LICENSE"')] },
    ]);
  });

  it('still reports a dropped notice after someone adds the missing licence', () => {
    const both = updateFrom({ 'node_modules/alpha/NOTICE': 'Extra notice' }, { accepted: ['alpha@1.0.0'] });
    const { 'node_modules/alpha/LICENSE': _, ...rest } = INSTALLED;
    const files = { ...rest, 'node_modules/alpha/package.json': manifest('alpha', '1.1.0') };
    const dropped = expect.stringContaining('no longer publishes the text under "alpha@1.0.0 — NOTICE"');
    const byHand = both.notices.replace(section(['rolldown@1.0.0 — LICENSE'], 'Rolldown licence'), (tools) => {
      return section(['alpha@1.1.0 — https://example.com/LICENSE'], 'Shared licence') + tools;
    });

    expect(update(files, both.notices, both.sources).reviews[0].reasons).toContainEqual(dropped);
    expect(update(files, byHand, both.sources).reviews).toEqual([{ key: 'alpha@1.1.0', missing: [], reasons: [dropped] }]);
  });

  it('takes a text from its source for an empty licence file once the old heading is gone', () => {
    const files = { 'node_modules/alpha/LICENSE': '\n', 'node_modules/alpha/package.json': manifest('alpha', '1.1.0') };
    const [review] = updateFrom(files).reviews;
    const byHand = START.replace('\nalpha@1.0.0 — LICENSE', '').replace(
      BY_HAND,
      section(['alpha@1.1.0 — https://example.com/LICENSE'], 'Alpha licence') + BY_HAND
    );

    expect(review.missing[0]).toContain('Remove the heading "alpha@1.0.0 — LICENSE"');
    expect(updateFrom(files, { notices: byHand })).toMatchObject({ reviews: [] });
  });

  it("stops for a licence file it can't read as text, even when it is accepted", () => {
    const root = project(INSTALLED);

    writeFileSync(join(root, 'node_modules/alpha/LICENSE'), Buffer.from('Copyright © Alpha', 'latin1'));

    const { reviews } = updateNotices({
      accepted: ['alpha@1.0.0'],
      date: DATE,
      installed: [
        ...shippedPackages([join(root, 'node_modules/alpha/index.js'), join(root, 'node_modules/@scope/beta/index.js')], root),
        ...buildToolPackages(['vite/preload-helper.js'], root),
      ],
      notices: START,
      projectRoot: root,
      sources: startSources(),
    });

    expect(reviews).toEqual([expect.objectContaining({ missing: [expect.stringContaining("LICENSE isn't UTF-8 text")] })]);
  });

  it('keeps one label for the EmbedPDF packages when an upgrade adds one', () => {
    const before = updateFrom(
      { ...embedpdf('3.0.0', 'core'), ...needs('core') },
      { accepted: ['@embedpdf/core@3.0.0'], date: '2030-01-04' }
    );
    const after = update(
      { ...INSTALLED, ...embedpdf('3.1.0', 'added', 'core'), ...needs('added', 'core') },
      before.notices,
      before.sources,
      {
        accepted: ['@embedpdf/added@3.1.0'],
      }
    );

    expect(noteOf(before.notices)).toContain('; EmbedPDF packages added 2030-01-04.');
    expect(noteOf(after.notices)).toContain('added 2030-01-03; EmbedPDF packages re-recorded 2030-02-03.');
    expect(after.messages.join('\n')).toContain('Follow "Upgrading EmbedPDF" in docs/NOTICES.md too.');
  });

  it('records a text someone added from its source', () => {
    const { notices, reviews, sources } = updateFrom(
      {},
      {
        notices: START.replace('alpha@1.0.0 — LICENSE', 'alpha@1.0.0 — https://example.com/alpha/LICENSE'),
        removed: ['node_modules/alpha/LICENSE'],
      }
    );

    expect(reviews).toEqual([]);
    expect(notices).toContain('alpha@1.0.0 — https://example.com/alpha/LICENSE');
    expect(sources).toContain('"source": "https://example.com/alpha/LICENSE"');
  });

  it('keeps a text that moved to another file name', () => {
    const { notices, reviews } = updateFrom(
      { 'node_modules/alpha/LICENSE.md': 'Shared licence', 'node_modules/alpha/package.json': manifest('alpha', '1.1.0') },
      { removed: ['node_modules/alpha/LICENSE'] }
    );

    expect(reviews).toEqual([]);
    expect(notices).toContain(section(['@scope/beta@2.0.0 — LICENSE', 'alpha@1.1.0 — LICENSE.md'], 'Shared licence'));
  });

  it('follows a file name that changes only in its letter case', () => {
    const { notices, reviews } = updateFrom(
      { 'node_modules/alpha/license': 'Shared licence', 'node_modules/alpha/package.json': manifest('alpha', '1.1.0') },
      { removed: ['node_modules/alpha/LICENSE'] }
    );

    expect(reviews).toEqual([]);
    expect(notices).toContain('alpha@1.1.0 — license');
  });

  it('stops for a new package, then adds it in order', () => {
    const files = {
      ...INSTALLED,
      'node_modules/alpha/package.json': manifest('alpha', '1.0.0', { dependencies: { gamma: '*' } }),
      'node_modules/gamma/LICENSE': 'Gamma licence',
      'node_modules/gamma/package.json': manifest('gamma', '3.0.0'),
    };
    const accepted = update(files, START, startSources(), { accepted: ['gamma@3.0.0'] });

    expect(update(files, START, startSources()).reviews).toEqual([expect.objectContaining({ key: 'gamma@3.0.0' })]);
    expect(accepted.messages).toEqual(['gamma: added 3.0.0.']);
    expect(accepted.notices.slice(accepted.notices.indexOf(RULE))).toBe(
      ALPHA + section(['gamma@3.0.0 — LICENSE'], 'Gamma licence') + TOOLS + BY_HAND
    );
    expect(noteOf(accepted.notices)).toContain('; gamma added 2030-02-03.');
  });

  it('removes a package the app no longer ships, and keeps a text others share', () => {
    const { messages, notices, reviews, sources } = updateFrom({}, { removed: ['node_modules/alpha/'] });

    expect(reviews).toEqual([]);
    expect(messages).toEqual(['alpha: removed 1.0.0, because the app no longer ships it.']);
    expect(notices.slice(notices.indexOf(RULE))).toBe(section(['@scope/beta@2.0.0 — LICENSE'], 'Shared licence') + TOOLS + BY_HAND);
    expect(noteOf(notices)).toContain('packages; @scope/beta re-recorded 2030-01-02; copied-code');
    expect(sources).not.toContain('alpha');
  });

  it('refuses to remove a section that also has a line kept by hand', () => {
    const extra = section(['gamma@3.0.0 — LICENSE', 'Source: https://example.com/gamma'], 'Gamma licence');

    expect(() => {
      return updateFrom({}, { notices: START + extra });
    }).toThrow('The section for gamma in public/THIRD-PARTY-NOTICES.txt has lines kept by hand');
  });

  it('refuses an accepted package the app does not ship', () => {
    expect(() => {
      return updateFrom({}, { accepted: ['alpha@9.0.0'] });
    }).toThrow("The app doesn't ship alpha@9.0.0");
  });

  it('refuses a note it cannot read', () => {
    expect(() => {
      return updateFrom(
        { 'node_modules/alpha/package.json': manifest('alpha', '1.1.0') },
        { notices: START.replace('from the installed', 'from some') }
      );
    }).toThrow('Cannot read the inventory note');
  });
});

const two = (outer: string, inner: string): Files => {
  return {
    'node_modules/@scope/beta/node_modules/alpha/LICENSE': 'Shared licence\n',
    'node_modules/@scope/beta/node_modules/alpha/package.json': manifest('alpha', inner),
    'node_modules/@scope/beta/package.json': manifest('@scope/beta', '2.0.0', { dependencies: { alpha: '*' } }),
    'node_modules/alpha/package.json': manifest('alpha', outer),
  };
};

const headings = (notices: string) => {
  return notices.match(/^alpha@\S+ — LICENSE$/gm);
};

describe('updateNotices with two versions of a package', () => {
  const after = (changes: Files) => {
    const start = updateFrom(two('1.0.0', '2.5.0'));
    const next = update({ ...INSTALLED, ...changes }, start.notices, start.sources);

    expect(next.reviews).toEqual([]);

    return { next, start };
  };

  it('adds a second version whose text the package already has', () => {
    const { start } = after({});

    expect(headings(start.notices)).toEqual(['alpha@1.0.0 — LICENSE', 'alpha@2.5.0 — LICENSE']);
    expect(noteOf(start.notices)).toContain('; alpha 1.x and @scope/beta re-recorded 2030-01-02;');
    expect(noteOf(start.notices)).toContain('; alpha 2.x re-recorded 2030-02-03.');
  });

  it.each([
    ['one', two('1.0.0', '2.6.0'), ['1.0.0', '2.6.0']],
    ['both', two('1.1.0', '2.6.0'), ['1.1.0', '2.6.0']],
  ])('updates %s of them', (_, changes, versions) => {
    const { next } = after(changes);

    expect(headings(next.notices)).toEqual(
      versions.map((version) => {
        return `alpha@${version} — LICENSE`;
      })
    );
    expect(
      JSON.parse(next.sources).packages.flatMap(({ key, name }: Record<string, string>) => {
        return name === 'alpha' ? [key] : [];
      })
    ).toEqual(
      versions.map((version) => {
        return `alpha@${version}`;
      })
    );
  });

  it('compares a new version with the one it replaces', () => {
    const start = updateFrom(two('1.0.0', '2.5.0'));

    const gpl = { 'node_modules/@scope/beta/node_modules/alpha/package.json': manifest('alpha', '2.5.0', { license: 'GPL-3.0' }) };
    const mixed = update({ ...INSTALLED, ...two('1.0.0', '2.5.0'), ...gpl }, start.notices, start.sources, { accepted: ['alpha@2.5.0'] });
    const changed = { ...gpl, 'node_modules/alpha/package.json': manifest('alpha', '1.1.0', { license: 'GPL-3.0' }) };

    expect(update({ ...INSTALLED, ...two('1.1.0', '2.5.0'), ...changed }, mixed.notices, mixed.sources).reviews).toEqual([
      { key: 'alpha@1.1.0', missing: [], reasons: [expect.stringContaining('gives the licence as "GPL-3.0"')] },
    ]);
  });

  it('updates two versions with different texts together', () => {
    const inner = { 'node_modules/@scope/beta/node_modules/alpha/LICENSE': 'Newer licence' };
    const start = updateFrom({ ...two('1.0.0', '2.5.0'), ...inner }, { accepted: ['alpha@2.5.0'] });

    expect(update({ ...INSTALLED, ...two('1.1.0', '2.6.0'), ...inner }, start.notices, start.sources).reviews).toEqual([]);
  });

  it('drops the one that is gone', () => {
    const { next } = after({});

    expect(headings(next.notices)).toEqual(['alpha@1.0.0 — LICENSE']);
    expect(noteOf(next.notices)).not.toContain('alpha 2.x');
  });
});

const command = async (changes: Files, accepted?: string[]) => {
  const projectRoot = project({ ...INSTALLED, [NOTICES]: START, [SOURCES]: startSources(), ...changes });
  const lines: string[] = [];
  const write = (line: string) => {
    lines.push(line);
  };

  const updated = await run({ accepted, date: DATE, log: { error: write, log: write }, projectRoot });

  return {
    files: readdirSync(join(projectRoot, 'public')),
    notices: readFileSync(join(projectRoot, NOTICES), 'utf8'),
    output: lines.join('\n'),
    sources: readFileSync(join(projectRoot, SOURCES), 'utf8'),
    updated,
  };
};

describe('run', () => {
  it('finds the shipped packages and writes both files', async () => {
    const result = await command({ 'node_modules/alpha/package.json': manifest('alpha', '1.1.0') });

    expect(result.updated).toBe(true);
    expect(result.files).toEqual(['THIRD-PARTY-NOTICES.txt', 'licenses']);
    expect(result.notices).toContain('alpha@1.1.0 — LICENSE');
    expect(result.sources).toContain('alpha@1.1.0');
  });

  it('writes neither file when one package needs a review and another does not', async () => {
    const result = await command({
      'node_modules/@scope/beta/LICENSE': 'Another licence',
      'node_modules/alpha/package.json': manifest('alpha', '1.1.0'),
    });

    expect(result).toMatchObject({ notices: START, sources: startSources(), updated: false });
    expect(result.output).toContain('Nothing was changed.');
    expect(result.output).toContain('Read node_modules/@scope/beta/LICENSE.');
    expect(result.output).toContain('add --accept @scope/beta@2.0.0 to the command');
  });
});
