/** Original project-owned PDF fixtures, generated without third-party assets. */
import { deflateSync } from 'node:zlib';
import { deflate } from 'pako';
const xrefTable = (offsets, sameOffset = new Map(), skipped = 0) => {
    const size = Math.max(...offsets.keys(), ...sameOffset.keys()) + 1;
    let table = `xref\n0 ${size}\n0000000000 65535 f \n`;

    for (let id = 1; id < size; id++) {
        const offset = offsets.get(sameOffset.get(id) ?? id);

        table += offset === undefined ? '0000000000 00000 f \n' : `${String(offset - skipped).padStart(10, '0')} 00000 n \n`;
    }

    return { size, table };
};

/**
 * `options.trailer` adds trailer entries, and `options.startXref` replaces the offset after `startxref` with any number or text.
 * `options.sameOffset` maps object numbers to the object whose offset the xref table gives them. `options.before` is text to put
 * before the header. The file's offsets count from the header, or from the start of the file when `options.countFrom` is `file`.
 * The places returned are always in the file.
 */
export const classicPdf = (objects, options = {}) => {
    const before = ascii(options.before ?? '');
    const skipped = options.countFrom === 'file' ? 0 : before.length;
    let result = Buffer.concat([before, ascii('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n')]);
    const offsets = new Map();
    const ranges = new Map();

    for (const [id, value] of objects) {
        const object = Buffer.concat([ascii(`${id} 0 obj\n`), typeof value === 'string' ? ascii(value) : value, ascii('\nendobj')]);

        offsets.set(id, result.length);
        ranges.set(id, { end: result.length + object.length, start: result.length });
        result = Buffer.concat([result, object, ascii('\n')]);
    }

    const xref = result.length;
    const { size, table } = xrefTable(offsets, options.sameOffset, skipped);

    result = Buffer.concat([result, ascii(`${table}trailer\n<< /Size ${size} /Root 1 0 R ${options.trailer ?? ''} >>\nstartxref\n${options.startXref ?? xref - skipped}\n%%EOF\n`)]);

    return { bytes: new Uint8Array(result), offsets, ranges, size, xref };
};

/** A file with each in-use offset in its xref tables replaced by what `change` gives for it and its place among them, from 0. */
export const withOffsets = (bytes, change) => {
    let index = 0;
    const text = Buffer.from(bytes).toString('latin1').replaceAll(/\d{10}(?= \d{5} n)/g, (offset) => { return String(change(Number(offset), index++)).padStart(10, '0'); });

    return new Uint8Array(ascii(text));
};

export const resourcesPdf = () => {
    const objects = baseObjects();

    objects[0][1] = '<< /Type /Catalog /Pages 2 0 R /Metadata 7 0 R /Names << /EmbeddedFiles << /Names [(notes.txt) 10 0 R] >> >> >>';
    objects[1][1] = '<< /Type /Pages /Kids [3 0 R] /Count 1 /Resources << /Font << /F1 5 0 R >> /XObject << /Im1 6 0 R >> >> >>';
    objects[3][1] = stream('BT\n/F1 24 Tf\n72 700 Td\n(Resources and references) Tj\nET\nq\n120 0 0 120 72 500 cm\n/Im1 Do\nQ\n', '', true);
    objects.push([6, stream('\x20\x75\xD6', '/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8')]);
    objects.push([7, stream('<?xml version="1.0"?><x:xmpmeta xmlns:x="adobe:ns:meta/">Project-owned fixture</x:xmpmeta>', '/Type /Metadata /Subtype /XML')]);
    objects.push([8, '<< /Title (Resources and references) /Author (PDF Internals Viewer) /Producer (Project fixture generator) >>']);
    objects.push([9, stream('This attachment is data. No scripts or remote links.', '/Type /EmbeddedFile')]);
    objects.push([10, '<< /Type /Filespec /F (notes.txt) /EF << /F 9 0 R >> >>']);

    return classicPdf(objects, { trailer: '/Info 8 0 R' });
};

/** Packs the given objects into one compressed object stream and records where each sits in the decoded data. */
const objectStream = (compressed) => {
    let body = '';
    let index = '';
    const locations = new Map();

    for (const [id, value] of compressed) {
        locations.set(id, { end: body.length + value.length, start: body.length });
        index += `${id} ${body.length} `;
        body += `${value}\n`;
    }

    const first = index.length;

    for (const range of locations.values()) {
        range.start += first;
        range.end += first;
    }

    return { locations, objStream: stream(index + body, `/Type /ObjStm /N ${compressed.length} /First ${first}`, true) };
};

/** Type, second and third field of one cross-reference stream row with /W [1 4 2]. */
const xrefStreamEntry = (id, compressedIndex, offsets) => {
    if (id === 0) {
        return [0, 0, 65535];
    }

    if (compressedIndex >= 0) {
        return [2, 6, compressedIndex];
    }

    return [1, offsets.get(id), 0];
};

const XREF_ENCODERS = {
    '/AHx': (table) => { return ascii(`${table.toString('hex')}>`); },
    '/Fl': deflateSync,
    '/FlateDecode': deflateSync,
};

const xrefStreamObject = (compressed, offsets, filter) => {
    const table = Buffer.alloc(8 * 7);

    for (let id = 0; id < 8; id++) {
        const position = id * 7;
        const [type, field, generation] = xrefStreamEntry(id, compressed.findIndex(([num]) => { return num === id; }), offsets);

        table[position] = type;
        table.writeUInt32BE(field, position + 1);
        table.writeUInt16BE(generation, position + 5);
    }

    const data = filter ? XREF_ENCODERS[filter](table) : table;
    const filterEntry = filter ? ` /Filter ${filter}` : '';
    const xrefStream = Buffer.concat([ascii(`<< /Type /XRef /Size 8 /Root 1 0 R /W [1 4 2]${filterEntry} /Length ${data.length} >>\nstream\n`), data, ascii('\nendstream')]);

    return Buffer.concat([ascii('7 0 obj\n'), xrefStream, ascii('\nendobj')]);
};

/** Classic table and trailer that point a hybrid-reference reader at the cross-reference stream. */
const legacyXref = (offsets, xrefOffset) => {
    let legacy = 'xref\n0 1\n0000000000 65535 f \n';

    for (const [id, offset] of offsets) {
        legacy += `${id} 1\n${String(offset).padStart(10, '0')} 00000 n \n`;
    }

    return ascii(`${legacy}trailer\n<< /Size 8 /Root 1 0 R /XRefStm ${xrefOffset} >>\n`);
};

