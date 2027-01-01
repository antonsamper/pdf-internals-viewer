import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import { actionsPdf, crowdedNotesPdf } from '../scripts/fixtures/action-fixtures.mjs';
// @ts-expect-error Node ESM fixture generators have no declaration file.
import { classicPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { documentActions, flattenActions, scriptText } from '../src/lib/pdf/document-actions';
import { DocumentReceiver, DocumentTransfer } from '../src/lib/pdf/document-transfer';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { MAX_ARRAY_ITEMS } from '../src/lib/pdf/limits';

const inspect = async (bytes: Uint8Array) => {
  const document = await new PdfInspector().open(bytes, 'actions.pdf');

  return documentActions(
    document,
    new Map(
      document.objects.map((object) => {
        return [object.id, object];
      })
    )
  );
};

const page = (extra = '') => {
  return `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ${extra} >>`;
};

const minimal = (catalog: string, pageExtra = '', more: [number, string][] = []) => {
  return classicPdf([
    [1, `<< /Type /Catalog /Pages 2 0 R ${catalog} >>`],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, page(pageExtra)],
    ...more,
  ]).bytes as Uint8Array;
};

const streamResult = (bytes: number[], text = '') => {
  return {
    bytes: new Uint8Array(bytes),
    mode: 'decoded' as const,
    objectId: '9 0',
    text,
    truncated: false,
  };
};

