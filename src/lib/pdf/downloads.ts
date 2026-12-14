import type { PdfObjectRecord, PdfValue } from './types';

import { NESTING_LIMIT_TEXT } from './limits';
import { property } from './navigation';

/**
 * Values and depth the first attachment scan reads in one object. An object it cuts short is searched again, flat.
 * Both stay below the parser's value and nesting limits, so every object the parser cut is searched again and can be named as a gap.
 */
const SCAN_VALUES = 5000;
const SCAN_DEPTH = 32;

/** Loops, not `/^[.\s]+|[.\s]+$/g`: its trailing half backtracks quadratically when a long run of spaces is followed by another character. */
const trimDotsAndSpaces = (value: string) => {
  const trimmable = (char: string) => {
    return char === '.' || /\s/.test(char);
  };

  let start = 0;
  let end = value.length;

  while (start < end && trimmable(value[start])) {
    start++;
  }

  while (end > start && trimmable(value[end - 1])) {
    end--;
  }

  return value.slice(start, end);
};

/** PDF names are untrusted filenames, never paths. */
export const downloadFilename = (value: string, fallback: string): string => {
  const leaf = value.split(/[\\/]/).pop() ?? '';
  const clean = leaf
    // Strip control characters supplied by the document's filename.
    // oxlint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f<>:"|?*\u202a-\u202e\u2066-\u2069]/g, '_');

  return trimDotsAndSpaces(clean).slice(0, 180) || fallback;
};

