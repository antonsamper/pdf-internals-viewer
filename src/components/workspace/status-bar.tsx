import type { MouseEvent } from 'react';

import { Check, ShieldCheck, TriangleAlert } from 'lucide-react';

import type { PdfDocumentInfo } from '@/lib/pdf/types';

import { byteLabel } from '@/lib/file-size';
import { plural } from '@/lib/pdf/plural';
import { cn } from '@/lib/utils';

const documentStatus = (document: PdfDocumentInfo, objectCount: number) => {
  if (document.locked) {
    return 'Locked document';
  }

  if (document.recovered) {
    return 'Recovered structure';
  }

  return `${document.pages.length ? '' : 'No pages found, '}${plural(objectCount, 'object')} indexed`;
};

export const StatusBar = ({
  busy,
  byteCount,
  document,
  objectCount,
  onFollowLink,
}: {
  busy: boolean;
  byteCount: number;
  document: PdfDocumentInfo | null;
  objectCount: number;
  onFollowLink: (event: MouseEvent<HTMLElement>) => boolean;
}) => {
  return (
    <footer
      className={cn(
        'flex items-center justify-between',
        'h-7.25 min-h-7.25 gap-3 px-4.5',
        'bg-sidebar text-caption text-muted-foreground',
        'border-t border-border',
        'max-w480:h-8.5 max-w480:min-h-8.5 narrow:px-3',
        // The page preview needs the room. The bar stays while its link has focus, which hiding it would drop.
        'low:in-[[data-app-shell]:has([data-pane]:not([inert])_[data-preview-toolbar])]:not-focus-within:hidden'
      )}
    >
      <span className="flex items-center gap-1.5 whitespace-nowrap max-w480:gap-1.25 max-w480:text-micro">
        <ShieldCheck className="text-brand-purple" size={13} />
        Files stay on your device
        <span className="mx-1.25 block h-2.5 w-px bg-border max-w480:mx-0.75 min-w480:narrow:hidden" aria-hidden="true" />
        <a
          className={cn(
            'text-[length:inherit] whitespace-nowrap text-muted-foreground underline-offset-3',
            'hover:text-foreground hover:underline'
          )}
          href="/limitations"
          onClick={onFollowLink}
        >
          Limitations
        </a>
      </span>
      <span className="flex items-center gap-1.5 whitespace-nowrap max-w480:hidden narrow:text-micro">
        {busy ? (
          'Inspecting'
        ) : document ? (
          <>
            {document.recovered || !(document.locked || document.pages.length) ? (
              <TriangleAlert size={12} aria-hidden="true" />
            ) : (
              <Check size={12} aria-hidden="true" />
            )}
            {documentStatus(document, objectCount)}
          </>
        ) : (
          'Read-only PDF exploration'
        )}
        <span className="mx-1.25 h-2.5 w-px bg-border narrow:hidden" />
        {/* The flex gap doesn't separate adjacent text, and the divider is hidden at 900px and below. */}
        <span>{byteCount ? byteLabel(byteCount) : 'No file open'}</span>
      </span>
    </footer>
  );
};
