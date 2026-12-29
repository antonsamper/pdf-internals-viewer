/** Update the third-party notices to match the packages the app ships. See "Updating package notices" in docs/NOTICES.md. */
import { readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  NOTICES,
  SOURCES,
  canonical,
  comparable,
  headingLine,
  installedPackages,
  noticeEdits,
  parseHeading,
  parseNotices,
  readLicences,
  splitNotices,
  unique,
} from './check-package-notices.mjs';

const RULE = '='.repeat(72);
const NOTE_WIDTH = 72;
const EMBEDPDF_LABEL = 'EmbedPDF packages';

const root = realpathSync(fileURLToPath(new URL('../', import.meta.url)));

const isVersion = (version) => {
  return (entry) => {
    return entry.version === version;
  };
};

const majorOf = (version) => {
  return version.split('.')[0];
};

/**
 * The versions whose notices an installed version takes over: its own once it's recorded, otherwise the ones that are
 * gone. When several are gone, the one with the same major version is the likeliest.
 */
const replacedVersions = (version, { expected, recorded, sections }) => {
  if (recorded.packages.some(isVersion(version))) {
    return [version];
  }

  const gone = unique(
    [...sections, ...recorded.packages].flatMap((entry) => {
      return expected.packages.some(isVersion(entry.version)) ? [] : [entry.version];
    }),
  );
  const sameMajor = gone.filter((other) => {
    return majorOf(other) === majorOf(version);
  });

  return [version, ...(sameMajor.length > 0 ? sameMajor : gone)];
};

const isReadable = ({ path }) => {
  try {
    return !new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path)).includes('\0');
  } catch {
    return false;
  }
};

/** What only a person can supply: a licence that isn't there, or that can't be copied. */
const missingTexts = (key, own, { name, sections, unlicensed }) => {
  const steps = unlicensed.flatMap((entry) => {
    return `${name}@${entry.version}` === key ? [entry.step] : [];
  });

  for (const { file, text, ...licence } of own) {
    const known = sections.some((section) => {
      return section.text === text;
    });

    if (!text) {
      const headings = sections.flatMap((section) => {
        return section.file === file ? [`"${headingLine(section)}"`] : [];
      });

      steps.push(
        `${file} is empty. Find the licence text for this version in its repository, and add it to ${NOTICES} under the heading "${key} — https://<address of the text>". Remove the heading ${headings.join(' and ')}, and its text unless other packages share it.`,
      );
    } else if (!known && !isReadable(licence)) {
      steps.push(`${file} isn't UTF-8 text. The package notices check can't compare it either, so scripts/check-package-notices.mjs needs to support its encoding first.`);
    }
  }

  return steps;
};

/** The installed texts the notices don't have for this package, and the texts it had that are gone. */
const changedTexts = (own, before, sections, projectRoot) => {
  const added = own.filter(({ text }) => {
    return (
      text &&
      !sections.some((section) => {
        return section.text === text;
      })
    );
  });
  const dropped = before.filter((old) => {
    const kept = own.some(({ text }) => {
      return text === old.text;
    });
    // The new text of the same file is up for review already.
    const changed = added.some(({ file }) => {
      return file === old.file;
    });

    return !kept && !changed;
  });

  return [
    ...added.map(({ file, path, until }) => {
      const old = before.find((section) => {
        return section.file === file;
      });
      const part = until ? `, up to its "${until}" heading` : '';

      return `${file} ${old ? `differs from the text under "${headingLine(old)}"` : 'is not in the notices'}. Read ${relative(projectRoot, path)}${part}.`;
    }),
    ...dropped.map((old) => {
      return `The package no longer publishes the text under "${headingLine(old)}". Check that the notices can drop it.`;
    }),
  ];
};

const changedDeclaration = (declaredLicense, recorded) => {
  const declared = JSON.stringify(declaredLicense);
  const before = unique(
    recorded.map((entry) => {
      return JSON.stringify(entry.declaredLicense);
    }),
  );

  if (before.length === 1 && before[0] === declared) {
    return [];
  }

  return [`Its package.json gives the licence as ${declared}${before.length > 0 ? `, and ${SOURCES} has ${before.join(' and ')}` : ''}.`];
};