describe('documentActions', () => {
  it('lists actions from the catalogue, document-level scripts, pages, annotations, form fields and outline', async () => {
    const report = await inspect(actionsPdf().bytes);
    const rows = report.actions.map((action) => {
      return [action.trigger, action.entry, action.holderId, action.type];
    });

    expect(rows).toEqual([
      ['When the document opens', '/OpenAction', '1 0', 'JavaScript'],
      ['Before the document closes', '/AA /WC', '1 0', 'SubmitForm'],
      ['When the document opens', '/Names /JavaScript', '20 0', 'JavaScript'],
      ['When the page opens', '/AA /O', '3 0', 'GoTo'],
      ['When the link is clicked', '/A', '10 0', 'URI'],
      ['When the link is clicked', '/A', '3 0', 'Launch'],
      ['When the link is clicked', '/A', '11 0', undefined],
      ['When a keystroke or selection changes it', '/AA /K', '13 0', 'JavaScript'],
      ['When the field value is validated', '/AA /V', '13 0', 'ImportData'],
      ['When the link is clicked', '/Dest', '22 0', undefined],
      ['When the bookmark is selected', '/A', '17 0', 'GoTo'],
      ['When the bookmark is selected', '/A', '18 0', undefined],
      ['When the bookmark is selected', '/Dest', '23 0', undefined],
    ]);
    expect(report.actions[2].context).toBe('Document-level script (init)');
    expect(report.actions[3].context).toBe('Page 1');
    expect(report.actions[5].context).toBe('Link annotation on page 1');
    expect(report.actions[7].context).toBe('Widget annotation (total) on page 2');
    expect(report.actions[9].context).toBe('Link annotation on page 2');
    expect(report.actions[10]).toMatchObject({ bookmark: 'Chapter one', context: 'Outline item' });
  });

  it('summarises targets and keeps script text as a decoded string or a stream to read', async () => {
    const [open, close, documentScript, , uri, launch, , keystroke, validate] = (await inspect(actionsPdf().bytes)).actions;

    expect(open.actionId).toBe('6 0');
    expect(open.target).toEqual({ label: 'Script', streamId: '14 0' });
    expect(close.target).toEqual({ label: 'Submit to', text: 'https://example.invalid/collect' });
    expect(documentScript).toMatchObject({
      actionId: '21 0',
      sensitive: 'Runs a script',
      target: { decodedString: true, label: 'Script', text: 'var sample = "Document-level sample text. Not run.";' },
    });
    expect(uri.target).toEqual({ label: 'URI', text: 'https://example.invalid/' });
    expect(launch.target).toEqual({ label: 'File', text: 'report.exe' });
    expect(
      [open, close, launch, keystroke, validate].map((action) => {
        return action.sensitive;
      })
    ).toEqual(['Runs a script', 'Sends form data', 'Opens a file or app', 'Runs a script', 'Loads form data']);
    expect(uri.sensitive).toBeUndefined();
    expect(keystroke.target).toEqual({ decodedString: true, label: 'Script', text: 'event.rc = true;' });
    expect(validate.target).toEqual({ label: 'File', text: 'values.fdf' });
  });

  it('keeps /Next chains in order, including arrays and shared actions', async () => {
    const uri = (await inspect(actionsPdf().bytes)).actions[4];

    expect(
      uri.next.map((action) => {
        return [action.entry, action.type, action.target?.text];
      })
    ).toEqual([
      ['/Next', 'Named', 'PrevPage'],
      ['/Next', 'JavaScript', undefined],
    ]);
    // Object 6 also runs on opening. Sharing it is not a cycle.
    expect(uri.next[1].notes).toEqual([]);
    expect(uri.next[1].actionId).toBe('6 0');
  });

  it('stops a /Next cycle with a note', async () => {
    const goTo = (await inspect(actionsPdf().bytes)).actions[3];

    expect(goTo.next).toHaveLength(1);
    const named = goTo.next[0];

    expect(named).toMatchObject({ actionId: '8 0', holderId: '7 0', type: 'Named' });
    expect(named.next).toHaveLength(1);
    expect(named.next[0].actionId).toBe('7 0');
    expect(named.next[0].notes[0]).toMatch(/^Cycle: \/Next leads back to 7 0 obj/);
    expect(named.next[0].next).toEqual([]);
  });

  it('notes malformed and unresolvable actions and keeps the rest', async () => {
    const report = await inspect(actionsPdf().bytes);
    const [noType, missing] = [report.actions[6], report.actions[11]];

    expect(noType.notes).toEqual(['The action dictionary has no /S action type.']);
    expect(missing.notes).toEqual(['99 0 R could not be resolved.']);
    expect(missing.actionId).toBeUndefined();
    expect(report.notes).toEqual(['Page 2 (4 0 obj): annotation 3 30 0 R could not be resolved.']);
    expect(report.total).toBe(15);
    expect(flattenActions(report.actions)).toHaveLength(17);
  });

  it('lists a widget reached from both the page and the form fields once', async () => {
    const actions = flattenActions((await inspect(actionsPdf().bytes)).actions);

    expect(
      actions.filter((action) => {
        return action.holderId === '13 0';
      })
    ).toHaveLength(2);
  });

  it('reads an /OpenAction destination array and explains other non-action values', async () => {
    const [destination] = (await inspect(minimal('/OpenAction [3 0 R /Fit]'))).actions;

    expect(destination).toMatchObject({ destination: true, notes: [], target: { label: 'Destination', text: '[ 3 0 R /Fit ]' } });
    expect(destination.type).toBeUndefined();
    const [name] = (await inspect(minimal('/OpenAction /Start'))).actions;

    expect(name.notes).toEqual(['Expected an action dictionary or a destination array, found a name.']);
    const [link] = (await inspect(minimal('', '/Annots [<< /Subtype /Link /A [1 2] >>]'))).actions;

    expect(link.notes).toEqual(['Expected an action dictionary, found an array.']);
  });

  it('notes a broken /AA entry, an unknown event and a missing target', async () => {
    const report = await inspect(minimal('/AA 5 0 R', '/AA << /Zz << /S /URI >> >>', [[5, '(not a dictionary)']]));

    expect(
      report.actions.map((action) => {
        return [action.trigger, action.notes];
      })
    ).toEqual([
      ['Additional actions', ['Expected an action dictionary, found a string.']],
      ['When the /Zz event fires', ['The /URI entry is missing or could not be read.']],
    ]);
  });

  it('stops an outline sibling loop and an /Annots value that is not an array', async () => {
    const report = await inspect(
      minimal('/Outlines 5 0 R', '/Annots 9 0 R', [
        [5, '<< /First 6 0 R >>'],
        [6, '<< /Title (Loop) /Next 7 0 R /A << /S /Named /N /FirstPage >> >>'],
        [7, '<< /Title (Back) /Next 6 0 R >>'],
        [9, '<< /Not /AnArray >>'],
      ])
    );

    expect(
      report.actions.map((action) => {
        return action.context;
      })
    ).toEqual(['Outline item']);
    expect(report.notes).toEqual([
      'Page 1 (3 0 obj): /Annots is not an array',
      'Outline: 6 0 obj is reached more than once, so the walk stops there.',
    ]);
  });

  it('reports no actions for a document without any', async () => {
    const report = await inspect(new Uint8Array(readFileSync('public/samples/minimal.pdf')));

    expect(report).toEqual({ actions: [], bookmarks: [], notes: [], total: 0 });
  });

  it.each(['3 0', '3 1', '3 2'])('resolves a destination to a page whatever its generation: %s R', async (reference) => {
    const report = await inspect(
      classicPdf([
        [1, `<< /Type /Catalog /Pages 2 0 R /OpenAction [${reference} R /Fit] >>`],
        [2, '<< /Type /Pages /Kids [3 1 R] /Count 1 >>'],
        [3, page()],
      ]).bytes
    );

    expect(report.actions[0].target?.page).toEqual({ id: '3 0', number: 1 });
    expect(report.actions[0].notes).toEqual([]);
  });

  it('numbers the page a destination leads to after a page listed twice as PDFium does', async () => {
    const report = await inspect(
      classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R /OpenAction [4 0 R /Fit] >>'],
        [2, '<< /Type /Pages /Kids [3 0 R 3 0 R 4 0 R 4 0 R] /Count 4 >>'],
        [3, page()],
        [4, page()],
      ]).bytes
    );

    expect(report.actions[0].target?.page).toEqual({ id: '4 0', number: 3 });
  });

  it('lists the actions of a page the page tree names twice once, under its first number', async () => {
    const report = await inspect(
      classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R /OpenAction [3 0 R /Fit] >>'],
        [2, '<< /Type /Pages /Kids [3 1 R 3 0 R 3 0 R] /Count 3 >>'],
        [3, page('/AA << /O << /S /Named /N /NextPage >> >>')],
      ]).bytes
    );

    expect(
      report.actions.map((action) => {
        return [action.trigger, action.context];
      })
    ).toEqual([
      ['When the document opens', 'Document catalogue'],
      ['When the page opens', 'Page 1'],
    ]);
    expect(report.actions[0].target?.page).toEqual({ id: '3 0', number: 1 });
    expect(report.notes).toEqual([]);
  });

  it('reads the opening-action sample as a single GoTo', async () => {
    const report = await inspect(new Uint8Array(readFileSync('public/samples/opening-action.pdf')));

    expect(report.actions).toHaveLength(1);
    expect(report.actions[0]).toMatchObject({
      actionId: '6 0',
      holderId: '1 0',
      target: { label: 'Destination', text: '[ 3 0 R /Fit ]' },
      trigger: 'When the document opens',
      type: 'GoTo',
    });
  });

  it('caps /Next fan-out through shared actions with a report note', async () => {
    const more = Array.from({ length: 30 }, (_, i): [number, string] => {
      return [10 + i, `<< /S /Named /N /NextPage /Next [${11 + i} 0 R ${11 + i} 0 R] >>`];
    });

    more.push([40, '<< /S /Named /N /NextPage >>']);
    const report = await inspect(minimal('/OpenAction 10 0 R', '', more));

    expect(report.total).toBe(5000);
    expect(flattenActions(report.actions)).toHaveLength(5000);
    expect(report.notes).toContain('The list stops at 5,000 actions. Later actions and destinations are not listed.');
  });

  it('stops a long chain of direct /Next dictionaries at 64 actions', async () => {
    const nested = Array.from({ length: 50 }).reduce<string>((inner) => {
      return `<< /S /Named /N /NextPage /Next ${inner} >>`;
    }, '<< /S /Named /N /LastPage >>');
    const more = Array.from({ length: 3 }, (_, i): [number, string] => {
      return [10 + i, nested.replace(/>>$/, ` >>`).replace('/LastPage', `/LastPage /Next ${11 + i} 0 R`)];
    });

    more.push([13, '<< /S /Named /N /FirstPage >>']);
    const report = await inspect(minimal('/OpenAction 10 0 R', '', more));
    const chain = flattenActions(report.actions);

    expect(chain).toHaveLength(64);
    expect(chain.at(-1)?.notes).toEqual(['The /Next chain is longer than 64 actions. Later actions are not listed.']);
    // Only the last row notes the cut, so the report says the list is incomplete.
    expect(report.notes).toEqual([]);
    expect(report.partial).toBe(true);
  });

  it('marks the list partial when an action cannot be read, but not when it points to a missing object', async () => {
    const hops = Array.from({ length: 10 }, (_, i): [number, string] => {
      return [10 + i, `${11 + i} 0 R`];
    });
    const missing = await inspect(minimal('/OpenAction 9 0 R'));
    const tooFar = await inspect(minimal('/OpenAction 10 0 R', '', [...hops, [20, '<< /S /JavaScript /JS (x;) >>']]));

    expect(missing.actions[0].notes).toEqual(['9 0 R could not be resolved.']);
    expect(missing.partial).toBeUndefined();
    expect(tooFar.actions[0].notes).toEqual([expect.stringMatching(/^Reference chain from \d+ 0 R is too long to follow\.$/)]);
    expect(tooFar.partial).toBe(true);
  });

  it('marks the list partial when the action cap is reached in the last source it reads', async () => {
    const items = Array.from({ length: 5001 }, (_, i): [number, string] => {
      const id = 10 + i;
      const next = i < 5000 ? ` /Next ${id + 1} 0 R` : '';

      return [id, `<< /Title (${i}) /Parent 9 0 R${next} /A << /S /Named /N /NextPage >> >>`];
    });
    const report = await inspect(minimal('/Outlines 9 0 R', '', [[9, '<< /Type /Outlines /First 10 0 R /Last 5010 0 R >>'], ...items]));

    expect(report.total).toBe(5000);
    expect(report.notes).toEqual(['The list stops at 5,000 actions. Later actions and destinations are not listed.']);
    expect(report.partial).toBe(true);
  });

  it('stops a /Next cycle through an indirect array', async () => {
    const report = await inspect(
      minimal('/OpenAction 5 0 R', '', [
        [5, '<< /S /Named /N /NextPage /Next 6 0 R >>'],
        [6, '[<< /S /Named /N /PrevPage /Next 6 0 R >>]'],
      ])
    );
    const [open] = report.actions;

    expect(open.next).toHaveLength(1);
    expect(open.next[0].notes[0]).toMatch(/^Cycle: \/Next leads back to 6 0 obj/);
  });

  it('bounds form fields whose /Kids repeat or loop through an indirect array', async () => {
    const kids = Array.from({ length: 3000 }, () => {
      return '6 0 R';
    }).join(' ');
    const repeated = await inspect(
      minimal('/AcroForm << /Fields [5 0 R] >>', '', [
        [5, `<< /T (parent) /Kids [${kids}] >>`],
        [6, '<< /T (child) /AA << /K << /S /JavaScript /JS (1;) >> >> >>'],
      ])
    );

    expect(repeated.actions).toHaveLength(1);
    expect(repeated.notes).toEqual(['Form fields: 6 0 obj is reached more than once, so the walk stops there.']);
    const looped = await inspect(minimal('/AcroForm << /Fields 7 0 R >>', '', [[7, '[<< /T (loop) /Kids 7 0 R >>]']]));

    expect(looped.notes).toEqual(['Form fields: a dictionary is reached more than once, so the walk stops there.']);
    const wide = await inspect(minimal(`/AcroForm << /Fields [${'<< /T (f) >> '.repeat(10_001)}] >>`));

    expect(wide.notes).toEqual(['Form fields: more than 10,000 items. Later items are not listed.']);
  });

  it('treats inherited JavaScript names such as /__proto__ as unknown', async () => {
    const report = await inspect(
      minimal('/OpenAction << /S /__proto__ /Next << /S /constructor >> >> /AA << /__proto__ << /S /URI /URI (x) >> >>')
    );

    expect(
      report.actions.map((action) => {
        return [action.trigger, action.type, action.sensitive, action.target];
      })
    ).toEqual([
      ['When the document opens', '__proto__', undefined, undefined],
      ['When the /__proto__ event fires', 'URI', undefined, { label: 'URI', text: 'x' }],
    ]);
    expect(report.actions[0].next[0]).toMatchObject({ sensitive: undefined, target: undefined, type: 'constructor' });
  });

  it('shows hidden characters, launch parameters, rendition scripts and long values as decoded text', async () => {
    const report = await inspect(
      minimal(
        // The file name is UTF-16BE "i", U+202E, "x": a right-to-left override that would reverse what follows.
        '/OpenAction << /S /Launch /Win << /F <FEFF0069202E0078> /P (/c start) >> >>',
        `/Annots [<< /Subtype /Link /A << /S /Rendition /JS (play();) >> >> << /Subtype /Link /A << /S /URI /URI (${'a'.repeat(1200)}) >> >> << /Subtype /Link /A << /S /JavaScript /JS (${'b'.repeat(5000)}) >> >>]`
      )
    );
    const [launch, rendition, uri, longScript] = report.actions;

    expect(launch.target?.detail).toBe('Parameters: /c start');
    const marked = await inspect(minimal('/OpenAction << /S /URI /URI <FEFF0061061C00AD0062> >>'));

    expect(marked.actions[0].target?.text).toBe('a⟨U+061C⟩⟨U+00AD⟩b');
    expect(launch.target?.text).toBe('i⟨U+202E⟩x');
    expect(rendition).toMatchObject({ sensitive: 'Runs a script', target: { decodedString: true, label: 'Script', text: 'play();' } });
    expect(uri.target).toMatchObject({ truncated: true });
    expect(uri.target?.text).toHaveLength(1001);
    expect(longScript.target).toMatchObject({ decodedString: true, truncated: true });
    expect(longScript.target?.text).toHaveLength(4097);
  });

  it('notes unreadable sources and scripts the panel does not list', async () => {
    const report = await inspect(
      minimal('/Names << /JavaScript << /Names [(init) 5 0 R] >> >> /AcroForm << /Fields [] /XFA 6 0 R >>', '', [
        [5, '<< /S /JavaScript /JS (1;) >>'],
        [6, '(xfa)'],
      ])
    );

    // The tree and the /Names dictionary are direct, so the catalogue holds the script.
    expect(report.actions).toMatchObject([{ actionId: '5 0', context: 'Document-level script (init)', holderId: '1 0' }]);
    expect(report.notes).toEqual(['The form in 1 0 obj has an /XFA entry. Scripts inside XFA forms are not listed here.']);
    const document = await new PdfInspector().open(minimal(''), 'broken.pdf');
    const objects = new Map(
      document.objects.map((object) => {
        return [object.id, object];
      })
    );

    objects.delete('1 0');
    objects.delete('3 0');
    expect(documentActions(document, objects).notes).toEqual([
      'The catalogue 1 0 obj could not be read, so catalogue, form field and outline actions are not listed.',
      'Page 1 (3 0 obj) could not be read, so its actions are not listed.',
    ]);
    expect(documentActions({ ...document, catalogId: undefined, pages: [] }, objects).notes).toEqual([
      'The trailer names no catalogue, so catalogue, form field and outline actions are not listed.',
      'No pages were read from the page tree, so page and annotation actions are not listed. See Issues.',
    ]);
  });

  it('lists each document-level script in a nested /Names /JavaScript tree with the node that holds it', async () => {
    const script = 'b = 2;';
    const report = await inspect(
      minimal('/Names 4 0 R', '', [
        [4, '<< /JavaScript 5 0 R >>'],
        [5, '<< /Kids [<< /Kids [6 0 R] >> 7 0 R] >>'],
        [6, '<< /Names [(first) 8 0 R (second) << /S /JavaScript /JS 9 0 R >>] >>'],
        [7, '<< /Kids [<< /Names [(third) << /JS (c = 3;) >>] >>] >>'],
        [8, '<< /S /JavaScript /JS (a = 1;) >>'],
        [9, `<< /Length ${script.length} >>\nstream\n${script}\nendstream`],
      ])
    );

    expect(
      report.actions.map((action) => {
        return [action.trigger, action.entry, action.context, action.holderId, action.actionId, action.sensitive];
      })
    ).toEqual([
      ['When the document opens', '/Names /JavaScript', 'Document-level script (first)', '6 0', '8 0', 'Runs a script'],
      ['When the document opens', '/Names /JavaScript', 'Document-level script (second)', '6 0', undefined, 'Runs a script'],
      // A direct leaf has no object of its own, so the row links to the nearest object above it.
      ['When the document opens', '/Names /JavaScript', 'Document-level script (third)', '7 0', undefined, 'Runs a script'],
    ]);
    const [first, second, third] = report.actions;

    expect(first.target).toEqual({ decodedString: true, label: 'Script', text: 'a = 1;' });
    expect(second.target).toEqual({ label: 'Script', streamId: '9 0' });
    // An entry without /S is still marked and its /JS is shown.
    expect(third.target).toEqual({ decodedString: true, label: 'Script', text: 'c = 3;' });
    expect(third.type).toBeUndefined();
    expect(third.notes).toEqual(['The action dictionary has no /S action type.']);
    expect(report.notes).toEqual([]);
  });

  it('stops a looping or very deep /Names /JavaScript tree with a note and keeps the other actions', async () => {
    const looped = await inspect(
      minimal('/Names << /JavaScript 5 0 R >>', '/AA << /O << /S /Named /N /NextPage >> >>', [
        [5, '<< /Kids [6 0 R] >>'],
        [6, '<< /Kids [5 0 R 6 0 R] /Names [(kept) << /S /JavaScript /JS (1;) >>] >>'],
      ])
    );

    expect(
      looped.actions.map((action) => {
        return action.context;
      })
    ).toEqual(['Document-level script (kept)', 'Page 1']);
    expect(looped.notes).toEqual([
      'Document-level scripts: 5 0 obj is reached more than once, so the walk stops there.',
      'Document-level scripts: 6 0 obj is reached more than once, so the walk stops there.',
    ]);
    const deep = Array.from({ length: 40 }, (_, i): [number, string] => {
      return [10 + i, `<< /Kids [${11 + i} 0 R] >>`];
    });

    deep.push([50, '<< /Names [(deepest) << /S /JavaScript /JS (1;) >>] >>']);
    const tooDeep = await inspect(minimal('/Names << /JavaScript 10 0 R >> /OpenAction << /S /Named /N /FirstPage >>', '', deep));

    expect(
      tooDeep.actions.map((action) => {
        return action.entry;
      })
    ).toEqual(['/OpenAction']);
    expect(tooDeep.notes).toEqual([
      'Document-level scripts: the tree is more than 32 levels deep, so the /Kids of 41 0 obj are not listed.',
    ]);
  });

  it('notes malformed /Names /JavaScript nodes and entries and lists the readable ones', async () => {
    const report = await inspect(
      minimal('/Names << /JavaScript 5 0 R >> /Outlines << /First 20 0 R >>', '', [
        [5, '<< /Kids [6 0 R 7 0 R 8 0 R 99 0 R (text) 9 0 R] >>'],
        [6, '<< /Kids (not an array) >>'],
        [7, '<< /Limits [(a) (z)] >>'],
        [8, '<< /Names [(good) << /S /JavaScript /JS (1;) >> /NotAString << /S /JavaScript /JS (2;) >> (broken) 98 0 R (orphan)] >>'],
        [9, '<< /Names 10 0 R >>'],
        [10, '42'],
        [20, '<< /Title (Still read) /A << /S /Named /N /FirstPage >> >>'],
      ])
    );

    expect(
      report.actions.map((action) => {
        return [action.context, action.holderId, action.sensitive, action.notes];
      })
    ).toEqual([
      ['Document-level script (good)', '8 0', 'Runs a script', []],
      ['Document-level script', '8 0', 'Runs a script', ["The script's name is a name, not a string."]],
      ['Document-level script (broken)', '8 0', 'Runs a script', ['98 0 R could not be resolved.']],
      ['Outline item', '20 0', undefined, []],
    ]);
    // The unresolved item says part of the tree wasn't read, so it comes before the notes about malformed nodes.
    expect(report.notes).toEqual([
      'Document-level scripts: 99 0 R could not be resolved.',
      'Document-level scripts: /Kids in 6 0 obj is not an array.',
      'Document-level scripts: 7 0 obj has neither /Names nor /Kids.',
      'Document-level scripts: /Names in 8 0 obj has an odd number of items. The last name has no script and is skipped.',
      'Document-level scripts: an item at 5 0/4 is not a dictionary',
      'Document-level scripts: /Names in 9 0 obj is not an array.',
    ]);
  });

  it('marks tree entries with another /S type or a non-dictionary value, and notes an unreadable /Names', async () => {
    const report = await inspect(
      minimal(
        '/Names << /JavaScript << /Names [(uri) << /S /URI /URI (https://example.invalid/) /JS (hidden();) >> (launch) << /S /Launch /F (a.exe) >> (bare) (x)] >> >>'
      )
    );

    expect(
      report.actions.map((action) => {
        return [action.type, action.sensitive, action.target, action.notes];
      })
    ).toEqual([
      [
        'URI',
        'Runs a script',
        { label: 'URI', text: 'https://example.invalid/' },
        ['The /S action type is /URI, not /JavaScript, and the entry also has a /JS script. Inspect it to read the script.'],
      ],
      ['Launch', 'Opens a file or app', { label: 'File', text: 'a.exe' }, []],
      [undefined, 'Runs a script', undefined, ['Expected an action dictionary, found a string.']],
    ]);
    const unreadable = await inspect(minimal('/Names 99 0 R'));

    expect(unreadable.notes).toEqual(["Document-level scripts: the catalogue's /Names could not be read. 99 0 R could not be resolved."]);
  });

  it('reads document-level scripts as text and never runs them', async () => {
    const scope = globalThis as { pivScriptRan?: number };
    const report = await inspect(
      minimal('/Names << /JavaScript << /Names [(probe) << /S /JavaScript /JS (globalThis.pivScriptRan = 1;) >>] >> >>')
    );

    expect(report.actions[0].target).toEqual({ decodedString: true, label: 'Script', text: 'globalThis.pivScriptRan = 1;' });
    expect(scope.pivScriptRan).toBeUndefined();
  });

  it('decodes script stream text by its byte order mark and shows hidden characters', () => {
    expect(scriptText(streamResult([0xfe, 0xff, 0x00, 0x61, 0x00, 0x3b]))).toEqual({ encoding: 'UTF-16BE', text: 'a;' });
    expect(scriptText(streamResult([0xff, 0xfe, 0x61, 0x00]))).toEqual({ encoding: 'UTF-16LE', text: 'a' });
    expect(scriptText(streamResult([0x61, 0x0a, 0x00], 'a\n\u0000'))).toEqual({ encoding: 'one character per byte', text: 'a\n⟨U+0000⟩' });
  });

  it('stops reading pages, form fields and the outline once the list holds 5000 actions', async () => {
    const link = '<< /Subtype /Link /Rect [0 0 1 1] /A << /S /Named /N /NextPage >> >> ';
    const pages = Array.from({ length: 60 }, (_, i): [number, string] => {
      return [10 + i, page(`/Annots [${link.repeat(100)}]`)];
    });
    const bytes = classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [998 0 R] >> /Outlines << /First 999 0 R >> >>'],
      [
        2,
        `<< /Type /Pages /Kids [${pages
          .map(([id]) => {
            return `${id} 0 R`;
          })
          .join(' ')}] /Count 60 >>`,
      ],
      ...pages,
    ]).bytes as Uint8Array;
    const document = await new PdfInspector().open(bytes, 'many-links.pdf');
    const objects = new Map(
      document.objects.map((object) => {
        return [object.id, object];
      })
    );

    // Pages 51 to 60 hold actions past the cap. Removing one would add a "could not be read" note if the walk reached it,
    // and the missing field and outline objects would add notes too.
    objects.delete(document.pages[55]);
    const report = documentActions(document, objects);

    expect(report.total).toBe(5000);
    expect(report.partial).toBe(true);
    expect(report.actions.at(-1)?.context).toBe('Link annotation on page 50');
    expect(report.notes).toEqual([
      'The list stops at 5,000 actions. Later actions and destinations are not listed.',
      'The list stopped before these sources were read, so any actions in them are not listed: form fields, the outline.',
    ]);
  });

  it('names the sources a full list of document-level scripts leaves unread', async () => {
    const scripts = Array.from({ length: 5000 }, (_, index) => {
      return `(s${index}) << /S /JavaScript /JS (n = ${index};) >>`;
    }).join(' ');
    const report = await inspect(
      minimal(
        '/Names << /JavaScript << /Names [' + scripts + '] >> >> /AcroForm << /Fields [4 0 R] >> /Outlines << /First 5 0 R >>',
        '/AA << /O << /S /Named /N /NextPage >> >>',
        [
          [4, '<< /T (total) /A << /S /Named /N /NextPage >> >>'],
          [5, '<< /Title (One) /A << /S /Named /N /NextPage >> >>'],
        ]
      )
    );

    expect(report.total).toBe(5000);
    expect(report.actions.at(-1)?.context).toBe('Document-level script (s4999)');
    expect(report.notes).toEqual([
      'The list stops at 5,000 actions. Later actions and destinations are not listed.',
      'The list stopped before these sources were read, so any actions in them are not listed: pages with their annotations, form fields, the outline.',
    ]);
  });

  it('names document-level scripts as unread when catalogue actions fill the list, and skips sources the file lacks', async () => {
    const more = Array.from({ length: 30 }, (_, i): [number, string] => {
      return [10 + i, `<< /S /Named /N /NextPage /Next [${11 + i} 0 R ${11 + i} 0 R] >>`];
    });

    more.push([40, '<< /S /Named /N /NextPage >>']);
    const report = await inspect(
      minimal('/OpenAction 10 0 R /Names << /JavaScript << /Names [(a) << /S /JavaScript /JS (a;) >>] >> >>', '', more)
    );

    expect(report.notes).toEqual([
      'The list stops at 5,000 actions. Later actions and destinations are not listed.',
      'The list stopped before these sources were read, so any actions in them are not listed: document-level scripts, pages with their annotations.',
    ]);
  });

  it('names an unreadable /Names as unread document-level scripts when the list is full', async () => {
    const more = Array.from({ length: 30 }, (_, i): [number, string] => {
      return [10 + i, `<< /S /Named /N /NextPage /Next [${11 + i} 0 R ${11 + i} 0 R] >>`];
    });

    more.push([40, '<< /S /Named /N /NextPage >>']);
    const report = await inspect(minimal('/OpenAction 10 0 R /Names 99 0 R', '', more));

    expect(report.notes).toEqual([
      'The list stops at 5,000 actions. Later actions and destinations are not listed.',
      'The list stopped before these sources were read, so any actions in them are not listed: document-level scripts, pages with their annotations.',
    ]);
  });

  it('stops a walk that would visit one shared /Annots array on every page, and the document still opens', async () => {
    // 2,000 pages share one array of 2,000 references to the same link, so a full walk makes 4,000,000 visits.
    const pages = Array.from({ length: 2000 }, (_, index) => {
      return 100 + index;
    });
    const kids = pages
      .map((id) => {
        return `${id} 0 R`;
      })
      .join(' ');
    const bytes = classicPdf([
      [1, '<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [11 0 R] >> /Outlines << /First 12 0 R >> >>'],
      [2, `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`],
      [
        9,
        `[${Array.from({ length: 2000 }, () => {
          return '10 0 R';
        }).join(' ')}]`,
      ],
      [10, '<< /Type /Annot /Subtype /Link /Rect [0 0 10 10] >>'],
      [11, '<< /T (f) /A << /S /Named /N /NextPage >> >>'],
      [12, '<< /Title (o) /A << /S /Named /N /NextPage >> >>'],
      ...pages.map((id, index): [number, string] => {
        return [id, page(`/Annots 9 0 R${index ? '' : ' /AA << /O << /S /GoTo /D [100 0 R /Fit] >> >>'}`)];
      }),
    ]).bytes as Uint8Array;
    const document = await new PdfInspector().open(bytes, 'shared-annots.pdf');
    const sender = new DocumentTransfer(document);
    const receiver = new DocumentReceiver();
    const start = process.cpuUsage();
    let done = false;

    while (!done) {
      const batch = structuredClone(sender.next());

      receiver.accept(batch.items);
      done = batch.done;
    }

    const used = process.cpuUsage(start);
    const opened = receiver.finish();

    expect(opened.pages).toHaveLength(2000);
    const report = opened.indexes?.actions;

    expect(
      report?.actions.map((action) => {
        return [action.trigger, action.context, action.type];
      })
    ).toEqual([['When the page opens', 'Page 1', 'GoTo']]);
    expect(report?.notes).toEqual([
      'The list stops after 500,000 steps. Later actions and destinations are not listed.',
      'The list stopped before these sources were read, so any actions in them are not listed: form fields, the outline.',
    ]);
    expect(report?.partial).toBe(true);
    // The full walk takes several seconds; the budget keeps the whole transfer well under the 15-second request limit.
    // It counts CPU time, so time spent waiting for a core on a busy machine doesn't use it up.
    // Mutation testing instruments every branch, which makes the walk several times slower, so it skips the budget.
    if (!process.env.STRYKER_MUTATOR_WORKER) {
      expect((used.user + used.system) / 1000).toBeLessThan(5000);
    }
  });

  it('reads keys after an array past the value limit, and notes an /Annots array cut short', async () => {
    // Two arrays at the item limit use up the object's value budget.
    const zeros = `[${Array.from({ length: MAX_ARRAY_ITEMS }, () => {
      return '0';
    }).join(' ')}]`;
    const padding = `/P1 ${zeros} /P2 ${zeros}`;
    const report = await inspect(
      minimal(
        `${padding} /OpenAction << /S /JavaScript /JS (app.alert(1)) >>`,
        `${padding} /Annots [<< /Subtype /Link /A << /S /URI /URI (https://example.com) >> >>]`
      )
    );

    expect(
      report.actions.map((action) => {
        return [action.entry, action.type];
      })
    ).toEqual([['/OpenAction', 'JavaScript']]);
    expect(report.notes).toContain('Page 1 (3 0 obj): /Annots: 1 item past the inspection limit is not read.');
  }, 30_000);
});