export const compressedPdf = (hybrid = false, xrefFilter = undefined) => {
    const objects = baseObjects();
    const compressed = objects.filter(([id]) => { return id !== 4; });
    const { locations, objStream } = objectStream(compressed);
    let result = ascii('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n');
    const offsets = new Map();
    const ranges = new Map();

    for (const [id, value] of [[4, objects[3][1]], [6, objStream]]) {
        const object = Buffer.concat([ascii(`${id} 0 obj\n`), value, ascii('\nendobj')]);

        offsets.set(id, result.length);
        ranges.set(id, { end: result.length + object.length, start: result.length });
        result = Buffer.concat([result, object, ascii('\n')]);
    }

    const xrefOffset = result.length;

    offsets.set(7, xrefOffset);
    const xrefObj = xrefStreamObject(compressed, offsets, xrefFilter);

    ranges.set(7, { end: result.length + xrefObj.length, start: result.length });
    result = Buffer.concat([result, xrefObj, ascii('\n')]);
    let startXref = xrefOffset;

    if (hybrid) {
        startXref = result.length;
        result = Buffer.concat([result, legacyXref(offsets, xrefOffset)]);
    }

    result = Buffer.concat([result, ascii(`startxref\n${startXref}\n%%EOF\n`)]);

    return { bytes: new Uint8Array(result), locations, offsets, ranges, size: 8, xref: startXref };
};

export const incrementalPdf = () => {
    const base = classicPdf([...baseObjects(), [6, '(obsolete object)']]);
    const update = ascii('3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Rotate 90 >>\nendobj\n');
    const offset = base.bytes.length;
    const xref = offset + update.length;
    const tail = ascii(`xref\n3 1\n${String(offset).padStart(10, '0')} 00000 n \n6 1\n0000000000 00001 f \ntrailer\n<< /Size 7 /Root 1 0 R /Prev ${base.xref} >>\nstartxref\n${xref}\n%%EOF\n`);

    return { bytes: new Uint8Array(Buffer.concat([base.bytes, update, tail])), updatedOffset: offset };
};

const kidsCopy = (contents) => {
    const pages = contents.map((id) => {
        return `<< /Type /Page /MediaBox [0 0 612 792] /Resources << /Font << /F1 6 0 R >> >> /Contents ${id} 0 R >>`;
    });

    return `<< /Type /Pages /Parent 2 0 R /Kids [${pages.join(' ')}] /Count ${pages.length} >>`;
};

/**
 * Two pages written directly in the /Kids of object 5, which has two copies. The newer copy lists "Banana term" and then "Apple term".
 * PDFium reads the older one, which lists them the other way round, because its entry has a higher generation (`kind` is
 * `generation`), or because only an /XRefStm stream gives the newer copy (`xrefStm`).
 */
