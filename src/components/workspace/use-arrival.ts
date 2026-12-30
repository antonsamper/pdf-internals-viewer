import type { PdfDocumentInfo, PdfObjectRecord } from '@/lib/pdf/types';

import { previewPageAfter } from '@/lib/pdf/preview-page';

import type { Section, Selection } from './types';
import type { usePreviewState } from './use-preview-state';
import type { useSourceReveal } from './use-source-reveal';

interface ArrivalDeps {
  document: PdfDocumentInfo | null;
  objectMap: Map<string, PdfObjectRecord>;
  preview: ReturnType<typeof usePreviewState>;
  reveal: ReturnType<typeof useSourceReveal>;
  setNotice: (notice: string | null) => void;
  setObjectScroll: (top: number) => void;
}

/** View state to reset whenever the user arrives at a new selection. */
export const useArrival = ({ document, objectMap, preview, reveal, setNotice, setObjectScroll }: ArrivalDeps) => {
  return (next: Selection, previousSection: Section) => {
    reveal.clear();
    if (next.section !== previousSection) {
      setObjectScroll(0);
    }

    setNotice(next.notice ?? null);

    preview.arrive((earlier) => {
      return previewPageAfter(earlier, next, document, objectMap);
    });
  };
};
