import { describe, expect, it } from 'vitest';

import type { ExplorationStep } from '../src/lib/pdf/exploration-trail';
import type { ObjectMarkdownInput, StreamCopy } from '../src/lib/pdf/object-markdown';
import type { PdfObjectRecord, PdfValue, StreamResult } from '../src/lib/pdf/types';

// @ts-expect-error shared JavaScript fixture generator
import { compressedPdf, repeatedPagesPdf, resourcesPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
// @ts-expect-error shared JavaScript fixture generator
import { wideKidsPdf } from '../scripts/fixtures/relationship-fixtures.mjs';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { MAX_MARKDOWN_TEXT, MAX_MARKDOWN_VALUE } from '../src/lib/pdf/limits';
import { objectRelationships, objectSummary } from '../src/lib/pdf/object-context';
import { codeBlock, inlineCode, objectMarkdown, plainText } from '../src/lib/pdf/object-markdown';

const INCOMPLETE_NOTE =
  'Some relationship details may be missing. Inspection checks at most 200 paths per direction, 200 incoming objects, 5,000 values per object, and 32 nested levels. Object counts above describe the indexed references.';

const FOOTER = '_Copied from PDF Internals. Offsets count from the start of the file unless marked as decoded._';

const inspect = async (bytes: Uint8Array) => {
  const inspector = new PdfInspector();
  const document = await inspector.open(bytes);
  const objects = new Map(
    document.objects.map((object) => {
      return [object.id, object];
    })
  );

  const markdown = (id: string, streams?: StreamCopy[], trail?: ExplorationStep[]) => {
    const object = objects.get(id)!;
    const relationships = objectRelationships(object, objects);

    return objectMarkdown({
      object,
      objects,
      pages: document.pages,
      relationships,
      streams,
      summary: objectSummary(object, document.pages, relationships.incoming, objects, trail),
      trail,
    });
  };

  return { inspector, markdown };
};

const name = (value: string): PdfValue => {
  return { text: `/${value}`, type: 'name', value };
};

const raw = (text: string): PdfValue => {
  return { text, type: 'raw', value: text };
};

const dict = (entries: [string, PdfValue][]): PdfValue => {
  return {
    entries: entries.map(([key, value]) => {
      return { key, value };
    }),
    text: '',
    type: 'dictionary',
  };
};

const record = (overrides: Partial<PdfObjectRecord> = {}): PdfObjectRecord => {
  return {
    generation: 0,
    id: '9 0',
    kind: 'Thing',
    label: 'Thing',
    objectNumber: 9,
    provenance: { reason: 'No range.', type: 'unknown' },
    referencedBy: [],
    references: [],
    source: '<< >>',
    value: dict([]),
    warnings: [],
    ...overrides,
  };
};

const NO_LINKS = { incoming: [], incomplete: false, outgoing: [] };

const markdownOf = (object: PdfObjectRecord, extra: Partial<ObjectMarkdownInput> = {}) => {
  return objectMarkdown({
    object,
    objects: new Map([[object.id, object]]),
    pages: [],
    relationships: NO_LINKS,
    summary: 'Summary.',
    ...extra,
  });
};

const streamResult = (text: string, overrides: Partial<StreamResult> = {}): StreamResult => {
  return {
    bytes: Uint8Array.from(text, (character) => {
      return character.charCodeAt(0);
    }),
    mode: 'decoded',
    objectId: '9 0',
    text,
    truncated: false,
    ...overrides,
  };
};

const fileObject = (source: string, start = 100) => {
  return record({ provenance: { range: { end: start + source.length, start }, type: 'file' }, source });
};

const withControls = (controls: number) => {
  return `${'a'.repeat(100 - controls)}${'\u0001'.repeat(controls)}`;
};

const entries = (size: number) => {
  return Array.from({ length: size }, (_, index): [string, PdfValue] => {
    return [`K${index}`, name('V')];
  });
};

const ids = (size: number) => {
  return Array.from({ length: size }, (_, index) => {
    return `${index + 10} 0`;
  });
};

/** The text of one `## ` section, without its heading line. */
const section = (markdown: string, heading: string) => {
  const start = markdown.indexOf(`\n\n## ${heading}`);

  expect(start, `${heading} not found`).toBeGreaterThanOrEqual(0);

  const body = markdown.slice(markdown.indexOf('\n\n', start + 2) + 2);
  const end = body.search(/\n\n(## |_Copied)/);

  return end < 0 ? body : body.slice(0, end);
};

describe('object markdown from a parsed file', () => {
  it('gives a content stream its original dictionary bytes and its decoded data', async () => {
    const { inspector, markdown } = await inspect(resourcesPdf().bytes);
    const decoded = inspector.readStream('4 0', 'decoded');

    expect(markdown('4 0', [{ mode: 'decoded', result: decoded }])).toBe(
      [
        '# PDF object 4 0 (`Stream`)',
        'A content stream referenced by Page 1. Its decoded bytes contain page drawing instructions.',
        [
          '- Object: `4 0 obj`',
          '- Type: `Stream`',
          '- Value: stream',
          '- Source: original file bytes at offset 0x15F (351), 161 bytes',
          '- Stream: 90 stored bytes, original file bytes at offset 0x195 (405), 90 bytes; filters `/FlateDecode`',
        ].join('\n'),
        '## Properties',
        '- `/Length`: `90`\n- `/Filter`: `/FlateDecode`',
        '## References (0 objects)',
        'No outgoing references.',
        '## Referenced by (1 object)',
        '- `3 0 obj` (`Page 1`) via `/Contents`',
        '## Source (original file bytes, up to the stream data)',
        '```\n4 0 obj\n<< /Length 90 /Filter /FlateDecode  >>\nstream\n```',
        'The stream data, `endstream` and `endobj` are left out here.',
        '## Decoded stream data (90 bytes)',
        `\`\`\`\n${decoded.text}\`\`\``,
        FOOTER,
      ].join('\n\n')
    );
  });

  it('lists references in both directions with their paths and names', async () => {
    const { markdown } = await inspect(resourcesPdf().bytes);
    const text = markdown('2 0');

    expect(text).toContain('- Source: original file bytes at offset 0x8E (142), 121 bytes');
    expect(section(text, 'References (3 objects)')).toBe(
      [
        '- `/Kids → [0]` → `3 0 R` (`Page 1`)',
        '- `/Resources → /Font → /F1` → `5 0 R` (`Font`)',
        '- `/Resources → /XObject → /Im1` → `6 0 R` (`XObject`)',
      ].join('\n')
    );
    expect(section(text, 'Referenced by (2 objects)')).toBe('- `1 0 obj` (`Catalog`) via `/Pages`\n- `3 0 obj` (`Page 1`) via `/Parent`');
    expect(text).toContain('- `/Resources`:\n\n  ```\n  <<\n    /Font <<\n');
    expect(section(text, 'Source (original file bytes)')).toBe(
      '```\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 /Resources << /Font << /F1 5 0 R >> /XObject << /Im1 6 0 R >> >> >>\nendobj\n```'
    );
  });

  it('marks a page and its place in the page tree', async () => {
    const { markdown } = await inspect(resourcesPdf().bytes);

    expect(markdown('3 0')).toContain('\n- Page: 1 of 1\n');
    expect(markdown('2 0')).not.toContain('- Page:');
  });

  it('gives a page listed more than once the number it was opened under', async () => {
    const { markdown } = await inspect(repeatedPagesPdf({ count: 4, kids: '[4 0 R 3 0 R 3 0 R 5 0 R]' }).bytes);
    const trail = [{ id: '3 0', label: 'Page 3', page: 3 }];

    expect(markdown('3 0')).toContain('\n- Page: 2 of 4\n');
    expect(markdown('3 0', undefined, trail)).toContain('\n- Page: 3 of 4\n');
    expect(markdown('13 0', undefined, trail)).toContain('(`Page 3`)');
  });

  it('labels an object from an object stream as decoded, with its offset inside the container', async () => {
    const { markdown } = await inspect(compressedPdf().bytes);
    const text = markdown('1 0');

    expect(text).toContain(
      '- Source: decoded from object stream `6 0 R` at offset 0x15 (21), 33 bytes of its decoded data (not original file bytes)'
    );
    expect(section(text, 'Source (object syntax from its decoded object stream, not original file bytes)')).toBe(
      '```\n<< /Type /Catalog /Pages 2 0 R >>\n```'
    );
  });
});

describe('object markdown sections', () => {
  it('labels reconstructed source and an unknown location', () => {
    const text = markdownOf(record({ source: '<< /A 1 >>' }));

    expect(text).toContain('- Source: unknown (No range.)');
    expect(section(text, 'Source (reconstructed from parsed values, not original file bytes)')).toBe('```\n<< /A 1 >>\n```');
    expect(section(text, 'Referenced by (0 objects)')).toBe('No incoming references in the indexed object set.');
    // Without stream reads, the source is the last section.
    expect(text.endsWith(`\`\`\`\n<< /A 1 >>\n\`\`\`\n\n${FOOTER}`)).toBe(true);
  });

  it('keeps the whole reconstructed source of a stream, even with a stream range', () => {
    const source = '<< >>\nstream\nDATA';
    const text = markdownOf(record({ source, stream: { filters: [], length: 4, range: { end: 20, start: 10 } } }));

    expect(section(text, 'Source (reconstructed from parsed values, not original file bytes)')).toBe(`\`\`\`\n${source}\n\`\`\``);
  });

  it('starts with the id, type and summary, and ends with the footer', () => {
    const text = markdownOf(record({ kind: 'Font', label: 'Font · Type1' }));

    expect(
      text.startsWith('# PDF object 9 0 (`Font`)\n\nSummary.\n\n- Object: `9 0 obj`\n- Type: `Font · Type1`\n- Value: dictionary\n')
    ).toBe(true);
    expect(text.endsWith(`\n\n${FOOTER}`)).toBe(true);
  });

  it('lists the stream with an unknown file location and no filters', () => {
    const text = markdownOf(record({ stream: { filters: [], length: 1 } }));

    expect(text).toContain('\n- Stream: 1 stored byte, file location unknown; filters none\n');
  });

  it('joins a filter chain', () => {
    const text = markdownOf(record({ stream: { filters: ['ASCIIHexDecode', 'FlateDecode'], length: 12 } }));

    expect(text).toContain('- Stream: 12 stored bytes, file location unknown; filters `/ASCIIHexDecode` → `/FlateDecode`\n');
  });

  it('shows a value that is not a dictionary as one entry, and an empty dictionary as no entries', () => {
    expect(section(markdownOf(record({ value: { text: '42', type: 'number', value: 42 } })), 'Properties')).toBe('- `Value`: `42`');
    expect(section(markdownOf(record()), 'Properties')).toBe('No entries.');
  });

  it('puts long and multi-line values in their own code block, and cuts very long ones', () => {
    const long = 'x'.repeat(MAX_MARKDOWN_VALUE + 10);
    const text = section(
      markdownOf(
        record({
          value: dict([
            ['Wide', raw('y'.repeat(201))],
            ['Edge', raw('z'.repeat(200))],
            ['Lines', raw('a\nb')],
            ['Long', raw(long)],
          ]),
        })
      ),
      'Properties'
    );

    expect(text).toBe(
      [
        `- \`/Wide\`:\n\n  \`\`\`\n  ${'y'.repeat(201)}\n  \`\`\``,
        `- \`/Edge\`: \`${'z'.repeat(200)}\``,
        '- `/Lines`:\n\n  ```\n  a\n  b\n  ```',
        `- \`/Long\`: Cut after 1,024 of 1,034 characters.\n\n  \`\`\`\n  ${'x'.repeat(MAX_MARKDOWN_VALUE)}\n  \`\`\``,
      ].join('\n')
    );
  });

  it('lists at most 200 entries', () => {
    const many = section(markdownOf(record({ value: dict(entries(203)) })), 'Properties').split('\n');
    const one = section(markdownOf(record({ value: dict(entries(201)) })), 'Properties').split('\n');

    expect(many).toHaveLength(201);
    expect(many[199]).toBe('- `/K199`: `/V`');
    expect(many[200]).toBe('3 more entries left out.');
    expect(one[200]).toBe('1 more entry left out.');
    expect(section(markdownOf(record({ value: dict(entries(200)) })), 'Properties').split('\n')).toHaveLength(200);
  });

  it('falls back to bare ids when no reference paths are available', () => {
    const target = record({ id: '2 0', kind: 'Font' });
    const object = record({ referencedBy: ['3 0'], references: ['2 0'] });
    const text = markdownOf(object, { objects: new Map([[target.id, target]]), pages: ['3 0'] });

    expect(section(text, 'References (1 object)')).toBe('- `2 0 R` (`Font`), path unavailable');
    expect(section(text, 'Referenced by (1 object)')).toBe('- `3 0 obj` (`Page 1`), path unavailable');
  });

  it('lists at most 200 bare ids', () => {
    const many = section(markdownOf(record({ references: ids(202) })), 'References (202 objects)').split('\n');
    const one = section(markdownOf(record({ referencedBy: ids(201) })), 'Referenced by (201 objects)').split('\n');

    expect(many).toHaveLength(201);
    expect(many[0]).toBe('- `10 0 R` (`Unavailable object`), path unavailable');
    expect(many[200]).toBe('2 more objects left out.');
    expect(one[200]).toBe('1 more object left out.');
    expect(section(markdownOf(record({ references: ids(200) })), 'References (200 objects)').split('\n')).toHaveLength(200);
  });

  it('notes when relationship details may be missing', () => {
    expect(markdownOf(record(), { relationships: { ...NO_LINKS, incomplete: true } })).toContain(`\n\n${INCOMPLETE_NOTE}\n\n`);
    expect(markdownOf(record())).not.toContain('Some relationship details may be missing.');
  });

  it('names the value limit when a page is under a node with more than 5,000 values', async () => {
    const { markdown } = await inspect(wideKidsPdf(5000).bytes);

    // The walk stops before the last page, so its path is missing because of the value limit alone.
    expect(section(markdown('5009 0'), 'Referenced by (1 object)')).toBe(
      `- \`2 0 obj\` (\`Pages\`), path unavailable\n\n${INCOMPLETE_NOTE}`
    );
  });

  it('describes a direct reference without a path', () => {
    const object = record({ referencedBy: ['1 0'], references: ['2 0'] });
    const text = markdownOf(object, {
      relationships: {
        incoming: [{ path: [], sourceId: '1 0', targetId: '9 0' }],
        incomplete: false,
        outgoing: [{ path: [], sourceId: '9 0', targetId: '2 0' }],
      },
    });

    expect(section(text, 'References (1 object)')).toBe('- Direct reference → `2 0 R` (`Unavailable object`)');
    expect(section(text, 'Referenced by (1 object)')).toBe('- `1 0 obj` (`Unavailable object`) via a direct reference');
  });

  it('lists up to 50 warnings on one line each', () => {
    const warnings = Array.from({ length: 52 }, (_, index) => {
      return `Warning ${index}\r\nmore`;
    });
    const text = section(markdownOf(record({ warnings })), 'Warnings').split('\n');

    expect(text).toHaveLength(51);
    expect(text[0]).toBe('- Warning 0 more');
    expect(text[50]).toBe('- 2 more warnings');
    expect(section(markdownOf(record({ warnings: warnings.slice(0, 50) })), 'Warnings').split('\n')).toHaveLength(50);
    expect(section(markdownOf(record({ warnings: warnings.slice(0, 51) })), 'Warnings').split('\n')[50]).toBe('- 1 more warning');
    expect(markdownOf(record())).not.toContain('## Warnings');
  });
});

describe('object markdown source and stream data', () => {
  it('cuts long source at the copy limit and says where', () => {
    const text = section(markdownOf(fileObject('a'.repeat(MAX_MARKDOWN_TEXT + 5))), 'Source (original file bytes)');

    expect(text).toBe(`\`\`\`\n${'a'.repeat(MAX_MARKDOWN_TEXT)}\n\`\`\`\n\nCut after 16,384 of 16,389 bytes.`);
  });

  it('counts reconstructed source by its length', () => {
    const text = section(
      markdownOf(record({ source: 'b'.repeat(MAX_MARKDOWN_TEXT + 1) })),
      'Source (reconstructed from parsed values, not original file bytes)'
    );

    expect(text.endsWith('\n\nCut after 16,384 of 16,385 bytes.')).toBe(true);
    expect(
      section(
        markdownOf(record({ source: 'b'.repeat(MAX_MARKDOWN_TEXT) })),
        'Source (reconstructed from parsed values, not original file bytes)'
      )
    ).not.toContain('Cut after');
  });

  it('shows the whole source when the stream range is unknown or outside it', () => {
    const source = '1 0 obj\n<< >>\nstream\nDATA\nendstream\nendobj';
    const plain = fileObject(source);

    for (const range of [undefined, { end: 104, start: 100 }, { end: 400, start: 100 + source.length + 1 }]) {
      const text = markdownOf({ ...plain, stream: { filters: [], length: 4, range } });

      expect(section(text, 'Source (original file bytes)')).toBe(`\`\`\`\n${source}\n\`\`\``);
    }

    const edge = markdownOf({ ...plain, stream: { filters: [], length: 4, range: { end: 400, start: 100 + source.length } } });

    expect(section(edge, 'Source (original file bytes, up to the stream data)')).toBe(
      `\`\`\`\n${source}\n\`\`\`\n\nThe stream data, \`endstream\` and \`endobj\` are left out here.`
    );
  });

  it('keeps source as text even when it is mostly control bytes', () => {
    const encrypted = `<< /Contents (${'\u0001'.repeat(20)}) >>`;
    const text = section(markdownOf(record({ source: encrypted })), 'Source (reconstructed from parsed values, not original file bytes)');

    expect(text).toBe(`\`\`\`\n<< /Contents (${'\uFFFD'.repeat(20)}) >>\n\`\`\`\n\n20 control bytes shown as \uFFFD.`);
  });

  it('keeps the dictionary before the stream data as text', () => {
    const source = `<< /K (${'\u0002'.repeat(10)}) >>\nstream\nDATA`;
    const object = record({
      provenance: { range: { end: 100 + source.length, start: 100 }, type: 'file' },
      source,
      stream: { filters: [], length: 4, range: { end: 100 + source.length, start: 100 + source.length - 4 } },
    });

    expect(section(markdownOf(object), 'Source (original file bytes, up to the stream data)')).toBe(
      `\`\`\`\n<< /K (${'�'.repeat(10)}) >>\nstream\n\`\`\`\n\n10 control bytes shown as �.\n\nThe stream data, \`endstream\` and \`endobj\` are left out here.`
    );
  });

  it('counts decoded source by its range in the object stream', () => {
    const object = record({
      provenance: { containerId: '6 0', range: { end: 20 + MAX_MARKDOWN_TEXT + 7, start: 20 }, type: 'decoded' },
      source: 'd'.repeat(MAX_MARKDOWN_TEXT + 1),
    });
    const text = section(markdownOf(object), 'Source (object syntax from its decoded object stream, not original file bytes)');

    expect(text.endsWith('\n\nCut after 16,384 of 16,391 bytes.')).toBe(true);
  });

  it('shows a mostly binary stream as the hex of its first 256 bytes', () => {
    const binary = Array.from({ length: 300 }, (_, index) => {
      return String.fromCharCode(index % 256);
    }).join('');
    const text = section(
      markdownOf(record(), { streams: [{ mode: 'decoded', result: streamResult(binary) }] }),
      'Decoded stream data (300 bytes)'
    );
    const hex = Array.from(binary.slice(0, 256), (character) => {
      return character.charCodeAt(0).toString(16).padStart(2, '0');
    }).join(' ');

    expect(text).toBe(`Binary data, not shown as text. The first 256 of 300 bytes as hexadecimal:\n\n\`\`\`\n${hex}\n\`\`\``);
  });

  it('keeps text with a few control bytes and marks them', () => {
    const text = `${'a'.repeat(90)}\u0000\u0007\u007F\u0085\u009F${'b'.repeat(5)}\t\r\n`;
    const result = section(
      markdownOf(record(), { streams: [{ mode: 'decoded', result: streamResult(text) }] }),
      'Decoded stream data (103 bytes)'
    );

    expect(result).toBe(`\`\`\`\n${'a'.repeat(90)}�����${'b'.repeat(5)}\t\r\n\`\`\`\n\n5 control bytes shown as �.`);
  });

  it('treats text at the control share as text, and one byte past it as binary', () => {
    expect(markdownOf(record(), { streams: [{ mode: 'raw', result: streamResult(withControls(10)) }] })).toContain(
      '10 control bytes shown as'
    );
    expect(markdownOf(record(), { streams: [{ mode: 'raw', result: streamResult(withControls(11)) }] })).toContain(
      'Binary data, not shown as text.'
    );
    expect(markdownOf(record(), { streams: [{ mode: 'raw', result: streamResult('\u0001') }] })).toContain(
      'The first 1 of 1 byte as hexadecimal'
    );
  });

  it('cuts long stream data and counts the full decoded length', () => {
    const shown = 'c'.repeat(MAX_MARKDOWN_TEXT + 3);
    const result = streamResult(shown, { byteLength: 1_000_000, truncated: true });
    const text = section(markdownOf(record(), { streams: [{ mode: 'decoded', result }] }), 'Decoded stream data (1,000,000 bytes)');

    expect(text).toBe(`\`\`\`\n${'c'.repeat(MAX_MARKDOWN_TEXT)}\n\`\`\`\n\nCut after 16,384 of 1,000,000 bytes.`);
  });

  it('counts the bytes when the full length is not given', () => {
    const text = markdownOf(record(), { streams: [{ mode: 'raw', result: streamResult('abc') }] });

    expect(section(text, 'Raw stream data (stored bytes, not decoded) (3 bytes)')).toBe('```\nabc\n```');
  });

  it('says decoded data is incomplete, and why', () => {
    const text = markdownOf(record(), {
      streams: [{ mode: 'decoded', result: streamResult('abc', { incomplete: true, warning: 'The data was *cut off*.' }) }],
    });

    expect(section(text, 'Decoded stream data (3 bytes, incomplete)')).toBe('The data was \\*cut off\\*.\n\n```\nabc\n```');
  });

  it('keeps the copy when a stream read fails', () => {
    const text = markdownOf(record(), {
      streams: [
        { error: 'Decoded inspection does not support /JBIG2Decode.', mode: 'decoded' },
        { mode: 'raw', result: streamResult('', { error: 'Broken stream.' }) },
        { mode: 'raw' },
      ],
    });

    expect(text).toContain('\n\n## Decoded stream data\n\nUnavailable: Decoded inspection does not support /JBIG2Decode.\n\n');
    expect(text).toContain('\n\n## Raw stream data (stored bytes, not decoded)\n\nUnavailable: Broken stream.\n\n');
    expect(text).toContain('\n\n## Raw stream data (stored bytes, not decoded)\n\nUnavailable: the stream could not be read.\n\n');
  });
});

describe('markdown text from the file', () => {
  it('escapes markdown in the summary, warnings, read errors and the unknown-source reason', () => {
    const crafted = 'Font\n# Heading ![x](https://example.com/t) <img src=x> *a* _b_ `c` | d \\';
    const escaped = 'Font \\# Heading !\\[x\\](https://example.com/t) \\<img src=x\\> \\*a\\* \\_b\\_ \\`c\\` \\| d \\\\';
    const text = markdownOf(record({ provenance: { reason: crafted, type: 'unknown' }, warnings: [crafted] }), {
      streams: [{ error: crafted, mode: 'decoded' }],
      summary: crafted,
    });

    expect(plainText(crafted)).toBe(escaped);
    expect(text).toContain(`\n\n${escaped}\n\n- Object:`);
    expect(text).toContain(`\n- Source: unknown (${escaped})\n`);
    expect(section(text, 'Warnings')).toBe(`- ${escaped}`);
    expect(section(text, 'Decoded stream data')).toBe(`Unavailable: ${escaped}`);
    expect(text).not.toContain('![x](');
  });

  it('puts each line break run on one line and marks control characters', () => {
    expect(plainText('a\r\n\nb\u0000c')).toBe('a b\uFFFDc');
  });
});

describe('markdown code', () => {
  it('fences a block longer than any backtick run inside it', () => {
    expect(codeBlock('a')).toBe('```\na\n```');
    expect(codeBlock('a\n')).toBe('```\na\n```');
    expect(codeBlock('x ``` y')).toBe('````\nx ``` y\n````');
    expect(codeBlock('`````')).toBe('``````\n`````\n``````');
  });

  it('indents every non-empty line of a block', () => {
    expect(codeBlock('a\n\nb', '  ')).toBe('  ```\n  a\n\n  b\n  ```');
    expect(codeBlock('a\rb', '  ')).toBe('  ```\n  a\r  b\n  ```');
  });

  it('wraps inline code so its backticks and line breaks stay inside', () => {
    expect(inlineCode('a')).toBe('`a`');
    expect(inlineCode('a`b')).toBe('``a`b``');
    expect(inlineCode('a``b')).toBe('```a``b```');
    expect(inlineCode('`a')).toBe('`` `a ``');
    expect(inlineCode('a`')).toBe('`` a` ``');
    expect(inlineCode('a\nb\rc\u0000d\te')).toBe('`a�b�c�d\te`');
  });

  it('pads inline code that starts or ends with a space, and names empty text', () => {
    expect(inlineCode(' x ')).toBe('`  x  `');
    expect(inlineCode(' x')).toBe('`  x `');
    expect(inlineCode('x ')).toBe('` x  `');
    expect(inlineCode('a b')).toBe('`a b`');
    expect(inlineCode('')).toBe('(empty)');
  });
});