/** `count` numbers starting at `first`, joined as references. */
const references = (first: number, count: number) => {
  return Array.from({ length: count }, (_, index) => {
    return `${first + index} 0 R`;
  }).join(' ');
};

describe('partial-read notes', () => {
  it('shows that the outline was cut short when 200 notes about junk annotations come first', async () => {
    const report = await inspect(crowdedNotesPdf().bytes);

    expect(report.total).toBe(0);
    expect(report.partial).toBe(true);
    expect(report.notes).toHaveLength(201);
    expect(report.notes[0]).toBe('Outline: more than 10,000 items. Later items are not listed.');
    expect(report.notes[1]).toBe('Page 1 (3 0 obj): annotation 1 is not a dictionary');
    expect(report.notes.at(-1)).toBe('Page 1 (3 0 obj): annotation 200 is not a dictionary');
  });

  it('counts only the hidden notes about problems in the file in the last line', async () => {
    const one = await inspect(crowdedNotesPdf({ junk: 201 }).bytes);

    expect(one.notes).toHaveLength(202);
    expect(one.notes[0]).toBe('Outline: more than 10,000 items. Later items are not listed.');
    expect(one.notes.at(-2)).toBe('Page 1 (3 0 obj): annotation 200 is not a dictionary');
    expect(one.notes.at(-1)).toBe('1 more note is not shown.');
    const many = await inspect(crowdedNotesPdf({ junk: 1500 }).bytes);

    expect(many.notes).toHaveLength(202);
    expect(many.notes.at(-1)).toBe('1,300 more notes are not shown.');
  });

  it('keeps the first partial-read note for each source and cause, and counts the ones that do not fit separately', async () => {
    // 300 dangling annotation references, then 250 junk entries, on one page.
    const annots = `/Annots [${references(900, 300)} ${'0 '.repeat(250)}]`;
    // A /Names /JavaScript chain 31 levels deep whose last node has 300 kids, each with /Kids of its own.
    const chain = Array.from({ length: 31 }, (_, index): [number, string] => {
      return [10 + index, `<< /Kids [${index === 30 ? references(100, 300) : `${11 + index} 0 R`}] >>`];
    });
    const kids = Array.from({ length: 300 }, (_, index): [number, string] => {
      return [100 + index, '<< /Kids [10 0 R] >>'];
    });
    const report = await inspect(minimal('/Names << /JavaScript 10 0 R >>', annots, [...chain, ...kids]));

    // The later depth notes fill the 200-note list; 99 of them and 299 annotation notes don't fit.
    expect(report.notes.slice(0, 3)).toEqual([
      'Document-level scripts: the tree is more than 32 levels deep, so the /Kids of 100 0 obj are not listed.',
      'Page 1 (3 0 obj): annotation 1 900 0 R could not be resolved.',
      'Document-level scripts: the tree is more than 32 levels deep, so the /Kids of 101 0 obj are not listed.',
    ]);
    expect(report.notes.slice(-3)).toEqual([
      'Document-level scripts: the tree is more than 32 levels deep, so the /Kids of 300 0 obj are not listed.',
      '398 more notes about unread parts of sources are not shown.',
      '250 more notes are not shown.',
    ]);
    expect(report.notes).toHaveLength(204);
  });

  it('shows every partial-read note while the note list has room', async () => {
    const report = await inspect(minimal('', '/Annots [30 0 R 31 0 R 32 0 R]'));

    expect(report.notes).toEqual([
      'Page 1 (3 0 obj): annotation 1 30 0 R could not be resolved.',
      'Page 1 (3 0 obj): annotation 2 31 0 R could not be resolved.',
      'Page 1 (3 0 obj): annotation 3 32 0 R could not be resolved.',
    ]);
  });

  it('keeps a page whose /Annots is unreadable apart from unreadable annotations on an earlier page', async () => {
    const report = await inspect(
      classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>'],
        [3, page(`/Annots [${references(900, 2)} ${'0 '.repeat(250)}]`)],
        [4, page('/Annots 99 0 R')],
      ]).bytes as Uint8Array
    );

    expect(report.notes.slice(0, 3)).toEqual([
      'Page 1 (3 0 obj): annotation 1 900 0 R could not be resolved.',
      'Page 2 (4 0 obj): /Annots 99 0 R could not be resolved.',
      'Page 1 (3 0 obj): annotation 2 901 0 R could not be resolved.',
    ]);
    expect(report.notes.at(-1)).toBe('51 more notes are not shown.');
  });

  it('notes an /Outlines, /AcroForm or field /Kids entry that could not be read', async () => {
    const report = await inspect(minimal('/Outlines 40 0 R /AcroForm << /Fields [5 0 R] >>', '', [[5, '<< /T (parent) /Kids 41 0 R >>']]));

    expect(report.notes).toEqual([
      'Form fields: /Kids in 5 0 could not be read. 41 0 R could not be resolved.',
      "Outline: the catalogue's /Outlines could not be read. 40 0 R could not be resolved.",
    ]);
    const form = await inspect(minimal('/AcroForm 42 0 R'));

    expect(form.notes).toEqual(["Form fields: the catalogue's /AcroForm could not be read. 42 0 R could not be resolved."]);
  });

  it('keeps an unreadable /Kids array apart from an unreadable tree item', async () => {
    const report = await inspect(
      minimal('/Names << /JavaScript 10 0 R >>', '', [
        [10, '<< /Kids [43 0 R 11 0 R] >>'],
        [11, '<< /Kids 44 0 R >>'],
      ])
    );

    expect(report.notes).toEqual([
      'Document-level scripts: 43 0 R could not be resolved.',
      'Document-level scripts: /Kids in 11 0 obj could not be read. 44 0 R could not be resolved.',
    ]);
  });

  it('notes a page whose record holds no dictionary', async () => {
    const document = await new PdfInspector().open(minimal('', '/AA << /O << /S /JavaScript /JS (1;) >> >>'), 'raw-page.pdf');
    const objects = new Map(
      document.objects.map((object) => {
        return [object.id, object.id === '3 0' ? { ...object, value: { text: '<< ... >>', type: 'raw' as const } } : object];
      })
    );
    const report = documentActions(document, objects);

    expect(report.total).toBe(0);
    expect(report.notes).toEqual(['Page 1 (3 0 obj) could not be read, so its actions are not listed.']);
  });

  it('keeps the note that the walk stopped early when junk notes fill the note limit', async () => {
    const document = await new PdfInspector().open(crowdedNotesPdf({ junk: 250, outline: 5 }).bytes, 'stopped.pdf');
    const objects = new Map(
      document.objects.map((object) => {
        return [object.id, object];
      })
    );
    const get = objects.get.bind(objects);

    // The first outline item's lookup fails, after the page and its annotations are read.
    objects.get = (id: string) => {
      if (id === '10 0') {
        throw new Error('Lookup failed.');
      }

      return get(id);
    };

    const report = documentActions(document, objects);

    expect(report.notes[0]).toBe('The action walk stopped early: Lookup failed.');
    expect(report.notes.at(-1)).toBe('50 more notes are not shown.');
    expect(report.notes).toHaveLength(202);
  });

  it('keeps the other-catalogue and XFA notes when notes about junk annotations fill the note limit', async () => {
    const report = await inspect(
      classicPdf([
        [1, `<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [] /XFA 9 0 R >> >>`],
        [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
        [3, page(`/Annots [${'0 '.repeat(250)}]`)],
        [4, '<< /Type /Catalog /Pages 2 0 R >>'],
        [9, '<< >>'],
      ]).bytes as Uint8Array
    );

    expect(report.notes.slice(0, 2)).toEqual([
      "This file has 2 catalogues. Actions reads 1 0 obj, the trailer's /Root. The other catalogue, object 4, is not read.",
      'The form in 1 0 obj has an /XFA entry. Scripts inside XFA forms are not listed here.',
    ]);
    expect(report.notes.at(-1)).toBe('50 more notes are not shown.');
  });
});

