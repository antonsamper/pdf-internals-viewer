import type { PdfDocumentInfo } from './types';

import { WORKER_FAILED } from './failure';
import { MAX_HASHED_TEXT, MAX_PACKED_DAMAGE_ISSUES, PDFIUM_MAX_PAGE_DEPTH, PDFIUM_PAGE_LIMIT } from './limits.ts';
import { plural } from './plural.ts';
import { TextPlaces } from './text-places';

// Diagnostics quote names from the PDF, often without their slash ("Missing value for key Limit"), so a lone word
// such as "limit" or "unsupported" may come from the file. Only the viewer's and the parser's own wording counts.
const INSPECTION_LIMIT =
  /\binspection limit\b|\bdecoded-data limit\b|\bdoes not support\b|\binvalid or unsupported\b|\bunsupported (?:encryption|security handler|inspection stream filter)\b|\bpassword (?:is )?required\b|\bexceeded 15 seconds\b/i;

const isInspectionLimit = function isInspectionLimit(evidence: string): boolean {
  return evidence === WORKER_FAILED || INSPECTION_LIMIT.test(evidence);
};

/** What the reader may notice and can do, in plain words. `DESIGN.md` has the rules for these. */
interface Opening {
  /** Says to go to the offset of the copy PDFium reads, when the evidence gives one. */
  copyOffset?: true;
  /** Left out when the check can't tell. */
  effect?: IssueEffect;
  /** Whether the issue is about what PDFium does. */
  pdfium?: true;
  /** At most 40 words, without PDF keys. `$1` stands for what the variant's pattern captures. */
  summary: string;
}

/** The opening for evidence that says more than the rule's own opening may claim. The first match is used. */
interface OpeningVariant extends Opening {
  matches: RegExp;
}

/** The title for evidence that shows another problem, or is more certain, than the rule's own title. The first match is used. */
interface TitleVariant {
  matches: RegExp;
  technicalName: string;
  title: string;
}

interface IssueText extends Opening {
  /** The full account, shown on request. Left out when the opening and the evidence already say it all. */
  explanation?: string;
  /** Set for the issue that can explain the others, which comes before them whatever its severity. */
  leads?: true;
  severity: IssueSeverity;
  /** What someone who knows PDFs calls the issue, in the specification's terms. Left out when the title already says it. */
  technicalName?: string;
  title: string;
  titleVariants?: TitleVariant[];
  variants?: OpeningVariant[];
}

interface DiagnosticRule extends IssueText {
  matches: (evidence: string) => boolean;
}

const matching = (pattern: RegExp) => {
  return (evidence: string) => {
    return pattern.test(evidence);
  };
};

const UNREAD_TITLE = 'Object could not be read';
const PACKED_DAMAGE = 'Packed object may be damaged: ';

/** The object's index entry leads to another object, so this one couldn't be read from it. */
const LEADS_ELSEWHERE = /different object identity: the entry leads to object/;

