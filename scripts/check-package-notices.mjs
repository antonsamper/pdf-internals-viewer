/** Check that the third-party notices match the packages the app ships. See docs/NOTICES.md. */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const NOTICES = 'public/THIRD-PARTY-NOTICES.txt';
export const SOURCES = 'public/licenses/notice-sources.json';

const root = realpathSync(fileURLToPath(new URL('../', import.meta.url)));
// Code Vite and Rolldown write themselves. Any other module without a file could hold a package's code.
const buildHelpers = new Set(['\0rolldown/runtime.js', '\0vite/modulepreload-polyfill.js', '\0vite/preload-helper.js']);
// Vite lists the licences of the code in its own Node files under this heading. None of that code is in the helpers, and
// the list changes in many releases.
const viteBundledHeading = '# Licenses of bundled dependencies';
const licenceFile = /^(licen[cs]e|notice|copying|copyright|ofl|patents|third.?party|unlicen[cs]e)|[-_.]licen[cs]e(\.\w+)?$/i;

const readJson = (path) => {
  return JSON.parse(readFileSync(path, 'utf8'));
};

const isFile = (path) => {
  return isAbsolute(path) && statSync(path, { throwIfNoEntry: false })?.isFile() === true;
};

export const unique = (values) => {
  return [...new Set(values)];
};

/** Packages publish CRLF and LF files, and the notices use LF, so only the words and layout count. */
export const comparable = (text) => {
  return text.replaceAll('\r\n', '\n').trim();
};

/** The combined notices as the text before the first section, and the heading lines and exact body of each section. */
export const splitNotices = (text) => {
  const blocks = [...text.matchAll(/^={72}\n((?:[^\n]+\n)+)={72}\n/gm)].filter((block) => {
    // Licence texts contain rules of their own. Only a section heading has this dash.
    return block[1].split('\n')[0].includes(' — ');
  });

  return {
    intro: text.slice(0, blocks[0]?.index),
    sections: blocks.map((block, index) => {
      return { body: text.slice(block.index + block[0].length, blocks[index + 1]?.index), lines: block[1].slice(0, -1).split('\n') };
    }),
  };
};

/** The package a heading line names, or nothing for a line kept by hand. */
export const parseHeading = (line) => {
  const [, name, version, file] = /^((?:@[^@/\s]+\/)?[^@/\s]+)@(\S+) — (.+)$/.exec(line) ?? [];

  return name && { file, name, version };
};

/** Every `name@version — file` heading in the combined notices, with the text below it. */
export const parseNotices = (text) => {
  return splitNotices(text).sections.flatMap(({ body, lines }) => {
    return lines.flatMap((line) => {
      const heading = parseHeading(line);

      return heading ? [{ ...heading, text: comparable(body) }] : [];
    });
  });
};

/** The nearest package that contains a file. Some packages nest a package.json that only sets `type`. */
const packageOf = (file) => {
  for (let dir = dirname(file); dir !== dirname(dir); dir = dirname(dir)) {
    const path = join(dir, 'package.json');

    if (existsSync(path)) {
      const manifest = readJson(path);

      if (manifest.name && manifest.version) {
        return { dir: realpathSync(dir), manifest };
      }
    }
  }

  throw new Error(`Cannot tell which package ships ${file}.`);
};