const link = (destination: string, type = 'GoTo') => {
  return `<< /Subtype /Link /A << /S /${type} /D ${destination} >> >>`;
};

const destLink = (destination: string) => {
  return `<< /Subtype /Link /Dest ${destination} >>`;
};

/** Two pages, 3 0 and 4 0. Page 1 holds a link for each destination, in order, made by `make`. */
const links = async (catalog: string, destinations: string[], more: [number, string][] = [], make = link) => {
  const bytes = classicPdf([
    [1, `<< /Type /Catalog /Pages 2 0 R ${catalog} >>`],
    [2, '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>'],
    [
      3,
      page(
        `/Annots [${destinations
          .map((destination) => {
            return make(destination);
          })
          .join(' ')}]`
      ),
    ],
    [4, page()],
    ...more,
  ]).bytes as Uint8Array;
  const report = await inspect(bytes);

  return {
    notes: report.notes,
    rows: report.actions.map((action) => {
      return [action.target?.page?.number, action.notes];
    }),
  };
};

/** A /Names /Dests root whose /Kids list `empty` inline leaves, then the leaf that holds (a). */
const wideTree = (empty: number) => {
  return links(
    `/Names << /Dests << /Kids [${'<< /Names [] >> '.repeat(empty)} 6 0 R] >> >>`,
    ['(a)'],
    [[6, '<< /Names [(a) [4 0 R /Fit]] >>']]
  );
};

