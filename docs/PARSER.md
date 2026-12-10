# Inspection parser

The inspector reads PDFs with @libpdf/core 0.5.3, a TypeScript library. It is separate from EmbedPDF's PDFium engine, which only renders the page preview. LibPDF was chosen because it resolves the current object set from the cross-reference data, including object streams, hybrid files and incremental updates, and gives access to exact byte positions. It is beta software, and the low-level classes the viewer needs are not public exports; see [Instrumentation](#instrumentation-and-reproducibility).

Full PDF compatibility is not claimed. `tests/parser.test.ts` covers the supported structures, and an opt-in [corpus](CORPUS.md) checks the engine against independent files.

## Source provenance

Every object record carries a `provenance` value (`src/lib/pdf/types.ts`) saying where its bytes came from:

- `file`: an exact byte range `[start, end)` in the original input. The Source tab shows the original syntax.
- `decoded`: an object inside an object stream, located within the container's decoded bytes. The inspector links to the container and labels the source as decoded syntax.
- `unknown`: no exact location could be verified. The Source tab shows text rebuilt from the parsed values and says so.

The viewer never claims original bytes it cannot prove. Compressed objects link to their container's original bytes but never map one-to-one through compression, and derived views such as inherited page resources name the object they come from.

## Worker delivery

A dedicated worker parses the document and indexes every object, reference, resource, download and action up front. It sends the result to the page in acknowledged batches (`src/lib/pdf/document-transfer.ts`) so no single message has to carry the whole graph. The page only shows the document once every batch has arrived. Closing or replacing a document terminates its worker. A locked document has an empty action list. Unlocking opens it again in a new worker, which builds the list.

## Instrumentation and reproducibility

`scripts/prepare-parser.mjs` exposes LibPDF's internal document parser, scanner and xref parser in a generated module, `src/generated/libpdf-inspection.mjs`. It is not committed; `prepare:deps` regenerates it before development, tests and builds. The script:

- requires LibPDF 0.5.3 exactly and checks the SHA-256 of its bundle;
- never modifies `node_modules` or the input PDF;
- finds object boundaries from the engine's parsed tokens, not by searching for `obj`/`endobj` text. The engine's document parser records each uncompressed object's end, identity and raw stream bytes while it loads the object, so an object is parsed once. A record is kept only when the object parsed without a recovery warning, because a recovery parse can read into the next object. Any other object, and one the parser didn't load such as the encryption dictionary, is parsed again strictly for its range, and a parse error leaves it without one;
- gives an in-use xref table entry precedence over the `/XRefStm` entry for the same object number in a hybrid-reference section, as PDFium does. The engine let the stream win. The stream still supplies numbers the table omits or marks free, the normal hybrid layout, and a table entry whose offset can't hold an object, while a newer section still overrides an older one. When both entries are in use and point at different objects, the adapter records the conflict and which entry it used; the inspector lists the first 100 as warnings, counts the rest in one more, and adds a note to the Actions report;
- takes the catalogue of a file whose cross-references the engine rebuilds by scanning from the `/Root` of the last readable trailer, as PDFium does. The engine took the first `/Type /Catalog` object it found. Trailers are `trailer` keywords followed by a dictionary, and cross-reference stream dictionaries, taken in file order. A tokenising pass finds the keywords, so one inside a comment, string, name, dictionary, array or stream data doesn't count, and a trailer without `/Root` is skipped. A usable `/Root` is a dictionary whose `/Pages` points to a dictionary, looked up by object number. When the `/Root` of the last readable trailer isn't usable, the adapter tries earlier trailers, up to 1,000 in all and checking each root object once, then the first catalogue the scan found, and records which it used. PDFium doesn't open such a file. The inspector lists the fallback as a warning and adds a note to the Actions report;
- resolves a stream's `/DecodeParms` when it, or an item of its array, is an indirect reference. The engine reads only direct dictionaries, so it decoded such a stream without its predictor settings. The inspector resolves one entry per filter while it indexes the stream and leaves the stream's own dictionary unchanged, so the properties still show the reference. A reference that doesn't lead to a dictionary means no parameters. Object streams and cross-reference streams are left alone: the engine decodes them while it parses the file, before any reference can be resolved, so their decoded views and the objects read from them ignore an indirect `/DecodeParms`;
- rejects predictor settings whose rows hold no bytes, such as `/Columns 0`, with an error. The engine's TIFF predictor looped forever on them until the operation timed out;
- bounds Flate decoding and stubs out two optional cloud-signing imports the read-only adapter never uses;
- builds parsed arrays and collects recovery warnings without spreading them into call arguments, so a list of hundreds of thousands of items, such as a long `/Contents` array, doesn't overflow the stack in a browser worker.

Import the adapter as `pdf-internals-viewer/inspection`, which resolves in the browser build, the development server and the Node tests. The adapter relies on internal fields with no stable API, so upgrading LibPDF makes preparation fail until the adapter has been reviewed and the provenance tests pass again.

## Processing limits

`src/lib/pdf/limits.ts` sets the main limits: 64 MiB per file, 100,000 objects, 32 MiB of decoded data per stream, 256 KiB previews and a 15-second timeout per operation. Each document also has a 128 MiB budget for all decoded data. These bound decoded data and work, not total browser memory.

