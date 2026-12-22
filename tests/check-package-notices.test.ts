import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

// @ts-expect-error Node ESM scripts have no declaration file.
import {
  buildToolPackages,
  noticeProblems,
  parseNotices,
  readLicences,
  shippedPackages,
  traceBuild,
} from '../scripts/check-package-notices.mjs';

const RULE = '='.repeat(72);

const section = (headings: string[], text: string) => {
  return `${RULE}\n${headings.join('\n')}\n${RULE}\n\n${text}\n\n`;
};

const project = (files: Record<string, string>) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'package-notices-')));

  for (const [path, text] of Object.entries({ 'package.json': '{"name":"app","version":"0.0.1"}', ...files })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }

  return root;
};

const manifest = (name: string, version: string, more = {}) => {
  return JSON.stringify({ license: 'MIT', name, version, ...more });
};

const read = (files: Record<string, string>, notices: unknown) => {
  const root = project(files);

  return shippedPackages([join(root, 'node_modules/alpha/index.js'), join(root, 'node_modules/beta/index.js')], root).map(
    (entry: unknown) => {
      return readLicences(entry, notices);
    }
  );
};

/** Compare installed files with notices that were right for `alpha@1.0.0` and `beta@2.0.0`. */
const check = (changes: Record<string, string> = {}, text?: string) => {
  const installed = {
    'node_modules/alpha/LICENSE': 'Alpha licence\n',
    'node_modules/alpha/index.js': '',
    'node_modules/alpha/package.json': manifest('alpha', '1.0.0'),
    'node_modules/beta/LICENSE': 'Beta licence\n',
    'node_modules/beta/index.js': '',
    'node_modules/beta/package.json': manifest('beta', '2.0.0'),
  };
  const combined = section(['alpha@1.0.0 — LICENSE'], 'Alpha licence') + section(['beta@2.0.0 — LICENSE'], 'Beta licence');
  const right = read(installed, parseNotices(combined));
  const sources = {
    packages: right.map(({ declaredLicense, name, version }: Record<string, string>) => {
      return { declaredLicense, key: `${name}@${version}`, name, version };
    }),
    texts: right.map(({ declaredLicense, licences, name, version }: Record<string, string> & { licences: { sha256: string }[] }) => {
      return { declaredLicense, package: name, sha256: licences[0].sha256, source: `${name}/LICENSE`, version };
    }),
  };
  const notices = parseNotices(text ?? combined);

  return noticeProblems({ notices, packages: read({ ...installed, ...changes }, notices), sources }) as string[];
};

