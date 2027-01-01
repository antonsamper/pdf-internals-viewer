/** Original action fixtures. The scripts are inert sample text; nothing here is meant to run. */
import { deflateSync } from 'node:zlib';
import { ENCRYPT_TRAILER, encryptBody } from './encrypt-fixture.mjs';
import { classicPdf } from './pdf-fixtures.mjs';

const ascii = text => { return Buffer.from(text, 'latin1'); };

const stream = (data, dictionary = '', compress = false) => {
    const raw = ascii(data);
    const bytes = compress ? deflateSync(raw) : raw;

    return Buffer.concat([ascii(`<< /Length ${bytes.length} ${compress ? '/Filter /FlateDecode ' : ''}${dictionary} >>\nstream\n`), bytes, ascii('\nendstream')]);
};

const page = (extra = '') => { return `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 5 0 R ${extra} >>`; };

/**
 * One document with an action from every source the Actions panel reads:
 * the catalogue's /OpenAction and /AA, its /Names /JavaScript tree, page /AA, link and widget annotations, a form field and the outline.
 * Object 7 chains to 8 and 8 back to 7, a /Next cycle. Object 30 is missing, and object 12 has no /S.
 * The first outline item goes to a named destination in /Names /Dests.
 * Link 22 and the third outline item go to a destination through /Dest, without an action.
 */
export const actionsPdf = () => { return classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R /OpenAction 6 0 R /AA << /WC 9 0 R >> /AcroForm << /Fields [13 0 R] >> /Outlines 16 0 R /Names << /JavaScript 19 0 R /Dests << /Names [(chapter-one) [3 0 R /XYZ 0 792 0]] >> >> >>'],
    [2, '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>'],
    [3, page('/AA << /O 7 0 R >> /Annots [10 0 R << /Type /Annot /Subtype /Link /Rect [72 600 300 620] /A << /S /Launch /F (report.exe) >> >>]')],
    [4, page('/Annots [11 0 R 13 0 R 30 0 R 22 0 R]')],
    [5, stream('BT /F1 14 Tf 72 700 Td (Actions sample) Tj ET')],
    [6, '<< /Type /Action /S /JavaScript /JS 14 0 R >>'],
    [7, '<< /Type /Action /S /GoTo /D [4 0 R /Fit] /Next 8 0 R >>'],
    [8, '<< /Type /Action /S /Named /N /NextPage /Next 7 0 R >>'],
    [9, '<< /Type /Action /S /SubmitForm /F << /FS /URL /F (https://example.invalid/collect) >> >>'],
    [10, '<< /Type /Annot /Subtype /Link /Rect [72 640 300 660] /A << /S /URI /URI (https://example.invalid/) /Next [<< /S /Named /N /PrevPage >> 6 0 R] >> >>'],
    [11, '<< /Type /Annot /Subtype /Link /Rect [72 680 300 700] /A 12 0 R >>'],
    [12, '<< /Type /Action /URI (https://example.invalid/missing-type) >>'],
    [13, '<< /Type /Annot /Subtype /Widget /FT /Tx /T (total) /Rect [72 500 300 520] /AA << /K << /S /JavaScript /JS (event.rc = true;) >> /V << /S /ImportData /F (values.fdf) >> >> >>'],
    [14, stream('app.alert("Sample script text. The viewer does not run it.");', '', true)],
    [16, '<< /Type /Outlines /First 17 0 R /Last 23 0 R /Count 3 >>'],
    [17, '<< /Title (Chapter one) /Parent 16 0 R /Next 18 0 R /A << /S /GoTo /D (chapter-one) >> >>'],
    [18, '<< /Title (Chapter two) /Parent 16 0 R /Prev 17 0 R /Next 23 0 R /A 99 0 R >>'],
    [19, '<< /Kids [20 0 R] >>'],
    [20, '<< /Limits [(init) (init)] /Names [(init) 21 0 R] >>'],
    [21, '<< /Type /Action /S /JavaScript /JS (var sample = "Document-level sample text. Not run.";) >>'],
    [22, '<< /Type /Annot /Subtype /Link /Rect [72 400 300 420] /Dest (chapter-one) >>'],
    [23, '<< /Title (Chapter three) /Parent 16 0 R /Prev 18 0 R /Dest [4 0 R /Fit] >>'],
]); };

const PLAIN_CATALOG = '<< /Type /Catalog /Pages 2 0 R >>';
const SCRIPTED_CATALOG = '<< /Type /Catalog /Pages 6 0 R /OpenAction 8 0 R >>';
const pad = offset => { return String(offset).padStart(10, '0'); };

/** One cross-reference stream row with /W [1 4 2]. */
const xrefRow = ([type, field, generation], generationWidth = 2) => {
    const row = Buffer.alloc(5 + generationWidth);

    row[0] = type;
    row.writeUInt32BE(field, 1);
    row.writeUIntBE(generation, 5, generationWidth);

    return row;
};

/** Appends indirect objects and cross-reference sections to one growing file. */
const fileWriter = () => {
    const writer = {
        add: (id, body) => {
            const offset = writer.bytes.length;

            writer.append(Buffer.concat([ascii(`${id} 0 obj\n`), typeof body === 'string' ? ascii(body) : body, ascii('\nendobj\n')]));

            return offset;
        },
        append: (data) => {
            writer.bytes = Buffer.concat([writer.bytes, typeof data === 'string' ? ascii(data) : data]);
        },
        bytes: ascii('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n'),
    };

    return writer;
};

/** A free table entry. `freed` has generation 1, as for a deleted object; PDFium ignores a free entry with generation 0. */
const FREE_GENERATIONS = { free: 0, freed: 1, freed2: 2 };
const FREE_ENTRIES = Object.fromEntries(Object.entries(FREE_GENERATIONS).map(([kind, generation]) => { return [kind, `0000000000 0000${generation} f `]; }));

/** A one-entry table subsection. `kind` is `free`, `freed`, `omit` or a key of `targets`. */
const tableSubsection = (id, kind, targets) => {
    if (kind === 'omit') {
        return '';
    }

    return `${id} 1\n${FREE_ENTRIES[kind] ?? `${pad(targets[kind])} 00000 n `}\n`;
};

/** A cross-reference stream row for object 1. `compressed` is the plain catalogue packed in object stream 4. */
const catalogRow = (kind, targets) => {
    if (kind === 'compressed') {
        return [2, 4, 0];
    }

    return kind === 'free' ? [0, 0, 0] : [1, targets[kind], 0];
};

