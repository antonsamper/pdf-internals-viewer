/** Limits shared by the inspector and its public reference. */
export const MAX_INPUT_BYTES = 64 * 1024 * 1024;
export const MAX_DISPLAY_BYTES = 256 * 1024;
/** Bytes of source or stream data in one "Copy as Markdown" block, so a paste fits an AI chat's message limit. */
export const MAX_MARKDOWN_TEXT = 16 * 1024;
/** Characters of one property value in a "Copy as Markdown" block. */
export const MAX_MARKDOWN_VALUE = 1024;
/** Properties, and references without a path in each direction, listed in a "Copy as Markdown" block. Paths stop at 200 too. */
export const MAX_MARKDOWN_LISTED = 200;
export const MAX_MARKDOWN_WARNINGS = 50;
/** Bytes of mostly binary stream data a "Copy as Markdown" block shows, as hexadecimal. */
export const MARKDOWN_HEX_BYTES = 256;
/** Text source locations listed for one page of page-text search results. */
export const MAX_TEXT_SOURCES = 100;
/** Letter widths one page-text search reads from fonts, about 40 MB of them. Words drawn in pieces in the fonts after that aren't mapped. */
export const MAX_LETTER_WIDTHS = 1_000_000;
/** /Contents references followed for one page of page-text search results. */
export const MAX_CONTENT_REFERENCES = 10_000;
export const MAX_OBJECTS = 100_000;
export const MAX_DECODED_BYTES = 32 * 1024 * 1024;
/**
 * Filters decoded in one stream's /Filter chain. Real files chain two or three at most, and each filter in a longer chain
 * costs another pass over the data. The parser adapter sets the same limit, and a test keeps them equal.
 */
export const MAX_FILTER_CHAIN = 8;
/**
 * PDFium stops reading the page tree at a /Pages node with /Kids this many levels below the root, and loads no page from
 * there on. The parser adapter sets the same value, and a test keeps them equal.
 */
export const PDFIUM_MAX_PAGE_DEPTH = 1024;
/**
 * PDFium ignores a /Count that reaches this and counts the pages itself. When its own count reaches it too, PDFium finds no pages.
 * The parser adapter sets the same value, and a test keeps them equal.
 */
export const PDFIUM_PAGE_LIMIT = 1_048_575;
/**
 * /Kids entries one page tree walk reads for the first time. The parser adapter sets the same limit, and a test keeps them equal.
 */
export const MAX_PAGE_TREE_ENTRIES = 1_000_000;
/**
 * /Kids entries the page tree walk reads again, in /Pages nodes or shared /Kids arrays it has read before. Nodes that list others
 * twice double the pages at each level, so a small file can list millions. The parser adapter sets the same limit, and a test keeps them equal.
 */
export const MAX_REPEATED_PAGE_TREE_ENTRIES = 100_000;
/**
 * Pages written directly in `/Kids` arrays that the page list gives, not counting the times it repeats one. They have no object
 * number, so `MAX_OBJECTS` doesn't limit them. The parser adapter sets the same limit, and a test keeps them equal.
 */
export const MAX_DIRECT_PAGES = MAX_OBJECTS;
/** Repeated pages listed one by one as warnings. Past this, one warning counts the rest. */
export const MAX_REPEATED_PAGE_WARNINGS = 100;
/** Page tree nodes with a wrong /Count listed one by one as warnings. Past this, one warning counts the rest. */
export const MAX_PAGE_COUNT_WARNINGS = 100;
export const OPERATION_TIMEOUT_MS = 15_000;
/**
 * How long page-text search maps its matches to source bytes before it starts no new font or content stream. Pages left after
 * that list partial or no source locations.
 */
export const PAGE_TEXT_MAPPING_MS = 10_000;
/**
 * How long page-text search checks the pages it searched for content streams that are cut off or damaged. After a search with no match,
 * looking for the pages without text has as long again.
 */