export const olderKidsCopyPdf = (kind) => {
    const text = (words) => {
        const content = `BT /F1 12 Tf 72 700 Td (${words}) Tj ET`;

        return `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
    };

    const older = kidsCopy([3, 4]);
    const base = classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, '<< /Type /Pages /Kids [5 0 R] /Count 2 >>'],
        [3, text('Apple term')],
        [4, text('Banana term')],
        ...(kind === 'xrefStm' ? [[5, older]] : []),
        [6, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],
    ]);
    let bytes = Buffer.from(base.bytes);
    let previous = base.xref;
    const add = (head, body) => {
        const offset = bytes.length;

        bytes = Buffer.concat([bytes, ascii(`${head} obj\n`), Buffer.from(body, 'latin1'), ascii('\nendobj\n')]);

        return offset;
    };

    const addSection = (id, offset, generation, trailer = '') => {
        const start = bytes.length;
        const row = `${String(offset).padStart(10, '0')} 0000${generation} n `;

        bytes = Buffer.concat([bytes, ascii(`xref\n${id} 1\n${row}\ntrailer\n<< /Size 8 /Root 1 0 R /Prev ${previous} ${trailer}>>\nstartxref\n${start}\n%%EOF\n`)]);
        previous = start;
    };

    if (kind === 'generation') {
        addSection(5, add('5 1', older), 1);
    }

    const newer = add('5 0', kidsCopy([4, 3]));

    if (kind === 'generation') {
        addSection(5, newer, 0);
    } else {
        const row = Buffer.alloc(7);

        row[0] = 1;
        row.writeUInt32BE(newer, 1);
        const xrefStm = add('7 0', `<< /Type /XRef /Size 8 /W [1 4 2] /Index [5 1] /Length 7 >>\nstream\n${row.toString('latin1')}\nendstream`);

        addSection(7, xrefStm, 0, `/XRefStm ${xrefStm} `);
    }

    return { bytes: new Uint8Array(bytes) };
};

export const misleadingStreamPdf = () => {
    const objects = baseObjects();
    const data = 'opaque bytes\nendstream\nendobj\n99 0 obj\n<< /Fake true >>\nendobj\nstill actual data';

    objects[3][1] = stream(data);

    return { ...classicPdf(objects), data };
};

export const filteredPdf = (kind) => {
    const content = 'BT /F1 12 Tf (Decoded filter chain) Tj ET';
    let encoded;
    let filter;
    let params = '';

    if (kind === 'asciihex-flate') {
        encoded = Buffer.from(deflateSync(ascii(content))).toString('hex') + '>';
        filter = '[/ASCIIHexDecode /FlateDecode]';
    }
    else if (kind === 'ascii85') {
        encoded = '87cURD]j7BEbo80~>';
        filter = '/ASCII85Decode';
    }
    else if (kind === 'abbreviated-asciihex-flate') {
        encoded = Buffer.from(deflateSync(ascii(content))).toString('hex') + '>';
        filter = '[/AHx /Fl]';
    }
    else if (kind === 'abbreviated-ascii85') {
        encoded = '87cURD]j7BEbo80~>';
        filter = '/A85';
    }
    else if (kind === 'predictor') {
        encoded = deflateSync(Buffer.from([0, 10, 20, 30, 2, 5, 5, 5]));
        filter = '/FlateDecode';
        params = `/DecodeParms ${PREDICTOR_PARAMS}`;
    }
    else if (kind in INDIRECT_PREDICTOR_PARAMS) {
        encoded = deflateSync(Buffer.from([0, 10, 20, 30, 2, 5, 5, 5]));
        filter = kind === 'predictor-array-ref' ? '[/FlateDecode]' : '/FlateDecode';
        params = `/DecodeParms ${INDIRECT_PREDICTOR_PARAMS[kind]}`;
    }
    else {
        throw new Error('Unknown fixture');
    }

    const data = typeof encoded === 'string' ? ascii(encoded) : encoded;
    const objects = baseObjects();

    objects[3][1] = Buffer.concat([ascii(`<< /Length ${data.length} /Filter ${filter} ${params} >>\nstream\n`), data, ascii('\nendstream')]);
    if (kind in INDIRECT_PREDICTOR_PARAMS) {
        objects.push([6, PREDICTOR_PARAMS]);
    }

    return { ...classicPdf(objects), content };
};

/** A Flate stream of predicted bytes, eight unless `bytes` gives others, whose /DecodeParms holds the given entries. */
export const predictorPdf = (entries, bytes = [0, 10, 20, 30, 2, 5, 5, 5]) => {
    const data = deflateSync(Buffer.from(bytes));
    const objects = baseObjects();

    objects[3][1] = Buffer.concat([ascii(`<< /Length ${data.length} /Filter /FlateDecode /DecodeParms << ${entries} >> >>\nstream\n`), data, ascii('\nendstream')]);

    return classicPdf(objects);
};

/** Prefixes each `columns`-byte row with PNG filter type 0, pads the last row with spaces, then appends `extra` bytes of a partial row. */
const pngRows = (data, columns, extra) => {
    const rows = [];

    for (let start = 0; start < data.length; start += columns) {
        rows.push(Buffer.from([0]), Buffer.concat([data.subarray(start, start + columns), Buffer.alloc(Math.max(0, start + columns - data.length), 32)]));
    }

    return Buffer.concat([...rows, Buffer.alloc(extra, 32)]);
};

/**
 * Flate-encodes `data` for /Predictor 2 with each byte stored as its difference from the byte one pixel before it in the row,
 * which is how the engine reads any /BitsPerComponent other than 1, 2, 4 or 16. The last row is padded with spaces.
 */
const encodeTiffBytes = (data, { bitsPerComponent, colors = 1, columns }) => {
    const rowSize = Math.floor((columns * colors * bitsPerComponent + 7) / 8);
    const pixelSize = Math.floor((colors * bitsPerComponent + 7) / 8);
    const padded = Buffer.concat([data, Buffer.alloc((rowSize - (data.length % rowSize)) % rowSize, 32)]);

    return {
        data: deflateSync(padded.map((byte, i) => { return i % rowSize < pixelSize ? byte : byte - padded[i - pixelSize]; })),
        dict: `/Filter /FlateDecode /DecodeParms << /Predictor 2 /Columns ${columns} /Colors ${colors} /BitsPerComponent ${bitsPerComponent} >>`,
    };
};

const cutEnd = (data, count = 0) => { return data.subarray(0, data.length - count); };

/**
 * Flate-encodes `data` with PNG predictor rows of `settings.columns` bytes, or TIFF ones when `settings` gives
 * `bitsPerComponent`. `parms` replaces the /DecodeParms entries of PNG rows, and `settings.cut` leaves out that many bytes at their end.
 */
const encodePredicted = (data, settings, parms) => {
    if (settings?.bitsPerComponent) {
        return encodeTiffBytes(data, settings);
    }

    const params = parms ?? (settings ? `/Predictor 12 /Columns ${settings.columns}` : '');

    return {
        data: deflateSync(settings ? cutEnd(pngRows(data, settings.columns, settings.extra ?? 0), settings.cut) : data),
        dict: `/Filter /FlateDecode${params ? ` /DecodeParms << ${params} >>` : ''}`,
    };
};

/**
 * A page whose catalogue, page tree and page sit in an object stream (object 4), found through a cross-reference stream
 * (object 5). `objStm` and `xref` each take PNG predictor `/Columns` and an `extra` count of bytes left after the last
 * whole row or a `cut` count of bytes missing from it, or TIFF predictor `bitsPerComponent`, `columns` and `colors`. `xrefParms` replaces the cross-reference stream's /DecodeParms entries.
 */
export const predictedStreamsPdf = ({ objStm, xref, xrefParms } = {}) => {
    const compressed = [
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
        [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'],
    ];
    let index = '';
    let body = '';

    for (const [id, value] of compressed) {
        index += `${id} ${body.length} `;
        body += `${value}\n`;
    }

    const objStmData = encodePredicted(ascii(index + body), objStm);
    let result = ascii('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n');
    const objStmOffset = result.length;

    result = Buffer.concat([
        result,
        ascii(`4 0 obj\n<< /Type /ObjStm /N 3 /First ${index.length} /Length ${objStmData.data.length} ${objStmData.dict} >>\nstream\n`),
        objStmData.data,
        ascii('\nendstream\nendobj\n'),
    ]);

    const xrefOffset = result.length;
    const entries = [[0, 0, 65535], [2, 4, 0], [2, 4, 1], [2, 4, 2], [1, objStmOffset, 0], [1, xrefOffset, 0]];
    const table = Buffer.alloc(entries.length * 7);

    entries.forEach(([type, field, generation], i) => {
        table[i * 7] = type;
        table.writeUInt32BE(field, i * 7 + 1);
        table.writeUInt16BE(generation, i * 7 + 5);
    });

    const xrefData = encodePredicted(table, xref ?? (xrefParms ? { columns: 7 } : undefined), xrefParms);

    result = Buffer.concat([
        result,
        ascii(`5 0 obj\n<< /Type /XRef /Size 6 /Root 1 0 R /W [1 4 2] /Length ${xrefData.data.length} ${xrefData.dict} >>\nstream\n`),
        xrefData.data,
        ascii(`\nendstream\nendobj\nstartxref\n${xrefOffset}\n%%EOF\n`),
    ]);

    return { bytes: new Uint8Array(result) };
};

/** A page content stream compressed `count` times over, with one /FlateDecode in its /Filter array for each pass. */
export const flateChainPdf = (count) => {
    const content = 'BT /F1 12 Tf (Decoded filter chain) Tj ET';
    let data = ascii(content);

    for (let i = 0; i < count; i++) {
        data = deflateSync(data);
    }

    const objects = baseObjects();

    objects[3][1] = Buffer.concat([ascii(`<< /Length ${data.length} /Filter [${' /FlateDecode'.repeat(count)} ] >>\nstream\n`), data, ascii('\nendstream')]);

    return { ...classicPdf(objects), content };
};

/** A page with `count` content streams that each decode to `mebibytes` MiB of spaces. */
export const largeDecodedStreamsPdf = (count, mebibytes) => {
    const data = deflateSync(Buffer.alloc(mebibytes * 1024 * 1024, 32));
    const ids = Array.from({ length: count }, (_, i) => { return 10 + i; });

    return classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
        [3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents [${ids.map((id) => { return `${id} 0 R`; }).join(' ')}] >>`],
        ...ids.map((id) => { return [id, Buffer.concat([ascii(`<< /Length ${data.length} /Filter /FlateDecode >>\nstream\n`), data, ascii('\nendstream')])]; }),
    ]);
};