/** Embedded files and fonts by the object that holds them and by their stream, and the objects where attachments may be missing. */
export const attachmentScan = (objects: Map<string, PdfObjectRecord>): AttachmentScan => {
  const index = new Map<string, EmbeddedDownload[]>();
  const resolve = (value: PdfValue | undefined): PdfValue | undefined => {
    const seen = new Set<string>();

    while (value?.type === 'reference') {
      if (seen.has(value.ref) || seen.size >= 16) {
        return undefined;
      }

      seen.add(value.ref);
      value = objects.get(value.ref)?.value;
    }

    return value;
  };

  const text = (value: PdfValue | undefined) => {
    const resolved = resolve(value);

    return resolved?.type === 'name' || resolved?.type === 'string' ? resolved.value : undefined;
  };

  const add = (id: string, asset: EmbeddedDownload) => {
    const list = index.get(id) ?? [];

    if (
      !list.some((item) => {
        return item.streamId === asset.streamId && item.filename === asset.filename && item.kind === asset.kind;
      })
    ) {
      list.push(asset);
    }

    index.set(id, list);
  };

  const hasAttachment = (id: string) => {
    return Boolean(
      index.get(id)?.some((item) => {
        return item.kind === 'attachment';
      })
    );
  };

  /**
   * Without an owner, an attachment is listed under its stream only, and only if the stream has none yet.
   * So an object with any number of file specifications adds at most one row per stream it names.
   */
  const addAsset = (ownerId: string | undefined, asset: EmbeddedDownload) => {
    if (ownerId) {
      add(ownerId, asset);
      add(asset.streamId, asset);
    } else if (!hasAttachment(asset.streamId)) {
      add(asset.streamId, asset);
    }
  };

  const addFileSpecification = (ownerId: string | undefined, value: PdfValue) => {
    const ef = resolve(property(value, 'EF'));

    if (ef?.type !== 'dictionary') {
      return;
    }

    const filename = text(property(value, 'UF')) || text(property(value, 'F'));
    // Prefer the Unicode filename's stream; retain alternative embedded streams.
    const entries = [...ef.entries].toSorted((a, b) => {
      return Number(b.key === 'UF') - Number(a.key === 'UF');
    });
    const seen = new Set<string>();

    for (const entry of entries) {
      if (entry.value.type !== 'reference' || seen.has(entry.value.ref)) {
        continue;
      }

      const stream = objects.get(entry.value.ref);

      if (!stream?.stream) {
        continue;
      }

      seen.add(stream.id);
      addAsset(ownerId, {
        filename: downloadFilename(filename ?? '', `attachment-${stream.id.replace(/ /g, '-')}.bin`),
        kind: 'attachment',
        streamId: stream.id,
        subset: false,
      });
    }
  };

  // /EF dictionaries the second scan has read. Many file specifications can share one, and a repeat can't add a row.
  const rescanned = new Set<PdfValue>();
  const rescanFileSpecification = (value: PdfValue) => {
    const ef = resolve(property(value, 'EF'));

    if (ef && !rescanned.has(ef)) {
      rescanned.add(ef);
      addFileSpecification(undefined, value);
    }
  };

  /**
   * Reads every value of an object the first scan cut short, with a stack instead of recursion, so no depth limit applies.
   * Returns whether the parser left part of the object out, where a file specification could still be hidden.
   */
  const rescanAttachments = (value: PdfValue) => {
    const stack = [value];
    let partial = false;

    for (let next = stack.pop(); next; next = stack.pop()) {
      if (next.type === 'raw') {
        partial ||= next.value === NESTING_LIMIT_TEXT;
      } else if (next.type === 'array') {
        partial ||= Boolean(next.omitted);
        for (let i = next.items.length - 1; i >= 0; i--) {
          stack.push(next.items[i]);
        }
      } else if (next.type === 'dictionary' || next.type === 'stream') {
        rescanFileSpecification(next);

        for (let i = next.entries.length - 1; i >= 0; i--) {
          stack.push(next.entries[i].value);
        }
      }
    }

    return partial;
  };

  const addFontFiles = (ownerId: string, value: PdfValue, name: string | undefined) => {
    for (const key of ['FontFile', 'FontFile2', 'FontFile3']) {
      const ref = property(value, key);

      if (ref?.type !== 'reference') {
        continue;
      }

      const stream = objects.get(ref.ref);

      if (!stream?.stream) {
        continue;
      }

      const extension = fontExtension(key, text(property(stream.value, 'Subtype')));

      addAsset(ownerId, {
        filename: `${downloadFilename(name ?? '', `font-${stream.id.replace(/ /g, '-')}`)}.${extension}`,
        kind: 'font',
        streamId: stream.id,
        subset: /^[A-Z]{6}\+/.test(name ?? ''),
      });
    }
  };

  const cut: PdfObjectRecord[] = [];

  for (const object of objects.values()) {
    // Direct file specifications may live inside name trees, annotations, or /AF arrays.
    let remaining = SCAN_VALUES;
    let cutShort = false;
    const scanAttachments = (value: PdfValue, depth: number) => {
      if (remaining-- <= 0 || depth > SCAN_DEPTH) {
        cutShort = true;

        return;
      }

      addFileSpecification(object.id, value);
      if (value.type === 'array') {
        for (const child of value.items) {
          if (remaining <= 0) {
            cutShort = true;
            break;
          }

          scanAttachments(child, depth + 1);
        }
      } else if (value.type === 'dictionary' || value.type === 'stream') {
        for (const entry of value.entries) {
          if (remaining <= 0) {
            cutShort = true;
            break;
          }

          scanAttachments(entry.value, depth + 1);
        }
      }
    };

    scanAttachments(object.value, 0);
    if (cutShort) {
      cut.push(object);
    }

    const walkFont = (input: PdfValue | undefined, fontName: string | undefined, seen: Set<PdfValue>) => {
      const value = resolve(input);

      if (!value || seen.has(value) || seen.size >= 32) {
        return;
      }

      seen.add(value);
      const name = text(property(value, 'FontName')) || text(property(value, 'BaseFont')) || fontName;

      addFontFiles(object.id, value, name);
      walkFont(property(value, 'FontDescriptor'), name, seen);
      const descendants = resolve(property(value, 'DescendantFonts'));

      if (descendants?.type === 'array') {
        for (const child of descendants.items) {
          walkFont(child, name, seen);
        }
      }
    };

    walkFont(object.value, undefined, new Set());
  }

  // After every first scan, so a file specification found there keeps its owner.
  const gaps = cut
    .filter((object) => {
      return rescanAttachments(object.value);
    })
    .map((object) => {
      return object.id;
    });

  for (const object of objects.values()) {
    if (object.stream && text(property(object.value, 'Type')) === 'EmbeddedFile' && !hasAttachment(object.id)) {
      add(object.id, {
        filename: `attachment-${object.id.replace(/ /g, '-')}.bin`,
        kind: 'attachment',
        streamId: object.id,
        subset: false,
      });
    }
  }

  return { downloads: index, gaps };
};

export const embeddedDownloads = (objects: Map<string, PdfObjectRecord>) => {
  return attachmentScan(objects).downloads;
};

const fontExtension = (key: string, subtype: string | undefined) => {
  if (key === 'FontFile2') {
    return 'ttf';
  }

  if (key === 'FontFile') {
    return 'type1';
  }

  if (subtype === 'OpenType') {
    return 'otf';
  }

  return subtype === 'Type1C' || subtype === 'CIDFontType0C' ? 'cff' : 'bin';
};

export interface EmbeddedDownload {
  streamId: string;
  filename: string;
  kind: 'attachment' | 'font';
  subset: boolean;
}
export interface AttachmentScan {
  downloads: Map<string, EmbeddedDownload[]>;
  /** Objects with properties the parser left out, past a value or nesting limit. A file specification stored in them directly isn't listed. */
  gaps: string[];
}
