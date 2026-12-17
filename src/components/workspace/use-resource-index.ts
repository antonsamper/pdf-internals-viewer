import { useMemo } from 'react';

import type { ResourceEntry } from '@/lib/pdf/resource-catalog';
import type { PdfDocumentInfo, PdfObjectRecord } from '@/lib/pdf/types';

import { attachmentScan } from '@/lib/pdf/downloads';
import { resourceCatalog } from '@/lib/pdf/resource-catalog';

/** Embedded-file and resource indexes, preferring those the parser worker already built. */
export const useResourceIndex = (document: PdfDocumentInfo | null, objectMap: Map<string, PdfObjectRecord>) => {
  const {
    downloads: downloadIndex,
    gaps: attachmentGaps,
    truncated: downloadsTruncated,
  } = useMemo(() => {
    return document?.indexes
      ? {
          downloads: new Map(document.indexes.downloads),
          gaps: document.indexes.attachmentGaps,
          truncated: document.indexes.downloadsTruncated,
        }
      : attachmentScan(objectMap);
  }, [document, objectMap]);
  const resourceEntries = useMemo<ResourceEntry[]>(() => {
    return document?.indexes
      ? document.indexes.resources.flatMap(({ objectId, ...entry }) => {
          const object = objectMap.get(objectId);

          return object ? [{ ...entry, object }] : [];
        })
      : resourceCatalog(objectMap, downloadIndex);
  }, [document, objectMap, downloadIndex]);
  const resourceObjects = useMemo(() => {
    return resourceEntries.map((entry) => {
      return entry.object;
    });
  }, [resourceEntries]);

  return { attachmentGaps, downloadIndex, downloadsTruncated, resourceEntries, resourceObjects };
};
