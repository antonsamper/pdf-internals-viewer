import type { ExplorationStep } from './exploration-trail';
import type { ObjectRelationship } from './object-context';
import type { ByteRange, PdfObjectRecord, PdfValue, StreamResult } from './types';

import { pageNumberOf } from './exploration-trail.ts';
import { MARKDOWN_HEX_BYTES, MAX_MARKDOWN_LISTED, MAX_MARKDOWN_TEXT, MAX_MARKDOWN_VALUE, MAX_MARKDOWN_WARNINGS } from './limits.ts';
import { INCOMPLETE_RELATIONSHIPS_NOTE, objectName, referenceName } from './object-context.ts';
import { plural } from './plural.ts';

/** One stream read for the copy: its bytes, or why they couldn't be read. */
export interface StreamCopy {
  mode: 'raw' | 'decoded';
  result?: StreamResult;
  error?: string;
}

export interface ObjectMarkdownInput {
  object: PdfObjectRecord;
  summary: string;
  relationships: { incoming: ObjectRelationship[]; outgoing: ObjectRelationship[]; incomplete: boolean };
  objects: Map<string, PdfObjectRecord>;
  pages: string[];
  repeatedKids?: Int32Array;
  /** Gives the number a page was opened under, if the page tree lists it more than once. */
  trail?: ExplorationStep[];
  streams?: StreamCopy[];
}

/** Share of control bytes above which text is treated as binary data. Flate output has about a quarter, PDF syntax almost none. */
const BINARY_SHARE = 0.1;

const count = (value: number) => {
  return value.toLocaleString('en-US');
};