An object's properties keep at most 250,000 items of one array, and stop adding array items once 500,000 values are built. Past that point an array still keeps its first 10,000 items that aren't arrays or dictionaries, so small arrays such as `/MediaBox` stay whole. The left-out items are counted on the array, and the object gets a warning that the Issues list shows as an inspection limit. Every dictionary that is shown keeps all its keys, so values before a key such as `/OpenAction` can't push it out. The left-out items are still walked for references, up to the 60-level nesting limit, so the reference index and the count of dangling references stay complete. Page text, page resources and the Actions report say when an array they read was cut short. Display text stops after 256 KiB per array or dictionary and 1 MiB per object, because each container repeats its children's text, and says where it was cut. Names show their first 4,096 characters. A string of up to 4,096 bytes whose decoded text differs from its bytes also keeps the bytes, so the Actions report can match name-tree keys byte for byte. If a record or the trailer is still too large to serialise for transfer, for example a dictionary with millions of keys, it is sent without its properties and with a warning, and the rest of the document opens. Dangling or unresolved references get one warning each, up to 1,000 per object and 10,000 per document. Past either limit, the object gets one warning that counts the rest, so a file with millions of missing references keeps an Issues list of at most 10,000 entries plus one per object.

The download index (`src/lib/pdf/downloads.ts`) reads up to 5,000 values and 32 levels of each object for file specifications and font files. An object it cuts short is read again in full for file specifications only, using a stack so no depth limit applies. Each embedded file stream found that way is listed once, under the stream, with the first filename that names it, so an object with thousands of file specifications adds at most one row for each stream they name. Streams marked `/Type /EmbeddedFile` that no file specification names are listed too. Values the parser left out, past the array, value or nesting limits, can't be read: the index records those objects, and Resources and the object's view say attachments may be missing.

The Actions report shows at most 200 notes about problems in the file, such as an annotation that isn't a dictionary, and counts the rest on one line. Notes that say part of a source wasn't read are kept apart: an object or entry that couldn't be read, an array cut short, a name tree too deep, a walk past 10,000 items, a skipped destination name, an XFA form, the catalogue and cross-reference notes, and where the list stopped. The first note for each source and cause is listed first and always shown, so a crafted file can add only a fixed number of them. Later ones take whatever room the 200 notes leave, and a second line counts those that don't fit.

## Known limits

- Opening indexes every object up front, with no progress reporting or lazy loading, so very large files can hit the time or object limits.
- Values are the engine's interpretation: duplicate keys collapse and number and name spellings are normalised. The original bytes are kept separately wherever provenance is verified.
- Only the latest version of each object is indexed. Older revisions stay in the bytes but cannot be browsed.
- In a hybrid-reference file whose xref table and `/XRefStm` stream disagree, only one object is indexed: the table's, unless no object can start at its offset. Readers that use the other entry may see an object the inspector does not list.
- PDFium ignores the `/XRefStm` stream of the oldest section, so in a file without incremental updates it rebuilds the cross-references when the table lacks an object, and may read a later copy of it. The inspector uses the stream entry and shows no note for that case.
- Recovery of damaged files is an interpretation, not a repair, and recovered documents are marked as such.
- A recovered file whose last readable trailer names no usable catalogue, or that has no trailer, is read from an earlier trailer's catalogue or the first catalogue the scan finds. PDFium doesn't open such a file, and other readers may pick a different catalogue.
- The Actions report counts other catalogues by `/Type /Catalog`. A decoy dictionary without `/Type` isn't counted.
- Only Flate, ASCIIHex and ASCII85 decode for inspection. JPEG, JPEG2000, JBIG2, CCITT, LZW and RunLength streams show raw bytes, though the preview can still render them.
- Encrypted files unlock automatically with an empty password, or with an opening or owner password, which is never stored. Source and raw views keep the encrypted bytes; properties and decoded streams use decrypted data.

## Page text source mapping

Page text search uses the EmbedPDF engine to find words on each page (`src/lib/pdf/page-text-search.ts`). Each search starts its own engine. Fetching the page text search code, then downloading and starting the engine, share one 2-minute limit. The app downloads the engine's wasm itself so that stopping a search, or opening another PDF, cancels a download still in progress. The worker then compiles the wasm from memory rather than while it streams in, which adds about 40 ms to a cold start on a fast connection. After that, each engine step (opening the file, listing pages, each batch of 25 pages) has 15 seconds. A separate mapper (`src/lib/pdf/page-text.ts`) then tries to trace each match back to the content-stream bytes that draw it. The renderer understands more encodings than the mapper, so a page can match without a mapped source; the UI labels that stream as a candidate and highlights no word bytes.

The mapper supports:

- direct page `/Contents` streams, including indirect arrays and inherited font resources, but not Form XObjects;
- character codes 32 to 126 in the standard Helvetica, Times and Courier fonts, and simple fonts using WinAnsi, MacRoman or Standard encoding without `/Differences`;
- fixed-width `/ToUnicode` CMaps with `bfchar` and `bfrange` mappings, including multibyte codes and ligatures;
- literal and hexadecimal strings, escapes, and strings split across `TJ` arrays, with large negative `TJ` adjustments treated as possible word spaces.

Unfiltered, unencrypted streams highlight the exact bytes in the original file. Compressed or encrypted streams highlight decoded bytes and only the containing stream in the original file; no original offsets are invented. Search stops at 500 matches, and mapping at 100 source locations per page. A page that reaches that limit says its source list is incomplete; matches and streams after the limit are not listed. There is no OCR.
