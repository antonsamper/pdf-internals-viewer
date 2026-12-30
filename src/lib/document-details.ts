import type { DetailKey, DetailProblem, DetailText, DocumentDetail, DocumentDetails, PdfObjectRecord } from '@/lib/pdf/types';

import { STRAY_JOINERS, STRAY_VARIATION_SELECTORS } from '@/lib/pdf/downloads';

const LABELS: Record<DetailKey, string> = {
  Author: 'Author',
  CreationDate: 'Created',
  ModDate: 'Modified',
  Producer: 'Producer',
  Title: 'Title',
};

const MONTHS = 'January February March April May June July August September October November December'.split(' ');

/**
 * Controls, line breaks, direction marks and overrides, and other characters that show nothing. Joiners are left to the stray patterns.
 * Arabic and Kaithi number signs are format characters too, but they show. The first group is the flags of England, Scotland and Wales,
 * which are spelt with hidden tags.
 */
const HIDDEN =
  /(\u{1f3f4}\u{e0067}\u{e0062}(?:\u{e0065}\u{e006e}\u{e0067}|\u{e0073}\u{e0063}\u{e0074}|\u{e0077}\u{e006c}\u{e0073})\u{e007f})|(?!\u200c|\u200d|[\u0600-\u0605\u06dd\u08e2\u0890\u0891\u{110bd}\u{110cd}]|[\u180b-\u180d\u180f\ufe00-\ufe0f\u{e0100}-\u{e01ef}])[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}\p{Cs}\u2800]/gu;

const codePoint = (char: string) => {
  return `⟨U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}⟩`;
};

/**
 * A value from the file made safe to show: hidden characters become code points such as ⟨U+202E⟩. The joiners and variation selectors
 * inside Persian, Indic and emoji text stay, but a joiner at the end of a word doesn't. No-break spaces stay, and so do runs of spaces, so
 * preserve whitespace.
 */
export const visibleDetail = (text: string) => {
  const visible = text.replace(HIDDEN, (char: string, flag: string | undefined) => {
    return flag ?? codePoint(char);
  });

  return visible.replace(STRAY_VARIATION_SELECTORS, codePoint).replace(STRAY_JOINERS, codePoint);
};

/** Every field after the year is optional, but only from the end. A time zone needs a full time. The PDF Reference made `D:` optional too. */
const PDF_DATE =
  /^(?:D:)?(?<year>\d{4})(?:(?<month>\d{2})(?:(?<day>\d{2})(?:(?<hour>\d{2})(?:(?<minute>\d{2})(?:(?<second>\d{2})(?:(?<utc>Z)(?:00(?:'(?:00'?)?)?)?|(?<sign>[+-])(?<zoneHour>\d{2})(?:'(?:(?<zoneMinute>\d{2})'?)?)?)?)?)?)?)?)?$/;

const daysIn = (year: number, month: number) => {
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

  if (month === 2) {
    return leap ? 29 : 28;
  }

  return [4, 6, 9, 11].includes(month) ? 30 : 31;
};

type DateField = 'day' | 'hour' | 'minute' | 'month' | 'second' | 'sign' | 'utc' | 'zoneHour' | 'zoneMinute';
type DateFields = Partial<Record<DateField, string>> & { year: string };

const FIELD_RANGES: [DateField, number, number][] = [
  ['month', 1, 12],
  ['day', 1, 31],
  ['hour', 0, 23],
  ['minute', 0, 59],
  ['second', 0, 59],
  ['zoneHour', 0, 23],
  ['zoneMinute', 0, 59],
];

const isRealDate = (fields: DateFields) => {
  const inRange = FIELD_RANGES.every(([name, min, max]) => {
    const field = fields[name];

    return field === undefined || (Number(field) >= min && Number(field) <= max);
  });

  return inRange && Number(fields.day ?? 1) <= daysIn(Number(fields.year), Number(fields.month ?? 1));
};