describe('noticeProblems', () => {
  it('accepts notices that match', () => {
    expect(check()).toEqual([]);
  });

  it('compares texts whatever line endings the package uses, and still pins the published bytes', () => {
    const [problem] = check({ 'node_modules/alpha/LICENSE': 'Alpha licence\r\n' });

    expect(problem).not.toContain('The installed licence text differs');
    expect(problem).toContain('"sha256"');
  });

  it('names a package the notices leave out', () => {
    const [problem, ...others] = check({}, section(['beta@2.0.0 — LICENSE'], 'Beta licence'));

    expect(others).toEqual([]);
    expect(problem).toContain("alpha: 1.0.0 is installed, but the notices don't list it.");
    expect(problem).toContain('under the heading "alpha@1.0.0 — LICENSE"');
  });

  it('names both versions after an upgrade, and says the licence text is the same', () => {
    const [problem, ...others] = check({ 'node_modules/alpha/package.json': manifest('alpha', '1.1.0') });

    expect(others).toEqual([]);
    expect(problem).toContain('alpha: installed 1.1.0, notices list 1.0.0.');
    expect(problem).toContain('rename the heading "alpha@1.0.0 — LICENSE" to "alpha@1.1.0 — LICENSE"');
    expect(problem).toContain('"key":"alpha@1.1.0"');
    expect(problem).not.toContain('differs');
  });

  it('reports a licence text that changed, with or without an upgrade', () => {
    const text = { 'node_modules/alpha/LICENSE': 'Another licence\n' };
    const [same] = check(text);
    const [upgraded] = check({ ...text, 'node_modules/alpha/package.json': manifest('alpha', '1.1.0') });

    expect(same).toContain('alpha: installed 1.0.0, notices list 1.0.0. The installed licence text differs');
    expect(upgraded).toContain('alpha: installed 1.1.0, notices list 1.0.0. The installed licence text differs');
  });

  it.each([
    ['added to', 'Alpha licence\nwith another condition\n'],
    ['cut short', 'Alpha\n'],
  ])('reports a licence text that was %s', (_, licence) => {
    expect(check({ 'node_modules/alpha/LICENSE': licence })).toHaveLength(1);
  });

  it('reports a notice file the package has added', () => {
    expect(check({ 'node_modules/alpha/NOTICE.md': 'Alpha includes gamma\n' })[0]).toContain('"alpha@1.0.0 — NOTICE.md"');
  });

  it('reports an added file whatever it is called, unless it repeats a text already listed', () => {
    for (const file of ['COPYRIGHT', 'OFL.txt', 'MIT-LICENSE.txt', 'UNLICENSE']) {
      expect(check({ [`node_modules/alpha/${file}`]: 'Another notice\n' })[0]).toContain(`"alpha@1.0.0 — ${file}"`);
    }

    // `Alpha licence` contains these letters, but not as a word.
    expect(check({ 'node_modules/alpha/COPYING': 'Alpha lice\n' })[0]).toContain('"alpha@1.0.0 — COPYING"');
    expect(check({ 'node_modules/alpha/CopyrightNotice.txt': '/****\nAlpha licence\n**** */\n' })).toEqual([]);
  });

  it('accepts the entries it asks for when a package declares no licence', () => {
    const alpha = {
      licences: [{ file: 'LICENSE', path: 'LICENSE', sha256: 'abc', source: 'alpha/LICENSE', text: 'Alpha licence' }],
      name: 'alpha',
      reason: '',
      version: '1.0.0',
    };
    const packages = [{ ...alpha, declaredLicense: null }];
    const notices = parseNotices(section(['alpha@1.0.0 — LICENSE'], 'Alpha licence'));
    const [problem] = noticeProblems({ notices, packages, sources: { packages: [], texts: [] } });
    const [entry, text] = problem.match(/\{.*\}/g).map((line: string) => {
      return JSON.parse(line);
    });

    expect(noticeProblems({ notices, packages, sources: { packages: [entry], texts: [text] } })).toEqual([]);
    // pnpm installs one version twice when its peer dependencies differ.
    expect(noticeProblems({ notices, packages: [...packages, ...packages], sources: { packages: [entry], texts: [text] } })).toEqual([]);
  });

  it('accepts a text from its source only for a package without a licence file, and only for that version', () => {
    const heading = 'gamma@1.0.0 — https://example.com/gamma/LICENSE';
    const notices = parseNotices(section([heading], 'Gamma licence'));
    const licences = (version: string, files = {}) => {
      const root = project({ 'node_modules/gamma/package.json': manifest('gamma', version), ...files });

      return readLicences(shippedPackages([join(root, 'node_modules/gamma/index.js')], root)[0], notices).licences.map(
        ({ file }: { file: string }) => {
          return file;
        }
      );
    };

    expect(licences('1.0.0')).toEqual(['https://example.com/gamma/LICENSE']);
    expect(licences('1.0.1')).toEqual([]);
    expect(licences('1.0.0', { 'node_modules/gamma/LICENSE': 'Gamma licence' })).toEqual(['LICENSE']);
    expect(licences('1.0.0', { 'node_modules/gamma/NOTICE': 'Gamma notice' })).toEqual(['NOTICE', 'https://example.com/gamma/LICENSE']);
  });

  it.each([
    ['only a notice file', { 'node_modules/gamma/NOTICE': 'Gamma notice' }, section(['gamma@1.0.0 — NOTICE'], 'Gamma notice')],
    ['an empty licence file', { 'node_modules/gamma/LICENSE': '\n' }, ''],
    ['a source heading with no text', {}, section(['gamma@1.0.0 — https://example.com/gamma/LICENSE'], '')],
  ])('asks for the licence of a package with %s', (_, files, text) => {
    const root = project({ 'node_modules/gamma/package.json': manifest('gamma', '1.0.0'), ...files });
    const notices = parseNotices(text);
    const packages = [readLicences(shippedPackages([join(root, 'node_modules/gamma/index.js')], root)[0], notices)];

    expect(noticeProblems({ notices, packages, sources: { packages: [], texts: [] } })[0]).toContain('gamma@1.0.0 has no licence file');
  });

  it('reports a licence name that changed in package.json', () => {
    expect(check({ 'node_modules/alpha/package.json': manifest('alpha', '1.0.0', { license: 'GPL-3.0' }) })[0]).toContain(
      '"declaredLicense":"GPL-3.0"'
    );
  });

  it('reports a listed package the app no longer ships', () => {
    const text =
      section(['alpha@1.0.0 — LICENSE', 'gamma@3.0.0 — LICENSE'], 'Alpha licence') + section(['beta@2.0.0 — LICENSE'], 'Beta licence');

    expect(check({}, text)).toEqual([expect.stringContaining("gamma: the notices list 3.0.0, but the app doesn't ship it.")]);
  });

  it('reports one outdated version when another version of the package is right', () => {
    const [problem, ...others] = check({
      'node_modules/beta/node_modules/alpha/LICENSE': 'Alpha licence\n',
      'node_modules/beta/node_modules/alpha/package.json': manifest('alpha', '3.0.0'),
      'node_modules/beta/package.json': manifest('beta', '2.0.0', { dependencies: { alpha: '^3.0.0' } }),
    });

    expect(others).toEqual([]);
    expect(problem).toContain('alpha: installed 1.0.0 and 3.0.0, notices list 1.0.0.');
  });
});