export const PAGE_CHECK_MS = 5000;
/** How much that check decodes. It keeps none of it, so this limits only the work. */
export const MAX_PAGE_CHECK_BYTES = 64 * 1024 * 1024;
/** Damaged streams that check finds before it stops. Issues lists each one, which takes longer than finding it. */
export const MAX_DAMAGED_STREAMS = 100;
/** How long that check decodes one stream, or a read for drawn sizes one page's contents. A request that takes `OPERATION_TIMEOUT_MS` closes the parser worker. */
export const STREAM_CHECK_MS = 2000;
/** The most data that check puts through an ASCII filter or a predictor, which can't stop partway. */
export const MAX_STREAM_CHECK_STEP_BYTES = 8 * 1024 * 1024;
/** Decoded bytes read from one page's contents, or from one form, to find the images it draws. */
export const MAX_DRAWING_BYTES = 8 * 1024 * 1024;
/** Drawings of images and forms followed for one page, its forms included. Forms that draw others twice double them at each level. */
export const MAX_PAGE_DRAWS = 50_000;
/** Values read to find the images that a page's patterns, Type 3 fonts and soft masks can draw. */
export const MAX_INDIRECT_IMAGE_STEPS = 20_000;
/** Pages read to find how large one image is drawn. */
export const MAX_IMAGE_PAGES = 2000;
/** How long page text search waits for its engine to download and start, before the search time limit begins. */
export const ENGINE_LOAD_TIMEOUT_MS = 120_000;
/**
 * How long PDFium has to open a file for the page preview, once its engine has started. A real 25 MB file with 5,057 pages opens in
 * about half a second, but 60 MB of tiny objects without a cross-reference table take 4.6 seconds, and 28 on a CPU seven times slower.
 * Listing the pages comes after this and has no limit: 90,000 pages can take over a minute, and nothing shows how far PDFium has got.
 */
export const PREVIEW_OPEN_TIMEOUT_MS = 60_000;
/** Items kept from one array in an object's properties. Above the 200,000-reference /Contents arrays the parser is tested with. */
export const MAX_ARRAY_ITEMS = 250_000;
/** Values built for one object's properties before later array items are left out. Bounds the size of a record sent from the worker. */
export const MAX_OBJECT_VALUES = 500_000;
/** Levels of arrays and dictionaries the parser builds in one object's properties. */
export const MAX_NESTING_DEPTH = 60;
/** The title, author and other document details in the overview, in characters each. */
export const MAX_DETAIL_LENGTH = 500;
/** The raw value that stands in for a value nested past `MAX_NESTING_DEPTH`. */
export const NESTING_LIMIT_TEXT = '[Nesting limit reached]';
/** Items an array keeps past the object's value budget, if they aren't arrays or dictionaries. At the page-text /Contents limit, so a cut /Contents always lists more references than page text follows. */
export const MIN_ARRAY_ITEMS = MAX_CONTENT_REFERENCES;
/**
 * Rows in the download index. A file specification or font file adds one row under each object that leads to it and one under its
 * stream, so real files add about two rows per object at most. Bounds the index sent from the worker when many file specifications
 * name one stream under different filenames.
 */
export const MAX_DOWNLOAD_ENTRIES = 2 * MAX_OBJECTS;
/** Dangling-reference warnings listed for one object, and for the whole document. Past either, the object gets one warning that counts the rest. */
export const MAX_DANGLING_WARNINGS = 1000;
export const MAX_DOCUMENT_DANGLING_WARNINGS = 10_000;
/**
 * "Referenced by" entries added for object numbers that share another's offset. Such numbers share one list where they can. Past
 * this, a list that differs names only the first number at each offset, and the object gets a warning that counts the rest.
 */
export const MAX_SHARED_BACK_REFERENCES = 1_000_000;
/** Cross-reference conflicts listed one by one as warnings. Past this, one warning counts the rest. */
export const MAX_XREF_CONFLICT_WARNINGS = 100;
/** Streams with a cut-off last row listed by where they start in the file. Past this, one warning counts the rest. */
export const MAX_CUT_ROW_WARNINGS = 100;
/** Issues listed for objects that are in a damaged object stream, but not near its end. Past this, one issue counts the rest. */
export const MAX_PACKED_DAMAGE_ISSUES = 100;
/** "N G obj" headers the PDFium rebuild check reads. Past this, it says the check is incomplete. */
export const MAX_REBUILD_HEADERS = 1_000_000;
/** Object streams the PDFium rebuild check reads the contents of. Past this, it says the check is incomplete. */
export const MAX_REBUILD_OBJECT_STREAMS = 10_000;
/**
 * Searches the PDFium rebuild check makes for objects no cross-reference entry or indexed object names, on the way to a page. Each one
 * goes through every header and looks for all the objects one page tree node refers to. Past this, it says the check is incomplete.
 */