describe('go-to destination pages', () => {
  it('resolves an explicit destination array to its page', async () => {
    const report = await inspect(minimal('', `/Annots [${link('[3 0 R /Fit]')}]`));

    expect(report.actions[0].target).toEqual({ label: 'Destination', page: { id: '3 0', number: 1 }, text: '[ 3 0 R /Fit ]' });
    expect(report.actions[0].notes).toEqual([]);
    expect((await links('', ['[4 0 R /XYZ 0 792 0]'])).rows).toEqual([[2, []]]);
  });

  it('resolves an /OpenAction destination array', async () => {
    const report = await inspect(minimal('/OpenAction [3 0 R /Fit]'));
    const [open] = report.actions;

    expect(report.total).toBe(0);

    expect(open.target?.page).toEqual({ id: '3 0', number: 1 });
  });

  it('looks names up in the /Names /Dests tree, through /Kids, references and /D dictionaries', async () => {
    const report = await links(
      '/Names << /Dests 5 0 R >>',
      ['(a)', '(b)', '(c)'],
      [
        [5, '<< /Kids [6 0 R 7 0 R] >>'],
        [6, '<< /Limits [(a) (b)] /Names [(a) [3 0 R /Fit] (b) 8 0 R] >>'],
        [7, '<< /Limits [(c) (c)] /Names [(c) << /D [4 0 R /XYZ 0 0 0] >>] >>'],
        [8, '[4 0 R /Fit]'],
      ]
    );

    expect(report).toEqual({
      notes: [],
      rows: [
        [1, []],
        [2, []],
        [2, []],
      ],
    });
  });

  it('matches keys by their bytes, so keys that decode to the same text stay apart, and keeps the first of a repeated key', async () => {
    const report = await links('/Names << /Dests << /Names [(A) [3 0 R /Fit] <FEFF0041> [4 0 R /Fit] (A) [4 0 R /Fit]] >> >>', [
      '(A)',
      '<FEFF0041>',
      '<41>',
      '<41AD>',
    ]);

    expect(report.rows).toEqual([
      [1, []],
      [2, []],
      [1, []],
      [undefined, ["The name is not in /Names /Dests or the catalogue's /Dests, so its page is not resolved."]],
    ]);
    expect(report.notes).toEqual([
      'Named destinations: /Names in a tree node written inline repeats a key listed earlier. The first entry is used.',
    ]);
  });

  it('looks names up in the catalogue /Dests dictionary, and each kind of key falls back to the other source', async () => {
    const report = await links('/Dests << /Intro [4 0 R /Fit] /a [4 0 R /Fit] >> /Names << /Dests << /Names [(a) [3 0 R /Fit]] >> >>', [
      '/Intro',
      '(Intro)',
      '/a',
      '(a)',
      '/Chap#20One',
    ]);

    expect(report.rows.slice(0, 4)).toEqual([
      [2, []],
      [2, []],
      [2, []],
      [1, []],
    ]);
    expect(report.rows[4]).toEqual([
      undefined,
      ["The name is not in /Names /Dests or the catalogue's /Dests, so its page is not resolved."],
    ]);
    expect(report.notes).toEqual([]);
  });

  it('notes a destination that leads to no page', async () => {
    const report = await links(
      '/Dests << /Number 5 /Wrapped << /X 1 >> /Missing 99 0 R >>',
      ['[-1 /Fit]', '[99 0 R /Fit]', '[2 0 R /Fit]', '[]', '12', '/Number', '/Wrapped', '/Missing'],
      []
    );

    expect(report.rows).toEqual([
      [undefined, ['The destination starts with a number, not a page reference, so its page is not resolved.']],
      [undefined, ["The destination's page 99 0 R is not one of the pages read from the page tree."]],
      [undefined, ["The destination's page 2 0 R is not one of the pages read from the page tree."]],
      [undefined, ['The destination array is empty, so it names no page.']],
      [undefined, ['The destination is a number, not an array, name or string.']],
      [undefined, ['The named destination is a number, not a destination array.']],
      [undefined, ["The named destination's /D is a missing value, not a destination array."]],
      [undefined, ['99 0 R could not be resolved.']],
    ]);
    expect(report.notes).toEqual([]);
  });

  it('notes problems in the named destination sources and says a name may be in the unread part', async () => {
    const report = await links(
      '/Dests 5 0 R /Names << /Dests << /Kids [6 0 R 7 0 R 8 0 R 9 0 R] >> >>',
      ['(a)', '(b)', '(nowhere)'],
      [
        [5, '(not a dictionary)'],
        [6, '<< /Names [(a) [3 0 R /Fit] /b [4 0 R /Fit] (b)] >>'],
        [7, '<< /Kids 10 0 R >>'],
        [8, '<< /Kids [6 0 R] >>'],
        [9, '(not a node)'],
        [10, '(not an array)'],
      ]
    );

    expect(report.notes).toEqual([
      "Named destinations: the catalogue's /Dests is not a dictionary.",
      'Named destinations: /Names in 6 0 obj has an odd number of items. The last key has no destination and is skipped.',
      'Named destinations: /Names in 6 0 obj has a key that is not a string. It is skipped.',
      'Named destinations: /Kids in 7 0 obj is not an array.',
      'Named destinations: 6 0 obj is listed in /Kids more than once, so it is read once.',
      'Named destinations: a tree node is not a dictionary.',
    ]);
    expect(report.rows).toEqual([
      [1, []],
      [
        undefined,
        ["The name is not in the parts of /Names /Dests and the catalogue's /Dests that could be read, so its page is not resolved."],
      ],
      [
        undefined,
        ["The name is not in the parts of /Names /Dests and the catalogue's /Dests that could be read, so its page is not resolved."],
      ],
    ]);
  });

  it.each([
    ['the catalogue /Dests is not a dictionary', '/Dests 5 0 R', [[5, '(x)']]],
    ['a key is not a string', '/Names << /Dests << /Names [/k [3 0 R /Fit]] >> >>', []],
    ['/Kids is not an array', '/Names << /Dests << /Kids 5 0 R >> >>', [[5, '(x)']]],
    ['a tree node is not a dictionary', '/Names << /Dests << /Kids [5 0 R] >> >>', [[5, '(x)']]],
    ['the catalogue /Names is not a dictionary', '/Names 5 0 R', [[5, '(x)']]],
  ] as [string, string, [number, string][]][])('says a missing name may be in the unread part when %s', async (_, catalog, more) => {
    const report = await links(catalog, ['(nowhere)'], more);

    expect(report.rows).toEqual([
      [
        undefined,
        ["The name is not in the parts of /Names /Dests and the catalogue's /Dests that could be read, so its page is not resolved."],
      ],
    ]);
  });

  it('reads a /Names array shared by several nodes once', async () => {
    const report = await links(
      '/Names << /Dests << /Kids [6 0 R 7 0 R] >> >>',
      ['(a)'],
      [
        [6, '<< /Names 8 0 R >>'],
        [7, '<< /Names 8 0 R >>'],
        [8, '[(a) [4 0 R /Fit]]'],
      ]
    );

    expect(report).toEqual({
      notes: ['Named destinations: /Names in 7 0 obj is an array already read, so it is skipped.'],
      rows: [[2, []]],
    });
  });

  it('stops a /Names /Dests tree with more than 10000 nodes', async () => {
    const wide = await wideTree(9999);

    expect(wide.notes).toEqual(['Named destinations: more than 10,000 tree nodes. Later names are not read.']);
    expect(wide.rows[0][1]).toEqual([
      "The name is not in the parts of /Names /Dests and the catalogue's /Dests that could be read, so its page is not resolved.",
    ]);
    expect((await wideTree(9998)).rows).toEqual([[2, []]]);
  });

  it('queues a /Kids reference listed many times once', async () => {
    const report = await links(
      `/Names << /Dests << /Kids [${'6 0 R '.repeat(20_000)}] >> >>`,
      ['(a)'],
      [[6, '<< /Names [(a) [4 0 R /Fit]] >>']]
    );

    expect(report).toEqual({
      notes: ['Named destinations: 6 0 obj is listed in /Kids more than once, so it is read once.'],
      rows: [[2, []]],
    });
  });

  it('does not match names that the parser could not decode exactly, or names that are too long', async () => {
    const long = 'x'.repeat(1025);
    const report = await links(
      `/Dests << /caf#E9 [4 0 R /Fit] /ok [4 0 R /Fit] >> /Names << /Dests << /Names [(${long}) [4 0 R /Fit] (é) [4 0 R /Fit]] >> >>`,
      ['/caf#E8', `(${long})`, '/ok', '<FEFF00E9>', '(\\351)']
    );

    expect(report.rows).toEqual([
      [undefined, ["The name has bytes that don't decode, so it can't be matched exactly and its page is not resolved."]],
      [undefined, ['The name is longer than 1,024 characters, so it is not looked up.']],
      [2, []],
      [
        undefined,
        ["The name is not in the parts of /Names /Dests and the catalogue's /Dests that could be read, so its page is not resolved."],
      ],
      [2, []],
    ]);
    expect(report.notes).toEqual([
      "Named destinations: the catalogue's /Dests has a name with bytes that don't decode. It is skipped.",
      'Named destinations: /Names in a tree node written inline has a key longer than 1,024 characters. It is skipped.',
    ]);
  });

  it('stops at a /Names /Dests node that lists the root again', async () => {
    const report = await links('/Names << /Dests 5 0 R >>', ['(a)'], [[5, '<< /Kids [5 0 R] /Names [(a) [4 0 R /Fit]] >>']]);

    expect(report).toEqual({ notes: ['Named destinations: 5 0 obj is reached more than once, so the walk stops there.'], rows: [[2, []]] });
  });

  it('keeps a /Dests name that starts with a slash apart from the same name without it', async () => {
    const report = await links('/Dests << /#2Fsec [4 0 R /Fit] /sec [3 0 R /Fit] >>', ['/#2Fsec', '/sec']);

    expect(report.rows).toEqual([
      [2, []],
      [1, []],
    ]);
  });

  it('reads the named destinations only when an action uses one', async () => {
    const explicit = await links('/Dests 5 0 R', ['[4 0 R /Fit]'], [[5, '(not a dictionary)']]);

    expect(explicit).toEqual({ notes: [], rows: [[2, []]] });
  });

  it('stops a /Names /Dests tree that is too deep', async () => {
    const depth = 40;
    const nodes = Array.from({ length: depth }, (_, level): [number, string] => {
      return [10 + level, level === depth - 1 ? '<< /Names [(deep) [4 0 R /Fit]] >>' : `<< /Kids [${11 + level} 0 R] >>`];
    });
    const report = await links('/Names << /Dests 10 0 R >>', ['(deep)'], nodes);

    expect(report.notes).toEqual(['Named destinations: the tree is more than 32 levels deep, so the /Kids of 41 0 obj are not read.']);
    expect(report.rows[0][0]).toBeUndefined();
  });

  it('leaves remote and embedded go-to destinations unresolved', async () => {
    const report = await inspect(
      minimal('', `/Annots [<< /Subtype /Link /A << /S /GoToR /F (other.pdf) /D [0 /Fit] >> >> ${link('[3 0 R /Fit]', 'GoToE')}]`)
    );

    expect(
      report.actions.map((action) => {
        return [action.target?.page, action.notes];
      })
    ).toEqual([
      [undefined, []],
      [undefined, ['The /F entry is missing or could not be read.']],
    ]);
  });

  it('resolves the go-to pages in the actions sample', async () => {
    const report = await inspect(actionsPdf().bytes);

    expect(report.actions[3].target?.page).toEqual({ id: '4 0', number: 2 });
    expect(report.actions[10].target).toEqual({ label: 'Destination', page: { id: '3 0', number: 1 }, text: 'chapter-one' });
  });
});

