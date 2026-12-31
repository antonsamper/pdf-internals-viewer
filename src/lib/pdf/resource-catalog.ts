import type { EmbeddedDownload } from './downloads';
import type { PdfObjectRecord, PdfValue } from './types';

import { embeddedDownloads } from './downloads';
import { hasSubtype, property } from './navigation';
import { resourceKind } from './resource-tools';

/** The font inside a composite (Type 0) font, which `/DescendantFonts` lists alone. It can be written in place. */
export const descendantFont = (font: PdfValue, objects: Map<string, PdfObjectRecord>) => {
  const entry = property(font, 'DescendantFonts');
  const list = entry?.type === 'reference' ? objects.get(entry.ref)?.value : entry;
  const first = list?.type === 'array' && list.items.length === 1 ? list.items[0] : undefined;

  return first?.type === 'reference' ? objects.get(first.ref) : first && { value: first };
};

/** The object of that font, when it has one that would get a card. */
const innerFont = (object: PdfObjectRecord, objects: Map<string, PdfObjectRecord>) => {
  const font = hasSubtype(object, 'Type0') ? descendantFont(object.value, objects) : undefined;

  return font && 'id' in font && resourceKind(font) === 'Font' && !hasSubtype(font, 'Type0') ? font.id : undefined;
};

/** One entry for each font, image and form, and a single attachment row per embedded stream and filename, preferring its file specification. */
export const resourceCatalog = function resourceCatalog(
  objects: Map<string, PdfObjectRecord>,
  downloads = embeddedDownloads(objects)
): ResourceEntry[] {
  const found: ResourceEntry[] = [];

  for (const object of objects.values()) {
    const kind = resourceKind(object);

    if (kind) {
      found.push({
        downloads: (downloads.get(object.id) ?? []).filter((asset) => {
          return asset.kind === 'font';
        }),
        inner: innerFont(object, objects),
        kind,
        object,
      });
    }
  }

  const inner = new Set(
    found.map((entry) => {
      return entry.inner;
    })
  );
  // Only composite fonts and their lists usually refer to an inner font. One that a page lists too is also a font of its own.
  const entries = found.filter(({ object }) => {
    return (
      !inner.has(object.id) ||
      object.referencedBy.some((id) => {
        const user = objects.get(id);

        return user && !hasSubtype(user, 'Type0') && user.value.type !== 'array';
      })
    );
  });

  const seen = new Set<string>();
  const attachments = [...downloads.entries()].filter(([, assets]) => {
    return assets.some((asset) => {
      return asset.kind === 'attachment';
    });
  });

  // A named file specification is more helpful than its bare stream.
  attachments.sort(([a], [b]) => {
    return Number(Boolean(objects.get(a)?.stream)) - Number(Boolean(objects.get(b)?.stream));
  });

  for (const [id, assets] of attachments) {
    const object = objects.get(id);

    if (!object) {
      continue;
    }

    const unique = assets.filter((asset) => {
      if (asset.kind !== 'attachment') {
        return false;
      }

      // The stored name goes last, as only it can contain a colon. A file specification whose name was cleaned keeps its own row, so its
      // note isn't lost to a row whose stored name needed no cleaning.
      const key = `${asset.streamId}:${asset.filename}:${asset.storedName ?? ''}`;

      if (seen.has(key)) {
        return false;
      }

      seen.add(key);

      return true;
    });

    if (unique.length) {
      entries.push({ downloads: unique, kind: 'Attachment', object });
    }
  }

  return entries;
};

export type ResourceCategory = 'All' | 'Font' | 'Attachment' | 'Image' | 'Form';
export interface ResourceEntry {
  object: PdfObjectRecord;
  kind: Exclude<ResourceCategory, 'All'>;
  downloads: EmbeddedDownload[];
  /** The object with the rest of a composite font. */
  inner?: string;
}
