/**
 * Expose a pinned engine's existing low-level parser as a generated adapter.
 * Never edits node_modules. Fail closed on dependency changes. See docs/PARSER.md.
 */
import { createHash } from 'node:crypto';
import { readFile, mkdir, writeFile, copyFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
const require = createRequire(import.meta.url);
const sourceFile = require.resolve('@libpdf/core');
const sourceDir = dirname(sourceFile);
const pkg = JSON.parse(await readFile(join(sourceDir, '../package.json'), 'utf8'));

if (pkg.version !== '0.5.4') { throw new Error('Inspection adapter requires @libpdf/core exactly 0.5.4. Review parser instrumentation before upgrading.'); }

const source = await readFile(sourceFile, 'utf8');
const expected = '5698ba020e55b021be8662294af64db78aca2b0ddbf5a237311ccc79d634aef4';
const digest = createHash('sha256').update(source).digest('hex');

if (digest !== expected) { throw new Error('Pinned parser bundle changed; review instrumentation.'); }

if (!source.includes('function applyPredictor(data, params) {')) { throw new Error('Missing pinned parser symbol: applyPredictor'); }

if (!source.includes('authenticateWithString(password) {\n\t\treturn this.authenticate(new TextEncoder().encode(password));')) { throw new Error('Missing pinned parser symbol: authenticateWithString'); }

for (const name of ['Scanner', 'DocumentParser', 'IndirectObjectParser', 'ObjectStreamParser', 'ObjectParser', 'TokenReader', 'XRefParser', 'FlateFilter', 'FilterPipeline']) {
  if (!source.includes(`var ${name} = class`)) { throw new Error(`Missing pinned parser symbol: ${name}`); }
}

const out = new URL('../src/generated/', import.meta.url);

await mkdir(out, { recursive: true });
await copyFile(join(sourceDir, 'rolldown-runtime-D7D4PA-g.mjs'), new URL('rolldown-runtime-D7D4PA-g.mjs', out));
await copyFile(join(sourceDir, '../LICENSE.md'), new URL('LIBPDF-LICENSE.md', out));
const adapter = String.raw`
// Application inspection adapter: low-level engine exports and provenance capture.
// Override only Flate decompression to enforce a bounded output allocation.
const INSPECTION_MAX_DECODED = 32 * 1024 * 1024;
/** How much a stream may inflate to now. inspectionDecodeWithin lowers it for one read. */
let inspectionInflateLimit = INSPECTION_MAX_DECODED;
/** A RangeError, as those aren't kept as the stream's failure: it may decode with a higher limit. */
class InspectionInflateLimit extends RangeError {}
/**
 * The limits of the check in progress, if there is one: the time to stop at, and the most data for a step that can't stop partway. A
 * small stream can take far longer than its size suggests: Flate data can hold blocks that take time and give no data, and a second
 * Flate filter can pack megabytes of them into a few KiB.
 */
let inspectionCheckLimits;
/** How much Flate data a check inflates before it looks at the time. */
const INSPECTION_CHECK_SLICE = 64 * 1024;
/** Stops a check that is out of time, or before a step that could take too long on this much data. */
function inspectionCheckStep(bytes = 0) {
  if (inspectionCheckLimits && (bytes > inspectionCheckLimits.stepBytes || performance.now() >= inspectionCheckLimits.until)) {
    throw new InspectionInflateLimit('Checking this stream takes too long');
  }
}
/** The error of a read that isn't for view, for a stream that one for view can decode. */
class InspectionViewOnly extends Error {}
/** The one for Flate data that is cut off or damaged after some of it inflated. */
class InspectionFlateFault extends InspectionViewOnly {
  constructor(message, reason) {
    super(message);
    /** What pako found wrong, or undefined when the data only ends before its end marker. */
    this.reason = reason;
  }
}
/**
 * Whether the read in progress is for what the inspector shows: a stream's decoded bytes, or an object packed in one.
 * - It keeps what inflates before Flate data is cut off or damaged, as PDFium does, and what shows the data says it's incomplete.
 * - It reads a stream that its own /Identity crypt filter leaves unencrypted in an encrypted file, which PDFium decrypts, and one
 *   with a /Crypt filter before others, which PDFium doesn't decode.
 * Other reads fail on both. They find cross-references and lengths, rebuild a damaged file or work out what PDFium reads, where
 * partial data could replace whole earlier copies.
 */
let inspectionViewRead = false;
/**
 * Whether the read in progress looks for lengths in an object stream whose objects are read for view later. When Flate data is cut off
 * or damaged it still fails, but first it finds out how much the read for view will give. If the document's limit on decoded data has
 * no room for that, the stream isn't inflated again.
 */
let inspectionLengthRead = false;
/** What went wrong with the Flate data of the decode in progress. In a filter chain, the first filter with a fault sets it. */
let inspectionFlateFault;
/** How much data has inflated so far, also in decodes that failed. */
let inspectionInflatedBytes = 0;
/** How much stored data decodes have read so far, also those that failed. */
let inspectionStoredBytes = 0;
FlateFilter.prototype.inflate = function(data) {
  const chunks = [];
  let size = 0;
  const inf = new pako.Inflate({ chunkSize: 65536 });
  inf.onData = (chunk) => {
    size += chunk.length;
    inspectionInflatedBytes += chunk.length;
    if (size > INSPECTION_MAX_DECODED) throw new Error('Decoded stream exceeds the 32 MiB inspection limit');
    if (size > inspectionInflateLimit) throw new InspectionInflateLimit('Decoded stream exceeds the limit of this read');
    chunks.push(chunk);
  };
  const slice = inspectionCheckLimits ? INSPECTION_CHECK_SLICE : data.length;
  let at = 0;
  do {
    inspectionCheckStep();
    const end = at + slice;
    inf.push(data.subarray(at, end), end >= data.length);
    at = end;
  } while (at < data.length && !inf.ended);
  // At the end of a gzip member, pako goes on to the next only when it has more of this slice, and a zero byte is padding.
  if (at < data.length && !inf.err && !inf.strm.avail_in && data[0] === 0x1f && data[1] === 0x8b && data[at] !== 0) {
    throw new InspectionInflateLimit('Checking this stream stops where a gzip member ends with a slice');
  }
  if (inf.err) {
    const message = inf.msg || 'Flate decoding failed';
    // pako hands over full chunks only, so what it inflated last before damaged data is still in its buffer.
    const last = inf.msg ? inf.strm.output.slice(0, inf.strm.next_out) : new Uint8Array(0);
    if (!size && !last.length) throw new Error(message);
    const fault = new InspectionFlateFault(message, inf.msg || undefined);
    if (!inspectionViewRead && !inspectionLengthRead) throw fault;
    if (last.length) inf.onData(last);
    inspectionFlateFault ??= fault;
  }
  const output = new Uint8Array(size);
  let cursor = 0;
  for (const chunk of chunks) { output.set(chunk, cursor); cursor += chunk.length; }
  return output;
};
/** V8 hashes longer text by its length alone, so a lookup compares it with all other text of its length. A copy of MAX_HASHED_TEXT. */
const INSPECTION_MAX_HASHED_TEXT = 16383;
/** The pieces of the long names in use by their text, each with its number and how many times those names use it. */
const inspectionNamePieces = new Map();
let inspectionNamePieceNumber = 0;
/** The long names in use by the numbers of their pieces, held weakly as the engine holds the others. */
const inspectionLongNames = new Map();
const inspectionLongNameRegistry = new FinalizationRegistry(({ key, pieces }) => {
  if (inspectionLongNames.get(key)?.deref() === undefined) inspectionLongNames.delete(key);
  for (const piece of pieces) if (--piece.uses === 0) inspectionNamePieces.delete(piece.text);
});
/** A long name's pieces. Two names have the same pieces in the same order only when their whole text is the same. */
function inspectionLongNamePieces(name) {
  const pieces = [];
  for (let at = 0; at < name.length; at += INSPECTION_MAX_HASHED_TEXT) {
    const text = name.slice(at, at + INSPECTION_MAX_HASHED_TEXT);
    let piece = inspectionNamePieces.get(text);
    if (!piece) {
      piece = { text, number: inspectionNamePieceNumber++, uses: 0 };
      inspectionNamePieces.set(text, piece);
    }
    pieces.push(piece);
  }
  return pieces;
}
// The engine looks each name up by its text. Newer V8 versions, such as Chrome's, compare a long key with others of its length even
// when the Map doesn't hold them, so a long name is never used as a key.
const inspectionNameOf = PdfName.of;
PdfName.of = function(name) {
  if (name.length <= INSPECTION_MAX_HASHED_TEXT) return inspectionNameOf(name);
  const pieces = inspectionLongNamePieces(name);
  const key = pieces.map((piece) => piece.number).join(' ');
  const existing = inspectionLongNames.get(key)?.deref();
  if (existing) return existing;
  const instance = new PdfName(name);
  inspectionLongNames.set(key, new WeakRef(instance));
  // A new piece always belongs to a new name, so none is left without a use.
  for (const piece of pieces) piece.uses++;
  inspectionLongNameRegistry.register(instance, { key, pieces });
  return instance;
};
/** A password's Latin-1 bytes, or null when it's all ASCII, which Latin-1 and UTF-8 encode alike, or has a character above U+00FF. */
function inspectionLatin1Password(password) {
  const bytes = new Uint8Array(password.length);
  let ascii = true;
  for (let i = 0; i < password.length; i++) {
    const code = password.charCodeAt(i);
    if (code > 0xff) return null;
    if (code > 0x7f) ascii = false;
    bytes[i] = code;
  }
  return ascii ? null : bytes;
}
// Revisions 2 to 4 key a file on the password in PDFDocEncoding, which matches Latin-1 for accented letters, but the
// engine tries only UTF-8. The UTF-8 bytes go first, so files keyed on them still unlock, then the Latin-1 bytes, which
// PDFium also tries. AES-256 (revisions 5 and 6) uses UTF-8 only.
const inspectionAuthenticateWithString = StandardSecurityHandler.prototype.authenticateWithString;
StandardSecurityHandler.prototype.authenticateWithString = function(password) {
  const result = inspectionAuthenticateWithString.call(this, password);
  if (result.authenticated || this.encryptDict.revision >= 5) return result;
  const latin1 = inspectionLatin1Password(password);
  return latin1 ? this.authenticate(latin1) : result;
};
// Bound all decoded engine streams, including structural xref/object streams.
const inspectionDecodeOriginal = PdfStream.prototype.getDecodedData;
let inspectionDecodedCache = new WeakMap();
let inspectionDecodedBytes = 0;
const INSPECTION_MAX_DECODED_TOTAL = 128 * 1024 * 1024;
/** The decoded data of each stream that only a read for view decodes, with the error for other reads. */
let inspectionViewData = new WeakMap();
/** Where the document parser found each uncompressed object, by "number generation", and its raw stream bytes. */
const inspectionObjectLocations = new Map();
function inspectionResetDecodedCache() {
  inspectionDecodedCache = new WeakMap();
  inspectionViewData = new WeakMap();
  inspectionDecodeFailures = new WeakMap();
  inspectionShortRows = new WeakMap();
  inspectionShortRowData = new WeakMap();
  inspectionStructureShortRows.clear();
  inspectionSampleErrors = new WeakMap();
  inspectionDecodedBytes = 0;
  inspectionSkippedBytes = 0;
}
/**
 * The object stream each copy was made from, for copies that only have other strings in their dictionary. While a file is parsed,
 * whichever is decoded first gives the others the result, so the same data isn't decoded or counted again.
 */
let inspectionOriginals = new WeakMap();
function inspectionShareDecoded(from, to) {
  for (const known of [inspectionDecodedCache, inspectionViewData, inspectionDecodeFailures, inspectionShortRows, inspectionSampleErrors]) {
    if (known.has(from)) known.set(to, known.get(from));
  }
}
/** The locations belong to one document's indexing: clear them before parsing it and once its records are built. */
function inspectionClearObjectLocations() {
  inspectionObjectLocations.clear();
  // A stream that's only checked later must leave no decoded data behind, also not with the stream it's a copy of.
  inspectionOriginals = new WeakMap();
}
function inspectionObjectLocation(objectNumber, generation) {
  return inspectionObjectLocations.get(objectNumber + ' ' + generation);
}
/**
 * What went wrong with the AES data decrypted last. An RC4 or AES-128 key depends on the object's number and generation, and
 * with the wrong key the padding is invalid too. So blocks that don't end in valid padding are kept, as PDFium keeps them, only
 * when the key must be right. Otherwise they fail to decrypt, which can tell which of two generations is wrong.
 * - dropped: bytes left out because they don't fill a 16-byte block, or are too few for the initialisation vector;
 * - bare: whether there is an initialisation vector and nothing after it;
 * - invalid: whether the whole blocks don't end in valid padding.
 */
let inspectionAesFaults = inspectionNoAesFaults();
function inspectionNoAesFaults() {
  return { bare: false, dropped: 0, invalid: false };
}
let inspectionKeepBlocks = false;
function inspectionDecryptBlocks(key, iv, ciphertext) {
  if (!inspectionKeepBlocks) return cbc(key, iv).decrypt(ciphertext);
  const blocks = cbc(key, iv, { disablePadding: true }).decrypt(ciphertext);
  const padding = blocks[blocks.length - 1];
  inspectionAesFaults.invalid = padding < 1 || padding > 16 || blocks.subarray(-padding).some((byte) => byte !== padding);
  return inspectionAesFaults.invalid ? blocks : blocks.subarray(0, -padding);
}
/** Decrypts the data of a stream or string, and sets inspectionAesFaults. ownNumber is as for inspectionOwnNumber. */
function inspectionDecryptData(algorithm, data, ownNumber, decrypt) {
  inspectionAesFaults = inspectionNoAesFaults();
  if (!data.length) return data;
  if (algorithm.startsWith('AES') && data.length <= 16) {
    // No ciphertext comes after the initialisation vector, so it's empty whatever the key.
    if (data.length === 16) inspectionAesFaults.bare = true;
    else inspectionAesFaults.dropped = data.length;
    return new Uint8Array(0);
  }
  // AES-256 uses the file's key for every object.
  inspectionKeepBlocks = ownNumber || algorithm === 'AES-256';
  try {
    return decrypt();
  } finally {
    inspectionKeepBlocks = false;
  }
}
/**
 * What went wrong with the AES data of each decrypted stream, for the streams where something did. lost is whether data may be
 * missing or wrong, and not only followed by extra bytes: the blocks have no valid padding, or there is no whole block. An
 * initialisation vector on its own, or with only an end-of-line after it, is vectorOnly instead, as some writers store an empty
 * stream that way.
 */
const inspectionFaultyStreams = new WeakMap();
/** Whether AES data has no whole block because it's cut off, and not because the stream is empty. */
function inspectionCutBeforeBlock(data) {
  if (data.length >= 32) return false;
  const lineEnd = data.length === 17 ? data[16] === 10 || data[16] === 13 : data.length === 18 && data[16] === 13 && data[17] === 10;
  return !lineEnd;
}
/** The streams whose /Crypt parameters are being resolved. Resolving one's can decrypt an object stream with its own. */
const inspectionResolvingCrypt = new Set();
/** How many object streams deep that goes, so a long chain of them doesn't overflow the stack. */
const INSPECTION_MAX_CRYPT_DEPTH = 8;
/**
 * The name of a stream's own crypt filter, or undefined without a /Crypt filter. It's /Identity when the parameters don't give one,
 * and empty, which isn't supported, when that isn't certain: a stream taken for an unencrypted one by mistake would show ciphertext
 * as its data. So a reference has to lead to a value that reads without errors, and only one filter can be /Crypt. Crypt filters came
 * with /V 4, so older files encrypt every stream alike.
 */
function inspectionCryptFilter(stream, securityHandler, resolve) {
  if (securityHandler.encryptDict.version < 4) return undefined;
  const names = inspectionFilterNames(stream);
  const at = names.indexOf('Crypt');
  if (at < 0) return undefined;
  // The name of an indirect filter is undefined, and it may be another /Crypt.
  if (names.includes('Crypt', at + 1) || names.includes(undefined)) return '';
  const direct = (value) => {
    if (value?.type !== 'ref') return value;
    if (inspectionResolvingCrypt.has(stream) || inspectionResolvingCrypt.size >= INSPECTION_MAX_CRYPT_DEPTH) throw new Error('The crypt filter parameters are nested too deeply');
    // The resolved object may be decrypted on the way, which sets these for itself.
    const ownNumber = inspectionOwnNumber;
    const stringFaults = inspectionStringFaults;
    inspectionResolvingCrypt.add(stream);
    try {
      return resolve(value);
    } finally {
      inspectionResolvingCrypt.delete(stream);
      inspectionOwnNumber = ownNumber;
      inspectionStringFaults = stringFaults;
    }
  };
  const absent = (value) => !value || value.type === 'null';
  try {
    const entry = direct(stream.get('DecodeParms'));
    // An array too short to have an item for the filter doesn't say which filters its items are for.
    if (entry?.type === 'array' && entry.length <= at) return '';
    const parms = entry?.type === 'array' ? direct(entry.at(at)) : entry;
    if (absent(parms)) return 'Identity';
    const name = parms.type === 'dict' ? direct(parms.get('Name')) : parms;
    return absent(name) ? 'Identity' : parms.type === 'dict' && name.type === 'name' ? name.value : '';
  } catch {
    return '';
  }
}
/** Streams their own /Identity crypt filter leaves unencrypted, where the file's stream filter would decrypt them, as PDFium does. */
const inspectionStoredStreams = new WeakSet();
/** Streams with a crypt filter other than /Identity and the file's own stream filter, or an uncertain one, which can't be decrypted. */
const inspectionOtherCrypt = new WeakSet();
/** Whether a stream's /Crypt filter isn't supported. */
function inspectionOtherCryptFilter(stream) {
  return inspectionOtherCrypt.has(stream);
}
/** Keeps a stream the file leaves unencrypted, such as metadata. A crypt filter that says it's encrypted after all isn't supported. */
function inspectionKeepStream(securityHandler, stream, resolve) {
  if (![undefined, 'Identity'].includes(inspectionCryptFilter(stream, securityHandler, resolve))) inspectionOtherCrypt.add(stream);
  return stream;
}
function inspectionDecryptStream(securityHandler, obj, objNum, genNum, ownNumber, resolve) {
  const { algorithm } = securityHandler.handlers.streamHandler;
  const crypt = inspectionCryptFilter(obj, securityHandler, resolve);
  if (crypt === 'Identity') {
    const stored = new PdfStream(obj, obj.data);
    if (algorithm !== 'NONE') inspectionStoredStreams.add(stored).add(obj);
    return stored;
  }
  const data = inspectionDecryptData(algorithm, obj.data, ownNumber, () => securityHandler.decryptStream(obj.data, objNum, genNum));
  const stream = new PdfStream(obj, data);
  // Decrypting gives the stream itself back when nothing in it changes.
  if (crypt !== undefined && crypt !== securityHandler.encryptDict.streamFilter) inspectionOtherCrypt.add(stream).add(obj);
  const faults = inspectionAesFaults;
  if (faults.bare || faults.dropped || faults.invalid) {
    const lost = !faults.bare && (faults.invalid || inspectionCutBeforeBlock(obj.data));
    inspectionFaultyStreams.set(stream, { ...faults, lost, vectorOnly: !lost && obj.data.length < 32 });
  }
  return stream;
}
/** What went wrong with a decrypted stream's own AES data, or undefined. */
function inspectionStreamCiphertextFaults(stream) {
  return inspectionFaultyStreams.get(stream);
}
/**
 * What went wrong with the AES strings in the object being decrypted, then in each decrypted object, by that object:
 * - strings: strings that end in a partial block, and bytes: how many bytes of them were left out;
 * - empty: those of them that are empty once decrypted;
 * - cut: those of them whose whole blocks don't end in valid padding;
 * - bare: strings with an initialisation vector and nothing after it, which are empty too;
 * - unpadded: strings that fill their blocks but don't end in valid padding.
 */
let inspectionStringFaults = inspectionNoStringFaults();
const inspectionFaultyStrings = new WeakMap();
function inspectionNoStringFaults() {
  return { bare: 0, bytes: 0, cut: 0, empty: 0, strings: 0, unpadded: 0 };
}
/** Whether the object being decrypted is read by the number and generation in its own header, so its key must be right. */
let inspectionOwnNumber = false;
function inspectionDecryptString(securityHandler, data, objNum, genNum) {
  const { algorithm } = securityHandler.handlers.stringHandler;
  const bytes = inspectionDecryptData(algorithm, data, inspectionOwnNumber, () => securityHandler.decryptString(data, objNum, genNum));
  const { bare, dropped, invalid } = inspectionAesFaults;
  if (dropped) {
    inspectionStringFaults.strings++;
    inspectionStringFaults.bytes += dropped;
    if (!bytes.length) inspectionStringFaults.empty++;
    if (invalid) inspectionStringFaults.cut++;
  } else if (bare) inspectionStringFaults.bare++;
  else if (invalid) inspectionStringFaults.unpadded++;
  return bytes;
}
/** What went wrong with a decrypted object's AES strings, or undefined. */
function inspectionStringCiphertextFaults(object) {
  return inspectionFaultyStrings.get(object);
}
/**
 * Whether a dictionary is a signature, whose /Contents is stored unencrypted. /Type is optional in one, so without it a dictionary
 * with a /ByteRange counts, unless it has the /Subtype every annotation needs and no signature has. A signature field (/FT /Sig)
 * isn't one: its /Contents is an annotation's text.
 */
function inspectionIsSignature(dict) {
  const type = dict.get('Type');
  return type instanceof PdfName ? type.value === 'Sig' || type.value === 'DocTimeStamp' : dict.has('ByteRange') && !dict.has('Subtype');
}
/**
 * Each failed decode, with its error, so a later request for the same stream throws that error again instead of decoding it.
 * A failure at the document total also keeps that total: the rebuild scan lowers the total when it finishes, and a stream
 * that failed above the lower total is decoded again. Where Flate data is cut off or damaged, forView holds what a read for view
 * of the stream comes to, when that's known: how much data it gives, or its error.
 */
let inspectionDecodeFailures = new WeakMap();
/** /Kids entries one page tree walk reads. Each object is normally listed once, so only a crafted file reaches this. */
const INSPECTION_MAX_PAGE_TREE_ENTRIES = 1000000;
/** /Kids entries the walk reads again, in /Pages nodes or shared /Kids arrays it has read before. */
const INSPECTION_MAX_REPEATED_PAGE_TREE_ENTRIES = 100000;
/** PDFium's kMaxPageLevel: it stops reading the page tree at a /Pages node with /Kids this many levels below the root. */
const INSPECTION_PDFIUM_MAX_PAGE_LEVEL = 1024;
/**
 * How deep PDFium can go in the page tree in every browser. It reads the tree by recursion, and its WebAssembly build runs out of stack
 * before kMaxPageLevel: at about 390 levels in WebKit, and at about 880 in Chromium and Firefox. It then can't open the file. This is
 * about half the lowest of those, as the stack left can differ between versions and devices.
 */
const INSPECTION_PDFIUM_SAFE_PAGE_LEVELS = 200;
/** PDFium's page limit. It ignores a /Count that reaches it. */
const INSPECTION_PDFIUM_PAGE_LIMIT = 0xfffff;
/**
 * Pages written directly in /Kids arrays that the walk lists. Every one needs a text of its own, and a small file can hold a million.
 * As many as the objects a file can have. Entries read again have a limit already, so they don't count here, and can't use up the room
 * for a page the walk hasn't listed yet.
 */
const INSPECTION_MAX_DIRECT_PAGES = 100000;
/** Faults of each kind the walk describes. It only counts the rest. */
const INSPECTION_MAX_PAGE_TREE_FAULTS = 100;
/** Levels of nodes written directly in /Kids arrays that a page's place spells out. Thousands of pages can share a deeper path. */
const INSPECTION_MAX_PLACE_LEVELS = 8;
/**
 * The last page tree walk: how many of its pages come before the point where PDFium stops reading the tree (null if it
 * doesn't), whether it left out repeated nodes past their entry limit, and whether it stopped at the limit for all entries.
 * directPages gives the place of each page written directly in a /Kids array, by its index in the list, and directStopped says
 * whether some were left out past their limit. The faults are /Kids entries that lead to their target through another reference,
 * nodes whose /Kids isn't an array, and /Type /Page nodes. rootPage is set for a root listed as a page because its /Kids isn't an
 * array, and its empty says PDFium counts no page there.
 * uncountedPage is a page left out past PDFium's count, if there is one.
 * emptyEntries are /Kids entries that don't lead to a dictionary, or that lead to a /Type /Pages stream without /Kids. page is the
 * number PDFium gives the entry, when it surely gets there, and past says that it surely doesn't. certain is false when it may read the
 * tree another way. streamEntries are the same for entries that lead to any other stream without /Kids, which PDFium loads as a page.
 * rootWithoutKids is a root PDFium takes as page 1, and loads says whether it can load it. pageNodeCounts gives how many pageNodes each
 * object holds.
 * countFaults are nodes whose /Count can't be the number of pages the tree lists under them, which is at least min and at most max.
 * usedCountFaults are the ones PDFium takes its own page count from. pageCount says how that count differs from the pages in the
 * tree: null when it doesn't, or when the walk can't tell. depthPastCount says PDFium has all the pages it counted before the point
 * where it would stop reading the tree.
 */
let inspectionPageWalkReport = inspectionNewPageWalk();
/** Set for a walk that starts again and works out PDFium's page count before it lists anything. */
let inspectionPageWalkCountsFirst = false;
function inspectionNewPageWalk() {
  const faults = () => ({ count: 0, first: [] });
  return { countFaults: faults(), depthPastCount: false, directPages: new Map(), directStopped: false, emptyEntries: faults(), indirectEntries: faults(), kidsEntries: [], kidsVisits: [], pageCount: null, pageNodeCounts: new Map(), pageNodes: faults(), pdfiumPages: null, rootPage: null, rootWithoutKids: null, uncountedPage: null, repeatsStopped: false, sources: null, streamEntries: faults(), stopped: false, unreadKids: faults(), usedCountFaults: faults() };
}
function inspectionPageWalk() {
  return inspectionPageWalkReport;
}
/** Where the objects of the last page tree walk are written, when pageCount, emptyEntries, streamEntries or rootWithoutKids is set. It gives them once, as they keep the whole file in memory. */
function inspectionTakePageTreeSources() {
  const { sources } = inspectionPageWalkReport;
  inspectionPageWalkReport.sources = null;
  return sources?.() ?? [];
}
function inspectionNumber(object) {
  return object?.type === 'number' ? object.value : null;
}
function inspectionPageTreeFault(faults, describe) {
  faults.count++;
  if (faults.first.length < INSPECTION_MAX_PAGE_TREE_FAULTS) faults.first.push(describe());
}
/** Decodes started, for tests that check a failure isn't decoded again. */
let inspectionDecodeAttempts = 0;
function inspectionDecodeAttemptCount() {
  return inspectionDecodeAttempts;
}
const INSPECTION_MAX_FILTERS = 8;
const INSPECTION_DECODE_FILTERS = ['FlateDecode', 'Fl', 'ASCIIHexDecode', 'AHx', 'ASCII85Decode', 'A85', 'Crypt'];
/**
 * Each decoded stream whose data ended partway through a predictor row, with the message to show beside its decoded bytes.
 * The decoded data keeps the whole rows, so the cross-reference and object stream parsers still read every complete entry.
 */
let inspectionShortRows = new WeakMap();
/** The message for the decode in progress. In a filter chain, the first filter with a short row sets it. */
let inspectionShortRow;
function inspectionShortRowMessage(stream) {
  return inspectionShortRows.get(stream);
}
/** The same messages by the buffer of the stream's data and where the data starts in it, which copies of an unencrypted stream share. */
let inspectionShortRowData = new WeakMap();
function inspectionKeepShortRow(stream, message) {
  inspectionShortRows.set(stream, message);
  const { buffer, byteOffset } = stream.data;
  if (!inspectionShortRowData.has(buffer)) inspectionShortRowData.set(buffer, new Map());
  inspectionShortRowData.get(buffer).set(byteOffset, message);
}
/**
 * The message for an object stream, also when only a copy of it was decoded. A /Length that is packed in one is read through a copy,
 * whose parser the engine then uses for the other objects in it too.
 */
function inspectionObjectStreamShortRowMessage(stream) {
  return inspectionShortRowMessage(stream) ?? inspectionShortRowData.get(stream.data.buffer)?.get(stream.data.byteOffset);
}
/**
 * The same messages for the cross-reference streams the parser read and the object streams the recovery scan read, by where each starts
 * in the file. Both are read apart from the file's objects, so the indexed stream has no message until it's decoded itself. One that is
 * rejected after it's decoded, for example because its entries or its index run into the cut-off row, is here too.
 */
const inspectionStructureShortRows = new Map();
function inspectionStructureShortRowList() {
  return inspectionStructureShortRows;
}
const inspectionParseXRefStream = XRefParser.prototype.parseStream;
XRefParser.prototype.parseStream = function() {
  const offset = inspectionObjectStart(this.scanner.bytes, this.scanner.position);
  inspectionShortRow = undefined;
  try {
    return inspectionParseXRefStream.call(this);
  } finally {
    if (inspectionShortRow) {
      const objectNumber = inspectionObjectHeader(this.scanner.bytes, offset)?.number;
      inspectionStructureShortRows.set(offset, { kind: 'cross-reference', message: inspectionShortRow, objectNumber });
    }
  }
};
/**
 * Each stream with a TIFF predictor whose /BitsPerComponent the PDF format doesn't allow, with the error to show instead of its
 * decoded bytes. The decode itself doesn't throw it: the parser reads cross-reference and object streams through the same
 * code, and without their bytes a file that opens could lose its objects or not open at all.
 */
let inspectionSampleErrors = new WeakMap();
/** The error for the decode in progress. In a filter chain, the first TIFF predictor with such a size sets it. */
let inspectionSampleError;
/** The names of a stream's filters. An indirect /Filter isn't followed. */
function inspectionFilterNames(stream) {
  const filters = stream.get('Filter');
  if (!filters) return [];
  return filters.type === 'name' ? [filters.value] : filters.type === 'array' ? filters.toArray().map((filter) => filter.value) : ['unknown'];
}
/** Whether PDFium can't read a stream because of its /Crypt filter: it decrypts one that is stored, and doesn't decode /Crypt before another filter. */
function inspectionCryptUnread(stream) {
  return inspectionStoredStreams.has(stream) || inspectionFilterNames(stream).slice(0, -1).includes('Crypt');
}
/** Runs a read for view. */
function inspectionReadForView(read) {
  inspectionViewRead = true;
  try {
    return read();
  } finally {
    inspectionViewRead = false;
  }
}
/** Runs a read for lengths. */
function inspectionReadForLengths(read) {
  inspectionLengthRead = true;
  try {
    return read();
  } finally {
    inspectionLengthRead = false;
  }
}
/** Whether only a read for view decodes a stream, as far as earlier reads have shown. The limit on decoded data can still refuse it. */
function inspectionNeedsView(stream) {
  return inspectionViewData.has(stream) || inspectionDecodeFailures.get(stream)?.error instanceof InspectionViewOnly;
}
/** What went wrong with the Flate data of a stream that has been read for view, or undefined. */
function inspectionStreamFlateFault(stream) {
  const error = inspectionViewData.get(stream)?.error;
  return error instanceof InspectionFlateFault ? { reason: error.reason } : undefined;
}
/**
 * A stream's decoded bytes for display, search or export. Where its Flate data is cut off or damaged, they are the ones before
 * that, and inspectionStreamFlateFault says so. The parser calls getDecodedData instead.
 */
function inspectionReadDecoded(stream) {
  try {
    return inspectionReadForView(() => stream.getDecodedData());
  } finally {
    const error = inspectionSampleErrors.get(stream);
    // Thrown here it also replaces a later error of the same decode, such as a row length worked out from the size.
    if (error) throw error;
  }
}
/** The error of a stream that the document's limit on decoded data has no room for. */
class InspectionTotalLimit extends Error {}
function inspectionCheckTotal(length) {
  if (inspectionDecodedBytes + length > INSPECTION_MAX_DECODED_TOTAL) throw new InspectionTotalLimit('Document reached the 128 MiB total decoded-data limit');
}
PdfStream.prototype.getDecodedData = function() {
  const original = inspectionOriginals.get(this);
  if (original && !inspectionDecodedCache.has(this)) inspectionShareDecoded(original, this);
  const cached = inspectionDecodedCache.get(this);
  if (cached) return cached;
  const viewed = inspectionViewData.get(this);
  if (viewed) {
    if (inspectionViewRead) return viewed.data;
    throw viewed.error;
  }
  const failure = inspectionDecodeFailures.get(this);
  const retried = inspectionViewRead && failure?.error instanceof InspectionViewOnly;
  if (failure && !retried && (failure.total === undefined || inspectionDecodedBytes >= failure.total)) throw failure.error;
  if (retried && failure.forView) {
    if (failure.forView.error) throw failure.forView.error;
    inspectionCheckTotal(failure.forView.length);
  }
  let length;
  try {
    const filters = this.get('Filter');
    const count = filters?.type === 'array' ? filters.length : 1;
    if (count > INSPECTION_MAX_FILTERS) throw new Error('This stream lists ' + count.toLocaleString('en-US') + ' filters; decoding stops at chains of ' + INSPECTION_MAX_FILTERS + '.');
    const names = inspectionFilterNames(this);
    for (const name of names) {
      if (!INSPECTION_DECODE_FILTERS.includes(name) || (name === 'Crypt' && inspectionOtherCrypt.has(this))) throw new Error('Unsupported inspection stream filter: /' + name);
    }
    const unread = inspectionCryptUnread(this) ? new InspectionViewOnly('Unsupported inspection stream filter: /Crypt') : undefined;
    if (unread && !inspectionViewRead) throw unread;
    inspectionDecodeAttempts++;
    inspectionStoredBytes += this.data.length;
    inspectionShortRow = undefined;
    inspectionFlateFault = undefined;
    const decoded = inspectionDecodeOriginal.call(this);
    if (decoded.length > INSPECTION_MAX_DECODED) throw new Error('Decoded stream exceeds the 32 MiB inspection limit');
    length = decoded.length;
    if (inspectionFlateFault && !inspectionViewRead) throw inspectionFlateFault;
    inspectionCheckTotal(length);
    const viewOnly = inspectionFlateFault ?? unread;
    if (viewOnly) inspectionViewData.set(this, { data: decoded, error: viewOnly });
    else inspectionDecodedCache.set(this, decoded);
    inspectionDecodedBytes += decoded.length;
    if (inspectionShortRow) inspectionKeepShortRow(this, inspectionShortRow);
    else inspectionShortRows.delete(this);
    return decoded;
  } catch (thrown) {
    inspectionShortRow = undefined;
    const fault = inspectionFlateFault;
    // A RangeError can come from memory pressure or the stack, so the same stream may decode later.
    const isLasting = !(thrown instanceof RangeError);
    if (!fault) {
      const total = thrown instanceof InspectionTotalLimit ? inspectionDecodedBytes : undefined;
      if (isLasting) inspectionDecodeFailures.set(this, { error: thrown, total });
      throw thrown;
    }
    // What a later filter or a predictor finds wrong with partial data comes from the fault, as does an error for having no whole row.
    const error = isLasting && length === undefined ? new Error(fault.message) : thrown;
    // Other reads fail on the fault, whichever read finds it. A read for view fails on what comes after it, or on the limit.
    const forView = length !== undefined ? { length } : isLasting && thrown !== fault ? { error } : undefined;
    if (isLasting || !inspectionViewRead) inspectionDecodeFailures.set(this, { error: fault, forView });
    throw inspectionViewRead ? error : fault;
  } finally {
    inspectionFlateFault = undefined;
    if (inspectionSampleError) inspectionSampleErrors.set(this, inspectionSampleError);
    inspectionSampleError = undefined;
    if (original) inspectionShareDecoded(this, original);
  }
};
for (const filter of [ASCIIHexFilter, ASCII85Filter]) {
  const decode = filter.prototype.decode;
  filter.prototype.decode = function(data, params) {
    inspectionCheckStep(data.length);
    return decode.call(this, data, params);
  };
}
// The engine registers filters only under their full names. The PDF format defines the abbreviations for inline images, and
// PDFium accepts them on any stream, so they decode with the same filters.
for (const [abbreviation, name] of [['Fl', 'FlateDecode'], ['AHx', 'ASCIIHexDecode'], ['A85', 'ASCII85Decode']]) {
  FilterPipeline.filters.set(abbreviation, FilterPipeline.getFilter(name));
}
// A /Crypt filter says how a stream is encrypted, which the document parser deals with before decoding.
FilterPipeline.register({ name: 'Crypt', decode: (data) => data });
/**
 * The engine reads only a direct number from /DecodeParms and uses its default for anything else, so a reference or a name
 * would decode with the wrong settings. The inspector doesn't resolve references inside the parameters either: the engine
 * decodes object and cross-reference streams while it parses, before references can be resolved. Null counts as absent, as
 * the PDF format defines.
 */
function inspectionDecodeSetting(params, key) {
  const value = params?.get(key);
  if (value === undefined || value.type === 'null') return undefined;
  if (value.type === 'ref') throw new Error('/DecodeParms /' + key + ' is an indirect reference, which decoding does not follow.');
  if (value.type !== 'number') throw new Error('/DecodeParms /' + key + ' must be a number, not a ' + value.type + '.');
  return value.value;
}
const inspectionFlateDecodeOriginal = FlateFilter.prototype.decode;
FlateFilter.prototype.decode = function(data, params) {
  inspectionDecodeSetting(params, 'Predictor');
  return inspectionFlateDecodeOriginal.call(this, data, params);
};
/**
 * Predictor settings must be positive integers. The engine uses any number it finds: a row of no bytes makes its TIFF predictor
 * loop forever, and settings past the largest exact integer can multiply to an endless row.
 */
const INSPECTION_PREDICTOR_SETTINGS = ['Columns', 'Colors', 'BitsPerComponent'];
/**
 * The decoded data must hold whole predictor rows. The engine leaves the bytes of a short TIFF row as zeros and drops a short
 * PNG row, so on its own a row longer than the data decodes to zeros or to nothing without an error. Here that throws, and a
 * short last row is left out and recorded for the stream's decode. Returns how many bytes of whole rows the data holds.
 * Row sizes follow the engine's own defaults and arithmetic. Other predictor values are left to the engine, which rejects them.
 */
function inspectionPredictorRowBytes(length, params) {
  const predictor = inspectionDecodeSetting(params, 'Predictor') ?? 1;
  const png = predictor >= 10 && predictor <= 15;
  if ((predictor !== 2 && !png) || length === 0) return length;
  const columns = inspectionDecodeSetting(params, 'Columns') ?? 1;
  const colors = inspectionDecodeSetting(params, 'Colors') ?? 1;
  const bpc = inspectionDecodeSetting(params, 'BitsPerComponent') ?? 8;
  const rowSize = Math.floor((columns * colors * bpc + 7) / 8) + (png ? 1 : 0);
  const kind = png ? 'PNG' : 'TIFF';
  if (rowSize > length) {
    const rows = Number.isSafeInteger(rowSize) ? 'rows of ' + rowSize.toLocaleString('en-US') + ' bytes,' : 'rows';
    throw new Error('The ' + kind + ' predictor settings give ' + rows + ' longer than the ' + length.toLocaleString('en-US') + ' decoded bytes.');
  }
  const remainder = length % rowSize;
  if (remainder) {
    inspectionShortRow ??= 'The data ends partway through a ' + kind + ' predictor row: the last row has ' + remainder.toLocaleString('en-US') + ' of its ' + rowSize.toLocaleString('en-US')
      + ' bytes' + (png ? ', including its filter-type byte' : '') + '. '
      + (remainder === 1 ? 'That byte is' : 'Those ' + remainder.toLocaleString('en-US') + ' bytes are') + ' left out of the decoded data.';
  }
  return length - remainder;
}
/** The /BitsPerComponent values the PDF format allows. */
const INSPECTION_SAMPLE_SIZES = [1, 2, 4, 8, 16];
/** The top bit of every sample in a byte, by /BitsPerComponent. */
const INSPECTION_SAMPLE_TOP_BITS = { 1: 0xff, 2: 0xaa, 4: 0x88 };
/** Adds two bytes sample by sample, each sum modulo 2^bpc, so no carry crosses into the next sample. */
function inspectionAddSamples(a, b, top) {
  return (((a & ~top & 0xff) + (b & ~top & 0xff)) ^ ((a ^ b) & top)) & 0xff;
}
/**
 * Decoded bytes for pixels under 8 bits, by the last pixel's worth of bits of the decoded byte before (zero at the start of a
 * row) shifted left 8 and ORed with the predicted byte. Built sample by sample, once for each sample and pixel size.
 */
const inspectionTiffTables = new Map();
function inspectionTiffTable(bpc, pixelBits) {
  const key = bpc + ' ' + pixelBits;
  let table = inspectionTiffTables.get(key);
  if (table) return table;
  table = new Uint8Array(256 << pixelBits);
  const mask = (1 << bpc) - 1;
  const sample = (word, bit) => (word >> (16 - bpc - bit)) & mask;
  for (let index = 0; index < table.length; index++) {
    let word = index;
    for (let bit = 8; bit < 16; bit += bpc) {
      const value = (sample(word, bit) + sample(word, bit - pixelBits)) & mask;
      const shift = 16 - bpc - bit;
      word = (word & ~(mask << shift)) | (value << shift);
    }
    table[index] = word & 0xff;
  }
  inspectionTiffTables.set(key, table);
  return table;
}
/**
 * Decodes TIFF predictor rows of 1, 2 or 4 bits per component. For samples under a byte the engine adds whole bytes, a
 * pixel's worth of bytes back rounded up to at least one. Each sample, packed high bits first, has the sample of the same
 * colour component one pixel before it in the row added modulo 2^bpc. Rows start on a byte boundary, and the padding bits at
 * the end of a row are kept as they are.
 *
 * The work goes a byte at a time, as the engine's other predictors do, to keep a large stream at 1 bit per component fast.
 * A pixel of 8 bits or more lies wholly before the byte that follows it, so its bits add to that byte sample by sample. A
 * smaller pixel can depend on samples in its own byte, so a table gives the decoded byte instead. A row fits in the decoded
 * data, which Flate keeps to 32 MiB, so bit offsets within it stay small enough for bitwise operators.
 */
function inspectionDecodeTiffSubByte(data, params) {
  const columns = inspectionDecodeSetting(params, 'Columns') ?? 1;
  const colors = inspectionDecodeSetting(params, 'Colors') ?? 1;
  const bpc = inspectionDecodeSetting(params, 'BitsPerComponent');
  const pixelBits = colors * bpc;
  const rowBits = columns * pixelBits;
  const rowSize = Math.floor((rowBits + 7) / 8);
  const kept = 0xff >> (rowBits - (rowSize - 1) * 8);
  const top = INSPECTION_SAMPLE_TOP_BITS[bpc];
  const table = pixelBits < 8 ? inspectionTiffTable(bpc, pixelBits) : undefined;
  const output = new Uint8Array(data);
  const before = (start, index) => (index < 0 ? 0 : output[start + index]);
  for (let start = 0; start < output.length; start += rowSize) {
    for (let index = 0; index < rowSize; index++) {
      const predicted = output[start + index];
      let decoded;
      if (table) {
        decoded = table[(index === 0 ? 0 : output[start + index - 1] & ((1 << pixelBits) - 1)) << 8 | predicted];
      } else {
        // The 8 decoded bits one pixel back, with zeros before the row.
        const bit = index * 8 - pixelBits;
        const word = (before(start, bit >> 3) << 8) | before(start, (bit >> 3) + 1);
        decoded = inspectionAddSamples(predicted, (word >> (8 - (bit & 7))) & 0xff, top);
      }
      output[start + index] = index === rowSize - 1 ? (decoded & ~kept) | (predicted & kept) : decoded;
    }
  }
  return output;
}
const inspectionApplyPredictorOriginal = applyPredictor;
applyPredictor = function(data, params) {
  for (const key of INSPECTION_PREDICTOR_SETTINGS) {
    const value = inspectionDecodeSetting(params, key);
    if (value !== undefined && !(Number.isSafeInteger(value) && value >= 1)) {
      throw new Error('Predictor /' + key + ' must be a positive integer, not ' + value + '.');
    }
  }
  inspectionCheckStep(data.length);
  const tiff = inspectionDecodeSetting(params, 'Predictor') === 2;
  const bpc = inspectionDecodeSetting(params, 'BitsPerComponent');
  if (tiff && bpc !== undefined && !INSPECTION_SAMPLE_SIZES.includes(bpc)) {
    inspectionSampleError ??= new Error("The TIFF predictor doesn't support " + bpc + ' bits per component: /BitsPerComponent must be 1, 2, 4, 8 or 16.');
  }
  const whole = inspectionPredictorRowBytes(data.length, params);
  const rows = whole === data.length ? data : data.subarray(0, whole);
  if (tiff && (bpc === 1 || bpc === 2 || bpc === 4)) {
    return inspectionDecodeTiffSubByte(rows, params);
  }
  return inspectionApplyPredictorOriginal(rows, params);
};
/**
 * Each stream's /DecodeParms entries with references resolved, by filter position. The engine reads only a direct dictionary
 * or array of dictionaries, so an indirect one would decode without its predictor settings.
 */
const inspectionResolvedParms = new WeakMap();
/** Streams whose parameters were looked up. Object numbers that share an offset share the stream, which can have as many filters. */
const inspectionParmsRead = new WeakSet();
const inspectionBuildFilterSpecsOriginal = PdfStream.prototype.buildFilterSpecs;
PdfStream.prototype.buildFilterSpecs = function(filterEntry) {
  const specs = inspectionBuildFilterSpecsOriginal.call(this, filterEntry);
  const params = inspectionResolvedParms.get(this);
  return params ? specs.map((spec, i) => ({ ...spec, params: params[i] })) : specs;
};
/**
 * Resolve a stream's indirect /DecodeParms before decoding it. A reference that doesn't lead to a dictionary means no parameters.
 * Only one entry per filter is read, so a large array shared by many streams costs each stream its filter count.
 */
function inspectionResolveDecodeParms(stream, resolve) {
  if (inspectionParmsRead.has(stream)) return;
  inspectionParmsRead.add(stream);
  // The engine may already have parsed objects out of these, so resolving now would make their values depend on object numbering.
  const type = stream.get('Type');
  if (type?.type === 'name' && (type.value === 'ObjStm' || type.value === 'XRef')) return;
  const filters = stream.get('Filter');
  const count = filters?.type === 'name' ? 1 : filters?.type === 'array' ? filters.length : 0;
  const entry = stream.get('DecodeParms');
  if (!count || !entry) return;
  const direct = (value) => {
    if (value?.type !== 'ref') return value;
    try { return resolve(value); } catch { return undefined; }
  };
  const indirect = entry.type === 'ref' || (entry.type === 'array' && Array.from({ length: Math.min(count, entry.length) }, (_, i) => entry.at(i)).some(item => item?.type === 'ref'));
  if (!indirect) return;
  const resolved = direct(entry);
  const list = Array.from({ length: count }, (_, i) => direct(resolved?.type === 'array' ? resolved.at(i) : i === 0 ? resolved : undefined));
  // A stream is a dictionary to the engine, but never a parameter dictionary.
  inspectionResolvedParms.set(stream, list.map(item => item?.type === 'dict' ? item : undefined));
  // Bytes decoded before the parameters were known are wrong. They stay counted, because the engine may still hold them.
  inspectionDecodedCache.delete(stream);
  inspectionViewData.delete(stream);
  inspectionDecodeFailures.delete(stream);
  inspectionShortRows.delete(stream);
  inspectionSampleErrors.delete(stream);
}
/** In-use table and /XRefStm entries that disagree in one section, for the latest parse. */
const inspectionXRefConflicts = [];
/** Sections of the latest cross-reference chain parsed so far, newest first, and the /XRefStm entries the merge used. */
let inspectionXRefSections = 0;
const inspectionStreamEntriesUsed = [];
/** Each section of the latest cross-reference chain, newest first: a table or a stream, its entries and its /XRefStm entries. */
const inspectionSectionEntries = [];
/** Whether a section or /XRefStm stream of the latest chain failed to parse, so the sections above may lack entries PDFium reads. */
let inspectionSectionFailed = false;
/** Whether the engine renumbered a table's rows in the latest chain, so the sections above may number them otherwise than PDFium. */
let inspectionRowsRenumbered = false;
/** Whether a section of the latest chain lists a number twice in a way that leaves open which row PDFium keeps. */
let inspectionRowsRepeated = false;
/**
 * Whether PDFium lets a row replace the entry it has for a number. It ignores a table's free entry with generation 0 and a stream's
 * in-use row with a generation above 65535, and an in-use row doesn't replace an entry with a higher generation.
 */
function inspectionReplaces(current, entry, table) {
  if (entry.type === 'free') return !table || entry.generation !== 0;
  if (!table && entry.generation > 0xffff) return false;
  const generation = (row) => row.type === 'compressed' ? 0 : row.generation & 0xffff;
  return !current || generation(current) <= generation(entry);
}
/**
 * Adds a row to a section's entries, where a table's last row for a number wins and a stream's first. The map also gets what PDFium
 * goes by: last, the highest number it has once it has read the section, and rows, for a number listed twice, the rows that count
 * when it applies each in turn: the one it ends up with, after a table's last free one. end is where the /Index range of a stream's
 * row ends. A packed row whose object stream comes after every number the stream has listed by then is marked as late, as PDFium skips
 * it unless it has a number that high from elsewhere, and a stream's first row as replaced when PDFium ends up with a later one. Which
 * row PDFium keeps is left open when a stream's rows for a number include a free one or such a packed one, or a table's one free for good.
 */
function inspectionAddRow(entries, number, entry, end) {
  const table = end === undefined;
  const earlier = entries.get(number);
  if (table || !earlier) entries.set(number, entry);
  if (!table || entry.type !== 'free' || entry.generation !== 0) entries.last = Math.max(entries.last ?? 0, table ? number : end - 1);
  if (entry.type === 'compressed' && entry.streamObjNum > entries.last) entry.skipped = 'late';
  if (!earlier) return;
  entries.rows ??= new Map();
  const known = entries.rows.get(number);
  const rows = known ?? [];
  const isOpen = (row) => row.skipped === 'late' || (row.type === 'free' && (!table || row.generation === 65535));
  if (isOpen(entry) || isOpen(earlier)) inspectionRowsRepeated = true;
  if (!table && (entry.type === 'free' || earlier.type === 'free')) {
    // The engine's row stands in for the one PDFium keeps.
    if (earlier.skipped === 'replaced') delete earlier.skipped;
    entries.rows.set(number, []);
    entries.freed = (entries.freed ?? new Set()).add(number);
  }
  if (entries.freed?.has(number)) return;
  for (const row of known ? [entry] : [earlier, entry]) {
    if (row.skipped === 'late' || !inspectionReplaces(rows.at(-1), row, table)) continue;
    if (row.type === 'free') rows.length = 0;
    else if (rows.length && rows.at(-1).type !== 'free') rows.pop();
    rows.push(row);
  }
  entries.rows.set(number, rows);
  if (!table && rows.length && rows[0] !== earlier) earlier.skipped = 'replaced';
}
/** The rows of a section's entries that count for a number: the one the engine uses, and those PDFium applies if it lists it twice. */
function inspectionRowsOf(entries, number) {
  const entry = entries?.get(number);
  return entry ? [entry, ...(entries.rows?.get(number) ?? [])] : [];
}
/** Set while an /XRefStm stream the parser rejected is read again as PDFium reads it. */
let inspectionPdfiumXRefStm = false;
/**
 * Whether the cross-reference chain stopped at a section the parser couldn't read, so the last section parsed isn't the
 * oldest. PDFium ends the chain at a /Prev of 0 or less, so one of those doesn't count.
 */
let inspectionChainCut = false;
/** Whether a /Prev led back to a section already read, where the parser ends the chain. PDFium doesn't load such a chain. */
let inspectionChainLooped = false;
/**
 * Notes that the chain stopped at an offset the parser couldn't read a section at. PDFium ends the chain at a /Prev of 0 or
 * less, so it misses nothing then, unless a cross-reference stream gives a negative one, which PDFium doesn't load.
 */
function inspectionChainStopped(offset) {
  // PDFium reads the number as written, before it adds the bytes in front of the header.
  const prev = inspectionPdfiumInteger({ type: 'number', value: inspectionSkippedIn && offset > 0 ? offset - inspectionSkippedBytes : offset });
  if (prev > 0) inspectionChainCut = true;
  if (prev > 0 || (prev < 0 && inspectionSectionEntries.at(-1)?.kind === 'stream')) inspectionSectionFailed = true;
}
/** PDFium's kMaxXRefSize: a cross-reference stream's /Size above it, or below 0, makes PDFium fail to load the stream. */
const INSPECTION_PDFIUM_MAX_XREF_SIZE = 24 * 1024 * 1024 + 1;
/**
 * A number as PDFium's GetInteger reads it, or 0 for anything else. PDFium parses an integer as 32 bits: one above 2^32 - 1,
 * or below -2^31, reads as 0, and one above 2^31 - 1 reads as negative. It reads any other number as a 32-bit float,
 * truncated and clamped to 32 bits. The engine keeps only the value, so a decimal point or a plus sign PDFium would see is lost.
 */
function inspectionPdfiumInteger(value) {
  if (value?.type !== 'number') return 0;
  const number = value.value;
  if (Number.isInteger(number)) return number >= -(2 ** 31) && number < 2 ** 32 ? number | 0 : 0;
  const truncated = Math.trunc(Math.fround(number));
  return Number.isNaN(truncated) ? 0 : Math.min(Math.max(truncated, -(2 ** 31)), 2 ** 31 - 1);
}
/** PDFium skips comments as well as whitespace between tokens, and counts 0x80 and 0xFF as whitespace. Returns where the next token starts, or limit. */
function inspectionSkipGap(bytes, at, limit) {
  while (at < limit) {
    if (bytes[at] === 37) {
      while (at < limit && bytes[at] !== 10 && bytes[at] !== 13) at++;
    } else if ([0, 9, 10, 12, 13, 32, 128, 255].includes(bytes[at])) {
      at++;
    } else {
      break;
    }
  }
  return at;
}
/** Bytes read to find an object header, so a long comment can't make each offset that leads to it cost its length. */
const INSPECTION_MAX_HEADER_BYTES = 1024;
/**
 * The object header at an offset: its object number and where its value starts. Null when no header starts there, and
 * undefined when a comment or whitespace runs past the bytes read for it.
 */
function inspectionObjectHeader(bytes, offset) {
  const limit = Math.min(bytes.length, offset + INSPECTION_MAX_HEADER_BYTES);
  const none = (at) => at >= limit && limit < bytes.length ? undefined : null;
  const numbers = [];
  let at = inspectionSkipGap(bytes, offset, limit);
  for (let i = 0; i < 2; i++) {
    const start = at;
    // PDFium takes any word of digits, signs and points as a number, and reads an object number from the digits it starts with.
    while (at < limit && ((bytes[at] >= 48 && bytes[at] <= 57) || [43, 45, 46].includes(bytes[at]))) at++;
    const end = at;
    at = inspectionSkipGap(bytes, at, limit);
    if (end === start || at === end) return none(at);
    numbers.push(Number.parseInt(/^\+?\d+/.exec(String.fromCharCode(...bytes.subarray(start, end)))?.[0] ?? '0', 10));
  }
  const end = at + 3;
  if (end > limit) return none(limit);
  if (!inspectionWordIs(bytes, at, end, 'obj')) return null;
  const value = inspectionSkipGap(bytes, end, limit);
  if (value === end && end < bytes.length && !inspectionIsDelimiter(bytes[end])) return null;
  return value === limit && limit < bytes.length ? undefined : { number: numbers[0], value };
}
/** Thrown when the inspector can't tell what PDFium reads. */
const INSPECTION_UNKNOWN = Symbol('unknown');
/** Objects, array items and bytes read to check /XRefStm streams, on top of the file's length. Past this the check can't tell. */
const INSPECTION_MAX_XREFSTM_WORK = 1000000;
/** Where the parser stopped when it looked for endstream at a stream's /Length: it skips whitespace there, however long. */
function inspectionLengthChecked(bytes, value) {
  const length = value?.type === 'stream' ? value.get('Length') : undefined;
  if (length?.type !== 'number' || !(length.value >= 0)) return 0;
  const end = value.data.byteOffset - bytes.byteOffset + Math.trunc(length.value);
  return end < bytes.length ? inspectionObjectStart(bytes, end) : 0;
}
/**
 * The object at an offset for the /XRefStm check, and the bytes read for it. When it can't be parsed strictly, missing says
 * no object header starts there and other that its value isn't a dictionary, so PDFium finds no stream either. Neither means
 * the inspector can't tell: PDFium steps over syntax errors in a dictionary in its own way.
 */
function inspectionXRefStmObject(bytes, offset) {
  const start = inspectionObjectStart(bytes, offset);
  // Checked first, as the parser reads a whole token, however long, before it sees that it isn't a header.
  const header = inspectionObjectHeader(bytes, start);
  if (header === null) return { missing: true, cost: start - offset };
  const scanner = new Scanner(bytes);
  try {
    const read = new IndirectObjectParser(scanner, () => null).parseObjectAt(start);
    return { read, cost: Math.max(scanner.position, inspectionLengthChecked(bytes, read.value)) - offset };
  } catch (error) {
    // The parser goes back to where a stream's data starts after it looks for endstream in the rest of the file.
    const end = String(error?.message).includes('endstream') ? bytes.length : scanner.position;
    return { other: header && !(bytes[header.value] === 60 && bytes[header.value + 1] === 60), cost: end - offset };
  }
}
/**
 * Why PDFium fails to load an /XRefStm stream, as its LoadCrossRefStream checks it, or undefined when it loads it. held
 * resolves a reference to the object PDFium reads for it, or undefined when it reads none. A failure makes PDFium stop
 * loading the cross-reference sections and rebuild them by scanning the file. Throws INSPECTION_UNKNOWN when the inspector
 * can't tell.
 */
function inspectionXRefStmFault({ read, missing, other }, held, spend) {
  if (missing) return 'missing';
  if (other) return 'stream';
  if (!read) throw INSPECTION_UNKNOWN;
  if (read.value?.type !== 'stream') return 'stream';
  if (read.objNum === 0) return 'object-number';
  const dict = read.value;
  const direct = (value) => value?.type === 'ref' ? held(value) : value;
  const integer = (value) => inspectionPdfiumInteger(direct(value));
  if (integer(dict.get('Prev')) < 0) return 'prev';
  const size = integer(dict.get('Size'));
  if (size < 0 || size > INSPECTION_PDFIUM_MAX_XREF_SIZE) return 'size';
  const widths = direct(dict.get('W'));
  if (widths?.type !== 'array' || widths.length < 3) return 'widths';
  spend(widths.length);
  let total = 0;
  for (let i = 0; i < widths.length; i++) total += integer(widths.at(i)) >>> 0;
  return total > 0xffffffff ? 'width-sum' : undefined;
}
/**
 * The /Index ranges PDFium reads from a cross-reference stream. It truncates each start and count to an integer, and skips a
 * range with a negative start, no rows, or rows that run past the stream data. The next range it reads starts where the last
 * one it read ended. Rows of no width are refused, as every range would fit however many rows it claims.
 */
function inspectionFittingRanges(ranges, entrySize, length) {
  if (entrySize === 0) throw new Error('XRef stream rows have no width');
  const valid = ranges.map(range => ({ first: Math.trunc(range.first), count: Math.trunc(range.count) })).filter(range => range.first >= 0 && range.count > 0);
  const fitting = [];
  let rows = 0;
  for (const range of valid) {
    if ((rows + range.count) * entrySize > length) continue;
    fitting.push(range);
    rows += range.count;
  }
  return fitting;
}
/** A field of a cross-reference stream row. One above 2^53 - 1, which a number can't hold exactly, reads as 2^53 - 1, which is out of range too. */
function inspectionRowField(data, at, width) {
  let value = 0;
  for (const end = at + width; at < end; at++) value = value * 256 + data[at];
  return Math.min(value, Number.MAX_SAFE_INTEGER);
}
/** The same field as PDFium reads it. It adds the bytes up in 32 bits, so only the last four count. */
function inspectionReaderField(data, at, width) {
  return inspectionRowField(data, at + Math.max(width - 4, 0), Math.min(width, 4));
}
/** Adds a stream row with a field above 32 bits. The inspector goes by the whole value, which is out of range, and PDFium by second and third. */
function inspectionAddWideRow(entries, number, entry, end, second, third) {
  const row = entry.type === 'compressed'
    ? { type: entry.type, streamObjNum: second, indexInStream: third }
    : { ...entry, offset: inspectionEntryOffset(second), generation: third };
  inspectionAddRow(entries, number, row, end);
  // The section gave the number earlier, so the inspector goes by that row.
  if (entries.get(number) !== row) return;
  entry.skipped = 'replaced';
  entries.set(number, entry);
  (entries.rows ??= new Map()).set(number, [row]);
}
/**
 * Reads an /XRefStm stream the parser rejected as PDFium does: without /Size it reads only the /Index ranges, and it skips the
 * ranges whose rows run past the data. The entries go only to the section list PDFium's entry is worked out from, never into the
 * inspector's index. Returns whether the stream could be read that way.
 */
function inspectionReadAsPdfium(xrefParser, offset, section, message) {
  // A stream rejected for its /Index ranges was decoded and counted before the error, and nothing keeps the second copy, so
  // only the first counts towards the document's total. A stream rejected earlier is decoded here for the first time.
  const decodedBefore = message === 'XRef stream data truncated' ? inspectionDecodedBytes : undefined;
  inspectionPdfiumXRefStm = true;
  try {
    const { entries, trailer } = xrefParser.parseAt(offset);
    inspectionSectionEntries[section].xrefStm = entries;
    inspectionSectionEntries[section].xrefStmAt = offset;
    inspectionSectionEntries[section].xrefStmTrailer = trailer;
    inspectionSectionEntries[section].unparsed = true;
    return true;
  } catch {
    return false;
  } finally {
    inspectionPdfiumXRefStm = false;
    if (decodedBefore !== undefined) inspectionDecodedBytes = decodedBefore;
  }
}
/**
 * Where runs of whitespace end, for positions a step apart, by the bytes they're in. Many offsets can point into one long run, and
 * each then reads it only up to the next of these positions.
 */
const inspectionSpaceEnds = new WeakMap();
const INSPECTION_SPACE_STEP = 1024;
const inspectionEndstreamAt = IndirectObjectParser.prototype.isEndstreamAt;
/** Many streams can have a /Length that points into one long run of whitespace. */
IndirectObjectParser.prototype.isEndstreamAt = function(position) {
  const { bytes } = this.scanner;
  return inspectionEndstreamAt.call(this, position < bytes.length ? inspectionObjectStart(bytes, position) : position);
};
IndirectObjectParser.prototype.skipWhitespace = function() {
  this.scanner.moveTo(inspectionObjectStart(this.scanner.bytes, this.scanner.position));
};
/** Where an object's syntax starts: an offset may point at whitespace before it. */
function inspectionObjectStart(bytes, offset) {
  const passed = [];
  let ends;
  let at = offset;
  while (at < bytes.length && [0, 9, 10, 12, 13, 32].includes(bytes[at])) {
    if (at % INSPECTION_SPACE_STEP === 0) {
      if (!inspectionSpaceEnds.has(bytes)) inspectionSpaceEnds.set(bytes, new Map());
      ends = inspectionSpaceEnds.get(bytes);
      const end = ends.get(at);
      if (end !== undefined) {
        at = end;
        break;
      }
      passed.push(at);
    }
    at++;
  }
  for (const position of passed) ends.set(position, at);
  return at;
}
function inspectionSameXRefEntry(a, b, bytes) {
  if (a.type !== b.type) return false;
  if (a.type === 'compressed') return a.streamObjNum === b.streamObjNum && a.indexInStream === b.indexInStream;
  return a.generation === b.generation && inspectionObjectStart(bytes, a.offset) === inspectionObjectStart(bytes, b.offset);
}
/**
 * Adds a section's stream entry unless a newer section set the number or the section's table has it in use.
 * A table entry whose offset can't hold an object doesn't hide the stream entry, but a disagreement is still recorded.
 * The section argument says whether the main entries came from a table or, when a cross-reference stream carries /XRefStm, a stream.
 */
function inspectionMergeStreamEntry(combined, tableEntries, objNum, entry, bytes, section, sectionIndex) {
  if (combined.has(objNum)) return;
  const tableEntry = tableEntries.get(objNum);
  if (tableEntry?.type === 'uncompressed') {
    const usable = tableEntry.offset > 0 && tableEntry.offset < bytes.length;
    if (entry.type !== 'free' && !inspectionSameXRefEntry(tableEntry, entry, bytes)) inspectionXRefConflicts.push({ objectNumber: objNum, table: tableEntry, stream: entry, used: usable ? 'table' : 'stream', section });
    // The table loop that follows adds the table entry.
    if (usable) return;
  }
  if (entry.type !== 'free') inspectionStreamEntriesUsed.push({ objectNumber: objNum, sectionIndex, section, tableFree: tableEntry?.type === 'free' ? tableEntry.generation : undefined });
  combined.set(objNum, entry);
}
/**
 * Numbers whose entry came from a /XRefStm stream that PDFium doesn't read. It skips the stream of the oldest section, never
 * reads /XRefStm in a cross-reference stream, and lets a table entry marked free with a non-zero generation hide the
 * stream entry of its own section. PDFium finds no object for these numbers unless another entry gives one or it rebuilds the cross-references.
 */
function inspectionReaderSkippedNumbers() {
  const oldest = inspectionXRefSections - 1;
  return inspectionStreamEntriesUsed.filter(used => used.section === 'stream' || used.sectionIndex === oldest || used.tableFree > 0).map(used => used.objectNumber);
}
/**
 * The /XRefStm offset PDFium reads from an xref table section's trailer, or 0. It reads a direct number only, as it can't
 * resolve references before it loads a section, and skips an offset of 0 or less.
 */
function inspectionStmOffset(bytes, trailer) {
  return trailer.type === 'stream' ? 0 : inspectionSectionOffset(bytes, inspectionPdfiumInteger(trailer.get('XRefStm')));
}
/** Whether a value is a reference or holds one. */
function inspectionHoldsReference(value, spend) {
  const pending = [value];
  while (pending.length) {
    const item = pending.pop();
    if (item?.type === 'ref') return true;
    if (item?.type === 'array') {
      spend(item.length);
      for (let i = 0; i < item.length; i++) pending.push(item.at(i));
    } else if (item?.type === 'dict') {
      for (const [, entry] of item) {
        spend(1);
        pending.push(entry);
      }
    }
  }
  return false;
}
/**
 * What PDFium reads for the references in /XRefStm stream dictionaries while it loads the sections, oldest first. PDFium
 * leads a reference to the object at the entry it holds at that point, and keeps each object, and each object stream, it
 * has read, so a later stream gets the same copy even when a section between them redefines it. sections are the sections,
 * oldest first. objectStream(number, offset) gives the object stream at an offset, or null when the inspector can't read it.
 * objectStream is null when the file's object streams are encrypted: PDFium loads the sections before it decrypts the file,
 * so it reads no objects in them.
 */
function inspectionReferenceReader(sections, bytes, { objectStream, decodedBytes, objectAt, spend }) {
  const replays = new Map();
  const read = new Map();
  const containers = new Map();
  // Numbers PDFium may have read at a point the inspector doesn't work out.
  const readEarlier = new Set();
  const decodedBefore = inspectionDecodedBytes;
  let decoding = true;
  // Set once PDFium may hold entries from a stream that the inspector couldn't read as PDFium does.
  let unread = inspectionChainCut;
  const entryAt = (number, stop) => {
    if (!replays.has(number)) {
      spend(sections.length * 2);
      replays.set(number, inspectionEntryReplay(number, sections));
    }
    const entry = replays.get(number).advance(stop).get(number)?.entry;
    return entry?.type === 'free' ? undefined : entry;
  };
  const containerAt = (number, stop) => {
    if (containers.has(number)) return containers.get(number);
    const entry = entryAt(number, stop);
    if (!entry) return undefined;
    if (entry.type !== 'uncompressed' || readEarlier.size || !decoding || inspectionDecodedBytes - decodedBefore > decodedBytes) throw INSPECTION_UNKNOWN;
    const start = inspectionObjectStart(bytes, entry.offset);
    spend(start - entry.offset);
    const header = inspectionObjectHeader(bytes, start);
    if (header === undefined) throw INSPECTION_UNKNOWN;
    if (header?.number !== number) return undefined;
    try {
      const parser = inspectionObjectStreamParser(objectStream(number, start));
      containers.set(number, parser);
      spend(parser.decodedData.length);
      return parser;
    } catch (error) {
      if (error === INSPECTION_UNKNOWN) throw error;
      // As in the rebuild scan, a decode that fails has already cost its work, so the check decodes no more.
      decoding = false;
      throw INSPECTION_UNKNOWN;
    }
  };
  const packedAt = ({ objectNumber }, entry, stop) => {
    if (!objectStream) return undefined;
    const container = containerAt(entry.streamObjNum, stop);
    const item = container?.index[entry.indexInStream];
    if (item?.objNum !== objectNumber) return undefined;
    const scanner = new Scanner(container.decodedData.subarray(container.first));
    scanner.moveTo(item.offset);
    const start = scanner.position;
    let value;
    try {
      value = new ObjectParser(new TokenReader(scanner)).parseObject()?.object;
    } catch {}
    spend(scanner.position - start);
    if (!value) throw INSPECTION_UNKNOWN;
    return value;
  };
  const valueAt = (ref, stop) => {
    const entry = entryAt(ref.objectNumber, stop);
    if (!entry) return undefined;
    if (entry.type === 'compressed') return packedAt(ref, entry, stop);
    const object = objectAt(entry.offset);
    if (object.missing) return undefined;
    if (!object.read) throw INSPECTION_UNKNOWN;
    return object.read.objNum === ref.objectNumber ? object.read.value : undefined;
  };
  /**
   * Notes what PDFium resolves to load a cross-reference stream. The engine reads its entries without following references, so
   * one in a key they depend on means PDFium may hold others.
   */
  const note = (dict) => {
    const length = dict.get('Length');
    if (length?.type === 'ref') readEarlier.add(length.objectNumber);
    try {
      if (['Size', 'W', 'Index', 'Filter', 'DecodeParms'].some((key) => inspectionHoldsReference(dict.get(key), spend))) unread = true;
    } catch {
      unread = true;
    }
  };
  // While it follows /Prev, PDFium loads each cross-reference stream section, and resolves an older trailer's /XRefStm.
  sections.forEach(({ kind, trailer }, i) => {
    if (kind === 'stream') note(trailer);
    const offset = kind === 'table' && i < sections.length - 1 ? trailer.get('XRefStm') : undefined;
    if (offset?.type === 'ref') readEarlier.add(offset.objectNumber);
  });
  return {
    note,
    lose() { unread = true; },
    missed() { return unread; },
    held(ref, stop) {
      const number = ref.objectNumber;
      spend(1);
      if (read.has(number)) return read.get(number);
      if (unread || readEarlier.has(number)) throw INSPECTION_UNKNOWN;
      const value = valueAt(ref, stop);
      if (value) read.set(number, value);
      return value;
    },
    entry(number, stop) {
      const entry = inspectionEntryReplay(number, sections).advance(stop).get(number)?.entry;
      return entry ? { entry: { ...entry }, complete: !unread } : { complete: !unread };
    },
    finish() { inspectionDecodedBytes = decodedBefore; },
  };
}
/**
 * The latest chain's sections, oldest first, each with the entries of its /XRefStm stream. The engine parses each offset once,
 * so when sections share a stream only the newest of them has its entries, while PDFium reads it for each one.
 */
function inspectionReaderSections() {
  const shared = new Map();
  for (const { xrefStm, xrefStmAt, xrefStmTrailer, unparsed } of inspectionSectionEntries) if (xrefStm) shared.set(xrefStmAt, { xrefStm, xrefStmAt, xrefStmTrailer, unparsed });
  return inspectionSectionEntries.map((section) => section.xrefStm || !(section.stmOffset > 0) ? section : { ...section, ...shared.get(section.stmOffset) }).reverse();
}
/**
 * The trailers after the newest one in the latest chain, newest first. Empty when the trailer given isn't that chain's newest, as in
 * a file read by scanning. before says whether a trailer's section comes before the newest one in the file. In a linearised file the
 * newest section comes first, and the one after it isn't an earlier version.
 */
function inspectionOlderTrailers(newestTrailer) {
  const [newest, ...older] = inspectionSectionEntries;
  return newest?.trailer === newestTrailer ? older.map(({ at, trailer }) => ({ before: at < newest.at, trailer })) : [];
}
/**
 * The dictionaries PDFium merges the trailer keys of a file from, in the order it prefers them: the trailers, newest first, and then those of
 * the /XRefStm streams it loads, oldest first. It loads no stream for the oldest section. Only the trailer given when it isn't the newest in
 * the latest chain, as in a file read by scanning.
 */
function inspectionMergedTrailers(newestTrailer) {
  if (inspectionSectionEntries[0]?.trailer !== newestTrailer) return [{ trailer: newestTrailer }];
  const streams = inspectionReaderSections().slice(1).filter(({ stmOffset, xrefStmTrailer }) => stmOffset > 0 && xrefStmTrailer);
  return [
    ...inspectionSectionEntries.map(({ at, trailer }) => ({ offset: at, place: "section", trailer })),
    ...streams.map(({ xrefStmAt, xrefStmTrailer }) => ({ offset: xrefStmAt, place: "stream", trailer: xrefStmTrailer })),
  ];
}
/** Whether every /Encrypt in the bytes is null, wherever it is. One with a comment before its null doesn't count as null. */
function inspectionOnlyNullEncrypt(bytes) {
  const name = Array.from("Encrypt", (character) => character.charCodeAt(0));
  const hex = (at) => Number.parseInt(String.fromCharCode(bytes[at], bytes[at + 1]), 16);
  const isEnd = (at) => at >= bytes.length || inspectionIsDelimiter(bytes[at]);
  for (let start = 0; start < bytes.length; start++) {
    // Most slashes start another name.
    if (bytes[start] !== 47 || (bytes[start + 1] !== name[0] && bytes[start + 1] !== 35)) continue;
    let at = start + 1;
    let read = 0;
    while (read < name.length) {
      const isEscaped = bytes[at] === 35;
      if ((isEscaped ? hex(at + 1) : bytes[at]) !== name[read]) break;
      at += isEscaped ? 3 : 1;
      read++;
    }
    // A longer name, such as /EncryptMetadata. PDFium takes bytes 128 and 255 as whitespace.
    if (read < name.length || !(isEnd(at) || bytes[at] === 128 || bytes[at] === 255)) continue;
    while (isWhitespace$3(bytes[at])) at++;
    if (!inspectionWordIs(bytes, at, at + 4, "null") || !isEnd(at + 4)) return false;
  }
  return true;
}
/** Where the latest chain has /Encrypt. A linearised file's older section comes after its newest one, so end is the last of them. */
function inspectionEncryptSource({ offset, place }) {
  const from = inspectionSectionEntries.findLastIndex(({ at, stmOffset }) => (place === "stream" ? stmOffset : at) === offset);
  return { offset, place, end: inspectionSectionEntries.slice(from).reduce((end, { at }) => Math.max(end, at), offset) };
}
/**
 * The file's encryption settings. The first trailer with /Encrypt decides, and the first with /ID gives the file identifier, as in PDFium.
 * merged has both. The file counts as not encrypted only when none of the trailers read has /Encrypt, or when it's null and so is every
 * other /Encrypt in the file. Otherwise it stays locked unless the settings decrypt it. An /Encrypt in a section that can't be read goes
 * unnoticed when no other trailer has one. source says where /Encrypt comes from when the newest trailer has none, and where the last
 * section of the version that has it is, so that an object after end comes from an update without it. hasLaterStream says that a rebuild
 * may take the settings or the identifier from an /XRefStm stream instead. stored has the numbers of the objects that hold them, which
 * are never encrypted.
 */
function inspectionEncryption(newestTrailer, xref, scanner) {
  const trailers = inspectionMergedTrailers(newestTrailer);
  const inChain = trailers[0].offset !== undefined;
  const merged = new PdfDict();
  for (const key of ["Encrypt", "ID"]) {
    const value = trailers.find(({ trailer }) => trailer.has(key))?.trailer.get(key);
    if (value) merged.set(key, value);
  }
  // The engine doesn't follow a reference to the identifier. PDFium does, unless it rebuilds the cross-references.
  const stored = ["Encrypt", "ID"].map((key) => merged.getRef(key)?.objectNumber);
  const identifier = inChain ? xref.get(stored[1]) : undefined;
  if (identifier?.type === "uncompressed") {
    try {
      merged.set("ID", new IndirectObjectParser(scanner).parseObjectAt(identifier.offset).value);
    } catch {}
  }
  const value = merged.get("Encrypt");
  const isEncrypted = value !== undefined && !(value.type === "null" && inspectionOnlyNullEncrypt(scanner.bytes));
  const from = trailers.findIndex(({ trailer }) => trailer.has("Encrypt"));
  // In a linearised file, the section after the newest one can belong to the same version, and then it comes later in the file.
  const isOlder = from > 0 && !(trailers[from].place === "section" && trailers[from].offset > trailers[0].offset);
  const source = isOlder ? inspectionEncryptSource(trailers[from]) : inChain ? undefined : inspectionRecoveryEncryptSource;
  // A rebuild reads the dictionaries in file order, so one of an /XRefStm stream can come after the trailer with the key.
  const hasLaterStream = trailers.some(({ place, trailer }) => place === "stream" && ["Encrypt", "ID"].some((key) => trailer.has(key) && !trailers[0].trailer.has(key)));
  return { inChain, isEncrypted, merged, report: {
    hasLaterStream,
    source: isEncrypted ? source : undefined,
    stored: isEncrypted ? stored : [],
    value,
  } };
}
/**
 * The latest chain's sections for inspectionEntryReplay, oldest first. When sections share a stream, the newest xref table
 * section among them has its entries. Reading the stream there gives the same entries in the end as reading it for each
 * section, apart from packed rows PDFium skips the first time only, and replays it once however many sections name it.
 */
function inspectionReplaySections() {
  const unread = new Map();
  return inspectionSectionEntries.map((section) => {
    const { kind, stmOffset, unparsed, xrefStm, xrefStmAt } = section;
    // PDFium doesn't read the /XRefStm of a cross-reference stream, so the next table section that names the stream takes it.
    // It takes an offset of 0 or less as no stream.
    if (kind === 'stream' && xrefStm && xrefStmAt > 0) unread.set(xrefStmAt, { xrefStm, unparsed });
    if (xrefStm || !unread.has(stmOffset)) return section;
    const shared = unread.get(stmOffset);
    unread.delete(stmOffset);
    return { ...section, ...shared };
  }).reverse();
}
/**
 * The first /XRefStm stream PDFium fails to load, in the order it loads them: that of each xref table section except the
 * oldest, oldest first. When the chain stopped at a section the parser couldn't read, the last one parsed isn't the oldest,
 * so its stream is checked too; if PDFium can't read that section either, it rebuilds before it gets to the stream. The
 * result gives the stream's offset and fault, and entry(number), the entry PDFium holds for a number when it stops there and
 * whether the inspector read every entry PDFium has by then. The result is only unknown when the inspector found no such
 * stream but couldn't tell whether PDFium loads one, or which entries it reads from a stream. Undefined when PDFium loads
 * every stream and the inspector read the same entries. See inspectionReferenceReader for objectStream.
 */
function inspectionReaderXRefStmFailure(bytes, objectStream, { decodedBytes }) {
  const sections = inspectionReaderSections();
  let work = INSPECTION_MAX_XREFSTM_WORK + bytes.length;
  const spend = (cost) => {
    work -= cost;
    if (work < 0) throw INSPECTION_UNKNOWN;
  };
  const objects = new Map();
  const objectAt = (offset) => {
    spend(0);
    if (!objects.has(offset)) {
      const object = inspectionXRefStmObject(bytes, offset);
      objects.set(offset, object);
      spend(object.cost);
    }
    return objects.get(offset);
  };
  const reader = inspectionReferenceReader(sections, bytes, { objectStream, decodedBytes, objectAt, spend });
  try {
    for (let stop = inspectionChainCut ? 0 : 1; stop < sections.length; stop++) {
      const offset = sections[stop].stmOffset;
      if (!(offset > 0)) continue;
      try {
        const object = objectAt(offset);
        const fault = inspectionXRefStmFault(object, (ref) => reader.held(ref, stop), spend);
        if (fault) return { offset, fault, entry: (number) => reader.entry(number, stop) };
        reader.note(object.read.value);
      } catch (error) {
        if (error !== INSPECTION_UNKNOWN) throw error;
        reader.lose();
      }
      if (!sections[stop].xrefStm) reader.lose();
    }
  } finally {
    reader.finish();
  }
  return reader.missed() ? { unknown: true } : undefined;
}
/**
 * Replays the order PDFium reads the sections in, given the sections oldest first, and keeps the entries it has by number, each
 * with whether it came from an /XRefStm stream the parser rejected but PDFium reads. Pass undefined as the number to work out
 * every number's entry, or a number to work out that one only. PDFium reads the sections oldest first into one table. Before
 * that, while it follows /Prev from the newest section, it reads each cross-reference stream section, so a stream's entries are
 * read twice and an older one's first after a newer one's. Then it reads the oldest table and, for each newer section, its
 * /XRefStm stream and then its table, or its cross-reference stream. A free entry replaces the entry before it, except a
 * table's free entry with generation 0, which PDFium ignores. An in-use entry doesn't replace one with a higher generation, and
 * a packed one doesn't replace one with a non-zero generation. PDFium keeps the low 16 bits of a table's generation, and skips a
 * stream's in-use row with one above 65535. It also skips a packed row whose object stream has a higher number than any it has
 * by then, starting from the newest trailer's /Size. advance(stop) reads on to just before the /XRefStm stream of
 * the section at position stop, where PDFium loads it, and returns the entries. Stops never go back, so each section is read
 * once.
 */
function inspectionEntryReplay(objectNumber, sections) {
  const last = sections.length - 1;
  const kept = new Map();
  let next = 0;
  const size = last < 0 ? 0 : inspectionPdfiumInteger(sections[last].trailer.get('Size'));
  let highest = size > 0 && size <= INSPECTION_PDFIUM_MAX_XREF_SIZE ? size - 1 : 0;
  const apply = (number, entry, table, fromUnparsed) => {
    if (entry.skipped === 'late' && entry.streamObjNum > highest) return;
    if (!inspectionReplaces(kept.get(number)?.entry, entry, table)) return;
    kept.set(number, fromUnparsed === true ? { entry, unparsed: true } : { entry });
  };
  const applyRows = (entries, number, entry, table, fromUnparsed) => {
    const rows = entries.rows?.get(number);
    if (rows?.length) for (const row of rows) apply(number, row, table, fromUnparsed);
    else if (entry) apply(number, entry, table, fromUnparsed);
  };
  const read = (entries, table, fromUnparsed) => {
    if (!entries) return;
    if (objectNumber !== undefined) applyRows(entries, objectNumber, entries.get(objectNumber), table, fromUnparsed);
    else for (const [number, entry] of entries) applyRows(entries, number, entry, table, fromUnparsed);
    highest = Math.max(highest, entries.last ?? 0);
  };
  if (last >= 0 && sections[last].kind === 'stream') read(sections[last].entries, false);
  for (let i = last - 1; i >= 0; i--) if (sections[i].kind === 'stream') read(sections[i].entries, false);
  const advance = (stop) => {
    for (; next <= last && next < stop; next++) {
      const section = sections[next];
      if (next === 0) {
        if (section.kind === 'table') read(section.entries, true);
      } else if (section.kind === 'stream') {
        read(section.entries, false);
      } else {
        read(section.xrefStm, false, section.unparsed);
        read(section.entries, true);
      }
    }
    return kept;
  };
  return { advance };
}
/**
 * The entry PDFium ends up with for a number, none when no section gives it one, whether it came from an /XRefStm stream the
 * parser rejected but PDFium reads, and whether every section could be read, as PDFium may read a section the inspector can't.
 */
function inspectionReaderEntry(objectNumber) {
  const complete = !inspectionSectionFailed;
  const kept = inspectionEntryReplay(objectNumber, inspectionReplaySections()).advance(Infinity).get(objectNumber);
  const known = { complete, repeated: inspectionRowsRepeated };
  if (!kept) return known;
  return kept.unparsed ? { ...known, entry: { ...kept.entry }, unparsed: true } : { ...known, entry: { ...kept.entry } };
}
/** Whether a section lists an object in an object stream other than a given one. */
function inspectionListedInStream(objectNumber, container) {
  return inspectionReplaySections().some(({ entries, xrefStm }) => [entries, xrefStm].some((listed) => {
    return inspectionRowsOf(listed, objectNumber).some((entry) => entry.type === 'compressed' && entry.streamObjNum !== container);
  }));
}
/** The decoded data of an object stream, and where each object in it starts. */
function inspectionPackedData(stream) {
  const parser = inspectionUncounted(() => inspectionObjectStreamParser(stream));
  return { data: parser.decodedData, starts: parser.index.map(({ offset }) => parser.first + offset) };
}
/** The numbers of the objects any section lists in an object stream. */
function inspectionPackedNumbers(container) {
  const numbers = new Set();
  for (const { entries, xrefStm } of inspectionReplaySections()) {
    for (const listed of [entries, xrefStm]) {
      for (const objectNumber of listed?.keys() ?? []) {
        const isIn = (entry) => entry.type === 'compressed' && entry.streamObjNum === container;
        if (inspectionRowsOf(listed, objectNumber).some(isIn)) numbers.add(objectNumber);
      }
    }
  }
  return numbers;
}
/**
 * Every number's entry PDFium ends up with, as inspectionReaderEntry gives it, and whether every section could be read. When the
 * oldest section is a table, oldest has the entries PDFium has at that point and first is the lowest in-use number among them,
 * leaving out entries with offset 0. PDFium checks that its entry leads to that number, and otherwise reads no newer table and
 * scans the file. renumbered says whether the engine numbers some rows otherwise than PDFium, repeated whether a section lists a
 * number twice, and looped whether the /Prev chain leads back to a section already read. For a number in conflict, from says
 * which of the two entries PDFium's is. It is left out when PDFium's comes from another section, even one that gives the same
 * offset and generation.
 */
function inspectionReaderEntries() {
  const sections = inspectionReplaySections();
  const replay = inspectionEntryReplay(undefined, sections);
  const entries = new Map();
  const oldest = new Map();
  let first;
  if (sections[0]?.kind === 'table') {
    for (const [objectNumber, { entry }] of replay.advance(1)) {
      oldest.set(objectNumber, { ...entry });
      if (entry.type === 'free' || entry.offset === 0 || first?.objectNumber < objectNumber) continue;
      first = { objectNumber, entry: { ...entry } };
    }
  }
  const kept = replay.advance(Infinity);
  for (const [number, { entry, unparsed }] of kept) entries.set(number, unparsed ? { entry: { ...entry }, unparsed: true } : { entry: { ...entry } });
  // The conflicts hold the entries the replay read, and only sections that name the same stream share one.
  for (const { objectNumber, table, stream } of inspectionXRefConflicts) {
    const entry = kept.get(objectNumber)?.entry;
    if (entry && (entry === table || entry === stream)) entries.get(objectNumber).from = entry === table ? 'table' : 'stream';
  }
  return { complete: !inspectionSectionFailed, entries, first, oldest, renumbered: inspectionRowsRenumbered, repeated: inspectionRowsRepeated, looped: inspectionChainLooped };
}
/** The last offset at which PDFium looks for the header. It doesn't open a file whose header comes later. */
const INSPECTION_MAX_HEADER_OFFSET = 1024;
/** Decoded data the read by offsets from the header can use. If it needs more, its offsets are taken to count from the start of the file. */
const INSPECTION_MAX_HEADER_DECODED = 16 * 1024 * 1024;
/** Where the first %PDF is, with or without the dash after it. PDFium counts every offset from there. 0 when it finds none. */
function inspectionHeaderOffset(bytes) {
  for (let at = 0; at <= INSPECTION_MAX_HEADER_OFFSET; at++) if (inspectionWordIs(bytes, at, at + 4, '%PDF')) return at;
  return 0;
}
/** The bytes before the header that the latest file's offsets leave out, or 0 when they count from the start of the file. */
let inspectionSkippedBytes = 0;
/** The file's bytes, while offsets that leave some out are read. Cleared after that, so it doesn't keep the file in memory. */
let inspectionSkippedIn = null;
/** Where an entry's offset is in the file. One of 0 or less stays as written, as PDFium has rules for it. */
function inspectionEntryOffset(offset) {
  return inspectionSkippedIn && offset > 0 ? offset + inspectionSkippedBytes : offset;
}
/** Where the whitespace and comments at positions a step apart end, by the bytes they're in, as many offsets can lead into one long run. */
const inspectionGapEnds = new WeakMap();
/** As inspectionSkipGap, to the end of the file. */
function inspectionGapEnd(bytes, offset) {
  const passed = [];
  const ends = inspectionGapEnds.get(bytes) ?? new Map();
  let comment = false;
  let at = offset;
  for (; at < bytes.length; at++) {
    if (at % INSPECTION_SPACE_STEP === 0) {
      // The same byte can be part of a comment for one offset, and the first byte after the gap for another.
      const place = comment ? -at : at;
      const end = ends.get(place);
      if (end !== undefined) {
        at = end;
        break;
      }
      passed.push(place);
    }
    const byte = bytes[at];
    if (comment) comment = byte !== 10 && byte !== 13;
    else if (byte === 37) comment = true;
    else if (![0, 9, 10, 12, 13, 32, 128, 255].includes(byte)) break;
  }
  for (const place of passed) ends.set(place, at);
  if (passed.length) inspectionGapEnds.set(bytes, ends);
  return at;
}
/** The lowest startxref offset PDFium follows: it rebuilds the cross-references for one inside the header. /Prev and /XRefStm can be lower. */
const INSPECTION_PDFIUM_MIN_STARTXREF = 9;
/**
 * Whether whitespace and comments before a section are skipped, as PDFium does. When bytes come before the header and offsets count from
 * the start of the file, PDFium doesn't find the sections there, so the offsets are left as they are.
 */
let inspectionSkipsGaps = false;
/** Where the section at an offset from /Prev or /XRefStm is in the file. An offset that leads to no section only counts from the header. */
function inspectionSectionOffset(bytes, offset) {
  const start = inspectionEntryOffset(offset);
  if (!inspectionSkipsGaps || !(offset > 0)) return start;
  const at = inspectionGapEnd(bytes, start);
  // An xref table starts with an x, and a cross-reference stream with its object number.
  return bytes[at] === 120 || (bytes[at] >= 48 && bytes[at] <= 57) ? at : start;
}
/** Whether the offset from startxref led to a section only after whitespace or comments. */
let inspectionStartsWithGap = false;
/** The same for the offset from startxref, which the engine reads first. */
function inspectionStartOffset(bytes, offset) {
  const start = inspectionEntryOffset(offset);
  inspectionSkipsGaps = inspectionSkippedIn !== null || inspectionHeaderOffset(bytes) === 0;
  const at = offset < INSPECTION_PDFIUM_MIN_STARTXREF ? start : inspectionSectionOffset(bytes, offset);
  inspectionStartsWithGap = at !== start;
  return at;
}
/**
 * Which offset led to a section only after whitespace or comments, among the sections just read that PDFium reads too. It ignores the
 * /XRefStm of the oldest section, and one in a cross-reference stream.
 */
function inspectionSectionGap() {
  if (inspectionStartsWithGap) return 'startxref';
  // inspectionEntryOffset only adds the bytes before the header while the sections are being read.
  const skips = (offset, at) => (offset > 0 ? offset + inspectionSkippedBytes : offset) !== at;
  // Sections can share an /XRefStm stream, which is read for the first of them.
  const streams = new Set();
  for (const { unparsed, xrefStm, xrefStmAt } of inspectionSectionEntries) if (xrefStm && !unparsed) streams.add(xrefStmAt);
  const hasGap = inspectionSectionEntries.some(({ stmOffset, trailer }, i) => {
    const older = inspectionSectionEntries[i + 1];
    if (older && skips(trailer.getNumber('Prev')?.value, older.at)) return true;
    return (older || inspectionChainCut) && streams.has(stmOffset) && skips(inspectionPdfiumInteger(trailer.get('XRefStm')), stmOffset);
  });
  return hasGap ? 'other' : undefined;
}
/** Parses a file by scanning it, whatever its cross-reference sections say. */
function inspectionParseByScanning(bytes, credentials) {
  return new DocumentParser(new Scanner(bytes), { credentials, lenient: true }).parseWithRecovery();
}
/**
 * Parses a file with bytes before its header by offsets that count from the header, as PDFium does. Throws when the file starts with its
 * header, and when that count leads to no section. Everything it returns has places in the file.
 */
function inspectionParseFromHeader(bytes, credentials) {
  inspectionSkippedBytes = inspectionHeaderOffset(bytes);
  if (!inspectionSkippedBytes) throw new StructureError('No bytes before the header');
  const reserved = INSPECTION_MAX_DECODED_TOTAL - INSPECTION_MAX_HEADER_DECODED;
  inspectionSkippedIn = bytes;
  inspectionDecodedBytes += reserved;
  try {
    return new DocumentParser(new Scanner(bytes), { credentials, lenient: true }).parseNormal();
  } finally {
    inspectionDecodedBytes -= reserved;
    inspectionSkippedIn = null;
  }
}
/** PDFium only finds a startxref that begins this far from the end of the file. The engine looks in the last 1,024 bytes before any trailing whitespace. */
const INSPECTION_PDFIUM_STARTXREF_MIN = 17;
const INSPECTION_PDFIUM_STARTXREF_MAX = 4104;
/** PDFium only reads this many digits of a number, so more zeros than this before an offset make it 0. */
const INSPECTION_PDFIUM_NUMBER_DIGITS = 256;
/** Where the last startxref that PDFium can find begins, or -1. */
function inspectionPdfiumStartXRef(bytes) {
  const from = Math.max(0, bytes.length - INSPECTION_PDFIUM_STARTXREF_MAX);
  const tail = String.fromCharCode(...bytes.subarray(from));
  const at = tail.length < INSPECTION_PDFIUM_STARTXREF_MIN ? -1 : tail.lastIndexOf('startxref', tail.length - INSPECTION_PDFIUM_STARTXREF_MIN);
  return at === -1 ? -1 : from + at;
}
/** Whether a file has bytes before its header and its startxref offset, counted from the header, leads to a cross-reference section. */
function inspectionHeaderLeadsToSection(bytes) {
  const skipped = inspectionHeaderOffset(bytes);
  const word = inspectionPdfiumStartXRef(bytes);
  if (!skipped || word === -1) return false;
  const digits = inspectionSkipGap(bytes, word + 9, bytes.length);
  const start = Number.parseInt(String.fromCharCode(...bytes.subarray(digits, digits + INSPECTION_PDFIUM_NUMBER_DIGITS)), 10);
  if (!(start >= INSPECTION_PDFIUM_MIN_STARTXREF)) return false;
  const at = inspectionSkipGap(bytes, start + skipped, bytes.length);
  if (inspectionWordIs(bytes, at, at + 4, 'xref')) return !inspectionWordIs(bytes, at - 5, at, 'start');
  const { read, missing, other } = inspectionXRefStmObject(bytes, at);
  // A dictionary the parser can't read may still be a section to PDFium.
  if (!read) return !missing && !other;
  if (read.value.type === 'stream') return read.value.has('W') || read.value.getName('Type')?.value === 'XRef';
  if (read.value.type !== 'dict') return false;
  // A stray > ends the dictionary early, so the parser misses the stream after it.
  const text = String.fromCharCode(...bytes.subarray(at, at + INSPECTION_MAX_HEADER_BYTES));
  return /^(?:(?!endobj)[^])*?(?:stream|$)/.test(text);
}
/** Whether the xref table at an offset is written as the format says, with rows of 20 bytes. PDFium reads others in its own way. */
function inspectionIsPlainTable(bytes, offset, isPlain) {
  const digits = (start, end) => {
    for (let at = start; at < end; at++) if (!(bytes[at] >= 48 && bytes[at] <= 57)) return false;
    return true;
  };
  let at = offset + 4;
  const number = () => {
    const start = inspectionSkipGap(bytes, at, bytes.length);
    let end = start;
    while (digits(end, end + 1)) end++;
    at = end;
    return end > start && end - start <= 10 ? Number.parseInt(String.fromCharCode(...bytes.subarray(start, end)), 10) : undefined;
  };
  if (!inspectionWordIs(bytes, offset, at, 'xref') || ![0, 9, 10, 12, 13, 32].includes(bytes[at])) return false;
  for (let first = number(); first !== undefined; first = number()) {
    const count = number();
    if (count === undefined || first + count - 1 > INSPECTION_MAX_READER_OBJECT_NUMBER) return false;
    at = inspectionSkipGap(bytes, at, bytes.length);
    for (const end = at + count * 20; at < end; at += 20) {
      if (!digits(at, at + 10) || bytes[at + 10] !== 32 || !digits(at + 11, at + 16) || bytes[at + 16] !== 32) return false;
      if (![102, 110].includes(bytes[at + 17]) || ![10, 13, 32].includes(bytes[at + 18]) || ![10, 13].includes(bytes[at + 19])) return false;
    }
  }
  at = inspectionSkipGap(bytes, at, bytes.length);
  return inspectionWordIs(bytes, at, at + 7, 'trailer') && isPlain(at);
}
/** Whether PDFium reads the same startxref as the engine: the last one, as a word of its own with a whole number after it. */
function inspectionIsPlainStartXRef(bytes) {
  const at = inspectionPdfiumStartXRef(bytes);
  const text = String.fromCharCode(...bytes.subarray(Math.max(0, at - 1)));
  return at > 0 && text.lastIndexOf('startxref') === 1 && /^[\0\t\n\f\r ]startxref[\0\t\n\f\r ]+\d{1,10}(?:[\0\t\n\f\r ]|$)/.test(text);
}
/** The keys of a cross-reference stream that PDFium reads while it loads one. It resolves a reference in them, and keeps that object. */
const INSPECTION_SECTION_KEYS = ['Size', 'W', 'Index', 'Prev', 'Length', 'Filter', 'DecodeParms'];
/** Sections checked for what PDFium loads after a gap. Past this, the check can't tell, as reading each of them again could take seconds. */
const INSPECTION_MAX_CHECKED_SECTIONS = 10000;
/**
 * Whether PDFium loads each section of the /Prev chain just read, or undefined when that can't be told. isPlain says whether
 * the trailer or object at an offset has no syntax that PDFium may read otherwise. A fault in an /XRefStm stream doesn't count here.
 */
function inspectionSectionsLoad(bytes, isPlain) {
  const unknown = () => { throw INSPECTION_UNKNOWN; };
  const known = (isKnown) => isKnown || unknown();
  // Many sections can name one /XRefStm stream, so each offset is read once.
  const once = (check) => {
    const results = new Map();
    return (offset) => {
      if (!results.has(offset)) results.set(offset, check(offset));
      return results.get(offset);
    };
  };
  const isPlainPart = once(isPlain);
  const streamAt = once((offset) => {
    const object = inspectionXRefStmObject(bytes, offset);
    const dict = object.read?.value;
    known(dict?.type !== 'stream' || !INSPECTION_SECTION_KEYS.some((key) => inspectionHoldsReference(dict.get(key), () => {})));
    return object;
  });
  // PDFium adds up every width in /W for the length of a row, and the engine only the first three.
  const hasThreeWidths = ({ read }) => read.value.get('W').length === 3;
  try {
    known((inspectionSectionEntries.length <= INSPECTION_MAX_CHECKED_SECTIONS || !inspectionSectionGap()) && inspectionIsPlainStartXRef(bytes));
    // Newest first, as PDFium follows /Prev, so a fault is only certain when every section before it was.
    for (const { at, kind, stmOffset, xrefStm } of inspectionSectionEntries) {
      if (kind === 'stream') {
        const object = streamAt(at);
        if (inspectionXRefStmFault(object, unknown, () => {})) return false;
        // PDFium ignores an /XRefStm here, and the engine reads it.
        known(hasThreeWidths(object) && !object.read.value.has('XRefStm') && isPlainPart(at));
      } else {
        known(inspectionIsPlainTable(bytes, at, isPlainPart));
        const object = stmOffset > 0 ? streamAt(stmOffset) : {};
        known((!xrefStm || hasThreeWidths(object)) && (!object.read || isPlainPart(stmOffset)));
      }
    }
    return true;
  } catch (error) {
    if (error === INSPECTION_UNKNOWN) return undefined;
    throw error;
  }
}
/** Whether the latest file was read by offsets that count from a header with other bytes before it. */
function inspectionCountsFromHeader() {
  return inspectionSkippedBytes > 0;
}
export { inspectionCountsFromHeader, inspectionHeaderLeadsToSection, inspectionParseByScanning, inspectionParseFromHeader, inspectionSectionGap, inspectionSectionsLoad };
/** The conflicts found by the latest parse of the cross-reference chain. */
function inspectionXRefConflictList() {
  return inspectionXRefConflicts.slice();
}
/** How the latest brute-force recovery chose its root. Read it only for a document recovered that way. */
let inspectionRecovery = null;
/** Byte ranges of the stream objects the latest recovery parsed, so the tokeniser can skip their data by /Length. */
let inspectionRecoveryStreams = [];
/** The /Encrypt, /ID and /Info values the latest recovery found, by key, until its trailer is built. */
let inspectionRecoveryTrailer = null;
/** Object streams the latest recovery found but couldn't read: how many, and the first. */
let inspectionRecoveryUnread = null;
/** Where the latest recovery found /Encrypt when the last trailer has none, as inspectionEncryption gives it. */
let inspectionRecoveryEncryptSource;
/** The trailer each copied key came from, by key, so the inspector can say where the rebuilt trailer's values come from. */
let inspectionRecoveryTrailerSources = new Map();
/** Object streams the latest recovery read only by decrypting them: how many, and the first. */
let inspectionRecoveryDecrypted = null;
/** Whether the latest recovery found an encrypted file it couldn't decrypt, as without its password. */
let inspectionRecoveryLocked = false;
/** The trailer candidates of the file the latest recovery scans, in file order, their dictionaries parsed so far, and which of those are cut off. */
let inspectionRecoveryCandidates = null;
/** The password the document parser was given, while it recovers the file. */
let inspectionRecoveryCredentials;
/** Keys recovery copies from the file's own trailer into the one it builds, so the file decrypts and keeps its info. */
const INSPECTION_RECOVERED_TRAILER_KEYS = ["Encrypt", "ID", "Info"];
/** Trailers checked for a usable /Root, newest first. Past this, recovery falls back to the scan. */
const INSPECTION_MAX_RECOVERY_TRAILERS = 1000;
/** Bytes read for one trailer dictionary, so an unclosed one can't make each parse read to the end of the file. */
const INSPECTION_MAX_TRAILER_BYTES = 65536;
function inspectionRecoveryReset() {
  inspectionRecovery = null;
  inspectionRecoveryStreams = [];
  inspectionRecoveryTrailer = null;
  inspectionRecoveryUnread = null;
  inspectionRecoveryTrailerSources = new Map();
  inspectionRecoveryEncryptSource = undefined;
  inspectionRecoveryDecrypted = null;
  inspectionRecoveryLocked = false;
  inspectionRecoveryCandidates = null;
}
/** Runs a brute-force recovery with the document parser's password, which the recovery parser isn't given. */
function inspectionRecover(parser, credentials) {
  inspectionRecoveryCredentials = credentials;
  try {
    // The document parser counts the object streams, whether it takes what recovery read or decodes them again.
    return inspectionUncounted(() => parser.recover());
  } finally {
    inspectionRecoveryCredentials = undefined;
    inspectionRecoveryCandidates = null;
  }
}
/**
 * The parsers of the object streams that recovery read in an unencrypted file, by where their data starts. They are kept by the scanner
 * that recovery shares with the document parser, so they go when that parse does.
 */
const inspectionRecoveredStreams = new WeakMap();
/** The document parser's parser of an object stream. It takes what recovery decoded and parsed from the same data, but not the errors of recovery's strict reads. */
function inspectionDocumentStreamParser(scanner, stream, options) {
  const parser = new ObjectStreamParser(stream, options);
  const recovered = inspectionRecoveredStreams.get(scanner)?.get(stream.data.byteOffset);
  // Once taken or passed over, it's no longer needed, and its decoded data can be freed.
  inspectionRecoveredStreams.get(scanner)?.delete(stream.data.byteOffset);
  // The two can end the data in different places, as recovery doesn't follow a /Length reference.
  if (recovered?.stream.data.length !== stream.data.length || inspectionDecodedCache.has(stream)) return parser;
  const { length } = recovered.decodedData;
  if (inspectionDecodedBytes + length > INSPECTION_MAX_DECODED_TOTAL) return parser;
  inspectionShareDecoded(recovered.stream, stream);
  inspectionDecodedBytes += length;
  parser.inspectionObjects = new Map([...recovered.inspectionObjects ?? []].filter(([, read]) => read.value));
  return parser;
}
/** Adds an object stream to a count of streams and the first of them. */
function inspectionCountStream(count, objectNumber, generation) {
  if (count) count.count++;
  return count ?? { count: 1, first: objectNumber + " " + generation };
}
/** Adds the copied keys to the trailer recovery builds, which otherwise has only /Root and /Size. */
function inspectionRecoveredTrailer(trailer) {
  for (const [key, value] of inspectionRecoveryTrailer ?? []) trailer.set(key, value);
  inspectionRecoveryTrailer = null;
  return trailer;
}
/**
 * The trailer candidates of the file the latest recovery scans: trailer keywords and stream objects, which may be
 * cross-reference streams, in file order. The file is tokenised once per recovery, after every stream object has been
 * parsed, so the tokeniser can skip their data by /Length.
 */
function inspectionRecoveryCandidateList(bytes) {
  if (inspectionRecoveryCandidates) return inspectionRecoveryCandidates;
  const structure = inspectionFileStructure(bytes, inspectionStreamIndex(inspectionRecoveryStreams));
  inspectionRecoveryStreams = [];
  const candidates = [
    ...structure.trailers.map((offset) => ({ offset, kind: "trailer" })),
    ...structure.streams.map(({ offset, end }) => ({ offset, end, kind: "stream" })),
  ].sort((a, b) => a.offset - b.offset);
  inspectionRecoveryCandidates = { candidates, bounds: structure.bounds, objects: structure.objects, suspects: structure.suspects, parsed: new Map(), cutOff: new Set() };
  return inspectionRecoveryCandidates;
}
/** The dictionary of candidate i in the list, parsed once. */
function inspectionCandidateAt(bytes, list, i) {
  if (!list.parsed.has(i)) list.parsed.set(i, inspectionCandidateDict(bytes, list.candidates[i], undefined, (message) => {
    if (message.startsWith("Unterminated")) list.cutOff.add(i);
  }));
  return list.parsed.get(i);
}
/**
 * The /Encrypt, /ID and /Info values for a recovered file, worked out before its root is chosen so that its object streams
 * can be decrypted: those of the last trailer with a /Root, or of the last trailer that parses when none has one, and each
 * one that trailer lacks from the newest trailer that has it, as PDFium merges every trailer's keys when it rebuilds. A trailer
 * that is cut off gives /Encrypt or /ID only when no complete one that was read has it.
 * Records which trailer each key came from.
 */
function inspectionRecoveredTrailerKeys(bytes, list) {
  let preferred = null;
  let read = 0;
  for (let i = list.candidates.length - 1; i >= 0; i--) {
    const dict = inspectionCandidateAt(bytes, list, i);
    if (!dict) continue;
    preferred ??= i;
    if (dict.getRef("Root")) {
      preferred = i;
      break;
    }
    if (++read > INSPECTION_MAX_RECOVERY_TRAILERS) break;
  }
  const pick = (defers) => {
    const keys = new Map();
    inspectionRecoveryTrailerSources = new Map();
    const cutOff = [];
    const take = (i, isLast = false) => {
      const dict = inspectionCandidateAt(bytes, list, i);
      for (const key of INSPECTION_RECOVERED_TRAILER_KEYS) {
        if (keys.has(key) || !dict?.has(key)) continue;
        if (defers && !isLast && key !== "Info" && list.cutOff.has(i)) {
          cutOff.push(i);
          continue;
        }
        keys.set(key, dict.get(key));
        inspectionRecoveryTrailerSources.set(key, { offset: list.candidates[i].offset, kind: list.candidates[i].kind });
      }
    };
    if (preferred !== null) take(preferred);
    read = 0;
    for (let i = list.candidates.length - 1; i >= 0 && keys.size < INSPECTION_RECOVERED_TRAILER_KEYS.length; i--) {
      if (!inspectionCandidateAt(bytes, list, i)) continue;
      if (++read > INSPECTION_MAX_RECOVERY_TRAILERS) break;
      take(i);
    }
    for (const i of cutOff) take(i, true);
    return keys;
  };
  let keys = pick(false);
  // A trailer that is cut off gives /Encrypt and /ID only when no complete one has them.
  if (keys.has("Encrypt") && list.cutOff.size > 0) keys = pick(true);
  if (keys.has("Encrypt")) {
    const { offset } = inspectionRecoveryTrailerSources.get("Encrypt");
    const from = list.candidates.findIndex((candidate) => candidate.offset === offset);
    // In a linearised file, the first trailer's /Prev leads forward to the section at the end of the same version.
    const previous = inspectionCandidateAt(bytes, list, from).getNumber("Prev")?.value;
    let last = from;
    // With bytes before the header, /Prev can lead to a stream before the section.
    const isBefore = (i) => list.candidates[i].offset < previous || !inspectionCandidateAt(bytes, list, i);
    if (previous > offset) while (last < list.candidates.length - 1 && isBefore(last)) last++;
    const newest = list.candidates.findLastIndex((_, i) => inspectionCandidateAt(bytes, list, i));
    // A trailer that is cut off may have had it.
    const isLeftOut = newest > last && !list.cutOff.has(newest) && !inspectionCandidateAt(bytes, list, newest).has("Encrypt");
    if (isLeftOut) inspectionRecoveryEncryptSource = { offset, place: "trailer", end: list.candidates[last].offset };
  }
  return keys;
}
/** The file identifier for decrypting the file, or null when it needs one and has none. AES-256 keys don't depend on it. */
function inspectionFileId(trailer, { revision }) {
  return DocumentParser.prototype.getFileId(trailer) ?? (revision >= 5 ? new Uint8Array() : null);
}
/**
 * The security handler the recovered trailer keys give, authenticated as the document parser authenticates the file, and
 * the number of the /Encrypt object, or null when the file isn't encrypted or its encryption details can't be read.
 * /Encrypt is looked up in the scanned objects as the document parser looks it up once the cross-references are rebuilt.
 */
function inspectionRecoverySecurity(parser, xref, keys) {
  if (!keys?.has("Encrypt")) return null;
  const trailer = new PdfDict([...keys]);
  try {
    let dict = trailer.getDict("Encrypt") ?? null;
    const ref = trailer.getRef("Encrypt");
    if (ref) {
      let offset;
      for (const [key, entry] of xref.entries()) if (entry.type === "uncompressed" && Number(key.split(" ")[0]) === ref.objectNumber) offset = entry.offset;
      const value = offset === undefined ? null : new IndirectObjectParser(parser.scanner).parseObjectAt(offset).value;
      dict = value instanceof PdfDict ? value : null;
    }
    if (!dict) return null;
    const settings = parseEncryptionDict(dict);
    const fileId = inspectionFileId(trailer, settings);
    if (!fileId) return null;
    const handler = new StandardSecurityHandler(settings, fileId);
    if (inspectionRecoveryCredentials !== undefined) handler.authenticateWithCredential(normalizeCredential(inspectionRecoveryCredentials));
    else tryEmptyPassword(handler);
    return { handler, encryptNumber: ref?.objectNumber };
  } catch {
    return null;
  }
}
/** Where a stream candidate's data ends when its direct /Length leads to its endstream, or -1. */
function inspectionDirectStreamEnd(bytes, { offset, end }) {
  const length = inspectionDictAt(bytes, offset, end, 3)?.get("Length");
  if (!(length instanceof PdfNumber)) return -1;
  let at = end + "stream".length;
  if (bytes[at] === 13) at++;
  if (bytes[at] === 10) at++;
  at += length.value;
  // Files have a line end here. The limit stops many streams from each reading the same long run of whitespace.
  for (const limit = at + 100; at < limit && isWhitespace$3(bytes[at]); ) at++;
  return inspectionWordIs(bytes, at, at + 9, "endstream") ? at : -1;
}
/**
 * Where the data of the file's own streams is, in file order. PDFium's rebuild doesn't look for objects there, as in an uncompressed
 * attached PDF. That is only sure when a stream has a direct /Length that leads to its endstream. Without one, the stream may be cut off,
 * as when saving was interrupted, and an object may come after it. The candidates include streams in the data of another when the scan
 * dropped the outer one, because it keeps only the last object with each number.
 */
function inspectionStreamData(bytes, candidates) {
  const data = [];
  for (const candidate of candidates) {
    if (candidate.kind !== "stream" || candidate.offset < data[data.length - 1]?.end) continue;
    const end = inspectionDirectStreamEnd(bytes, candidate);
    if (end !== -1) data.push({ start: candidate.end, end });
  }
  return data;
}
/** Whether an offset is in one of these ranges, which are in file order and don't overlap. */
function inspectionIsInData(data, offset) {
  let low = 0;
  let high = data.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (data[middle].start <= offset) low = middle + 1;
    else high = middle;
  }
  return offset < data[low - 1]?.end;
}
/**
 * Puts the objects packed in object streams in a rebuilt xref that has the scan's entries. When an object also has a copy of its own,
 * the one PDFium's rebuild takes stays: see inspectionScannedEntries. The scan also finds headers PDFium passes over, as inside strings
 * and stream data or before the file's %PDF, and a packed copy replaces those. What an object stream inside another stream's data has is
 * used only for a number the scan finds nowhere else. Numbers that no object stream has keep the engine's entry.
 */
function inspectionSetCompressed(bytes, xref, entries, compressed) {
  if (!compressed.length) return;
  const { candidates, objects } = inspectionRecoveryCandidateList(bytes);
  const data = inspectionStreamData(bytes, candidates);
  const start = inspectionHeaderOffset(bytes);
  let next = 0;
  const headers = entries.slice().sort((a, b) => a.offset - b.offset).filter(({ offset }) => {
    while (objects[next] < offset) next++;
    return offset >= start && objects[next] === offset && !inspectionIsInData(data, offset);
  });
  const found = {
    count: headers.length,
    numbers: Int32Array.from(headers, ({ objNum }) => objNum),
    generations: Uint16Array.from(headers, ({ genNum }) => genNum),
    offsets: Float64Array.from(headers, ({ offset }) => offset),
    streams: [],
  };
  const kept = new Map();
  const visible = [];
  for (const entry of compressed) {
    const { objNum, streamObjNum, streamOffset, indexInStream } = entry;
    if (inspectionIsInData(data, streamOffset)) kept.set(objNum, { type: "compressed", streamObjNum, indexInStream });
    else visible.push(entry);
  }
  let after = 0;
  let stream;
  for (const { objNum, streamObjNum, streamOffset, indexInStream } of visible.sort((a, b) => a.streamOffset - b.streamOffset)) {
    if (stream?.offset !== streamOffset) {
      while (found.offsets[after] <= streamOffset) after++;
      stream = { after, container: streamObjNum, numbers: [], offset: streamOffset };
      found.streams.push(stream);
    }
    stream.numbers[indexInStream] = objNum;
    kept.set(objNum, { type: "compressed", streamObjNum, indexInStream });
  }
  for (const [objNum, entry] of inspectionScannedEntries(found, new Set(kept.keys()))) kept.set(objNum, entry);
  // The document parser takes the last entry for a number, so each of these gets only one. The numbers stay in the order they were found.
  xref.objects.clear();
  const set = ({ objNum, genNum, offset }) => {
    const entry = kept.get(objNum);
    if (entry?.type === "compressed") xref.setCompressed(objNum, entry.streamObjNum, entry.indexInStream);
    else xref.set(objNum, entry?.generation ?? genNum, entry?.offset ?? offset);
  };
  entries.forEach(set);
  compressed.forEach(set);
}
/**
 * The objects packed in the object streams the scan found, as the engine extracts them, except that in an encrypted file
 * the streams are decrypted first, as the document parser decrypts them once the cross-references are rebuilt. The engine
 * read them before it had the encryption details, so in an encrypted file it read none. Objects read from a decrypted
 * stream are marked, because PDFium's rebuild reads object streams before it decrypts the file. Also works out the
 * recovered trailer keys, which the encryption details come from.
 */
function inspectionExtractObjectStreams(parser, xref, entries) {
  const streams = [];
  const failed = new Map();
  for (const entry of entries) {
    const warnings = parser.warnings.length;
    const stream = parser.parseFullObjectAt(entry.offset, entry.objNum, entry.genNum);
    if (parser.warnings.length > warnings) failed.set(entry, parser.warnings.pop());
    if (stream?.getName("Type")?.value === "ObjStm") streams.push({ entry, stream });
  }
  const bytes = parser.data;
  inspectionRecoveryTrailer = inspectionRecoveredTrailerKeys(bytes, inspectionRecoveryCandidateList(bytes));
  const warnings = parser.warnings.length;
  const { handler: security, encryptNumber } = (streams.length && inspectionRecoverySecurity(parser, xref, inspectionRecoveryTrailer)) || {};
  const unlocked = security?.isAuthenticated === true;
  inspectionRecoveryLocked = streams.length > 0 && inspectionRecoveryTrailer.has("Encrypt") && !unlocked;
  const compressed = [];
  const recovered = new Map();
  inspectionRecoveredStreams.set(parser.scanner, recovered);
  for (const { entry, stream } of streams) {
    try {
      // Data that is cut off or damaged fails here, though the document parser keeps it: its objects would replace whole earlier copies.
      const data = unlocked && security.shouldEncryptStream("ObjStm") ? security.decryptStream(stream.data, entry.objNum, entry.genNum) : stream.data;
      // When the file's stream filter is /Identity the data is unchanged, and PDFium reads such a stream as an unencrypted one.
      const decrypted = data !== stream.data;
      // A stream's own crypt filter may say otherwise, and what its parameters refer to can't be looked up yet, so it counts as unreadable.
      if (decrypted && inspectionFilterNames(stream).includes('Crypt')) throw new Error('Unsupported inspection stream filter: /Crypt');
      const plain = decrypted ? new PdfStream(stream, data) : stream;
      const objectStreamParser = new ObjectStreamParser(plain);
      try {
        objectStreamParser.parse();
      } finally {
        const message = inspectionShortRowMessage(plain);
        if (message) inspectionStructureShortRows.set(inspectionObjectStart(bytes, entry.offset), { kind: 'object', message, objectNumber: entry.objNum });
      }
      if (decrypted) inspectionRecoveryDecrypted = inspectionCountStream(inspectionRecoveryDecrypted, entry.objNum, entry.genNum);
      const count = objectStreamParser.objectCount;
      for (let i = 0; i < count; i++) try {
        const objNum = objectStreamParser.getObjectNumber(i);
        const obj = inspectionPackedObject(objectStreamParser, i)?.object ?? null;
        if (objNum === null) continue;
        // The document parser looks /Encrypt up by number in the rebuilt cross-references, so an entry here would leave
        // the file locked whatever the password.
        if (objNum === encryptNumber) {
          parser.warnings.push("Object " + objNum + " in object stream " + entry.objNum + " is ignored: the encryption dictionary has its number");
          continue;
        }
        compressed.push({ objNum, genNum: 0, streamObjNum: entry.objNum, streamOffset: entry.offset, indexInStream: i, dict: obj instanceof PdfDict ? obj : null, decrypted });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        parser.warnings.push("Failed to extract object at index " + i + " from stream " + entry.objNum + ": " + message);
      }
      if (!security) recovered.set(stream.data.byteOffset, objectStreamParser);
    } catch {
      inspectionRecoveryUnread = inspectionCountStream(inspectionRecoveryUnread, entry.objNum, entry.genNum);
    }
  }
  inspectionSetCompressed(bytes, xref, entries, compressed);
  // The document parser keeps the last entry in xref for each object number, whatever its generation. A number that no object stream
  // has can have several, in the order the scan first found each generation. A packed copy has no offset.
  const kept = new Map();
  for (const [key, { offset }] of xref.entries()) {
    const [objNum, genNum] = key.split(" ").map(Number);
    kept.set(objNum, { offset, genNum });
  }
  // These need the packed objects, but come before the warnings about them.
  const packedWarnings = parser.warnings.splice(warnings);
  inspectionBrokenObjectWarnings(parser, entries, failed, inspectionRecoveryCandidateList(bytes), kept);
  for (const warning of packedWarnings) parser.warnings.push(warning);
  return compressed;
}
function inspectionRecoveryStream(offset, result, scanner) {
  inspectionRecoveryStreams.push({ start: offset, end: result.end ?? scanner.position });
}
function inspectionIsDelimiter(byte) {
  return [0, 9, 10, 12, 13, 32, 37, 40, 41, 47, 60, 62, 91, 93, 123, 125].includes(byte);
}
function inspectionWordIs(bytes, start, end, word) {
  if (end - start !== word.length) return false;
  for (let i = 0; i < word.length; i++) if (bytes[start + i] !== word.charCodeAt(i)) return false;
  return true;
}
function inspectionIsInteger(bytes, start, end) {
  for (let i = start; i < end; i++) if (bytes[i] < 48 || bytes[i] > 57) return false;
  return end > start;
}
/** The offset after a literal string that starts at at, honouring nested parentheses and escapes. Past the end when it never closes. */
function inspectionSkipString(bytes, at) {
  let depth = 0;
  while (at < bytes.length) {
    const byte = bytes[at++];
    if (byte === 92) at++;
    else if (byte === 40) depth++;
    else if (byte === 41 && --depth === 0) return at;
  }
  return bytes.length + 1;
}
/** Where each "N G obj" header inside a hex string starts. Comments and literal strings don't count. */
function inspectionHeadersIn(bytes, start, end) {
  const headers = [];
  for (let at = start; at < end; at++) {
    if (bytes[at] === 37) while (at < end && bytes[at] !== 10 && bytes[at] !== 13) at++;
    else if (bytes[at] === 40) at += inspectionSkipString(bytes.subarray(at, end), 0) - 1;
    if (bytes[at] !== 111 || at + 3 > end || !inspectionWordIs(bytes, at, at + 3, "obj")) continue;
    if (at + 3 < bytes.length && !inspectionIsDelimiter(bytes[at + 3])) continue;
    // Back over the generation and then the object number, each with whitespace after it.
    let header = at;
    for (let i = 0; i < 2 && header !== -1; i++) {
      let last = header;
      while (last > start && isWhitespace$3(bytes[last - 1])) last--;
      let first = last;
      while (first > start && bytes[first - 1] >= 48 && bytes[first - 1] <= 57) first--;
      header = last < header && first < last ? first : -1;
    }
    if (header !== -1 && isWhitespace$3(bytes[header - 1])) headers.push(header);
  }
  return headers;
}
/** Stream ranges sorted by start, each with the furthest end reached so far, so a lookup is one binary search. */
function inspectionStreamIndex(streams) {
  const ranges = streams.slice().sort((a, b) => a.start - b.start);
  let furthest = 0;
  for (const range of ranges) furthest = range.furthest = Math.max(furthest, range.end);
  return ranges;
}
/** The furthest end of a parsed stream object that covers an offset, or -1. */
function inspectionStreamCovering(ranges, offset) {
  let low = 0;
  let high = ranges.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (ranges[middle].start < offset) low = middle + 1;
    else high = middle - 1;
  }
  return high >= 0 && ranges[high].furthest > offset ? ranges[high].furthest : -1;
}
/** Where the data of a stream whose keyword ends at at stops: the parsed object's end, else after the next endstream. */
function inspectionStreamEnd(bytes, ranges, at) {
  const end = inspectionStreamCovering(ranges, at);
  if (end !== -1) return end;
  for (let next = bytes.indexOf(101, at); next !== -1; next = bytes.indexOf(101, next + 1)) {
    if (inspectionWordIs(bytes, next, next + 9, "endstream")) return next + 9;
  }
  return bytes.length;
}
/** The integer whose digits start at start, or -1 past 10 digits. */
function inspectionIntegerAt(bytes, start) {
  let value = 0;
  for (let at = start; at < bytes.length && bytes[at] >= 48 && bytes[at] <= 57; at++) {
    if (at - start === 10) return -1;
    value = value * 10 + bytes[at] - 48;
  }
  return value;
}
/** Thrown when a pass over a file reads more than it may. */
const INSPECTION_SCAN_LIMIT = new Error('The scan reached its limit');
/** What a limited rebuild scan counts for each byte it parses or decodes. */
const INSPECTION_PARSED_BYTE_STEPS = 8;
/** What a limited rebuild scan counts for each stream it decodes, however short. */
const INSPECTION_DECODE_STEPS = 2000;
/**
 * What a tokeniser reads as file structure, as PDFium's rebuild does: the offset of each "trailer" keyword, and each stream
 * object as the span from its "N G obj" to its "stream" keyword, which may be a cross-reference stream. Comments, strings,
 * names, dictionaries, arrays and stream data don't count. A nesting count resets at each obj, endobj and stream, so an
 * unclosed dictionary can't hide the rest of the file. bodies has the trailers that come first after an "N G obj", which PDFium's
 * rebuild takes for the object's body. irregular says PDFium may split the file into other objects: an "obj" has no plain "N G"
 * before it, an object starts before the one around it ends, one ends inside an array or dictionary, one of those, a string or a
 * hex string never closes, a brace or closing parenthesis stands alone, or a word or a name has a byte only PDFium takes for
 * whitespace. The optional visitor sees each "N G obj" header, at any nesting depth, and each stream object, in file order.
 * Throws INSPECTION_SCAN_LIMIT past maxSyntax bytes outside stream data. Reads from the offset in from. bounds has where each object
 * starts, and each header inside a hex string, which can't hold one, so the string was cut off before it. suspects says for each
 * bound whether that object may run past the next one: one with only a header before the next header, one with such a hex string,
 * or one with a string that never closes. objects has the headers PDFium's rebuild is sure to find. It can read one as
 * part of the object before it when that is cut off, or is a stream without an endobj.
 */
function inspectionFileStructure(bytes, ranges, visit, maxSyntax = Infinity, from = 0) {
  const trailers = [];
  const streams = [];
  const objects = [];
  const bounds = [];
  const suspects = [];
  const bodies = new Set();
  let irregular = false;
  let depth = 0;
  let at = from;
  // Whether the last token was "obj", and whether an object it started is still open.
  let header = false;
  let open = false;
  // Whether PDFium may read the next header as part of an object that hasn't ended.
  let missed = false;
  // Starts of the integer tokens just read, of an integer straight after a header, and of the object being read.
  let integers = [];
  let afterHeader = -1;
  let object = -1;
  let streamBytes = from;
  while (at < bytes.length) {
    if (at - streamBytes > maxSyntax) throw INSPECTION_SCAN_LIMIT;
    const byte = bytes[at];
    if (byte === 37) {
      while (at < bytes.length && bytes[at] !== 10 && bytes[at] !== 13) at++;
      continue;
    }
    if (byte === 41 || byte === 123 || byte === 125) {
      irregular = true;
      integers = [];
    }
    if (inspectionIsDelimiter(byte) && ![40, 47, 60, 62, 91, 93].includes(byte)) {
      at++;
      continue;
    }
    const body = header;
    header = false;
    if (byte === 40) {
      at = inspectionSkipString(bytes, at);
      if (at >= bytes.length) irregular = true;
      if (at > bytes.length) suspects[bounds.length - 1] = true;
    } else if (byte === 60 && bytes[at + 1] === 60) {
      depth++;
      at += 2;
    } else if (byte === 60) {
      const start = at;
      while (at < bytes.length && bytes[at] !== 62) at++;
      if (at >= bytes.length) irregular = true;
      // Only recovery uses the bounds, and it has no visitor.
      for (const hidden of visit ? [] : inspectionHeadersIn(bytes, start, at)) {
        suspects[bounds.length - 1] = true;
        bounds.push(hidden);
      }
      if (at >= bytes.length) suspects[bounds.length - 1] = true;
      at++;
    } else if (byte === 62 && bytes[at + 1] === 62) {
      depth = Math.max(0, depth - 1);
      at += 2;
    } else if (byte === 91 || byte === 93) {
      depth = byte === 91 ? depth + 1 : Math.max(0, depth - 1);
      at++;
    } else if (byte === 62) {
      at++;
    } else if (byte === 47) {
      at++;
      while (at < bytes.length && !inspectionIsDelimiter(bytes[at])) {
        if (bytes[at] === 0x80 || bytes[at] === 0xff) irregular = true;
        at++;
      }
    } else {
      const start = at;
      while (at < bytes.length && !inspectionIsDelimiter(bytes[at])) {
        if (bytes[at] === 0x80 || bytes[at] === 0xff) irregular = true;
        at++;
      }
      if (inspectionIsInteger(bytes, start, at)) {
        integers = [integers[integers.length - 1] ?? -1, start];
        if (body) afterHeader = start;
        continue;
      }
      if (inspectionWordIs(bytes, start, at, "obj")) {
        if (integers[0] >= 0) {
          if (integers[0] === afterHeader) suspects[bounds.length - 1] = true;
          if (integers[0] === afterHeader || depth > 0) missed = true;
          if (!missed) objects.push(integers[0]);
          bounds.push(integers[0]);
        }
        if (visit && integers[0] >= 0) visit.object(integers[0], inspectionIntegerAt(bytes, integers[0]), inspectionIntegerAt(bytes, integers[1]));
        object = depth === 0 && integers[0] >= 0 ? integers[0] : -1;
        if (open || depth > 0 || !(integers[0] >= 0)) irregular = true;
        header = true;
        open = true;
        depth = 0;
      } else if (inspectionWordIs(bytes, start, at, "endobj")) {
        if (depth > 0) irregular = true;
        open = false;
        missed = false;
        object = -1;
        depth = 0;
      } else if (inspectionWordIs(bytes, start, at, "stream")) {
        if (object !== -1) streams.push({ offset: object, end: start });
        if (visit && object !== -1) visit.stream(object, start);
        if (depth > 0) irregular = true;
        object = -1;
        depth = 0;
        streamBytes -= at;
        at = inspectionStreamEnd(bytes, ranges, at);
        streamBytes += at;
        // The end of a parsed stream object is after its endobj, when it has one.
        open = !inspectionWordIs(bytes, at - 6, at, "endobj");
        missed = open;
      } else if (depth === 0 && inspectionWordIs(bytes, start, at, "trailer")) {
        trailers.push(start);
        if (body) bodies.add(start);
      }
    }
    integers = [];
  }
  return { trailers, bodies, streams, objects, bounds, suspects, irregular: irregular || depth > 0 };
}
/**
 * The object a bounded parser reads at start, after skipping tokens, read leniently. Throws when even that fails. onRead gets how many
 * bytes it read, either way.
 */
function inspectionLenientParse(bytes, start, end, skip, onWarning = () => {}, onRead = () => {}) {
  const scanner = new Scanner(bytes.subarray(start, end));
  const reader = new TokenReader(scanner);
  for (let i = 0; i < skip; i++) reader.nextToken();
  const parser = new ObjectParser(reader);
  parser.recoveryMode = true;
  parser.onWarning = onWarning;
  try {
    return parser.parseObject();
  } finally {
    onRead(scanner.position);
  }
}
/** The dictionary a bounded parser reads at start, after skipping tokens, read leniently. */
function inspectionDictAt(bytes, start, end, skip, onRead, onWarning) {
  try {
    const result = inspectionLenientParse(bytes, start, end, skip, onWarning, onRead);
    return result?.object instanceof PdfDict ? result.object : null;
  } catch {
    return null;
  }
}
const INSPECTION_CORRUPTED = / appears corrupted or truncated$/;
/** Corrupted objects listed one by one when the strict parse accepted them. One more warning counts the rest. */
const INSPECTION_MAX_CUT_OFF_WARNINGS = 100;
/** Whether the string that is an object's value never closes. The parser reads one to the end without a warning. */
function inspectionStringOpen(bytes, format) {
  const reader = new TokenReader(new Scanner(bytes));
  for (let i = 0; i < 3; i++) reader.nextToken();
  const { position } = reader.nextToken();
  return format === "hex" ? bytes.indexOf(62, position) === -1 : inspectionSkipString(bytes, position) > bytes.length;
}
/**
 * How the object at start is broken, from a lenient parse up to end, the next bound: "failed" when the document parser can't read it
 * either, or "open" when it has no value before the next header or the trailer, leaves an array, dictionary or string open, or
 * reaches stream data. reason is why the strict parse rejected it, if it did.
 */
function inspectionBrokenObject(bytes, start, end, reason) {
  let open = false;
  try {
    const result = inspectionLenientParse(bytes, start, end, 3, (message) => {
      if (message.startsWith("Unterminated ")) open = true;
    });
    if (!result) return end === bytes.length ? "failed" : "open";
    if (result.hasStream) return reason && (reason.startsWith("Stream has no ") ? "failed" : "open");
    if (result.object === PdfNull.instance && /^Unexpected keyword: (?:trailer|xref|startxref)$/.test(reason)) open = true;
    return open || (result.object instanceof PdfString && inspectionStringOpen(bytes.subarray(start, end), result.object.format)) ? "open" : undefined;
  } catch {
    return "failed";
  }
}
/**
 * Warns about each scanned object the strict parse rejected (in failed, with the reason), and says "appears corrupted or
 * truncated", in the engine's words, about each object inspectionBrokenObject finds broken. The engine says that only while
 * it searches for a catalogue, so it misses objects after the first one, and all of them when a trailer gives the
 * catalogue. The strict parse also accepts an object cut off before the next one: "14 0 obj 15 0 obj" reads as the number
 * 15, and a hex string runs on to the next ">". So the objects marked in suspects are checked too. Only a header the tokenising
 * pass found (in bounds, in file order) is checked. That pass skips strings, comments and stream data, so text such as
 * "(5 0 obj)" is neither checked nor cuts a readable object short. Each check reads up to the next bound, so a malformed
 * object can't make every check read to the end of the file. An object in suspects isn't checked when another copy replaces it:
 * kept has the offset and generation of the copy the document parser uses for each object number. PDFium doesn't replace a copy
 * with one of a lower generation, so it may still read the one that is cut off.
 */
function inspectionBrokenObjectWarnings(parser, entries, failed, { bounds, suspects }, kept) {
  let cutOff = 0;
  for (const entry of entries) {
    const reason = failed.get(entry);
    const copy = kept.get(entry.objNum);
    if (reason === undefined && copy.offset !== entry.offset && copy.genNum >= entry.genNum) continue;
    let low = 0;
    let high = bounds.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (bounds[middle] <= entry.offset) low = middle + 1;
      else high = middle;
    }
    // The engine's byte scan also finds "N G obj" inside strings and stream data, which is no object at all.
    const real = bounds[low - 1] === entry.offset;
    if (reason === undefined && !(real && suspects[low - 1])) continue;
    const name = "Object " + entry.objNum + " " + entry.genNum;
    const broken = real ? inspectionBrokenObject(parser.data, entry.offset, bounds[low] ?? parser.data.length, reason) : undefined;
    // The document parser says "Failed to parse object" too when it can't read the object. Issues lists the same text once.
    if (reason !== undefined) parser.warnings.push((broken === "failed" ? "Failed to parse object " + entry.objNum + " " + entry.genNum : name) + ": " + reason);
    if (broken && (reason !== undefined || ++cutOff <= INSPECTION_MAX_CUT_OFF_WARNINGS)) parser.warnings.push(name + " appears corrupted or truncated");
  }
  const left = cutOff - INSPECTION_MAX_CUT_OFF_WARNINGS;
  if (left > 0) parser.warnings.push("Corrupted or truncated objects not listed: " + left.toLocaleString("en-US") + " more " + (left === 1 ? "object runs" : "objects run") + " into the next one.");
}
/** A trailer candidate's dictionary, or null: a trailer dictionary, or a cross-reference stream's dictionary. */
function inspectionCandidateDict(bytes, candidate, onRead, onWarning) {
  if (candidate.kind === "trailer") return inspectionDictAt(bytes, candidate.offset + 7, Math.min(bytes.length, candidate.offset + 7 + INSPECTION_MAX_TRAILER_BYTES), 0, onRead, onWarning);
  const dict = inspectionDictAt(bytes, candidate.offset, candidate.end, 3, onRead, onWarning);
  return dict?.getName("Type")?.value === "XRef" ? dict : null;
}
/**
 * The dictionaries the recovered cross-references give each object number, read once each. An uncompressed object is read
 * only up to the next object the scan found, so a malformed one can't make every check read to the end of the file.
 */
function inspectionRecoveredDicts(bytes, xref, compressedEntries) {
  const byNumber = new Map();
  for (const [key, entry] of xref.entries()) {
    const [objectNumber, generation] = key.split(" ").map(Number);
    byNumber.set(objectNumber, { entry, generation });
  }
  const offsets = [...new Set([...byNumber.values()].filter(({ entry }) => entry.type === "uncompressed").map(({ entry }) => entry.offset))].sort((a, b) => a - b);
  const nextOffset = (offset) => {
    let low = 0;
    let high = offsets.length - 1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      if (offsets[middle] <= offset) low = middle + 1;
      else high = middle - 1;
    }
    return low < offsets.length ? offsets[low] : bytes.length;
  };
  const dicts = new Map();
  return {
    generation: (objectNumber) => byNumber.get(objectNumber)?.generation,
    dict(objectNumber) {
      if (dicts.has(objectNumber)) return dicts.get(objectNumber);
      const found = byNumber.get(objectNumber);
      let dict = null;
      if (found?.entry.type === "uncompressed") dict = inspectionDictAt(bytes, found.entry.offset, nextOffset(found.entry.offset), 3);
      for (let i = compressedEntries.length - 1; found?.entry.type === "compressed" && i >= 0; i--) {
        const entry = compressedEntries[i];
        if (entry.streamObjNum === found.entry.streamObjNum && entry.indexInStream === found.entry.indexInStream) {
          dict = entry.dict;
          break;
        }
      }
      dicts.set(objectNumber, dict);
      return dict;
    },
    decrypted(objectNumber) {
      const found = byNumber.get(objectNumber);
      for (let i = compressedEntries.length - 1; found?.entry.type === "compressed" && i >= 0; i--) {
        const entry = compressedEntries[i];
        if (entry.streamObjNum === found.entry.streamObjNum && entry.indexInStream === found.entry.indexInStream) return entry.decrypted === true;
      }
      return false;
    },
  };
}
/**
 * Whether an object number, looked up as PDFium does without its generation, is a usable root: a dictionary whose /Pages
 * is a dictionary or points to one. PDFium opens one without /Type /Catalog and refuses any other.
 */
function inspectionRecoveredRootCheck(dicts, objectNumber) {
  const generation = dicts.generation(objectNumber);
  if (generation === undefined) return { reason: "missing" };
  let pages = dicts.dict(objectNumber)?.get("Pages");
  if (pages instanceof PdfRef) pages = dicts.dict(pages.objectNumber);
  return pages instanceof PdfDict ? { generation } : { reason: "not-catalog" };
}
/**
 * How PDFium's rebuild, which reads object streams before it decrypts the file, reads a root that the recovered
 * cross-references take from a decrypted object stream, or whose /Pages they take from one: "unusable" when PDFium then
 * has no usable root and doesn't open the file, "other" when it reads another copy. Undefined when neither object comes
 * from a decrypted object stream.
 */
function inspectionEncryptedRoot(bytes, dicts, entries, compressedEntries, objectNumber) {
  const pages = dicts.dict(objectNumber)?.get("Pages");
  if (!dicts.decrypted(objectNumber) && !(pages instanceof PdfRef && dicts.decrypted(pages.objectNumber))) return undefined;
  const xref = new RecoveredXRef();
  for (const entry of entries) xref.set(entry.objNum, entry.genNum, entry.offset);
  const compressed = compressedEntries.filter((entry) => !entry.decrypted);
  inspectionSetCompressed(bytes, xref, entries, compressed);
  return inspectionRecoveredRootCheck(inspectionRecoveredDicts(bytes, xref, compressed), objectNumber).reason ? "unusable" : "other";
}
/**
 * The root for a recovered file: the /Root of the last readable trailer, as PDFium does, then of earlier trailers, then
 * the engine's choice, the first catalogue the scan found. Trailer keywords and cross-reference stream dictionaries both
 * count, in file order. Candidates are read newest first and each object at most once. When none gives a root in an
 * encrypted file that couldn't be decrypted, as without its password, the /Root of the last readable trailer is taken
 * unchecked: the object streams that may hold the catalogue couldn't be read, and the file opens locked until the
 * password is given.
 */
function inspectionRecoveredRoot(parser, xref, entries, compressedEntries) {
  const bytes = parser.data;
  const list = inspectionRecoveryCandidateList(bytes);
  const candidates = list.candidates;
  const dicts = inspectionRecoveredDicts(bytes, xref, compressedEntries);
  const checks = new Map();
  let read = 0;
  let unchecked = null;
  inspectionRecovery = { source: "scan", rejected: null, limited: false };
  for (let i = candidates.length - 1; i >= 0; i--) {
    const candidate = candidates[i];
    const root = inspectionCandidateAt(bytes, list, i)?.getRef("Root");
    // Stream objects that aren't cross-reference streams, the usual case, cost only their dictionary.
    if (candidate.kind === "stream" && !root) continue;
    if (++read > INSPECTION_MAX_RECOVERY_TRAILERS) {
      inspectionRecovery.limited = true;
      break;
    }
    if (!root) continue;
    if (!checks.has(root.objectNumber)) checks.set(root.objectNumber, inspectionRecoveredRootCheck(dicts, root.objectNumber));
    const check = checks.get(root.objectNumber);
    if (check.reason) {
      unchecked ??= { root, candidate };
      if (inspectionRecovery.rejected) inspectionRecovery.rejected.count++;
      else inspectionRecovery.rejected = { count: 1, offset: candidate.offset, kind: candidate.kind, root: root.objectNumber + " " + root.generation, reason: check.reason };
      continue;
    }
    inspectionRecovery.source = "trailer";
    inspectionRecovery.trailer = { offset: candidate.offset, kind: candidate.kind };
    // PDFium uses the last readable trailer's /Root or doesn't open the file, so only that one is compared.
    const encrypted = inspectionRecovery.rejected ? undefined : inspectionEncryptedRoot(bytes, dicts, entries, compressedEntries, root.objectNumber);
    if (encrypted) inspectionRecovery.encryptedRoot = encrypted;
    return PdfRef.of(root.objectNumber, check.generation);
  }
  const warnings = parser.warnings.length;
  // A packed catalogue that another copy replaced isn't the object its number leads to.
  const used = compressedEntries.filter(({ objNum, streamObjNum, indexInStream }) => {
    const entry = xref.getEntry(objNum, 0);
    return entry?.streamObjNum === streamObjNum && entry.indexInStream === indexInStream;
  });
  let root = parser.findRoot(entries, used);
  // Without this, a file whose only catalogue is a replaced copy wouldn't open. entries has no root, so they aren't read again.
  if (!root && used.length < compressedEntries.length) {
    parser.warnings.pop();
    root = parser.findRoot([], compressedEntries);
  }
  // inspectionBrokenObjectWarnings has already listed most of the objects the engine finds corrupted.
  const listed = new Set(parser.warnings.slice(0, warnings).filter((warning) => INSPECTION_CORRUPTED.test(warning)));
  for (const warning of parser.warnings.splice(warnings)) {
    if (warning === "No Catalog found, using Pages object as root") inspectionRecovery.source = "pages";
    if (!listed.has(warning)) parser.warnings.push(warning);
  }
  if (root || !unchecked || !inspectionRecoveryLocked || !inspectionRecoveryUnread) return root;
  inspectionRecovery = { source: "trailer", rejected: null, limited: inspectionRecovery.limited, trailer: { offset: unchecked.candidate.offset, kind: unchecked.candidate.kind } };
  return PdfRef.of(unchecked.root.objectNumber, dicts.generation(unchecked.root.objectNumber) ?? unchecked.root.generation);
}
function inspectionRecoveryReport() {
  return inspectionRecovery && {
    ...inspectionRecovery,
    unreadStreams: inspectionRecoveryUnread && { ...inspectionRecoveryUnread },
    decryptedStreams: inspectionRecoveryDecrypted && { ...inspectionRecoveryDecrypted },
    trailerKeys: INSPECTION_RECOVERED_TRAILER_KEYS.filter((key) => inspectionRecoveryTrailerSources.has(key)).map((key) => ({ key, ...inspectionRecoveryTrailerSources.get(key) })),
  };
}
/** PDFium's highest object number. Its rebuild skips headers above it. */
const INSPECTION_MAX_READER_OBJECT_NUMBER = 24 * 1024 * 1024;
/**
 * The entries PDFium's cross-reference rebuild gives, and the /Root it reads afterwards. entries(numbers) works out those of the
 * numbers in a set, without reading the file again. In file order, each "N G obj" replaces the entry for N unless that has a higher generation, and an object stream then adds its
 * contents as compressed entries, which replace neither an entry with a non-zero generation nor one for an object stream.
 * The last trailer or cross-reference stream dictionary with a /Root gives root: where that dictionary starts, and the object
 * /Root refers to, or null when it isn't a reference, as PDFium then has no catalogue. PDFium may pass over one with unusual syntax.
 * objectStream(number, offset) gives the parsed object stream that starts at offset, or null. objectStream is null when the
 * file's object streams are encrypted:
 * PDFium rebuilds the cross-references before it decrypts the file, so it finds no objects in them, and the result says
 * whether the scan passed any over. encryptedStreams counts those it is sure PDFium reads nothing from. irregular says PDFium's scan may find other objects than this one. The scan reads the file once; past a limit it stops adding entries and says which
 * limit it reached, and after an object stream it can't read it decodes no more. With limits.steps, it passes over one with several filters or a predictor that hasn't been decoded before. Object streams it decodes
 * count towards the document's decoded-data total only while it runs. It gives null when it takes more than limits.steps, if set.
 */
function inspectionRebuildScan(bytes, ranges, objectStream, limits) {
  const found = {
    count: 0,
    numbers: new Int32Array(limits.headers),
    generations: new Uint16Array(limits.headers),
    offsets: new Float64Array(limits.headers),
    streams: [],
  };
  const limited = [];
  const decodedBefore = inspectionDecodedBytes;
  let headers = 0;
  let streamsRead = 0;
  let decoding = true;
  let skippedStreams = false;
  let encryptedStreams = 0;
  let current = null;
  const reachLimit = (limit) => { if (!limited.includes(limit)) limited.push(limit); };
  const { steps = Infinity } = limits;
  let spent = 0;
  // Parsing and decoding take several times as long for a byte as the pass over the file. A trailer's length isn't known until
  // it is parsed, but no more than INSPECTION_MAX_TRAILER_BYTES of it are.
  const spend = (count, each = INSPECTION_PARSED_BYTE_STEPS) => {
    spent += count * each;
    if (spent > steps) throw INSPECTION_SCAN_LIMIT;
  };
  // Decodes a stream within the steps left, before anything is made from what it inflates to.
  const spendOnData = (stream) => {
    if (steps === Infinity || inspectionObjectStreamCache.has(stream)) return;
    if (!inspectionDecodedCache.has(stream)) {
      spend(INSPECTION_DECODE_STEPS, 1);
      spend(stream.data.length);
    }
    const data = inspectionDecodeWithin(stream, steps - spent);
    if (!data) throw INSPECTION_SCAN_LIMIT;
    spend(data.length, 1);
    spend(inspectionIndexBytes(stream, data));
  };
  const readObjectStream = (number, offset) => {
    if (++streamsRead > limits.objectStreams) return reachLimit('objectStreams');
    if (inspectionDecodedBytes - decodedBefore > limits.decodedBytes) return reachLimit('decodedBytes');
    try {
      const stream = objectStream(number, offset);
      if (!stream) throw new Error('Not a stream');
      if (steps < Infinity && !inspectionDecodedCache.has(stream) && !inspectionDecodesOnce(stream)) return reachLimit('filters');
      spendOnData(stream);
      return Float64Array.from(inspectionObjectStreamParser(stream).index, (item) => item.objNum);
    } catch (error) {
      if (error === INSPECTION_SCAN_LIMIT) throw error;
      // A decode that fails at a size limit has already inflated up to it without counting, so the scan stops decoding
      // rather than pay that again for each stream. PDFium may read a stream the inspector can't, so its contents are
      // unknown rather than empty.
      decoding = false;
      reachLimit(/inspection limit|decoded-data limit/.test(String(error?.message)) ? 'decodedBytes' : 'unreadable');
    }
  };
  const visit = {
    object(offset, number, generation) {
      current = null;
      if (number < 0 || generation < 0 || number > INSPECTION_MAX_READER_OBJECT_NUMBER) return;
      if (++headers > limits.headers) return reachLimit('headers');
      current = { offset, number };
      found.numbers[found.count] = number;
      found.generations[found.count] = generation;
      found.offsets[found.count] = offset;
      found.count++;
    },
    stream(offset, keywordStart) {
      if (current?.offset !== offset) return;
      const container = current.number;
      if ((objectStream && !decoding) || !inspectionMayName(bytes, offset, keywordStart, "ObjStm")) return;
      spend(keywordStart - offset);
      const dict = inspectionDictAt(bytes, offset, keywordStart, 3);
      if (dict?.getName('Type')?.value !== 'ObjStm') return;
      if (!objectStream) {
        skippedStreams = true;
        if (!inspectionMayBePlain(bytes, keywordStart, dict)) encryptedStreams++;
        return;
      }
      const numbers = readObjectStream(container, offset);
      if (numbers) found.streams.push({ after: found.count, container, numbers, offset });
    },
  };
  let root;
  let irregular = false;
  try {
    // PDFium's rebuild starts at the header.
    const structure = inspectionFileStructure(bytes, inspectionStreamIndex(ranges), visit, steps, inspectionHeaderOffset(bytes));
    const candidates = [
      ...structure.trailers.filter((offset) => !structure.bodies.has(offset)).map((offset) => ({ offset, kind: "trailer" })),
      ...structure.streams.map(({ offset, end }) => ({ offset, end, kind: "stream" })),
    ].sort((a, b) => a.offset - b.offset);
    irregular = structure.irregular;
    let read = 0;
    for (let i = candidates.length - 1; i >= 0 && !root; i--) {
      const { end, kind, offset } = candidates[i];
      if (kind === "stream") {
        if (!inspectionMayName(bytes, offset, end, "Root")) continue;
        spend(end - offset);
      }
      let trailerBytes = 0;
      const dict = inspectionCandidateDict(bytes, candidates[i], (count) => { if (kind === "trailer") trailerBytes = count; });
      spend(trailerBytes);
      const named = dict?.has("Root") === true;
      if (candidates[i].kind === "stream" && !named) continue;
      if (++read > INSPECTION_MAX_RECOVERY_TRAILERS) {
        reachLimit('trailers');
        break;
      }
      if (!named) continue;
      const ref = dict.getRef("Root");
      root = { offset: candidates[i].offset, ref: ref ? { objectNumber: ref.objectNumber, generation: ref.generation } : null };
    }
  } catch (error) {
    if (error === INSPECTION_SCAN_LIMIT) return null;
    throw error;
  } finally {
    inspectionDecodedBytes = decodedBefore;
  }
  const objectStreams = found.streams.map(({ container, offset }) => ({ objectNumber: container, offset }));
  return { entries: (numbers) => inspectionScannedEntries(found, numbers), objectStreams, encryptedStreams, root, limited, skippedStreams, irregular };
}
/** How much of the index of an object stream says whether it is plain. */
const INSPECTION_PLAIN_INDEX_BYTES = 64;
/**
 * Whether PDFium may read the object stream at a keyword without decrypting it. Encrypted data seldom starts as Flate data does, and
 * seldom has an index of only printable characters. With other filters the data doesn't say.
 */
function inspectionMayBePlain(bytes, keywordStart, dict) {
  const lineEnd = keywordStart + "stream".length;
  if (bytes[lineEnd] !== 10 && bytes[lineEnd] !== 13) return true;
  const start = lineEnd + (bytes[lineEnd] === 13 && bytes[lineEnd + 1] === 10 ? 2 : 1);
  const filter = dict.get("Filter");
  if (!filter) {
    const first = dict.get("First");
    if (!(first instanceof PdfNumber)) return true;
    const index = bytes.subarray(start, start + Math.min(Math.max(first.value, 0), INSPECTION_PLAIN_INDEX_BYTES));
    return index.every((byte) => (byte >= 32 && byte < 127) || byte === 0 || (byte >= 9 && byte <= 13));
  }
  const only = filter instanceof PdfArray && filter.length === 1 ? filter.at(0) : filter;
  if (!(only instanceof PdfName) || !["FlateDecode", "Fl"].includes(only.value)) return true;
  return (bytes[start] & 15) === 8 && (bytes[start] * 256 + bytes[start + 1]) % 31 === 0;
}
/**
 * Whether a stream's decoded length says what decoding it takes. A chain of filters can inflate to much more on the way, and a
 * predictor takes longer for short rows.
 */
function inspectionDecodesOnce(stream) {
  const filter = stream.get('Filter');
  return !stream.has('DecodeParms') && !(filter?.type === 'array' && filter.length > 1);
}
/** Whether a dictionary's text can have a name in it, as it is or with an escaped character. */
function inspectionMayName(bytes, start, end, name) {
  const first = name.charCodeAt(0);
  for (let at = start; at < end; at++) {
    if (bytes[at] === 0x23 || (bytes[at] === first && inspectionWordIs(bytes, at, at + name.length, name))) return true;
  }
  return false;
}
/**
 * The index of the first object PDFium takes from each of a scan's object streams, in file order, or -1. From then on it keeps the
 * stream's own number from being replaced by a packed object, even one in the same stream. Each depends on the generations and streams of all numbers before it.
 */
function inspectionAcceptedStreams(found) {
  if (!found.streams.length) return [];
  let highest = 0;
  for (let at = 0; at < found.count; at++) highest = Math.max(highest, found.numbers[at]);
  const generations = new Uint16Array(highest + 1);
  const objectStreams = new Uint8Array(highest + 1);
  let at = 0;
  return found.streams.map(({ after, container, numbers }) => {
    for (; at < after; at++) {
      const number = found.numbers[at];
      if (found.generations[at] >= generations[number]) generations[number] = found.generations[at];
    }
    const first = numbers.findIndex((number) => number > 0 && number <= INSPECTION_MAX_READER_OBJECT_NUMBER && !(generations[number] > 0) && !objectStreams[number]);
    if (first >= 0) objectStreams[container] = 1;
    return first;
  });
}
/**
 * The entries a rebuild scan leaves the numbers in tracked with. found lists its headers in file order, and its object streams with
 * how many headers come before their contents.
 */
function inspectionScannedEntries(found, tracked) {
  const entries = new Map();
  const objectStreams = new Set();
  found.accepted ??= inspectionAcceptedStreams(found);
  let next = 0;
  const addPacked = (after) => {
    for (; found.streams[next]?.after === after; next++) {
      const { container, numbers } = found.streams[next];
      const first = found.accepted[next];
      numbers.forEach((number, index) => {
        if (first >= 0 && index > first) objectStreams.add(container);
        if (!tracked.has(number) || entries.get(number)?.generation > 0 || objectStreams.has(number)) return;
        entries.set(number, { type: 'compressed', streamObjNum: container, indexInStream: index });
      });
      if (first >= 0) objectStreams.add(container);
    }
  };
  for (let at = 0; at < found.count; at++) {
    addPacked(at);
    const number = found.numbers[at];
    const generation = found.generations[at];
    if (!tracked.has(number) || entries.get(number)?.generation > generation) continue;
    entries.set(number, { type: 'uncompressed', offset: found.offsets[at], generation });
  }
  addPacked(found.count);
  return entries;
}
/**
 * Whether an unlocked file's object streams are encrypted. An identity crypt filter leaves them as they are, and a reader
 * reads them as unencrypted streams. This goes by the file's stream filter alone, as PDFium decrypts a stream whatever its own
 * /Crypt filter says.
 */
function inspectionEncryptedObjectStreams(security) {
  return security?.isAuthenticated === true && security.shouldEncryptStream("ObjStm") && security.streamHandler?.algorithm !== "NONE";
}
/** Whether an unlocked file's strings are encrypted, unless they are packed in an object stream. */
function inspectionEncryptedStrings(security) {
  return security?.isAuthenticated === true && security.stringHandler?.algorithm !== "NONE";
}
/** The filters that skip line ends, under both their names. */
const INSPECTION_ASCII_FILTERS = ['ASCIIHexDecode', 'AHx', 'ASCII85Decode', 'A85'];
/**
 * How much the tries that find a document's object streams cut off may take in all. Each counts as the stored data it reads, or as
 * what that inflates to when that's more. Past the limit, no further end is tried.
 */
const INSPECTION_MAX_RETRIED = 64 * 1024 * 1024;
/**
 * The strict reads that resolve one document's /Length references, each made once: objects by where they start, and packed ones by
 * object stream parser and index. A read that fails, or gives anything but a number or a stream, gives null. A failed decode
 * isn't kept here: the stream keeps its own failures, except those that may not last.
 */
function inspectionLengthReads(scanner, securityHandler, xref) {
  let retriedBytes = 0;
  const crypt = new WeakMap();
  // A /Crypt filter's parameters can be in other objects, which these reads don't follow, so they can't tell what it leaves as it is.
  const hasCrypt = (stream) => {
    if (!securityHandler?.isAuthenticated) return false;
    if (!crypt.has(stream)) crypt.set(stream, inspectionFilterNames(stream).includes('Crypt'));
    return crypt.get(stream);
  };
  /** Whether encrypted data was left out, as it isn't whole blocks. Without Flate data, nothing else shows that the stream is cut off. */
  const isCutInBlock = (stream) => inspectionStreamCiphertextFaults(stream)?.dropped > 0;
  /** Whether a length isn't taken from an object stream before container has looked for a longer copy. Its objects can be for view only. */
  const isUncertain = (stream) => inspectionNeedsView(stream) || hasCrypt(stream) || isCutInBlock(stream);
  const files = new Map();
  const packed = new WeakMap();
  /** What each stream was read from, by the stream. */
  const results = new WeakMap();
  /** The object streams that container read before getObject did: by number when they are encrypted, otherwise by where they start. */
  const early = new Map();
  const once = (reads, key, read) => {
    if (reads.has(key)) return reads.get(key);
    let value = null;
    try { value = read(); } catch {}
    const kept = value instanceof PdfNumber || value instanceof PdfStream ? value : null;
    reads.set(key, kept);
    return kept;
  };
  const isEncrypted = inspectionEncryptedObjectStreams(securityHandler);
  const decodeBytes = () => ({ inflated: inspectionInflatedBytes, stored: inspectionStoredBytes });
  /** What decodes took since then: the stored data they read, or what it inflated to when that's more. */
  const bytesSince = ({ inflated, stored }) => Math.max(inspectionInflatedBytes - inflated, inspectionStoredBytes - stored);
  /** Encrypted object streams are read once for each number, others once for each place in the file. */
  const keyOf = (number) => isEncrypted ? number : startOf(number);
  const readAt = (reads, offset, options) => once(reads, inspectionObjectStart(scanner.bytes, offset), () => {
    const result = new IndirectObjectParser(scanner, undefined, options).parseObjectAt(offset);
    if (result.value instanceof PdfStream) results.set(result.value, result);
    return result.value;
  });
  const at = (offset) => readAt(files, offset);
  const malformed = new Map();
  /**
   * The object stream at an offset, read up to endstream when its /Length is a reference. A malformed dictionary is read as getObject
   * reads it. One that ObjectStreamParser rejects is left out, as decoding it first would count towards the limit on decoded data.
   */
  const objectStreamAt = (offset) => {
    const stored = at(offset) ?? readAt(malformed, offset, { recoveryMode: true });
    const isObjectStream = stored instanceof PdfStream && stored.getName('Type')?.value === 'ObjStm' && stored.getNumber('N') && stored.getNumber('First');
    return isObjectStream && !hasCrypt(stored) ? stored : null;
  };
  let shared;
  /** Whether several object numbers share an offset. */
  const isShared = (offset) => {
    if (!shared) {
      shared = new Map();
      for (const entry of xref.values()) {
        if (entry.type !== 'uncompressed') continue;
        const start = inspectionObjectStart(scanner.bytes, entry.offset);
        shared.set(start, shared.has(start));
      }
    }
    return shared.get(inspectionObjectStart(scanner.bytes, offset)) === true;
  };
  /**
   * Whether an object stream gives lengths before getObject has read it. Of the numbers that share the offset of an encrypted one, only
   * the one in the object's header does. The limit on decrypted copies may leave out others, and reading one here first would change which.
   */
  const givesLengths = (number, offset, stored) => !isEncrypted || results.get(stored).objNum === number || !isShared(offset);
  /** Object streams whose Flate data is cut off or damaged at every end up to endstream, by keyOf. */
  const cutAtEveryEnd = new Set();
  /**
   * Decodes an object stream that was read up to endstream. The parser leaves out a line end before endstream, which can be part of
   * the data. With AES the data is whole blocks, and an ASCII filter skips line ends. Otherwise only a filter that needs those bytes
   * shows that they're missing, so it's decoded again with each byte more. A document's further tries stop at INSPECTION_MAX_RETRIED,
   * which leaves the first end. Only ends that give at least a number of bytes are tried, and there may be none.
   */
  const decodeToEndstream = (key, stream, decrypt, shortest = 0) => {
    const start = stream.data.byteOffset - scanner.bytes.byteOffset;
    let ends = [start + stream.data.length];
    const skipsLineEnds = !isEncrypted && INSPECTION_ASCII_FILTERS.includes(inspectionFilterNames(stream)[0]);
    while (!skipsLineEnds && ends.length < 3 && [10, 13].includes(scanner.bytes[ends.at(-1)])) ends.push(ends.at(-1) + 1);
    if (isEncrypted && securityHandler.streamHandler.algorithm.startsWith('AES')) ends = [ends.find((end) => (end - start) % 16 === 0) ?? ends[0]];
    let first;
    for (const end of ends.filter((end) => end - start >= shortest)) {
      const data = scanner.bytes.subarray(start, end);
      const read = { length: data.length, stream: decrypt(new PdfStream(stream, data)) };
      first ??= read;
      const bytesBefore = decodeBytes();
      try {
        read.stream.getDecodedData();
        return read;
      } catch (error) {
        if (!(error instanceof InspectionFlateFault)) return first;
        // More data helps only where Flate data ends too early.
        if (error.reason) break;
        // The next try takes about as much as this one.
        retriedBytes += bytesSince(bytesBefore);
        if (retriedBytes > INSPECTION_MAX_RETRIED) return first;
      }
    }
    cutAtEveryEnd.add(key);
    return first;
  };
  const startOf = (number) => inspectionObjectStart(scanner.bytes, xref.get(number).offset);
  /** Object streams whose own /Length can't be followed to a number. */
  const unfollowed = new Set();
  /**
   * The object streams to read, in order, so that each one's own /Length is known when it's read: each length is packed in the one
   * before, and the first has its length in the file or has been read. Undefined when their lengths loop or lead to no number, or
   * when one shares its offset, as getObject counts copies of those in the order it reads them. Each is only followed once.
   */
  const containersBefore = (number, isRead) => {
    const numbers = new Set();
    const follow = (current) => {
      const entry = xref.get(current);
      if (entry?.type !== 'uncompressed') return false;
      if (isRead(current)) return true;
      if (numbers.has(current) || unfollowed.has(current)) return false;
      const stored = objectStreamAt(entry.offset);
      if (!stored || (isEncrypted && isShared(entry.offset))) return false;
      numbers.add(current);
      const own = stored.get('Length');
      if (own?.type !== 'ref') return true;
      const ownEntry = xref.get(own.objectNumber);
      if (ownEntry?.type === 'compressed') return ownEntry.streamObjNum;
      return ownEntry?.type === 'uncompressed' && at(ownEntry.offset) instanceof PdfNumber;
    };
    let next = number;
    while (typeof next === 'number') next = follow(next);
    if (next) return [...numbers].reverse();
    for (const current of numbers) unfollowed.add(current);
    return undefined;
  };
  /**
   * What container read under a key for getObject to use, when both read the same bytes. If they didn't, that copy no longer counts
   * towards the limit on decoded data, as getObject's own replaces it.
   */
  const takeEarly = (key, { data }) => {
    const read = early.get(key)?.value;
    if (!read) return undefined;
    early.delete(key);
    if (read.length === data.length) return read.stream;
    inspectionDecodedBytes -= read.decoded;
    return undefined;
  };
  /** Reads an object stream up to endstream and decrypts it, with how many decoded bytes that counted. */
  const readToEndstream = (number, stored, decryptObject, shortest) => {
    const decodedBefore = inspectionDecodedBytes;
    let length;
    const decode = (decrypt) => {
      const read = decodeToEndstream(keyOf(number), stored, decrypt, shortest);
      length = read?.length;
      return read?.stream;
    };
    const stream = isEncrypted
      ? inspectionDecryptShared({ result: results.get(stored) }, undefined, PdfRef.of(number, 0), () => decode((value) => decryptObject(value, number, 0)))
      : decode((value) => value);
    return { decoded: inspectionDecodedBytes - decodedBefore, length, stream };
  };
  /** What uncut gives for each object stream. */
  const uncutStreams = new WeakMap();
  /**
   * An object stream to read lengths and /Crypt parameters from, or a longer copy up to endstream when only that one decodes. A /Length
   * in another object can leave out a line end that the data ends in, and so can a search for endstream. The copy is a further try, so
   * it doesn't count towards the limit on decoded data. The objects packed in the stream are still listed from what its /Length gives.
   */
  const uncut = (number, stream, { decryptObject, offsets }) => {
    if (!(stream instanceof PdfStream) || stream.get('Length')?.type !== 'ref') return stream;
    return inspectionReadOnce(uncutStreams, stream, () => {
      const stored = objectStreamAt(xref.get(number).offset);
      if (!stored || cutAtEveryEnd.has(keyOf(number)) || retriedBytes > INSPECTION_MAX_RETRIED) return stream;
      try {
        inspectionReadForLengths(() => stream.getDecodedData());
        if (!isCutInBlock(stream)) return stream;
      } catch (error) {
        // A predictor or a later filter can fail on the data without its last block, which hides the Flate fault.
        if (!isCutInBlock(stream) && (!(error instanceof InspectionFlateFault) || error.reason)) return stream;
      }
      const bytesBefore = decodeBytes();
      const retriedBefore = retriedBytes;
      let decoded = 0;
      try {
        const { length } = offsets.get(startOf(number)).value.result.value.data;
        const longer = inspectionUncounted(() => {
          inspectionDecodedBytes = 0;
          return readToEndstream(number, stored, decryptObject, length + 1).stream;
        });
        decoded = longer.getDecodedData().length;
        return longer;
      } catch {
        return stream;
      } finally {
        // The copy is kept, and a filter after Flate can make its data longer.
        retriedBytes = retriedBefore + Math.max(bytesSince(bytesBefore), decoded);
      }
    });
  };
  /** What container returns for an object stream that getObject has read. */
  const listed = (number, stream, context) => {
    const whole = uncut(number, stream, context);
    return { isWhole: whole === stream, stream: whole };
  };
  return {
    at,
    uncut,
    /**
     * The object stream to read a packed /Length from, and whether it's the one every object packed in it is read from. That one is
     * decrypted and decoded once. When its own /Length is packed too, the object streams that lead to it are read first. When they
     * loop, or its /Length leads to no number, it's read up to endstream until getObject has read it. An encrypted one that shares
     * its offset is also decrypted here.
     */
    container(number, offset, { cache, decryptObject, getObject, offsets, readShared }) {
      const isRead = (current) => isEncrypted ? cache.has(current + ' 0') : offsets.has(startOf(current));
      const read = (current) => isEncrypted ? getObject(PdfRef.of(current, 0)) : readShared(xref.get(current).offset).result.value;
      if (isRead(number)) {
        const stream = read(number);
        // No lengths are read from one with a /Crypt filter, and getObject may still be decrypting it.
        return stream instanceof PdfStream && hasCrypt(stream) ? null : listed(number, stream, { decryptObject, offsets });
      }
      const stored = objectStreamAt(offset);
      if (!stored || !givesLengths(number, offset, stored)) return null;
      const before = containersBefore(number, isRead);
      if (before) {
        for (const current of before) read(current);
        return listed(number, read(number), { decryptObject, offsets });
      }
      const { stream } = inspectionReadOnce(early, keyOf(number), () => readToEndstream(number, stored, decryptObject));
      return { isWhole: false, stream };
    },
    /**
     * The object stream that packed objects are read from. Strings in the dictionary of an unencrypted one can be encrypted, which gives
     * each number that shares its offset a copy, or an error. They all read from the one in the file.
     */
    source(number, object, offsets) {
      const parsed = isEncrypted ? null : offsets.get(startOf(number))?.value?.result.value;
      return parsed instanceof PdfStream && !hasCrypt(parsed) ? parsed : object;
    },
    /** An object as it is in the file, or what container read of it. */
    stored(start, value) {
      return (isEncrypted ? undefined : takeEarly(start, value)) ?? value;
    },
    /** What container decrypted of an object. */
    decrypted(ref, value) {
      return isEncrypted && ref.generation === 0 ? takeEarly(ref.objectNumber, value) : undefined;
    },
    isUncertain,
    packed(parser, index) {
      // A read for view may have parsed it already.
      if (!parser.isParsed || isUncertain(parser.stream)) {
        if (hasCrypt(parser.stream)) throw new InspectionViewOnly('Unsupported inspection stream filter: /Crypt');
        inspectionReadForLengths(() => parser.stream.getDecodedData());
      }
      if (!packed.has(parser)) packed.set(parser, new Map());
      return once(packed.get(parser), index, () => inspectionPackedObject(parser, index)?.object);
    },
  };
}
const inspectionObjectStreamCache = new WeakMap();
/** The parsers of object streams that only a read for view decodes, apart from the others so that no other read uses them. */
const inspectionViewStreamCache = new WeakMap();
/** Index reads that failed, by stream. A failed decode isn't here, as it's kept with the decoded data. */
const inspectionIndexFailures = new WeakMap();
/**
 * The parser of an object stream with its index read, which happens once. A stream that can't be read throws, and so does one that
 * only a read for view decodes when this isn't one.
 */
function inspectionObjectStreamParser(stream) {
  let parser = inspectionObjectStreamCache.get(stream) ?? (inspectionViewRead ? inspectionViewStreamCache.get(stream) : undefined);
  if (!parser) {
    stream.getDecodedData();
    const original = inspectionOriginals.get(stream);
    if (original) {
      parser = inspectionObjectStreamParser(original);
    } else {
      parser = new ObjectStreamParser(stream);
      inspectionReadOnce(inspectionIndexFailures, stream, () => parser.parse());
    }
    (inspectionViewData.has(stream) ? inspectionViewStreamCache : inspectionObjectStreamCache).set(stream, parser);
  }
  return parser;
}
/** What an object stream's index takes in memory for each object in it. */
const INSPECTION_INDEX_BYTES = 40;
/** How much memory a stream's decoded data and index take, as far as they've been read. */
function inspectionStreamMemory(stream) {
  const objects = inspectionObjectStreamCache.get(stream)?.index.length ?? 0;
  return (inspectionDecodedCache.get(stream)?.length ?? 0) + objects * INSPECTION_INDEX_BYTES;
}
/**
 * What read gives for a key, kept with the reads made before it. Many object numbers can share one offset, and a read that fails
 * costs as much as one that works, so its error is kept too.
 */
function inspectionReadOnce(reads, key, read) {
  let kept = reads.get(key);
  if (!kept) {
    try { kept = { value: read() }; } catch (error) { kept = { error }; }
    reads.set(key, kept);
  }
  if ('error' in kept) throw kept.error;
  return kept.value;
}
/** The read of the object at an index of an object stream. Entries that give one offset share the read. */
function inspectionPackedObject(parser, index) {
  if (!parser.isParsed) {
    // A failed decode is kept with the stream. An index that doesn't parse is kept here, so it isn't read again for each entry.
    parser.stream.getDecodedData();
    parser.inspectionIndex ??= new Map();
    inspectionReadOnce(parser.inspectionIndex, 'index', () => parser.parse());
  }
  const entry = parser.index[index];
  if (!entry) return null;
  parser.inspectionObjects ??= new Map();
  return inspectionReadOnce(parser.inspectionObjects, entry.offset, () => {
    const object = parser.getObject(index);
    if (!object && inspectionStreamFlateFault(parser.stream)) {
      throw new Error('it comes after the last data that could be decoded from its object stream, whose Flate data is cut off or damaged');
    }
    return { object };
  });
}
/**
 * Bytes of encrypted objects decrypted for numbers that differ from the one in the object's header. The key depends on the
 * number, so each gets its own copy.
 */
const INSPECTION_MAX_DECRYPTED_COPIES = 8 * 1024 * 1024;
/** Decrypts an object read at an offset for one of the numbers that share it. The number in its header always gets the object. */
function inspectionDecryptShared(shared, copied, ref, decrypt) {
  const { genNum, objNum, value } = shared.result;
  // Without a string or stream to decrypt, the object is the same for every number.
  if (shared.differs === false) return value;
  if (shared.differs && objNum !== ref.objectNumber) {
    // A copy that isn't made leaves the rest of the limit to smaller objects.
    if (copied.bytes + shared.read > INSPECTION_MAX_DECRYPTED_COPIES) {
      throw new Error('Encrypted objects that share an offset pass the inspection limit of 8 MiB in all.');
    }
    copied.bytes += shared.read;
  }
  // Decrypting can fail part of the way through, which costs the same for the next number.
  shared.differs = true;
  inspectionStringFaults = inspectionNoStringFaults();
  inspectionOwnNumber = objNum === ref.objectNumber && genNum === ref.generation;
  const decrypted = decrypt(value);
  if (inspectionStringFaults.bare || inspectionStringFaults.strings || inspectionStringFaults.unpadded) inspectionFaultyStrings.set(decrypted, inspectionStringFaults);
  shared.differs = decrypted !== value;
  return decrypted;
}
/** The generation used for each object whose header and entry give different ones, and whether nothing shows that it's the right one. */
const inspectionKeyGenerations = new WeakMap();
function inspectionKeyGeneration(object) {
  return inspectionKeyGenerations.get(object);
}
/** Whether a stream starts as Flate data does. With a wrong key, about one in a thousand would. */
function inspectionStartsAsFlate(object) {
  if (!(object instanceof PdfStream) || !['FlateDecode', 'Fl'].includes(inspectionFilterNames(object)[0])) return false;
  const [first, second] = object.data;
  return (first & 15) === 8 && first < 128 && (first * 256 + second) % 31 === 0;
}
/**
 * Decrypts an object, with the generation in its header or the one asked for when they differ and the key depends on it. With AES the
 * wrong one normally fails. When that and the start of Flate data don't settle it, the header's is used, as PDFium does.
 */
function inspectionDecryptObject(shared, copied, ref, handlers, decrypt) {
  const { genNum, objNum, value } = shared.result;
  const read = (generation) => inspectionDecryptShared(shared, copied, ref, () => decrypt(value, generation));
  const isKeyed = [handlers.streamHandler, handlers.stringHandler].some(({ algorithm }) => algorithm !== 'AES-256' && algorithm !== 'NONE');
  if (!isKeyed || objNum !== ref.objectNumber || genNum === ref.generation) return read(ref.generation);
  let failure;
  const reads = [genNum, ref.generation].flatMap((generation) => {
    try {
      return [{ generation, object: read(generation) }];
    } catch (error) {
      failure = error;
      return [];
    }
  });
  if (!reads.length) throw failure;
  const flate = reads.filter(({ object }) => inspectionStartsAsFlate(object));
  const [{ generation, object }, other] = flate.length ? flate : reads;
  if (object !== value) inspectionKeyGenerations.set(object, { generation, inDoubt: other !== undefined });
  return object;
}
/**
 * Parse a verified xref target using the engine, capturing original endobj. Pass progress to count the bytes the parser
 * goes over, also when it throws, and to read malformed syntax as leniently as the document parser does. The parser's two
 * searches for endstream don't move the scanner.
 */
function inspectionReadIndirect(bytes, offset, lengthResolver, progress) {
  const scanner = new Scanner(bytes);
  if (!progress) return new IndirectObjectParser(scanner, lengthResolver).parseObjectAt(offset);
  const parser = new IndirectObjectParser(scanner, lengthResolver, { recoveryMode: true });
  parser.isEndstreamAt = (position) => {
    // A long enough /Length is Infinity, and nothing is read past the end.
    if (position < bytes.length) progress.scanned += inspectionObjectStart(bytes, position) - position;
    return IndirectObjectParser.prototype.isEndstreamAt.call(parser, position);
  };
  parser.findEndStream = (start) => {
    const length = IndirectObjectParser.prototype.findEndStream.call(parser, start);
    if (length < 0) progress.scanned += bytes.length - start;
    return length;
  };
  try {
    return parser.parseObjectAt(offset);
  } finally {
    progress.scanned += scanner.position - offset;
  }
}
/** Runs read without counting what it decodes towards the document's total, for a stream that only PDFium reads. */
function inspectionUncounted(read) {
  const decodedBefore = inspectionDecodedBytes;
  try {
    return read();
  } finally {
    inspectionDecodedBytes = decodedBefore;
  }
}
/** Decodes a stream uncounted, or gives null as soon as it inflates to more than maxBytes. */
function inspectionDecodeWithin(stream, maxBytes) {
  inspectionInflateLimit = Math.min(maxBytes, INSPECTION_MAX_DECODED);
  try {
    return inspectionUncounted(() => stream.getDecodedData());
  } catch (error) {
    if (error instanceof InspectionInflateLimit) return null;
    throw error;
  } finally {
    inspectionInflateLimit = INSPECTION_MAX_DECODED;
  }
}
/**
 * Decodes a stream for view, runs describe while what the decode found is known, and then leaves everything as it was: the data isn't
 * kept or counted towards the document's total, and an error isn't thrown again by a later read. The total doesn't stop it either.
 * A stream that is already decoded is described from that, and describe's second argument says so. Otherwise it throws once decoding
 * has taken about ms, or has to take more than stepBytes through an ASCII filter or a predictor.
 */
function inspectionDescribeDecoded(stream, describe, { ms, stepBytes }) {
  if (inspectionDecodedCache.has(stream) || inspectionViewData.has(stream)) return describe(inspectionReadDecoded(stream), true);
  const { buffer, byteOffset } = stream.data;
  const rowData = inspectionShortRowData.get(buffer) ?? new Map();
  const notes = [[inspectionDecodeFailures, stream], [inspectionShortRows, stream], [inspectionSampleErrors, stream], [inspectionShortRowData, buffer], [rowData, byteOffset]]
    .map(([map, key]) => ({ map, key, had: map.has(key), value: map.get(key) }));
  inspectionCheckLimits = { stepBytes, until: performance.now() + ms };
  try {
    return inspectionUncounted(() => {
      inspectionDecodedBytes = 0;
      return describe(inspectionReadDecoded(stream), false);
    });
  } finally {
    inspectionCheckLimits = undefined;
    inspectionDecodedCache.delete(stream);
    inspectionViewData.delete(stream);
    for (const { map, key, had, value } of notes) had ? map.set(key, value) : map.delete(key);
  }
}
/**
 * A token reader for data cut off at a limit. It ends before a token the limit may cut short, as the engine reads two tokens past
 * an object, and a long string after it doesn't matter. mayContinue says whether what it left out can be the rest of a reference:
 * anything but the start of a string, a name, an array or a dictionary.
 */
function inspectionCutReader(scanner, limit) {
  const reader = new TokenReader(scanner);
  const read = reader.nextToken.bind(reader);
  let end = null;
  reader.mayContinue = () => {
    if (!end) return false;
    let at = end.position;
    while (at < limit && [0, 9, 10, 12, 13, 32].includes(scanner.bytes[at])) at++;
    return ![40, 47, 60, 91].includes(scanner.bytes[at]);
  };
  reader.nextToken = () => {
    if (end) return end;
    const position = scanner.position;
    let token = null;
    try { token = read(); } catch {}
    if (!token || scanner.position >= limit) end = { type: 'eof', position };
    return end ?? token;
  };
  return reader;
}
/** How long an object stream may be, how much it may inflate to and how long its index may be, for a limited read of an object in it. */
const INSPECTION_PACKED_ENCODED_BYTES = 1024 * 1024;
const INSPECTION_PACKED_DATA_BYTES = 8 * 1024 * 1024;
const INSPECTION_PACKED_INDEX_BYTES = 1024 * 1024;
/** Decodes an object stream for a limited read, and throws when that or its index takes too much. One read before passes. */
function inspectionLimitPackedData(stream) {
  if (inspectionObjectStreamCache.has(stream)) return;
  const filter = stream.get('Filter');
  // What one filter of a chain gives the next isn't limited in the same way.
  const tooLong = filter && (stream.data.length > INSPECTION_PACKED_ENCODED_BYTES || (filter.type === 'array' && filter.length > 1));
  const data = inspectionDecodedCache.get(stream) ?? (tooLong ? null : inspectionDecodeWithin(stream, INSPECTION_PACKED_DATA_BYTES));
  if (!data || inspectionIndexBytes(stream, data) > INSPECTION_PACKED_INDEX_BYTES) {
    throw new Error('The object stream is longer than this read allows');
  }
}
/** How many bytes of an object stream's data are read as its index. A negative /First counts from the end. */
function inspectionIndexBytes(stream, data) {
  const first = stream.getNumber('First')?.value ?? 0;
  return first < 0 ? data.length : Math.min(data.length, first);
}
/** The errors of packed objects that don't parse and reach the part of an object stream that may be cut off or damaged. */
const inspectionInDoubtErrors = new WeakSet();
function inspectionErrorInDoubt(error) {
  return inspectionInDoubtErrors.has(error);
}
/** How far a packed object reaches when it's parsed as getObject does, which keeps what it can of one that is malformed. */
function inspectionLenientReach(data, start) {
  const scanner = new Scanner(data);
  scanner.moveTo(start);
  const objectParser = new ObjectParser(new TokenReader(scanner));
  objectParser.recoveryMode = true;
  try {
    objectParser.parseObject();
  } catch {
    return scanner.position;
  }
  return objectParser.buf1?.position ?? scanner.position;
}
/**
 * Where the parser stopped after each packed object it read without a warning, by the object stream's decoded data and the object's
 * start. The search for the object's source range uses it, so a large object isn't parsed again.
 */
const inspectionPackedStops = new WeakMap();
function inspectionNotePackedStop({ decodedData, first }, offset, stop) {
  // Any other offset is clamped or counts from the end of the data.
  if (!Number.isInteger(first) || !Number.isInteger(offset) || first < 0 || offset < 0) return;
  if (!inspectionPackedStops.has(decodedData)) inspectionPackedStops.set(decodedData, new Map());
  inspectionPackedStops.get(decodedData).set(first + offset, { isNumber: stop.isNumber, end: first + stop.end, position: first + stop.position });
}
/**
 * Where an object packed in an object stream is, and its bytes. With maxBytes, throws when it takes more than that to parse,
 * unless it has been parsed before, or when its object stream is too long.
 *
 * inDoubt is for a stream with lost data. Data that doesn't end in valid padding was usually cut after its last block, or changed in
 * one of the last two, so an object that reaches the last 32 bytes may be cut off or damaged. Bytes added or lost further up spoil
 * everything after them, and nothing shows where, so an object that isn't in doubt may still be wrong. What inflates from Flate data
 * that is cut off or damaged stops there, so only an object that reaches its end is in doubt. When a reference loses its end, its
 * first number is left, so a number reaches over the integer after it.
 */
function inspectionCompressedLocation(stream, index, objectNumber, maxBytes = Infinity) {
  if (maxBytes < Infinity) inspectionLimitPackedData(stream);
  const parser = inspectionObjectStreamParser(stream);
  const entry = parser.index[index];
  if (!entry || entry.objNum !== objectNumber) throw new Error('Object stream index does not match xref');
  const start = parser.first + entry.offset;
  parser.inspectionLocations ??= new Map();
  const limit = start + maxBytes;
  const limited = limit < parser.decodedData.length && !parser.inspectionLocations.has(start);
  // What a limited read gives isn't kept, as a read without the limit may give more.
  const location = inspectionReadOnce(limited ? new Map() : parser.inspectionLocations, start, () => {
    const flateFault = inspectionStreamFlateFault(stream) !== undefined;
    const lost = flateFault || inspectionStreamCiphertextFaults(stream)?.lost === true;
    const doubtful = parser.decodedData.length - (flateFault ? 0 : 32);
    const parse = () => {
      const scanner = new Scanner(limited ? parser.decodedData.subarray(0, limit) : parser.decodedData);
      scanner.moveTo(start);
      const reader = limited ? inspectionCutReader(scanner, limit) : new TokenReader(scanner);
      const objectParser = new ObjectParser(reader);
      let object;
      try {
        object = objectParser.parseObject()?.object;
      } catch (error) {
        if (lost && !limited && inspectionLenientReach(parser.decodedData, start) >= doubtful) inspectionInDoubtErrors.add(error);
        throw error;
      }
      if (limited && (!object || (object instanceof PdfNumber && reader.mayContinue()))) {
        throw new Error('The packed object is longer than this read allows');
      }
      return { isNumber: object instanceof PdfNumber, end: objectParser.buf1?.position ?? scanner.position, position: scanner.position };
    };
    const noted = limited ? undefined : inspectionPackedStops.get(parser.decodedData)?.get(start);
    const { isNumber, position, end: stop } = noted ?? parse();
    let end = stop;
    let reach = end;
    if (lost && isNumber) {
      while (parser.decodedData[reach] >= 48 && parser.decodedData[reach] <= 57) reach++;
      while ([0, 9, 10, 12, 13, 32].includes(parser.decodedData[reach])) reach++;
      // An R with a damaged byte joined to it doesn't end a reference.
      if (parser.decodedData[reach] === 82) reach++;
    }
    // Exclude trailing whitespace from the object's byte interval. At the end of the data it may be inside a string that was cut off.
    while (end > start && [0, 9, 10, 12, 13, 32].includes(parser.decodedData[end - 1])) end--;
    if (!isNumber && reach < parser.decodedData.length) reach = end;
    return { start, end, bytes: parser.decodedData.subarray(start, end), inDoubt: lost && reach >= doubtful, read: position - start };
  });
  // PDFium leaves object number 0 out of the index, so it finds every object after one at a lower index.
  parser.inspectionZero ??= parser.index.findIndex((item) => item.objNum === 0);
  const shifted = parser.inspectionZero >= 0 && parser.inspectionZero < index;
  return { ...location, shifted };
}
/** Where an object is as inspectionCompressedLocation gives it, also in an object stream that only a read for view decodes. */
function inspectionViewLocation(stream, index, objectNumber) {
  return inspectionReadForView(() => inspectionCompressedLocation(stream, index, objectNumber));
}
export { Scanner as InspectionScanner, DocumentParser as InspectionDocumentParser,
  XRefParser as InspectionXRefParser, inspectionObjectStart, inspectionReadIndirect, inspectionReadOnce, inspectionUncounted, inspectionDecodeWithin, inspectionDescribeDecoded, inspectionStreamMemory, inspectionCompressedLocation, inspectionViewLocation, inspectionErrorInDoubt, inspectionKeyGeneration, inspectionObjectLocation, inspectionClearObjectLocations, inspectionResetDecodedCache, inspectionResolveDecodeParms, inspectionShortRowMessage, inspectionReadDecoded, inspectionXRefConflictList, inspectionRecoveryReport, inspectionReaderSkippedNumbers, inspectionReaderEntry, inspectionReaderEntries, inspectionOlderTrailers, inspectionListedInStream, inspectionPackedData, inspectionPackedNumbers, inspectionReaderXRefStmFailure, INSPECTION_PDFIUM_MAX_XREF_SIZE as inspectionPdfiumMaxXRefSize, inspectionRebuildScan, inspectionEncryptedObjectStreams, inspectionEncryptedStrings, inspectionStreamCiphertextFaults, inspectionStreamFlateFault, inspectionOtherCryptFilter, inspectionCryptUnread, inspectionStringCiphertextFaults,
  INSPECTION_MAX_RECOVERY_TRAILERS as inspectionMaxRecoveryTrailers, INSPECTION_MAX_FILTERS as inspectionMaxFilters, inspectionDecodeAttemptCount, inspectionPageWalk, inspectionTakePageTreeSources,
  INSPECTION_MAX_PAGE_TREE_ENTRIES as inspectionMaxPageTreeEntries, INSPECTION_PDFIUM_MAX_PAGE_LEVEL as inspectionPdfiumMaxPageLevel, INSPECTION_PDFIUM_SAFE_PAGE_LEVELS as inspectionPdfiumSafePageLevels, INSPECTION_PDFIUM_PAGE_LIMIT as inspectionPdfiumPageLimit,
  INSPECTION_MAX_REPEATED_PAGE_TREE_ENTRIES as inspectionMaxRepeatedPageTreeEntries, INSPECTION_MAX_DIRECT_PAGES as inspectionMaxDirectPages };
export { inspectionObjectStreamShortRowMessage, inspectionStructureShortRowList };
`;
const fromEngine = createRequire(sourceFile);
const lruEntry = fromEngine.resolve('lru-cache');
const lruRoot = lruEntry.slice(0, lruEntry.lastIndexOf('/dist/'));
const lruBrowser = join(lruRoot, 'dist/esm/browser/index.min.js');

await readFile(lruBrowser, 'utf8'); // Fail closed if the pinned dependency layout changes.
let browserSource = source;

for (const optional of ['@google-cloud/kms', '@google-cloud/secret-manager']) {
  const expression = `import(${JSON.stringify(optional)})`;

  if (browserSource.split(expression).length !== 2) { throw new Error(`Unexpected optional cloud import shape: ${optional}`); }

  browserSource = browserSource.replace(expression, `Promise.reject(new Error(${JSON.stringify('Cloud signing is excluded from this read-only browser inspection adapter.')}))`);
}

// R6 /Perms stores a 32-bit bit pattern. Producers may write /P unsigned;
// compare both sides as signed int32 instead of rejecting valid passwords.
const permsComparison = '(decrypted[0] | decrypted[1] << 8 | decrypted[2] << 16 | decrypted[3] << 24) !== expectedPermissions';

if (browserSource.split(permsComparison).length !== 2) { throw new Error('Unexpected R6 permissions comparison'); }

browserSource = browserSource.replace(permsComparison, permsComparison.replace('!== expectedPermissions', '!== (expectedPermissions | 0)'));
// Never silently fall back to ciphertext after a decryption error.
const decryptFallback = 'console.warn(`Failed to decrypt object ${objNum} ${genNum}:`, error);\n\t\t\t\treturn obj;';

if (browserSource.split(decryptFallback).length !== 2) { throw new Error('Unexpected decryption fallback'); }

browserSource = browserSource.replace(decryptFallback, 'throw new Error(`Failed to decrypt object ${objNum} ${genNum}: ${error instanceof Error ? error.message : "decryption failed"}`);');
// Record the AES ciphertext bytes the engine drops for not filling a block, so the stream or the object that holds the string can say its data is truncated.
for (const [shape, replacement] of [
  ['\t\tconsole.warn(`AES ciphertext length (${ciphertext.length}) is not a multiple of 16, truncating ${remainder} trailing bytes`);\n', '\t\tinspectionAesFaults.dropped = remainder;\n'],
  ['const newStream = new PdfStream(obj, securityHandler.decryptStream(obj.data, objNum, genNum));', 'const newStream = inspectionDecryptStream(securityHandler, obj, objNum, genNum, inspectionOwnNumber, inspectionCryptParameter);'],
  ['if (!securityHandler.shouldEncryptStream(streamType)) return obj;', 'if (!securityHandler.shouldEncryptStream(streamType)) return inspectionKeepStream(securityHandler, obj, inspectionCryptParameter);'],
  // Keep the whole blocks of a cut-off stream or string, as PDFium does. The engine dropped the whole object.
  ['\treturn cbc(key, iv).decrypt(ciphertext);\n', '\treturn inspectionDecryptBlocks(key, iv, ciphertext);\n'],
]) {
  if (browserSource.split(shape).length !== 2) { throw new Error(`Unexpected decryption shape: ${shape.trim().slice(0, 40)}`); }

  browserSource = browserSource.replace(shape, replacement);
}

// Spreading a list into call arguments overflows the stack past about 100,000 items in a browser worker.
// In the array parser that drops the object; in recovery it stops the whole file from opening.
for (const [spread, replacement] of [
  ['object: PdfArray.of(...items),', 'object: new PdfArray(items),'],
  ['this.warnings.push(...result.warnings);', 'for (const warning of result.warnings) this.warnings.push(warning);'],
]) {
  if (browserSource.split(spread).length !== 2) { throw new Error(`Unexpected parser shape: ${spread}`); }

  browserSource = browserSource.replace(spread, replacement);
}

// The engine keeps what a /Length reference leads to only when it's a number, and by number and generation. Anything else, such
// as an object that doesn't parse, was read again for each stream that names it. The adapter keeps every strict read the
// resolver makes by where it was read, so the generation in the reference doesn't matter. It also read an encrypted object
// stream without decrypting it, and getObject then took every object packed in it from that copy.
for (const [shape, replacement] of [
  ['\t\tconst lengthResolver = (ref) => {', '\t\tconst inspectionReads = inspectionLengthReads(this.scanner, securityHandler, xref);\n\t\tconst inspectionViewNumbers = new Set();\n\t\tconst inspectionParsers = new WeakMap();\n\t\tlet inspectionOtherWarnings = 0;\n\t\tconst lengthResolver = (ref) => {'],
  ['lengthObj = new IndirectObjectParser(this.scanner).parseObjectAt(entry.offset).value;', 'lengthObj = inspectionReads.at(entry.offset);'],
  [
    '\t\t\t\t\t\tif (!objStreamParser) {\n\t\t\t\t\t\t\tconst streamResult = new IndirectObjectParser(this.scanner).parseObjectAt(streamEntry.offset);\n\t\t\t\t\t\t\tif (streamResult.value instanceof PdfStream) {\n\t\t\t\t\t\t\t\tobjStreamParser = new ObjectStreamParser(streamResult.value);\n\t\t\t\t\t\t\t\tobjectStreamCache.set(entry.streamObjNum, objStreamParser);\n\t\t\t\t\t\t\t}\n\t\t\t\t\t\t}\n\t\t\t\t\t\tif (objStreamParser) lengthObj = objStreamParser.getObject(entry.indexInStream);',
    // What reading the length warns about isn't about the object that names it.
    '\t\t\t\t\t\tconst inspectionWarnings = this.warnings.length - inspectionOtherWarnings;\n\t\t\t\t\t\ttry {\n\t\t\t\t\t\t\tif (!objStreamParser || inspectionReads.isUncertain(objStreamParser.stream)) {\n\t\t\t\t\t\t\t\tconst container = inspectionReads.container(entry.streamObjNum, streamEntry.offset, { cache, decryptObject, getObject, offsets: inspectionOffsets, readShared: inspectionReadShared });\n\t\t\t\t\t\t\t\tif (container?.stream instanceof PdfStream) objStreamParser = inspectionReadOnce(inspectionParsers, container.stream, () => inspectionDocumentStreamParser(this.scanner, container.stream, recoveryOptions));\n\t\t\t\t\t\t\t\tif (objStreamParser && container.isWhole) objectStreamCache.set(entry.streamObjNum, objStreamParser);\n\t\t\t\t\t\t\t}\n\t\t\t\t\t\t\tif (objStreamParser) lengthObj = inspectionReads.packed(objStreamParser, entry.indexInStream);\n\t\t\t\t\t\t} finally {\n\t\t\t\t\t\t\tinspectionOtherWarnings = this.warnings.length - inspectionWarnings;\n\t\t\t\t\t\t}',
  ],
  // Which object is read first doesn't change a length, so one from a stream that only a read for view decodes doesn't count.
  ['if (cached instanceof PdfNumber) return cached.value;', 'if (cached instanceof PdfNumber && !inspectionViewNumbers.has(cacheKey)) return cached.value;'],
  // A packed number isn't kept as the object, as container may not have all the data yet. getObject reads it.
  ['\t\t\t\t\tcache.set(cacheKey, lengthObj);', '\t\t\t\t\tif (entry.type === "uncompressed") cache.set(cacheKey, lengthObj);'],
  // Container numbers that share an offset share a stream, so they share its parser too, and so do the /Length read and getObject.
  [
    'const streamObj = getObject(PdfRef.of(entry.streamObjNum, 0));',
    'const inspectionObject = getObject(PdfRef.of(entry.streamObjNum, 0));\n\t\t\t\t\t\t\tconst streamObj = xref.get(entry.streamObjNum)?.type === "uncompressed" ? inspectionReads.source(entry.streamObjNum, inspectionObject, inspectionOffsets) : inspectionObject;',
  ],
  ['streamParser = new ObjectStreamParser(streamObj, recoveryOptions);', 'streamParser = inspectionReadOnce(inspectionParsers, streamObj, () => inspectionDocumentStreamParser(this.scanner, streamObj, recoveryOptions));'],
]) {
  if (browserSource.split(shape).length !== 2) { throw new Error(`Unexpected length resolver shape: ${shape.trim().slice(0, 40)}`); }

  browserSource = browserSource.replace(shape, replacement);
}

// The viewer needs each object's end offset for its original bytes. The engine's own parse finds it and records it,
// so the adapter doesn't parse every object a second time. For a non-stream object the parser holds two lookahead
// tokens, and the first unconsumed one has the exact endobj offset; a stream's end is where endobj was consumed.
// stop is where the object's own syntax ends, whether or not endobj follows. The lookahead skips comments, so dictEnd is where a
// dictionary's own >> ends.
for (const [shape, replacement] of [
  [
    '\t\t\tif (this.buf1.type === "delimiter" && this.buf1.value === ">>") {\n\t\t\t\tthis.buf1 = this.buf2;',
    '\t\t\tif (this.buf1.type === "delimiter" && this.buf1.value === ">>") {\n\t\t\t\tthis.inspectionDictEnd = this.buf1.position + 2;\n\t\t\t\tthis.buf1 = this.buf2;',
  ],
  ['\t\tlet value;\n\t\tif (result.hasStream) {', '\t\tlet value;\n\t\tlet end;\n\t\tlet stop;\n\t\tconst dictEnd = objectParser.inspectionDictEnd;\n\t\tif (result.hasStream) {'],
  [
    '\t\t\ttry {\n\t\t\t\tthis.expectKeyword("endobj");\n\t\t\t} catch {}\n',
    '\t\t\tstop = this.scanner.position;\n\t\t\ttry {\n\t\t\t\tthis.expectKeyword("endobj");\n\t\t\t} catch {}\n\t\t\tconst candidate = this.scanner.position;\n\t\t\tif (String.fromCharCode(...this.scanner.bytes.subarray(candidate - 6, candidate)) === "endobj") end = candidate;\n',
  ],
  [
    '\t\t\tvalue = result.object;\n\t\t\tconst endObjToken = reader.nextToken();',
    '\t\t\tvalue = result.object;\n\t\t\tconst endToken = objectParser.buf1;\n\t\t\tstop = endToken?.position;\n\t\t\tif (endToken?.type === "keyword" && endToken.value === "endobj") end = endToken.position + 6;\n\t\t\tconst endObjToken = reader.nextToken();',
  ],
  ['\t\treturn {\n\t\t\tobjNum,\n\t\t\tgenNum,\n\t\t\tvalue\n\t\t};', '\t\treturn {\n\t\t\tobjNum,\n\t\t\tgenNum,\n\t\t\tvalue,\n\t\t\tend,\n\t\t\tstop,\n\t\t\tdictEnd\n\t\t};'],
  [
    '\t\t\t\t\t\tconst result = new IndirectObjectParser(this.scanner, lengthResolver, recoveryOptions).parseObjectAt(entry.offset);',
    '\t\t\t\t\t\tconst shared = inspectionReadShared(entry.offset);\n\t\t\t\t\t\tconst { result } = shared;',
  ],
  // The generation in each object's header, by number, for the walks of the page tree, and the read each object came from, which
  // object numbers that share an offset share.
  // Names aren't encrypted, so a /Crypt filter's parameters are read as they are in the file, unless they're in an object stream. Those
  // come from the same copy of it as lengths do.
  // Parameters that are missing, malformed, damaged or under another number may have lost their /Name, so reading them fails.
  [
    '\t\tconst decryptObject = (obj, objNum, genNum) => {',
    '\t\tconst inspectionCryptReads = new Map();\n\t\tconst inspectionCryptParameter = (ref) => {\n\t\t\tconst entry = xref.get(ref.objectNumber);\n\t\t\tif (entry?.type === "compressed") {\n\t\t\t\tlet object = getObject(ref);\n\t\t\t\tconst listed = objectStreamCache.get(entry.streamObjNum)?.stream;\n\t\t\t\tconst container = listed && inspectionReads.uncut(entry.streamObjNum, listed, { decryptObject, offsets: inspectionOffsets });\n\t\t\t\tif (container !== listed) object = inspectionPackedObject(inspectionReadOnce(inspectionParsers, container, () => new ObjectStreamParser(container, recoveryOptions)), entry.indexInStream)?.object;\n\t\t\t\tif (!object || !container || ref.generation || inspectionStreamCiphertextFaults(container)?.lost || inspectionStreamFlateFault(container)) throw new Error("Uncertain crypt filter parameters");\n\t\t\t\tinspectionViewLocation(container, entry.indexInStream, ref.objectNumber);\n\t\t\t\treturn object;\n\t\t\t}\n\t\t\tif (entry?.type !== "uncompressed") throw new Error("Missing crypt filter parameters");\n\t\t\tconst { genNum, objNum, value } = inspectionReadOnce(inspectionCryptReads, entry.offset, () => {\n\t\t\t\tconst savedPosition = this.scanner.position;\n\t\t\t\ttry {\n\t\t\t\t\treturn new IndirectObjectParser(this.scanner).parseObjectAt(entry.offset);\n\t\t\t\t} finally {\n\t\t\t\t\tthis.scanner.moveTo(savedPosition);\n\t\t\t\t}\n\t\t\t});\n\t\t\tif (objNum !== ref.objectNumber || genNum !== ref.generation) throw new Error("Mismatched crypt filter parameters");\n\t\t\treturn value;\n\t\t};\n\t\tconst decryptObject = (obj, objNum, genNum) => {',
  ],
  ['\t\tconst getObject = (ref) => {', '\t\tconst inspectionGenerations = new Map();\n\t\tconst inspectionOffsets = new Map();\n\t\tconst inspectionReadShared = (offset) => {\n\t\t\tconst start = inspectionObjectStart(this.scanner.bytes, offset);\n\t\t\treturn inspectionReadOnce(inspectionOffsets, start, () => {\n\t\t\t\tconst warnings = this.warnings.length - inspectionOtherWarnings;\n\t\t\t\tconst result = new IndirectObjectParser(this.scanner, lengthResolver, recoveryOptions).parseObjectAt(offset);\n\t\t\t\tconst read = this.scanner.position - start;\n\t\t\t\tresult.value = inspectionReads.stored(start, result.value);\n\t\t\t\treturn { result, clean: this.warnings.length - inspectionOtherWarnings === warnings, read };\n\t\t\t});\n\t\t};\n\t\tconst inspectionObjectReads = new Map();\n\t\tconst inspectionCopied = { bytes: 0 };\n\t\tconst getObject = (ref) => {'],
  ['\t\t\tgetObject,\n\t\t\tgetCatalog,', '\t\t\tgetObject,\n\t\t\tgetHeaderGeneration: (objectNumber) => inspectionGenerations.get(objectNumber),\n\t\t\tgetObjectRead: (ref) => inspectionObjectReads.get(`${ref.objectNumber} ${ref.generation}`),\n\t\t\tgetCatalog,'],
  // A recovery-mode parse can skip stray keywords and read into the next object, so its end is recorded only when
  // the object parsed without a warning. Any other object is parsed again strictly, which reports its error.
  [
    '\t\t\t\t\t\tobj = result.value;\n\t\t\t\t\t\tif (securityHandler?.isAuthenticated)',
    '\t\t\t\t\t\tobj = result.value;\n\t\t\t\t\t\tinspectionGenerations.set(ref.objectNumber, result.genNum);\n\t\t\t\t\t\tinspectionObjectReads.set(key, shared);\n\t\t\t\t\t\tif (shared.clean && result.genNum === ref.generation) inspectionObjectLocations.set(key, { objNum: result.objNum, genNum: result.genNum, end: result.end, rawData: obj.type === "stream" ? obj.data : undefined });\n\t\t\t\t\t\tif (securityHandler?.isAuthenticated)',
  ],
]) {
  if (browserSource.split(shape).length !== 2) { throw new Error(`Unexpected object parser shape: ${shape.trim().slice(0, 40)}`); }

  browserSource = browserSource.replace(shape, replacement);
}

// Object numbers that share an offset share the object read there, in the file and in an object stream. The engine read it again
// for each number, and copied every array and dictionary it decrypted, so a small file could need more memory than there is.
for (const [shape, replacement] of [
  [
    '\t\tparser.onWarning = this.options.onWarning ?? null;\n\t\treturn parser.parseObject()?.object ?? null;',
    '\t\tlet inspectionWarned = false;\n\t\tparser.onWarning = (...details) => {\n\t\t\tinspectionWarned = true;\n\t\t\tthis.options.onWarning?.(...details);\n\t\t};\n\t\tconst object = parser.parseObject()?.object ?? null;\n\t\tif (object && !inspectionWarned) inspectionNotePackedStop(this, entry.offset, { isNumber: object instanceof PdfNumber, end: parser.buf1?.position ?? scanner.position, position: scanner.position });\n\t\treturn object;',
  ],
  ['obj = streamParser.getObject(entry.indexInStream);', 'const inspectionPacked = inspectionReadForView(() => inspectionPackedObject(streamParser, entry.indexInStream));\n\t\t\t\t\t\tobj = inspectionPacked?.object ?? null;\n\t\t\t\t\t\tif (obj instanceof PdfNumber && inspectionReads.isUncertain(streamParser.stream)) inspectionViewNumbers.add(key);\n\t\t\t\t\t\tinspectionObjectReads.set(key, inspectionPacked);'],
  [
    'if (securityHandler?.isAuthenticated) obj = decryptObject(obj, ref.objectNumber, ref.generation);',
    'if (securityHandler?.isAuthenticated) {\n\t\t\t\t\t\t\tconst inspectionEarly = inspectionReads.decrypted(ref, obj);\n\t\t\t\t\t\t\tif (inspectionEarly) shared.differs = true;\n\t\t\t\t\t\t\tobj = inspectionEarly ?? inspectionDecryptObject(shared, inspectionCopied, ref, securityHandler.handlers, (value, generation) => decryptObject(value, ref.objectNumber, generation));\n\t\t\t\t\t\t}',
  ],
  // The Identity crypt filter gives the same bytes back.
  [
    'if (obj instanceof PdfString) return new PdfString(securityHandler.decryptString(obj.bytes, objNum, genNum), obj.format);',
    'if (obj instanceof PdfString) {\n\t\t\t\t\tconst bytes = inspectionDecryptString(securityHandler, obj.bytes, objNum, genNum);\n\t\t\t\t\treturn bytes === obj.bytes ? obj : new PdfString(bytes, obj.format);\n\t\t\t\t}',
  ],
  [
    '\t\t\t\t\t\tif (decryptedValue !== value) newStream.set(key.value, decryptedValue);\n\t\t\t\t\t}\n\t\t\t\t\treturn newStream;',
    '\t\t\t\t\t\tif (decryptedValue !== value) {\n\t\t\t\t\t\t\tinspectionSame = false;\n\t\t\t\t\t\t\tnewStream.set(key.value, decryptedValue);\n\t\t\t\t\t\t}\n\t\t\t\t\t}\n\t\t\t\t\tif (!inspectionSame && newStream.data === obj.data && streamType === "ObjStm") inspectionOriginals.set(newStream, obj);\n\t\t\t\t\treturn inspectionSame ? obj : newStream;',
  ],
  ['genNum, inspectionOwnNumber, inspectionCryptParameter);\n\t\t\t\t\tfor (const [key, value] of obj) {\n\t\t\t\t\t\tconst decryptedValue', 'genNum, inspectionOwnNumber, inspectionCryptParameter);\n\t\t\t\t\tlet inspectionSame = newStream.data === obj.data;\n\t\t\t\t\tfor (const [key, value] of obj) {\n\t\t\t\t\t\tconst decryptedValue'],
  ['\t\t\t\t\treturn new PdfArray(decryptedItems);', '\t\t\t\t\treturn decryptedItems.every((item, i) => item === obj.at(i)) ? obj : new PdfArray(decryptedItems);'],
  [
    '\t\t\t\t\tfor (const [key, value] of obj) decryptedDict.set(key.value, decryptObject(value, objNum, genNum));\n\t\t\t\t\treturn decryptedDict;',
    '\t\t\t\t\tlet inspectionSame = true;\n\t\t\t\t\tfor (const [key, value] of obj) {\n\t\t\t\t\t\tconst decryptedValue = key.value === "Contents" && inspectionIsSignature(obj) ? value : decryptObject(value, objNum, genNum);\n\t\t\t\t\t\tif (decryptedValue !== value) inspectionSame = false;\n\t\t\t\t\t\tdecryptedDict.set(key.value, decryptedValue);\n\t\t\t\t\t}\n\t\t\t\t\treturn inspectionSame ? obj : decryptedDict;',
  ],
]) {
  if (browserSource.split(shape).length !== 2) { throw new Error(`Unexpected shared object shape: ${shape.trim().slice(0, 40)}`); }

  browserSource = browserSource.replace(shape, replacement);
}

// In a hybrid-reference section, an in-use xref table entry wins over the /XRefStm entry for the same number, as in
// PDFium. The engine let the stream win, so a file could show the inspector one catalogue and readers another.
// The stream still supplies numbers the table omits or marks free, the normal hybrid layout, and a newer section still
// overrides an older one. Two in-use entries that disagree are recorded so the viewer can warn about them.
for (const [shape, replacement] of [
  [
    '\t\tconst combinedXRef = /* @__PURE__ */ new Map();',
    '\t\tconst combinedXRef = /* @__PURE__ */ new Map();\n\t\tinspectionXRefConflicts.length = 0;\n\t\tinspectionStreamEntriesUsed.length = 0;\n\t\tinspectionSectionEntries.length = 0;\n\t\tinspectionSectionFailed = false;\n\t\tinspectionChainCut = false;\n\t\tinspectionChainLooped = false;\n\t\tinspectionRowsRenumbered = false;\n\t\tinspectionRowsRepeated = false;\n\t\tinspectionXRefSections = 0;',
  ],
  ['\t\t\t\tconst xrefData = xrefParser.parseAt(offset);', '\t\t\t\tconst xrefData = xrefParser.parseAt(offset);\n\t\t\t\tconst inspectionSection = inspectionXRefSections++;\n\t\t\t\tinspectionSectionEntries.push({ kind: xrefData.trailer.type === "stream" ? "stream" : "table", at: offset, entries: xrefData.entries, stmOffset: inspectionStmOffset(this.scanner.bytes, xrefData.trailer), trailer: xrefData.trailer });'],
  [
    '\t\t\t\t\t\tfor (const [objNum, entry] of stmData.entries) if (!combinedXRef.has(objNum)) combinedXRef.set(objNum, entry);',
    '\t\t\t\t\t\tinspectionSectionEntries[inspectionSection].xrefStm = stmData.entries;\n\t\t\t\t\t\tinspectionSectionEntries[inspectionSection].xrefStmAt = xrefStmOffset;\n\t\t\t\t\t\tinspectionSectionEntries[inspectionSection].xrefStmTrailer = stmData.trailer;\n\t\t\t\t\t\tfor (const [objNum, entry] of stmData.entries) inspectionMergeStreamEntry(combinedXRef, xrefData.entries, objNum, entry, this.scanner.bytes, xrefData.trailer.type === "stream" ? "stream" : "table", inspectionSection);',
  ],
  [
    '\t\t\t\t\t\tthis.warnings.push(`Error parsing /XRefStm at ${xrefStmOffset}: ${message}`);',
    '\t\t\t\t\t\tif (!inspectionReadAsPdfium(xrefParser, xrefStmOffset, inspectionSection, message)) inspectionSectionFailed = true;\n\t\t\t\t\t\tthis.warnings.push(`Error parsing /XRefStm at ${xrefStmOffset}: ${message}`);',
  ],
  ['\t\t\t\tthis.warnings.push(`Circular xref reference at offset ${offset}`);', '\t\t\t\tinspectionChainLooped = true;\n\t\t\t\tthis.warnings.push(`Circular xref reference at offset ${offset}`);'],
  // The engine takes a subsection that starts at 1 with the head of the free list as one that starts at 0. PDFium doesn't.
  ['\t\t\tcorrectedFirstObjNum = 0;', '\t\t\tcorrectedFirstObjNum = 0;\n\t\t\tinspectionRowsRenumbered = true;'],
  [
    '\t\tfor (let i = 0; i < parsedEntries.length; i++) entries.set(correctedFirstObjNum + i, parsedEntries[i]);',
    '\t\tfor (let i = 0; i < parsedEntries.length; i++) inspectionAddRow(entries, correctedFirstObjNum + i, parsedEntries[i]);',
  ],
  ['\t\t\tif (!entries.has(objNum)) entries.set(objNum, entry);', '\t\t\tinspectionAddRow(entries, objNum, entry, range.first + range.count);'],
  [
    '\t\t\t\tif (this.options.lenient) {\n\t\t\t\t\tthis.warnings.push(`Error parsing xref at ${offset}: ${message}`);',
    '\t\t\t\tinspectionChainStopped(offset);\n\t\t\t\tif (this.options.lenient) {\n\t\t\t\t\tthis.warnings.push(`Error parsing xref at ${offset}: ${message}`);',
  ],
]) {
  if (browserSource.split(shape).length !== 2) { throw new Error(`Unexpected xref chain shape: ${shape.trim().slice(0, 40)}`); }

  browserSource = browserSource.replace(shape, replacement);
}

// Offsets can count from the header when other bytes come before it, and whitespace and comments can come before a section. The
// adapter turns each offset into its place in the file where the engine reads it, so everything after that uses places in the file.
for (const [shape, replacement] of [
  [
    '\t\tconst startXRef = xrefParser.findStartXRef();\n\t\tconst { xref, trailer } = this.parseXRefChain(xrefParser, startXRef);',
    '\t\tconst startXRef = inspectionStartOffset(this.scanner.bytes, xrefParser.findStartXRef());\n\t\tconst { xref, trailer } = this.parseXRefChain(xrefParser, startXRef);',
  ],
  ['\t\t\tprev: trailer.getNumber("Prev")?.value', '\t\t\tprev: inspectionSectionOffset(this.scanner.bytes, trailer.getNumber("Prev")?.value)'],
  ['\t\t\tprev: stream.getNumber("Prev")?.value', '\t\t\tprev: inspectionSectionOffset(this.scanner.bytes, stream.getNumber("Prev")?.value)'],
  ['xrefData.trailer.getNumber("XRefStm")?.value;', 'inspectionSectionOffset(this.scanner.bytes, xrefData.trailer.getNumber("XRefStm")?.value);'],
  ['\t\t\ttype: "uncompressed",\n\t\t\toffset,\n', '\t\t\ttype: "uncompressed",\n\t\t\toffset: inspectionEntryOffset(offset),\n'],
  ['\t\t\t\t\t\toffset: field2,\n', '\t\t\t\t\t\toffset: inspectionEntryOffset(field2),\n'],
]) {
  if (browserSource.split(shape).length !== 2) { throw new Error(`Unexpected xref offset shape: ${shape.trim().slice(0, 40)}`); }

  browserSource = browserSource.replace(shape, replacement);
}

// The engine took the encryption settings and the file identifier from the newest trailer only, so a file whose last update left them out
// opened as if it weren't encrypted. PDFium merges the trailers, and so does the adapter.
for (const [shape, replacement] of [
  ['\t\tconst isEncrypted = isEncryptedTrailer(trailer);', '\t\tconst inspectionEncrypt = inspectionEncryption(trailer, xref, this.scanner);\n\t\tconst { isEncrypted } = inspectionEncrypt;'],
  ['const encryptRef = trailer.getRef("Encrypt");', 'const encryptRef = inspectionEncrypt.merged.getRef("Encrypt");'],
  ['encryptDictObj = trailer.getDict("Encrypt") ?? null;', 'encryptDictObj = inspectionEncrypt.merged.getDict("Encrypt") ?? null;'],
  ['const fileId = this.getFileId(trailer);', 'const fileId = inspectionFileId(inspectionEncrypt.merged, encryptionDict);'],
  ['\t\t\telse throw error;\n\t\t}\n\t\tconst inspectionReads', '\t\t\telse if (error instanceof ObjectParseError && !inspectionEncrypt.inChain) this.warnings.push(`Encryption error: the encryption dictionary can\'t be read. ${error.message}`);\n\t\t\telse throw error;\n\t\t}\n\t\tconst inspectionReads'],
  ['\t\t\tisEncrypted,\n', '\t\t\tisEncrypted,\n\t\t\tencryptEntry: inspectionEncrypt.report,\n'],
]) {
  if (browserSource.split(shape).length !== 2) { throw new Error(`Unexpected encryption settings shape: ${shape.trim().slice(0, 40)}`); }

  browserSource = browserSource.replace(shape, replacement);
}

// The engine only found a header that ends in the first 1,024 bytes.
const headerLimit = '\t\tconst searchLimit = Math.min(bytes.length, HEADER_SEARCH_LIMIT);';

if (browserSource.split(headerLimit).length !== 2) { throw new Error('Unexpected header search shape'); }

browserSource = browserSource.replace(headerLimit, '\t\tconst searchLimit = Math.min(bytes.length, INSPECTION_MAX_HEADER_OFFSET + PDF_HEADER.length);');

// PDFium reads an /XRefStm stream the engine rejects for a missing /Size or for /Index ranges that run past its data, and
// reads the /Index ranges as inspectionFittingRanges describes. When the engine rejects one, the adapter reads it again in
// this mode to work out the entry PDFium keeps for the catalogue; the inspector's index still leaves the stream out. Other
// faults stay errors, as PDFium handles them in different ways.
for (const [shape, replacement] of [
  [
    '\t\tconst size = stream.getNumber("Size")?.value;\n\t\tif (size === void 0) throw new XRefParseError("XRef stream missing /Size");',
    '\t\tconst size = stream.getNumber("Size")?.value ?? (inspectionPdfiumXRefStm ? 0 : void 0);\n\t\tif (size === void 0) throw new XRefParseError("XRef stream missing /Size");',
  ],
  [
    '\t\tfor (const range of ranges) for (let i = 0; i < range.count; i++) {',
    '\t\tfor (const range of inspectionPdfiumXRefStm ? inspectionFittingRanges(ranges, entrySize, decodedData.length) : ranges) for (let i = 0; i < range.count; i++) {',
  ],
  // The engine rejected a field of more than 6 bytes. PDFium only refuses widths that add up to more than 32 bits hold, and some signing
  // tools write 8 bytes for each offset.
  ...['w0', 'w1Val', 'w2Val'].map((width) => { return [`${width} instanceof PdfNumber ? ${width}.value : 0;`, `${width} instanceof PdfNumber ? Math.trunc(${width}.value) : 0;`]; }),
  [
    'const MAX_FIELD_WIDTH = 6;',
    'const MAX_FIELD_WIDTH = 2 ** 32 - 1;\n\t\tif (w1 + w2 + w3 > MAX_FIELD_WIDTH) throw new XRefParseError(`Invalid XRef stream field widths ${w1}, ${w2} and ${w3} (max ${MAX_FIELD_WIDTH} in total)`);',
  ],
  ['let entryType = w1 === 0 ? 1 : 0;', 'const entryType = w1 === 0 ? 1 : inspectionReaderField(decodedData, dataOffset, w1);\n\t\t\tconst inspectionSecond = dataOffset + w1;\n\t\t\tdataOffset += entrySize;'],
  ['\t\t\tfor (let j = 0; j < w1; j++) entryType = entryType * 256 + decodedData[dataOffset++];\n', ''],
  ['let field2 = 0;\n\t\t\tfor (let j = 0; j < w2; j++) field2 = field2 * 256 + decodedData[dataOffset++];', 'const field2 = inspectionRowField(decodedData, inspectionSecond, w2);'],
  ['let field3 = 0;\n\t\t\tfor (let j = 0; j < w3; j++) field3 = field3 * 256 + decodedData[dataOffset++];', 'const field3 = inspectionRowField(decodedData, inspectionSecond + w2, w3);'],
  [
    '\t\t\tinspectionAddRow(entries, objNum, entry, range.first + range.count);',
    '\t\t\tif ((entryType !== 0 && field2 > 0xffffffff) || field3 > 0xffffffff) inspectionAddWideRow(entries, objNum, entry, range.first + range.count, inspectionReaderField(decodedData, inspectionSecond, w2), inspectionReaderField(decodedData, inspectionSecond + w2, w3));\n\t\t\telse inspectionAddRow(entries, objNum, entry, range.first + range.count);',
  ],
]) {
  if (browserSource.split(shape).length !== 2) { throw new Error(`Unexpected xref stream shape: ${shape.trim().slice(0, 40)}`); }

  browserSource = browserSource.replace(shape, replacement);
}

// When the cross-references are broken, the engine rebuilt them and took the first /Type /Catalog object as the root,
// ignoring every trailer. PDFium uses the /Root of the last trailer it finds, so a decoy catalogue placed first could hide
// the actions readers run. Recovery now prefers trailer roots and records how it chose, so the viewer can say so.
for (const [shape, replacement] of [
  ['\t\tconst entries = this.scanForObjects();', '\t\tinspectionRecoveryReset();\n\t\tconst entries = this.scanForObjects();'],
  ['\t\tconst root = this.findRoot(entries, compressedEntries);', '\t\tconst root = inspectionRecoveredRoot(this, xref, entries, compressedEntries);'],
  // Decrypt the object streams of an encrypted file before reading them. The engine read them before it had the
  // encryption details, which recovery finds in the file's trailers, and the password, which only the document parser has.
  ['\t\tconst compressedEntries = this.extractFromObjectStreams(entries);', '\t\tconst compressedEntries = inspectionExtractObjectStreams(this, xref, entries);'],
  // The adapter has already put them in xref, where the engine let each one replace every other copy of its object.
  ['\t\t\txref.setCompressed(entry.objNum, entry.streamObjNum, entry.indexInStream);\n', ''],
  ['\t\tconst result = new BruteForceParser(this.scanner).recover();', '\t\tconst result = inspectionRecover(new BruteForceParser(this.scanner), this.options.credentials);'],
  // Copy /Encrypt, /ID and /Info into the rebuilt trailer, so a recovered encrypted file decrypts and keeps its info.
  [
    '\t\tconst trailer = new PdfDict([["Root", result.trailer.Root], ["Size", new PdfNumber(result.trailer.Size)]]);',
    '\t\tconst trailer = inspectionRecoveredTrailer(new PdfDict([["Root", result.trailer.Root], ["Size", new PdfNumber(result.trailer.Size)]]));',
  ],
  [
    '\t\t\tconst result = new IndirectObjectParser(this.scanner).parseObjectAt(offset);\n\t\t\tif (result.value instanceof PdfStream) return result.value;',
    '\t\t\tconst result = new IndirectObjectParser(this.scanner).parseObjectAt(offset);\n\t\t\tif (result.value instanceof PdfStream) inspectionRecoveryStream(offset, result, this.scanner);\n\t\t\tif (result.value instanceof PdfStream) return result.value;',
  ],
  // Keep only the reason. The engine tries every object here, so its "Failed to parse object N G as stream" is wrong for most,
  // and inspectionBrokenObjectWarnings words the warning once it knows whether the object can be read at all.
  ['\t\t\tthis.warnings.push(`Failed to parse object ${objNum} ${genNum} as stream: ${message}`);', '\t\t\tthis.warnings.push(message);'],
]) {
  if (browserSource.split(shape).length !== 2) { throw new Error(`Unexpected recovery shape: ${shape.trim().slice(0, 40)}`); }

  browserSource = browserSource.replace(shape, replacement);
}

// Upstream walks the page tree by recursion, which overflows the call stack on a /Kids chain a few thousand levels deep.
// This walk keeps a stack of /Kids arrays, one per level, and visits pages in the same order. It reads at most
// INSPECTION_MAX_PAGE_TREE_ENTRIES /Kids entries, and warns once about each node that contains itself. It also records where
// PDFium stops reading the tree.
// PDFium lists a page each time the tree leads to it, so the walk reads a /Pages node again each time it's listed, except
// inside itself. Nodes that list others twice double the pages at each level, and nodes that share one indirect /Kids array
// multiply them, so entries read again have their own, lower limit. Each node and array is still read in full once, so every page
// is listed at least once.
// The engine keeps objects by number and generation, so a reference with another generation reads the same object again, and
// decrypts it with the wrong key in an encrypted file. The walk reads each object with its own generation instead, which
// indexing has already done, and lists each page by it, so the page matches its indexed object.
const pageWalk = [
  '\t\t\tconst walkNode = (nodeOrRef, currentRef) => {',
  '\t\t\t\tif (nodeOrRef instanceof PdfRef) {',
  '\t\t\t\t\tconst key = `${nodeOrRef.objectNumber} ${nodeOrRef.generation}`;',
  '\t\t\t\t\tif (visited.has(key)) {',
  '\t\t\t\t\t\tthis.warnings.push(`Circular reference in page tree: ${key}`);',
  '\t\t\t\t\t\treturn;',
  '\t\t\t\t\t}',
  '\t\t\t\t\tvisited.add(key);',
  '\t\t\t\t\twalkNode(getObject(nodeOrRef), nodeOrRef);',
  '\t\t\t\t\treturn;',
  '\t\t\t\t}',
  '\t\t\t\tif (!(nodeOrRef instanceof PdfDict)) return;',
  '\t\t\t\tconst type = nodeOrRef.getName("Type");',
  '\t\t\t\tif (type?.value === "Page") {',
  '\t\t\t\t\tif (currentRef) pages.push(currentRef);',
  '\t\t\t\t} else if (type?.value === "Pages") {',
  '\t\t\t\t\tconst kids = nodeOrRef.getArray("Kids", getObject);',
  '\t\t\t\t\tif (kids) for (let i = 0; i < kids.length; i++) {',
  '\t\t\t\t\t\tconst kid = kids.at(i);',
  '\t\t\t\t\t\tif (kid instanceof PdfRef) walkNode(kid);',
  '\t\t\t\t\t\telse if (kid instanceof PdfDict) walkNode(kid);',
  '\t\t\t\t\t}',
  '\t\t\t\t}',
  '\t\t\t};',
  '\t\t\tconst catalog = getCatalog();',
  '\t\t\tif (!catalog) return pages;',
  '\t\t\tconst pagesRef = catalog.getRef("Pages");',
  '\t\t\tif (pagesRef) walkNode(pagesRef);',
  '\t\t\treturn pages;',
].join('\n');
const pageWalkReplacement = [
  '\t\t\tconst report = inspectionNewPageWalk();',
  '\t\t\tinspectionPageWalkReport = report;',
  '\t\t\tconst stack = [];',
  // Nodes by object number, or by dictionary for one written directly in /Kids, each with its owners.
  '\t\t\tconst open = new Map();',
  '\t\t\tconst read = new Map();',
  '\t\t\tconst empty = new Map();',
  '\t\t\tconst kidsRead = new Set();',
  // Arrays read under a node that isn't a /Type /Pages, with pages left out there that such a node still lists. Each is read in
  // full once more under one, and is false after that.
  '\t\t\tconst heldBack = new Map();',
  '\t\t\tconst looped = new Set();',
  '\t\t\tconst targets = new Map();',
  '\t\t\tconst mismatched = new Set();',
  '\t\t\tconst reads = new Map();',
  // An empty node's owners also give how many page numbers PDFium uses up in it.
  '\t\t\tconst has = (nodes, id, owner) => nodes.get(id)?.has(owner) ?? false;',
  '\t\t\tconst add = (nodes, id, owner) => nodes.set(id, (nodes.get(id) ?? new Set()).add(owner));',
  // The inspector indexes an object by the generation in its xref entry, which is 0 for one in an object stream.
  '\t\t\tconst indexedRef = (number) => {',
  '\t\t\t\tconst entry = xref.get(number);',
  '\t\t\t\treturn PdfRef.of(number, entry?.type === "uncompressed" ? entry.generation : 0);',
  '\t\t\t};',
  '\t\t\tconst readObject = (ref) => {',
  '\t\t\t\tconst number = ref.objectNumber;',
  '\t\t\t\tif (!reads.has(number)) {',
  '\t\t\t\t\tconst own = indexedRef(number);',
  '\t\t\t\t\tlet object = getObject(own);',
  '\t\t\t\t\tconst header = inspectionGenerations.get(number);',
  // The header and the xref entry can disagree, and each gives a key the object may be encrypted with.
  '\t\t\t\t\tif (object === null && header !== void 0 && header !== own.generation) object = getObject(PdfRef.of(number, header));',
  // The engine doesn't keep every failed read, such as one from a missing object stream.
  '\t\t\t\t\treads.set(number, object);',
  '\t\t\t\t}',
  // An object in an object stream has no header, and its generation is 0.
  '\t\t\t\tconst generation = inspectionGenerations.get(number) ?? (xref.get(number)?.type === "compressed" ? 0 : void 0);',
  '\t\t\t\tif (generation !== void 0 && generation !== ref.generation && !mismatched.has(number)) {',
  '\t\t\t\t\tmismatched.add(number);',
  '\t\t\t\t\tthis.warnings.push(`Generation mismatch for object ${number}: expected ${ref.generation}, got ${generation}`);',
  '\t\t\t\t}',
  '\t\t\t\treturn reads.get(number);',
  '\t\t\t};',
  // Where the objects this walk read are written, for a check that PDFium reads them the same way. An object stream stands for the objects
  // packed in it. null is for an object that is damaged, isn't in the stream its entry gives or has another number in its header.
  '\t\t\tconst sources = function* () {',
  '\t\t\t\tconst containers = new Set();',
  // PDFium can keep an older entry for an object. It ignores some free entries, and a free one with a higher generation hides a newer
  // object.
  '\t\t\t\tconst kept = inspectionReaderEntries();',
  '\t\t\t\tconst keptFree = (number) => (kept.entries.get(number)?.entry.type ?? "free") === "free";',
  '\t\t\t\tfor (const number of [trailer.getRef("Root").objectNumber, ...reads.keys()]) {',
  '\t\t\t\t\tconst entry = xref.get(number);',
  '\t\t\t\t\tconst isFree = (entry?.type ?? "free") === "free";',
  '\t\t\t\t\tif (isFree !== keptFree(number)) yield null;',
  '\t\t\t\t\tif (isFree) continue;',
  '\t\t\t\t\tif (entry.type === "uncompressed") {',
  '\t\t\t\t\t\tyield sourceAt(number);',
  '\t\t\t\t\t\tcontinue;',
  '\t\t\t\t\t}',
  '\t\t\t\t\tconst parser = objectStreamCache.get(entry.streamObjNum);',
  '\t\t\t\t\tif (parser?.index?.[entry.indexInStream]?.objNum !== number) yield null;',
  '\t\t\t\t\telse if (!containers.has(entry.streamObjNum)) {',
  '\t\t\t\t\t\tcontainers.add(entry.streamObjNum);',
  '\t\t\t\t\t\tconst source = sourceAt(entry.streamObjNum);',
  '\t\t\t\t\t\tconst damaged = inspectionStreamFlateFault(parser.stream) || inspectionStreamCiphertextFaults(parser.stream);',
  '\t\t\t\t\t\tyield source && !damaged && !keptFree(entry.streamObjNum) ? { ...source, decoded: parser.decodedData } : null;',
  '\t\t\t\t\t}',
  '\t\t\t\t}',
  '\t\t\t};',
  '\t\t\tconst sourceAt = (number) => {',
  '\t\t\t\tconst entry = xref.get(number);',
  '\t\t\t\tif (entry?.type !== "uncompressed") return null;',
  '\t\t\t\tconst read = inspectionObjectReads.get(`${number} ${entry.generation}`);',
  '\t\t\t\treturn read?.result.objNum === number ? { bytes: this.scanner.bytes, offset: inspectionObjectStart(this.scanner.bytes, entry.offset) } : null;',
  '\t\t\t};',
  '\t\t\tconst warnLoop = (id, name) => {',
  '\t\t\t\tif (!looped.has(id)) this.warnings.push("Circular reference in page tree: " + name);',
  '\t\t\t\tlooped.add(id);',
  '\t\t\t};',
  // An object can hold only a reference to another. Each chain of them is followed once, to the object it ends at.
  '\t\t\tconst targetOf = (first) => {',
  '\t\t\t\tconst chain = [];',
  '\t\t\t\tlet ref = first;',
  '\t\t\t\tlet node = readObject(ref);',
  '\t\t\t\twhile (node instanceof PdfRef && !targets.has(ref.objectNumber)) {',
  '\t\t\t\t\ttargets.set(ref.objectNumber, null);',
  '\t\t\t\t\tchain.push(ref.objectNumber);',
  '\t\t\t\t\tref = node;',
  '\t\t\t\t\tnode = readObject(ref);',
  '\t\t\t\t}',
  '\t\t\t\tconst target = node instanceof PdfRef ? targets.get(ref.objectNumber) : { node, ref };',
  '\t\t\t\tif (!target) warnLoop(ref.objectNumber, `${ref.objectNumber} ${ref.generation}`);',
  '\t\t\t\tfor (const number of chain) targets.set(number, target);',
  '\t\t\t\treturn target;',
  '\t\t\t};',
  '\t\t\tconst nameOf = (number) => `${number} ${indexedRef(number).generation}`;',
  '\t\t\tconst deepPlaces = new Map();',
  '\t\t\tlet directPages = 0;',
  // PDFium's page number at the node that is too deep for it.
  '\t\t\tlet deepSlot = 0;',
  // PDFium's page number where it first may run out of stack: at a node too many levels down, or in a loop.
  '\t\t\tlet riskSlot = Infinity;',
  // How many levels of nodes there are below each /Kids array the walk has read.
  '\t\t\tconst heights = new Map();',
  // PDFium's page number for the next page, from 0. It also gives numbers to entries that hold no dictionary.
  '\t\t\tlet slot = 0;',
  // An entry uses up numbers in its own node too, so an empty node's use is known however the walk reached it.
  '\t\t\tconst useSlots = (level, count) => {',
  '\t\t\t\tif (level) level.slots += count;',
  '\t\t\t\tif (!level?.lost) slot += count;',
  '\t\t\t};',
  // How many pages the tree lists under a node, as a range. An entry without a dictionary may stand for a page, and so may an empty
  // /Pages node. A loop, an unreadable /Kids or a part the walk leaves out may hold any number.
  '\t\t\tconst tally = (level, min, max) => {',
  '\t\t\t\tif (level) {',
  '\t\t\t\t\tlevel.min += min;',
  '\t\t\t\t\tlevel.max += max;',
  '\t\t\t\t}',
  '\t\t\t};',
  // Where a listed page's index and its PDFium page number stop going up together: the index and the number from there on.
  '\t\t\tconst shifts = [];',
  '\t\t\tlet shift = 0;',
  '\t\t\tconst notePageSlot = (pageSlot) => {',
  '\t\t\t\tif (pageSlot - pages.length === shift) return;',
  '\t\t\t\tshift = pageSlot - pages.length;',
  '\t\t\t\tshifts.push(pages.length, pageSlot);',
  '\t\t\t};',
  // How many pages PDFium counts in one /Kids array. It goes by /Type first here, and by /Kids for a dictionary without a page type.
  // Each array is counted once, and a node inside itself counts as empty.
  '\t\t\tconst dictOf = (kid) => {',
  '\t\t\t\tconst node = kid instanceof PdfRef ? readObject(kid) : kid;',
  '\t\t\t\treturn node instanceof PdfDict ? node : null;',
  '\t\t\t};',
  '\t\t\tconst ownCount = (node, value = node.get("Count", readObject)) => {',
  // PDFium reads a number as a 32-bit float, and true as 1.
  '\t\t\t\tconst count = value?.type === "number" ? Math.trunc(Math.fround(value.value)) : value?.type === "bool" && value.value ? 1 : 0;',
  '\t\t\t\treturn count > 0 && count < INSPECTION_PDFIUM_PAGE_LIMIT ? count : 0;',
  '\t\t\t};',
  // Compares a node's own /Count with the pages under it. PDFium uses the first one above 0 on the way down from the root.
  '\t\t\tconst usedDirections = new Set();',
  '\t\t\tconst checkCount = ({ leaf = false, max, min, used, value }, id, place) => {',
  '\t\t\t\tconst count = value?.type === "number" ? Math.trunc(Math.fround(value.value)) : NaN;',
  '\t\t\t\tif (!(count < min || count > max)) return;',
  '\t\t\t\tconst describe = () => ({ count: value.value, leaf, max, min, place: place() });',
  '\t\t\t\tif (used) {',
  // Only a count that is off in the same direction explains PDFium's, so the first of each is always described.
  '\t\t\t\t\tconst { first } = report.usedCountFaults;',
  '\t\t\t\t\tif (!usedDirections.has(count > max) && first.length >= INSPECTION_MAX_PAGE_TREE_FAULTS) first.pop();',
  '\t\t\t\t\tusedDirections.add(count > max);',
  '\t\t\t\t\tinspectionPageTreeFault(report.usedCountFaults, describe);',
  '\t\t\t\t\treturn;',
  '\t\t\t\t}',
  '\t\t\t\tconst { first } = report.countFaults;',
  '\t\t\t\tconst described = first.length;',
  '\t\t\t\tinspectionPageTreeFault(report.countFaults, describe);',
  '\t\t\t\tif (!rootCounts) unusedFaults.set(id, { described: first.length > described ? first[described] : null, leaf, max, min, value });',
  '\t\t\t};',
  // The walk can meet a node first where PDFium doesn't count it, and again where it does.
  '\t\t\tlet rootCounts = false;',
  '\t\t\tconst unusedFaults = new Map();',
  '\t\t\tconst useFault = (id, place) => {',
  '\t\t\t\tconst fault = unusedFaults.get(id);',
  '\t\t\t\tif (!fault) return;',
  '\t\t\t\tunusedFaults.delete(id);',
  '\t\t\t\tconst { count, first } = report.countFaults;',
  '\t\t\t\treport.countFaults = { count: count - 1, first: first.filter((item) => item !== fault.described) };',
  '\t\t\t\tcheckCount({ ...fault, used: true }, id, place);',
  '\t\t\t};',
  // Nodes without /Kids whose /Count is checked, by object number.
  '\t\t\tconst checkedLeaves = new Set();',
  '\t\t\tlet overLimit = false;',
  '\t\t\tlet countStopped = false;',
  // Set when an array being counted turns up again under another node, or one counted in a loop turns up later. PDFium only skips a node
  // it is inside, so it may count more or fewer pages there this time.
  '\t\t\tlet countDepends = false;',
  // How many levels down PDFium goes to count.
  '\t\t\tlet countLevels = 0;',
  '\t\t\tconst countKids = (rootNode, root) => {',
  '\t\t\t\tconst counts = new Map([[root, { height: 0, total: 0 }]]);',
  '\t\t\t\tconst openKids = new Map([[root, { depth: 0, node: rootNode }]]);',
  // loopsTo is the highest level that a loop below leads back to.
  '\t\t\t\tconst levels = [{ height: 0, kids: root, loopsTo: Infinity, next: 0, total: 0 }];',
  '\t\t\t\tlet entries = 0;',
  '\t\t\t\tfor (;;) {',
  '\t\t\t\t\tconst level = levels[levels.length - 1];',
  // PDFium gives up on a tree this large and opens the file without pages.
  '\t\t\t\t\tif (level.total >= INSPECTION_PDFIUM_PAGE_LIMIT) {',
  '\t\t\t\t\t\toverLimit = true;',
  '\t\t\t\t\t\treturn 0;',
  '\t\t\t\t\t}',
  '\t\t\t\t\tif (level.next >= level.kids.length) {',
  '\t\t\t\t\t\tlevels.pop();',
  '\t\t\t\t\t\tcounts.set(level.kids, level);',
  '\t\t\t\t\t\topenKids.delete(level.kids);',
  '\t\t\t\t\t\tif (levels.length === 0) return level.total;',
  '\t\t\t\t\t\tconst above = levels[levels.length - 1];',
  '\t\t\t\t\t\tabove.total += level.total;',
  '\t\t\t\t\t\tabove.height = Math.max(above.height, level.height + 1);',
  '\t\t\t\t\t\tabove.loopsTo = Math.min(above.loopsTo, level.loopsTo);',
  '\t\t\t\t\t\tlevel.inLoop = level.loopsTo <= levels.length;',
  '\t\t\t\t\t\tcontinue;',
  '\t\t\t\t\t}',
  // Enough entries to reach that limit in a tree the walk itself stops in.
  '\t\t\t\t\tif (++entries > 2 * INSPECTION_MAX_PAGE_TREE_ENTRIES) {',
  '\t\t\t\t\t\tcountStopped = true;',
  '\t\t\t\t\t\treturn 0;',
  '\t\t\t\t\t}',
  '\t\t\t\t\tconst node = dictOf(level.kids.at(level.next++));',
  // PDFium looks for a node it is inside before it looks at /Type. Only the root can be a /Type /Page here.
  '\t\t\t\t\tif (!node || node === rootNode) continue;',
  '\t\t\t\t\tconst type = node.getName("Type")?.value;',
  '\t\t\t\t\tif (type === "Page" || (type !== "Pages" && !node.has("Kids"))) {',
  '\t\t\t\t\t\tlevel.total++;',
  '\t\t\t\t\t\tcontinue;',
  '\t\t\t\t\t}',
  '\t\t\t\t\tconst own = ownCount(node);',
  '\t\t\t\t\tconst kids = own ? null : node.getArray("Kids", readObject);',
  '\t\t\t\t\tif (kids && !counts.has(kids)) {',
  '\t\t\t\t\t\tcounts.set(kids, { height: 0, total: 0 });',
  '\t\t\t\t\t\topenKids.set(kids, { depth: levels.length, node });',
  '\t\t\t\t\t\tcountLevels = Math.max(countLevels, levels.length);',
  '\t\t\t\t\t\tlevels.push({ height: 0, kids, loopsTo: Infinity, next: 0, total: 0 });',
  '\t\t\t\t\t} else {',
  '\t\t\t\t\t\tconst known = kids ? counts.get(kids) : { height: 0, total: own };',
  '\t\t\t\t\t\tconst open = kids && openKids.get(kids);',
  '\t\t\t\t\t\tif (open) level.loopsTo = Math.min(level.loopsTo, open.depth);',
  // What PDFium counts in a loop depends on the nodes it is inside, and they can differ from the first time.
  '\t\t\t\t\t\tif (open ? open.node !== node : known.inLoop) countDepends = true;',
  '\t\t\t\t\t\tcountLevels = Math.max(countLevels, levels.length + known.height);',
  '\t\t\t\t\t\tlevel.height = Math.max(level.height, known.height + 1);',
  '\t\t\t\t\t\tlevel.total += known.total;',
  '\t\t\t\t\t}',
  '\t\t\t\t}',
  '\t\t\t};',
  // While every dictionary so far adds as many pages to PDFium's count as it uses up, the next page is within it, so nothing is
  // counted until one doesn't.
  '\t\t\tlet counted = null;',
  '\t\t\tlet countsAgree = !inspectionPageWalkCountsFirst;',
  '\t\t\tinspectionPageWalkCountsFirst = false;',
  '\t\t\tlet listedUncounted = false;',
  // Pages listed under a node that isn't a /Type /Pages. Past PDFium's count, they aren't listed again.
  '\t\t\tconst listedApart = new Set();',
  // Objects left out past PDFium's count. The walk can still list one when another node leads to it.
  '\t\t\tconst leftOut = new Set();',
  // Pages written directly in /Kids that are left out: how many, and the first. null in leftOut keeps its place in the order.
  '\t\t\tconst directLeftOut = { count: 0, first: null };',
  '\t\t\tlet repeatLeftOut = null;',
  // Listed pages that PDFium can't reach through their entry, by index. Their entry has an issue of its own.
  '\t\t\tconst lostPages = [];',
  // Pages behind another reference beyond the one page number each such entry takes up. PDFium's count has them only from a /Count above,
  // as far as that one is higher than the page numbers used below it.
  '\t\t\tlet hiddenPages = 0;',
  '\t\t\tlet mostPages = Infinity;',
  '\t\t\tlet root = null;',
  '\t\t\tconst hidePages = (parent, max) => {',
  '\t\t\t\tif (!parent.lost) parent.hidden += Math.max(max - 1, 0);',
  '\t\t\t};',
  '\t\t\tconst pdfiumCount = () => {',
  '\t\t\t\tif (counted === null) {',
  '\t\t\t\t\tconst kids = root.getArray("Kids", readObject);',
  '\t\t\t\t\tcounted = root.has("Kids") ? ownCount(root) || (kids ? countKids(root, kids) : 0) : 1;',
  '\t\t\t\t}',
  '\t\t\t\treturn counted;',
  '\t\t\t};',
  // Where a node's /Kids array is: "2 0 /Kids", "6 0 " for an array that is an object, or a path through the direct nodes around it.
  '\t\t\tconst kidsPlace = (node, ref, kids, parent) => {',
  '\t\t\t\tconst array = node.getRef("Kids");',
  '\t\t\t\tif (array) return { levels: 0, place: nameOf(array.objectNumber) + " " };',
  '\t\t\t\tif (ref) return { levels: 0, place: nameOf(ref.objectNumber) + " /Kids" };',
  '\t\t\t\tif (parent.levels < INSPECTION_MAX_PLACE_LEVELS) return { levels: parent.levels + 1, place: entryPlace(parent) + "/Kids" };',
  // Deeper arrays are numbered, by the object they're in, so each still gives its pages their own places.
  '\t\t\t\tconst places = deepPlaces.get(kids) ?? new Map();',
  '\t\t\t\tif (!deepPlaces.has(kids)) deepPlaces.set(kids, places);',
  '\t\t\t\tif (!places.has(parent.owner)) places.set(parent.owner, `${nameOf(parent.owner)} …/Kids#${report.kidsVisits.length + 1}`);',
  '\t\t\t\treturn { levels: parent.levels, place: places.get(parent.owner) };',
  '\t\t\t};',
  // Called while the walk is on that entry.
  '\t\t\tconst entryPlace = (level) => `${level.place}[${level.next - 1}]`;',
  '\t\t\tconst noteIndirect = (parent, kid, ref, page) => {',
  '\t\t\t\tif (!parent.reread) {',
  '\t\t\t\t\tinspectionPageTreeFault(report.indirectEntries, () => ({ page, place: entryPlace(parent), target: nameOf(ref.objectNumber), through: nameOf(kid.objectNumber) }));',
  '\t\t\t\t}',
  '\t\t\t};',
  // How far into each array the walk has noted its entries, and listed the pages written in it, by the object that gives it its place. A
  // loop can lead back to an array before the first visit to it gets that far. PDFium's page numbers only go up, so once it has its
  // pages, none are listed further on.
  '\t\t\tconst notedTo = new Map();',
  '\t\t\tconst listedTo = new Map();',
  '\t\t\tconst isPassed = (marks, level) => (marks.get(level.kids)?.get(level.owner) ?? 0) >= level.next;',
  '\t\t\tconst pass = (marks, level) => {',
  '\t\t\t\tif (isPassed(marks, level)) return false;',
  '\t\t\t\tmarks.set(level.kids, (marks.get(level.kids) ?? new Map()).set(level.owner, level.next));',
  '\t\t\t\treturn true;',
  '\t\t\t};',
  // What is wrong with an entry PDFium gets no page from, or the type of the object there.
  '\t\t\tconst entryFault = (target) => {',
  '\t\t\t\tif (!target) return "loop";',
  '\t\t\t\tif (target.node) return target.node.type;',
  '\t\t\t\tconst entry = target.ref && xref.get(target.ref.objectNumber);',
  '\t\t\t\treturn entry ? (entry.type === "free" ? "free" : "unread") : "missing";',
  '\t\t\t};',
  // PDFium gives the entry a page number unless it's below another reference, where it doesn't look. A later visit can still give one.
  // Each node also keeps where such entries are in it, and the nodes that hold some, with how many page numbers come before each. An empty
  // node isn't read again, so its entries get their numbers from that.
  '\t\t\tconst unnumbered = new Set();',
  '\t\t\tconst numberEmpty = (entry, pageSlot) => {',
  '\t\t\t\tentry.slot = pageSlot;',
  // The walk may have left out pages before this one, or a node PDFium can take as a page.
  '\t\t\t\tentry.slotKnown = !report.repeatsStopped && report.unreadKids.count === 0;',
  '\t\t\t};',
  '\t\t\tconst holdUnnumbered = (level, item, before) => (level.unnumbered ??= []).push({ before: level.slots + before, item });',
  '\t\t\tconst giveNumber = (parent, noted, before) => {',
  '\t\t\t\tif (parent.lost) holdUnnumbered(parent, noted, before);',
  '\t\t\t\telse if (unnumbered.delete(noted)) numberEmpty(noted.entry, slot + before);',
  '\t\t\t};',
  '\t\t\tconst noteEmpty = (parent, kid, target, pageSlot, list = report.emptyEntries) => {',
  // After a loop, slot is Infinity, and so is the page number of every later entry.
  '\t\t\t\tconst before = pageSlot === slot ? 0 : pageSlot - slot;',
  '\t\t\t\tif (!pass(notedTo, parent)) {',
  '\t\t\t\t\tfor (const noted of unnumbered) {',
  '\t\t\t\t\t\tif (noted.kids !== parent.kids || noted.owner !== parent.owner || noted.next !== parent.next) continue;',
  '\t\t\t\t\t\tgiveNumber(parent, noted, before);',
  '\t\t\t\t\t\treturn;',
  '\t\t\t\t\t}',
  '\t\t\t\t\treturn;',
  '\t\t\t\t}',
  '\t\t\t\tinspectionPageTreeFault(list, () => {',
  '\t\t\t\t\tconst through = kid instanceof PdfRef && target?.ref.objectNumber !== kid.objectNumber;',
  '\t\t\t\t\tconst entry = {',
  '\t\t\t\t\t\tcertain: false,',
  '\t\t\t\t\t\tfault: entryFault(target),',
  '\t\t\t\t\t\tpage: null,',
  '\t\t\t\t\t\tpast: false,',
  '\t\t\t\t\t\tplace: entryPlace(parent),',
  '\t\t\t\t\t\tslot: null,',
  '\t\t\t\t\t\tslotKnown: false,',
  '\t\t\t\t\t\ttarget: target?.ref ? `${target.ref.objectNumber} ${target.ref.generation}` : null,',
  '\t\t\t\t\t\tthrough: through ? `${kid.objectNumber} ${kid.generation}` : null,',
  '\t\t\t\t\t};',
  '\t\t\t\t\tconst noted = { entry, kids: parent.kids, next: parent.next, owner: parent.owner };',
  '\t\t\t\t\tunnumbered.add(noted);',
  '\t\t\t\t\tgiveNumber(parent, noted, before);',
  '\t\t\t\t\treturn entry;',
  '\t\t\t\t});',
  '\t\t\t};',
  // Numbers the entries in an empty node from the page number PDFium gives the first one, or leaves that to the node above. The first
  // time the node is in an array is enough.
  '\t\t\tconst numberKnown = (parent, known) => {',
  '\t\t\t\tif (!known.unnumbered || unnumbered.size === 0) return;',
  '\t\t\t\tif (parent.lost) {',
  '\t\t\t\t\tif (known.heldIn !== parent.visit) holdUnnumbered(parent, known, 0);',
  '\t\t\t\t\tknown.heldIn = parent.visit;',
  '\t\t\t\t\treturn;',
  '\t\t\t\t}',
  '\t\t\t\tconst left = [{ before: slot, item: known }];',
  '\t\t\t\twhile (left.length > 0) {',
  '\t\t\t\t\tconst { before, item } = left.pop();',
  '\t\t\t\t\tif (item.entry) {',
  '\t\t\t\t\t\tif (unnumbered.delete(item)) numberEmpty(item.entry, before);',
  '\t\t\t\t\t\tcontinue;',
  '\t\t\t\t\t}',
  '\t\t\t\t\tconst held = item.unnumbered ?? [];',
  '\t\t\t\t\titem.unnumbered = null;',
  '\t\t\t\t\tfor (let index = held.length - 1; index >= 0; index--) left.push({ before: before + held[index].before, item: held[index].item });',
  '\t\t\t\t}',
  '\t\t\t};',
  '\t\t\tconst walkNode = (kid, parent) => {',
  '\t\t\t\tconst target = kid instanceof PdfRef ? targetOf(kid) : { node: kid };',
  '\t\t\t\tconst ref = target?.ref;',
  // PDFium gives an entry one page number, and nothing below it, when it doesn't lead to a dictionary within one reference.
  '\t\t\t\tconst indirect = ref !== void 0 && ref.objectNumber !== kid.objectNumber;',
  '\t\t\t\tconst lost = parent && (indirect || !(target?.node instanceof PdfDict));',
  '\t\t\t\tif (lost) {',
  '\t\t\t\t\tuseSlots(parent, 1);',
  '\t\t\t\t\tcountsAgree = false;',
  '\t\t\t\t}',
  '\t\t\t\tif (!(target?.node instanceof PdfDict)) {',
  '\t\t\t\t\tif (parent) noteEmpty(parent, kid, target, slot - 1);',
  '\t\t\t\t\ttally(parent, 0, 1);',
  '\t\t\t\t\treturn;',
  '\t\t\t\t}',
  '\t\t\t\tconst { node } = target;',
  '\t\t\t\tif (!parent) root = node;',
  // PDFium doesn't follow a reference in /Type here, so a root whose /Type leads to /Pages is a page too.
  '\t\t\t\tconst type = node.getName("Type")?.value;',
  // As in PDFium, /Kids makes a node, whatever /Type says. Any other dictionary is a page, except a root with /Type /Pages.
  // PDFium takes a stream without /Kids for a page too, and the walk lists one only when it's a /Type /Page. PDFium loads it unless it's a
  // /Type /Pages.
  '\t\t\t\tconst isNode = node.has("Kids");',
  '\t\t\t\tconst below = lost || parent?.lost;',
  '\t\t\t\tconst pageSlot = below ? slot - 1 : slot;',
  '\t\t\t\tif (!isNode && !lost) useSlots(parent, 1);',
  '\t\t\t\tconst mayCount = isNode || type === "Pages";',
  '\t\t\t\tconst value = mayCount ? node.get("Count", readObject) : null;',
  '\t\t\t\tconst own = mayCount ? ownCount(node, value) : 0;',
  // PDFium counts by /Type first, so it doesn't look for a count in a /Type /Page node, except in the root.
  '\t\t\t\tconst counting = parent ? parent.counting && !lost && type !== "Page" : isNode;',
  '\t\t\t\tconst used = counting && own > 0;',
  '\t\t\t\tif (!parent) rootCounts = used;',
  '\t\t\t\telse if (used && unusedFaults.size > 0) useFault(ref ? ref.objectNumber : node, () => (ref ? nameOf(ref.objectNumber) : entryPlace(parent)));',
  '\t\t\t\tif (!isNode) {',
  '\t\t\t\t\tconst isPage = type !== "Pages" && (type === "Page" || !(node instanceof PdfStream));',
  '\t\t\t\t\ttally(parent, isPage ? 1 : 0, 1);',
  '\t\t\t\t\tif (type === "Pages" && !(ref ? checkedLeaves.has(ref.objectNumber) : parent.reread)) {',
  '\t\t\t\t\t\tif (ref) checkedLeaves.add(ref.objectNumber);',
  '\t\t\t\t\t\tcheckCount({ leaf: true, max: 1, min: 0, used, value }, ref ? ref.objectNumber : node, () => (ref ? nameOf(ref.objectNumber) : entryPlace(parent)));',
  '\t\t\t\t\t}',
  '\t\t\t\t}',
  '\t\t\t\tif (countsAgree && (isNode ? type === "Page" || own > 0 : parent && type === "Pages")) countsAgree = false;',
  '\t\t\t\tif (!isNode && !parent && (type === "Pages" || node instanceof PdfStream)) {',
  '\t\t\t\t\treport.rootWithoutKids = { isStream: node instanceof PdfStream, loads: type !== "Pages", place: nameOf(ref.objectNumber) };',
  '\t\t\t\t}',
  // A listed page behind another reference gets its issue where it's listed.
  '\t\t\t\tif (!isNode && parent && node instanceof PdfStream) {',
  '\t\t\t\t\tif (!indirect) noteEmpty(parent, kid, target, pageSlot, type === "Pages" ? report.emptyEntries : report.streamEntries);',
  '\t\t\t\t\telse if (type !== "Page") noteIndirect(parent, kid, ref, null);',
  '\t\t\t\t}',
  '\t\t\t\tif (!isNode && (node instanceof PdfStream ? type !== "Page" : !parent && type === "Pages")) return;',
  // PDFium stops at its page count. Past that, only /Type /Page objects under /Type /Pages nodes are listed, which another reader
  // may show, unless they are listed already from another node.
  '\t\t\t\tconst isTyped = ref && type === "Page";',
  '\t\t\t\tconst isOrdinary = isTyped && parent?.typed;',
  '\t\t\t\tif (!isNode && !(isOrdinary && !listedApart.has(ref.objectNumber)) && !countsAgree && pageSlot >= pdfiumCount()) {',
  // The node above can still give this page when the walk reaches it another way, so it doesn't count as empty or read.
  '\t\t\t\t\tif (isTyped && !isOrdinary && parent) parent.mayHoldMore = parent.heldBack = true;',
  // An empty /Type /Pages is no page to another reader either.
  '\t\t\t\t\tif (!isOrdinary && type !== "Pages") {',
  '\t\t\t\t\t\tif (indirect) noteIndirect(parent, kid, ref, null);',
  '\t\t\t\t\t\tif (ref) leftOut.add(ref.objectNumber);',
  '\t\t\t\t\t\telse if (isPassed(listedTo, parent)) repeatLeftOut ??= entryPlace(parent);',
  '\t\t\t\t\t\telse if (pass(notedTo, parent)) {',
  '\t\t\t\t\t\t\treport.uncountedPage ??= entryPlace(parent);',
  '\t\t\t\t\t\t\tif (directLeftOut.count++ === 0) {',
  '\t\t\t\t\t\t\t\tdirectLeftOut.first = report.uncountedPage;',
  '\t\t\t\t\t\t\t\tleftOut.add(null);',
  '\t\t\t\t\t\t\t}',
  '\t\t\t\t\t\t}',
  '\t\t\t\t\t} else if (isOrdinary) {',
  // Listed already from a node that isn't a /Type /Pages.
  '\t\t\t\t\t\tif (indirect) noteIndirect(parent, kid, ref, null);',
  '\t\t\t\t\t\trepeatLeftOut ??= nameOf(ref.objectNumber);',
  '\t\t\t\t\t}',
  '\t\t\t\t\treturn;',
  '\t\t\t\t}',
  '\t\t\t\tif (!isNode && !isOrdinary) {',
  '\t\t\t\t\tif (countsAgree) listedUncounted = true;',
  '\t\t\t\t\tif (isTyped) listedApart.add(ref.objectNumber);',
  '\t\t\t\t}',
  '\t\t\t\tif (parent && indirect) noteIndirect(parent, kid, ref, isNode ? null : pages.length + 1);',
  '\t\t\t\tif (!isNode) {',
  '\t\t\t\t\tif (!ref && (report.directStopped || (!parent.reread && ++directPages > INSPECTION_MAX_DIRECT_PAGES))) {',
  '\t\t\t\t\t\treport.directStopped = true;',
  '\t\t\t\t\t\treturn;',
  '\t\t\t\t\t}',
  '\t\t\t\t\tif (!ref) {',
  '\t\t\t\t\t\tpass(listedTo, parent);',
  '\t\t\t\t\t\treport.directPages.set(pages.length, entryPlace(parent));',
  '\t\t\t\t\t}',
  '\t\t\t\t\tnotePageSlot(pageSlot);',
  '\t\t\t\t\tif (below) lostPages.push(pages.length);',
  '\t\t\t\t\tpages.push(indexedRef(ref ? ref.objectNumber : parent.owner));',
  '\t\t\t\t\treport.kidsEntries.push(parent ? parent.holder : -1, parent ? parent.next - 1 : -1, parent ? parent.visit : -1);',
  '\t\t\t\t\treturn;',
  '\t\t\t\t}',
  // A direct node can list itself through an indirect /Kids array, which returns the same dictionary each time. Object numbers
  // that share an offset share the dictionaries in it, so a direct node goes with the object it's written in.
  '\t\t\t\tconst id = ref ? ref.objectNumber : node;',
  '\t\t\t\tconst owner = ref ? void 0 : parent.owner;',
  '\t\t\t\tif (has(open, id, owner)) {',
  '\t\t\t\t\twarnLoop(id, ref ? `${ref.objectNumber} ${ref.generation}` : "a direct /Pages dictionary");',
  '\t\t\t\t\tif (parent.id !== id || parent.nodeOwner !== owner) {',
  '\t\t\t\t\t\tparent.mayHoldMore = true;',
  '\t\t\t\t\t\tparent.max = Infinity;',
  // PDFium goes round the loop until it has the pages it counted, so it gets no further than this.
  '\t\t\t\t\t\tif (!below) {',
  '\t\t\t\t\t\t\triskSlot = Math.min(riskSlot, slot);',
  '\t\t\t\t\t\t\tslot = Infinity;',
  '\t\t\t\t\t\t}',
  '\t\t\t\t\t\tcountsAgree = false;',
  '\t\t\t\t\t}',
  '\t\t\t\t\treturn;',
  '\t\t\t\t}',
  '\t\t\t\tconst again = has(read, id, owner);',
  '\t\t\t\tconst kids = node.getArray("Kids", readObject);',
  '\t\t\t\tconst height = heights.get(kids) ?? 0;',
  '\t\t\t\tif (!below && stack.length + height > INSPECTION_PDFIUM_SAFE_PAGE_LEVELS) riskSlot = Math.min(riskSlot, slot);',
  '\t\t\t\tif (parent && !lost) parent.height = Math.max(parent.height, height + 1);',
  '\t\t\t\tconst typed = type === "Pages" && (parent?.typed ?? true);',
  '\t\t\t\tif (again && report.repeatsStopped && !(typed && heldBack.size > 0)) {',
  '\t\t\t\t\tparent.max = Infinity;',
  '\t\t\t\t\treturn;',
  '\t\t\t\t}',
  '\t\t\t\tif (again && has(empty, id, owner)) {',
  '\t\t\t\t\tconst known = empty.get(id).get(owner);',
  '\t\t\t\t\tconst { max, min, slots } = known;',
  '\t\t\t\t\tif (!lost) {',
  '\t\t\t\t\t\tnumberKnown(parent, known);',
  '\t\t\t\t\t\tuseSlots(parent, slots);',
  '\t\t\t\t\t}',
  '\t\t\t\t\tif (lost) hidePages(parent, max);',
  '\t\t\t\t\ttally(parent, min, max);',
  '\t\t\t\t\treturn;',
  '\t\t\t\t}',
  '\t\t\t\tadd(read, id, owner);',
  '\t\t\t\tconst place = () => (ref ? nameOf(ref.objectNumber) : entryPlace(parent));',
  // PDFium takes a root it can't read any /Kids from as page 1 itself, if it's a /Type /Page and /Count says there is a page.
  '\t\t\t\tif (!kids && !parent && type === "Page") {',
  '\t\t\t\t\treport.rootPage = { empty: pdfiumCount() === 0, place: place(), reference: node.get("Kids", readObject) instanceof PdfRef };',
  '\t\t\t\t\tpages.push(indexedRef(ref.objectNumber));',
  '\t\t\t\t\treport.kidsEntries.push(-1, -1, -1);',
  '\t\t\t\t\treturn;',
  '\t\t\t\t}',
  '\t\t\t\tif (!again && node.getName("Type", readObject)?.value === "Page") {',
  '\t\t\t\t\tinspectionPageTreeFault(report.pageNodes, place);',
  '\t\t\t\t\tconst holder = ref ? ref.objectNumber : owner;',
  '\t\t\t\t\treport.pageNodeCounts.set(holder, (report.pageNodeCounts.get(holder) ?? 0) + 1);',
  '\t\t\t\t}',
  '\t\t\t\tif (!kids) {',
  '\t\t\t\t\ttally(parent, 0, Infinity);',
  '\t\t\t\t\tif (!again) inspectionPageTreeFault(report.unreadKids, () => ({ place: place(), reference: node.get("Kids", readObject) instanceof PdfRef }));',
  '\t\t\t\t\treturn;',
  '\t\t\t\t}',
  // Nodes can share one /Kids array, through a reference or an offset. Reading it through another node only repeats what the
  // first one lists.
  '\t\t\t\tconst reread = again || kidsRead.has(kids);',
  '\t\t\t\tconst due = typed && heldBack.get(kids) === true;',
  '\t\t\t\tif (due) heldBack.set(kids, false);',
  '\t\t\t\tif (again && report.repeatsStopped && !due) {',
  '\t\t\t\t\tparent.max = Infinity;',
  '\t\t\t\t\treturn;',
  '\t\t\t\t}',
  '\t\t\t\tif (stack.length >= INSPECTION_PDFIUM_MAX_PAGE_LEVEL && report.pdfiumPages === null) {',
  '\t\t\t\t\treport.pdfiumPages = pages.length;',
  '\t\t\t\t\tdeepSlot = slot;',
  '\t\t\t\t}',
  '\t\t\t\tadd(open, id, owner);',
  '\t\t\t\tkidsRead.add(kids);',
  '\t\t\t\tconst kidsHolder = node.getRef("Kids")?.objectNumber ?? ref?.objectNumber;',
  '\t\t\t\tstack.push({',
  '\t\t\t\t\t...kidsPlace(node, ref, kids, parent),',
  // The object whose value or /Kids is this array, or -1 when a direct node holds it.
  '\t\t\t\t\tholder: kidsHolder ?? -1,',
  '\t\t\t\t\tid,',
  '\t\t\t\t\tmayHoldMore: false,',
  '\t\t\t\t\tmax: 0,',
  '\t\t\t\t\tmin: 0,',
  '\t\t\t\t\tagain,',
  '\t\t\t\t\tcounting: counting && own === 0,',
  '\t\t\t\t\theight: 0,',
  '\t\t\t\t\thidden: 0,',
  '\t\t\t\t\town,',
  '\t\t\t\t\tpageType: type === "Page",',
  '\t\t\t\t\tused,',
  '\t\t\t\t\tvalue,',
  '\t\t\t\t\tkids,',
  '\t\t\t\t\tnext: 0,',
  '\t\t\t\t\tnodeOwner: owner,',
  '\t\t\t\t\towner: kidsHolder ?? owner,',
  '\t\t\t\t\tlost: below,',
  '\t\t\t\t\tpagesBefore: pages.length,',
  '\t\t\t\t\trepeated: reread && !due,',
  '\t\t\t\t\treread,',
  '\t\t\t\t\theldBack: false,',
  '\t\t\t\t\tslots: 0,',
  '\t\t\t\t\tthroughLost: lost,',
  '\t\t\t\t\ttyped,',
  '\t\t\t\t\tvisit: report.kidsVisits.length,',
  '\t\t\t\t});',
  '\t\t\t\treport.kidsVisits.push({ after: Infinity, before: pages.length });',
  '\t\t\t};',
  // Takes a node off the stack, checks its /Count and adds its pages to the node above.
  '\t\t\tconst countNode = () => {',
  '\t\t\t\tconst level = stack.pop();',
  '\t\t\t\tconst parent = stack[stack.length - 1];',
  '\t\t\t\tif (!level.again) checkCount(level, level.id, () => (typeof level.id === "number" ? nameOf(level.id) : entryPlace(parent)));',
  // Going by its /Type, a /Type /Page node is one page itself to the node above.
  '\t\t\t\tif (level.pageType) {',
  '\t\t\t\t\tlevel.min = Math.min(level.min, 1);',
  '\t\t\t\t\tlevel.max = Math.max(level.max, 1);',
  '\t\t\t\t}',
  '\t\t\t\tif (level.used) hiddenPages += Math.min(level.hidden, Math.max(level.own - level.slots, 0));',
  '\t\t\t\telse if (parent) parent.hidden += level.hidden;',
  '\t\t\t\tif (level.throughLost) hidePages(parent, level.max);',
  '\t\t\t\ttally(parent, level.min, level.max);',
  '\t\t\t\tif (!parent) mostPages = level.max;',
  '\t\t\t\treturn level;',
  '\t\t\t};',
  '\t\t\tconst leaveNode = () => {',
  '\t\t\t\tconst level = countNode();',
  '\t\t\t\treport.kidsVisits[level.visit].after = pages.length;',
  '\t\t\t\tconst parent = stack[stack.length - 1];',
  '\t\t\t\topen.get(level.id).delete(level.nodeOwner);',
  // Inside a loop, a node can come out empty only because the walk is already inside one of its kids.
  '\t\t\t\tconst known = { max: level.max, min: level.min, slots: level.slots, unnumbered: level.unnumbered };',
  '\t\t\t\tif (parent && !level.throughLost) {',
  '\t\t\t\t\tif (parent.lost) numberKnown(parent, known);',
  '\t\t\t\t\tparent.slots += level.slots;',
  '\t\t\t\t}',
  '\t\t\t\theights.set(level.kids, Math.max(heights.get(level.kids) ?? 0, level.height));',
  '\t\t\t\tif (parent && !level.throughLost) parent.height = Math.max(parent.height, level.height + 1);',
  '\t\t\t\tif (level.mayHoldMore && parent) parent.mayHoldMore = true;',
  '\t\t\t\tif (level.heldBack) {',
  '\t\t\t\t\tif (parent) parent.heldBack = true;',
  '\t\t\t\t\tif (!heldBack.has(level.kids)) heldBack.set(level.kids, true);',
  '\t\t\t\t}',
  '\t\t\t\tif (!level.mayHoldMore && pages.length === level.pagesBefore) {',
  '\t\t\t\t\tempty.set(level.id, (empty.get(level.id) ?? new Map()).set(level.nodeOwner, known));',
  '\t\t\t\t}',
  '\t\t\t};',
  '\t\t\tconst catalog = getCatalog();',
  '\t\t\tif (!catalog) return pages;',
  '\t\t\tconst pagesRef = catalog.getRef("Pages");',
  '\t\t\tif (pagesRef) walkNode(pagesRef);',
  '\t\t\tlet entries = 0;',
  '\t\t\tlet repeatedEntries = 0;',
  '\t\t\tlet repeatsStoppedAt = null;',
  '\t\t\twhile (stack.length > 0) {',
  '\t\t\t\tconst level = stack[stack.length - 1];',
  '\t\t\t\tif (level.next >= level.kids.length) {',
  '\t\t\t\t\tleaveNode();',
  '\t\t\t\t\tcontinue;',
  '\t\t\t\t}',
  '\t\t\t\tif (level.repeated && ++repeatedEntries > INSPECTION_MAX_REPEATED_PAGE_TREE_ENTRIES) {',
  '\t\t\t\t\treport.repeatsStopped = true;',
  '\t\t\t\t\trepeatsStoppedAt ??= pages.length;',
  '\t\t\t\t\tlevel.max = Infinity;',
  '\t\t\t\t\tleaveNode();',
  '\t\t\t\t\tcontinue;',
  '\t\t\t\t}',
  '\t\t\t\tif (!level.repeated && ++entries > INSPECTION_MAX_PAGE_TREE_ENTRIES) {',
  '\t\t\t\t\treport.stopped = true;',
  '\t\t\t\t\tbreak;',
  '\t\t\t\t}',
  '\t\t\t\tconst kid = level.kids.at(level.next++);',
  '\t\t\t\tif (kid instanceof PdfRef || kid instanceof PdfDict) walkNode(kid, level);',
  '\t\t\t\telse {',
  '\t\t\t\t\tnoteEmpty(level, kid, { node: kid }, slot);',
  '\t\t\t\t\tuseSlots(level, 1);',
  '\t\t\t\t\ttally(level, 0, 1);',
  '\t\t\t\t\tcountsAgree = false;',
  '\t\t\t\t}',
  '\t\t\t}',
  // A total past PDFium's limit leaves it without pages, and only the whole tree shows that. The walk starts again when it listed
  // pages before it knew.
  '\t\t\tconst hasKids = root?.has("Kids");',
  '\t\t\tconst hasEmpty = report.emptyEntries.count + report.streamEntries.count > 0;',
  '\t\t\tconst mayDiffer = !countsAgree || report.stopped || slot >= INSPECTION_PDFIUM_PAGE_LIMIT;',
  // Repeats the walk left out can take the count past the limit too. The pages it listed stay then, and only the count is reported.
  '\t\t\tif (hasKids && (mayDiffer || report.repeatsStopped || hasEmpty)) pdfiumCount();',
  // PDFium follows two references to the root.
  '\t\t\tconst rootTarget = pagesRef && readObject(pagesRef);',
  '\t\t\tconst findsRoot = !(rootTarget instanceof PdfRef) || !(readObject(rootTarget) instanceof PdfRef);',
  '\t\t\tif (report.rootWithoutKids) report.rootWithoutKids.certain = findsRoot;',
  '\t\t\tif (report.rootWithoutKids || hasEmpty) report.sources = sources;',
  '\t\t\tif (listedUncounted && mayDiffer && counted === 0 && overLimit) {',
  '\t\t\t\tinspectionPageWalkCountsFirst = true;',
  '\t\t\t\treturn getPages();',
  '\t\t\t}',
  '\t\t\twhile (stack.length > 0) {',
  '\t\t\t\tstack[stack.length - 1].max = Infinity;',
  '\t\t\t\tcountNode();',
  '\t\t\t}',
  '\t\t\tconst listed = new Set(leftOut.size > 0 ? pages.map(({ objectNumber }) => objectNumber) : []);',
  '\t\t\tfor (const number of leftOut) {',
  '\t\t\t\tif (!listed.has(number)) continue;',
  '\t\t\t\trepeatLeftOut ??= nameOf(number);',
  '\t\t\t\tleftOut.delete(number);',
  '\t\t\t}',
  '\t\t\tif (report.uncountedPage === null && leftOut.size > 0) {',
  '\t\t\t\tfor (const number of leftOut) {',
  '\t\t\t\t\treport.uncountedPage = nameOf(number);',
  '\t\t\t\t\tbreak;',
  '\t\t\t\t}',
  '\t\t\t}',
  '\t\t\tif (hasKids && counted !== null && !countStopped && report.rootPage === null) {',
  '\t\t\t\tlet from = null;',
  // Page numbers only go up, so every page from the first one past the count on is past it too.
  '\t\t\t\tfor (let i = -2; i < shifts.length && from === null; i += 2) {',
  '\t\t\t\t\tconst [index, number] = i < 0 ? [0, 0] : [shifts[i], shifts[i + 1]];',
  '\t\t\t\t\tconst first = Math.max(index, index + counted - number);',
  '\t\t\t\t\tif (first < (shifts[i + 2] ?? pages.length)) from = first;',
  '\t\t\t\t}',
  '\t\t\t\tconst past = from === null ? 0 : pages.length - from;',
  '\t\t\t\tconst exact = !report.stopped && !report.repeatsStopped && report.unreadKids.count === 0;',
  '\t\t\t\tconst [firstObject] = leftOut;',
  // The walk has left repeats out by then, so an earlier page can be the first one past the count.
  '\t\t\t\tconst fromUnsure = from !== null && repeatsStoppedAt !== null && from >= repeatsStoppedAt;',
  // Going round a loop changes what PDFium counts, unless the root gives the number.
  '\t\t\t\tconst isKnown = findsRoot && !countDepends && (slot !== Infinity || ownCount(root) > 0);',
  // PDFium must also have its pages before it may run out of stack.
  '\t\t\t\tconst countKnown = isKnown && countLevels <= INSPECTION_PDFIUM_SAFE_PAGE_LEVELS;',
  '\t\t\t\tconst hasPages = countKnown && counted <= riskSlot;',
  '\t\t\t\tfor (const entry of [...report.emptyEntries.first, ...report.streamEntries.first]) {',
  '\t\t\t\t\tif (entry.slot === null) entry.certain = findsRoot;',
  // PDFium rebuilds the cross-references when it counts no pages, and can then find other objects.
  '\t\t\t\t\telse if (counted === 0) entry.certain = overLimit && countKnown;',
  '\t\t\t\t\telse if (entry.slot >= counted) entry.certain = entry.past = hasPages;',
  '\t\t\t\t\telse if (countKnown && entry.slotKnown && entry.slot < riskSlot) {',
  '\t\t\t\t\t\tentry.certain = true;',
  '\t\t\t\t\t\tentry.page = entry.slot + 1;',
  '\t\t\t\t\t}',
  '\t\t\t\t}',
  '\t\t\t\tconst difference = {',
  '\t\t\t\t\tcount: counted,',
  '\t\t\t\t\tcertain: hasPages,',
  // Entries behind another reference have issues of their own, and those can be all there is.
  '\t\t\t\t\texplained: !overLimit && (counted > slot ? counted - slot <= hiddenPages : leftOut.size === 0 && past > 0 && lostPages[lostPages.length - past] === from),',
  '\t\t\t\t\tleftOut: leftOut.size + Math.max(directLeftOut.count - 1, 0),',
  '\t\t\t\t\tfirstLeftOut: firstObject === null ? directLeftOut.first : firstObject === void 0 ? null : nameOf(firstObject),',
  '\t\t\t\t\tlistedFrom: fromUnsure ? null : from,',
  '\t\t\t\t\tlistedFromUnsure: fromUnsure,',
  '\t\t\t\t\toverLimit,',
  // Whether only wrong counts take PDFium's total that high.
  '\t\t\t\t\toverLimitByCount: overLimit && mostPages < INSPECTION_PDFIUM_PAGE_LIMIT,',
  '\t\t\t\t\tplace: nameOf(targetOf(pagesRef).ref.objectNumber),',
  '\t\t\t\t\trootCount: inspectionNumber(root.get("Count", readObject)),',
  // A listed page left out where the tree gives it again, when nothing else is.
  '\t\t\t\t\trepeatLeftOut: from === null && leftOut.size === 0 ? repeatLeftOut : null,',
  '\t\t\t\t\tunloadable: exact && counted > slot ? slot + 1 : null,',
  '\t\t\t\t};',
  '\t\t\t\tif (overLimit || from !== null || difference.leftOut > 0 || difference.repeatLeftOut !== null || difference.unloadable !== null) {',
  '\t\t\t\t\treport.pageCount = difference;',
  '\t\t\t\t\treport.sources = sources;',
  '\t\t\t\t}',
  // PDFium can go down that far after a loop, before it has the pages it counted.
  '\t\t\t\treport.depthPastCount = isKnown && report.pdfiumPages !== null && deepSlot !== Infinity && deepSlot >= counted;',
  '\t\t\t}',
  '\t\t\treturn pages;',
].join('\n');

if (browserSource.split(pageWalk).length !== 2) { throw new Error('Unexpected page tree walk shape'); }

browserSource = browserSource.replace(pageWalk, () => { return pageWalkReplacement; });

// Relocating the bundle must preserve every dependency's engine-local resolution.
// The complete upstream source is hash-pinned above; only static bare imports move.
const relocated = browserSource.replace(/^(import .+? from )"([^".][^"]*)";/gm, (_, prefix, specifier) => {
  const target = specifier === 'lru-cache' ? lruBrowser : fromEngine.resolve(specifier);
  const path = relative(fileURLToPath(out), target).split('\\').join('/');

  return `${prefix}${JSON.stringify(path.startsWith('.') ? path : './' + path)};`;
});

await writeFile(new URL('libpdf-inspection.mjs', out), relocated.replace(/\/\/# sourceMappingURL=.*$/m, '') + adapter);
await writeFile(new URL('libpdf-inspection.d.mts', out), `
import type { PdfDict, PdfObject, PdfRef, PdfStream } from '@libpdf/core';
export type XRefEntry = ({ type:'free'; generation:number; nextFree:number } | { type:'uncompressed'; generation:number; offset:number } | { type:'compressed'; streamObjNum:number; indexInStream:number }) & { skipped?:'late'|'replaced' };
export interface ParsedDocument { version:string; trailer:PdfDict; xref:Map<number,XRefEntry>; warnings:string[]; recoveredViaBruteForce:boolean; isEncrypted:boolean; encryptEntry:EncryptEntry; encryption:{ permissionsRaw:number; revision:number }|null; isAuthenticated:boolean; securityHandler:object|null; authenticate(password:string):boolean; getObject(ref:PdfRef):PdfObject|null; getHeaderGeneration(objectNumber:number):number|undefined; getObjectRead(ref:PdfRef):{ result?:{ genNum:number; objNum:number; end?:number; stop?:number; dictEnd?:number } }|undefined; getCatalog():PdfDict|null; getPageCount():number; getPages():PdfRef[] }
export interface EncryptEntry { value?:PdfObject; hasLaterStream:boolean; source?:{ offset:number; place:'section'|'stream'|'trailer'; end:number }; stored:(number|undefined)[] }
export class InspectionScanner { constructor(bytes:Uint8Array); position:number }
export class InspectionDocumentParser { constructor(scanner:InspectionScanner, options?:{lenient?:boolean;credentials?:string}); parse():ParsedDocument }
export class InspectionXRefParser { constructor(scanner:InspectionScanner); findStartXRef():number }
export function inspectionResetDecodedCache():void;
export function inspectionResolveDecodeParms(stream:PdfStream, resolve:(ref:PdfRef)=>PdfObject|null):void;
export function inspectionShortRowMessage(stream:PdfStream):string|undefined;
export function inspectionObjectStreamShortRowMessage(stream:PdfStream):string|undefined;
export function inspectionStructureShortRowList():Map<number,{ kind:'cross-reference'|'object'; message:string; objectNumber?:number }>;
export function inspectionReadDecoded(stream:PdfStream):Uint8Array;
export interface XRefConflict { objectNumber:number; table:XRefEntry; stream:XRefEntry; used:'table'|'stream'; section:'table'|'stream' }
export function inspectionXRefConflictList():XRefConflict[];
export function inspectionCountsFromHeader():boolean;
export function inspectionHeaderLeadsToSection(bytes:Uint8Array):boolean;
export function inspectionParseByScanning(bytes:Uint8Array, credentials?:string):ParsedDocument;
export function inspectionParseFromHeader(bytes:Uint8Array, credentials?:string):ParsedDocument;
export function inspectionSectionGap():'startxref'|'other'|undefined;
export function inspectionSectionsLoad(bytes:Uint8Array, isPlain:(offset:number)=>boolean):boolean|undefined;
export interface RecoveryRoot { source:'trailer'|'scan'|'pages'; limited:boolean; trailer?:{ offset:number; kind:'trailer'|'stream' }; rejected:{ count:number; offset:number; kind:'trailer'|'stream'; root:string; reason:'missing'|'not-catalog' }|null; unreadStreams:{ count:number; first:string }|null; decryptedStreams:{ count:number; first:string }|null; encryptedRoot?:'unusable'|'other'; trailerKeys:{ key:'Encrypt'|'ID'|'Info'; offset:number; kind:'trailer'|'stream' }[] }
export function inspectionRecoveryReport():RecoveryRoot|null;
export function inspectionReaderSkippedNumbers():number[];
export function inspectionReaderEntry(objectNumber:number):{ entry?:XRefEntry; complete:boolean; repeated:boolean; unparsed?:true };
export interface ReaderEntries { entries:Map<number, { entry:XRefEntry; unparsed?:true; from?:'table'|'stream' }>; complete:boolean; first?:{ objectNumber:number; entry:XRefEntry }; oldest:Map<number, XRefEntry>; renumbered:boolean; repeated:boolean; looped:boolean }
export function inspectionListedInStream(objectNumber:number, container?:number):boolean;
export function inspectionPackedData(stream:PdfStream):{ data:Uint8Array; starts:number[] };
export function inspectionPackedNumbers(container:number):Set<number>;
export function inspectionReaderEntries():ReaderEntries;
export function inspectionOlderTrailers(newestTrailer:PdfDict):{ before:boolean; trailer:PdfDict }[];
export type XRefStmFault = 'missing'|'stream'|'object-number'|'prev'|'size'|'widths'|'width-sum';
export function inspectionReaderXRefStmFailure(bytes:Uint8Array, objectStream:((objectNumber:number, offset:number)=>PdfStream|null)|null, limits:{decodedBytes:number}):{ offset:number; fault:XRefStmFault; entry:(objectNumber:number)=>{ entry?:XRefEntry; complete:boolean } }|{ unknown:true }|undefined;
export const inspectionPdfiumMaxXRefSize:number;
export type RebuildEntry = { type:'uncompressed'; generation:number; offset:number } | { type:'compressed'; streamObjNum:number; indexInStream:number };
export type RebuildLimit = 'headers'|'objectStreams'|'decodedBytes'|'filters'|'unreadable'|'trailers';
export function inspectionRebuildScan(bytes:Uint8Array, ranges:{start:number;end:number}[], objectStream:((objectNumber:number, offset:number)=>PdfStream|null)|null, limits:{headers:number;objectStreams:number;decodedBytes:number;steps?:number}):{ entries:(numbers:Set<number>)=>Map<number,RebuildEntry>; objectStreams:{objectNumber:number;offset:number}[]; encryptedStreams:number; root?:{offset:number;ref:{objectNumber:number;generation:number}|null}; limited:RebuildLimit[]; skippedStreams:boolean; irregular:boolean }|null;
export const inspectionMaxRecoveryTrailers:number;
export const inspectionMaxFilters:number;
export function inspectionEncryptedObjectStreams(securityHandler:object|null):boolean;
export function inspectionEncryptedStrings(securityHandler:object|null):boolean;
export function inspectionDecodeAttemptCount():number;
export interface PageTreeFaults<T> { count:number; first:T[] }
export interface EmptyPageTreeEntry { certain:boolean; fault:'array'|'bool'|'free'|'loop'|'missing'|'name'|'null'|'number'|'stream'|'string'|'unread'; page:number|null; past:boolean; place:string; target:string|null; through:string|null }
export interface PageCountFault { count:number; leaf:boolean; max:number; min:number; place:string }
export interface PageCountDifference { count:number; certain:boolean; leftOut:number; firstLeftOut:string|null; explained:boolean; listedFrom:number|null; listedFromUnsure:boolean; overLimit:boolean; overLimitByCount:boolean; place:string; repeatLeftOut:string|null; rootCount:number|null; unloadable:number|null }
export function inspectionPageWalk():{ countFaults:PageTreeFaults<PageCountFault>; usedCountFaults:PageTreeFaults<PageCountFault>; depthPastCount:boolean; pageCount:PageCountDifference|null; directPages:Map<number,string>; directStopped:boolean; emptyEntries:PageTreeFaults<EmptyPageTreeEntry>; indirectEntries:PageTreeFaults<{ page:number|null; place:string; target:string; through:string }>; pageNodeCounts:Map<number,number>; pageNodes:PageTreeFaults<string>; unreadKids:PageTreeFaults<{ place:string; reference:boolean }>; kidsEntries:number[]; kidsVisits:{ after:number; before:number }[]; pdfiumPages:number|null; rootPage:{ empty:boolean; place:string; reference:boolean }|null; rootWithoutKids:{ certain:boolean; isStream:boolean; loads:boolean; place:string }|null; streamEntries:PageTreeFaults<EmptyPageTreeEntry>; uncountedPage:string|null; repeatsStopped:boolean; stopped:boolean };
export function inspectionTakePageTreeSources():Iterable<{ bytes:Uint8Array; offset:number; decoded?:Uint8Array }|null>;
export const inspectionMaxPageTreeEntries:number;
export const inspectionMaxRepeatedPageTreeEntries:number;
export const inspectionMaxDirectPages:number;
export const inspectionPdfiumMaxPageLevel:number;
export const inspectionPdfiumSafePageLevels:number;
export const inspectionPdfiumPageLimit:number;
export function inspectionClearObjectLocations():void;
export function inspectionReadIndirect(bytes:Uint8Array, offset:number, lengthResolver?:(ref:PdfRef)=>number|null, progress?:{scanned:number}):{objNum:number;genNum:number;value:PdfObject;end?:number;stop?:number};
export function inspectionObjectStart(bytes:Uint8Array, offset:number):number;
export function inspectionReadOnce<K, V>(reads:Map<K,{ value:V }|{ error:unknown }>, key:K, read:()=>V):V;
export function inspectionUncounted<T>(read:()=>T):T;
export function inspectionDecodeWithin(stream:PdfStream, maxBytes:number):Uint8Array|null;
export function inspectionDescribeDecoded<T>(stream:PdfStream, describe:(data:Uint8Array, alreadyDecoded:boolean)=>T, limits:{ ms:number; stepBytes:number }):T;
export function inspectionStreamMemory(stream:PdfStream):number;
export function inspectionErrorInDoubt(error:unknown):boolean;
export function inspectionCompressedLocation(stream:PdfStream,index:number,objectNumber:number,maxBytes?:number):{start:number;end:number;bytes:Uint8Array;inDoubt:boolean;shifted:boolean;read:number};
export function inspectionViewLocation(stream:PdfStream,index:number,objectNumber:number):ReturnType<typeof inspectionCompressedLocation>;
export function inspectionObjectLocation(objectNumber:number,generation:number):{objNum:number;genNum:number;end?:number;rawData?:Uint8Array}|undefined;
export function inspectionStreamCiphertextFaults(stream:PdfStream):{ bare:boolean; dropped:number; invalid:boolean; lost:boolean; vectorOnly:boolean }|undefined;
export function inspectionStreamFlateFault(stream:PdfStream):{ reason?:string }|undefined;
export function inspectionOtherCryptFilter(stream:PdfStream):boolean;
export function inspectionCryptUnread(stream:PdfStream):boolean;
export function inspectionKeyGeneration(object:PdfObject):{ generation:number; inDoubt:boolean }|undefined;
export function inspectionStringCiphertextFaults(object:PdfObject):{ bare:number; bytes:number; cut:number; empty:number; strings:number; unpadded:number }|undefined;
export { PdfRef } from '@libpdf/core';
`);

/** A table literal from the bundle, whose closing bracket is the first one at the start of a line. */
const bundledTable = function bundledTable(name) {
  const start = source.indexOf(`\nconst ${name} = `);

  if (start < 0) { throw new Error(`Missing pinned parser symbol: ${name}`); }

  const from = source.indexOf('=', start) + 1;

  return runInNewContext(`(${source.slice(from, source.slice(from).search(/^[\]}];$/m) + from + 1)})`);
};

/** A base encoding as 256 characters, with U+FFFD for the codes it leaves out. */
const baseEncoding = function baseEncoding(name, changes = {}) {
  return Object.assign([...bundledTable(name)], changes).map((code) => { return String.fromCharCode(code ?? 0xfffd); }).join('');
};

// Page text search reads these on the main thread, where the adapter is too large to load.
const glyphs = Object.entries(bundledTable('GLYPH_TO_UNICODE')).filter(([name]) => {
  // These names are only for ZapfDingbats. TeX's bitmap fonts number their glyphs the same way, with other meanings.
  return !/^a\d+$/.test(name);
});
const winAnsiUnused = [0x7f, 0x81, 0x8d, 0x8f, 0x90, 0x9d];

await writeFile(new URL('font-encodings.json', out), JSON.stringify({
  encodings: {
    // PDF keeps the currency sign where Mac OS later put the euro. 0xCA is a second space.
    MacRomanEncoding: baseEncoding('MAC_ROMAN_TO_UNICODE', { 0xca: 0x20, 0xdb: 0xa4 }),
    StandardEncoding: baseEncoding('STANDARD_TO_UNICODE'),
    // The bundle has bullets for the codes WinAnsiEncoding doesn't use. 0xA0 is a second space and 0xAD a second hyphen.
    WinAnsiEncoding: baseEncoding('WIN_ANSI_TO_UNICODE', {
      ...Object.fromEntries(winAnsiUnused.map((code) => { return [code, 0xfffd]; })),
      0xa0: 0x20,
      0xad: 0x2d,
    }),
  },
  glyphs: { ...Object.fromEntries(glyphs), dotlessj: 0x237, ff: 0xfb00, ffi: 0xfb03, ffl: 0xfb04 },
}));
console.log(`Prepared LibPDF 0.5.4 inspection adapter (sha256 ${digest})`);