/** Checked in order; the first match classifies the diagnostic. */
const DIAGNOSTIC_RULES: DiagnosticRule[] = [
  {
    effect: 'visible',
    explanation:
      "Compressed pages, images and fonts are binary data, which isn't valid text. A program that reads a PDF as UTF-8 text puts the character U+FFFD in place of each byte it can't read, and saves that as the three bytes EF BF BD. The original bytes are then gone from the file. It also gets longer, so its cross-reference offsets and stream lengths are often wrong too. In code, read, send and write a PDF as bytes, never as a string.",
    leads: true,
    matches: matching(/^Saved as text: /),
    severity: 'warning',
    summary:
      "Some of its data was replaced and can't be restored from this file, so pages, text, images or fonts may be missing. Make or send the PDF again as binary data, not as text.",
    technicalName: 'Binary data replaced by U+FFFD',
    title: 'This file looks as if it was saved as text',
  },
  {
    effect: 'visible',
    explanation:
      'A PDF ends with %%EOF. This file stops before that, inside an object or short of the size it gives for itself. A download that was cut short leaves a file like this. The cross-references usually come last, so they are often missing too, and the inspector then rebuilds them by scanning what is here.',
    leads: true,
    matches: matching(/^File end missing: /),
    severity: 'warning',
    summary:
      'Try downloading it again if you trust where it came from. The end of the file is missing, so pages, text or images may be too. Other issues found in it may have the same cause.',
    title: 'This file looks incomplete',
  },
  {
    effect: 'visible',
    explanation:
      'A PDF ends with %%EOF. This file has none after its last object, but nothing shows that it stops partway through something. A download that was cut short can look like this. So can a complete file from a tool that leaves the end out, or one that was damaged or edited by hand.',
    leads: true,
    matches: matching(/^File end unclear: /),
    severity: 'warning',
    summary:
      "The file doesn't end the way a complete PDF does. If you trust where it came from, try downloading it again. If the end is missing, pages, text or images may be too, and other readers may not open it.",
    title: 'This file may be incomplete',
  },
  {
    effect: 'readers',
    explanation:
      "Every page needs a /MediaBox, which gives its width and height. It can be in the page's own dictionary or in any parent in the page tree. PDFium, the engine in Chrome, uses US Letter, 612 × 792 points, for a page without one. Other readers may choose another size. If the program that wrote the file puts a /MediaBox in the top /Pages node, all its pages use it.",
    matches: matching(/^Object \d+ \d+: page [\d,]+ (?:has no|is the first of [\d,]+ pages without a) \/MediaBox /),
    severity: 'warning',
    summary:
      'A page has no size, so each reader picks one, and may cut off parts of the page. Set a page size in the program that made the PDF.',
    technicalName: '/MediaBox not set for a page or its parents',
    title: 'Page size missing',
    variants: [
      {
        effect: 'readers',
        matches: /is the first of ([\d,]+) pages/,
        summary:
          '$1 pages have no size, so each reader picks one, and may cut off parts of them. Set a page size in the program that made the PDF.',
      },
    ],
  },
  {
    matches: matching(/Encrypted document unlocked locally/),
    severity: 'info',
    summary:
      'The file was unlocked on your device. Properties and decoded data show the unlocked content. Source, raw data and file offsets still show the encrypted original.',
    title: 'Document unlocked locally',
  },
  {
    effect: 'visible',
    explanation:
      'An update should repeat /Encrypt in its own trailer. When the newest trailer has none, the inspector takes /Encrypt from an older trailer or an /XRefStm stream and decrypts the whole file with it, including anything the update saved unencrypted. PDFium normally does the same, but it takes settings stored under another object number as no encryption. If the file is damaged, PDFium may find other settings when it rebuilds the cross-references. Original bytes show what the update saved.',
    matches: matching(/^Encryption settings:/),
    pdfium: true,
    severity: 'warning',
    summary:
      'The newest part of this file leaves out its encryption settings, so anything saved there may look garbled or empty. If something does, go back to the version before it and save the changes again with another program.',
    technicalName: 'Encryption settings left out of the newest trailer',
    title: 'Newest part leaves out encryption settings',
  },
  {
    effect: 'visible',
    explanation:
      "The cross-references are broken, so the inspector rebuilt them by scanning the file. The catalogue or its page tree is in an object stream, which is encrypted, and the inspector decrypted it with the file's encryption details. PDFium rebuilds the cross-references before it decrypts the file, so it can't read that stream. The evidence says whether PDFium opens the file at all.",
    matches: matching(/^Recovered catalogue: The catalogue or its page tree is in an encrypted object stream/),
    pdfium: true,
    severity: 'warning',
    summary:
      "The file's index is broken, so Chrome can't find the main record that lists the pages. The inspector found it by decrypting more of the file. Chrome may not open the file.",
    technicalName: 'Catalogue or page tree in an encrypted object stream',
    title: 'Main record or page list found by decrypting',
    variants: [
      {
        effect: 'visible',
        matches: /so it does not open such a file/,
        summary:
          "The file's index is broken, so Chrome can't find the main record that lists the pages and can't open the file. The inspector found the record by decrypting more of the file.",
      },
      {
        effect: 'readers',
        matches: /so it reads another copy/,
        summary:
          "The file's index is broken, and Chrome reads another copy of the main record that lists the pages. It may show other pages or run actions that aren't listed here.",
      },
    ],
  },
  {
    effect: 'visible',
    explanation:
      "The cross-references are broken, so the inspector rebuilt them by scanning the file. It decrypted the object streams it found to read the objects stored in them. PDFium rebuilds the cross-references before it decrypts the file, so it doesn't find those objects.",
    matches: matching(/^Recovered structure: the objects stored in .+ were read by decrypting/),
    pdfium: true,
    severity: 'warning',
    summary:
      "The file's index is broken, so the inspector rebuilt it. It had to decrypt some data to find every object. Chrome doesn't find those objects, so pages or text may be missing there.",
    technicalName: 'Object streams decrypted during recovery',
    title: 'Some objects found by decrypting',
  },
  {
    effect: 'visible',
    explanation:
      'The cross-references are broken and the last readable trailer names no usable catalogue, or there is no trailer. The evidence says which object the inspector reads instead. PDFium does not open such a file, and another reader may pick a different catalogue.',
    matches: matching(/^Recovered catalogue:/),
    pdfium: true,
    severity: 'warning',
    summary:
      "The file's index is broken and doesn't lead to its contents, so Chrome can't open it. The inspector picked a starting point by scanning the file. Other readers may pick another and show something else.",
    technicalName: 'Catalogue not from the last trailer',
    title: 'Inspector had to pick a starting point',
  },
  {
    effect: 'visible',
    matches: matching(/^PDFium rebuild: the check for objects that PDFium reads differently (?:is incomplete|stopped)/),
    pdfium: true,
    severity: 'limitation',
    summary:
      "The inspector couldn't work out exactly how Chrome reads this file. Chrome may show other content or run actions that aren't listed here, or may not open the file. The message below says why.",
    title: 'Inspection limited',
  },
  {
    effect: 'visible',
    matches: isInspectionLimit,
    severity: 'limitation',
    summary:
      "The inspector couldn't check some or all of this file, so its lists may be incomplete. That doesn't mean the file is damaged. The message below says why.",
    title: 'Inspection limited',
    variants: [
      {
        matches: /inspection does not support \//,
        summary:
          "The inspector can't decode the format this data is stored in. That doesn't mean the file is damaged, and other readers may show the content normally. You can still view the raw bytes.",
      },
      {
        effect: 'visible',
        matches: /^(?:Failed to (?:parse|extract) object|Object \d+ \d+:)|Unsupported inspection stream filter/,
        summary:
          "The inspector couldn't read an object, because of its own limits or a format it doesn't support. Pages, text or images that need the object may be missing here. That doesn't mean the file is damaged.",
      },
      {
        effect: 'visible',
        matches: /^Page tree: the walk /,
        summary:
          "The file's page list is too long for the inspector to read in full, so Pages may leave some pages out. That doesn't mean the file is damaged.",
      },
      {
        effect: 'visible',
        matches: /^Page tree:/,
        summary:
          "The inspector couldn't read the file's page list, because of its own limits or a format it doesn't support, so Pages may be empty or incomplete. That doesn't mean the file is damaged.",
      },
      {
        matches: /\bpassword (?:is )?required\b/,
        summary:
          "The file is locked, so the inspector can't check what's in it. Unlock it from Overview to see the rest. That doesn't mean the file is damaged.",
      },
    ],
  },
  {
    effect: 'readers',
    explanation:
      'The main cross-reference entries and the /XRefStm cross-reference stream point the same object number at different objects. The evidence says which one the inspector shows and which one PDFium uses, when the inspector can tell. A reader that uses the other may show different content or actions.',
    matches: matching(
      /^(?:Object \d+ \d+: the (?:xref table|main cross-reference stream) and the \/XRefStm|Cross-reference conflicts not listed:)/
    ),
    pdfium: true,
    severity: 'warning',
    summary:
      "The file's index has two entries for at least one object. Readers may use different ones, and so show different content or run different actions.",
    technicalName: 'Conflicting cross-reference entries',
    title: 'Two index entries for the same object',
    variants: [
      {
        effect: 'readers',
        matches: /, as PDFium does\.|leads to the same object\.$|PDFium uses it too/,
        summary:
          "The file's index has two entries for one object. The inspector and Chrome read the same object, but a reader that uses the other entry may show different content or run different actions.",
      },
      {
        effect: 'visible',
        matches: /it shows neither object\.$/,
        summary:
          "The file's index has two entries for one object, but Chrome can't open the file, so it reads neither. Another reader may use either one. Another issue in this list says why.",
      },
      {
        effect: 'visible',
        matches: /reads no object/,
        summary:
          "The file's index has two entries for one object, and Chrome finds nothing for it. Pages, text or actions listed here may be missing there. Another reader may use either entry.",
      },
      {
        effect: 'readers',
        matches: /The check for the entry PDFium uses is incomplete/,
        summary:
          "The file's index has two entries for one object, and the inspector can't tell which one Chrome uses. Readers may show different content or run different actions.",
      },
      {
        effect: 'readers',
        matches: /PDFium (?:uses|rebuilds).*may show a different object\.$/,
        summary:
          "The file's index has two entries for one object, and Chrome may not use the same one as the inspector. It may show other content or run actions that aren't listed here.",
      },
    ],
  },
  {
    copyOffset: true,
    effect: 'visible',
    explanation:
      "The inspector reads no catalogue, so it lists no pages and no catalogue actions. PDFium still reads one. If none of the entries it applies gives the catalogue, it rebuilds the cross-references by scanning the file and takes the last copy. Because it ignores an xref table's free entry with generation 0 and some /XRefStm entries, it may instead keep an older entry, or one from an /XRefStm stream the inspector couldn't parse. It also keeps any copy it read before the rebuild. The evidence gives the copy PDFium reads, and says when it may have kept another. The inspector doesn't index that copy, so Actions can't list its actions and Keys search doesn't find it.",
    matches: matching(/^Object \d+ \d+: the cross-references give the catalogue no in-use entry/),
    pdfium: true,
    severity: 'warning',
    summary:
      "The file's index leaves out its main record, so the inspector lists no pages. Chrome still reads a copy and may show pages or run actions that aren't listed here.",
    technicalName: 'Catalogue without a cross-reference entry',
    title: 'Main record missing from the index',
  },
  {
    effect: 'visible',
    explanation:
      "PDFium rebuilds the cross-references of this file by scanning it, and then takes the catalogue from the /Root of the last trailer in the file. It normally uses the last copy of that object with the highest generation, and follows it once when it is a reference. PDFium may not get a catalogue that way, but the inspector can't tell for certain. PDFium may read another trailer or another copy of an object than the inspector finds, or keep a copy it read before the rebuild, and then open the file. The evidence says why PDFium rebuilds and what the inspector finds, and Inspection limited says why it isn't certain. The inspector uses the cross-reference entries, as other readers do.",
    matches: matching(/^(?:Object \d+ \d+|PDFium rebuild): PDFium may not open the file after/),
    pdfium: true,
    severity: 'warning',
    summary:
      'Chrome may not open this file. It looks for the main record that lists the pages in another way than the inspector, and may not find one it can use. Other readers may still show the pages.',
    technicalName: 'PDFium may find no usable catalogue',
    title: 'Chrome may find no usable main record',
  },
  {
    effect: 'visible',
    explanation:
      "PDFium rebuilds the cross-references of this file by scanning it, and then takes the catalogue from the /Root of the last trailer in the file. It uses the last copy of that object with the highest generation, and follows it once when it is a reference. Here the /Root isn't a reference, or it leads to no dictionary, so PDFium has no catalogue. The evidence says why PDFium rebuilds and what it finds. The inspector uses the cross-reference entries, as other readers do.",
    matches: matching(/^(?:Object \d+ \d+|PDFium rebuild): PDFium can't open the file after/),
    pdfium: true,
    severity: 'warning',
    summary:
      "Chrome can't open this file. It looks for the main record that lists the pages in another way than the inspector, and finds none it can use. Other readers may still show the pages.",
    technicalName: 'PDFium finds no usable catalogue',
    title: 'Chrome finds no usable main record',
  },
  {
    effect: 'visible',
    explanation:
      "PDFium rebuilds the cross-references of this file by scanning it, and then normally reads the last copy of each object, and the catalogue the last trailer in the file names. It follows that catalogue to a page, and here it finds none. If it rebuilds while it loads the cross-references, it can't open a file without a page. If it rebuilds later, because it found no catalogue or page, it opens the file without pages. The evidence says which it does, why it rebuilds and which object it takes as the catalogue. The inspector uses the cross-reference entries, as other readers do.",
    matches: matching(/^PDFium rebuild: PDFium finds no page after/),
    pdfium: true,
    severity: 'warning',
    summary:
      'Chrome opens this file without any pages, because it looks for them in another way than the inspector. Open Pages to see any that the inspector found. Other readers may show those.',
    technicalName: 'PDFium finds no page',
    title: 'Chrome finds no pages',
    variants: [
      {
        effect: 'visible',
        matches: /so it can't open the file/,
        summary:
          "Chrome can't open this file. It looks for pages in another way than the inspector and finds none. Open Pages to see any that the inspector found. Other readers may show those.",
      },
    ],
  },
  {
    effect: 'visible',
    explanation:
      "PDFium rebuilds the cross-references of this file by scanning it, and then normally reads the last copy of each object, and the catalogue the last trailer in the file names. The inspector finds no page from that catalogue, but can't tell for certain that PDFium finds none either. If PDFium finds none, it may not open the file, or may open it without pages. The evidence says why it rebuilds and which object it takes as the catalogue, and Inspection limited says why it isn't certain. The inspector uses the cross-reference entries, as other readers do.",
    matches: matching(/^PDFium rebuild: PDFium may find no page after/),
    pdfium: true,
    severity: 'warning',
    summary:
      'Chrome may not open this file, or may open it without any pages, because it looks for them in another way than the inspector. Open Pages to see any that the inspector found.',
    technicalName: 'PDFium may find no page',
    title: 'Chrome may find no pages',
  },
  {
    effect: 'visible',
    explanation:
      "PDFium keeps another entry for the catalogue than the inspector: an older one that a later section doesn't replace, or one from an /XRefStm stream. The copy that entry leads to isn't a dictionary, or a reference to one, so PDFium can't use it as the catalogue. It then rebuilds the cross-references by scanning the file, but keeps that copy, so it opens the file only when the last trailer names another object that is a dictionary. The evidence gives the copy. The inspector uses the cross-reference entries, as other readers do.",
    matches: matching(/^Object \d+ \d+: PDFium (?:can't|may not) open the file/),
    pdfium: true,
    severity: 'warning',
    summary:
      "Chrome may not open this file. It reads another copy of the main record that lists the pages, and that copy can't be used. Other readers may still show the file.",
    technicalName: "PDFium can't use the catalogue it keeps",
    title: 'Chrome reads an unusable copy of the main record',
    variants: [
      {
        effect: 'visible',
        matches: /^Object \d+ \d+: PDFium can't open the file/,
        summary:
          "Chrome can't open this file. It reads another copy of the main record that lists the pages, and that copy can't be used. Other readers may still show the file.",
      },
    ],
  },
  {
    copyOffset: true,
    effect: 'readers',
    explanation:
      "PDFium reads the cross-reference sections oldest first, and a section's /XRefStm stream before its table, and doesn't let an in-use entry replace one with a higher generation. It takes only the low 16 bits of a generation from an xref table, and skips a cross-reference stream's in-use entry with one above 65535. When a section lists a number more than once, PDFium applies each entry in turn. It also skips an entry for a packed object when the object stream has a higher number than any it knows by then, counting from the newest /Size. It also reads some /XRefStm streams the inspector can't parse, such as one without /Size. Here the entry it keeps for the catalogue marks it free or doesn't lead to it, so it rebuilds the cross-references by scanning the file and takes the last copy with the highest generation, or it points to another copy: an in-use entry it reads before the inspector's, another one it keeps instead of the entry the inspector uses, or one from such a stream. It also rebuilds them when it can't load the /XRefStm stream of any section but the oldest, or when the first in-use entry of the oldest xref table doesn't lead to its object. The inspector uses the in-use entry it parsed, as other readers do. The evidence gives the copy PDFium reads. The inspector doesn't index that copy, so Actions can't list its actions and Keys search doesn't find it.",
    matches: matching(/^Object \d+ \d+: PDFium reads a different catalogue/),
    pdfium: true,
    severity: 'warning',
    summary: "Chrome reads another copy of this file's main record, so it may show other pages or run actions that aren't listed here.",
    technicalName: 'PDFium reads a different catalogue',
    title: 'Chrome reads the main record differently',
    variants: [
      {
        effect: 'visible',
        matches: /a different catalogue, or none\./,
        summary:
          "Chrome reads another copy of this file's main record, or finds none. It may show other pages, run actions that aren't listed here, or not open the file.",
      },
    ],
  },
  {
    effect: 'visible',
    explanation:
      "PDFium rebuilds the cross-references of this file by scanning it, takes the catalogue from the /Root of the last trailer in the file, and normally uses the last copy of that object with the highest generation. It also keeps any object it read before the rebuild. The catalogue, an object it refers to or the object stream it is packed in may have another copy in this file, which PDFium may have read while it loaded the cross-references and then still uses. The inspector can't tell which one PDFium reads. The evidence says why PDFium rebuilds and gives the copy it normally reads. The inspector uses the cross-reference entries, as other readers do. It doesn't index another copy, so Actions can't list its actions and Keys search doesn't find it.",
    matches: matching(/^(?:Object \d+ \d+:|PDFium rebuild: after the rebuild,) PDFium may read a different catalogue/),
    pdfium: true,
    severity: 'warning',
    summary:
      "Chrome may read another copy of this file's main record, or none it can use. It may show other pages, run actions that aren't listed here, or not open the file.",
    technicalName: 'PDFium may read a different catalogue',
    title: 'Chrome may read the main record differently',
  },
  {
    effect: 'readers',
    explanation:
      "PDFium reads objects other than the inspector does. It may rebuild the cross-references of this file by scanning it, and take the last copy of each object. In an encrypted file it scans before it decrypts the file, so it skips the copies in object streams. It does so when the entries it reads give it no catalogue, or when it counts no pages or too many to open. It skips some /XRefStm entries: those of the file's oldest section, those in a cross-reference stream, and those for a number that the same section's xref table marks free with a non-zero generation. When it skips an entry in a cross-reference stream, it keeps the in-use entry that section or an older one gives, if there is one. The cross-references may also give the catalogue no in-use entry at all, or PDFium may keep an entry for it that the in-use entry doesn't replace and that marks it free or doesn't lead to it, or one from an /XRefStm stream the inspector couldn't parse. PDFium also rebuilds them when it can't load the /XRefStm stream of any section but the oldest, for example one whose /W array has fewer than three widths, or when the first in-use entry of the oldest xref table doesn't lead to its object. It reads the sections oldest first. An in-use entry doesn't replace one with a higher generation, and an xref table's free entry with generation 0 replaces nothing. PDFium takes only the low 16 bits of a generation from an xref table, and skips a cross-reference stream's in-use entry with one above 65535. When a section lists a number more than once, PDFium applies each entry in turn. It also skips an entry for a packed object when the object stream has a higher number than any it knows by then, counting from the newest /Size. So for any object PDFium may keep an older entry and read the copy that entry gives, or none when it marks the object free or doesn't lead to it. The evidence gives the object PDFium reads. The inspector uses the cross-reference entries, as other readers do, and doesn't index the copy PDFium reads.",
    matches: matching(
      /^(?:Object \d+ \d+: PDFium reads (?:a different object|an object|no object)|PDFium rebuild: (?!PDFium still counts too many pages ))/
    ),
    pdfium: true,
    severity: 'warning',
    summary: "Chrome may read other copies of some objects in this file, and so show other content or run actions that aren't listed here.",
    technicalName: 'PDFium reads a different object',
    title: 'Chrome reads some objects differently',
    titleVariants: [
      {
        matches: /^PDFium rebuild: PDFium can't load the \/XRefStm stream/,
        technicalName: "PDFium can't load an /XRefStm stream",
        title: "Chrome can't read part of the index",
      },
    ],
    variants: [
      {
        effect: 'readers',
        matches: /PDFium reads differently (?:is|are) not listed\.$/,
        summary:
          "Chrome reads other copies of some objects in this file, so it may show other content or run actions that aren't listed here. This list doesn't name them all.",
      },
      {
        effect: 'visible',
        matches: /reads a different object for this number, or none/,
        summary:
          'Chrome reads another copy of this object, or finds none. It may show other content or run other actions, or content listed here may be missing there.',
      },
      {
        copyOffset: true,
        effect: 'readers',
        matches: /reads a different object for this number/,
        summary: "Chrome reads another copy of this object, so it may show other content or run actions that aren't listed here.",
      },
      {
        effect: 'visible',
        matches: /reads no object for this number/,
        summary: 'Chrome finds nothing where the inspector finds this object, so pages, text or actions listed here may be missing there.',
      },
      {
        copyOffset: true,
        effect: 'visible',
        matches: /and the inspector has none/,
        summary: "Chrome reads an object that the inspector doesn't list, so it may show content or run actions that aren't listed here.",
      },
      {
        effect: 'readers',
        matches: /can't load the \/XRefStm stream/,
        summary:
          "Chrome can't read part of this file's index, so it scans the whole file instead. It may show other content or run actions that aren't listed here.",
      },
      {
        effect: 'readers',
        matches: /as the catalogue, because the last trailer/,
        summary:
          "Chrome starts from another main record than the inspector, so it may show other pages or run actions that aren't listed here.",
      },
    ],
  },
  {
    effect: 'visible',
    explanation:
      "Each cross-reference entry gives the offset of an object, counted in bytes from the start of the file. Here some don't lead to their object, so a reader that follows them finds nothing there or another object. When all the wrong ones are 1 byte too high, the program that wrote the file probably counted from 1. Another amount can mean that text before the objects was added or removed after the offsets were written, and different amounts that the offsets are listed under the wrong object numbers. The file isn't changed, and the offsets shown with each object are where it really is.",
    matches: matching(/^Wrong offsets: /),
    severity: 'warning',
    summary:
      "This file's index gives wrong positions for objects, so other readers may not open it. The inspector scanned the file for them. If your program wrote it, check the object numbers and positions it lists. Positions count from 0.",
    technicalName: 'Wrong offsets in the cross-references',
    title: "Wrong positions in the file's index",
  },
  {
    effect: 'visible',
    matches: matching(/Recovered structure:/),
    severity: 'warning',
    summary:
      "The file's index was damaged and had to be rebuilt, so objects or pages may be missing here. Other readers may not open the file. If you trust where it came from, ask for a fresh copy.",
    technicalName: 'Damaged cross-references recovered',
    title: 'Damaged index rebuilt',
    variants: [
      {
        effect: 'visible',
        matches: /the objects stored in .+ are missing/,
        summary:
          "The file's index was damaged, and the inspector couldn't read all the data it needed to rebuild it. Some objects are missing here, so pages, text or images may be too.",
      },
    ],
  },
  {
    matches: matching(/^Unused index entries, /),
    severity: 'info',
    summary:
      "The file's index lists objects that aren't in the file. Nothing in the file refers to them, so no pages, text or images depend on them. PDFs saved on a Mac often have entries like these.",
    technicalName: 'Unreferenced cross-reference entries at byte 0',
    title: 'Unused index entries',
  },
  {
    matches: matching(/^Object \d+ \d+: the accessibility tags refer to /),
    severity: 'info',
    summary:
      "The accessibility tags, which describe the file to screen readers, point to something that isn't in it. A screen reader may notice. Nothing else refers to it, so pages, text and images don't depend on it.",
    technicalName: 'Structure tree reference to an object that was never written',
    title: 'Accessibility tags refer to an absent object',
  },
  {
    effect: 'visible',
    matches: matching(/invalid cross-reference offset|different object identity/),
    severity: 'error',
    summary:
      "The file's index gives the wrong place for an object, so the inspector can't read it. Text, images or pages that need it may be missing here. Other readers may still find it.",
    technicalName: 'Invalid cross-reference target',
    title: "Index entry doesn't match the file",
    variants: [
      {
        effect: 'visible',
        matches: LEADS_ELSEWHERE,
        pdfium: true,
        summary:
          "What you see here may be wrong or missing, because the file's index leads to a different object. Chrome can't load this one from there, so it may leave it out.",
      },
      {
        effect: 'visible',
        matches: /different object identity: .* nothing shows that this is the right one/,
        pdfium: true,
        summary:
          "Text or images in this object may be garbled. The file gives two versions for it, and the inspector can't tell which one it was encrypted with. It uses the one Chrome uses.",
      },
      {
        effect: 'readers',
        matches: /different object identity: .* which doesn't decrypt it/,
        pdfium: true,
        summary:
          'Chrome may show garbled text or nothing for this object, but the inspector can read it. The file gives two versions for it, and Chrome decrypts it with the wrong one.',
      },
      {
        effect: 'visible',
        matches: /different object identity/,
        summary:
          "Other readers may show this object differently or leave it out, because the file's index gives another version for it than the object itself does. The inspector shows the object it found.",
      },
    ],
  },
  {
    effect: 'visible',
    matches: matching(/Dangling or unresolved references not listed:/),
    severity: 'warning',
    summary:
      "This object refers to at least one other object that the inspector can't find or read, so some content may be missing. This list doesn't name them all, and the message below says how many it leaves out.",
    technicalName: 'More unresolved object references',
    title: "Refers to more objects the inspector can't read",
  },
  {
    effect: 'visible',
    matches: matching(/Dangling or unresolved reference:/),
    severity: 'warning',
    summary:
      "This object refers to another one that the inspector can't find or read, so some content may be missing. If the list has other errors, look at those first, as they may be the cause.",
    technicalName: 'Unresolved object reference',
    title: "Refers to an object the inspector can't read",
  },
  {
    effect: 'visible',
    explanation: `PDFium reads the page tree in page order and stops when it reaches a /Pages node with /Kids ${PDFIUM_MAX_PAGE_DEPTH.toLocaleString('en-US')} levels below the root. It doesn't load the pages from that point on, even ones higher in the tree. The inspector lists every page, but readers built on PDFium may show fewer pages or none. The page preview and page text search use PDFium too.`,
    matches: matching(/^Object \d+ \d+(?: \S+)?: PDFium stops reading the page tree at a \/Pages node /),
    pdfium: true,
    severity: 'warning',
    summary:
      "This file's page list is nested too deeply for Chrome, which leaves out some pages. The page preview and page text search here may not work. Open Pages to see every page the inspector found.",
    technicalName: 'Page tree too deep for PDFium',
    title: 'Page list too deep for Chrome',
    variants: [
      {
        effect: 'visible',
        matches: /doesn't load page ([\d,]+)/,
        summary:
          "This file's page list is nested too deeply for Chrome, which leaves out page $1 and any after it. The page preview and page text search here may not work. Open Pages to see every page the inspector found.",
      },
    ],
  },
  {
    effect: 'readers',
    explanation:
      'A page tree should list each page once. PDFium counts a page every time the tree lists it, and so does the inspector, so this page has several numbers and later pages have higher numbers than in a reader that counts it once. The evidence gives the numbers. If the root /Count is lower than the number of pages listed, PDFium loads only that many, and the page preview shows fewer pages than Pages.',
    matches: matching(/^(?:Object \d+ \d+(?: \S+)?: the page tree lists this page |Repeated pages not listed: )/),
    pdfium: true,
    severity: 'warning',
    summary:
      'The file lists the same page more than once, so that page has several numbers. A reader that counts it once gives the pages after it lower numbers.',
    title: 'Page listed more than once',
  },
  {
    effect: 'visible',
    explanation:
      'An object can hold nothing but a reference to another object. The inspector follows it to the page and lists the page. PDFium follows only the /Kids entry\'s own reference, so this entry takes up a page number and gives no page. The page preview and page text search open a file only when PDFium loads every page it counts, so they usually fail. PDFium can still load the same page through another entry, and it never gets here when it has found all the pages /Count gives. The evidence says "may not" when PDFium may read other copies of these objects.',
    matches: matching(
      /^(?:Object \d+ \d+ \S+: \d+ \d+ leads to \d+ \d+ through another reference\.|\/Kids entries that lead through another reference not listed:)/
    ),
    pdfium: true,
    severity: 'warning',
    summary:
      "An entry in the file's page list reaches its object in a roundabout way, which Chrome doesn't follow. Any page it leads to may be missing there. The page preview and page text search here may not work.",
    technicalName: '/Kids entry that leads through another reference',
    title: 'Page list entry that takes a roundabout way',
  },
  {
    effect: 'visible',
    explanation:
      'A /Kids entry should lead to a page or to another page tree node, which are both dictionaries. PDFium gives any other entry a page number too, even when its object is missing or null, but has no page to load for it. The same goes for a /Type /Pages stream without /Kids. Pages leaves the entry out, so later pages have lower numbers there than in PDFium. The page preview and page text search need PDFium to load every page it counts, so neither works when it counts such an entry. An entry past the last page it counts does no harm. The evidence says "may not" when PDFium may read other copies of these objects, read them another way, or stop before this entry.',
    matches: matching(
      /^(?:Object \d+ \d+ \S+: .+, so PDFium (?:can't|may not) load (?:a page here|page \S+, which it counts here)|\/Kids entries without a page not listed:)/
    ),
    pdfium: true,
    severity: 'warning',
    summary:
      "The inspector finds no page at an entry in the file's page list, so Pages leaves it out. Chrome may show a page there, or count one it can't show. Page preview and page text search here may not work.",
    technicalName: '/Kids entry without a page',
    title: 'Inspector found no page at a page list entry',
    variants: [
      {
        effect: 'visible',
        matches: /PDFium can't load a page here\.$/,
        summary:
          "An entry in the file's page list leads to no page, so Chrome may count a page that it can't show. The page preview and page text search here may not work.",
      },
      {
        effect: 'visible',
        matches: /PDFium can't load page ([\d,]+), which it counts here/,
        summary:
          "An entry in the file's page list leads to no page. Chrome counts it as page $1 and can't show it. The page preview and page text search here don't work for this file.",
      },
      {
        effect: 'readers',
        matches: /it has all its pages before this entry/,
        summary:
          "An entry in the file's page list leads to no page. Chrome has all its pages before it, but another reader may count the pages differently.",
      },
    ],
  },
  {
    effect: 'visible',
    explanation:
      'A page should be a dictionary, but this /Kids entry leads to a stream. PDFium takes the dictionary at the start of the stream for the page and loads it. The page preview and page text search go by the object number of each page, and PDFium gives none for a page in a stream, so neither works when it counts such an entry. One past the last page it counts does no harm. Pages lists the stream only when it is a /Type /Page object. The evidence says "may not" when PDFium may read other copies of these objects, read them another way, or stop before this entry.',
    matches: matching(/^(?:Object \d+ \d+ \S+: \d+ \d+ is a stream without \/Kids|\/Kids entries that lead to a stream not listed:)/),
    pdfium: true,
    severity: 'warning',
    summary:
      "An entry in the file's page list leads to an object that isn't stored the way a page should be. Pages may leave it out. The page preview and page text search here may not work.",
    technicalName: '/Kids entry that leads to a stream',
    title: 'Unusual object in the page list',
    variants: [
      {
        effect: 'visible',
        matches: /PDFium loads page ([\d,]+) from it/,
        summary:
          "The file's page list leads to an object that isn't stored the way a page should be. Chrome can load it as page $1. The page preview and page text search here don't work for this file.",
      },
      {
        effect: 'visible',
        matches: /PDFium has all its pages before this entry/,
        summary:
          "An entry in the file's page list leads to an object that isn't stored the way a page should be. Chrome has all its pages before it and leaves it out, but another reader may show it.",
      },
    ],
  },
  {
    effect: 'visible',
    explanation:
      "The root of the page tree should be a /Pages dictionary that lists the pages in its /Kids array. PDFium counts a root without /Kids as page 1. It can't load a /Type /Pages root. It does load any other stream, but gives the page no object number, which the page preview and page text search need. Neither works in either case. Pages lists the root only when it is a /Type /Page stream.",
    matches: matching(/^Object \d+ \d+: the page tree root (?:has no|is a stream without) \/Kids/),
    pdfium: true,
    severity: 'warning',
    summary:
      "The file's page list has no pages in it, so Chrome may count a page that it can't show. The page preview and page text search here may not work.",
    technicalName: 'Page tree root without /Kids',
    title: 'Nothing listed in the page list',
    titleVariants: [
      {
        matches: /is a stream without \/Kids, so the page preview|PDFium loads it as page 1/,
        technicalName: 'Page tree root written as a stream',
        title: 'Unusual object where the page list should be',
      },
    ],
    variants: [
      {
        effect: 'visible',
        matches: /PDFium counts it as page 1 and can't load it/,
        summary:
          "The file's page list has no pages in it. Chrome counts the list itself as page 1 and can't show it. The page preview and page text search here don't work for this file.",
      },
      {
        effect: 'visible',
        matches: /is a stream without \/Kids, so the page preview/,
        summary:
          'The file has an unusual object where its page list should be. Pages may leave it out. The page preview and page text search here may not work.',
      },
      {
        effect: 'visible',
        matches: /PDFium loads it as page 1/,
        summary:
          "The file has an unusual object where its page list should be. Chrome can load it as page 1. The page preview and page text search here don't work for this file.",
      },
    ],
  },
  {
    effect: 'visible',
    explanation:
      "A /Pages node lists its pages in its /Kids array, which can be written in the node or be an object it refers to. PDFium and the inspector follow one reference to it. This node's /Kids doesn't give an array that way, so Pages lists nothing from it, and PDFium may not load it either. If this is the root of the page tree, that leaves no pages, except when the root is a /Type /Page object. Then Pages lists the root itself, and PDFium loads it as page 1 when its /Count is above 0.",
    matches: matching(
      /^(?:Object \d+ \d+(?: \S+)?: \/Kids (?:leads to another reference|isn't an array)|\/Pages nodes without a readable \/Kids array not listed:)/
    ),
    pdfium: true,
    severity: 'warning',
    summary: "Part of the file's page list can't be read, so pages may be missing here, in Chrome and in other readers.",
    technicalName: '/Kids is not an array',
    title: 'Broken part in the page list',
    variants: [
      {
        effect: 'visible',
        matches: /finds? no pages, because/,
        summary: "The file's page list can't be read. Pages shows the one page the inspector found, but Chrome may show none.",
      },
      {
        effect: 'visible',
        matches: /so Pages lists the object itself\.$/,
        summary:
          "The file's page list can't be read, so pages may be missing. The list itself is marked as a page, so Pages shows that one.",
      },
    ],
  },
  {
    effect: 'visible',
    explanation:
      'Only /Pages nodes should have /Kids. PDFium reads any dictionary with /Kids in the page tree as a /Pages node, whatever its /Type says, and the inspector does the same. Pages lists the pages under this object, if there are any, but not the object itself, and Actions leaves out its actions. Another reader may show it as a page.',
    matches: matching(
      /^(?:Object \d+ \d+(?: \S+)?: this \/Type \/Page object has \/Kids|\/Type \/Page objects read as \/Pages nodes not listed:)/
    ),
    pdfium: true,
    severity: 'warning',
    summary:
      "An object marked as a page also has its own page list. The inspector and Chrome read it as a list, so it isn't in Pages, but another reader may show it as a page.",
    technicalName: 'Page object with /Kids',
    title: 'Page with its own page list',
  },
  {
    effect: 'readers',
    explanation: `/Count should give the number of pages under a page tree node. PDFium uses the root's /Count when it is above 0 and below ${PDFIUM_PAGE_LIMIT.toLocaleString('en-US')}, and otherwise adds up the counts below the root. When the number it ends up with is too high, PDFium can't load the pages that don't exist, so the page preview and page text search, which need every page to load, don't work. When that number is too low, PDFium leaves out the last pages. Pages still lists ordinary page objects past that point, but leaves out any others. The evidence mentions PDFium only when the wrong number changes which pages it loads. It says "may" when PDFium may read these objects another way, read other copies of them, or run out of stack space in a deep page tree or a loop.`,
    matches: matching(
      /^(?:Object \d+ \d+(?: \S+)?: \/Count is \S+, but (?:the page tree lists|this node has no \/Kids)|Wrong \/Count values not listed:)/
    ),
    pdfium: true,
    severity: 'warning',
    summary:
      "The page count for part of the file's page list doesn't match the pages the inspector found, so other readers may count the pages differently. Open Pages to see the ones it found.",
    technicalName: "/Count doesn't match the pages",
    title: "Page count doesn't match the pages found",
    variants: [
      {
        effect: 'visible',
        matches: /so it can't load page ([\d,]+)\.$/,
        summary:
          "The file claims more pages than it has, so page $1 can't be shown in Chrome. The page preview and page text search here don't work for this file. Open Pages to see the ones the inspector found.",
      },
      {
        effect: 'visible',
        matches: /so it may not load page ([\d,]+)\.$/,
        summary:
          'The file may claim more pages than it has, so Chrome may not show page $1. The page preview and page text search here may not work. Open Pages to see the ones the inspector found.',
      },
      {
        effect: 'visible',
        matches: /(?:doesn't|may not) reach page ([\d,]+) in Pages/,
        summary:
          'The file claims fewer pages than it has, so Chrome and the page preview may leave out page $1 and any after it. Open Pages to see the ones the inspector found.',
      },
      {
        effect: 'visible',
        matches: /finds no pages\./,
        summary:
          'The file claims far too many pages, so Chrome and the page preview may show none. Open Pages to see the ones the inspector found.',
      },
      {
        effect: 'visible',
        matches: /(?:doesn't|may not) reach every page|Pages leaves out/,
        summary:
          'The file gives the wrong number of pages, so some may be missing from Chrome, the page preview or Pages here. The message below says which.',
      },
    ],
  },
  {
    effect: 'visible',
    explanation: `PDFium opens at most ${(PDFIUM_PAGE_LIMIT - 1).toLocaleString('en-US')} pages. It ignores a root /Count of ${PDFIUM_PAGE_LIMIT.toLocaleString('en-US')} or more and counts the pages itself. When its own count reaches that number too, it rebuilds the cross-references by scanning the file and counts again. If the count is still too high, it opens the file without any pages, so the page preview and page text search have nothing to show. Another reader may show the pages.`,
    matches: matching(
      /^(?:Object \d+ \d+: (?:\/Count is \S+, which PDFium ignores because it is too high\. )?PDFium's own count of the pages |PDFium rebuild: PDFium still counts too many pages )/
    ),
    pdfium: true,
    severity: 'warning',
    summary:
      'The file has or claims more pages than Chrome can open, so Chrome and the page preview may show none. Open Pages to see the ones the inspector found. Other readers may show them.',
    technicalName: 'Page count that may be too high for PDFium',
    title: 'Page count may be too high for Chrome',
    titleVariants: [
      {
        matches: /count of the pages reaches |PDFium still counts too many pages/,
        technicalName: 'Too many pages for PDFium',
        title: 'Page count too high for Chrome',
      },
    ],
  },
  {
    effect: 'visible',
    explanation: `PDFium decides how many pages a file has before it looks for them. It uses the root's /Count when it is above 0 and below ${PDFIUM_PAGE_LIMIT.toLocaleString('en-US')}. Otherwise it adds up the counts below the root and counts pages by their /Type, but it then finds pages by their /Kids. The two can differ, for example at a /Pages node without /Kids, a /Type /Page object with /Kids or a loop. PDFium stops once it has as many pages as it counted. Pages still lists ordinary page objects past that point, but leaves out any others. If PDFium counts more pages than it finds, the page preview and page text search don't work.`,
    matches: matching(/^Object \d+ \d+: PDFium (?:takes|may take) this page tree to have /),
    pdfium: true,
    severity: 'warning',
    summary:
      'Chrome may count the pages of this file differently, so some may be missing from Chrome, the page preview or Pages here. The message below says which.',
    technicalName: 'PDFium may count the pages differently',
    title: 'Chrome may count the pages differently',
    titleVariants: [
      {
        matches: /: PDFium takes this page tree/,
        technicalName: 'PDFium counts the pages differently',
        title: 'Chrome counts the pages differently',
      },
    ],
    variants: [
      {
        effect: 'visible',
        matches: /so it can't load page ([\d,]+)\.$/,
        summary:
          "Chrome counts more pages in this file than it can load, so page $1 can't be shown there. The page preview and page text search here don't work for this file. Open Pages to see the ones the inspector found.",
      },
      {
        effect: 'visible',
        matches: /so it may not load page ([\d,]+)\.$/,
        summary:
          'Chrome may count more pages in this file than it can load, so it may not show page $1. The page preview and page text search here may not work. Open Pages to see the ones the inspector found.',
      },
      {
        effect: 'visible',
        matches: /(?:doesn't|may not) reach page ([\d,]+) in Pages/,
        summary:
          'Chrome may stop before the last page of this file, so it and the page preview may leave out page $1 and any after it. Open Pages to see the ones the inspector found.',
      },
    ],
  },
  {
    effect: 'visible',
    matches: (evidence) => {
      return evidence.startsWith('Page tree:');
    },
    severity: 'warning',
    summary:
      "The inspector couldn't read the file's page list, so Pages may be empty or incomplete. Open Document catalogue to follow the list yourself.",
    technicalName: 'Page tree could not be read',
    title: 'Page list could not be read',
  },
  {
    effect: 'visible',
    explanation:
      "The stream's encrypted data doesn't end on a 16-byte AES block, or has nothing after its initialisation vector. The inspector decrypts the whole blocks and leaves out the bytes after them. If the whole blocks end in valid padding, those bytes are usually extra data, such as an end-of-line that /Length counts. If not, the stream was probably cut off, so its end is missing, and a compressed stream decodes only as far as its data goes. A stream that was never encrypted gives the same warning. The evidence says which applies.",
    matches: matching(/^Encrypted stream data truncated:/),
    severity: 'warning',
    summary:
      "This object's encrypted data may be cut off, so the end of its text, image or other content may be missing. If you trust where it came from, ask for a fresh copy.",
    technicalName: 'Encrypted stream data truncated',
    title: 'Encrypted data may be cut off',
    variants: [
      {
        effect: 'visible',
        matches: /probably extra data/,
        summary:
          "This object's encrypted data has a few bytes left over at the end, which the inspector leaves out. They are probably extra, but if they aren't, the end of its content is missing.",
      },
      {
        effect: 'visible',
        matches: /stream is empty/,
        summary:
          "This object's data is empty once decrypted. It may have been empty from the start, or it may be cut off, with its text, image or other content missing.",
      },
    ],
  },
  {
    effect: 'visible',
    explanation:
      "The stream's encrypted data fills its 16-byte AES blocks, but the last one doesn't end in valid padding. The data may have been cut off at the end of a block, damaged or never encrypted. The inspector keeps all the decrypted blocks, so the end of the stream may be wrong or missing, and a compressed stream may decode only in part. If bytes were added or lost earlier in the data, everything after that point is wrong too, including any objects packed there. PDFium may leave out up to the whole last block.",
    matches: matching(/^Encrypted stream padding invalid:/),
    severity: 'warning',
    summary:
      "This object's encrypted data may be cut off or damaged, so its text, image or other content may be wrong or cut short. If you trust where it came from, ask for a fresh copy.",
    technicalName: 'Encrypted stream padding invalid',
    title: 'Encrypted data may be damaged',
  },
  {
    effect: 'visible',
    matches: matching(/^The stream's (?:encrypted|Flate) data (?:ends before|is )/),
    severity: 'warning',
    summary:
      "This object's data is cut off or damaged. Any text, image or other content it holds may be incomplete or wrong. Open the object to see what the inspector could read.",
    technicalName: 'Stream decoded only in part',
    title: 'Data cut off or damaged',
  },
  {
    effect: 'visible',
    explanation:
      'A stream object has the word "stream" between its dictionary and its data. Here that word is damaged, missing or not straight after the dictionary, so the inspector reads the object as a plain dictionary. PDFium may do the same, and the page can then lack the text, image or font the data holds. The original bytes still show the data.',
    matches: matching(/^Damaged stream keyword: /),
    severity: 'warning',
    summary:
      "The word that marks the start of this object's data is damaged or missing, so the data isn't read. A page may lack the text, image or font it holds. The original bytes still show it.",
    technicalName: 'Damaged stream keyword',
    title: 'Start of data not marked properly',
  },
  {
    effect: 'visible',
    explanation:
      "The decoded data of a cross-reference stream ends partway through its last predictor row. The inspector decodes the whole rows and leaves out the bytes after them. They may be extra bytes that no entry needs. If the stream was cut off, entries for some objects are missing. When its entries run into the cut-off row, the inspector can't use the stream.",
    matches: matching(/^Cut-off row in (?:this|the) cross-reference stream/),
    severity: 'warning',
    summary:
      "The file's index has some bytes left over at the end. If it was cut off, some objects may be missing. If not, they are extra bytes that nothing needs.",
    technicalName: 'Cross-reference stream ends partway through a row',
    title: 'Bytes left over at the end of the index',
  },
  {
    effect: 'visible',
    explanation:
      "This object stream's encrypted or compressed data is cut off or damaged, and what decodes from it ends partway through a predictor row. The inspector decodes the whole rows and leaves out the bytes after them. The last objects packed in the stream may be missing or shorter than they should be, and others may be wrong. The ones that could be read have their own warnings.",
    matches: matching(/^Cut-off row in this object stream, whose /),
    severity: 'warning',
    summary:
      'A block that holds several objects is cut off or damaged. The last ones may be missing or cut short, and others may be wrong. If you trust where it came from, ask for a fresh copy.',
    technicalName: 'Object stream cut off or damaged',
    title: 'Block of objects cut off or damaged',
  },
  {
    effect: 'visible',
    explanation:
      'The decoded data of an object stream ends partway through its last predictor row. The inspector decodes the whole rows and leaves out the bytes after them. They may be extra bytes that no object needs. If the stream was cut off, the last objects packed in it may be missing or shorter than they should be. When its index runs into the cut-off row, none of its objects can be read.',
    matches: matching(/^Cut-off row in (?:this|the) object stream/),
    severity: 'warning',
    summary:
      'A block that holds several objects ends partway through. The last ones may be missing or cut short, or the left-over bytes may be extra ones that nothing needs.',
    technicalName: 'Object stream ends partway through a row',
    title: 'Bytes left over in a block of objects',
  },
  {
    effect: 'visible',
    matches: matching(/^Cut-off rows not listed:/),
    severity: 'warning',
    summary:
      "Some blocks of data in this file end partway through. Objects at the end of them may be missing. This list doesn't name all the blocks, and the message below says how many it leaves out.",
    technicalName: 'More streams end partway through a row',
    title: 'More blocks with bytes left over',
  },
  {
    effect: 'visible',
    explanation:
      "The PDF specification lets a /Crypt filter leave a stream unencrypted, and the inspector reads the objects packed in this one. PDFium ignores that filter in an encrypted file, and doesn't decode a stream that lists it before another filter. If the catalogue or a page is packed here, PDFium may show another copy of it or not open the file.",
    matches: matching(/^PDFium can't read this object stream because of its \/Crypt filter/),
    pdfium: true,
    severity: 'warning',
    summary:
      "Chrome can't read a block of objects in this file. If the main record or a page is in it, Chrome may show another copy or not open the file.",
    technicalName: "PDFium can't read this object stream",
    title: "Chrome can't read this block of objects",
  },
  {
    effect: 'visible',
    explanation:
      "This object is at the end of what the inspector could read from an object stream whose encrypted or compressed data is cut off or damaged. The data there is the most likely to be wrong, so this object's value may be wrong or shorter than it should be.",
    matches: matching(/^Packed object may be cut off or damaged:/),
    severity: 'warning',
    summary:
      'This object comes from the end of a block of data that is cut off or damaged, so what you see may be wrong or cut short. If you trust where it came from, ask for a fresh copy.',
    technicalName: 'Object at the end of a damaged object stream',
    title: 'Object from the end of a damaged block',
  },
  {
    effect: 'visible',
    explanation:
      "This object is in an object stream whose encrypted or compressed data is cut off or damaged. The damage is usually at the end, after this object. But changed bytes spoil the data around them, and if bytes were added or lost, everything after that point is wrong. Nothing shows where that is, so this object's value may be wrong.",
    matches: (evidence) => {
      return evidence.startsWith(PACKED_DAMAGE);
    },
    severity: 'warning',
    summary:
      'This object comes from a block of data that is cut off or damaged, so what you see for it may be wrong. Nothing shows exactly where the damage is.',
    technicalName: 'Object in a damaged object stream',
    title: 'Object from a damaged block',
  },
  {
    effect: 'visible',
    matches: matching(/^More packed objects may be damaged:/),
    severity: 'warning',
    summary:
      "Some objects come from damaged blocks of data, so what you see for them may be wrong. This list doesn't name them all, but each one shows its own warning when you open it.",
    technicalName: 'More objects in damaged object streams',
    title: 'More objects from damaged blocks',
  },
  {
    effect: 'visible',
    explanation:
      "The encrypted data of a string in this object doesn't end on a 16-byte AES block, or has nothing after its initialisation vector. The inspector decrypts the whole blocks and leaves out the bytes after them, so a string with no whole block is empty. The evidence gives how many strings this affects.",
    matches: matching(/^Encrypted string data truncated:/),
    severity: 'warning',
    summary:
      'Some encrypted text in this object may be cut off, so what you see may be cut short or empty. The message below says how many pieces are affected.',
    technicalName: 'Encrypted string data truncated',
    title: 'Encrypted text may be cut off',
  },
  {
    effect: 'visible',
    explanation:
      "The encrypted data of a string in this object fills its 16-byte AES blocks, but the last one doesn't end in valid padding. The data may have been cut off at the end of a block, damaged or never encrypted. The inspector shows all the decrypted blocks, so the end of the string may be wrong or missing. PDFium may show less of it. The evidence gives how many strings this affects.",
    matches: matching(/^Encrypted string padding invalid:/),
    severity: 'warning',
    summary:
      'Some encrypted text in this object may be cut off or damaged, so the end of it may be wrong or missing. The message below says how many pieces are affected.',
    technicalName: 'Encrypted string padding invalid',
    title: 'Encrypted text may be damaged',
  },
  {
    effect: 'visible',
    explanation:
      "The cross-references are broken, so the inspector rebuilt them by scanning the file. It found the start of this object, but the object can't be parsed, or it runs into the next one or the end of the file. If the object is in the object list, its value may be wrong or cut short.",
    matches: matching(/^Object \d+ \d+ appears corrupted or truncated$/),
    severity: 'warning',
    summary:
      'This object looks cut off or damaged. The inspector may show only part of it, or none, and content that needs it may be missing. If you trust where it came from, ask for a fresh copy.',
    title: 'Object cut off or damaged',
  },
  {
    effect: 'visible',
    matches: matching(/could not be resolved|container is unavailable/),
    severity: 'warning',
    summary:
      "The inspector couldn't read an object in this file, so any page, text or image that needs it may be missing here. Other readers may still show it.",
    technicalName: 'Indirect object that could not be resolved',
    title: UNREAD_TITLE,
  },
];

const PARSER_WARNING: IssueText = {
  severity: 'warning',
  summary:
    "The inspector found something it didn't expect in the file, and can't tell whether it changes what you see. If something looks wrong, this may be the cause.",
  technicalName: 'Parser warning',
  title: 'Something unexpected in the file',
  variants: [
    {
      effect: 'visible',
      matches: /^Object \d+ in object stream \d+ is ignored/,
      summary:
        'Two objects in this file have the same number, and one holds the encryption details. The inspector uses that one and leaves out the other, so content that needs the other may be missing here.',
    },
    {
      effect: 'visible',
      matches: /^(?:Failed to (?:parse|extract) object|Object stream \d+ not found|Object stream index does not match|Object \d+ \d+: )/,
      summary:
        'The inspector had trouble reading an object in this file, so any page, text or image that needs it may be missing or wrong.',
    },
    {
      effect: 'visible',
      matches: /^Corrupted or truncated objects not listed/,
      summary:
        "Some objects in this file look cut off or damaged. Content that needs them may be missing or wrong. This list doesn't name them all.",
    },
    {
      effect: 'visible',
      matches: /^(?:Normal parsing failed|Error parsing (?:xref|\/XRefStm)|Circular xref|No Catalog found)/,
      summary:
        "The inspector couldn't read part of the file's index, so some objects, pages or text may be missing here. Other readers may show less or more, or not open the file.",
    },
    {
      effect: 'visible',
      matches: /^Cross-reference sections: some offsets are wrong/,
      pdfium: true,
      summary:
        "The inspector found this file's objects by scanning it, but can't tell whether Chrome does the same. Chrome may leave out pages, text or images listed here, or read other copies of some objects.",
    },
    {
      effect: 'readers',
      matches: /^Cross-reference (?:offsets|sections): /,
      pdfium: true,
      summary:
        "The inspector can't tell exactly how Chrome reads this file's index. Chrome may read other copies of some objects, and so show other content or run actions that aren't listed here.",
    },
    {
      effect: 'visible',
      matches: /^Circular reference in page tree/,
      summary:
        "The file's page list leads back to itself. Readers may count the pages differently or leave some out. Open Pages to see the ones the inspector found.",
    },
    {
      effect: 'visible',
      matches: /^Generation mismatch/,
      summary:
        'The file asks for one version of an object but holds another. The inspector uses the one it found, but other readers may treat it as missing and leave content out.',
    },
    {
      effect: 'visible',
      matches: /^PDF header (?:found at offset|not found)/,
      summary: "The file doesn't start the way a PDF should, so other readers may not open it. The inspector read it anyway.",
    },
    {
      effect: 'visible',
      matches: /Stream \/Length \S+ does not point at endstream/,
      summary:
        'The file gives the wrong length for some data, so content may be cut short. The inspector searched for the end of the data instead. Other readers may show less of it.',
    },
  ],
};

/** For a stream the inspector gives an error for, unless the error is about a limit of its own. */
const UNREADABLE_STREAM: IssueText = {
  effect: 'visible',
  severity: 'warning',
  summary:
    "The inspector couldn't read this object's data, so any text, image or other content in it may be missing here. Other readers may still show it. This alone doesn't prove the file is damaged.",
  technicalName: 'Stream could not be read',
  title: 'Data could not be read',
};

/** Every text an issue can have, for the tests that check them. */
export const ISSUE_TEXTS: readonly IssueText[] = [...DIAGNOSTIC_RULES, PARSER_WARNING, UNREADABLE_STREAM];

/**
 * Whether the evidence gives the offset of the copy PDFium reads. It can also give the inspector's own, as "entry, offset 12", and a
 * stream's. Where PDFium may have kept another copy from before a rebuild, the offset may not be that of the copy it reads.
 */
const givesCopyOffset = (evidence: string) => {
  return !/ unless | may have read another copy /.test(evidence) && / at offset \d/.test(evidence.replaceAll(/stream at offset \d+/g, ''));
};

const openingOf = (text: IssueText, evidence: string) => {
  let opening: Opening = text;
  let captured = '';

  for (const variant of text.variants ?? []) {
    const match = variant.matches.exec(evidence);

    if (match) {
      opening = variant;
      captured = match[1] ?? '';
      break;
    }
  }

  const { copyOffset, effect, pdfium, summary } = opening;
  const where = copyOffset && givesCopyOffset(evidence) ? ' Go to the offset below to read that copy.' : '';

  return { effect, pdfium: Boolean(text.pdfium ?? pdfium), summary: summary.replace('$1', captured) + where };
};

const titleOf = (text: IssueText, evidence: string) => {
  const { technicalName, title } =
    text.titleVariants?.find(({ matches }) => {
      return matches.test(evidence);
    }) ?? text;

  return { technicalName, title };
};

const issueFrom = (text: IssueText, evidence: string, objectId?: string): PdfIssue => {
  return {
    ...openingOf(text, evidence),
    ...titleOf(text, evidence),
    evidence,
    explanation: text.explanation,
    id: JSON.stringify([objectId ?? null, evidence]),
    ...(text.leads ? { leads: true } : {}),
    objectId,
    severity: text.severity,
  };
};

/** Classify only known diagnostics. Unrecognised parser messages remain warnings. */
export const diagnosticIssue = function diagnosticIssue(evidence: string, objectId?: string): PdfIssue {
  const rule = DIAGNOSTIC_RULES.find(({ matches }) => {
    return matches(evidence);
  });

  return issueFrom(rule ?? PARSER_WARNING, evidence, objectId);
};

/** The issue for a stream that couldn't be read whole. `failed` says the inspector has nothing to show for it. */
export const streamIssue = function streamIssue(evidence: string, objectId: string, failed: boolean): PdfIssue {
  const issue = diagnosticIssue(evidence, objectId);

  return failed && issue.severity === 'warning' ? issueFrom(UNREADABLE_STREAM, evidence, objectId) : issue;
};

/**
 * The warnings Issues lists for objects: the text, the object, and the number of a long text. One damaged object stream can hold
 * most of the file, and its warnings would bury the others, so past a limit one warning counts the rest of those.
 */
const objectWarnings = function* objectWarnings(document: PdfDocumentInfo): Generator<[string, string?, number?]> {
  let packedDamage = 0;

  for (const object of document.objects) {
    const longTexts = document.indexes?.longWarnings?.get(object.id);

    for (const [index, evidence] of object.warnings.entries()) {
      if (!evidence.startsWith(PACKED_DAMAGE) || ++packedDamage <= MAX_PACKED_DAMAGE_ISSUES) {
        yield [evidence, object.id, longTexts?.[index]];
      }
    }
  }

  const left = packedDamage - MAX_PACKED_DAMAGE_ISSUES;

  if (left > 0) {
    yield [
      `More packed objects may be damaged: ${plural(left, 'more object is', 'more objects are')} in object streams whose data ` +
        `is cut off or damaged. Issues lists the first ${MAX_PACKED_DAMAGE_ISSUES}.`,
    ];
  }
};

/** Names an object that couldn't be read. Evidence about PDFium can give the offset of another copy, so it isn't included. */
const UNREAD_ID =
  /^(?:Failed to parse object |Dangling or unresolved reference: |Object (?=\d+ \d+(?: could not be resolved| is unavailable|: Cross-reference target)))(\d+ \d+)/;
const READ_FAILURE = /^Failed to parse object (\d+ \d+): /;
const UNREAD = /^Object (\d+ \d+) could not be resolved\.$/;

/** The parser gives an object it can't read two warnings, one for the reason and one for the outcome. This makes them one. */
const joinReadFailures = (warnings: string[]) => {
  const unread = new Map(
    warnings.flatMap((warning) => {
      const id = UNREAD.exec(warning)?.[1];

      return id ? [[id, warning] as const] : [];
    })
  );
  const joined = new Set<string>();
  const issues = warnings.map((warning) => {
    const id = READ_FAILURE.exec(warning)?.[1];

    if (!id || !unread.has(id) || joined.has(id)) {
      return warning;
    }

    joined.add(id);

    return `${warning}\n${unread.get(id)}`;
  });

  return issues.filter((warning) => {
    return !joined.has(UNREAD.exec(warning)?.[1] ?? '');
  });
};

export const documentIssues = function documentIssues(document: PdfDocumentInfo): PdfIssue[] {
  const available = new Set(
    document.objects.map((object) => {
      return object.id;
    })
  );
  const issues: PdfIssue[] = [];
  const listed = new Map<string | undefined, Set<number | string>>();
  // Object numbers that share an offset can share a warning as long as the file, so each long text is classified once.
  const classified: PdfIssue[] = [];
  const classify = (evidence: string, longText: number | undefined) => {
    return longText === undefined ? diagnosticIssue(evidence) : (classified[longText] ??= diagnosticIssue(evidence));
  };

  const places = new TextPlaces();
  const placeOfLongText: number[] = [];
  let placeCount = 0;
  // A number stands for a text past `MAX_HASHED_TEXT`, which can't be a key (see `TextPlaces`). Objects that share a long warning also
  // share its number, so the text is read once.
  const keyOf = (evidence: string, longText: number | undefined) => {
    if (evidence.length <= MAX_HASHED_TEXT) {
      return evidence;
    }

    const place = () => {
      return places.find(evidence, placeCount) ?? placeCount++;
    };

    return longText === undefined ? place() : (placeOfLongText[longText] ??= place());
  };

  const placeOf = (evidence: string) => {
    const id = UNREAD_ID.exec(evidence)?.[1];
    const offset = id && document.unreadOffsets?.get(id);

    return offset ? { id, offset } : undefined;
  };

  const addIssue = (evidence: string, objectId?: string, longText?: number) => {
    const texts = listed.get(objectId) ?? new Set();
    const key = keyOf(evidence, longText);

    if (texts.has(key)) {
      return;
    }

    // The id leaves the evidence out, as every issue has its own copy of it.
    issues.push({
      ...classify(evidence, longText),
      id: JSON.stringify([objectId ?? null, texts.size]),
      objectId,
      place: placeOf(evidence),
    });
    listed.set(objectId, texts.add(key));
  };

  for (const evidence of joinReadFailures(document.warnings)) {
    const id = /^(?:Object|Failed to parse object) (\d+ \d+)(?::| )/.exec(evidence)?.[1];

    addIssue(evidence, id && available.has(id) ? id : undefined);
  }

  for (const warning of objectWarnings(document)) {
    addIssue(...warning);
  }

  return issues;
};

export const issueSummary = function issueSummary(issues: PdfIssue[]): string {
  return (
    issueOrder
      .flatMap((severity) => {
        const count = issues.filter((issue) => {
          return issue.severity === severity;
        }).length;
        const label = severity === 'info' ? 'information note' : severity === 'limitation' ? 'inspection limitation' : severity;

        return count ? [plural(count, label)] : [];
      })
      .join(' · ') || 'No issues detected by these checks.'
  );
};

/** `visible`: text, pages or the file itself may be missing or wrong. `readers`: another reader may show another version of it. */
export type IssueEffect = 'visible' | 'readers';
export type IssueSeverity = 'error' | 'warning' | 'limitation' | 'info';
export interface PdfIssue {
  id: string;
  severity: IssueSeverity;
  title: string;
  /** What the reader may notice and can do. */
  summary: string;
  effect?: IssueEffect;
  evidence: string;
  /** The full account, when there is more to say than the summary and the evidence. */
  explanation?: string;
  /** Set for the issue that can explain the others, which comes before them whatever its severity. */
  leads?: true;
  /** Whether the issue is about what PDFium does. */
  pdfium: boolean;
  /** What someone who knows PDFs calls the issue, when the title is in plain words. */
  technicalName?: string;
  objectId?: string;
  /** Where the index puts the object the evidence names, when the inspector couldn't read it there. */
  place?: { id: string; offset: number };
}
/** Issues that say the same about different evidence, so a list can say it once. */
export interface IssueGroup {
  id: string;
  issues: [PdfIssue, ...PdfIssue[]];
}
export const issueOrder: IssueSeverity[] = ['error', 'warning', 'limitation', 'info'];
export const issueLabels: Record<IssueSeverity, string> = {
  error: 'Errors',
  info: 'Information',
  limitation: 'Inspection limitations',
  warning: 'Warnings',
};

/** The issue that can explain the others, if there is one. */
export const leadingIssue = (issues: PdfIssue[]): PdfIssue | undefined => {
  return issues.find(({ leads }) => {
    return leads;
  });
};

/** The most important issue in one sentence: how many objects were lost, or the start of the issue's opening. */
export const mainIssueText = (issues: PdfIssue[]): string | undefined => {
  const leading = leadingIssue(issues);

  if (leading) {
    return `${leading.title}.`;
  }

  const unread = issues.some(({ title }) => {
    return title === UNREAD_TITLE;
  });
  const lost = new Set(
    issues.flatMap(({ evidence, objectId, severity }) => {
      // An issue with an object of its own is about one that could be read, unless its index entry leads to another object.
      if (objectId) {
        return LEADS_ELSEWHERE.test(evidence) ? objectId : [];
      }

      return (severity !== 'limitation' && UNREAD_ID.exec(evidence)?.[1]) || [];
    })
  ).size;

  if (unread && lost) {
    return `${plural(lost, 'object')} couldn't be read, so pages, text or images may be missing.`;
  }

  const importance = ({ effect, severity }: PdfIssue) => {
    return issueOrder.indexOf(severity) + (effect === 'visible' ? 0 : issueOrder.length);
  };

  const [issue] = issues.toSorted((a, b) => {
    return importance(a) - importance(b);
  });

  if (!issue || issue.severity === 'info') {
    return undefined;
  }

  // "This object" means nothing away from the issue's own row.
  return issue.summary
    .replace(/(?<=\.) .*/, '')
    .replace('This object', 'An object')
    .replace('this object', 'an object');
};

/** The missing object that the most references in a row lead to, when at least three do. */
export const sharedCause = (issues: PdfIssue[]) => {
  const counts = new Map<string, number>();
  let cause: { count: number; id: string; place: PdfIssue['place'] } | undefined;

  for (const { evidence, place } of issues) {
    // Numbers with more digits may have been rounded, so different ones can look the same.
    const id = /^Dangling or unresolved reference: (\d{1,15} \d{1,15}) R$/.exec(evidence)?.[1] ?? '';
    const count = (counts.get(id) ?? 0) + 1;

    counts.set(id, count);
    cause = id && count > Math.max(2, cause?.count ?? 0) ? { count, id, place } : cause;
  }

  return cause;
};

const rank = ({ issues: [{ leads, severity }] }: IssueGroup) => {
  return leads ? -1 : issueOrder.indexOf(severity);
};

/** Openings that send the reader to the evidence. */
const POINTS_BELOW = /\b(?:message|offset) below\b/;
const MAX_COMPARED_TEXT = 1000;

/**
 * Groups issues that read the same apart from their evidence and object, the most severe first. A title alone isn't enough, as its
 * variants can say different things.
 */
export const issueGroups = (issues: PdfIssue[]): IssueGroup[] => {
  const groups = new Map<string, IssueGroup>();

  for (const issue of issues) {
    const { effect, evidence, explanation, id, severity, summary, technicalName, title } = issue;
    // An opening that points to the evidence needs it in view, so those with other evidence get a row of their own. So does any with
    // long evidence, which is slow to compare.
    const shown = POINTS_BELOW.test(summary) ? evidence : '';
    const text = [severity, effect, title, technicalName, summary, explanation, shown];
    const key = shown.length > MAX_COMPARED_TEXT ? id : JSON.stringify(text);
    const group = groups.get(key);

    if (group) {
      group.issues.push(issue);
    } else {
      groups.set(key, { id, issues: [issue] });
    }
  }

  return [...groups.values()].toSorted((a, b) => {
    return rank(a) - rank(b);
  });
};