const PREDICTOR_PARAMS = '<< /Predictor 12 /Columns 3 /Colors 1 /BitsPerComponent 8 >>';
/** /DecodeParms values that reach the predictor settings in object 6 through references. Object 9 doesn't exist, and 4 is the stream itself. */
const INDIRECT_PREDICTOR_PARAMS = {
    'predictor-array-ref': '[6 0 R]',
    'predictor-dangling-ref': '9 0 R',
    'predictor-ref': '6 0 R',
    'predictor-stream-ref': '4 0 R',
};

export const encryptedPdf = () => {
    const objects = [...baseObjects(), [6, '<< /Filter /Standard /V 1 /R 2 /Length 40 /O <0000000000000000000000000000000000000000000000000000000000000000> /U <0000000000000000000000000000000000000000000000000000000000000000> /P -4 >>']];

    return classicPdf(objects, { trailer: '/Encrypt 6 0 R /ID [<00112233445566778899AABBCCDDEEFF> <00112233445566778899AABBCCDDEEFF>]' });
};

export const oversizedDecodedPdf = () => {
    const data = deflateSync(Buffer.alloc(33 * 1024 * 1024, 32));
    const objects = baseObjects();

    objects[3][1] = Buffer.concat([ascii(`<< /Length ${data.length} /Filter /FlateDecode >>\nstream\n`), data, ascii('\nendstream')]);

    return classicPdf(objects);
};

const binaryStream = (bytes, dict) => {
    const encoded = deflateSync(bytes);

    return Buffer.concat([ascii(`<< /Length ${encoded.length} /Filter /FlateDecode ${dict} >>\nstream\n`), encoded, ascii('\nendstream')]);
};

/**
 * Synthetic binary payloads: extraction tests do not install or render this font.
 * `name` is the attachment's stored /UF name, written as a literal string without escapes.
 */
