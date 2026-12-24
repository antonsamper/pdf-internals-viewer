import type { PreviewPage } from '@/lib/pdf/preview-page';
import type { PdfDocumentInfo } from '@/lib/pdf/types';

import { pageNumberOf } from '@/lib/pdf/exploration-trail';

import type { Section, Selection } from './types';
import type { useSourceReveal } from './use-source-reveal';

interface ArrivalDeps {
  document: PdfDocumentInfo | null;
  reveal: ReturnType<typeof useSourceReveal>;
  setNotice: (notice: string | null) => void;
  setObjectScroll: (top: number) => void;
  setPreview: (preview: boolean) => void;
  setPreviewPage: (page: PreviewPage) => void;
}

/** View state to reset whenever the user arrives at a new selection. */
export const useArrival = ({ document, reveal, setNotice, setObjectScroll, setPreview, setPreviewPage }: ArrivalDeps) => {
  return (next: Selection, previousSection: Section) => {
    reveal.clear();
    if (next.section !== previousSection) {
      setObjectScroll(0);
    }

    setNotice(next.notice ?? null);
    setPreview(false);
    const page = pageNumberOf(next.id, document?.pages ?? [], next.trail);

    if (next.id && page) {
      setPreviewPage({ id: next.id, number: page });
    }
  };
};
