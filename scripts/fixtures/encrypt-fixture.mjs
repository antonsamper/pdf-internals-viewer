/**
 * Standard security handler encryption for test fixtures: AES-128 (V4, R4, AESV2) with an empty user password, so readers
 * open the file without asking. Written from ISO 32000-1 section 7.6 (algorithms 1, 2, 3 and 5).
 */
import { createCipheriv, createHash } from 'node:crypto';

const PAD = Buffer.from('28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A', 'hex');
const ID = Buffer.from('0123456789ABCDEF0123456789ABCDEF', 'hex');
const PERMISSIONS = -4;
const OWNER_PASSWORD = 'owner';

const md5 = (...parts) => { return createHash('md5').update(Buffer.concat(parts)).digest(); };

const rc4 = (key, data) => {
    const s = Array.from({ length: 256 }, (_, i) => { return i; });

    for (let i = 0, j = 0; i < 256; i++) {
        j = (j + s[i] + key[i % key.length]) & 255;
        [s[i], s[j]] = [s[j], s[i]];
    }

    const out = Buffer.alloc(data.length);

    for (let n = 0, i = 0, j = 0; n < data.length; n++) {
        i = (i + 1) & 255;
        j = (j + s[i]) & 255;
        [s[i], s[j]] = [s[j], s[i]];
        out[n] = data[n] ^ s[(s[i] + s[j]) & 255];
    }

    return out;
};

/** RC4 with the key, then 19 more passes with each key byte XORed with the pass number. */
const rc4Passes = (key, data) => {
    let out = rc4(key, data);

    for (let pass = 1; pass <= 19; pass++) {
        out = rc4(Buffer.from(key.map((byte) => { return byte ^ pass; })), out);
    }

    return out;
};

const padded = (password) => { return Buffer.concat([Buffer.from(password, 'latin1'), PAD]).subarray(0, 32); };

const stretched = (hash) => {
    let out = hash;

    for (let i = 0; i < 50; i++) {
        out = md5(out);
    }

    return out;
};

const permissions = () => {
    const bytes = Buffer.alloc(4);

    bytes.writeInt32LE(PERMISSIONS);

    return bytes;
};

const OWNER = rc4Passes(stretched(md5(padded(OWNER_PASSWORD))), padded(''));
const KEY = stretched(md5(padded(''), OWNER, permissions(), ID));
const USER = Buffer.concat([rc4Passes(KEY, md5(PAD, ID)), Buffer.alloc(16)]);

/** The trailer entries that make a reader decrypt the file. */
export const ENCRYPT_TRAILER = `/Encrypt << /Filter /Standard /V 4 /R 4 /Length 128 /P ${PERMISSIONS} /O <${OWNER.toString('hex')}> /U <${USER.toString('hex')}> /CF << /StdCF << /CFM /AESV2 /AuthEvent /DocOpen /Length 16 >> >> /StmF /StdCF /StrF /StdCF >> /ID [<${ID.toString('hex')}> <${ID.toString('hex')}>]`;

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