describe('parseNotices', () => {
  it('reads packages that share a text, and keeps rules inside a licence text', () => {
    const text = `Terms\n\n${RULE}\nPart two\n${RULE}\n\nMore terms`;

    expect(
      parseNotices(
        section(['@scope/a@1.0.0 — LICENSE', 'b@2.0.0-rc.1 — licenses/MIT.txt'], text) + section(['shadcn/ui 1.0 — copied'], 'Other')
      )
    ).toEqual([
      { file: 'LICENSE', name: '@scope/a', text, version: '1.0.0' },
      { file: 'licenses/MIT.txt', name: 'b', text, version: '2.0.0-rc.1' },
    ]);
  });
});

const names = (files: string[], root: string) => {
  return shippedPackages(
    files.map((file) => {
      return join(root, file);
    }),
    root
  ).map((entry: { manifest: { name: string } }) => {
    return entry.manifest.name;
  });
};

describe('shippedPackages', () => {
  it('follows declared dependencies, and leaves out the app and packages it does not ship', () => {
    const root = project({
      'node_modules/@types/alpha/package.json': manifest('@types/alpha', '1.0.0'),
      'node_modules/alpha/esm/package.json': '{"type":"module"}',
      'node_modules/alpha/package.json': manifest('alpha', '1.0.0', {
        dependencies: { '@types/alpha': '*', beta: '*', native: '*' },
        devDependencies: { tool: '*' },
        optionalDependencies: { native: '*' },
      }),
      'node_modules/beta/package.json': manifest('beta', '1.0.0', { dependencies: { alpha: '*' } }),
      'node_modules/tool/package.json': manifest('tool', '1.0.0'),
    });

    expect(names(['src/main.ts', 'node_modules/alpha/esm/index.js'], root)).toEqual(['alpha', 'beta']);
  });

  it('counts the generated parser as LibPDF', () => {
    const root = project({
      'node_modules/@libpdf/core/index.js': '',
      'node_modules/@libpdf/core/package.json': manifest('@libpdf/core', '1.0.0', { main: 'index.js' }),
    });

    expect(names(['src/generated/libpdf-inspection.mjs'], root)).toEqual(['@libpdf/core']);
  });

  it('fails when a dependency is not installed', () => {
    const root = project({ 'node_modules/alpha/package.json': manifest('alpha', '1.0.0', { dependencies: { beta: '*' } }) });

    expect(() => {
      return names(['node_modules/alpha/index.js'], root);
    }).toThrow('alpha needs beta, which is not installed');
  });
});

const plugin = (body: string) => {
  return { 'vite.config.mjs': `export default { plugins: [{ name: 'test', ${body} }] };` };
};

const tools = (viteLicence: string, version = '8.0.0') => {
  return project({
    'node_modules/postcss/package.json': manifest('postcss', '1.0.0'),
    'node_modules/rolldown/LICENSE': 'Rolldown licence\n',
    'node_modules/rolldown/THIRD-PARTY-LICENSE': 'esbuild licence\n',
    'node_modules/rolldown/package.json': manifest('rolldown', '1.0.0'),
    'node_modules/vite/LICENSE.md': viteLicence,
    'node_modules/vite/package.json': manifest('vite', version, { dependencies: { postcss: '*', rolldown: '*' } }),
  });
};