/**
 * Why someone has to read a package's licence before its notices can change, for each version. A text needs no review
 * when the notices already have it for that package, whatever its version or file name.
 */
const reviewsOf = (edit, projectRoot) => {
  const { expected, licences, name, recorded, sections } = edit;

  return expected.packages.flatMap(({ declaredLicense, version }) => {
    const key = `${name}@${version}`;
    const own = licences.filter(isVersion(version));
    const versions = replacedVersions(version, edit);
    const isBefore = (entry) => {
      return versions.includes(entry.version);
    };

    const declared = recorded.packages.filter(isBefore);
    const missing = unique(missingTexts(key, own, edit));
    const reasons = unique([
      ...changedTexts(own, sections.filter(isBefore), sections, projectRoot),
      ...changedDeclaration(declaredLicense, declared.length > 0 ? declared : recorded.packages),
    ]);

    return missing.length + reasons.length > 0 ? [{ key, missing, reasons }] : [];
  });
};

/** The licence text as the package publishes it. Comparisons ignore the first line's indent, but the notices keep it. */
const publishedText = ({ path, until }) => {
  const text = readFileSync(path, 'utf8')
    .replace(/^\uFEFF/, '')
    .replaceAll('\r\n', '\n')
    .replace(/^(?:[^\S\n]*\n)+/, '');

  return (until ? text.slice(0, text.indexOf(`\n${until}\n`)) : text).trimEnd();
};

const headingsIn = ({ lines }) => {
  return lines.filter(parseHeading);
};

/** Add a line before the first package heading that sorts after it, or after the last one. */
const addHeading = (section, line) => {
  const next = section.lines.findIndex((other) => {
    return parseHeading(other) && other > line;
  });

  section.lines.splice(next === -1 ? section.lines.findLastIndex(parseHeading) + 1 : next, 0, line);
};

const addSection = (sections, line, text) => {
  const next = sections.findIndex((section) => {
    return headingsIn(section)[0] > line;
  });
  const last = sections.findLastIndex((section) => {
    return headingsIn(section).length > 0;
  });

  sections.splice(next === -1 ? last + 1 : next, 0, { body: `\n${text}\n\n`, lines: [line] });
};

/** Put one package's texts under the right headings. Every other heading and text stays as it is. */
const updateSections = (sections, { licences, name }) => {
  const texts = new Map(
    licences.map((licence) => {
      return [headingLine(licence), licence.text];
    }),
  );
  const isOwn = (line) => {
    return parseHeading(line)?.name === name;
  };

  for (const licence of licences) {
    const line = headingLine(licence);
    const same = sections.filter(({ body }) => {
      return comparable(body) === licence.text;
    });

    if (
      same.some(({ lines }) => {
        return lines.includes(line);
      })
    ) {
      continue;
    }

    // A section with a line kept by hand takes no other package.
    const target =
      same.find(({ lines }) => {
        return lines.some(isOwn);
      }) ??
      same.find(({ lines }) => {
        return lines.every(parseHeading);
      });

    if (target) {
      addHeading(target, line);
    } else {
      addSection(sections, line, publishedText(licence));
    }
  }

  return sections.flatMap((section) => {
    const lines = section.lines.filter((line) => {
      return !isOwn(line) || texts.get(line) === comparable(section.body);
    });

    if (lines.length === section.lines.length || lines.some(parseHeading)) {
      return [{ ...section, lines }];
    }

    if (lines.length > 0) {
      throw new Error(`The section for ${name} in ${NOTICES} has lines kept by hand. Edit or remove that section yourself, then run this again.`);
    }

    return [];
  });
};

const sameEntry = (left) => {
  return (right) => {
    return canonical([left]) === canonical([right]);
  };
};

/** Replace one package's entries where they stand. A new entry goes before the first one that sorts after it, or last. */
const updateEntries = (list, recorded, expected, sortKey) => {
  if (canonical(recorded) === canonical(expected)) {
    return list;
  }

  const added = expected.filter((entry) => {
    return !recorded.some(sameEntry(entry));
  });
  const updated = list.flatMap((entry) => {
    return !recorded.includes(entry) || expected.some(sameEntry(entry)) ? [entry] : added.splice(0, 1);
  });

  for (const entry of added) {
    const next = updated.findIndex((other) => {
      return sortKey !== undefined && sortKey(other) > sortKey(entry);
    });

    updated.splice(next === -1 ? updated.length : next, 0, entry);
  }

  return updated;
};