export const embeddedFilesPdf = ({ name = 'report.txt' } = {}) => {
    const attachment = Buffer.from(Array.from({ length: 300000 }, (_, i) => { return i % 256; }));
    const font = Buffer.from([0, 1, 0, 0, 255, 128, 0, 17]);

    return {
        ...classicPdf([
            [1, '<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles 5 0 R >> >>'],
            [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
            [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 8 0 R >> >> >>'],
            [5, '<< /Names [(report.txt) 6 0 R] >>'],
            [6, `<< /Type /Filespec /F (fallback.txt) /UF (${name}) /EF << /F 7 0 R /UF 7 0 R >> >>`],
            [7, binaryStream(attachment, '/Type /EmbeddedFile')],
            [8, '<< /Type /Font /Subtype /Type0 /BaseFont /ABCDEF+Example /Encoding /Identity-H /DescendantFonts [9 0 R] >>'],
            [9, '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /ABCDEF+Example /FontDescriptor 10 0 R >>'],
            [10, '<< /Type /FontDescriptor /FontName /ABCDEF+Example /FontFile2 11 0 R >>'],
            [11, binaryStream(font, '')],
        ]), attachment, font,
    };
};

export const imageExportPdf = ({ data, filter = 'FlateDecode', width = 400, height = 300, extra = '', more = [] } = {}) => {
    const pixels = data ?? Buffer.from(Array.from({ length: width * height * 3 }, (_, i) => { return [32, 117, 214][i % 3]; }));
    const encoded = filter === 'FlateDecode' ? deflateSync(pixels) : pixels;
    const objects = baseObjects();

    objects[2][1] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> /XObject << /Im1 6 0 R >> >> /Contents 4 0 R >>';
    objects.push([6, Buffer.concat([ascii(`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${encoded.length} /Filter /${filter} ${extra} >>\nstream\n`), encoded, ascii('\nendstream')])], ...more);

    return { ...classicPdf(objects), pixels };
};

/** An RGB image whose rows carry PNG Up filter bytes, with its /DecodeParms in object 7. */
export const indirectPredictorImagePdf = ({ width, height }) => {
    const pixels = Buffer.from(Array.from({ length: width * height * 3 }, (_, i) => { return (i * 37) & 255; }));
    const fixture = imageExportPdf({
        data: pngUpRows(pixels, width * 3),
        extra: '/DecodeParms 7 0 R',
        height,
        more: [[7, `<< /Predictor 15 /Colors 3 /BitsPerComponent 8 /Columns ${width} >>`]],
        width,
    });

    return { ...fixture, pixels };
};

const pngUpRows = (pixels, rowLength) => {
    const rows = [];

    for (let start = 0; start < pixels.length; start += rowLength) {
        const row = pixels.subarray(start, start + rowLength);
        const above = start ? pixels.subarray(start - rowLength, start) : Buffer.alloc(rowLength);

        rows.push(Buffer.from([2]), Buffer.from(row.map((value, i) => { return (value - above[i]) & 255; })));
    }

    return Buffer.concat(rows);
};

/** Split-word source mapping, with optional compression or an encoding that gives the H two names, so its bytes can't be mapped. */
export const pageTextSearchPdf = (compressed = false, customEncoding = false) => {
    const objects = baseObjects();

    objects[3][1] = stream('BT /F1 24 Tf 72 700 Td [(Hel) -20 (lo)] TJ ( world) Tj ET', '', compressed);
    if (customEncoding) {
        objects[4][1] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding << /BaseEncoding /WinAnsiEncoding /Differences [72 /A 72 /H] >> >>';
    }

    return classicPdf(objects);
};

const ascii = value => { return Buffer.from(value, 'latin1'); };

const stream = (text, dict = '', encode = false) => {
    // pako, not node:zlib: Node's zlib output varies with its build, and the starter samples are committed byte for byte.
    const data = encode ? Buffer.from(deflate(ascii(text))) : ascii(text);

    return Buffer.concat([ascii(`<< /Length ${data.length} ${encode ? '/Filter /FlateDecode ' : ''}${dict} >>\nstream\n`), data, ascii('\nendstream')]);
};

const baseObjects = () => { return [
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 /Resources << /Font << /F1 5 0 R >> >> >>'],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>'],
    [4, stream('BT\n/F1 24 Tf\n72 700 Td\n(Hello, PDF internals.) Tj\nET\n')],
    [5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],
]; };

export const minimalPdf = (options) => { return classicPdf(baseObjects(), options); };

/** Names that plain JavaScript objects inherit, used as content-stream operators, dictionary keys, a resource name and a filter name. */
export const INHERITED_NAMES = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf'];

export const inheritedNamesPdf = () => {
    const objects = baseObjects();
    const keys = INHERITED_NAMES.map((name) => { return `/${name} (${name} value)`; }).join(' ');

    objects[1][1] = '<< /Type /Pages /Kids [3 0 R] /Count 1 /Resources << /Font << /__proto__ 5 0 R /constructor 5 0 R >> >> >>';
    const others = keys.replace('/__proto__ (__proto__ value) ', '');

    objects[2][1] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /__proto__ << ${keys} >> ${others} >>`;
    objects[3][1] = stream(`q\n${INHERITED_NAMES.join('\n')}\nQ\nBT\n/__proto__ 24 Tf\n72 700 Td\n(Inherited names) Tj\nET\n`);
    objects.push([6, stream('opaque', `/Filter /constructor /Type /__proto__ /Subtype /toString ${keys}`)]);
    objects[0][1] = '<< /Type /Catalog /Pages 2 0 R /Names << /__proto__ 6 0 R >> /valueOf 6 0 R >>';

    return classicPdf(objects);
};

/** A content stream that decodes to a digit run ending in a letter, filling the 256 KiB the Decoded tab shows. */
export const LONG_NUMBER_DIGITS = 256 * 1024 - 6;

export const longNumberPdf = () => {
    const objects = baseObjects();

    objects[3][1] = stream(`q\n${'1'.repeat(LONG_NUMBER_DIGITS)}a\nQ\n`, '', true);

    return classicPdf(objects);
};

/** Indirect arrays chained at the start of the page's `/Contents`, and how many times each references the next. */
const NESTED_CONTENTS_DEPTH = 8;
const NESTED_CONTENTS_FAN_OUT = 16;

/**
 * A page whose `/Contents` starts with a chain of indirect arrays that each reference the next many times, then lists its
 * content stream. The last array is empty, so the chain draws nothing.
 */
export const nestedContentsPdf = () => {
    const objects = baseObjects();
    const first = 6;
    const last = first + NESTED_CONTENTS_DEPTH - 1;

    objects[2][1] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents [${first} 0 R 4 0 R] >>`;

    for (let id = first; id < last; id++) {
        objects.push([id, `[${` ${id + 1} 0 R`.repeat(NESTED_CONTENTS_FAN_OUT)} ]`]);
    }

    objects.push([last, '[]']);

    return classicPdf(objects);
};

/** A ToUnicode stream that decodes to digits only, at the 256 KiB a stream read for page text holds before it is cut short. */
export const DIGIT_TO_UNICODE_BYTES = 256 * 1024;

/**
 * A page that draws its text in Helvetica and also lists `fonts` other fonts that share one digit-only ToUnicode stream,
 * so page-text search reads that stream for every one of them.
 */
export const digitToUnicodePdf = (fonts = 3) => {
    const objects = baseObjects();
    const shared = 6;
    const ids = Array.from({ length: fonts }, (_, index) => { return shared + 1 + index; });
    const names = ids.map((id, index) => { return `/F${index + 2} ${id} 0 R`; }).join(' ');

    objects[1][1] = `<< /Type /Pages /Kids [3 0 R] /Count 1 /Resources << /Font << /F1 5 0 R ${names} >> >> >>`;
    objects.push([shared, stream('1'.repeat(DIGIT_TO_UNICODE_BYTES), '', true)]);
    for (const id of ids) {
        objects.push([id, `<< /Type /Font /Subtype /Type0 /BaseFont /Helvetica /ToUnicode ${shared} 0 R >>`]);
    }

    return classicPdf(objects);
};

/**
 * One page per `[width, height]` MediaBox, in points, each with a line of text at its lower left. At the preview's 1000-pixel
 * width, a `[10, 6000]` strip page would need a 1000 × 600,000-pixel bitmap.
 */
export const pageSizesPdf = (sizes) => {
    const fontId = 3 + sizes.length * 2;
    const kids = sizes.map((_, index) => { return `${3 + index * 2} 0 R`; }).join(' ');
    const objects = [
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, `<< /Type /Pages /Kids [${kids}] /Count ${sizes.length} /Resources << /Font << /F1 ${fontId} 0 R >> >> >>`],
    ];

    sizes.forEach(([width, height], index) => {
        const id = 3 + index * 2;

        objects.push([id, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Contents ${id + 1} 0 R >>`]);
        objects.push([id + 1, stream(`BT\n/F1 8 Tf\n2 4 Td\n(Page ${index + 1}) Tj\nET\n`)]);
    });

    objects.push([fontId, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']);

    return classicPdf(objects);
};

/**
 * `pages` pages listed straight under the root `/Pages`, whose `/Parent` entries lead up a chain of `depth` `/Pages`
 * nodes before reaching the root. Only the root lists `/Resources`, so every page inherits them from the far end.
 */
export const longParentChainPdf = (pages = 6000, depth = 6000) => {
    const root = 2;
    const chainStart = 3;
    const font = chainStart + depth;
    const contents = font + 1;
    const firstPage = contents + 1;
    const kids = Array.from({ length: pages }, (_, index) => { return `${firstPage + index} 0 R`; }).join(' ');
    const objects = [
        [1, `<< /Type /Catalog /Pages ${root} 0 R >>`],
        [root, `<< /Type /Pages /Kids [${kids}] /Count ${pages} /Resources << /Font << /F1 ${font} 0 R >> >> >>`],
    ];

    for (let id = chainStart; id < font; id++) {
        objects.push([id, `<< /Type /Pages /Parent ${id === chainStart ? root : id - 1} 0 R >>`]);
    }

    objects.push([font, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']);
    objects.push([contents, stream('BT\n/F1 24 Tf\n72 700 Td\n(Chained) Tj\nET\n', '', true)]);
    for (let page = 0; page < pages; page++) {
        objects.push([firstPage + page, `<< /Type /Page /Parent ${font - 1} 0 R /MediaBox [0 0 612 792] /Contents ${contents} 0 R >>`]);
    }

    return classicPdf(objects);
};

/**
 * Two pages with text, under a root `/Pages` whose `/Count` says three, so PDFium loads pages 1 and 2 but not page 3. With
 * `loop`, a `/Pages` node listed before the pages leads back to the root, so PDFium loads no page at all.
 */
export const unloadablePagePdf = (loop = false) => {
    const kids = loop ? '6 0 R 3 0 R 4 0 R' : '3 0 R 4 0 R';
    const objects = [
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, `<< /Type /Pages /Kids [${kids}] /Count ${loop ? 2 : 3} /Resources << /Font << /F1 5 0 R >> >> >>`],
        [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 7 0 R >>'],
        [4, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 7 0 R >>'],
        [5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],
        [7, stream('BT\n/F1 24 Tf\n72 700 Td\n(Hello, PDF internals.) Tj\nET\n')],
    ];

    if (loop) {
        objects.push([6, '<< /Type /Pages /Parent 2 0 R /Kids [2 0 R] /Count 1 >>']);
    }

    return classicPdf(objects);
};

/** Three pages, the second written as a stream. PDFium loads it but gives it no object number, so EmbedPDF opens no page. */
export const streamPagePdf = () => {
    return classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, '<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>'],
        [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'],
        [4, stream('', '/Type /Page /Parent 2 0 R /MediaBox [0 0 612 792]')],
        [5, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'],
    ]);
};

/**
 * A page tree whose root `/Pages` has one `/Pages` kid, which has one, and so on, `depth` `/Pages` nodes in all, with a
 * page under the deepest. Each level in `pagesAt` also gets a page of its own, listed before the next node, and the root
 * lists `after` more pages after the chain. A `/Pages` node at `level` has `level` nodes above it (the root is level 0).
 */
export const deepKidsPdf = (depth, pagesAt = [], after = 0) => {
    const node = (level) => { return 2 + level; };

    const shallow = new Map(pagesAt.map((level, index) => { return [level, node(depth) + index]; }));
    const lastPage = node(depth) + pagesAt.length;
    const trailing = Array.from({ length: after }, (_, index) => { return `${lastPage + 1 + index} 0 R`; });

    const pagesFrom = (level) => { return 1 + pagesAt.filter((at) => { return at >= level; }).length + (level ? 0 : after); };

    const next = (level) => { return level + 1 < depth ? node(level + 1) : lastPage; };

    const objects = [[1, `<< /Type /Catalog /Pages ${node(0)} 0 R >>`]];

    for (let level = 0; level < depth; level++) {
        const own = shallow.has(level) ? [`${shallow.get(level)} 0 R`] : [];
        const kids = [...own, `${next(level)} 0 R`, ...(level ? [] : trailing)];
        const parent = level ? ` /Parent ${node(level - 1)} 0 R` : '';

        objects.push([node(level), `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pagesFrom(level)}${parent} >>`]);
    }

    for (const [level, id] of shallow) {
        objects.push([id, `<< /Type /Page /Parent ${node(level)} 0 R /MediaBox [0 0 612 792] >>`]);
    }

    objects.push([lastPage, `<< /Type /Page /Parent ${node(depth - 1)} 0 R /MediaBox [0 0 612 792] >>`]);

    for (let index = 0; index < after; index++) {
        objects.push([lastPage + 1 + index, `<< /Type /Page /Parent ${node(0)} 0 R /MediaBox [0 0 612 792] >>`]);
    }

    return classicPdf(objects);
};

/** An array of `items` numbers that ends in `>>` in place of `]`, so it doesn't parse. */
const brokenArray = (items) => { return `[${'0 '.repeat(items)}>>`; };

/** One page, and `streams` small streams from object 10 on, whose /Length is `target` with the generation `generation` gives. */
const lengthReferenceObjects = ({ generation, streams, target }) => { return [
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'],
    ...Array.from({ length: streams }, (_, index) => {
        return [10 + index, `<< /Length ${target(index)} ${generation(index)} R >>\nstream\nabc\nendstream`];
    }),
]; };

/**
 * Many streams whose /Length names object 4, which is an array of `items` numbers that doesn't parse, or `value` when given.
 * `generation` gives the reference's generation for each stream. With `mismatched`, each stream's header has generation 1
 * and its xref entry 0, so the inspector parses it again for its range.
 */
export const sharedLengthPdf = ({ streams, items = 1000, value = brokenArray(items), generation = () => { return 0; }, mismatched = false }) => {
    const objects = lengthReferenceObjects({ generation, streams, target: () => { return 4; } });

    objects.splice(3, 0, [4, value]);
    const fixture = classicPdf(objects);

    if (mismatched) {
        for (const [id, offset] of fixture.offsets) {
            if (id >= 10) { fixture.bytes[offset + `${id} `.length] = 0x31; }
        }
    }

    return fixture;
};

/** An object stream's body, holding each `[number, value]` of `values` in order. `dict` adds to its dictionary. */
const objectStreamBody = (values, dict = '') => {
    let index = '';
    let body = '';

    for (const [id, value] of values) {
        index += `${id} ${body.length} `;
        body += `${value}\n`;
    }

    return stream(index + body, `/Type /ObjStm /N ${values.length} /First ${index.length}${dict}`);
};

/**
 * A file that ends in a cross-reference stream, numbered after its last object. `containers` gives the numbers packed in each
 * object stream, in order, by the object stream's own number. `trailer` adds trailer entries.
 */
export const xrefStreamPdf = (objects, containers, trailer = '') => {
    const parts = [ascii('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n')];
    let length = parts[0].length;
    const offsets = new Map();
    const rows = new Map();

    for (const [id, value] of objects) {
        const object = Buffer.concat([ascii(`${id} 0 obj\n`), typeof value === 'string' ? ascii(value) : value, ascii('\nendobj\n')]);

        offsets.set(id, length);
        parts.push(object);
        length += object.length;
    }

    for (const [container, numbers] of containers) {
        numbers.forEach((id, index) => { rows.set(id, [2, container, index]); });
    }

    const xref = Math.max(...offsets.keys(), ...rows.keys()) + 1;

    offsets.set(xref, length);
    for (const [id, offset] of offsets) { rows.set(id, [1, offset, 0]); }

    const table = Buffer.alloc((xref + 1) * 7);

    for (const [id, [type, field, index]] of rows) {
        table[id * 7] = type;
        table.writeUInt32BE(field, id * 7 + 1);
        table.writeUInt16BE(index, id * 7 + 5);
    }

    const result = Buffer.concat([
        ...parts,
        ascii(`${xref} 0 obj\n<< /Type /XRef /Size ${xref + 1} /Root 1 0 R ${trailer} /W [1 4 2] /Length ${table.length} >>\nstream\n`),
        table,
        ascii(`\nendstream\nendobj\nstartxref\n${offsets.get(xref)}\n%%EOF\n`),
    ]);

    return { bytes: new Uint8Array(result), offsets };
};

/**
 * Many streams whose /Length is packed in object stream 5. They all name object 4, which is an array of `items` numbers that
 * doesn't parse. With `brokenContainer`, they name object 4 and 6 to 9 in turn, and the dictionary of object stream 5 has the
 * broken array instead, so the stream itself doesn't parse.
 */
export const packedLengthPdf = ({ streams, items = 1000, generation = () => { return 0; }, brokenContainer = false }) => {
    const numbers = [4, 6, 7, 8, 9];
    const objects = lengthReferenceObjects({ generation, streams, target: (index) => { return brokenContainer ? numbers[index % numbers.length] : 4; } });
    const values = numbers.map((id) => { return [id, id === 4 && !brokenContainer ? brokenArray(items) : '3']; });

    objects.splice(3, 0, [5, objectStreamBody(values, brokenContainer ? ` /X ${brokenArray(items)}` : '')]);

    return xrefStreamPdf(objects, new Map([[5, numbers]]));
};

/**
 * Eight streams from object 10 on, each with a /Length of its own in objects 20 to 27: two in object stream 4, two in object
 * stream 5, and four next to each other in the file. Each stream's data has "endstream" in it, so only its own /Length gives
 * all of it. `data` has what each stream holds, by object id.
 */
export const separateLengthsPdf = () => {
    const streams = Array.from({ length: 8 }, (_, index) => { return { id: 10 + index, length: 20 + index, text: `endstream ${'x'.repeat(10 * (index + 1))}` }; });
    const lengths = streams.map(({ length, text }) => { return [length, String(text.length)]; });

    const bytes = xrefStreamPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
        [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'],
        [4, objectStreamBody(lengths.slice(0, 2))],
        [5, objectStreamBody(lengths.slice(2, 4))],
        ...streams.map(({ id, length, text }) => { return [id, `<< /Length ${length} 0 R >>\nstream\n${text}\nendstream`]; }),
        ...lengths.slice(4),
    ], new Map([[4, [20, 21]], [5, [22, 23]]])).bytes;

    return { bytes, data: new Map(streams.map(({ id, text }) => { return [`${id} 0`, text]; })) };
};

/** `count` references to object 4, each with the next generation, from 1. */
const generationReferences = (count) => { return Array.from({ length: count }, (_, index) => { return `4 ${index + 1} R`; }).join(' '); };

/**
 * A page tree whose root lists object 4 `entries` times, each time with another generation, and then page 3. Object 4 is a
 * `/Pages` node that lists itself in the same way, or `kid` when given. With `packed`, it's in an object stream.
 */
export const kidGenerationsPdf = ({ entries, kid, packed = false }) => {
    const references = generationReferences(entries);
    const value = kid ?? `<< /Type /Pages /Parent 2 0 R /Count 0 /Kids [${references}] >>`;
    const objects = [
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, `<< /Type /Pages /Kids [${references} 3 0 R] /Count 1 >>`],
        [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'],
    ];

    return packed
        ? xrefStreamPdf([...objects, [5, objectStreamBody([[4, value]])]], [[5, [4]]])
        : classicPdf([...objects, [4, value]]);
};

/**
 * Pages 3 and 4, where the page tree lists page 3 as `3 <reference> R`, its header gives generation `header` and its xref entry
 * `entry`. Generations are single digits. `body` replaces page 3's dictionary, and `trailer` adds to the trailer.
 */
export const pageGenerationPdf = ({ reference, header = 0, entry = 0, body = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>', trailer }) => {
    const fixture = classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, `<< /Type /Pages /Kids [3 ${reference} R 4 0 R] /Count 2 >>`],
        [3, body],
        [4, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'],
    ], { trailer });
    const row = fixture.xref + 'xref\n0 5\n'.length + 3 * 20;

    fixture.bytes[fixture.offsets.get(3) + '3 '.length] = 0x30 + header;
    fixture.bytes[row + '0000000000 0000'.length] = 0x30 + entry;

    return fixture;
};

/**
 * Pages 3, 4 and 5, which are 300, 400 and 500 points high and each name their object number, listed by the root as `kids`. PDFium
 * reads `count` pages, or counts them itself when it is left out. `nodes` adds more `/Pages` nodes, from object 6 on.
 */
export const repeatedPagesPdf = ({ kids, count, nodes = [] }) => {
    const text = (id) => { return `BT /F1 24 Tf 30 150 Td (Object ${id}) Tj ET`; };

    return classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, `<< /Type /Pages /Kids ${kids}${count === undefined ? '' : ` /Count ${count}`} >>`],
        ...[3, 4, 5].map((id) => { return [id, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 ${id}00] /Contents 1${id} 0 R /Resources << /Font << /F1 12 0 R >> >> >>`]; }),
        ...nodes,
        [12, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],
        ...[3, 4, 5].map((id) => { return [10 + id, stream(text(id))]; }),
    ]);
};