const addXrefStream = (writer, id, rows, index) => {
    const data = Buffer.concat(rows.map((row) => { return xrefRow(row); }));
    const dictionary = `<< /Type /XRef /Size 11 /Index [${index}] /W [1 4 2] /Length ${data.length} >>\nstream\n`;

    return writer.add(id, Buffer.concat([ascii(dictionary), data, ascii('\nendstream')]));
};

/** The first section: a table that lists objects one per subsection, and an /XRefStm stream for objects 0 to 9. */
const baseSection = (writer, offsets, catalogs, entries) => {
    const xrefStm = writer.bytes.length;
    const rows = Array.from({ length: 10 }, (_, id) => {
        if (id === 0) {
            return [0, 0, 65535];
        }

        if (id === 1) {
            return catalogRow(entries.stream, catalogs);
        }

        if (id === 9) {
            return [1, xrefStm, 0];
        }

        return offsets.has(id) ? [1, offsets.get(id), 0] : [0, 0, 0];
    });

    addXrefStream(writer, 9, rows, '0 10');
    const xref = writer.bytes.length;
    const listed = [2, 3, 6, 7, 8, 9].map((id) => {
        return tableSubsection(id, 'object', { object: id === 9 ? xrefStm : offsets.get(id) });
    });

    writer.append(`xref\n0 1\n0000000000 65535 f \n${tableSubsection(1, entries.table, catalogs)}${listed.join('')}`);
    writer.append(`trailer\n<< /Size 11 /Root 1 0 R /XRefStm ${xrefStm} >>\nstartxref\n${xref}\n%%EOF\n`);

    return xref;
};

/** A newer section that points object 1 at new copies of the catalogues, with an /XRefStm stream when `update.stream` is set. */
const updateSection = (writer, previous, update) => {
    const copies = { plain: writer.add(1, PLAIN_CATALOG), scripted: writer.add(1, SCRIPTED_CATALOG) };
    const xrefStm = update.stream ? addXrefStream(writer, 10, [catalogRow(update.stream, copies)], '1 1') : undefined;
    const xref = writer.bytes.length;
    const stmEntry = xrefStm === undefined ? '' : tableSubsection(10, 'stream', { stream: xrefStm });
    const hybrid = xrefStm === undefined ? '' : ` /XRefStm ${xrefStm}`;

    writer.append(`xref\n${tableSubsection(1, update.table, copies)}${stmEntry}`);
    writer.append(`trailer\n<< /Size 11 /Root 1 0 R /Prev ${previous}${hybrid} >>\nstartxref\n${xref}\n%%EOF\n`);

    return copies;
};

/**
 * A hybrid-reference file whose xref table and /XRefStm stream can give object 1, the catalogue, different objects.
 * The plain catalogue leads to a 612 by 792 page (3 0 obj). The scripted one leads to a 300 by 300 page (7 0 obj) and has a
 * JavaScript /OpenAction (8 0 obj). `table` and `stream` choose object 1's entry in each: `plain`, `scripted`, `free`, `omit`,
 * for the table `freed` (free with generation 1),
 * for the table `broken` (offset 0) or `padded` (the plain catalogue's offset minus one), and for the stream `compressed`, the
 * plain catalogue packed in object stream 4. `update` adds a newer section, with its own
 * table entry and, when `update.stream` is set, its own /XRefStm, that points object 1 at a new copy of either catalogue.
 */