/** The installed versions whose heading, text or record isn't right yet. */
const changedVersions = ({ expected, licences, recorded, sections }) => {
  return expected.packages
    .map(({ version }) => {
      return version;
    })
    .filter((version) => {
      const placed = licences.filter(isVersion(version)).every((licence) => {
        return sections.some((section) => {
          return headingLine(section) === headingLine(licence) && section.text === licence.text;
        });
      });

      return (
        !placed ||
        ['packages', 'texts'].some((list) => {
          return canonical(expected[list].filter(isVersion(version))) !== canonical(recorded[list].filter(isVersion(version)));
        })
      );
    });
};

/** How the inventory note names one version: by package alone, or as `name 2.x` when others are installed too. */
const labelOf = (name, version, installed) => {
  const others = installed.filter((other) => {
    return other !== version;
  });

  if (others.length === 0) {
    return name;
  }

  const sharesMajor = others.some((other) => {
    return majorOf(other) === majorOf(version);
  });

  return `${name} ${sharesMajor ? version : `${majorOf(version)}.x`}`;
};

const labelCovers = (label, name) => {
  return (version) => {
    return [name, `${name} ${version}`, `${name} ${majorOf(version)}.x`].includes(label);
  };
};

/** Move the changed versions of one package to today's part of the note, and drop the versions that are gone. */
const updateGroups = (groups, edit, date) => {
  const { name, recorded } = edit;
  const installed = edit.expected.packages.map(({ version }) => {
    return version;
  });
  const changed = changedVersions(edit);
  const isEmbedPdf = name.startsWith('@embedpdf/');
  const added = new Set();

  if (isEmbedPdf) {
    // The note has one label for all of them.
    if (changed.length > 0) {
      added.add(EMBEDPDF_LABEL);
    }
  } else {
    for (const version of changed) {
      added.add(changed.length === installed.length ? name : labelOf(name, version, installed));
    }
  }

  const relabel = (label) => {
    if (added.has(label)) {
      return [];
    }

    if (label !== name && !label.startsWith(`${name} `)) {
      return [label];
    }

    const covered = installed.filter(labelCovers(label, name));
    const left = covered.filter((version) => {
      return !changed.includes(version);
    });

    return left.length === covered.length && left.length > 0
      ? [label]
      : left.map((version) => {
          return labelOf(name, version, installed);
        });
  };

  const isListed = groups.some(({ labels }) => {
    return isEmbedPdf && labels.includes(EMBEDPDF_LABEL);
  });
  const verb = recorded.packages.length > 0 || isListed ? 're-recorded' : 'added';
  const updated = groups.map((group) => {
    // A package recorded earlier today keeps its place.
    const today = group.labels.filter((label) => {
      return group.date === date && added.delete(label);
    });

    return {
      ...group,
      labels: group.labels.flatMap((label) => {
        return today.includes(label) ? [label] : relabel(label);
      }),
    };
  });

  if (added.size > 0) {
    const current = updated.find((group) => {
      return group.date === date && group.verb === verb;
    });

    if (current) {
      current.labels.push(...added);
    } else {
      const next = updated.findIndex((group) => {
        return group.date > date;
      });

      updated.splice(next === -1 ? updated.length : next, 0, { date, labels: [...added], verb });
    }
  }

  return updated.filter(({ labels }) => {
    return labels.length > 0;
  });
};

const wrap = (text) => {
  const lines = [''];

  for (const word of text.split(' ')) {
    const line = `${lines.at(-1)} ${word}`.trimStart();

    if (line.length > NOTE_WIDTH && lines.at(-1)) {
      lines.push(word);
    } else {
      lines[lines.length - 1] = line;
    }
  }

  return lines.join('\n');
};