export const MAX_REBUILD_SEARCHES = 8;
/**
 * Bytes parsed on the way to a page after a PDFium rebuild, both of one object and of all of them together. A catalogue or page tree node
 * can take many times its size in memory. Past this, it isn't known whether PDFium finds a page.
 */
export const MAX_REBUILT_NODE_BYTES = 64 * 1024;
/** Bytes read to compare the copies PDFium had read before a rebuild with the inspector's. Past this, it isn't known which differ. */
export const MAX_READ_COPY_BYTES = 2 * 1024 * 1024;
/** Objects read on the way to a page after a PDFium rebuild. Past this, it isn't known whether PDFium finds a page. */
export const MAX_REBUILT_NODES = 250;
/**
 * Bytes parsed of an object packed in an object stream to find what PDFium takes it for. A longer one counts as unreadable. It can
 * be 32 MiB, and take many times that in memory.
 */
export const MAX_PACKED_OBJECT_BYTES = 256 * 1024;
/**
 * Memory for the object streams the PDFium check keeps to read again: their decoded data, indexes and dictionaries. One that
 * doesn't fit with the others is read once, and what only a second read would give counts as unknown.
 */
export const MAX_KEPT_STREAM_BYTES = 128 * 1024 * 1024;
/**
 * Copies at different offsets that the PDFium rebuild check compares byte by byte. Past this, a different offset counts as a
 * different object, and the check says it may list identical copies.
 */
export const MAX_REBUILD_COMPARISONS = 10_000;
/**
 * Bytes of objects the PDFium check reads through older in-use entries it keeps, and to compare them with the
 * inspector's. Many entries can share one large object. Past this, it says the check is incomplete.
 */
export const MAX_KEPT_OBJECT_BYTES = 32 * 1024 * 1024;
/**
 * Bytes read or compared to check that a whole file has plain syntax, before the inspector says for certain that PDFium can't open
 * it. Most stream data costs no steps. Past this, it says that PDFium may not open the file.
 */
export const MAX_PLAIN_FILE_STEPS = 8 * 1024 * 1024;
/** Bytes read or compared to check the syntax of the last trailer. Past this, PDFium may read it otherwise. */
export const MAX_PLAIN_PART_STEPS = 1024 * 1024;
/** Bytes read or compared to check the syntax of a page tree that PDFium counts differently. Past this, it may read it otherwise. */
export const MAX_PLAIN_TREE_STEPS = 16 * 1024 * 1024;
/** Keys held to find repeated ones, in one dictionary and those around it. Past this, the syntax doesn't count as plain. */
export const MAX_PLAIN_KEYS = 10_000;
/** Trailers a recovery checks for a usable `/Root`, newest first. The parser adapter sets the same limit, and a test keeps them equal. */
export const MAX_RECOVERY_TRAILERS = 1000;
/**
 * Pixels in one page preview render (8192 × 8192, 256 MiB of RGBA). Above the 60 megapixels of a 2000 × 30,000 render, so the side
 * limit decides the size of every width-fitted render, and the engine's own check of this budget catches a render the plan got wrong.
 */
export const MAX_RENDER_PIXELS = 8192 * 8192;
/**
 * Pixels on either side of a page preview render. The engine encodes through a canvas: a 1000 × 30,000 render encodes in Chromium,
 * Firefox and WebKit, and a 1000 × 100,000 one fails in Chromium and Firefox. Covers a metre-long receipt at 200% (2000 × 24,978).
 */
export const MAX_RENDER_SIDE = 30_000;

/** Pixels in a JPEG the browser decodes for a preview, 256 MB of RGBA. Above a 50 megapixel photo and an A4 scan at 600 dpi. */
export const MAX_JPEG_PIXELS = 64_000_000;

/** V8 hashes longer text by its length alone, so a map with thousands of such keys compares each with all the others. */
export const MAX_HASHED_TEXT = 16_383;
