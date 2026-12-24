import type { PreviewPage } from '@/lib/pdf/preview-page';
import type { PdfDocumentInfo, PdfObjectRecord } from '@/lib/pdf/types';

import { selectedPreviewPage } from '@/lib/pdf/preview-page';

import type { Section, Selection } from './types';
import type { useSourceReveal } from './use-source-reveal';

interface ArrivalDeps {
  document: PdfDocumentInfo | null;
  objectMap: Map<string, PdfObjectRecord>;
  reveal: ReturnType<typeof useSourceReveal>;
  setNotice: (notice: string | null) => void;
  setObjectScroll: (top: number) => void;
  setPreview: (preview: boolean) => void;
  setPreviewPage: (page: PreviewPage) => void;
}

/** View state to reset whenever the user arrives at a new selection. */
export const useArrival = ({ document, objectMap, reveal, setNotice, setObjectScroll, setPreview, setPreviewPage }: ArrivalDeps) => {
  return (next: Selection, previousSection: Section) => {
    reveal.clear();
    if (next.section !== previousSection) {
      setObjectScroll(0);
    }

    setNotice(next.notice ?? null);
    setPreview(false);
    const page = selectedPreviewPage(next, document, objectMap);

    if (page) {
      setPreviewPage(page);
    }
  };
};