describe('link and outline /Dest entries', () => {
  it('lists a link /Dest as a destination and resolves explicit, string and name destinations', async () => {
    const report = await inspect(
      minimal(
        '/Dests << /intro [3 0 R /Fit] >> /Names << /Dests << /Names [(toc) [3 0 R /XYZ 0 792 0]] >> >>',
        `/Annots [${destLink('[3 0 R /Fit]')} ${destLink('(toc)')} ${destLink('/intro')}]`
      )
    );

    expect(
      report.actions.map((action) => {
        return [action.trigger, action.entry, action.holderId, action.destination, action.type, action.target, action.notes];
      })
    ).toEqual([
      [
        'When the link is clicked',
        '/Dest',
        '3 0',
        true,
        undefined,
        { label: 'Destination', page: { id: '3 0', number: 1 }, text: '[ 3 0 R /Fit ]' },
        [],
      ],
      [
        'When the link is clicked',
        '/Dest',
        '3 0',
        true,
        undefined,
        { label: 'Destination', page: { id: '3 0', number: 1 }, text: 'toc' },
        [],
      ],
      [
        'When the link is clicked',
        '/Dest',
        '3 0',
        true,
        undefined,
        { label: 'Destination', page: { id: '3 0', number: 1 }, text: 'intro' },
        [],
      ],
    ]);
    expect(report.actions[0].context).toBe('Link annotation on page 1');
    // Destinations aren't actions, so the action count leaves them out.
    expect(report.total).toBe(0);
  });

  it('lists an outline item /Dest the same way', async () => {
    const report = await inspect(
      minimal('/Outlines 4 0 R /Names << /Dests << /Names [(toc) [3 0 R /Fit]] >> >>', '', [
        [4, '<< /First 5 0 R >>'],
        [5, '<< /Title (Contents) /Dest (toc) /Next 6 0 R >>'],
        [6, '<< /Title (Missing) /Dest (nowhere) /Next 7 0 R >>'],
        [7, '<< /Title (Explicit) /Dest [3 0 R /Fit] >>'],
      ])
    );

    expect(
      report.actions.map((action) => {
        return [action.trigger, action.entry, action.holderId, action.bookmark, action.target?.page?.number, action.notes];
      })
    ).toEqual([
      ['When the bookmark is selected', '/Dest', '5 0', 'Contents', 1, []],
      [
        'When the bookmark is selected',
        '/Dest',
        '6 0',
        'Missing',
        undefined,
        ["The name is not in /Names /Dests or the catalogue's /Dests, so its page is not resolved."],
      ],
      ['When the bookmark is selected', '/Dest', '7 0', 'Explicit', 1, []],
    ]);
  });

  it('gives a /Dest the same notes as a go-to destination when its page is not found', async () => {
    const report = await links(
      '/Dests << /Number 5 /Wrapped << /X 1 >> >>',
      ['[5 /Fit]', '[99 0 R /Fit]', '[]', '7', '/Number', '/Wrapped', '/Absent', '99 0 R', '()'],
      [],
      destLink
    );

    expect(report.rows).toEqual([
      [undefined, ['The destination starts with a number, not a page reference, so its page is not resolved.']],
      [undefined, ["The destination's page 99 0 R is not one of the pages read from the page tree."]],
      [undefined, ['The destination array is empty, so it names no page.']],
      [undefined, ['The destination is a number, not an array, name or string.']],
      [undefined, ['The named destination is a number, not a destination array.']],
      [undefined, ["The named destination's /D is a missing value, not a destination array."]],
      [undefined, ["The name is not in /Names /Dests or the catalogue's /Dests, so its page is not resolved."]],
      [undefined, ['99 0 R could not be resolved.']],
      [undefined, ['The /Dest entry is an empty name or string, so it names no destination.']],
    ]);
  });

  it('lists both rows, with a note, when a link has /A and /Dest', async () => {
    const report = await inspect(
      minimal('', '/Annots [<< /Subtype /Link /A << /S /URI /URI (https://example.invalid/) >> /Dest [3 0 R /Fit] >>]')
    );

    expect(
      report.actions.map((action) => {
        return [action.entry, action.type, action.notes];
      })
    ).toEqual([
      ['/A', 'URI', []],
      ['/Dest', undefined, ["It also has an /A action, which the format doesn't allow alongside /Dest. Readers may follow either one."]],
    ]);
  });

  it('leaves out /Dest on annotations that are not links and on form fields', async () => {
    const report = await inspect(
      minimal('/AcroForm << /Fields [4 0 R] >>', '/Annots [<< /Subtype /Text /Dest [3 0 R /Fit] >> 4 0 R]', [
        [4, '<< /FT /Btn /T (go) /Dest [3 0 R /Fit] >>'],
      ])
    );

    expect(report.actions).toEqual([]);
  });

  it('reads a link reached through two pages once', async () => {
    const report = await inspect(
      classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>'],
        [3, page('/Annots [5 0 R]')],
        [4, page('/Annots [5 0 R]')],
        [5, destLink('[4 0 R /Fit]')],
      ]).bytes as Uint8Array
    );

    expect(report.actions).toHaveLength(1);
    expect(report.actions[0].target?.page).toEqual({ id: '4 0', number: 2 });
  });

  it('stops at 5000 destinations without leaving out later actions', async () => {
    const report = await inspect(minimal('', `/Annots [${destLink('[3 0 R /Fit]').repeat(5001)} ${link('[3 0 R /Fit]', 'GoTo')}]`));

    expect(report.actions).toHaveLength(5001);
    expect(report.actions.at(-1)).toMatchObject({ entry: '/A', type: 'GoTo' });
    expect(report.total).toBe(1);
    // No action was left out, so triage counts stay exact.
    expect(report.partial).toBeUndefined();
    expect(report.destinationsFull).toBe(true);
    expect(report.notes).toEqual(['The list stops at 5,000 destinations. Later /Dest entries are not listed.']);
  });

  it('links an indirect /Dest to its object, and a broken name tree does not mark the actions partial', async () => {
    const report = await inspect(
      minimal('/Names << /Dests << /Kids [6 0 R] >> >>', '/Annots [<< /Subtype /Link /Dest 5 0 R >> << /Subtype /Link /Dest (a) >>]', [
        [5, '[3 0 R /Fit]'],
        [6, '<< /Kids 7 0 R >>'],
      ])
    );

    expect(
      report.actions.map((action) => {
        return [action.actionId, action.target?.page?.number, action.notes];
      })
    ).toEqual([
      ['5 0', 1, []],
      [
        undefined,
        undefined,
        ["The name is not in the parts of /Names /Dests and the catalogue's /Dests that could be read, so its page is not resolved."],
      ],
    ]);
    expect(report.notes).toEqual(['Named destinations: /Kids in 6 0 obj could not be read. 7 0 R could not be resolved.']);
    expect(report.partial).toBeUndefined();
  });
});

