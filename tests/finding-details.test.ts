import { describe, expect, it } from 'vitest';

import type { PdfAction } from '../src/lib/pdf/document-actions';
import type { ResourceEntry } from '../src/lib/pdf/resource-catalog';

import { attachmentDetail, linkDetail, scriptDetail } from '../src/lib/finding-details';
import { RUNS_SCRIPT } from '../src/lib/pdf/document-actions';

let keys = 0;

const action = (fields: Partial<PdfAction> = {}): PdfAction => {
  return { context: '', entry: '/OpenAction', key: String(keys++), next: [], notes: [], trigger: 'When the document opens', ...fields };
};

const report = (...actions: PdfAction[]) => {
  return { actions, bookmarks: [], notes: [], total: 3 };
};

const goTo = action({ target: { label: 'Destination', page: { id: '9 0', number: 4 } }, type: 'GoTo' });
const script = action({ sensitive: RUNS_SCRIPT, type: 'JavaScript' });
const launch = action({ sensitive: 'Opens a file or app', type: 'Launch' });
const link = (text?: string) => {
  return action({ target: text === undefined ? undefined : { label: 'URI', text }, trigger: 'When the link is clicked', type: 'URI' });
};

describe('scriptDetail', () => {
  it('says that a go-to action opens at its page, and keeps "runs" for scripts and launch actions', () => {
    for (const [opening, text] of [
      [[goTo], 'Opens at page 4'],
      [[action({ destination: true })], 'Opens at a set place'],
      [[script], '1 script runs when the document opens'],
      [[script, { ...script, key: 'second' }, launch], '2 scripts and 1 launch action run when the document opens'],
      [[action({ type: 'URI' })], '1 other action starts when the document opens'],
      [[link('https://a.example/')], ''],
    ] as const) {
      expect(scriptDetail(report(...opening), false)).toBe(['3 actions', text].filter(Boolean).join(' · '));
    }
  });

  it('leaves out no action when a document-level script has another type', () => {
    expect(scriptDetail(report(action({ type: 'SubmitForm' }), { ...goTo, sensitive: RUNS_SCRIPT }), false)).toBe(
      '3 actions · 1 script runs when the document opens · 1 other action starts when the document opens · Opens at page 4'
    );
  });

  it('finds a script or program later in the chain of a go-to action', () => {
    expect(
      scriptDetail(
        report({
          ...goTo,
          next: [
            { ...script, trigger: 'Then' },
            { ...launch, trigger: 'Then' },
          ],
        }),
        false
      )
    ).toBe('3 actions · 1 script and 1 launch action run when the document opens · Opens at page 4');
  });

  it('says when part of the file may be missing', () => {
    expect(scriptDetail({ ...report(), total: 0 }, true)).toBe('No actions found · part of the file may not have been read');
  });
});

describe('linkDetail', () => {
  it('gives the first address and how many others there are, each once', () => {
    expect(linkDetail(report(link(), link(' '), link('https://a.example/'), link('https://a.example/')), false)).toEqual({
      address: 'https://a.example/',
      text: '',
    });
    expect(linkDetail(report(link('a'), link('b')), false).text).toBe('and 1 other address');
    expect(linkDetail(report(link('a'), link('b'), link('c')), true).text).toBe(
      'and 2 other addresses · part of the file may not have been read'
    );
  });

  it('cuts a long address, and tells no links from links without an address', () => {
    expect(linkDetail(report(link('x'.repeat(201))), false).address).toBe(`${'x'.repeat(200)}…`);
    expect(linkDetail(report(link('x'.repeat(200))), false).address).toBe('x'.repeat(200));
    expect(linkDetail(report(link()), false)).toEqual({ text: 'No address could be read' });
    expect(linkDetail(report(script), false)).toEqual({ text: 'No web links found' });
  });
});

describe('attachmentDetail', () => {
  const card = (...files: [string, string][]) => {
    return {
      downloads: files.map(([streamId, filename]) => {
        return { filename, kind: 'attachment', streamId, subset: false };
      }),
      kind: 'Attachment',
    } as unknown as ResourceEntry;
  };

  it('gives the number of files only when it differs from the cards, and counts a program once', () => {
    expect(attachmentDetail([card(['4 0', 'a.txt']), card(['5 0', 'b.EXE'])], false)).toBe('Files stored inside the PDF · 1 can run code');
    expect(attachmentDetail([card(['4 0', 'a.exe'], ['5 0', 'b.txt'])], false)).toBe('2 files stored inside the PDF · 1 can run code');
    expect(attachmentDetail([card(['4 0', 'a.exe']), card(['4 0', 'b.lnk'])], false)).toBe('1 file stored inside the PDF · 1 can run code');
  });
});