/** Update the sentence at the top of the notices that says when each package was recorded. */
const updateNote = (intro, edits, date) => {
  const [note] = /^Inventory recorded [\s\S]*?\.(?=\n\n)/m.exec(intro) ?? [''];
  const [first, ...clauses] = note.slice(0, -1).replaceAll('\n', ' ').split('; ');
  const groups = clauses.map((clause) => {
    const [, labels, verb, day] = /^(.+) (added|re-recorded) (\d{4}-\d{2}-\d{2})$/.exec(clause) ?? [];

    return { date: day, labels: labels?.split(/, | and /), verb };
  });

  if (
    !/^Inventory recorded \d{4}-\d{2}-\d{2} from the installed packages$/.test(first) ||
    groups.some(({ labels }) => {
      return !labels;
    })
  ) {
    throw new Error(
      `Cannot read the inventory note at the top of ${NOTICES}. It should say "Inventory recorded <date> from the installed packages; <packages> re-recorded <date>; <packages> added <date>."`,
    );
  }

  let updated = groups;

  for (const edit of edits) {
    updated = updateGroups(updated, edit, date);
  }

  if (JSON.stringify(updated) === JSON.stringify(groups)) {
    return intro;
  }

  const text = updated.map(({ date: day, labels, verb }) => {
    const names = labels.length > 1 ? `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}` : labels[0];

    return `${names} ${verb} ${day}`;
  });

  return intro.replace(note, () => {
    return wrap(`${[first, ...text].join('; ')}.`);
  });
};

const versionList = (entries) => {
  return unique(
    entries.map(({ version }) => {
      return version;
    }),
  )
    .toSorted()
    .join(' and ');
};

const summaryOf = ({ expected, name, recorded, sections }) => {
  const before = versionList([...sections, ...recorded.packages]);
  const after = versionList(expected.packages);

  if (!after) {
    return `${name}: removed ${before || 'its records'}, because the app no longer ships it.`;
  }

  if (!before) {
    return `${name}: added ${after}.`;
  }

  return before === after ? `${name}: corrected the notices for ${after}.` : `${name}: changed from ${before} to ${after}.`;
};

/** Licence files that changed only outside the text in the notices. */
const fileChanges = ({ licences, recorded, sections }) => {
  return licences.flatMap(({ file, sha256, source, text, until }) => {
    const hashes = recorded.texts.flatMap((entry) => {
      return entry.source === source ? [entry.sha256] : [];
    });
    const sameText = sections.some((section) => {
      return section.file === file && section.text === text;
    });

    if (!sameText || hashes.length === 0 || hashes.includes(sha256)) {
      return [];
    }

    return until
      ? [`  ${file} changed, but only outside the part in the notices, which ends at its "${until}" heading. Recorded its new hash.`]
      : [`  ${file} changed only in its line endings or the space around its text. Recorded its new hash.`];
  });
};

/** What the command did for one package, and what is left to do by hand. */
const describe = (edit, intro) => {
  const { expected, name, sections } = edit;
  const gone = sections.find(({ version }) => {
    return intro.includes(`${name}@${version}`) && !expected.packages.some(isVersion(version));
  });

  return unique([
    summaryOf(edit),
    ...fileChanges(edit),
    ...(gone ? [`  The text above the first section still names ${name}@${gone.version}. Check it by hand.`] : []),
    ...(name.startsWith('@embedpdf/') ? ['  Follow "Upgrading EmbedPDF" in docs/NOTICES.md too. This command doesn\'t update the native notices.'] : []),
  ]);
};

const formatJson = (value) => {
  return `${JSON.stringify(value, null, 2)}\n`;
};

const stopMessage = ({ key, missing, reasons }) => {
  return [`${key}:`, ...missing, ...reasons].join('\n  - ');
};