/**
 * A page, then `nodes` `/Pages` nodes that share one `/Kids` array, which lists all of them. With every `/Count` 0, PDFium counts the
 * pages itself, and each node takes it about ten times longer: it opens 10 in about half a second and doesn't finish 20. Never open 20
 * in Node, where PDFium runs in the calling thread and no timer can stop it.
 */
export const sharedKidsPdf = (nodes) => {
    const numbers = Array.from({ length: nodes }, (_, index) => { return 10 + index; });
    const kids = numbers.map((number) => { return `${number} 0 R`; }).join(' ');

    return classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, '<< /Type /Pages /Kids [3 0 R 10 0 R] /Count 0 >>'],
        [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] >>'],
        [4, `[${kids}]`],
        ...numbers.map((number) => { return [number, '<< /Type /Pages /Parent 2 0 R /Kids 4 0 R /Count 0 >>']; }),
    ]);
};

/** `nodes` `/Pages` nodes that share one `/Kids` array, object 4, each naming it with another generation. It lists page 3 `nodes` times. */
export const sharedKidsGenerationsPdf = (nodes) => {
    const ids = Array.from({ length: nodes }, (_, index) => { return 10 + index; });

    return classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, `<< /Type /Pages /Kids [${ids.map((id) => { return `${id} 0 R`; }).join(' ')}] /Count ${nodes * nodes} >>`],
        [3, '<< /Type /Page /Parent 10 0 R /MediaBox [0 0 612 792] >>'],
        [4, `[${'3 0 R '.repeat(nodes)}]`],
        ...ids.map((id, index) => { return [id, `<< /Type /Pages /Parent 2 0 R /Count ${nodes} /Kids 4 ${index + 1} R >>`]; }),
    ]);
};

