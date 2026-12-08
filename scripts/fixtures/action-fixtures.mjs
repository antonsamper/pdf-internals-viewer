/** Original action fixtures. The scripts are inert sample text; nothing here is meant to run. */
import { deflateSync } from 'node:zlib';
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
 */
export const actionsPdf = () => { return classicPdf([
    [1, '<< /Type /Catalog /Pages 2 0 R /OpenAction 6 0 R /AA << /WC 9 0 R >> /AcroForm << /Fields [13 0 R] >> /Outlines 16 0 R /Names << /JavaScript 19 0 R /Dests << /Names [(chapter-one) [3 0 R /XYZ 0 792 0]] >> >> >>'],
    [2, '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>'],
    [3, page('/AA << /O 7 0 R >> /Annots [10 0 R << /Type /Annot /Subtype /Link /Rect [72 600 300 620] /A << /S /Launch /F (report.exe) >> >>]')],
    [4, page('/Annots [11 0 R 13 0 R 30 0 R]')],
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
    [16, '<< /Type /Outlines /First 17 0 R /Last 18 0 R /Count 2 >>'],
    [17, '<< /Title (Chapter one) /Parent 16 0 R /Next 18 0 R /A << /S /GoTo /D (chapter-one) >> >>'],
    [18, '<< /Title (Chapter two) /Parent 16 0 R /Prev 17 0 R /A 99 0 R >>'],
    [19, '<< /Kids [20 0 R] >>'],
    [20, '<< /Limits [(init) (init)] /Names [(init) 21 0 R] >>'],
    [21, '<< /Type /Action /S /JavaScript /JS (var sample = "Document-level sample text. Not run.";) >>'],
]); };

const PLAIN_CATALOG = '<< /Type /Catalog /Pages 2 0 R >>';
const SCRIPTED_CATALOG = '<< /Type /Catalog /Pages 6 0 R /OpenAction 8 0 R >>';
const pad = offset => { return String(offset).padStart(10, '0'); };

/** One cross-reference stream row with /W [1 4 2]. */
const xrefRow = ([type, field, generation]) => {
    const row = Buffer.alloc(7);

    row[0] = type;
    row.writeUInt32BE(field, 1);
    row.writeUInt16BE(generation, 5);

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

/** A one-entry table subsection. `kind` is `free`, `omit` or a key of `targets`. */
const tableSubsection = (id, kind, targets) => {
    if (kind === 'omit') {
        return '';
    }

    return `${id} 1\n${kind === 'free' ? '0000000000 00000 f ' : `${pad(targets[kind])} 00000 n `}\n`;
};

/** A cross-reference stream row for object 1. `compressed` is the plain catalogue packed in object stream 4. */
const catalogRow = (kind, targets) => {
    if (kind === 'compressed') {
        return [2, 4, 0];
    }

    return kind === 'free' ? [0, 0, 0] : [1, targets[kind], 0];
};

const addXrefStream = (writer, id, rows, index) => {
    const data = Buffer.concat(rows.map(xrefRow));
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
 * A file whose newest section is a cross-reference stream that also carries /XRefStm, which PDF readers don't expect.
 * The main stream points object 1 at the scripted catalogue and the /XRefStm stream at the plain one.
 */
export const streamSectionConflictPdf = () => {
    const writer = fileWriter();
    const offsets = new Map([
        [2, writer.add(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>')],
        [3, writer.add(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>')],
        [6, writer.add(6, '<< /Type /Pages /Kids [7 0 R] /Count 1 >>')],
        [7, writer.add(7, '<< /Type /Page /Parent 6 0 R /MediaBox [0 0 300 300] >>')],
        [8, writer.add(8, '<< /Type /Action /S /JavaScript /JS (app.alert\\("Sample open script."\\);) >>')],
    ]);
    const catalogs = { plain: writer.add(1, PLAIN_CATALOG), scripted: writer.add(1, SCRIPTED_CATALOG) };
    const xrefStm = addXrefStream(writer, 10, [[1, catalogs.plain, 0]], '1 1');
    const main = writer.bytes.length;
    const rows = Array.from({ length: 11 }, (_, id) => {
        if (id === 0) {
            return [0, 0, 65535];
        }

        if (id === 1) {
            return [1, catalogs.scripted, 0];
        }

        if (id === 9 || id === 10) {
            return [1, id === 9 ? main : xrefStm, 0];
        }

        return offsets.has(id) ? [1, offsets.get(id), 0] : [0, 0, 0];
    });
    const data = Buffer.concat(rows.map(xrefRow));

    writer.add(9, Buffer.concat([ascii(`<< /Type /XRef /Size 11 /Root 1 0 R /XRefStm ${xrefStm} /W [1 4 2] /Length ${data.length} >>\nstream\n`), data, ascii('\nendstream')]));
    writer.append(`startxref\n${main}\n%%EOF\n`);

    return { bytes: new Uint8Array(writer.bytes), catalogs };
};
