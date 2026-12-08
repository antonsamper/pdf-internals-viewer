/**
 * Expose a pinned engine's existing low-level parser as a generated adapter.
 * Never edits node_modules. Fail closed on dependency changes. See docs/PARSER.md.
 */
import { createHash } from 'node:crypto';
import { readFile, mkdir, writeFile, copyFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const sourceFile = require.resolve('@libpdf/core');
const sourceDir = dirname(sourceFile);
const pkg = JSON.parse(await readFile(join(sourceDir, '../package.json'), 'utf8'));

if (pkg.version !== '0.5.3') { throw new Error('Inspection adapter requires @libpdf/core exactly 0.5.3. Review parser instrumentation before upgrading.'); }

const source = await readFile(sourceFile, 'utf8');
const expected = '7b9b699034c81be2ab6af3337e0d2559df2b91b5016913b2c202cbaafc534400';
const digest = createHash('sha256').update(source).digest('hex');

if (digest !== expected) { throw new Error('Pinned parser bundle changed; review instrumentation.'); }

for (const name of ['Scanner', 'DocumentParser', 'IndirectObjectParser', 'ObjectStreamParser', 'ObjectParser', 'TokenReader', 'XRefParser', 'FlateFilter']) {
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
FlateFilter.prototype.inflate = function(data) {
  const chunks = [];
  let size = 0;
  const inf = new pako.Inflate({ chunkSize: 65536 });
  inf.onData = (chunk) => {
    size += chunk.length;
    if (size > INSPECTION_MAX_DECODED) throw new Error('Decoded stream exceeds the 32 MiB inspection limit');
    chunks.push(chunk);
  };
  inf.push(data, true);
  if (inf.err) throw new Error(inf.msg || 'Flate decoding failed');
  const output = new Uint8Array(size);
  let cursor = 0;
  for (const chunk of chunks) { output.set(chunk, cursor); cursor += chunk.length; }
  return output;
};
// Bound all decoded engine streams, including structural xref/object streams.
const inspectionDecodeOriginal = PdfStream.prototype.getDecodedData;
let inspectionDecodedCache = new WeakMap();
let inspectionDecodedBytes = 0;
/** Where the document parser found each uncompressed object, by "number generation", and its raw stream bytes. */
const inspectionObjectLocations = new Map();
function inspectionResetDecodedCache() {
  inspectionDecodedCache = new WeakMap();
  inspectionDecodedBytes = 0;
}
/** The locations belong to one document's indexing: clear them before parsing it and once its records are built. */
function inspectionClearObjectLocations() {
  inspectionObjectLocations.clear();
}
function inspectionObjectLocation(objectNumber, generation) {
  return inspectionObjectLocations.get(objectNumber + ' ' + generation);
}
PdfStream.prototype.getDecodedData = function() {
  const cached = inspectionDecodedCache.get(this);
  if (cached) return cached;
  const filters = this.get('Filter');
  const names = !filters ? [] : filters.type === 'name' ? [filters.value] : filters.type === 'array' ? filters.toArray().map(filter => filter.value) : ['unknown'];
  for (const name of names) {
    if (!['FlateDecode', 'Fl', 'ASCIIHexDecode', 'AHx', 'ASCII85Decode', 'A85'].includes(name)) throw new Error('Unsupported inspection stream filter: /' + name);
  }
  const decoded = inspectionDecodeOriginal.call(this);
  if (decoded.length > INSPECTION_MAX_DECODED) throw new Error('Decoded stream exceeds the 32 MiB inspection limit');
  if (inspectionDecodedBytes + decoded.length > 128 * 1024 * 1024) throw new Error('Document reached the 128 MiB total decoded-data limit');
  inspectionDecodedCache.set(this, decoded);
  inspectionDecodedBytes += decoded.length;
  return decoded;
};
/** In-use table and /XRefStm entries that disagree in one section, for the latest parse. */
const inspectionXRefConflicts = [];
/** Where an object's syntax starts: an offset may point at whitespace before it. */
function inspectionObjectStart(bytes, offset) {
  let at = offset;
  while (at < bytes.length && [0, 9, 10, 12, 13, 32].includes(bytes[at])) at++;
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
function inspectionMergeStreamEntry(combined, tableEntries, objNum, entry, bytes, section) {
  if (combined.has(objNum)) return;
  const tableEntry = tableEntries.get(objNum);
  if (tableEntry?.type === 'uncompressed') {
    const usable = tableEntry.offset > 0 && tableEntry.offset < bytes.length;
    if (entry.type !== 'free' && !inspectionSameXRefEntry(tableEntry, entry, bytes)) inspectionXRefConflicts.push({ objectNumber: objNum, table: tableEntry, stream: entry, used: usable ? 'table' : 'stream', section });
    // The table loop that follows adds the table entry.
    if (usable) return;
  }
  combined.set(objNum, entry);
}
/** The conflicts found by the latest parse of the cross-reference chain. */
function inspectionXRefConflictList() {
  return inspectionXRefConflicts.slice();
}
const inspectionObjectStreamCache = new WeakMap();
/** Parse a verified xref target using the engine, capturing original endobj. */
function inspectionReadIndirect(bytes, offset, lengthResolver) {
  return new IndirectObjectParser(new Scanner(bytes), lengthResolver).parseObjectAt(offset);
}
function inspectionCompressedLocation(stream, index, objectNumber) {
  let parser = inspectionObjectStreamCache.get(stream);
  if (!parser) {
    parser = new ObjectStreamParser(stream);
    parser.parse();
    inspectionObjectStreamCache.set(stream, parser);
  }
  const entry = parser.index[index];
  if (!entry || entry.objNum !== objectNumber) throw new Error('Object stream index does not match xref');
  const start = parser.first + entry.offset;
  const scanner = new Scanner(parser.decodedData);
  scanner.moveTo(start);
  const objectParser = new ObjectParser(new TokenReader(scanner));
  objectParser.parseObject();
  // Exclude trailing whitespace from the object's byte interval.
  let end = objectParser.buf1?.position ?? scanner.position;
  while (end > start && [0, 9, 10, 12, 13, 32].includes(parser.decodedData[end - 1])) end--;
  return { start, end, bytes: parser.decodedData.subarray(start, end) };
}
export { Scanner as InspectionScanner, DocumentParser as InspectionDocumentParser,
  XRefParser as InspectionXRefParser, inspectionReadIndirect, inspectionCompressedLocation, inspectionObjectLocation, inspectionClearObjectLocations, inspectionResetDecodedCache, inspectionXRefConflictList };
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
// Spreading a list into call arguments overflows the stack past about 100,000 items in a browser worker.
// In the array parser that drops the object; in recovery it stops the whole file from opening.
for (const [spread, replacement] of [
  ['object: PdfArray.of(...items),', 'object: new PdfArray(items),'],
  ['this.warnings.push(...result.warnings);', 'for (const warning of result.warnings) this.warnings.push(warning);'],
]) {
  if (browserSource.split(spread).length !== 2) { throw new Error(`Unexpected parser shape: ${spread}`); }

  browserSource = browserSource.replace(spread, replacement);
}

// The viewer needs each object's end offset for its original bytes. The engine's own parse finds it and records it,
// so the adapter doesn't parse every object a second time. For a non-stream object the parser holds two lookahead
// tokens, and the first unconsumed one has the exact endobj offset; a stream's end is where endobj was consumed.
for (const [shape, replacement] of [
  ['\t\tlet value;\n\t\tif (result.hasStream) {', '\t\tlet value;\n\t\tlet end;\n\t\tif (result.hasStream) {'],
  [
    '\t\t\ttry {\n\t\t\t\tthis.expectKeyword("endobj");\n\t\t\t} catch {}\n',
    '\t\t\ttry {\n\t\t\t\tthis.expectKeyword("endobj");\n\t\t\t} catch {}\n\t\t\tconst candidate = this.scanner.position;\n\t\t\tif (String.fromCharCode(...this.scanner.bytes.subarray(candidate - 6, candidate)) === "endobj") end = candidate;\n',
  ],
  [
    '\t\t\tvalue = result.object;\n\t\t\tconst endObjToken = reader.nextToken();',
    '\t\t\tvalue = result.object;\n\t\t\tconst endToken = objectParser.buf1;\n\t\t\tif (endToken?.type === "keyword" && endToken.value === "endobj") end = endToken.position + 6;\n\t\t\tconst endObjToken = reader.nextToken();',
  ],
  ['\t\treturn {\n\t\t\tobjNum,\n\t\t\tgenNum,\n\t\t\tvalue\n\t\t};', '\t\treturn {\n\t\t\tobjNum,\n\t\t\tgenNum,\n\t\t\tvalue,\n\t\t\tend\n\t\t};'],
  [
    '\t\t\t\t\t\tconst result = new IndirectObjectParser(this.scanner, lengthResolver, recoveryOptions).parseObjectAt(entry.offset);',
    '\t\t\t\t\t\tconst inspectionWarnings = this.warnings.length;\n\t\t\t\t\t\tconst result = new IndirectObjectParser(this.scanner, lengthResolver, recoveryOptions).parseObjectAt(entry.offset);',
  ],
  // A recovery-mode parse can skip stray keywords and read into the next object, so its end is recorded only when
  // the object parsed without a warning. Any other object is parsed again strictly, which reports its error.
  [
    '\t\t\t\t\t\tobj = result.value;\n\t\t\t\t\t\tif (securityHandler?.isAuthenticated)',
    '\t\t\t\t\t\tobj = result.value;\n\t\t\t\t\t\tif (this.warnings.length === inspectionWarnings) inspectionObjectLocations.set(key, { objNum: result.objNum, genNum: result.genNum, end: result.end, rawData: obj.type === "stream" ? obj.data : undefined });\n\t\t\t\t\t\tif (securityHandler?.isAuthenticated)',
  ],
]) {
  if (browserSource.split(shape).length !== 2) { throw new Error(`Unexpected object parser shape: ${shape.trim().slice(0, 40)}`); }

  browserSource = browserSource.replace(shape, replacement);
}

// In a hybrid-reference section, an in-use xref table entry wins over the /XRefStm entry for the same number, as in
// PDFium. The engine let the stream win, so a file could show the inspector one catalogue and readers another.
// The stream still supplies numbers the table omits or marks free, the normal hybrid layout, and a newer section still
// overrides an older one. Two in-use entries that disagree are recorded so the viewer can warn about them.
for (const [shape, replacement] of [
  ['\t\tconst combinedXRef = /* @__PURE__ */ new Map();', '\t\tconst combinedXRef = /* @__PURE__ */ new Map();\n\t\tinspectionXRefConflicts.length = 0;'],
  [
    '\t\t\t\t\t\tfor (const [objNum, entry] of stmData.entries) if (!combinedXRef.has(objNum)) combinedXRef.set(objNum, entry);',
    '\t\t\t\t\t\tfor (const [objNum, entry] of stmData.entries) inspectionMergeStreamEntry(combinedXRef, xrefData.entries, objNum, entry, this.scanner.bytes, xrefData.trailer.type === "stream" ? "stream" : "table");',
  ],
]) {
  if (browserSource.split(shape).length !== 2) { throw new Error(`Unexpected xref chain shape: ${shape.trim().slice(0, 40)}`); }

  browserSource = browserSource.replace(shape, replacement);
}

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
export type XRefEntry = { type:'free'; generation:number; nextFree:number } | { type:'uncompressed'; generation:number; offset:number } | { type:'compressed'; streamObjNum:number; indexInStream:number };
export interface ParsedDocument { version:string; trailer:PdfDict; xref:Map<number,XRefEntry>; warnings:string[]; recoveredViaBruteForce:boolean; isEncrypted:boolean; isAuthenticated:boolean; securityHandler:object|null; getObject(ref:PdfRef):PdfObject|null; getCatalog():PdfDict|null; getPageCount():number; getPages():PdfRef[] }
export class InspectionScanner { constructor(bytes:Uint8Array); position:number }
export class InspectionDocumentParser { constructor(scanner:InspectionScanner, options?:{lenient?:boolean;credentials?:string}); parse():ParsedDocument }
export class InspectionXRefParser { constructor(scanner:InspectionScanner); findStartXRef():number }
export function inspectionResetDecodedCache():void;
export interface XRefConflict { objectNumber:number; table:XRefEntry; stream:XRefEntry; used:'table'|'stream'; section:'table'|'stream' }
export function inspectionXRefConflictList():XRefConflict[];
export function inspectionClearObjectLocations():void;
export function inspectionReadIndirect(bytes:Uint8Array, offset:number, lengthResolver?:(ref:PdfRef)=>number|null):{objNum:number;genNum:number;value:PdfObject;end?:number};
export function inspectionCompressedLocation(stream:PdfStream,index:number,objectNumber:number):{start:number;end:number;bytes:Uint8Array};
export function inspectionObjectLocation(objectNumber:number,generation:number):{objNum:number;genNum:number;end?:number;rawData?:Uint8Array}|undefined;
export { PdfRef } from '@libpdf/core';
`);
console.log(`Prepared LibPDF 0.5.3 inspection adapter (sha256 ${digest})`);