describe('buildToolPackages', () => {
  const core = '# Vite core license\n\nVite licence';
  const bundled = '\n\n# Licenses of bundled dependencies\n\nMIT\n';
  const helpers = ['vite/preload-helper.js'];

  const viteProblem = (viteLicence: string, version?: string) => {
    const notices = parseNotices(
      section(['rolldown@1.0.0 — LICENSE'], 'Rolldown licence') +
        section(['rolldown@1.0.0 — THIRD-PARTY-LICENSE'], 'esbuild licence') +
        section(['vite@8.0.0 — LICENSE.md'], core)
    );
    const packages = buildToolPackages(helpers, tools(viteLicence, version)).map((entry: unknown) => {
      return readLicences(entry, notices);
    });

    return noticeProblems({ notices, packages, sources: { packages: [], texts: [] } }).find((problem: string) => {
      return problem.startsWith('vite:');
    });
  };

  it('covers both tools when the build has any helper, without their dependencies', () => {
    const root = tools(core + bundled);
    const found = buildToolPackages(helpers, root).map((entry: { manifest: { name: string } }) => {
      return entry.manifest.name;
    });

    expect(found).toEqual(['vite', 'rolldown']);
    expect(buildToolPackages([], root)).toEqual([]);
  });

  it("compares Vite's own licence, and leaves out the list of code bundled into Vite", () => {
    for (const licence of [core, core + bundled, `${core}${bundled}Another licence\n`]) {
      expect(viteProblem(licence)).not.toContain('The installed licence text differs');
    }
  });

  it('names both versions when a Vite upgrade changes its licence', () => {
    const problem = viteProblem(`${core} with another condition${bundled}`, '8.1.0');

    expect(problem).toContain('vite: installed 8.1.0, notices list 8.0.0. The installed licence text differs');
    expect(problem).toContain(
      'LICENSE.md, up to its "# Licenses of bundled dependencies" heading, under the heading "vite@8.1.0 — LICENSE.md"'
    );
  });

  it("compares the whole file when Vite's list has another heading", () => {
    expect(viteProblem(`${core}\n\n# Bundled code\n\nMIT\n`)).toContain('The installed licence text differs');
  });
});

describe('traceBuild', () => {
  const page = { 'index.html': '<script type="module" src="/main.js"></script>' };
  const alpha = { 'node_modules/alpha/package.json': manifest('alpha', '1.0.0') };

  it.each(['style.css', 'style.pcss'])('finds the package behind a %s file imported from JavaScript', async (file) => {
    const root = project({
      ...page,
      ...alpha,
      'main.js': `import 'alpha/${file}';`,
      [`node_modules/alpha/${file}`]: '.alpha { color: red }',
    });
    const { files } = await traceBuild(root);

    expect(files).toContain(join(root, 'node_modules/alpha', file));
    expect(
      names(
        files.map((path: string) => {
          return path.slice(root.length);
        }),
        root
      )
    ).toEqual(['alpha']);
  });

  it.each(['@plugin "alpha";', '@plugin "./local.js";', '@config "alpha";', '@source "src/*.ts"; @plugin /* */ "alpha"; /* */'])(
    'fails when a stylesheet uses %s',
    async (rule) => {
      const own = project({ ...page, 'main.css': rule, 'main.js': "import './main.css';" });
      const imported = project({
        ...page,
        ...alpha,
        'main.css': "@import './node_modules/alpha/style.css';",
        'main.js': "import './main.css';",
        'node_modules/alpha/style.css': rule,
      });

      await expect(traceBuild(own)).rejects.toThrow('main.css uses @plugin or @config');
      await expect(traceBuild(imported)).rejects.toThrow('node_modules/alpha/style.css uses @plugin or @config');
    }
  );

  it('reports the helpers the build tools add', async () => {
    const root = project({ ...page, 'main.js': 'console.log(1);' });
    const { helpers } = await traceBuild(root);

    expect(helpers).toContain('vite/modulepreload-polyfill.js');
  });

  it('accepts a stylesheet that only mentions them in a comment', async () => {
    const root = project({
      ...page,
      'main.css': `/* Don't add @plugin "alpha" or @import here. */ .a { color: red }`,
      'main.js': "import './main.css';",
    });

    await expect(traceBuild(root)).resolves.toMatchObject({ files: expect.arrayContaining([join(root, 'main.css')]) });
  });

  it.each(['virtual:extra', 'virtual:extra.css'])('fails when a plugin generates %s', async (id) => {
    const code = id.endsWith('.css') ? '.extra { color: red }' : 'console.log("extra")';
    const root = project({
      ...page,
      ...plugin(
        `resolveId: (id) => id === '${id}' ? '\\0${id}' : undefined, load: (id) => id === '\\0${id}' ? ${JSON.stringify(code)} : undefined`
      ),
      'main.js': `import '${id}';`,
    });

    await expect(traceBuild(root)).rejects.toThrow('Cannot tell which packages are in the generated code');
  });

  it('fails when an asset names a source file that does not exist', async () => {
    const root = project({
      ...page,
      ...plugin(
        "generateBundle() { this.emitFile({ type: 'asset', fileName: 'font.woff2', originalFileName: 'missing.woff2', source: 'x' }) }"
      ),
      'main.js': 'console.log(1);',
    });

    await expect(traceBuild(root)).rejects.toThrow('Cannot tell which packages are in font.woff2');
  });
});