const zoneText = ({ sign, utc, zoneHour, zoneMinute = '00' }: DateFields) => {
  if (utc) {
    return ' UTC';
  }

  // A minus sign, unlike a hyphen, doesn't let the line break after it.
  return sign ? ` UTC${sign === '-' ? '−' : '+'}${zoneHour}:${zoneMinute}` : '';
};

/**
 * A PDF date in words, with only the fields it has and the time zone it gives. It's never converted to another zone. Undefined when
 * the text isn't a valid PDF date.
 */
export const pdfDate = (text: string): { text: string; zoneless?: true } | undefined => {
  const fields = PDF_DATE.exec(text)?.groups as DateFields | undefined;

  if (!fields || !isRealDate(fields)) {
    return undefined;
  }

  const { day, hour, minute, month, second, year } = fields;
  const date = [day && Number(day), month && MONTHS[Number(month) - 1], year].filter(Boolean).join(' ');

  if (!hour) {
    return { text: date };
  }

  const time = minute ? [hour, minute, second].filter(Boolean).join(':') : `hour ${hour}`;
  const zone = zoneText(fields);

  return { text: `${date}, ${time}${zone}`, ...(zone ? {} : { zoneless: true as const }) };
};

const FOUND: Record<string, string> = {
  array: 'an array',
  bool: 'a boolean',
  dict: 'a dictionary',
  name: 'a name',
  number: 'a number',
  stream: 'a stream',
  string: 'a string',
};

export const foundType = (problem: Exclude<DetailProblem, string>) => {
  return FOUND[problem.found] ?? 'a value the parser can’t read';
};

/** What one row shows. What the app says about a value is only ever in `notes`, so text from the file can't pass for it. */
export interface DetailRow {
  label: string;
  notes: string[];
  /** Unset when there is nothing to show. */
  value?: string;
}

const problemNote = (problem: DetailProblem) => {
  return problem === 'unresolved'
    ? 'Its reference leads to no value the inspector could read'
    : `Stored as ${foundType(problem)}, not as text`;
};

const emptyNote = ({ cut, text }: DetailText) => {
  if (!text) {
    return 'Empty string';
  }

  if (!/^\p{Zs}+$/u.test(text)) {
    return undefined;
  }

  return cut ? 'Only spaces as far as it was read' : 'Only spaces';
};

const textNotes = ({ cut, invalid }: DetailText) => {
  return [...(cut ? ['Cut short, as it is very long'] : []), ...(invalid ? [`� stands for bytes that aren’t valid ${invalid}`] : [])];
};

const dateValue = (detail: DetailText): Omit<DetailRow, 'label'> => {
  const date = detail.cut ? undefined : pdfDate(detail.text);

  return date
    ? { notes: date.zoneless ? ['No time zone given'] : [], value: date.text }
    : { notes: ['Not a valid PDF date, shown as stored', ...textNotes(detail)], value: visibleDetail(detail.text) };
};

export const detailRow = (detail: DocumentDetail): DetailRow => {
  const label = LABELS[detail.key];

  if ('problem' in detail) {
    return { label, notes: [problemNote(detail.problem)] };
  }

  const empty = emptyNote(detail);

  if (empty) {
    return { label, notes: [empty] };
  }

  const isDate = detail.key === 'CreationDate' || detail.key === 'ModDate';

  return { label, ...(isDate ? dateValue(detail) : { notes: textNotes(detail), value: visibleDetail(detail.text) }) };
};

/** Warnings about an object's references or its size, which leave its text as it is. */
const HARMLESS = /^(?:Dangling or unresolved reference|Referenced by leaves out|Properties (?:are too large|leave out))/;

/** Whether the parser had doubts about an object the details come from, such as encrypted text that was cut off. */
export const detailsInDoubt = ({ details, id }: DocumentDetails, objects: Map<string, PdfObjectRecord>) => {
  const sources = [
    id,
    ...details.map((detail) => {
      return detail.id;
    }),
  ];

  return sources.some((source) => {
    const warnings = source === undefined ? undefined : objects.get(source)?.warnings;

    return warnings?.some((warning) => {
      return !HARMLESS.test(warning);
    });
  });
};