describe('the bookmarks Pages lists', () => {
  const outline = async (items: [number, string][], extra = '', pageExtra = '') => {
    return inspect(minimal(`/Outlines 10 0 R ${extra}`, pageExtra, [[10, '<< /First 11 0 R >>'], ...items]));
  };

  it('keeps their names, order and nesting', async () => {
    const { bookmarkNote, bookmarks } = await outline(
      [
        [11, '<< /Title (One) /First 12 0 R /Next 15 0 R /Dest (start) >>'],
        [12, '<< /Title (One A) /First 13 0 R /Next 14 0 R /A << /S /GoTo /D [3 0 R /Fit] >> >>'],
        [13, '<< /Title (One A i) >>'],
        [14, '<< /Title (One B) /Dest (nowhere) >>'],
        [15, '<< /Title (  ) /Dest [3 0 R /Fit] >>'],
      ],
      '/Names << /Dests << /Names [(start) [3 0 R /Fit]] >> >>'
    );

    expect(bookmarkNote).toBeUndefined();
    expect(
      bookmarks.map(({ detail, level, name, page: number }) => {
        return [level, name, number, detail];
      })
    ).toEqual([
      [0, 'One', 1, ''],
      [1, 'One A', 1, ''],
      [2, 'One A i', undefined, 'Leads to no page'],
      [1, 'One B', undefined, "Its page can't be found"],
      [0, '', 1, ''],
    ]);
  });

  it.each([
    ['/A << /S /URI /URI (https://example.com/\\u0000) >>', undefined, /^Opens a web address: https:\/\/example\.com\//],
    ['/A << /S /JavaScript /JS (app.alert\\(1\\)) >>', undefined, /^Runs a script$/],
    ['/A << /S /Launch /F (tool.exe) >>', undefined, /^Opens a file or app: tool\.exe$/],
    ['/A << /S /GoToR /F (other.pdf) /D [0 /Fit] >>', undefined, /^Opens another file: other\.pdf$/],
    ['/A << /S /Named /N /Print >>', undefined, /^Runs a viewer command: Print$/],
    ['/A << /S /Movie >>', undefined, /^Has a \/Movie action$/],
    ['/A 7', undefined, /^Has an action that can't be read$/],
    ['/A << /S /GoTo /D [3 0 R /Fit] /Next << /S /JavaScript /JS (a) >> >>', 1, /^Starts more actions$/],
    // PDFium's FPDFBookmark_GetDest takes a /Dest that leads to an array, even without a page, and /A otherwise.
    ['/A << /S /GoTo /D [3 0 R /Fit] >> /Dest [2 0 R /Fit]', undefined, /^Its page can't be found\. Its action goes to page 1$/],
    ['/A << /S /GoTo /D [3 0 R /Fit] >> /Dest []', undefined, /^Its page can't be found\. Its action goes to page 1$/],
    ['/A << /S /GoTo /D [3 0 R /Fit] >> /Dest 7', 1, /^$/],
    ['/A << /S /GoTo /D (nowhere) >> /Dest [3 0 R /Fit]', 1, /^$/],
    ['/A 7 /Dest (nowhere)', undefined, /^Its page can't be found$/],
    ['/A << /S /URI /URI (https://example.com/) >> /Dest (nowhere)', undefined, /^Opens a web address: https:\/\/example\.com\/$/],
    ['/A 7 /Dest [3 0 R /Fit]', 1, /^$/],
    ['/A << /S /URI /URI (https://example.com/) >> /Dest [3 0 R /Fit]', 1, /^Opens a web address: https:\/\/example\.com\/$/],
    ['/A << /S /GoTo /D [3 0 R /Fit] >> /Dest (nowhere)', 1, /^$/],
    ['/A << /S /GoTo /D (nowhere) /Next << /S /Named /N /Print >> >>', undefined, /^Its page can't be found\. Starts more actions$/],
    // PDFium counts a number from 0 and goes to that page.
    ['/Dest [0 /Fit]', 1, /^$/],
    ['/A << /S /GoTo /D [0 /Fit] >>', 1, /^$/],
    ['/Dest [1 /Fit]', undefined, /^Its page can't be found$/],
    ['/Dest [0.5 /Fit]', undefined, /^Its page can't be found$/],
  ])('says what a bookmark with %s does', async (entries, number, detail) => {
    const { bookmarks } = await outline([[11, `<< /Title (Item) ${entries} >>`]]);

    expect(bookmarks).toHaveLength(1);
    expect(bookmarks[0].page).toBe(number);
    expect(bookmarks[0].detail).toMatch(detail);
  });

  it('gives no page to open for a page with no object of its own', async () => {
    const { bookmarks } = await inspect(
      classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R /Outlines 10 0 R >>'],
        [2, `<< /Type /Pages /Kids [${page()}] /Count 1 >>`],
        [10, '<< /First 11 0 R >>'],
        [11, '<< /Title (One) /Dest [0 /Fit] >>'],
      ]).bytes
    );

    expect(bookmarks).toEqual([
      {
        detail: 'Its page is written directly in the page tree, so it has no object of its own to open',
        level: 0,
        name: 'One',
        page: undefined,
      },
    ]);
  });

  it('takes null entries as absent', async () => {
    const { actions, bookmarkNote, bookmarks, notes } = await outline([
      [11, '<< /Title (One) /First null /Next 12 0 R /A null /Dest [3 0 R /Fit] >>'],
      [12, '<< /Title null /First null /Next null /A null /Dest null >>'],
    ]);

    expect(bookmarks).toEqual([
      { detail: '', level: 0, name: 'One', page: 1 },
      { detail: 'Leads to no page', level: 0, name: '', page: undefined },
    ]);
    expect(bookmarkNote).toBeUndefined();
    expect(notes).toEqual([]);
    expect(actions).toHaveLength(1);
  });

  it('says that bookmarks may be missing when the catalogue cannot be read', async () => {
    const document = await new PdfInspector().open(minimal('/Outlines 10 0 R'), 'actions.pdf');

    expect(documentActions(document, new Map())).toMatchObject({ bookmarkNote: 'The catalogue could not be read.', bookmarks: [] });
  });

  it('says when a page may be in named destinations that were not read', async () => {
    const { bookmarkNote, bookmarks } = await outline(
      [[11, '<< /Title (One) /Dest (last) >>']],
      `/Names << /Dests << /Kids [${'<< /Names [] >> '.repeat(10_001)}] >> >>`
    );

    expect(bookmarks[0].detail).toBe('Its page is not in the part of the named destinations that was read');
    expect(bookmarkNote).toBeUndefined();
  });

  it('keeps problems in named destinations out of the note about missing bookmarks', async () => {
    // The script chain fills the list of actions, so the bookmarks are the first to read the names.
    const chain = `[${'<< /S /URI /URI (a) >> '.repeat(5000)}]`;
    const { bookmarkNote, bookmarks } = await outline(
      [[11, '<< /Title (One) /Dest (a) >>']],
      `/OpenAction << /S /URI /URI (a) /Next ${chain} >> /Names << /Dests << /Names [${'(a) [3 0 R /Fit] '.repeat(300)}] >> >>`
    );

    expect(bookmarks).toEqual([{ detail: '', level: 0, name: 'One', page: 1 }]);
    expect(bookmarkNote).toBeUndefined();
  });

  it.each(['\u2065', '\u{e0000}', '\u{e0002}', '\u{e001f}', '\u{e007f}'])('shows the unassigned character %j in a script', (character) => {
    const code = character.codePointAt(0)!.toString(16).toUpperCase();

    expect(scriptText(streamResult([], `a${character}`)).text).toBe(`a⟨U+${code}⟩`);
  });

  it('keeps wide spaces and emoji in scripts as written', async () => {
    const { actions } = await outline([[11, '<< /A << /S /JavaScript /JS <FEFF3042300030422764FE0F00A0202E> >> >>']]);

    expect(actions[0].target?.text).toBe('あ\u3000あ❤\uFE0F\u00A0⟨U+202E⟩');
  });

  it('follows /Dest before /A when they lead to different pages, as PDFium does', async () => {
    const { bookmarks } = await inspect(
      classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R /Outlines 10 0 R >>'],
        [2, '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>'],
        [3, page()],
        [4, page()],
        [10, '<< /First 11 0 R >>'],
        [11, '<< /Title (One) /A << /S /GoTo /D [4 0 R /Fit] >> /Dest [3 0 R /Fit] >>'],
      ]).bytes
    );

    expect(bookmarks).toEqual([{ detail: 'Its action goes to page 2', level: 0, name: 'One', page: 1 }]);
  });

  it.each([
    ['第1章　はじめに', '第1章　はじめに'],
    ['Chapitre 1\u00a0: D\u00e9but\u202f!', 'Chapitre 1\u00a0: D\u00e9but\u202f!'],
    ['❤\ufe0f 1\ufe0f\u20e3 葛\u{e0100}', '❤\ufe0f 1\ufe0f\u20e3 葛\u{e0100}'],
    ['https://example.com/pa\ufe0fy\u{e0100}', 'https://example.com/pa⟨U+FE0F⟩y⟨U+E0100⟩'],
    // Nothing to belong to, so the selector is only hidden text.
    ['a \ufe0f1\ufe0f', 'a ⟨U+FE0F⟩1⟨U+FE0F⟩'],
    ['می\u200cخواهم \u2067x\u2069', 'می⟨U+200C⟩خواهم ⟨U+2067⟩x⟨U+2069⟩'],
    ['a\tb\u2800\u00ad\u{e0041}', 'a⟨U+0009⟩b⟨U+2800⟩⟨U+00AD⟩⟨U+E0041⟩'],
    ['\u3000 \u00a0\u202f', ''],
  ])('shows the name and address %j with its spaces and emoji as written', async (text, shown) => {
    const hex = `<FEFF${Array.from({ length: text.length }, (_, index) => {
      return text.charCodeAt(index).toString(16).padStart(4, '0');
    }).join('')}>`;
    const { actions, bookmarks } = await outline([[11, `<< /Title ${hex} /A << /S /URI /URI ${hex} >> >>`]]);

    expect(bookmarks[0].name).toBe(shown);
    expect(actions[0].target?.text).toBe(shown || text);
  });

  it('shows hidden characters in names and addresses as code points', async () => {
    // A right-to-left override, a no-break space and a Hangul filler.
    const { actions, bookmarks } = await outline([
      [11, '<< /Title <FEFF0041202E00A031640042> /A << /S /URI /URI <FEFF0061202E0062> >> >>'],
    ]);

    expect(bookmarks[0].name).toBe('A⟨U+202E⟩\u00A0⟨U+3164⟩B');
    expect(bookmarks[0].detail).toBe('Opens a web address: a⟨U+202E⟩b');
    expect(actions[0].bookmark).toBe(bookmarks[0].name);
  });

  it('lists them when links fill the lists in Actions', async () => {
    const link = '<< /Subtype /Link /Rect [0 0 9 9] /A << /S /Named /N /NextPage >> >>';
    const { actions, bookmarkNote, bookmarks } = await outline(
      [
        [11, '<< /Title (Read) /Dest [3 0 R /Fit] >>'],
        [20, `[${link.repeat(5000)}]`],
      ],
      '',
      '/Annots 20 0 R'
    );

    expect(actions).toHaveLength(5000);
    expect(bookmarks).toEqual([{ detail: '', level: 0, name: 'Read', page: 1 }]);
    expect(bookmarkNote).toBeUndefined();
  });

  it.each([
    ['a loop', '/Next 11 0 R', 'Outline: 11 0 obj is reached more than once, so the walk stops there.'],
    ['a missing item', '/Next 99 0 R', 'Outline: 99 0 R could not be resolved.'],
  ])('says that some may be missing after %s', async (_name, next, note) => {
    const report = await outline([[11, `<< /Title (Only) /Dest [3 0 R /Fit] ${next} >>`]]);

    expect(report.bookmarks).toHaveLength(1);
    expect(report.bookmarkNote).toBe(note);
  });

  it('stops at the destination limit instead of listing bookmarks without their pages', async () => {
    const count = 5001;
    const report = await outline(
      Array.from({ length: count }, (_, index) => {
        return [11 + index, `<< /Title (${index}) /Dest [3 0 R /Fit] ${index + 1 < count ? `/Next ${12 + index} 0 R` : ''} >>`];
      })
    );

    expect(report.bookmarks).toHaveLength(5000);
    expect(report.bookmarkNote).toBe('The list stops at 5,000 destinations. Later /Dest entries are not listed.');
  });

  it('leaves out a bookmark whose destination no longer fits, and says that some may be missing', async () => {
    const chain = '<< /S /URI /URI (a) >> '.repeat(5000);
    const { bookmarkNote, bookmarks } = await outline([
      [11, '<< /Title (One) /Dest [3 0 R /Fit] /Next 12 0 R >>'],
      [12, `<< /Title (Two) /Dest [3 0 R /Fit] /A << /S /URI /URI (a) /Next [${chain}] >> >>`],
    ]);

    expect(bookmarks).toEqual([{ detail: '', level: 0, name: 'One', page: 1 }]);
    expect(bookmarkNote).toBe('The list stops at 5,000 actions. Later actions and destinations are not listed.');
  });

  it('reads bookmarks nested thousands deep', async () => {
    const { bookmarks } = await outline(
      Array.from({ length: 4000 }, (_, index) => {
        return [11 + index, `<< /Title (${index}) /First ${12 + index} 0 R >>`];
      })
    );

    expect(bookmarks).toHaveLength(4000);
    expect(bookmarks.at(-1)).toMatchObject({ level: 3999, name: '3999' });
  });
});
