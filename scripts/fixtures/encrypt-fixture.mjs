/**
 * Standard security handler encryption for test fixtures: AES-128 (V4, R4, AESV2), RC4-128 (V4, R4, V2) or AES-256 (V5, R6,
 * AESV3) with an empty user password, so readers open the file without asking. For AES-128 and RC4-128, /O, /U and the file
 * key were worked out once with ISO 32000-1 algorithms 2, 3 and 5 for the /ID and /P below and the owner password "owner". For
 * AES-256, they are those of tests/fixtures/encryption/AES-256-empty.pdf, with the file key read from its /UE by ISO 32000-2
 * algorithm 2.A. Readers check them when they open the file.
 */
import { createCipheriv, createHash } from 'node:crypto';

const ID = '0123456789abcdef0123456789abcdef';
const OWNER = '566fa873ee33c797cd3b904fdadf814afa34df9a38f6ed41b984e2c6da2aa6f5';
const USER = '2c1687a9517cff099bec62b8a7eddb7600000000000000000000000000000000';
const KEY = Buffer.from('60488105264d679816f4781ee9874d86', 'hex');

/** The AES-256 file key, which encrypts every object as it is. */
const KEY_256 = Buffer.from('7743809262f00d8d63a3410526cd6f93fa2566b63851e6b1c489913addb97da5', 'hex');

const md5 = (...parts) => { return createHash('md5').update(Buffer.concat(parts)).digest(); };

/** The trailer entries that make a reader decrypt the file. */
const encryptTrailer = (strings, method = 'AESV2') => { return `/Encrypt << /Filter /Standard /V 4 /R 4 /Length 128 /P -4 /O <${OWNER}> /U <${USER}> /CF << /StdCF << /CFM /${method} /AuthEvent /DocOpen /Length 16 >> >> /StmF /StdCF /StrF /${strings} >> /ID [<${ID}> <${ID}>]`; };

export const ENCRYPT_TRAILER = encryptTrailer('StdCF');

/** As above, but strings are stored as they are. */
export const PLAIN_STRINGS_TRAILER = encryptTrailer('Identity');

/** The RC4-128 trailer entries. */
export const ENCRYPT_TRAILER_RC4 = encryptTrailer('StdCF', 'V2');

/** The AES-256 trailer entries. */
export const ENCRYPT_TRAILER_256 = `/Encrypt << /Filter /Standard /V 5 /R 6 /Length 256 /P 4294967276 /O <9cde8ec744ea23514f3d15987a3eea50cfb30ce2abaed9d25c1ff08133d6f2dd0f9bbfc4536c17d8e83aadb3dc6e8eb1> /U <59da84af10c3a285b65b321a5da1a4478365c478c86d2515b840d5ed5767b0c4ca4a453325beee707779d579b04d62d8> /OE <07f0b5ecb83e1c8662d9728d084df7d0212d85d6a7a9536ab058443a76ffdc91> /UE <d80064bf73935ee7fbbb1ec4149aea73680db736a5a4b32fd7a9419a2e82ab8b> /Perms <8c519521b86520af1594140f5b52a99f> /CF << /StdCF << /CFM /AESV3 /AuthEvent /DocOpen /Length 32 >> >> /StmF /StdCF /StrF /StdCF >> /ID [<${ID}> <${ID}>]`;

/** /Perms for unencrypted metadata: the /P above, -20, and an F where a T would say that metadata is encrypted. */
const plainMetadataPerms = () => {
    const cipher = createCipheriv('aes-256-ecb', KEY_256, null).setAutoPadding(false);

    return cipher.update(Buffer.from('ecffffffffffffff4661646200000000', 'hex'), undefined, 'hex');
};

/** As above, but metadata streams are stored as they are. */
export const PLAIN_METADATA_TRAILER_256 = ENCRYPT_TRAILER_256.replace('/Filter /Standard', '/Filter /Standard /EncryptMetadata false').replace(
    /\/Perms <[0-9a-f]+>/,
    `/Perms <${plainMetadataPerms()}>`
);

const objectKey = (number, generation, ending = 'sAlT') => {
    const salt = Buffer.alloc(5);

    salt.writeUIntLE(number, 0, 3);
    salt.writeUInt16LE(generation, 3);

    return md5(KEY, salt, Buffer.from(ending, 'latin1'));
};

/** Written out because OpenSSL 3 leaves RC4 out by default. */
const rc4 = (key, data) => {
    const state = Array.from({ length: 256 }, (_, index) => { return index; });
    const swap = (a, b) => { [state[a], state[b]] = [state[b], state[a]]; };

    for (let i = 0, j = 0; i < 256; i++) {
        j = (j + state[i] + key[i % key.length]) % 256;
        swap(i, j);
    }

    let i = 0;
    let j = 0;

    return Buffer.from(data).map((byte) => {
        i = (i + 1) % 256;
        j = (j + state[i]) % 256;
        swap(i, j);

        return byte ^ state[(state[i] + state[j]) % 256];
    });
};

/**
 * For AES, the IV and ciphertext, then `extra` more bytes, which leave the ciphertext short of a whole block when they don't
 * fill one. A negative `extra` cuts that many bytes off the end instead.
 */
const encrypt = (number, generation, data, { algorithm = 'AES-128' }, extra = 0) => {
    if (algorithm === 'RC4-128') {
        return rc4(objectKey(number, generation, ''), data);
    }

    const iv = md5(Buffer.from(`iv ${number} ${generation}`, 'latin1'));
    const cipher =
        algorithm === 'AES-256' ? createCipheriv('aes-256-cbc', KEY_256, iv) : createCipheriv('aes-128-cbc', objectKey(number, generation), iv);

    const whole = Buffer.concat([iv, cipher.update(data), cipher.final()]);

    return extra < 0 ? whole.subarray(0, extra) : Buffer.concat([whole, Buffer.alloc(extra, 0x5a)]);
};

const unescape = (text) => { return Buffer.from(text.replace(/\\([()\\])/g, '$1'), 'latin1'); };

/** Encrypts each literal string as a hex string. Handles the escapes the fixtures use: \(, \) and \\. */
const encryptStrings = (number, generation, text, options) => {
    return text.replace(/\((?:[^()\\]|\\.)*\)/g, (literal) => {
        return `<${encrypt(number, generation, unescape(literal.slice(1, -1)), options, options.extraStringBytes).toString('hex')}>`;
    });
};

/**
 * An object body with its strings and stream data encrypted for that object, and its stream /Length updated. The /Length
 * must be direct, and strings can't nest parentheses. Hex strings stay as they are. `options.algorithm` is AES-128 unless it
 * says AES-256 or RC4-128, and `options.extraStringBytes` and `options.extraStreamBytes` add that many bytes after each string's
 * or the stream's AES ciphertext, or cut them off its end when negative.
 */
export const encryptBody = (number, generation, body, options = {}) => {
    const text = typeof body === 'string' ? body : body.toString('latin1');
    const start = text.indexOf('stream\n');

    if (start < 0) {
        return encryptStrings(number, generation, text, options);
    }

    const end = text.lastIndexOf('\nendstream');
    const data = encrypt(number, generation, Buffer.from(text.slice(start + 7, end), 'latin1'), options, options.extraStreamBytes);
    const dictionary = encryptStrings(number, generation, text.slice(0, start), options).replace(/\/Length \d+/, `/Length ${data.length}`);

    return Buffer.concat([Buffer.from(`${dictionary}stream\n`, 'latin1'), data, Buffer.from(text.slice(end), 'latin1')]).toString('latin1');
};
