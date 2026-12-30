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

interface DiagnosticRule {
  matches: (evidence: string) => boolean;
  severity: IssueSeverity;
  title: string;
  explanation: string;
}

const matching = (pattern: RegExp) => {
  return (evidence: string) => {
    return pattern.test(evidence);
  };
};

const INSPECTION_LIMITED = 'This part could not be checked by the viewer. This does not establish a defect in the PDF.';

const PACKED_DAMAGE = 'Packed object may be damaged: ';

/** Checked in order; the first match classifies the diagnostic. */
const DIAGNOSTIC_RULES: DiagnosticRule[] = [
  {
    explanation: 'Properties are decrypted; source bytes and offsets still refer to the original encrypted file.',
    matches: matching(/Encrypted document unlocked locally/),
    severity: 'info',
    title: 'Document unlocked locally',
  },
  {
    explanation:
      "The cross-references are broken, so the inspector rebuilt them by scanning the file. The catalogue or its page tree is in an object stream, which is encrypted, and the inspector decrypted it with the file's encryption details. PDFium rebuilds the cross-references before it decrypts the file, so it can't read that stream. The evidence says whether PDFium opens the file at all.",
    matches: matching(/^Recovered catalogue: The catalogue or its page tree is in an encrypted object stream/),
    severity: 'warning',
    title: 'Catalogue in an encrypted object stream',
  },
  {
    explanation:
      "The cross-references are broken, so the inspector rebuilt them by scanning the file. It decrypted the object streams it found to read the objects stored in them. PDFium rebuilds the cross-references before it decrypts the file, so it doesn't find those objects.",
    matches: matching(/^Recovered structure: the objects stored in .+ were read by decrypting/),
    severity: 'warning',
    title: 'Object streams decrypted during recovery',
  },
  {
    explanation:
      'The cross-references are broken and the last readable trailer names no usable catalogue, or there is no trailer. The evidence says which object the inspector reads instead. PDFium does not open such a file, and another reader may pick a different catalogue.',
    matches: matching(/^Recovered catalogue:/),
    severity: 'warning',
    title: 'Catalogue not from the last trailer',
  },
  {
    explanation: INSPECTION_LIMITED,
    matches: isInspectionLimit,
    severity: 'limitation',
    title: 'Inspection limited',
  },
  {
    explanation: INSPECTION_LIMITED,
    matches: matching(/^PDFium rebuild: the check for objects that PDFium reads differently (?:is incomplete|stopped)/),
    severity: 'limitation',
    title: 'Inspection limited',
  },
  {
    explanation:
      'The main cross-reference entries and the /XRefStm cross-reference stream point the same object number at different objects. The evidence says which one the inspector shows and which one PDFium uses, when the inspector can tell. A reader that uses the other may show different content or actions.',
    matches: matching(
      /^(?:Object \d+ \d+: the (?:xref table|main cross-reference stream) and the \/XRefStm|Cross-reference conflicts not listed:)/
    ),
    severity: 'warning',
    title: 'Conflicting cross-reference entries',
  },
  {
    explanation:
      "The inspector reads no catalogue, so it lists no pages and no catalogue actions. PDFium still reads one. If none of the entries it applies gives the catalogue, it rebuilds the cross-references by scanning the file and takes the last copy. Because it ignores an xref table's free entry with generation 0 and some /XRefStm entries, it may instead keep an older entry, or one from an /XRefStm stream the inspector couldn't parse. It also keeps any copy it read before the rebuild. The evidence gives the copy PDFium reads, and says when it may have kept another. The inspector doesn't index that copy, so Actions can't list its actions and Keys search doesn't find it.",
    matches: matching(/^Object \d+ \d+: the cross-references give the catalogue no in-use entry/),
    severity: 'warning',
    title: 'Catalogue without a cross-reference entry',
  },
  {
    explanation:
      "PDFium rebuilds the cross-references of this file by scanning it, and then takes the catalogue from the /Root of the last trailer in the file. It normally uses the last copy of that object with the highest generation, and follows it once when it is a reference. PDFium may not get a catalogue that way, but the inspector can't tell for certain. PDFium may read another trailer or another copy of an object than the inspector finds, or keep a copy it read before the rebuild, and then open the file. The evidence says why PDFium rebuilds and what the inspector finds, and Inspection limited says why it isn't certain. The inspector uses the cross-reference entries, as other readers do.",
    matches: matching(/^(?:Object \d+ \d+|PDFium rebuild): PDFium may not open the file after/),
    severity: 'warning',
    title: 'PDFium may find no usable catalogue',
  },
  {
    explanation:
      "PDFium rebuilds the cross-references of this file by scanning it, and then takes the catalogue from the /Root of the last trailer in the file. It uses the last copy of that object with the highest generation, and follows it once when it is a reference. Here the /Root isn't a reference, or it leads to no dictionary, so PDFium has no catalogue. The evidence says why PDFium rebuilds and what it finds. The inspector uses the cross-reference entries, as other readers do.",
    matches: matching(/^(?:Object \d+ \d+|PDFium rebuild): PDFium can't open the file after/),
    severity: 'warning',
    title: 'PDFium finds no usable catalogue',
  },
  {
    explanation:
      "PDFium rebuilds the cross-references of this file by scanning it, and then normally reads the last copy of each object, and the catalogue the last trailer in the file names. It follows that catalogue to a page, and here it finds none. If it rebuilds while it loads the cross-references, it can't open a file without a page. If it rebuilds later, because it found no catalogue or page, it opens the file without pages. The evidence says which it does, why it rebuilds and which object it takes as the catalogue. The inspector uses the cross-reference entries, as other readers do.",
    matches: matching(/^PDFium rebuild: PDFium finds no page after/),
    severity: 'warning',
    title: 'PDFium finds no page',
  },
  {
    explanation:
      "PDFium rebuilds the cross-references of this file by scanning it, and then normally reads the last copy of each object, and the catalogue the last trailer in the file names. The inspector finds no page from that catalogue, but can't tell for certain that PDFium finds none either. If PDFium finds none, it may not open the file, or may open it without pages. The evidence says why it rebuilds and which object it takes as the catalogue, and Inspection limited says why it isn't certain. The inspector uses the cross-reference entries, as other readers do.",
    matches: matching(/^PDFium rebuild: PDFium may find no page after/),
    severity: 'warning',
    title: 'PDFium may find no page',
  },
  {
    explanation:
      "PDFium keeps another entry for the catalogue than the inspector: an older one that a later section doesn't replace, or one from an /XRefStm stream. The copy that entry leads to isn't a dictionary, or a reference to one, so PDFium can't use it as the catalogue. It then rebuilds the cross-references by scanning the file, but keeps that copy, so it opens the file only when the last trailer names another object that is a dictionary. The evidence gives the copy. The inspector uses the cross-reference entries, as other readers do.",
    matches: matching(/^Object \d+ \d+: PDFium (?:can't|may not) open the file/),
    severity: 'warning',
    title: "PDFium can't use the catalogue it keeps",
  },
  {
    explanation:
      "PDFium reads the cross-reference sections oldest first, and a section's /XRefStm stream before its table, and doesn't let an in-use entry replace one with a higher generation. It also reads some /XRefStm streams the inspector can't parse, such as one without /Size. Here the entry it keeps for the catalogue marks it free or doesn't lead to it, so it rebuilds the cross-references by scanning the file and takes the last copy with the highest generation, or it points to another copy: an in-use entry with a higher generation than the inspector's, or one from such a stream. It also rebuilds them when it can't load the /XRefStm stream of any section but the oldest. The inspector uses the in-use entry it parsed, as other readers do. The evidence gives the copy PDFium reads. The inspector doesn't index that copy, so Actions can't list its actions and Keys search doesn't find it.",
    matches: matching(/^Object \d+ \d+: PDFium reads a different catalogue/),
    severity: 'warning',
    title: 'PDFium reads a different catalogue',
  },
  {
    explanation:
      "PDFium rebuilds the cross-references of this file by scanning it, takes the catalogue from the /Root of the last trailer in the file, and normally uses the last copy of that object with the highest generation. It also keeps any object it read before the rebuild. The catalogue, an object it refers to or the object stream it is packed in may have another copy in this file, which PDFium may have read while it loaded the cross-references and then still uses. The inspector can't tell which one PDFium reads. The evidence says why PDFium rebuilds and gives the copy it normally reads. The inspector uses the cross-reference entries, as other readers do. It doesn't index another copy, so Actions can't list its actions and Keys search doesn't find it.",
    matches: matching(/^(?:Object \d+ \d+:|PDFium rebuild: after the rebuild,) PDFium may read a different catalogue/),
    severity: 'warning',
    title: 'PDFium may read a different catalogue',
  },
  {
    explanation:
      "PDFium reads objects other than the inspector does. It may rebuild the cross-references of this file by scanning it, and take the last copy of each object. In an encrypted file it scans before it decrypts the file, so it skips the copies in object streams. It does so when the entries it reads give it no catalogue, or when it counts no pages or too many to open. It skips some /XRefStm entries: those of the file's oldest section, those in a cross-reference stream, and those for a number that the same section's xref table marks free with a non-zero generation. The cross-references may also give the catalogue no in-use entry at all, or PDFium may keep an entry for it that the in-use entry doesn't replace and that marks it free or doesn't lead to it, or one from an /XRefStm stream the inspector couldn't parse. PDFium also rebuilds them when it can't load the /XRefStm stream of any section but the oldest, for example one whose /W array has fewer than three widths. It reads the sections oldest first and doesn't let an in-use entry replace one with a higher generation, so for any object it may keep an older entry and read the copy that entry gives, or none when it doesn't lead to the object. The evidence gives the object PDFium reads. The inspector uses the cross-reference entries, as other readers do, and doesn't index the copy PDFium reads.",
    matches: matching(
      /^(?:Object \d+ \d+: PDFium reads (?:a different object|an object|no object)|PDFium rebuild: (?!PDFium still counts too many pages ))/
    ),
    severity: 'warning',
    title: 'PDFium reads a different object',
  },
  {
    explanation: 'The parser rebuilt the object index. Locations and relationships may be incomplete.',
    matches: matching(/Recovered structure:/),
    severity: 'warning',
    title: 'Damaged cross-references recovered',
  },
  {
    explanation: 'The object index points to an invalid location or a different object. Referenced content may be unavailable.',
    matches: matching(/invalid cross-reference offset|different object identity/),
    severity: 'error',
    title: 'Invalid cross-reference target',
  },
  {
    explanation:
      'This object has more references without an available target than the warnings list one by one. The evidence gives how many more.',
    matches: matching(/Dangling or unresolved references not listed:/),
    severity: 'warning',
    title: 'More unresolved object references',
  },
  {
    explanation:
      'A reference has no available target in the inspected object set. Recovery or an earlier parsing failure may also cause this.',
    matches: matching(/Dangling or unresolved reference:/),
    severity: 'warning',
    title: 'Unresolved object reference',
  },
  {
    explanation: `PDFium reads the page tree in page order and stops when it reaches a /Pages node with /Kids ${PDFIUM_MAX_PAGE_DEPTH.toLocaleString('en-US')} levels below the root. It doesn't load the pages from that point on, even ones higher in the tree. The inspector lists every page, but readers built on PDFium may show fewer pages or none. The page preview and page text search use PDFium too.`,
    matches: matching(/^Object \d+ \d+(?: \S+)?: PDFium stops reading the page tree at a \/Pages node /),
    severity: 'warning',
    title: 'Pages PDFium does not load',
  },
  {
    explanation:
      'A page tree should list each page once. PDFium counts a page every time the tree lists it, and so does the inspector, so this page has several numbers and later pages have higher numbers than in a reader that counts it once. The evidence gives the numbers. If the root /Count is lower than the number of pages listed, PDFium loads only that many, and the page preview shows fewer pages than Pages.',
    matches: matching(/^(?:Object \d+ \d+(?: \S+)?: the page tree lists this page |Repeated pages not listed: )/),
    severity: 'warning',
    title: 'Page listed more than once',
  },
  {
    explanation:
      'An object can hold nothing but a reference to another object. The inspector follows it to the page and lists the page. PDFium follows only the /Kids entry\'s own reference, so this entry takes up a page number and gives no page. The page preview and page text search open a file only when PDFium loads every page it counts, so they usually fail. PDFium can still load the same page through another entry, and it never gets here when it has found all the pages /Count gives. The evidence says "may not" when PDFium may read other copies of these objects.',
    matches: matching(
      /^(?:Object \d+ \d+ \S+: \d+ \d+ leads to \d+ \d+ through another reference\.|\/Kids entries that lead through another reference not listed:)/
    ),
    severity: 'warning',
    title: 'Page behind another reference',
  },
  {
    explanation:
      'A /Kids entry should lead to a page or to another page tree node, which are both dictionaries. PDFium gives any other entry a page number too, even when its object is missing or null, but has no page to load for it. The same goes for a /Type /Pages stream without /Kids. Pages leaves the entry out, so later pages have lower numbers there than in PDFium. The page preview and page text search need PDFium to load every page it counts, so neither works when it counts such an entry. An entry past the last page it counts does no harm. The evidence says "may not" when PDFium may read other copies of these objects, read them another way, or stop before this entry.',
    matches: matching(
      /^(?:Object \d+ \d+ \S+: .+, so PDFium (?:can't|may not) load (?:a page here|page \S+, which it counts here)|\/Kids entries without a page not listed:)/
    ),
    severity: 'warning',
    title: '/Kids entry without a page',
  },
  {
    explanation:
      'A page should be a dictionary, but this /Kids entry leads to a stream. PDFium takes the dictionary at the start of the stream for the page and loads it. The page preview and page text search go by the object number of each page, and PDFium gives none for a page in a stream, so neither works when it counts such an entry. One past the last page it counts does no harm. Pages lists the stream only when it is a /Type /Page object. The evidence says "may not" when PDFium may read other copies of these objects, read them another way, or stop before this entry.',
    matches: matching(/^(?:Object \d+ \d+ \S+: \d+ \d+ is a stream without \/Kids|\/Kids entries that lead to a stream not listed:)/),
    severity: 'warning',
    title: 'Page written as a stream',
  },
  {
    explanation:
      "The root of the page tree should be a /Pages dictionary that lists the pages in its /Kids array. PDFium counts a root without /Kids as page 1. It can't load a /Type /Pages root. It does load any other stream, but gives the page no object number, which the page preview and page text search need. Neither works in either case. Pages lists the root only when it is a /Type /Page stream.",
    matches: matching(/^Object \d+ \d+: the page tree root (?:has no|is a stream without) \/Kids/),
    severity: 'warning',
    title: 'Page tree root without /Kids',
  },
  {
    explanation:
      "A /Pages node lists its pages in its /Kids array, which can be written in the node or be an object it refers to. PDFium and the inspector follow one reference to it. This node's /Kids doesn't give an array that way, so Pages lists nothing from it, and PDFium may not load it either. If this is the root of the page tree, that leaves no pages, except when the root is a /Type /Page object. Then Pages lists the root itself, and PDFium loads it as page 1 when its /Count is above 0.",
    matches: matching(
      /^(?:Object \d+ \d+(?: \S+)?: \/Kids (?:leads to another reference|isn't an array)|\/Pages nodes without a readable \/Kids array not listed:)/
    ),
    severity: 'warning',
    title: '/Kids is not an array',
  },
  {
    explanation:
      'Only /Pages nodes should have /Kids. PDFium reads any dictionary with /Kids in the page tree as a /Pages node, whatever its /Type says, and the inspector does the same. Pages lists the pages under this object, if there are any, but not the object itself, and Actions leaves out its actions. Another reader may show it as a page.',
    matches: matching(
      /^(?:Object \d+ \d+(?: \S+)?: this \/Type \/Page object has \/Kids|\/Type \/Page objects read as \/Pages nodes not listed:)/
    ),
    severity: 'warning',
    title: 'Page object with /Kids',
  },
  {
    explanation: `/Count should give the number of pages under a page tree node. PDFium uses the root's /Count when it is above 0 and below ${PDFIUM_PAGE_LIMIT.toLocaleString('en-US')}, and otherwise adds up the counts below the root. When the number it ends up with is too high, PDFium can't load the pages that don't exist, so the page preview and page text search, which need every page to load, don't work. When that number is too low, PDFium leaves out the last pages. Pages still lists ordinary page objects past that point, but leaves out any others. The evidence mentions PDFium only when the wrong number changes which pages it loads. It says "may" when PDFium may read these objects another way, read other copies of them, or run out of stack space in a deep page tree or a loop.`,
    matches: matching(
      /^(?:Object \d+ \d+(?: \S+)?: \/Count is \S+, but (?:the page tree lists|this node has no \/Kids)|Wrong \/Count values not listed:)/
    ),
    severity: 'warning',
    title: "/Count doesn't match the pages",
  },
  {
    explanation: `PDFium opens at most ${(PDFIUM_PAGE_LIMIT - 1).toLocaleString('en-US')} pages. It ignores a root /Count of ${PDFIUM_PAGE_LIMIT.toLocaleString('en-US')} or more and counts the pages itself. When its own count reaches that number too, it rebuilds the cross-references by scanning the file and counts again. If the count is still too high, it opens the file without any pages, so the page preview and page text search have nothing to show. Another reader may show the pages.`,
    matches: matching(
      /^(?:Object \d+ \d+: (?:\/Count is \S+, which PDFium ignores because it is too high\. )?PDFium's own count of the pages |PDFium rebuild: PDFium still counts too many pages )/
    ),
    severity: 'warning',
    title: 'Too many pages for PDFium',
  },
  {
    explanation: `PDFium decides how many pages a file has before it looks for them. It uses the root's /Count when it is above 0 and below ${PDFIUM_PAGE_LIMIT.toLocaleString('en-US')}. Otherwise it adds up the counts below the root and counts pages by their /Type, but it then finds pages by their /Kids. The two can differ, for example at a /Pages node without /Kids, a /Type /Page object with /Kids or a loop. PDFium stops once it has as many pages as it counted. Pages still lists ordinary page objects past that point, but leaves out any others. If PDFium counts more pages than it finds, the page preview and page text search don't work.`,
    matches: matching(/^Object \d+ \d+: PDFium (?:takes|may take) this page tree to have /),
    severity: 'warning',
    title: 'PDFium counts the pages differently',
  },
  {
    explanation: 'The page list may be incomplete. Inspect the page-tree objects to investigate.',
    matches: (evidence) => {
      return evidence.startsWith('Page tree:');
    },
    severity: 'warning',
    title: 'Page tree could not be read',
  },
  {
    explanation:
      "The stream's encrypted data doesn't end on a 16-byte AES block, or has nothing after its initialisation vector. The inspector decrypts the whole blocks and leaves out the bytes after them. If the whole blocks end in valid padding, those bytes are usually extra data, such as an end-of-line that /Length counts. If not, the stream was probably cut off, so its end is missing, and a compressed stream decodes only as far as its data goes. A stream that was never encrypted gives the same warning. The evidence says which applies.",
    matches: matching(/^Encrypted stream data truncated:/),
    severity: 'warning',
    title: 'Encrypted stream data truncated',
  },
  {
    explanation:
      "The stream's encrypted data fills its 16-byte AES blocks, but the last one doesn't end in valid padding. The data may have been cut off at the end of a block, damaged or never encrypted. The inspector keeps all the decrypted blocks, so the end of the stream may be wrong or missing, and a compressed stream may decode only in part. If bytes were added or lost earlier in the data, everything after that point is wrong too, including any objects packed there. PDFium may leave out up to the whole last block.",
    matches: matching(/^Encrypted stream padding invalid:/),
    severity: 'warning',
    title: 'Encrypted stream padding invalid',
  },
  {
    explanation:
      "The stream's encrypted or compressed data is cut off or damaged. The inspector shows what it could decode, so the end may be missing and some of the rest may be wrong.",
    matches: matching(/^The stream's (?:encrypted|Flate) data (?:ends before|is )/),
    severity: 'warning',
    title: 'Stream decoded only in part',
  },
  {
    explanation:
      'A stream object has the word "stream" between its dictionary and its data. Here that word is damaged, missing or not straight after the dictionary, so the inspector reads the object as a plain dictionary. PDFium may do the same, and the page can then lack the text, image or font the data holds. The original bytes still show the data.',
    matches: matching(/^Damaged stream keyword: /),
    severity: 'warning',
    title: 'Damaged stream keyword',
  },
  {
    explanation:
      "The decoded data of a cross-reference stream ends partway through its last predictor row. The inspector decodes the whole rows and leaves out the bytes after them. They may be extra bytes that no entry needs. If the stream was cut off, entries for some objects are missing. When its entries run into the cut-off row, the inspector can't use the stream.",
    matches: matching(/^Cut-off row in (?:this|the) cross-reference stream/),
    severity: 'warning',
    title: 'Cross-reference stream ends partway through a row',
  },
  {
    explanation:
      "This object stream's encrypted or compressed data is cut off or damaged, and what decodes from it ends partway through a predictor row. The inspector decodes the whole rows and leaves out the bytes after them. The last objects packed in the stream may be missing or shorter than they should be, and others may be wrong. The ones that could be read have their own warnings.",
    matches: matching(/^Cut-off row in this object stream, whose /),
    severity: 'warning',
    title: 'Object stream cut off or damaged',
  },
  {
    explanation:
      'The decoded data of an object stream ends partway through its last predictor row. The inspector decodes the whole rows and leaves out the bytes after them. They may be extra bytes that no object needs. If the stream was cut off, the last objects packed in it may be missing or shorter than they should be. When its index runs into the cut-off row, none of its objects can be read.',
    matches: matching(/^Cut-off row in (?:this|the) object stream/),
    severity: 'warning',
    title: 'Object stream ends partway through a row',
  },
  {
    explanation:
      'More cross-reference or object streams have decoded data that ends partway through a predictor row. The inspector leaves out the bytes of that row, so entries or objects at the end of those streams may be missing.',
    matches: matching(/^Cut-off rows not listed:/),
    severity: 'warning',
    title: 'More streams end partway through a row',
  },
  {
    explanation:
      "The PDF specification lets a /Crypt filter leave a stream unencrypted, and the inspector reads the objects packed in this one. PDFium ignores that filter in an encrypted file, and doesn't decode a stream that lists it before another filter. If the catalogue or a page is packed here, PDFium may show another copy of it or not open the file.",
    matches: matching(/^PDFium can't read this object stream because of its \/Crypt filter/),
    severity: 'warning',
    title: "PDFium can't read this object stream",
  },
  {
    explanation:
      "This object is at the end of what the inspector could read from an object stream whose encrypted or compressed data is cut off or damaged. The data there is the most likely to be wrong, so this object's value may be wrong or shorter than it should be.",
    matches: matching(/^Packed object may be cut off or damaged:/),
    severity: 'warning',
    title: 'Packed object may be cut off or damaged',
  },
  {
    explanation:
      "This object is in an object stream whose encrypted or compressed data is cut off or damaged. The damage is usually at the end, after this object. But changed bytes spoil the data around them, and if bytes were added or lost, everything after that point is wrong. Nothing shows where that is, so this object's value may be wrong.",
    matches: (evidence) => {
      return evidence.startsWith(PACKED_DAMAGE);
    },
    severity: 'warning',
    title: 'Packed object may be damaged',
  },
  {
    explanation:
      "More objects are in object streams whose encrypted or compressed data is cut off or damaged, so their values may be wrong too. Issues doesn't list them one by one, but each object shows its own warning.",
    matches: matching(/^More packed objects may be damaged:/),
    severity: 'warning',
    title: 'More packed objects may be damaged',
  },
  {
    explanation:
      "The encrypted data of a string in this object doesn't end on a 16-byte AES block, or has nothing after its initialisation vector. The inspector decrypts the whole blocks and leaves out the bytes after them, so a string with no whole block is empty. The evidence gives how many strings this affects.",
    matches: matching(/^Encrypted string data truncated:/),
    severity: 'warning',
    title: 'Encrypted string data truncated',
  },
  {
    explanation:
      "The encrypted data of a string in this object fills its 16-byte AES blocks, but the last one doesn't end in valid padding. The data may have been cut off at the end of a block, damaged or never encrypted. The inspector shows all the decrypted blocks, so the end of the string may be wrong or missing. PDFium may show less of it. The evidence gives how many strings this affects.",
    matches: matching(/^Encrypted string padding invalid:/),
    severity: 'warning',
    title: 'Encrypted string padding invalid',
  },
  {
    explanation: 'The parser could not read this object. Content or relationships depending on it may be missing.',
    matches: matching(/could not be resolved|container is unavailable/),
    severity: 'warning',
    title: 'Object unavailable',
  },
];

const PARSER_WARNING: Omit<DiagnosticRule, 'matches'> = {
  explanation: 'The parser reported a concern. Inspect the evidence before drawing conclusions about the file.',
  severity: 'warning',
  title: 'Parser warning',
};

/** Classify only known diagnostics. Unrecognised parser messages remain warnings. */
export const diagnosticIssue = function diagnosticIssue(evidence: string, objectId?: string): PdfIssue {
  const { explanation, severity, title } =
    DIAGNOSTIC_RULES.find((rule) => {
      return rule.matches(evidence);
    }) ?? PARSER_WARNING;

  return {
    evidence,
    explanation,
    id: JSON.stringify([objectId ?? null, evidence]),
    objectId,
    severity,
    title,
  };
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

  const addIssue = (evidence: string, objectId?: string, longText?: number) => {
    const texts = listed.get(objectId) ?? new Set();
    const key = keyOf(evidence, longText);

    if (texts.has(key)) {
      return;
    }

    // The id leaves the evidence out, as every issue has its own copy of it.
    issues.push({ ...classify(evidence, longText), id: JSON.stringify([objectId ?? null, texts.size]), objectId });
    listed.set(objectId, texts.add(key));
  };

  for (const evidence of document.warnings) {
    const id = /^Object (\d+ \d+)(?::| )/.exec(evidence)?.[1];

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

        return count ? [`${count} ${label}${count === 1 ? '' : 's'}`] : [];
      })
      .join(' · ') || 'No issues detected by these checks.'
  );
};

export type IssueSeverity = 'error' | 'warning' | 'limitation' | 'info';
export interface PdfIssue {
  id: string;
  severity: IssueSeverity;
  title: string;
  explanation: string;
  evidence: string;
  objectId?: string;
}
export const issueOrder: IssueSeverity[] = ['error', 'warning', 'limitation', 'info'];
export const issueLabels: Record<IssueSeverity, string> = {
  error: 'Errors',
  info: 'Information',
  limitation: 'Inspection limitations',
  warning: 'Warnings',
};
