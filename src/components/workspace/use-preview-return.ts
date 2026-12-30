import { useMemo, useState } from 'react';

import type { LoadedPages } from '@/lib/pdf/preview-page';
import type { PdfDocumentInfo, PdfObjectRecord } from '@/lib/pdf/types';

import { previewReturn } from '@/lib/pdf/preview-page';

import type { Selection } from './types';
import type { usePreviewState } from './use-preview-state';

const NOT_LOADED: LoadedPages = [];

interface PreviewReturnDeps {
  document: PdfDocumentInfo | null;
  objectMap: Map<string, PdfObjectRecord>;
  preview: Pick<ReturnType<typeof usePreviewState>, 'page' | 'paged'>;
  selection: Selection;
}

/** Where the preview's button leads, once PDFium has listed its pages. */
export const usePreviewReturn = ({ document, objectMap, preview: { page, paged }, selection }: PreviewReturnDeps) => {
  const [loaded, setLoaded] = useState<LoadedPages>(NOT_LOADED);
  const leadsTo = useMemo(() => {
    return previewReturn({ document, loaded, objects: objectMap, page, paged, selection });
  }, [document, loaded, objectMap, page, paged, selection]);

  return {
    forgetLoaded: () => {
      setLoaded(NOT_LOADED);
    },
    leadsTo,
    setLoaded,
  };
};
