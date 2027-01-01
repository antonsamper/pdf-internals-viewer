import type { ReactNode } from 'react';

import type { SearchedText } from '@/lib/pdf/document-search';

import { plural } from '@/lib/pdf/plural';

/** The start of the text as it copies, to compare with the page. `bdi` keeps right-to-left letters from reordering the label. */
const TextSample = ({ page, text }: NonNullable<SearchedText['sample']>) => {
  return (
    <figure className="w-full rounded-md border bg-muted px-3 py-2 text-left">
      <figcaption className="text-detail">Start of {page === undefined ? 'the PDF’s text' : `page ${page}`}, as it copies:</figcaption>
      <p className="mt-1 text-small [overflow-wrap:anywhere] whitespace-pre-wrap text-foreground">
        <bdi>{text}</bdi>
      </p>
    </figure>
  );
};

const HintText = ({ children }: { children: ReactNode }) => {
  return <p className="text-small text-pretty">{children}</p>;
};

/**
 * The engine's page text leaves out form fields, so a page without any can still show text. In a PDF with fields, a sentence of its
 * own says so.
 */
const blankText = ({ blank, formFields, pages, partial, sample, unknown }: SearchedText) => {
  if (!sample && !unknown && !partial) {
    const start = pages === 1 ? 'The page has no text to search.' : `None of the ${pages} pages has text to search.`;

    return `${start} Scanned pages need OCR${formFields ? '' : ', and text in form fields isn’t searched'}.`;
  }

  const verdict =
    blank === 1 ? 'has no text to search. If it is a scan, it needs OCR.' : 'have no text to search. If they are scans, they need OCR.';

  return `${blank} of the ${partial ? 'first ' : ''}${pages} pages ${verdict}${formFields ? '' : ' Text in form fields isn’t searched.'}`;
};

/**
 * Why a page text search may have found nothing. Nothing in the PDF shows that a font gives the wrong letters, and the words may simply
 * not be there, so the hint only says how to find out.
 */
export const PageTextHint = ({ searchedText }: { searchedText: SearchedText }) => {
  const { blank, formFields, sample, unknown } = searchedText;

  return (
    <div className="-mt-2.5 flex flex-col items-center gap-2.5 px-5 pb-5 text-center text-muted-foreground">
      {sample && <HintText>The PDF has text, but none of it matches. Try a shorter phrase.</HintText>}
      {!sample && !blank && !unknown && <HintText>Try a shorter phrase.</HintText>}
      {formFields && <HintText>This PDF has form fields. Page text search doesn’t read what is typed in them.</HintText>}
      {sample && (
        <>
          <TextSample {...sample} />
          <HintText>If the page shows something else, a font may be giving the wrong letters when text is copied or searched.</HintText>
        </>
      )}
      {blank > 0 && <HintText>{blankText(searchedText)}</HintText>}
      {unknown > 0 && <HintText>{plural(unknown, 'page')} couldn’t be fully checked, so there may be text that wasn’t searched.</HintText>}
    </div>
  );
};