/**
 * A one-page file where `count` object numbers from 10 have the offset of object 10, by default an array of references to all
 * of them. `value` replaces the array, `extra` adds objects numbered after the shared ones and `catalogue` adds catalogue entries.
 */
export const sharedOffsetPdf = (count, { catalogue = '', extra = [], trailer = '', value } = {}) => {
    const numbers = Array.from({ length: count }, (_, i) => { return 10 + i; });
    const content = value ?? `[${numbers.map((number) => { return `${number} 0 R`; }).join(' ')}]`;
    const sameOffset = new Map(numbers.slice(1).map((number) => { return [number, 10]; }));
    const { bytes, offsets } = classicPdf([[1, `<< /Type /Catalog /Pages 2 0 R ${catalogue} >>`], ...baseObjects().slice(1), [10, content], ...extra], { sameOffset, trailer });

    return { bytes, offset: offsets.get(10) };
};

/** A one-page file with the given objects, where the object numbers in `sameOffset` have the offsets of the objects it maps them to. */
export const sameOffsetPdf = ({ catalogue = '', objects, pages = '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', sameOffset, trailer }) => {
    return classicPdf([
        [1, `<< /Type /Catalog /Pages 2 0 R ${catalogue} >>`],
        [2, pages],
        [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'],
        ...objects,
    ], { sameOffset: new Map(sameOffset), trailer });
};

/** A `sharedOffsetPdf` where each of the `count` object numbers has its own offset in one run of whitespace before object 10. */
export const spacedOffsetsPdf = (count, { spaces = count, ...options } = {}) => {
    const { bytes, offset } = sharedOffsetPdf(count, options);
    const text = Buffer.from(bytes).toString('latin1');
    const xref = text.lastIndexOf('xref\n0 ');
    const entry = `${String(offset).padStart(10, '0')} 00000 n`;
    let next = offset;
    const table = text.slice(xref).replaceAll(entry, () => { return `${String(next++).padStart(10, '0')} 00000 n`; });

    return { bytes: new Uint8Array(ascii(`${text.slice(0, offset)}${' '.repeat(spaces)}${text.slice(offset, xref)}${table.replace(/startxref\n\d+/, `startxref\n${xref + spaces}`)}`)) };
};

/** Replaces the xref table of a `classicPdf` file with an xref stream. `rowOf` gives the type and two fields of each number from 10. */
const withXrefStream = ({ bytes, offsets, xref }, count, rowOf) => {
    const rows = Buffer.concat(Array.from({ length: 10 + count }, (_, id) => {
        const row = Buffer.alloc(7);
        const [type, second, third] = id >= 10 ? rowOf(id - 10) : offsets.has(id) ? [1, offsets.get(id), 0] : [0, 0, 0];

        row.writeUInt8(type, 0);
        row.writeUInt32BE(second, 1);
        row.writeUInt16BE(third, 5);

        return row;
    }));
    const section = Buffer.concat([ascii('7 0 obj\n'), stream(rows, `/Type /XRef /W [1 4 2] /Size ${10 + count} /Root 1 0 R`), ascii(`\nendobj\nstartxref\n${xref}\n%%EOF\n`)]);

    return { bytes: new Uint8Array(Buffer.concat([Buffer.from(bytes.subarray(0, xref)), section])) };
};

/** A one-page file whose object stream gives `count` object numbers from 10 the offset of one `value`, by default an array of references to all of them. */
export const sharedPackedOffsetPdf = (count, value) => {
    const numbers = Array.from({ length: count }, (_, i) => { return 10 + i; });
    const index = numbers.map((number) => { return `${number} 0 `; }).join('');
    const packed = stream(`${index}${value ?? `[${numbers.map((number) => { return `${number} 0 R`; }).join(' ')}]`}`, `/Type /ObjStm /N ${count} /First ${index.length}`);

    return withXrefStream(classicPdf([...baseObjects(), [6, packed]]), count, (i) => { return [2, 6, i]; });
};

/**
 * A one-page file where `count` object numbers from 10 share the offset of one object stream. It packs as many objects, and the
 * cross-references give each through another of those numbers.
 */
export const sharedContainerPdf = (count) => {
    const index = Array.from({ length: count }, (_, i) => { return `${10 + count + i} ${2 * i} `; }).join('');
    const packed = stream(`${index}${'1 '.repeat(count)}`, `/Type /ObjStm /N ${count} /First ${index.length}`);
    const file = classicPdf([...baseObjects(), [10, packed]]);

    return withXrefStream(file, 2 * count, (i) => { return i < count ? [1, file.offsets.get(10), 0] : [2, 10 + i - count, i - count]; });
};

/** A file with an incremental update that adds or replaces `objects`. */
export const updatedPdf = (bytes, objects) => {
    const base = Buffer.from(bytes);
    const previous = base.toString('latin1').match(/startxref\n(\d+)\n%%EOF\s*$/)[1];
    let result = base;
    let table = 'xref\n';

    for (const [id, value] of objects) {
        table += `${id} 1\n${String(result.length).padStart(10, '0')} 00000 n \n`;
        result = Buffer.concat([result, ascii(`${id} 0 obj\n${value}\nendobj\n`)]);
    }

    return new Uint8Array(Buffer.concat([result, ascii(`${table}trailer\n<< /Size 20 /Root 1 0 R /Prev ${previous} >>\nstartxref\n${result.length}\n%%EOF\n`)]));
};

const UNSIGNED_RANGE = '/ByteRange [0 0000000000 0000000000 0000000000]';

/** A signature dictionary that `signedPdf` fills in. The value is made up, so no reader takes it for a real signature. */
export const signatureObject = (entries = '/Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached', value = '3082AB') => {
    return `<< ${entries} ${UNSIGNED_RANGE} /Contents <${value.padEnd(64, '0')}> >>`;
};

/** An incremental update with a signature from `signatureObject` in it, whose /ByteRange covers the file up to the end of the update. */
export const signedPdf = (bytes, objects) => {
    const text = Buffer.from(updatedPdf(bytes, objects)).toString('latin1');
    const at = text.lastIndexOf(UNSIGNED_RANGE);
    const start = text.indexOf('<', at);
    const end = text.indexOf('>', at) + 1;
    const range = [start, end, text.length - end].map((number) => {
        return String(number).padStart(10, '0');
    });

    return new Uint8Array(ascii(text.slice(0, at) + `/ByteRange [0 ${range.join(' ')}]` + text.slice(at + UNSIGNED_RANGE.length)));
};

/** One page with a form that has a text field (4) and two signature fields without a value (5 and 6). */
export const signatureFormPdf = (catalog = '') => {
    return classicPdf([
        [1, `<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R 5 0 R 6 0 R] /SigFlags 3 >> ${catalog} >>`],
        [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
        [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [4 0 R 5 0 R] >>'],
        [4, '<< /Type /Annot /Subtype /Widget /FT /Tx /T (name) /Rect [72 700 300 720] >>'],
        [5, '<< /Type /Annot /Subtype /Widget /FT /Sig /T (first) /Rect [72 600 300 650] >>'],
        [6, '<< /FT /Sig /T (second) >>'],
    ]).bytes;
};

/** The form with its first signature field signed by object 10. */
export const signedOncePdf = () => {
    return signedPdf(signatureFormPdf(), [[5, '<< /Type /Annot /Subtype /Widget /FT /Sig /T (first) /Rect [72 600 300 650] /V 10 0 R >>'], [10, signatureObject()]]);
};