/** A stylesheet without its comments. Strings stay whole, because a glob such as "src/*.ts" looks like the start of a comment. */
const readRules = (path) => {
  return readFileSync(path, 'utf8').replaceAll(/("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|\/\*[\s\S]*?\*\//g, '$1');
};

/** Fail if a stylesheet, or one it imports, loads files that the build doesn't report. */
const requireTraceable = (path, imported, projectRoot) => {
  if (imported.length === 0 && /@import\b/.test(readRules(path))) {
    throw new Error(`Cannot tell which files ${relative(projectRoot, path)} includes. Update the tracing in scripts/check-package-notices.mjs.`);
  }

  // Tailwind registers a plugin or config only when its path starts with a dot, so one loaded by package name would go unseen.
  const loader = [path, ...imported].find((file) => {
    return /@(plugin|config)\s*["']/.test(readRules(file));
  });

  if (loader) {
    throw new Error(
      `${relative(projectRoot, loader)} uses @plugin or @config, and the package notice check can't tell which packages those load. Teach scripts/check-package-notices.mjs to trace them first.`,
    );
  }
};

/** Run the production build in memory and record every file that ends up in its output. */
export const traceBuild = async (projectRoot = root) => {
  const { build, isCSSRequest } = await import('vite');
  const files = new Set();
  const helpers = new Set();
  const outputs = new Set();
  const explained = new Set();
  const generated = new Set();
  const styles = new Map();

  const recordReads = (context, id) => {
    const path = id.replace(/\?.*$/, '');
    const reads = styles.get(path) ?? new Set();

    styles.set(path, reads);

    return new Proxy(context, {
      get(target, key) {
        const value = Reflect.get(target, key, target);

        if (key === 'addWatchFile') {
          return (file) => {
            reads.add(file);

            return value.call(target, file);
          };
        }

        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  };

  const recordChunk = ({ fileName, modules, viteMetadata }) => {
    explained.add(fileName);

    // Vite writes a chunk's stylesheets from the CSS modules that went through the traced transforms.
    for (const name of viteMetadata?.importedCss ?? []) {
      explained.add(name);
    }

    for (const [id, { renderedLength }] of Object.entries(modules)) {
      const path = id.replace(/^\0/, '').replace(/\?.*$/, '');

      if (renderedLength === 0) {
        continue;
      }

      if (buildHelpers.has(id)) {
        helpers.add(path);
      } else {
        (isFile(path) ? files : generated).add(path);
      }
    }
  };

  const recordOutput = (items) => {
    for (const item of items) {
      outputs.add(item.fileName);

      if (item.type === 'chunk') {
        recordChunk(item);
        continue;
      }

      const origins = item.originalFileNames.map((name) => {
        return resolve(projectRoot, name);
      });

      if (origins.length > 0 && origins.every(isFile)) {
        explained.add(item.fileName);

        for (const origin of origins) {
          files.add(origin);
        }
      }
    }
  };

  // A worker is a build of its own, and the main build's output holds only its finished files.
  const traceWorker = {
    enforce: 'post',
    generateBundle: {
      handler(_, bundle) {
        recordOutput(Object.values(bundle));
      },
      order: 'post',
    },
    name: 'trace-worker',
  };

  // Tailwind and Vite inline CSS imports themselves, so those files never become modules. Both register each
  // stylesheet they read for watch mode, including ones that only hold theme values.
  const traceStyles = {
    configResolved({ plugins }) {
      for (const plugin of plugins) {
        const transform = plugin.transform?.handler ?? plugin.transform;

        if (transform) {
          const traced = function traced(code, id, ...rest) {
            return transform.call(isCSSRequest(id) ? recordReads(this, id) : this, code, id, ...rest);
          };

          plugin.transform = plugin.transform.handler ? { ...plugin.transform, handler: traced } : traced;
        }
      }
    },
    name: 'trace-stylesheets',
  };

  const result = await build({
    // An inlined asset would lose its file name.
    build: { assetsInlineLimit: 0, write: false },
    logLevel: 'error',
    plugins: [traceStyles],
    root: projectRoot,
    worker: {
      plugins: () => {
        return [traceStyles, traceWorker];
      },
    },
  });

  for (const { output } of [result].flat()) {
    recordOutput(output);
  }

  const unexplained = [...outputs].filter((name) => {
    return !explained.has(name);
  });

  if (unexplained.length > 0) {
    throw new Error(`Cannot tell which packages are in ${unexplained.join(', ')}. Update the tracing in scripts/check-package-notices.mjs.`);
  }

  for (const [path, reads] of styles) {
    if (!isFile(path)) {
      generated.add(path);
      continue;
    }

    const imported = [...reads].filter((file) => {
      return isCSSRequest(file) && isFile(file);
    });

    requireTraceable(path, imported, projectRoot);
    files.add(path);

    // Tailwind also registers the globs it scans for class names.
    for (const file of reads) {
      if (isFile(file)) {
        files.add(file);
      }
    }
  }

  if (generated.size > 0) {
    throw new Error(`Cannot tell which packages are in the generated code ${[...generated].join(', ')}. Update the tracing in scripts/check-package-notices.mjs.`);
  }

  return { files: [...files], helpers: [...helpers] };
};

/** Where a package's dependency is installed, looking upwards from the package as Node does. */
const dependencyOf = (dir, name, dependent) => {
  for (let parent = dir; ; parent = dirname(parent)) {
    const found = join(parent, 'node_modules', name);

    if (existsSync(join(found, 'package.json'))) {
      return realpathSync(found);
    }

    if (parent === dirname(parent)) {
      throw new Error(`${dependent} needs ${name}, which is not installed. Run pnpm install.`);
    }
  }
};

/** The packages that own the files, and the packages those declare as dependencies. */
export const shippedPackages = (files, projectRoot = root) => {
  const packages = new Map();
  const generated = join(projectRoot, 'src/generated/');

  for (const file of files) {
    // prepare-parser.mjs copies the LibPDF bundle into src/generated/.
    const source = file.startsWith(generated) ? createRequire(join(projectRoot, 'package.json')).resolve('@libpdf/core') : file;
    const { dir, manifest } = packageOf(source);

    if (dir !== projectRoot) {
      packages.set(dir, { dir, manifest, reason: 'Its code is in the build.' });
    }
  }

  // A package can publish files with its dependencies already bundled in, as EmbedPDF does with its workers.
  // The build can't see inside those, so every declared dependency counts. The loop also visits the ones it adds.
  for (const { dir, manifest } of packages.values()) {
    const names = Object.keys(manifest.dependencies ?? {}).filter((name) => {
      // Type declarations never ship, and npm repeats optional dependencies in this list.
      return !name.startsWith('@types/') && !manifest.optionalDependencies?.[name];
    });

    for (const name of names) {
      const found = dependencyOf(dir, name, manifest.name);

      if (!packages.has(found)) {
        packages.set(found, {
          dir: found,
          manifest: readJson(join(found, 'package.json')),
          reason: `${manifest.name} depends on it and may include its code.`,
        });
      }
    }
  }

  return [...packages.values()];
};

/** Vite and Rolldown, when the build contains code they add themselves. Their dependencies run only during the build. */
export const buildToolPackages = (helpers, projectRoot = root) => {
  if (helpers.length === 0) {
    return [];
  }

  const vite = dependencyOf(projectRoot, 'vite', 'The build');
  // Rolldown's binary holds the code of some of Vite's helpers, so any helper needs both packages.
  const rolldown = dependencyOf(vite, 'rolldown', 'vite');

  return [vite, rolldown].map((dir) => {
    return { dir, manifest: readJson(join(dir, 'package.json')), reason: `The build tools add their own code to the app (${helpers.join(', ')}).` };
  });
};

/** Every package the app ships, whatever the reason. */
export const installedPackages = async (projectRoot = root) => {
  const { files, helpers } = await traceBuild(projectRoot);

  return [...shippedPackages(files, projectRoot), ...buildToolPackages(helpers, projectRoot)];
};

const sha256 = (bytes) => {
  return createHash('sha256').update(bytes).digest('hex');
};

/** Whether a package has a file with exactly this name. macOS also finds LICENSE when the file is called license. */
const hasFile = (dir, file) => {
  const path = join(dir, file);

  return existsSync(path) && readdirSync(dirname(path)).includes(basename(path));
};

const words = (text) => {
  return ` ${text.replaceAll(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
};

/** A NOTICE or third-party file doesn't say what licence the package itself is under. */
const statesLicence = ({ file }) => {
  return /^https:\/\/|licen[cs]e|copying|ofl/i.test(file);
};

/** Add the licence files: those at the top of the package, and any other file the notices name for it. */
export const readLicences = ({ dir, manifest, reason }, notices) => {
  const { license, name, version } = manifest;
  const own = notices.filter((notice) => {
    return notice.name === name;
  });
  const read = (file) => {
    const path = join(dir, file);
    const bytes = readFileSync(path);
    const licence = { file, path, sha256: sha256(bytes), source: `${name}/${file}`, text: comparable(bytes.toString('utf8')) };
    const end = name === 'vite' ? licence.text.indexOf(`\n${viteBundledHeading}\n`) : -1;

    // Without the heading the whole file counts, so a new layout fails the check instead of hiding a change.
    return end === -1 ? licence : { ...licence, text: licence.text.slice(0, end).trim(), until: viteBundledHeading };
  };

  const listed = unique(
    own.flatMap(({ file }) => {
      return hasFile(dir, file) ? [file] : [];
    }),
  ).map(read);
  const top = readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    return entry.isFile() && licenceFile.test(entry.name) && readFileSync(join(dir, entry.name), 'utf8').trim() ? [read(entry.name)] : [];
  });
  const licences = [...listed];

  // tslib publishes its licence twice, once inside a comment. A file that only repeats another needs no section.
  for (const licence of top.toSorted((left, right) => {
    return Number(statesLicence(right)) - Number(statesLicence(left)) || right.text.length - left.text.length || left.file.localeCompare(right.file);
  })) {
    const repeated = licences.some((other) => {
      return other.file === licence.file || words(other.text).includes(words(licence.text));
    });

    if (!repeated) {
      licences.push(licence);
    }
  }

  // Without a licence file there is nothing to compare, so a text someone found at its source counts for that version only.
  if (!licences.some(statesLicence)) {
    for (const { file, text, version: reviewed } of own) {
      if (reviewed === version && file.startsWith('https://') && text) {
        licences.push({ file, path: file, sha256: sha256(text), source: file, text });
      }
    }
  }

  return { declaredLicense: license ?? null, licences, name, reason, version };
};

/** Entries as text that ignores their order and the order of their fields. */
export const canonical = (entries) => {
  return entries
    .map((entry) => {
      return JSON.stringify(Object.entries(entry).toSorted());
    })
    .toSorted()
    .join('\n');
};

/** pnpm installs one version in several folders when its peer dependencies differ. */
const distinct = (entries) => {
  return [
    ...new Map(
      entries.map((entry) => {
        return [JSON.stringify(entry), entry];
      }),
    ).values(),
  ];
};

/** The entries `notice-sources.json` needs for one package. */
const expectedSources = (name, installed) => {
  /* oxlint-disable sort-keys -- The order the file uses, so an entry can be pasted in. */
  const packages = installed.map(({ declaredLicense, version }) => {
    return { key: `${name}@${version}`, name, version, declaredLicense };
  });
  const texts = installed.flatMap(({ declaredLicense, licences, version }) => {
    return licences.map(({ sha256: hash, source }) => {
      return { package: name, version, declaredLicense, source, sha256: hash };
    });
  });
  /* oxlint-enable sort-keys */

  return { packages: distinct(packages), texts: distinct(texts) };
};

/** The entries `notice-sources.json` has for one package. */
const recordedSources = (name, sources) => {
  return {
    packages: sources.packages.filter((entry) => {
      return entry.name === name;
    }),
    texts: sources.texts.filter((entry) => {
      return entry.package === name;
    }),
  };
};

const sourcesStep = (list, name, expected, recorded) => {
  if (canonical(expected) === canonical(recorded)) {
    return [];
  }

  if (expected.length === 0) {
    return [`In ${SOURCES}, remove the "${list}" entries for ${name}.`];
  }

  const entries = expected.map((entry) => {
    return `\n    ${JSON.stringify(entry)}`;
  });

  return [`In ${SOURCES}, make these the only "${list}" entries for ${name}:${entries.join('')}`];
};

export const headingLine = ({ file, name, version }) => {
  return `${name}@${version} — ${file}`;
};

const headingOf = (licence) => {
  return `"${headingLine(licence)}"`;
};

/** Compare one installed licence file with its section, or with the section of a version that is no longer installed. */
const compareLicence = (licence, sections, outdated) => {
  const heading = headingOf(licence);
  const sameFile = ({ file }) => {
    return file === licence.file;
  };

  const sameText = ({ text }) => {
    return text === licence.text;
  };

  const current = sections.filter((section) => {
    return sameFile(section) && section.version === licence.version;
  });
  const previous = outdated.filter(sameFile);

  if (current.length > 0 && current.every(sameText)) {
    return {};
  }

  const renamed = current.length === 0 && previous.find(sameText);

  if (renamed) {
    return { renamed, step: `In ${NOTICES}, rename the heading ${headingOf(renamed)} to ${heading}. The text below it is still right.` };
  }

  const changed = current.length + previous.length > 0;
  const part = licence.until ? `, up to its "${licence.until}" heading,` : '';
  const shared = changed ? ' If other packages share the old text, leave it for them and add a new section.' : '';

  return { changed, step: `In ${NOTICES}, put the exact text of ${relative(root, licence.path)}${part} under the heading ${heading}.${shared}` };
};

const versionsOf = (entries) => {
  return unique(
    entries.map(({ version }) => {
      return version;
    }),
  ).toSorted();
};

const summaryOf = (name, installed, sections, textChanged) => {
  const have = versionsOf(installed).join(' and ');
  const listed = versionsOf(sections).join(' and ');

  if (!have) {
    return `${name}: the notices list ${listed || 'it'}, but the app doesn't ship it.`;
  }

  if (!listed) {
    return `${name}: ${have} is installed, but the notices don't list it. ${installed[0].reason}`;
  }

  const versions = `${name}: installed ${have}, notices list ${listed}.`;

  if (textChanged) {
    return `${versions} The installed licence text differs from the one in the notices. Read the new text before you accept it.`;
  }

  return have === listed ? `${versions} Its licence files or their records differ.` : versions;
};

/**
 * What is wrong with one package's notices, or nothing. `steps` describes the edits to a person. The rest is what
 * update-package-notices.mjs needs to make them.
 */
const packageEdits = (name, installed, sections, sources) => {
  const licences = installed.flatMap((entry) => {
    return entry.licences.map((licence) => {
      return { ...licence, name, version: entry.version };
    });
  });
  const headings = new Set(licences.map(headingOf));
  const expected = expectedSources(name, installed);
  const recorded = recordedSources(name, sources);
  const installedVersions = versionsOf(installed);
  const outdated = sections.filter(({ version }) => {
    return !installedVersions.includes(version);
  });
  const results = licences.map((licence) => {
    return compareLicence(licence, sections, outdated);
  });
  const renamed = results.flatMap((result) => {
    return result.renamed ? [headingOf(result.renamed)] : [];
  });
  const unwanted = unique(sections.map(headingOf)).filter((heading) => {
    return !headings.has(heading) && !renamed.includes(heading);
  });
  const unlicensed = installed.flatMap(({ licences: files, version }) => {
    const step = `${name}@${version} has no licence file, so there is nothing to compare. Find the licence text for this version in its repository, and add it to ${NOTICES} under the heading "${name}@${version} — https://<address of the text>".`;

    return files.some(statesLicence) ? [] : [{ step, version }];
  });
  const steps = [
    ...unlicensed.map(({ step }) => {
      return step;
    }),
    ...results.flatMap(({ step }) => {
      return step ? [step] : [];
    }),
    ...(unwanted.length > 0 ? [`In ${NOTICES}, remove the heading ${unwanted.join(' and ')}, and its text unless other packages share it.`] : []),
    ...sourcesStep('packages', name, expected.packages, recorded.packages),
    ...sourcesStep('texts', name, expected.texts, recorded.texts),
  ];

  if (steps.length === 0) {
    return [];
  }

  const summary = summaryOf(
    name,
    installed,
    sections,
    results.some(({ changed }) => {
      return changed;
    }),
  );

  return [{ expected, licences, name, recorded, sections, steps: unique(steps), summary, unlicensed }];
};

/** The edits for each package whose notices are wrong. */
export const noticeEdits = ({ notices, packages, sources }) => {
  const recorded = sources.texts.map((entry) => {
    return { name: entry.package };
  });
  const names = unique(
    [...packages, ...notices, ...sources.packages, ...recorded].map(({ name }) => {
      return name;
    }),
  ).toSorted();

  return names.flatMap((name) => {
    const named = (entry) => {
      return entry.name === name;
    };

    return packageEdits(name, packages.filter(named), notices.filter(named), sources);
  });
};

/** One message for each package whose notices are wrong. */
export const noticeProblems = (state) => {
  return noticeEdits(state).map(({ steps, summary }) => {
    return [summary, ...steps].join('\n  - ');
  });
};

// GitHub reads each output line as a possible workflow command, and package names and versions come from the pull request.
const annotation = (text) => {
  return `::error::${text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')}`;
};

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const notices = parseNotices(readFileSync(join(root, NOTICES), 'utf8'));
  const packages = (await installedPackages()).map((entry) => {
    return readLicences(entry, notices);
  });
  const problems = noticeProblems({ notices, packages, sources: readJson(join(root, SOURCES)) });

  if (problems.length > 0) {
    const next = 'Make these edits, then run `pnpm run check:package-notices`. See "Updating package notices" in docs/NOTICES.md.';

    for (const problem of [...problems, next]) {
      if (process.env.GITHUB_ACTIONS === 'true') {
        console.log(annotation(problem));
      } else {
        console.error(`${problem}\n`);
      }
    }

    process.exitCode = 1;
  } else {
    console.log(`Verified package notices: ${packages.length} packages match their installed versions and licence texts.`);
  }
}