export const hybridConflictPdf = ({ table = 'scripted', stream: streamKind = 'plain', update } = {}) => {
    const writer = fileWriter();
    const offsets = new Map([
        [2, writer.add(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>')],
        [3, writer.add(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>')],
        [4, writer.add(4, stream(`1 0 ${PLAIN_CATALOG}\n`, '/Type /ObjStm /N 1 /First 4', true))],
        [6, writer.add(6, '<< /Type /Pages /Kids [7 0 R] /Count 1 >>')],
        [7, writer.add(7, '<< /Type /Page /Parent 6 0 R /MediaBox [0 0 300 300] >>')],
        [8, writer.add(8, '<< /Type /Action /S /JavaScript /JS (app.alert\\("Sample open script."\\);) >>')],
    ]);
    const catalogs = { plain: writer.add(1, PLAIN_CATALOG), scripted: writer.add(1, SCRIPTED_CATALOG) };
    // `broken` points outside the file's objects; `padded` points at the line break before the plain catalogue.
    const targets = { ...catalogs, broken: 0, padded: catalogs.plain - 1 };
    const xref = baseSection(writer, offsets, targets, { stream: streamKind, table });
    const copies = update ? updateSection(writer, xref, update) : undefined;

    return { bytes: new Uint8Array(writer.bytes), catalogs, copies };
};

/**
 * Writes `count` xref table sections for `streamSectionConflictPdf`, the second with the /XRefStm stream at `xrefStm`, and
 * returns the /Prev for the next section. `catalogue` is object 1's offset and generation.
 */
const olderTables = (writer, offsets, { catalogue, count, xrefStm }) => {
    const rows = [...(catalogue ? [[1, ...catalogue]] : []), ...[...offsets].map(([id, offset]) => { return [id, offset, 0]; })];
    const lines = rows.map(([id, offset, generation]) => { return `${id} 1\n${pad(offset)} ${String(generation).padStart(5, '0')} n \n`; });

    return ['', ` /XRefStm ${xrefStm}`].slice(0, count).reduce((previous, keys) => {
        const at = writer.bytes.length;

        writer.append(`xref\n0 1\n0000000000 65535 f \n${lines.join('')}trailer\n<< /Size 11 /Root 1 0 R${previous}${keys} >>\n`);

        return ` /Prev ${at}`;
    }, '');
};

/**
 * A file whose newest section is a cross-reference stream that also carries /XRefStm, which PDF readers don't expect.
 * The main stream points object 1 at the scripted catalogue, or with `main: 'omit'` marks it free, and the /XRefStm stream
 * points it at the plain one, with `generation`. With `older`, an older xref table section gives the same entry as the
 * /XRefStm stream, and with `shared` it also names that stream as its own /XRefStm, after an oldest section without it.
 */
export const streamSectionConflictPdf = ({ main: mainKind = 'scripted', generation = 0, older = false, shared = false } = {}) => {
    const writer = fileWriter();
    const offsets = new Map([
        [2, writer.add(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>')],
        [3, writer.add(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>')],
        [6, writer.add(6, '<< /Type /Pages /Kids [7 0 R] /Count 1 >>')],
        [7, writer.add(7, '<< /Type /Page /Parent 6 0 R /MediaBox [0 0 300 300] >>')],
        [8, writer.add(8, '<< /Type /Action /S /JavaScript /JS (app.alert\\("Sample open script."\\);) >>')],
    ]);
    const catalogs = { plain: writer.add(1, PLAIN_CATALOG), scripted: writer.add(1, SCRIPTED_CATALOG) };
    const xrefStm = addXrefStream(writer, 10, [[1, catalogs.plain, generation]], '1 1');
    const previous = olderTables(writer, offsets, { catalogue: older ? [catalogs.plain, generation] : undefined, count: shared ? 2 : Number(older), xrefStm });
    const main = writer.bytes.length;
    const rows = Array.from({ length: 11 }, (_, id) => {
        if (id === 0) {
            return [0, 0, 65535];
        }

        if (id === 1) {
            return mainKind === 'omit' ? [0, 0, 0] : [1, catalogs.scripted, 0];
        }

        if (id === 9 || id === 10) {
            return [1, id === 9 ? main : xrefStm, 0];
        }

        return offsets.has(id) ? [1, offsets.get(id), 0] : [0, 0, 0];
    });
    const data = Buffer.concat(rows.map((row) => { return xrefRow(row); }));

    writer.add(9, Buffer.concat([ascii(`<< /Type /XRef /Size 11 /Root 1 0 R${previous} /XRefStm ${xrefStm} /W [1 4 2] /Length ${data.length} >>\nstream\n`), data, ascii('\nendstream')]));
    writer.append(`startxref\n${main}\n%%EOF\n`);

    return { bytes: new Uint8Array(writer.bytes), catalogs };
};

/** Rows for a cross-reference stream with /W [1 4 2], or a wider last field, as `/Index` pairs and data, from `[id, row]` pairs in ascending order. */
const streamRows = (rows, generationWidth) => {
    return { data: Buffer.concat(rows.map(([, row]) => { return xrefRow(row, generationWidth); })), index: rows.map(([id]) => { return `${id} 1`; }).join(' ') };
};

/**
 * A cross-reference stream row for object 1: `free` (generation 0), `freed` (generation 1), `freed2` (generation 2), `stray`
 * (an in-use entry whose offset, inside the header, holds no object) or a catalogue's key.
 */
const freedCatalogRow = (kind, catalogs) => {
    if (kind in FREE_GENERATIONS) {
        return [0, 0, FREE_GENERATIONS[kind]];
    }

    if (kind === 'stray') {
        return [1, 3, 0];
    }

    return kind === 'packed' ? [2, 5, 0] : [1, catalogs[kind].offset, catalogs[kind].generation];
};

/** Object 1's xref table subsection, or nothing for `omit`. */
const freedCatalogSubsection = (kind, catalogs) => {
    if (kind === 'omit') {
        return '';
    }

    if (kind in FREE_ENTRIES) {
        return `1 1\n${FREE_ENTRIES[kind]}\n`;
    }

    return `1 1\n${pad(catalogs[kind].offset)} ${String(catalogs[kind].generation).padStart(5, '0')} n \n`;
};

/** Writes a cross-reference stream object with `[id, row]` rows, and returns its offset. */
const addRowsStream = (writer, id, rows, extra, { generationWidth = 2, widths = `1 4 ${generationWidth}`, overrun = false, type = 'XRef' } = {}) => {
    const at = writer.bytes.length;
    const { data, index } = streamRows([...rows, [id, [1, at, 0]]].toSorted((a, b) => { return a[0] - b[0]; }), generationWidth);
    const ranges = overrun ? `${index} 20 5` : index;

    writer.add(id, Buffer.concat([ascii(`<< /Type /${type} /Index [${ranges}] /W [${widths}] /Length ${data.length}${extra} >>\nstream\n`), data, ascii('\nendstream')]));

    return at;
};

/**
 * A file that starts with a cross-reference stream, before its header, which gives object 1 another copy with generation 1. The
 * newest section, a cross-reference stream, and the older xref table before it both have /XRefStm 0, which PDFium ignores.
 */
export const leadingStreamPdf = () => {
    const leading = (offset) => { return Buffer.concat([ascii('10 0 obj\n<< /Type /XRef /Size 11 /Index [1 1] /W [1 4 2] /Length 7 >>\nstream\n'), xrefRow([1, offset, 1]), ascii('\nendstream\nendobj\n')]); };

    const writer = fileWriter();

    writer.bytes = Buffer.concat([leading(0), writer.bytes]);

    const offsets = new Map([
        [1, writer.add(1, PLAIN_CATALOG)],
        [2, writer.add(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>')],
        [3, writer.add(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>')],
    ]);

    leading(writer.add(1, '<< /Type /Catalog /Pages 2 0 R /Lang (en) >>')).copy(writer.bytes);

    const previous = olderTables(writer, offsets, { count: 2, xrefStm: 0 });
    const main = addRowsStream(writer, 9, [...offsets].map(([id, offset]) => { return [id, [1, offset, 0]]; }), ` /Size 11 /Root 1 0 R${previous} /XRefStm 0`);

    writer.append(`startxref\n${main}\n%%EOF\n`);

    return new Uint8Array(writer.bytes);
};

/** A cross-reference stream section of `freedCatalogPdf`. The first section also marks object 0 free. */
const freedCatalogStream = (writer, { catalogs, index, others, section, trailer }) => {
    const rows = [
        ...(index === 0 ? [[0, [0, 0, 65535]]] : []),
        ...(section.catalogue === 'omit' ? [] : [[1, freedCatalogRow(section.catalogue, catalogs)]]),
        ...others.map(([id, offset]) => { return [id, [1, offset, 0]]; }),
    ];

    return addRowsStream(writer, 9 + index, rows, trailer);
};

/** An xref table section of `freedCatalogPdf`, with an /XRefStm stream for a `hybrid` one. */
const freedCatalogTable = (writer, { catalogs, index, others, section, size, trailer }) => {
    const { catalogue, extra = '', format, overrun, unreadable, unsized, widths, xrefStm } = section;
    const rows = () => { return xrefStm === 'omit' ? [] : [[1, freedCatalogRow(xrefStm, catalogs)]]; };

    const options = { overrun, type: unreadable ? 'XRaf' : undefined, widths };
    const stm = format === 'hybrid' ? addRowsStream(writer, 9 + index, rows(), `${unsized ? '' : ` /Size ${size}`}${extra}`, options) : undefined;
    const listed = [...others, ...(stm === undefined ? [] : [[9 + index, stm]])].map(([id, offset]) => { return `${id} 1\n${pad(offset)} 00000 n \n`; });
    const zero = index === 0 ? '0 1\n0000000000 65535 f \n' : '';
    const at = writer.bytes.length;

    writer.append(`xref\n${zero}${freedCatalogSubsection(catalogue, catalogs)}${listed.join('')}`);
    writer.append(`trailer\n<<${trailer}${stm === undefined ? '' : ` /XRefStm ${stm}`} >>\n`);

    return at;
};

/** Appends text after the last section, with an end marker of its own, so the file doesn't look cut off. */
const appendTail = (writer, tail) => {
    if (tail) {
        writer.append(`${tail}%%EOF\n`);
    }
};

/**
 * A file whose cross-reference sections can each mark the catalogue, object 1, free, leave it out or point to a copy. By default it holds
 * the plain catalogue (612 by 792 page) and then the scripted one (300 by 300 page, JavaScript /OpenAction), so a reader that
 * rebuilds the cross-references by scanning reads the scripted one. `copies` lists the catalogue copies to write, in file
 * order, as `[key, generation]`. `sections`, oldest first, gives each section's `format`, `table`, `stream` or `hybrid`, and
 * object 1's entry: `free` (generation 0), `freed` (generation 1), `freed2` (generation 2), `omit` or a copy's key, and an
 * /XRefStm stream can also take `stray`, an in-use entry whose offset holds no object. A hybrid section's table takes
 * `catalogue` and its /XRefStm stream takes `xrefStm`; `unsized` leaves out that stream's /Size, which PDFium reads without
 * and the inspector's index can't, `overrun` adds an /Index range past the stream's rows, which PDFium skips and the
 * inspector's index can't, and `unreadable` gives the stream a wrong /Type, which PDFium reads past and the inspector can't.
 * `widths` replaces the stream's /W widths and `extra` adds keys to its dictionary. The first section also lists the other
 * objects. Section `i` uses object `9 + i` for a stream. The `packed` copy is the plain catalogue in object stream 5, which
 * only stream rows can point to, and `twin` is a copy whose bytes match the plain one's. `tail` is appended after the last
 * section, and `root` is each trailer's /Root.
 */
export const freedCatalogPdf = ({ sections = [{ catalogue: 'freed', format: 'table' }], copies = [['plain', 0], ['scripted', 0]], root = '1 0 R', tail = '' } = {}) => {
    const writer = fileWriter();
    const offsets = new Map([
        [2, writer.add(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>')],
        [3, writer.add(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>')],
        [6, writer.add(6, '<< /Type /Pages /Kids [7 0 R] /Count 1 >>')],
        [7, writer.add(7, '<< /Type /Page /Parent 6 0 R /MediaBox [0 0 300 300] >>')],
        [8, writer.add(8, '<< /Type /Action /S /JavaScript /JS (app.alert\\("Sample open script."\\);) >>')],
    ]);
    const bodies = { plain: PLAIN_CATALOG, scripted: SCRIPTED_CATALOG, twin: PLAIN_CATALOG };
    const catalogs = {};

    for (const [key, generation] of copies) {
        catalogs[key] = { generation, offset: writer.bytes.length };

        if (key === 'packed') {
            offsets.set(5, writer.add(5, stream(`1 0 ${PLAIN_CATALOG}\n`, '/Type /ObjStm /N 1 /First 4')));
        } else {
            writer.append(`1 ${generation} obj\n${bodies[key]}\nendobj\n`);
        }
    }

    const size = 9 + sections.length;
    let previous;

    sections.forEach((section, index) => {
        const others = index === 0 ? [...offsets] : [];
        const trailer = ` /Size ${size} /Root ${root}${previous === undefined ? '' : ` /Prev ${previous}`}`;
        const at = section.format === 'stream'
            ? freedCatalogStream(writer, { catalogs, index, others, section, trailer })
            : freedCatalogTable(writer, { catalogs, index, others, section, size, trailer });

        writer.append(`startxref\n${at}\n%%EOF\n`);
        previous = at;
    });

    appendTail(writer, tail);

    return { bytes: new Uint8Array(writer.bytes), catalogs: Object.fromEntries(Object.entries(catalogs).map(([key, { offset }]) => { return [key, offset]; })) };
};

const RECOVERY_ROOTS = { compressed: '10 0 R', missing: '99 0 R', page: '3 0 R', plain: '1 0 R', scripted: '4 0 R', untyped: '11 0 R' };

/** One trailer for `recoveredCatalogPdf`: a `trailer` keyword, a cross-reference stream dictionary, or neither. */
const recoveryTrailer = (writer, trailer, index) => {
    if (trailer.unreadable) {
        writer.append('trailer\n(not a dictionary)\n');

        return;
    }

    if (trailer.raw) {
        writer.append(trailer.raw);

        return;
    }

    const root = RECOVERY_ROOTS[trailer.root] ?? trailer.root;
    const dictionary = root ? `/Size 30 /Root ${root}` : '/Size 30';

    if (trailer.kind === 'stream') {
        const row = xrefRow([0, 0, 65535]);

        writer.add(20 + index, Buffer.concat([ascii(`<< /Type /XRef ${dictionary} /W [1 4 2] /Index [0 1] /Length ${row.length} >>\nstream\n`), row, ascii('\nendstream')]));

        return;
    }

    const text = `xref\n0 1\n0000000000 65535 f \ntrailer\n<< ${dictionary} >>\n`;

    if (trailer.kind === 'in-stream') {
        // Readers skip stream data while rebuilding, so this trailer is only text inside a stream object.
        writer.add(20 + index, stream(text));

        return;
    }

    writer.append(text);
};

/**
 * A file whose cross-reference data is broken, so readers rebuild it by scanning for objects. The plain catalogue (1 0 obj)
 * comes first and leads to a 612 by 792 page (3 0 obj). The scripted one (4 0 obj) leads to a 300 by 300 page (6 0 obj) and
 * has a JavaScript /OpenAction (7 0 obj). When a trailer names `compressed`, object stream 8 packs a copy of the scripted
 * catalogue as object 10, and when one names `untyped`, object 11 is a copy with no /Type.
 * Each item of `trailers` adds one trailer in file order. `root` is a key of the roots above, `missing` (99 0 R), `page`
 * (3 0 R, not a catalogue) or a reference such as `4 1 R`; without it the trailer has no /Root. `kind: 'stream'` writes a
 * cross-reference stream dictionary instead of a `trailer` keyword, and `kind: 'in-stream'` writes the trailer as the data of
 * a stream object. `{ unreadable: true }` writes a `trailer` keyword with no dictionary after it, and `{ raw }` writes its text as is. `catalogs: false` leaves
 * out both catalogues, so the file has page trees only. `corrupted: true` adds 12 0 obj, which no parser can read, before
 * the first catalogue.
 */
export const recoveredCatalogPdf = ({ trailers = [{ root: 'scripted' }], catalogs: withCatalogs = true, corrupted = false } = {}) => {
    const writer = fileWriter();
    const named = (root) => { return trailers.some((trailer) => { return trailer.root === root; }); };

    if (corrupted) {
        writer.add(12, '[ 1 2 >> ]');
    }

    if (withCatalogs) {
        writer.add(1, PLAIN_CATALOG);
    }

    writer.add(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
    writer.add(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>');
    if (withCatalogs) {
        writer.add(4, '<< /Type /Catalog /Pages 5 0 R /OpenAction 7 0 R >>');
    }

    writer.add(5, '<< /Type /Pages /Kids [6 0 R] /Count 1 >>');
    writer.add(6, '<< /Type /Page /Parent 5 0 R /MediaBox [0 0 300 300] >>');
    writer.add(7, '<< /Type /Action /S /JavaScript /JS (app.alert\\("Sample open script."\\);) >>');
    if (named('compressed')) {
        writer.add(8, stream('10 0 << /Type /Catalog /Pages 5 0 R /OpenAction 7 0 R >>\n', '/Type /ObjStm /N 1 /First 5', true));
    }

    if (named('untyped')) {
        writer.add(11, '<< /Pages 5 0 R /OpenAction 7 0 R >>');
    }

    trailers.forEach((trailer, index) => { recoveryTrailer(writer, trailer, index); });

    // No cross-reference section starts here, so readers fall back to scanning the file.
    writer.append('startxref\n999999\n%%EOF\n');

    return { bytes: new Uint8Array(writer.bytes) };
};

/** A classic file with one xref table, built from parts so thousands of objects stay quick to write. */
const largeClassicPdf = (objects) => {
    const parts = [ascii('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n')];
    const offsets = new Map();
    let length = parts[0].length;

    for (const [id, body] of objects) {
        const part = ascii(`${id} 0 obj\n${body}\nendobj\n`);

        offsets.set(id, length);
        parts.push(part);
        length += part.length;
    }

    const size = Math.max(...offsets.keys()) + 1;
    const rows = Array.from({ length: size }, (_, id) => {
        return offsets.has(id) ? `${pad(offsets.get(id))} 00000 n \n` : `0000000000 ${id ? '00000' : '65535'} f \n`;
    });

    parts.push(ascii(`xref\n0 ${size}\n${rows.join('')}trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`));

    return { bytes: new Uint8Array(Buffer.concat(parts)) };
};

/**
 * One page with `junk` /Annots entries that are not dictionaries, each worth a parse note, and an outline of `outline` plain
 * bookmarks followed by one whose /A is a JavaScript action. With 10,000 plain bookmarks the outline walk stops before the last one.
 */
export const crowdedNotesPdf = ({ junk = 200, outline = 10_000 } = {}) => {
    const first = 10;
    const scripted = first + outline;
    const bookmarks = Array.from({ length: outline }, (_, index) => {
        const id = first + index;

        return [id, `<< /Title (Item ${index + 1}) /Parent 4 0 R /Next ${id + 1} 0 R >>`];
    });

    return largeClassicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R /Outlines 4 0 R >>'],
        [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
        [3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [${Array.from({ length: junk }, (_, index) => { return index + 1; }).join(' ')}] >>`],
        [4, `<< /Type /Outlines /First ${first} 0 R /Last ${scripted} 0 R /Count ${outline + 1} >>`],
        ...bookmarks,
        [scripted, '<< /Title (Run script) /Parent 4 0 R /A << /S /JavaScript /JS (app.alert\\("Sample bookmark script. Not run."\\);) >> >>'],
    ]);
};

const ATTACHMENT_PAGE = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 3 0 R >>';
const fileSpec = (name, streamId) => { return `<< /Type /Filespec /F (${name}) /UF (${name}) /EF << /F ${streamId} 0 R >> >>`; };

/** A name-tree node `levels` deep in direct /Kids dictionaries, with one direct file specification at the bottom. */
const nestedKids = (levels, leaf) => { return levels ? `<< /Kids [${nestedKids(levels - 1, leaf)}] >>` : `<< /Names [${leaf}] >>`; };

/** Each attachment variant: the catalogue's extra entries, the page, and the other objects. `file` builds an embedded file stream. */
const ATTACHMENT_VARIANTS = {
    action: ({ file }) => { return [`/OpenAction << /S /Launch /F ${fileSpec('launched.bin', 10)} >>`, ATTACHMENT_PAGE, [file(10, 'launched.bin')]]; },
    af: ({ file }) => { return ['/AF [6 0 R]', ATTACHMENT_PAGE, [[6, fileSpec('associated.txt', 10)], file(10, 'associated.txt')]]; },
    annotation: ({ file }) => {
        return [
            '',
            ATTACHMENT_PAGE.replace('>>', '/Annots [5 0 R] >>'),
            [[5, '<< /Type /Annot /Subtype /FileAttachment /Rect [72 600 92 620] /FS 6 0 R >>'], [6, fileSpec('annotated.txt', 10)], file(10, 'annotated.txt')],
        ];
    },
    chain: ({ file, levels }) => {
        const nodes = Array.from({ length: levels }, (_, index) => {
            return [20 + index, index === levels - 1 ? '<< /Names [(chained.txt) 6 0 R] >>' : `<< /Kids [${21 + index} 0 R] >>`];
        });

        return ['/Names << /EmbeddedFiles 20 0 R >>', ATTACHMENT_PAGE, [[6, fileSpec('chained.txt', 10)], file(10, 'chained.txt'), ...nodes]];
    },
    collection: ({ file }) => {
        return [
            '/Collection << /Type /Collection /View /D >> /PageMode /UseAttachments /Names << /EmbeddedFiles << /Names [(portfolio.txt) 6 0 R] >> >>',
            ATTACHMENT_PAGE,
            [[6, fileSpec('portfolio.txt', 10)], file(10, 'portfolio.txt')],
        ];
    },
    depth: ({ file, levels }) => {
        return [`/Names << /EmbeddedFiles ${nestedKids(levels, `(deep.txt) ${fileSpec('deep.txt', 10)}`)} >>`, ATTACHMENT_PAGE, [file(10, 'deep.txt')]];
    },
    dictionary: () => {
        return ['/Names << /EmbeddedFiles << /Names [(empty.txt) 6 0 R] >> >>', ATTACHMENT_PAGE, [[6, fileSpec('empty.txt', 10)], [10, '<< /Length 0 >>']]];
    },
    hop: ({ file }) => {
        return ['/Names << /EmbeddedFiles << /Names [(hop.txt) 6 0 R] >> >>', ATTACHMENT_PAGE, [[6, fileSpec('hop.txt', 11)], [11, '10 0 R'], file(10, 'hop.txt')]];
    },
    items: ({ file }) => {
        const filler = Array(250_000).fill(0).join(' ');

        return [`/Names << /EmbeddedFiles << /Names [${filler} (cut.txt) ${fileSpec('cut.txt', 10)}] >> >>`, ATTACHMENT_PAGE, [file(10, 'cut.txt')]];
    },
    limits: ({ file }) => {
        return [
            '/Names << /EmbeddedFiles << /Kids [5 0 R] >> >>',
            ATTACHMENT_PAGE,
            [[5, '<< /Limits [(a) (b)] /Names [(z.txt) 6 0 R] >>'], [6, fileSpec('z.txt', 10)], file(10, 'z.txt')],
        ];
    },
    many: ({ file, files }) => {
        const names = Array.from({ length: files }, (_, index) => {
            const name = `file-${String(index).padStart(4, '0')}.txt`;

            return `(${name}) ${fileSpec(name, 10 + index)}`;
        });
        const streams = Array.from({ length: files }, (_, index) => { return file(10 + index, `file-${index}.txt`); });

        return [`/Names << /EmbeddedFiles << /Names [${names.join(' ')}] >> >>`, ATTACHMENT_PAGE, streams];
    },
    named: ({ file }) => {
        return ['/Names << /EmbeddedFiles 5 0 R >>', ATTACHMENT_PAGE, [[5, '<< /Names [(named.txt) 6 0 R] >>'], [6, fileSpec('named.txt', 10)], file(10, 'named.txt')]];
    },
    omitted: ({ file }) => {
        const filler = Array(250_000).fill(0).join(' ');

        return [`/FillerA [${filler}] /FillerB [${filler}] /Names << /EmbeddedFiles << /Names [(hidden.txt) ${fileSpec('hidden.txt', 10)}] >> >>`, ATTACHMENT_PAGE, [file(10, 'hidden.txt')]];
    },
    values: ({ file }) => {
        return [`/Filler [${Array(6000).fill(0).join(' ')}] /Names << /EmbeddedFiles << /Names [(late.txt) ${fileSpec('late.txt', 10)}] >> >>`, ATTACHMENT_PAGE, [file(10, 'late.txt')]];
    },
};

/**
 * One way a file can store an attachment, built so the attachment scan's limits and fallbacks can be checked against PDFium.
 * The embedded file streams leave out /Type /EmbeddedFile unless `typed` is set, as an author may.
 *
 * - `named`: an /EmbeddedFiles name tree with an indirect file specification.
 * - `values`: a catalogue whose 6,000-item /Filler array comes before a direct file specification in its name tree.
 * - `omitted`: a catalogue with 500,000 filler values, past the parser's value limit, before a direct file specification.
 * - `items`: a name tree /Names array with 250,000 filler items, the parser's per-array limit, before a direct file specification.
 * - `many`: a catalogue whose name tree lists `files` direct file specifications.
 * - `depth`: a name tree `levels` deep in direct /Kids dictionaries, with a direct file specification at the bottom.
 * - `chain`: a name tree `levels` deep in indirect /Kids objects.
 * - `limits`: a name tree whose /Kids node has /Limits that leave out its only key.
 * - `dictionary`: a file specification whose /EF /F is a dictionary, not a stream.
 * - `hop`: a file specification whose /EF /F names an object that is only a reference to the stream.
 * - `annotation`, `af`, `action`: a file specification in a /FileAttachment annotation, the catalogue's /AF array or a /Launch action.
 * - `collection`: a portfolio, with /Collection and a name tree.
 */
export const attachmentScanPdf = (variant, { typed = false, files = 1000, levels = 15 } = {}) => {
    const build = ATTACHMENT_VARIANTS[variant];

    if (!build) {
        throw new Error(`Unknown attachment variant: ${variant}`);
    }

    const file = (id, name) => { return [id, stream(`Sample attachment ${name}. Plain text only.`, typed ? '/Type /EmbeddedFile' : '').toString('latin1')]; };

    const [catalog, pageBody, rest] = build({ file, files, levels });

    return largeClassicPdf([
        [1, `<< /Type /Catalog /Pages 2 0 R ${catalog} >>`],
        [2, '<< /Type /Pages /Kids [4 0 R] /Count 1 >>'],
        [3, stream('BT /F1 14 Tf 72 700 Td (Attachment sample) Tj ET').toString('latin1')],
        [4, pageBody],
        ...rest,
    ]);
};

/**
 * Writes `[key, number, body, generation]` objects, recording where each starts and where packed objects sit. An object stream
 * has `[key, number, members, 0, compress, plain]`. `encrypt` encrypts their strings and stream data as `ENCRYPT_TRAILER` describes,
 * except in a `plain` object stream.
 */
const layoutObjects = (writer, objects, at, packed, encrypt) => {
    const sealed = (id, generation, body) => { return encrypt ? encryptBody(id, generation, body) : body; };

    for (const [key, id, body, generation = 0, compress = false, plain = false] of objects) {
        at.set(key, { generation, offset: writer.bytes.length });

        if (Array.isArray(body)) {
            const header = [];
            let data = '';

            body.forEach(([member, text], index) => {
                packed.set(`${key}.${member}`, [id, index]);
                header.push(`${member} ${data.length}`);
                data += `${text}\n`;
            });

            const first = `${header.join(' ')} `;

            const packedStream = stream(first + data, `/Type /ObjStm /N ${body.length} /First ${first.length}`, compress);

            writer.add(id, plain ? packedStream : sealed(id, 0, packedStream));
        } else {
            writer.append(`${id} ${generation} obj\n${sealed(id, generation, body)}\nendobj\n`);
        }
    }
};

/** One xref table subsection per entry: `free`, `freed`, an object's key or an offset. */
const layoutTable = (table, at) => {
    return Object.entries(table).map(([id, key]) => {
        if (key in FREE_ENTRIES) {
            return `${id} 1\n${FREE_ENTRIES[key]}\n`;
        }

        const { generation, offset } = typeof key === 'number' ? { generation: 0, offset: key } : at.get(key);

        return `${id} 1\n${pad(offset)} ${String(generation).padStart(5, '0')} n \n`;
    });
};

/** An /XRefStm row for an object's key, a packed `key.number`, a row as an array, or anything else as free. */
const layoutRow = (target, at, packed) => {
    if (Array.isArray(target)) {
        return target;
    }

    if (packed.has(target)) {
        return [2, ...packed.get(target)];
    }

    return at.has(target) ? [1, at.get(target).offset, at.get(target).generation] : [0, 0, 0];
};

/**
 * A file with one hybrid-reference section, for laying out copies of objects freely. `objects` lists `[key, number, body,
 * generation]` in file order; a body array of `[number, body]` pairs makes an object stream. `table` and `stream` map object
 * numbers to an object's key, or to `free`, or for the stream to `key.number` for an object packed in object stream `key`.
 * Object 11 is the /XRefStm stream. `update` adds a newer hybrid section the same way, whose objects may use the first
 * section's keys and whose /XRefStm stream is object 12. `tail` is appended after the end of the file. `encrypt` encrypts
 * the objects with AES-128 and an empty user password; the cross-reference streams stay unencrypted, as the format requires.
 */
export const hybridLayoutPdf = ({ objects, table, stream: entries, update, tail = '', encrypt = false }) => {
    const writer = fileWriter();
    const at = new Map();
    const packed = new Map();
    const encryption = encrypt ? ` ${ENCRYPT_TRAILER}` : '';

    layoutObjects(writer, objects, at, packed, encrypt);

    const xrefStm = writer.bytes.length;

    addXrefStream(writer, 11, Array.from({ length: 12 }, (_, id) => {
        if (id === 0) {
            return [0, 0, 65535];
        }

        return id === 11 ? [1, xrefStm, 0] : layoutRow(entries[id], at, packed);
    }), '0 12');
    at.set('xrefStm', { generation: 0, offset: xrefStm });
    const xref = writer.bytes.length;

    writer.append(`xref\n0 1\n0000000000 65535 f \n${layoutTable({ ...table, 11: 'xrefStm' }, at).join('')}`);
    writer.append(`trailer\n<< /Size 12 /Root 1 0 R /XRefStm ${xrefStm}${encryption} >>\nstartxref\n${xref}\n%%EOF\n`);

    if (update) {
        layoutObjects(writer, update.objects ?? [], at, packed, encrypt);
        const ids = Object.keys(update.stream ?? {}).map(Number);
        const updateStm = writer.bytes.length;
        const rows = [...ids.map((id) => { return layoutRow(update.stream[id], at, packed); }), [1, updateStm, 0]];

        addXrefStream(writer, 12, rows, [...ids, 12].map((id) => { return `${id} 1`; }).join(' '));
        at.set('updateStm', { generation: 0, offset: updateStm });
        const updateXref = writer.bytes.length;

        writer.append(`xref\n${layoutTable({ ...update.table, 12: 'updateStm' }, at).join('')}`);
        writer.append(`trailer\n<< /Size 13 /Root 1 0 R /Prev ${xref} /XRefStm ${updateStm}${encryption} >>\nstartxref\n${updateXref}\n%%EOF\n`);
    }

    appendTail(writer, tail);

    return { bytes: new Uint8Array(writer.bytes), offsets: Object.fromEntries([...at].map(([key, { offset }]) => { return [key, offset]; })) };
};

/**
 * A hybrid file whose /XRefStm stream alone lists object 5, which PDFium skips, so the inspector walks the page tree as PDFium
 * does. The tree names object 4 `entries` times, each time with another generation. Object 4 is a `/Pages` node that lists
 * itself in the same way, or `kid` when given. With `shared`, it's a `/Kids` array that `entries` direct nodes name. With
 * `packed`, it's in object stream 7. The root lists node 6 too, whose kid is page 3.
 */
export const hybridKidGenerationsPdf = ({ entries, kid, shared = false, packed = false }) => {
    const references = Array.from({ length: entries }, (_, index) => { return `4 ${index + 1} R`; });
    const nodes = references.map((reference) => { return `<< /Type /Pages /Count 0 /Kids ${reference} >>`; });
    const value = kid ?? (shared ? '[null]' : `<< /Type /Pages /Parent 2 0 R /Count 0 /Kids [${references.join(' ')}] >>`);

    return hybridLayoutPdf({
        objects: [
            ['catalogue', 1, '<< /Type /Catalog /Pages 2 0 R >>'],
            ['root', 2, `<< /Type /Pages /Count 0 /Kids [6 0 R ${(shared ? nodes : references).join(' ')}] >>`],
            ['page', 3, '<< /Type /Page /Parent 6 0 R /MediaBox [0 0 612 792] >>'],
            packed ? ['kid', 7, [[4, value]]] : ['kid', 4, value],
            ['skipped', 5, 'null'],
            ['node', 6, '<< /Type /Pages /Parent 2 0 R /Count 0 /Kids [3 0 R] >>'],
        ],
        stream: { 5: 'skipped', ...(packed && { 4: 'kid.4' }) },
        table: { 1: 'catalogue', 2: 'root', 3: 'page', 6: 'node', ...(packed ? { 7: 'kid' } : { 4: 'kid' }) },
    });
};

/** Bodies for `keptObjectPdf`: open actions for object 4, and page trees for object 2 that lead to page 3 or page 5. */
export const KEPT_OBJECT_BODIES = {
    letterTree: '<< /Type /Pages /Kids [5 0 R] /Count 1 >>',
    script: '<< /Type /Action /S /JavaScript /JS (app.alert\\("Sample open script."\\);) >>',
    smallTree: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    uri: '<< /Type /Action /S /URI /URI (https://example.com/) >>',
};

/**
 * An in-use row for `keptObjectPdf`: an object's key, a packed `key.number`, `[key, generation]` for an object's offset with
 * another generation, `stray`, generation 1 at an offset inside the header, which holds no object, or `zero`, generation 0 at
 * offset 0. `free` gives a free row with generation 0, `freed` one with generation 1 and `['freed', generation]` one with any other.
 * An array of numbers is a stream row as it is.
 */
const keptObjectRow = (target, at, packed) => {
    if (typeof target[0] === 'number') {
        return target;
    }

    if (target[0] === 'freed') {
        return [0, 0, target[1]];
    }

    if (Array.isArray(target)) {
        return [1, at.get(target[0]).offset, target[1]];
    }

    return { freed: [0, 0, 1], stray: [1, 3, 1], zero: [1, 0, 0] }[target] ?? layoutRow(target, at, packed);
};

/** The objects `keptObjectPdf` writes before its first section, and that section's entries for them. */
const KEPT_OBJECT_BASE = {
    entries: { 1: 'catalogue', 3: 'small', 5: 'letter' },
    objects: [['catalogue', 1, '<< /Type /Catalog /Pages 2 0 R /OpenAction 4 0 R >>'], ['small', 3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] >>'], ['letter', 5, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>']],
};

/** An xref table section of `keptObjectPdf`, with the /XRefStm stream for a `hybrid` one. Returns the table's offset. */
const keptObjectTable = (writer, { format, id, rows, stmRows, trailer, unsized }) => {
    const stm = format === 'hybrid' ? addRowsStream(writer, id, stmRows, unsized ? '' : ' /Size 30') : undefined;
    const listed = stm === undefined ? rows : [...rows, [id, [1, stm, 0]]];
    const start = writer.bytes.length;
    const lines = listed.map(([number, [type, offset, generation]]) => { return `${number} 1\n${pad(offset)} ${String(generation).padStart(5, '0')} ${type === 0 ? 'f' : 'n'} \n`; });

    writer.append(`xref\n${lines.join('')}trailer\n<<${trailer}${stm === undefined ? '' : ` /XRefStm ${stm}`} >>\n`);

    return start;
};

const previousKey = (previous) => { return previous === undefined ? '' : ` /Prev ${previous}`; };

/**
 * A file for the entries PDFium keeps for objects other than the catalogue. Catalogue 1 leads to page tree 2 and has the
 * /OpenAction 4; page 3 is 300 by 300 and page 5 is 612 by 792, and both name 2 as /Parent. `sections`, oldest first, give
 * each section's `format`, `table`, `stream` or `hybrid`, the `objects` written before it as `[key, number, body,
 * generation]`, with a body array making an object stream as in `hybridLayoutPdf`, and `entries`, mapping object numbers to
 * an object's key, a packed `key.number` (stream rows only), `[key, generation]`, `free`, `freed`, `['freed', generation]`, `stray` or `zero`.
 * With `wide` a stream section has room for a generation above 65535. A hybrid section's table takes `entries` and its /XRefStm stream takes `xrefStm`. With `unsized` that stream has no /Size, so
 * only PDFium reads it. A stream section with `xrefStm` names such a stream too, object `10 + i`, which PDFium never reads. The first section also writes and lists the catalogue and the pages. Section `i` uses object `20 + i`
 * for a stream. `rows` adds `[number, target]` rows after the entries, so a number can be listed again, and `size` sets the trailer's /Size.
 * `head` comes before the header, and the offsets count from the start of the file. `tail` is appended after the last section.
 */
export const keptObjectPdf = ({ sections, tail = '', head = '' }) => {
    const writer = fileWriter();

    writer.bytes = Buffer.concat([ascii(head), writer.bytes]);

    const at = new Map();
    const packed = new Map();
    const rowsOf = (entries = {}) => { return Object.entries(entries).map(([id, target]) => { return [Number(id), keptObjectRow(target, at, packed)]; }); };

    let previous;

    sections.forEach(({ entries, format, objects = [], rows: added = [], size = 30, unsized, wide, xrefStm }, index) => {
        const id = 20 + index;
        const base = index === 0 ? KEPT_OBJECT_BASE : { entries: {}, objects: [] };

        layoutObjects(writer, [...base.objects, ...objects], at, packed);

        const rows = [...(index === 0 ? [[0, [0, 0, 65535]]] : []), ...rowsOf({ ...base.entries, ...entries }), ...added.map(([number, target]) => { return [number, keptObjectRow(target, at, packed)]; })];
        const trailer = ` /Size ${size} /Root 1 0 R${previousKey(previous)}`;
        const named = format === 'stream' && xrefStm ? ` /XRefStm ${addRowsStream(writer, 10 + index, rowsOf(xrefStm), ' /Size 30')}` : '';
        const start = format === 'stream'
            ? addRowsStream(writer, id, rows, `${trailer}${named}`, { generationWidth: wide ? 4 : 2 })
            : keptObjectTable(writer, { format, id, rows, stmRows: rowsOf(xrefStm), trailer, unsized });

        writer.append(`startxref\n${start}\n%%EOF\n`);
        previous = start;
    });

    appendTail(writer, tail);

    return { bytes: new Uint8Array(writer.bytes), offsets: Object.fromEntries([...at].map(([key, { offset }]) => { return [key, offset]; })) };
};

const appendGap = (writer, gap) => {
    if (gap) {
        writer.append(gap);
    }
};

/**
 * A file with any number of xref table sections, oldest first, for what PDFium reads while it loads them. Each section has
 * `objects`, laid out as in `hybridLayoutPdf`, a `table` of object numbers to keys, and an optional `stream` for its /XRefStm:
 * its object number `id`, the `keys` of its dictionary as text, its `rows` and whether to `compress` them. `xrefStm` replaces the offset the trailer gives
 * for it, and `prev` the trailer's /Prev. With `format` `stream` the section is its `stream` itself, without a table. A `gap` is text
 * between the place that offsets give for a table or a `stream` and where it starts. `tail` is appended after the end of the file.
 */
export const xrefSectionsPdf = ({ sections, encrypt = false, tail = '' }) => {
    const writer = fileWriter();
    const at = new Map();
    const packed = new Map();
    let previous;

    sections.forEach(({ objects = [], table = {}, stream: entries, gap, xrefStm, prev, format }, index) => {
        layoutObjects(writer, objects, at, packed, encrypt);
        const keys = { ...table };
        const older = prev ?? previous;
        const trailer = (stm) => { return `/Root 1 0 R${older === undefined ? '' : ` /Prev ${older}`}${stm === undefined ? '' : ` /XRefStm ${stm}`}${encrypt ? ` ${ENCRYPT_TRAILER}` : ''}`; };

        let offset = xrefStm;

        if (entries) {
            const own = writer.bytes.length;
            const rows = { ...entries.rows, [entries.id]: `stream ${entries.id}` };

            appendGap(writer, entries.gap);
            at.set(`stream ${entries.id}`, { generation: 0, offset: writer.bytes.length });
            const data = Buffer.concat(Object.values(rows).map((key) => { return xrefRow(layoutRow(key, at, packed)); }));
            const ranges = Object.keys(rows).map((id) => { return `${id} 1`; }).join(' ');

            writer.add(entries.id, stream(data, `/Type /XRef /Index [${ranges}] ${entries.keys}${format === 'stream' ? ` ${trailer(xrefStm)}` : ''}`, entries.compress));
            keys[entries.id] = `stream ${entries.id}`;
            offset ??= own;

            if (format === 'stream') {
                writer.append(`startxref\n${own}\n%%EOF\n`);
                previous = own;

                return;
            }
        }

        const xref = writer.bytes.length;

        appendGap(writer, gap);
        writer.append(`xref\n${index === 0 ? '0 1\n0000000000 65535 f \n' : ''}${layoutTable(keys, at).join('')}`);
        writer.append(`trailer\n<< /Size 60 ${trailer(offset)} >>\nstartxref\n${xref}\n%%EOF\n`);
        previous = xref;
    });

    appendTail(writer, tail);

    return { bytes: new Uint8Array(writer.bytes), offsets: Object.fromEntries([...at].map(([key, { offset }]) => { return [key, offset]; })) };
};
