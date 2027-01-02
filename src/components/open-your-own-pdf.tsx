import { useContext } from 'react';

import { ArticleActionLink, ArticleActions } from '@/components/prose';
import { PdfOpenContext } from '@/lib/pdf-open-context';

/** Left out while a PDF is open, because the link would lead back to that PDF and not to the home page's Open button. */
export const OpenYourOwnPdf = () => {
  return useContext(PdfOpenContext) ? null : (
    <ArticleActions>
      <span>
        <ArticleActionLink href="/">Open your own PDF</ArticleActionLink>. It stays on your device and isn’t uploaded.
      </span>
    </ArticleActions>
  );
};
