/** Mistakes that leave a PDF as text: bytes read as UTF-8, and base64 that was never decoded. Both go by the bytes alone. */

const CHUNK_BYTES = 1024 * 1024;
/** What each byte that isn't valid UTF-8 becomes, in the form a Latin-1 decoder gives its three bytes. */
const REPLACED = '\u00ef\u00bf\u00bd';
/** Streams that don't hold text. A title, metadata or an attached text file can hold the replaced form and be whole. */
const BINARY_STREAM = /\/(?:Flate|LZW|RunLength|CCITTFax|JBIG2|DCT|JPX)Decode\b|\/Length1\b|\/Subtype\s*\/Image\b|\/Type\s*\/XRef\b/;

const BASE64_START_BYTES = 1024;
/** `JVBERi` is `%PDF-` in base64. Some programs also write the quotes of the string, or the address of a download. */
const BASE64_PDF_START = /^\s*b?["']?(?:data:[^,]{0,200};base64,)?\s*JVBERi/;

export const isBase64Pdf = (bytes: Uint8Array) => {
  return BASE64_PDF_START.test(new TextDecoder().decode(bytes.subarray(0, BASE64_START_BYTES)));
};

/** Whether the file is UTF-8 with replaced bytes. Binary data isn't valid UTF-8, so most PDFs are ruled out by the first part. */
const isReplacedText = (bytes: Uint8Array) => {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let replaced = false;

  try {
    for (let at = 0; at < bytes.length; at += CHUNK_BYTES) {
      replaced = decoder.decode(bytes.subarray(at, at + CHUNK_BYTES), { stream: true }).includes('\ufffd') || replaced;
    }
  } catch {
    return false;
  }

  return replaced;
};

/** The offset of the first replaced byte in binary data. */
const replacedAt = (text: string) => {
  let from = 0;

  while (from < text.length) {
    const found = text.indexOf('endstream', from);
    const end = found === -1 ? text.length : found;
    const part = text.slice(from, end);
    const start = part.search(/\bstream[ \t]*[\r\n]/);
    const at = start === -1 ? -1 : part.indexOf(REPLACED, start);

    if (at !== -1 && BINARY_STREAM.test(part.slice(part.lastIndexOf('obj', start), start))) {
      return from + at;
    }

    from = end + 'endstream'.length;
  }

  return undefined;
};

/** The document warning for a PDF that was read and written as UTF-8 text, or undefined for any other file. */
export const savedAsText = (bytes: Uint8Array) => {
  const offset = isReplacedText(bytes) ? replacedAt(new TextDecoder('latin1').decode(bytes)) : undefined;

  return offset === undefined
    ? undefined
    : `Saved as text: the whole file is valid UTF-8, and its binary data has EF BF BD, which stands for a byte that isn't. The first is at offset ${offset}.`;
};
