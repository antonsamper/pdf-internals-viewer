/**
 * Standard security handler encryption for test fixtures: AES-128 (V4, R4, AESV2) with an empty user password, so readers
 * open the file without asking. /O, /U and the file key were worked out once with ISO 32000-1 algorithms 2, 3 and 5 for the
 * /ID and /P below and the owner password "owner"; readers check them when they open the file.
 */
import { createCipheriv, createHash } from 'node:crypto';

const ID = '0123456789abcdef0123456789abcdef';
const OWNER = '566fa873ee33c797cd3b904fdadf814afa34df9a38f6ed41b984e2c6da2aa6f5';
const USER = '2c1687a9517cff099bec62b8a7eddb7600000000000000000000000000000000';
const KEY = Buffer.from('60488105264d679816f4781ee9874d86', 'hex');

const md5 = (...parts) => { return createHash('md5').update(Buffer.concat(parts)).digest(); };

/** The trailer entries that make a reader decrypt the file. */
const encryptTrailer = (strings) => { return `/Encrypt << /Filter /Standard /V 4 /R 4 /Length 128 /P -4 /O <${OWNER}> /U <${USER}> /CF << /StdCF << /CFM /AESV2 /AuthEvent /DocOpen /Length 16 >> >> /StmF /StdCF /StrF /${strings} >> /ID [<${ID}> <${ID}>]`; };

export const ENCRYPT_TRAILER = encryptTrailer('StdCF');

/** As above, but strings are stored as they are. */
export const PLAIN_STRINGS_TRAILER = encryptTrailer('Identity');

const aes = (number, generation, data) => {
    const salt = Buffer.alloc(5);

    salt.writeUIntLE(number, 0, 3);
    salt.writeUInt16LE(generation, 3);

    const key = md5(KEY, salt, Buffer.from('sAlT', 'latin1'));
    const iv = md5(Buffer.from(`iv ${number} ${generation}`, 'latin1'));
    const cipher = createCipheriv('aes-128-cbc', key, iv);

    return Buffer.concat([iv, cipher.update(data), cipher.final()]);
};

const unescape = (text) => { return Buffer.from(text.replace(/\\([()\\])/g, '$1'), 'latin1'); };

/** Encrypts each literal string as a hex string. Handles the escapes the fixtures use: \(, \) and \\. */
const encryptStrings = (number, generation, text) => {
    return text.replace(/\((?:[^()\\]|\\.)*\)/g, (literal) => {
        return `<${aes(number, generation, unescape(literal.slice(1, -1))).toString('hex')}>`;
    });
};

/**
 * An object body with its strings and stream data encrypted for that object, and its stream /Length updated. The /Length
 * must be direct, and strings can't nest parentheses.
 */
export const encryptBody = (number, generation, body) => {
    const text = typeof body === 'string' ? body : body.toString('latin1');
    const start = text.indexOf('stream\n');

    if (start < 0) {
        return encryptStrings(number, generation, text);
    }

    const end = text.lastIndexOf('\nendstream');
    const data = aes(number, generation, Buffer.from(text.slice(start + 7, end), 'latin1'));
    const dictionary = encryptStrings(number, generation, text.slice(0, start)).replace(/\/Length \d+/, `/Length ${data.length}`);

    return Buffer.concat([Buffer.from(`${dictionary}stream\n`, 'latin1'), data, Buffer.from(text.slice(end), 'latin1')]).toString('latin1');
};
