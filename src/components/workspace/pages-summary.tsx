import type { ComponentProps, CSSProperties } from 'react';

import { Files } from 'lucide-react';
import { useId, useRef, useState } from 'react';

import type { ScrollPosition } from '@/lib/scroll-restoration';

import { IssueNote } from '@/components/inspector/notes';
import { PaneBody, PaneIntro, PaneSubtitle } from '@/components/inspector/pane';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { plural } from '@/lib/pdf/plural';
import { typedPage } from '@/lib/pdf/preview-page';
import { useScrollRestoration } from '@/lib/scroll-restoration';
import { cn } from '@/lib/utils';

import { DocumentBookmarks } from './document-bookmarks';

const GoToPage = ({ count, onOpenPage }: { count: number; onOpenPage: (page: number) => void }) => {
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [invalid, setInvalid] = useState(false);

  return (
    <form
      noValidate
      className="mb-5"
      aria-label="Go to a page"
      onSubmit={(event) => {
        event.preventDefault();
      }}
    >
      <label htmlFor={id} className="mb-1.5 block text-xs font-medium">
        Go to page
      </label>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-3">
        <Input
          ref={field}
          id={id}
          className={cn(
            'w-[calc(var(--digits)*1ch+1.75rem)] text-center tabular-nums narrow:h-11',
            // Safari on iOS zooms the page for a field under 16px.
            'supports-[-webkit-touch-callout:none]:narrow:text-subheading'
          )}
          style={{ '--digits': Math.max(4, String(count).length) } as CSSProperties}
          type="text"
          inputMode="numeric"
          enterKeyHint="go"
          autoComplete="off"
          value={text}
          aria-invalid={invalid}
          aria-describedby={invalid ? `${id}-count ${id}-error` : `${id}-count`}
          onChange={(event) => {
            setText(event.target.value);
            setInvalid(false);
          }}
        />
        <span id={`${id}-count`} className="text-xs text-muted-foreground tabular-nums">
          of {count.toLocaleString('en-US')}
        </span>
        <Button
          type="submit"
          variant="outline"
          className="text-detail narrow:h-11"
          // Enter in the field clicks this too. The press has to open the page itself, so that focus moves to the page's title.
          onClick={() => {
            const page = typedPage(text, count);

            if (page === undefined) {
              setInvalid(true);
              field.current?.focus();
            } else {
              onOpenPage(page);
            }
          }}
        >
          Open page
        </Button>
      </div>
      {invalid && (
        <p id={`${id}-error`} role="alert" className="mt-2 text-xs">
          Type a page number from 1 to {count.toLocaleString('en-US')}.
        </p>
      )}
    </form>
  );
};

const pagesFound = (count: number) => {
  return count ? plural(count, 'page') : 'No pages found in the indexed structure.';
};

/** What the inspector shows for Pages until a page is opened. The explorer lists the pages. */
export const PagesSummary = ({
  count,
  locked,
  scrollPositionRef,
  onOpenPage,
  ...bookmarks
}: ComponentProps<typeof DocumentBookmarks> & {
  count: number;
  locked: boolean;
  scrollPositionRef: ScrollPosition;
}) => {
  const scroll = useScrollRestoration(scrollPositionRef);

  return (
    <PaneBody {...scroll} role="region" aria-label="Pages summary">
      <PaneIntro icon={Files} title="Pages">
        <PaneSubtitle className="mb-5">
          {locked ? 'Pages are unavailable while the document is locked. Unlock it from Overview.' : pagesFound(count)}
        </PaneSubtitle>
      </PaneIntro>
      {count > 0 && (
        <>
          <GoToPage count={count} onOpenPage={onOpenPage} />
          <IssueNote className="text-small leading-[1.7]">
            In the explorer, select a page to open it, or expand it to see its content, resources and annotations. An object that several
            pages share appears under each of them.
          </IssueNote>
        </>
      )}
      <DocumentBookmarks {...bookmarks} onOpenPage={onOpenPage} />
    </PaneBody>
  );
};