// C0 controls other than tab, line feed and carriage return, DEL, and the C1 controls a Latin-1 byte 0x80 to 0x9F becomes.
const isControl = (code: number) => {
  return (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || (code >= 0x7f && code <= 0x9f);
};

const controlCount = (text: string) => {
  let controls = 0;

  for (let index = 0; index < text.length; index++) {
    if (isControl(text.charCodeAt(index))) {
      controls++;
    }
  }

  return controls;
};

const replaceControls = (text: string) => {
  let result = '';

  for (let index = 0; index < text.length; index++) {
    result += isControl(text.charCodeAt(index)) ? '�' : text[index];
  }

  return result;
};

/**
 * Text outside code, such as the summary, warnings and read errors, can quote names from the file. It goes on one line with the
 * characters that start links, images, HTML, headings, tables and emphasis escaped, so a crafted name can't add structure to the
 * block or an image that loads when the paste is rendered.
 */
export const plainText = (text: string) => {
  return replaceControls(text.replace(/[\n\r]+/g, ' ')).replace(/[\\`*_[\]<>#|]/g, '\\$&');
};

const longestBacktickRun = (text: string) => {
  let longest = 0;

  for (const [run] of text.matchAll(/`+/g)) {
    longest = Math.max(longest, run.length);
  }

  return longest;
};

/** An inline code span that no backtick in the text can close early. Line breaks and control characters become U+FFFD. */
export const inlineCode = (text: string) => {
  if (!text) {
    return '(empty)';
  }

  const flat = replaceControls(text).replace(/[\n\r]/g, '\uFFFD');
  const fence = '`'.repeat(longestBacktickRun(flat) + 1);
  // Markdown strips one space from each end of a span that starts and ends with one, so a padded span keeps the text as it was.
  const padded = /^[` ]|[` ]$/.test(flat) ? ` ${flat} ` : flat;

  return `${fence}${padded}${fence}`;
};

/** A fenced code block that no backtick run in the text can close early. */
export const codeBlock = (text: string, indent = '') => {
  const fence = '`'.repeat(Math.max(3, longestBacktickRun(text) + 1));
  const body = text.endsWith('\n') ? text : `${text}\n`;

  return `${indent}${fence}\n${body.replace(/^(?=.)/gm, indent)}${indent}${fence}`;
};

const hex = (value: number) => {
  return `0x${value.toString(16).toUpperCase()}`;
};

const rangeText = (range: ByteRange) => {
  return `offset ${hex(range.start)} (${count(range.start)}), ${plural(range.end - range.start, 'byte')}`;
};

const sourceLine = (object: PdfObjectRecord) => {
  const { provenance } = object;

  if (provenance.type === 'file') {
    return `original file bytes at ${rangeText(provenance.range)}`;
  }

  if (provenance.type === 'decoded') {
    return (
      `decoded from object stream ${inlineCode(`${provenance.containerId} R`)} at ${rangeText(provenance.range)} ` +
      'of its decoded data (not original file bytes)'
    );
  }

  return `unknown (${plainText(provenance.reason)})`;
};

const filterText = (filters: string[]) => {
  return filters.length
    ? filters
        .map((filter) => {
          return inlineCode(`/${filter}`);
        })
        .join(' → ')
    : 'none';
};

const overview = ({ object, pages, trail }: ObjectMarkdownInput) => {
  const page = pageNumberOf(object.id, pages, trail);
  const lines = [
    `- Object: ${inlineCode(`${object.id} obj`)}`,
    `- Type: ${inlineCode(object.label)}`,
    `- Value: ${object.value.type}`,
    ...(page ? [`- Page: ${count(page)} of ${count(pages.length)}`] : []),
    `- Source: ${sourceLine(object)}`,
  ];

  if (object.stream) {
    const range = object.stream.range ? `original file bytes at ${rangeText(object.stream.range)}` : 'file location unknown';

    lines.push(`- Stream: ${plural(object.stream.length, 'stored byte')}, ${range}; filters ${filterText(object.stream.filters)}`);
  }

  return lines.join('\n');
};

const cutNote = (shown: number, total: number, unit: string) => {
  return `Cut after ${count(shown)} of ${plural(total, unit)}.`;
};

const property = (label: string, value: PdfValue) => {
  const text = value.text.slice(0, MAX_MARKDOWN_VALUE);
  const cut = value.text.length > text.length ? ` ${cutNote(text.length, value.text.length, 'character')}` : '';

  return /[\n\r]/.test(text) || text.length > 200
    ? `- ${inlineCode(label)}:${cut}\n\n${codeBlock(text, '  ')}`
    : `- ${inlineCode(label)}: ${inlineCode(text)}${cut}`;
};

const properties = (value: PdfValue) => {
  if (value.type !== 'dictionary' && value.type !== 'stream') {
    return [property('Value', value)];
  }

  if (!value.entries.length) {
    return ['No entries.'];
  }

  const lines = value.entries.slice(0, MAX_MARKDOWN_LISTED).map((entry) => {
    return property(`/${entry.key}`, entry.value);
  });

  return value.entries.length > MAX_MARKDOWN_LISTED
    ? [...lines, `${plural(value.entries.length - MAX_MARKDOWN_LISTED, 'more entry', 'more entries')} left out.`]
    : lines;
};

const pathText = (path: string[], none: string) => {
  return path.length ? inlineCode(path.join(' → ')) : none;
};

const named = (id: string, suffix: 'R' | 'obj', input: ObjectMarkdownInput) => {
  return `${inlineCode(`${id} ${suffix}`)} (${inlineCode(objectName(id, input.objects, input.pages, input.trail))})`;
};

/** Relationship lines from the paths, or from the bare ids when no path is available. */
const relationshipLines = (links: string[], ids: string[], suffix: 'R' | 'obj', input: ObjectMarkdownInput, empty: string) => {
  if (links.length) {
    return links;
  }

  if (!ids.length) {
    return [empty];
  }

  const lines = ids.slice(0, MAX_MARKDOWN_LISTED).map((id) => {
    return `- ${named(id, suffix, input)}, path unavailable`;
  });

  return ids.length > MAX_MARKDOWN_LISTED ? [...lines, `${plural(ids.length - MAX_MARKDOWN_LISTED, 'more object')} left out.`] : lines;
};

const relationships = (input: ObjectMarkdownInput) => {
  const { object, relationships: links } = input;
  const outgoing = links.outgoing.map((link) => {
    return `- ${pathText(link.path, 'Direct reference')} → ${inlineCode(`${link.targetId} R`)} (${inlineCode(referenceName(link, object, input))})`;
  });
  const incoming = links.incoming.map((link) => {
    return `- ${named(link.sourceId, 'obj', input)} via ${pathText(link.path, 'a direct reference')}`;
  });

  return [
    `## References (${plural(object.references.length, 'object')})`,
    relationshipLines(outgoing, object.references, 'R', input, 'No outgoing references.').join('\n'),
    `## Referenced by (${plural(object.referencedBy.length, 'object')})`,
    relationshipLines(incoming, object.referencedBy, 'obj', input, 'No incoming references in the indexed object set.').join('\n'),
    ...(links.incomplete ? [INCOMPLETE_RELATIONSHIPS_NOTE] : []),
  ];
};

/**
 * Bytes read as Latin-1 text, cut to the copy limit. Mostly binary stream data is shown as the hex of its first bytes instead, since
 * its characters would paste as noise. Source stays text: encrypted strings can make readable syntax look binary.
 */
const byteBlock = (text: string, total: number, binary: boolean) => {
  const shown = text.slice(0, MAX_MARKDOWN_TEXT);
  const cut = total > shown.length ? [cutNote(shown.length, total, 'byte')] : [];
  const controls = controlCount(shown);

  if (binary && controls > shown.length * BINARY_SHARE) {
    const head = shown.slice(0, MARKDOWN_HEX_BYTES);
    const bytes = Array.from(head, (character) => {
      return character.charCodeAt(0).toString(16).padStart(2, '0');
    }).join(' ');

    return [
      `Binary data, not shown as text. The first ${count(head.length)} of ${plural(total, 'byte')} as hexadecimal:`,
      codeBlock(bytes),
    ];
  }

  return [codeBlock(replaceControls(shown)), ...(controls ? [`${plural(controls, 'control byte')} shown as �.`] : []), ...cut];
};

const SOURCE_LABELS: Record<PdfObjectRecord['provenance']['type'], string> = {
  decoded: 'object syntax from its decoded object stream, not original file bytes',
  file: 'original file bytes',
  unknown: 'reconstructed from parsed values, not original file bytes',
};

/** The original bytes before the stream data: the dictionary and the `stream` keyword. Only when the stream's file range is exact. */
const streamHeadLength = (object: PdfObjectRecord) => {
  const { provenance, stream } = object;

  if (provenance.type !== 'file' || !stream?.range) {
    return undefined;
  }

  const length = stream.range.start - provenance.range.start;

  return length > 0 && length <= object.source.length ? length : undefined;
};

const source = (object: PdfObjectRecord) => {
  const head = streamHeadLength(object);

  if (head !== undefined) {
    return [
      `## Source (${SOURCE_LABELS.file}, up to the stream data)`,
      ...byteBlock(object.source.slice(0, head), head, false),
      'The stream data, `endstream` and `endobj` are left out here.',
    ];
  }

  const { provenance } = object;
  const total = provenance.type === 'unknown' ? object.source.length : provenance.range.end - provenance.range.start;

  return [`## Source (${SOURCE_LABELS[provenance.type] ?? SOURCE_LABELS.unknown})`, ...byteBlock(object.source, total, false)];
};

const STREAM_TITLES: Record<StreamCopy['mode'], string> = {
  decoded: 'Decoded stream data',
  raw: 'Raw stream data (stored bytes, not decoded)',
};

const streamSection = ({ error, mode, result }: StreamCopy) => {
  const title = `## ${STREAM_TITLES[mode]}`;
  const failure = error ?? result?.error;

  if (failure || !result) {
    return [title, `Unavailable: ${failure ? plainText(failure) : 'the stream could not be read.'}`];
  }

  const total = result.byteLength ?? result.bytes.length;

  return [
    `${title} (${plural(total, 'byte')}${result.incomplete ? ', incomplete' : ''})`,
    ...(result.warning ? [plainText(result.warning)] : []),
    ...byteBlock(result.text, total, true),
  ];
};

const warnings = (list: string[]) => {
  if (!list.length) {
    return [];
  }

  const shown = list.slice(0, MAX_MARKDOWN_WARNINGS).map((warning) => {
    return `- ${plainText(warning)}`;
  });

  return [
    '## Warnings',
    [...shown, ...(list.length > shown.length ? [`- ${plural(list.length - shown.length, 'more warning')}`] : [])].join('\n'),
  ];
};

/** The object as one Markdown block, for pasting into a chat or an issue. Values from the file sit in code spans and blocks, or are escaped. */
export const objectMarkdown = function objectMarkdown(input: ObjectMarkdownInput) {
  const { object } = input;

  return [
    `# PDF object ${object.id} (${inlineCode(object.kind)})`,
    plainText(input.summary),
    overview(input),
    ...warnings(object.warnings),
    '## Properties',
    properties(object.value).join('\n'),
    ...relationships(input),
    ...source(object),
    ...(input.streams ?? []).flatMap(streamSection),
    '_Copied from PDF Internals. Offsets count from the start of the file unless marked as decoded._',
  ].join('\n\n');
};
