import type { ComponentProps } from 'react';

import { Disclosure } from '@/components/inspector/disclosure';
import { FileNote } from '@/components/inspector/file-note';
import { IssueNote } from '@/components/inspector/notes';

/** What a results list checks and leaves out, for any file. Notes about the open file stay outside it, where they always show. */
export const ListCoverage = (props: Omit<ComponentProps<typeof Disclosure>, 'label'>) => {
  return <Disclosure label="What this list covers" {...props} />;
};

export const RecoveredNote = () => {
  return <FileNote>Structure was recovered. The inspected object set may be incomplete.</FileNote>;
};

/** Says what PDFium is. It goes above a list that names PDFium or Chrome, and in `ListCoverage` otherwise. */
export const PdfiumNote = () => {
  return (
    <IssueNote className="text-small leading-[1.7]">
      PDFium is the engine that shows PDFs in Chrome and some other browsers and apps, so they usually behave the same way. It also draws
      the page preview here.
    </IssueNote>
  );
};