/** Work out both files without writing them. Returns the reviews that are still needed, or the new texts. */
export const updateNotices = ({ accepted = [], date, installed, notices, projectRoot = root, sources }) => {
  const read = (text) => {
    const listed = parseNotices(text);

    return {
      notices: listed,
      packages: installed.map((entry) => {
        return readLicences(entry, listed);
      }),
    };
  };

  const recorded = JSON.parse(sources);
  const current = read(notices);
  const keys = current.packages.map(({ name, version }) => {
    return `${name}@${version}`;
  });
  const unknown = accepted.filter((key) => {
    return !keys.includes(key);
  });

  if (unknown.length > 0) {
    throw new Error(`The app doesn't ship ${unknown.join(' or ')}. Give --accept the name and installed version, such as ${keys[0] ?? 'name@1.0.0'}.`);
  }

  const edits = noticeEdits({ ...current, sources: recorded });

  if (edits.length === 0) {
    return { messages: [], notices, reviews: [], sources };
  }

  const reviews = edits
    .flatMap((edit) => {
      return reviewsOf(edit, projectRoot);
    })
    .filter(({ key, missing }) => {
      return missing.length > 0 || !accepted.includes(key);
    });

  if (reviews.length > 0) {
    return { messages: [], notices, reviews, sources };
  }

  if (formatJson(recorded) !== sources) {
    throw new Error(`${SOURCES} isn't formatted with two-space indents, so updating it would change other packages' lines.`);
  }

  const { intro, sections } = splitNotices(notices);
  const updated = { ...recorded };
  let blocks = sections;

  for (const edit of edits) {
    blocks = updateSections(blocks, edit);
    updated.packages = updateEntries(updated.packages, edit.recorded.packages, edit.expected.packages);
    updated.texts = updateEntries(updated.texts, edit.recorded.texts, edit.expected.texts, (entry) => {
      return `${entry.package}@${entry.version} ${entry.source}`;
    });
  }

  const text =
    updateNote(intro, edits, date) +
    blocks
      .map(({ body, lines }) => {
        return `${RULE}\n${lines.join('\n')}\n${RULE}\n${body}`;
      })
      .join('');
  const wrong = noticeEdits({ ...read(text), sources: updated });

  if (wrong.length > 0) {
    throw new Error(
      `The updated notices would still be wrong, so nothing was changed. Edit them by hand:\n${wrong
        .map(({ steps, summary }) => {
          return [summary, ...steps].join('\n  - ');
        })
        .join('\n')}`,
    );
  }

  return {
    messages: edits.flatMap((edit) => {
      return describe(edit, intro);
    }),
    notices: text,
    reviews: [],
    sources: formatJson(updated),
  };
};

/** Write every file under a temporary name first, so a failed write leaves the old files in place. */
const writeAll = (files) => {
  const pending = files.map(([path, text]) => {
    return { path, temporary: `${path}.tmp`, text };
  });

  try {
    for (const { temporary, text } of pending) {
      writeFileSync(temporary, text);
    }

    for (const { path, temporary } of pending) {
      renameSync(temporary, path);
    }
  } finally {
    for (const { temporary } of pending) {
      rmSync(temporary, { force: true });
    }
  }
};

/** Update both files in a project. Returns false, with neither file changed, when a licence needs a review. */
export const run = async ({ accepted, date, log = console, projectRoot = root }) => {
  const paths = [join(projectRoot, NOTICES), join(projectRoot, SOURCES)];
  const [notices, sources] = paths.map((path) => {
    return readFileSync(path, 'utf8');
  });
  const result = updateNotices({ accepted, date, installed: await installedPackages(projectRoot), notices, projectRoot, sources });

  if (result.reviews.length > 0) {
    log.error(`Nothing was changed. These licences need a review first:\n\n${result.reviews.map(stopMessage).join('\n\n')}\n`);

    const keys = result.reviews.flatMap(({ key, missing }) => {
      return missing.length > 0 ? [] : [`--accept ${key}`];
    });

    if (keys.length > 0) {
      log.error(`If the project can still ship what you read, add ${keys.join(' ')} to the command. See "Updating package notices" in docs/NOTICES.md.`);
    }

    return false;
  }

  if (result.notices === notices && result.sources === sources) {
    log.log('The package notices already match the installed packages. Nothing was changed.');

    return true;
  }

  writeAll([
    [paths[0], result.notices],
    [paths[1], result.sources],
  ]);
  log.log(`${result.messages.join('\n')}\n\nThe package notices now match the installed packages. Read the diff before you commit it.`);

  return true;
};

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { accept: { multiple: true, type: 'string' }, date: { type: 'string' } } });
  const date = values.date ?? new Date().toISOString().slice(0, 10);

  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error('Give --date as YYYY-MM-DD.');
  }

  if (!(await run({ accepted: values.accept, date }))) {
    process.exitCode = 1;
  }
}
