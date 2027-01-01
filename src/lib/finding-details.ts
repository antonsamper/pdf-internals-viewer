import type { PdfActionReport } from '@/lib/pdf/document-actions';
import type { ResourceEntry } from '@/lib/pdf/resource-catalog';

import { executableExtension } from '@/lib/executable-file';
import { actionsOfKind, startsOnOpening } from '@/lib/pdf/action-kinds';
import { flattenActions } from '@/lib/pdf/document-actions';
import { plural } from '@/lib/pdf/plural';

const NOT_READ = 'part of the file may not have been read';
/** Long enough to show who a link leads to. Actions has the rest. */
const MAX_ADDRESS = 200;

const joined = (...parts: (string | false | undefined)[]) => {
  return parts.filter(Boolean).join(' · ');
};

const startingText = (count: number, what: string, verb: string) => {
  return count > 0 && `${what} ${verb}${count === 1 ? 's' : ''} when the document opens`;
};

/** What happens when the document opens. Only scripts and launch actions are said to run. */
const openingDetail = ({ actions }: PdfActionReport) => {
  const opening = actions.filter(startsOnOpening);
  const scripts = actionsOfKind(opening, 'scripts');
  const launches = actionsOfKind(opening, 'launch');
  const places = actionsOfKind(opening, 'internal');
  // A document-level script of another `/S` type is in two of them.
  const known = new Set(
    [...scripts, ...launches, ...places].map(({ key }) => {
      return key;
    })
  );
  const others = flattenActions(opening).length - known.size;
  const page = places.at(-1)?.target?.page;
  const running = [scripts.length && plural(scripts.length, 'script'), launches.length && plural(launches.length, 'launch action')]
    .filter(Boolean)
    .join(' and ');

  return joined(
    startingText(scripts.length + launches.length, running, 'run'),
    startingText(others, plural(others, 'other action'), 'start'),
    places.length > 0 && (page ? `Opens at page ${page.number}` : 'Opens at a set place')
  );
};

export const scriptDetail = (report: PdfActionReport, partial: boolean) => {
  return joined(report.total ? plural(report.total, 'action') : 'No actions found', openingDetail(report), partial && NOT_READ);
};

/** The first web address, already safe to show, and what goes after it. */
export const linkDetail = ({ actions }: PdfActionReport, partial: boolean) => {
  const links = actionsOfKind(actions, 'web-links');
  const addresses = new Set(
    links.flatMap(({ target }) => {
      return target?.text?.trim() ? [target.text] : [];
    })
  );
  const [first] = addresses;

  if (first === undefined) {
    return { text: joined(links.length ? 'No address could be read' : 'No web links found', partial && NOT_READ) };
  }

  return {
    address: first.length > MAX_ADDRESS ? `${first.slice(0, MAX_ADDRESS)}…` : first,
    text: joined(addresses.size > 1 && `and ${plural(addresses.size - 1, 'other address', 'other addresses')}`, partial && NOT_READ),
  };
};

/** How many files the downloads lead to, and how many of those can run code under any of their names. */
export const countFiles = (downloads: ResourceEntry['downloads']) => {
  const files = new Map<string, boolean>();

  for (const { filename, kind, streamId } of downloads) {
    files.set(streamId, files.get(streamId) || (kind === 'attachment' && executableExtension(filename) !== undefined));
  }

  return { files: files.size, programs: [...files.values()].filter(Boolean).length };
};

/** One card in Resources can hold several files, and several can lead to one file, so this gives the number of files when it differs. */
export const attachmentDetail = (cards: ResourceEntry[], partial: boolean) => {
  const { files, programs } = countFiles(
    cards.flatMap((card) => {
      return card.downloads;
    })
  );

  return joined(
    files === cards.length ? 'Files stored inside the PDF' : `${plural(files, 'file')} stored inside the PDF`,
    programs > 0 && `${programs.toLocaleString('en-US')} can run code`,
    partial && NOT_READ
  );
};
