import type { CSSProperties } from 'react';

import { useEffect, useId, useRef, useState } from 'react';

import { Input } from '@/components/ui/input';
import { plural } from '@/lib/pdf/plural';
import { typedPage } from '@/lib/pdf/preview-page';
import { cn } from '@/lib/utils';

const pagePlace = (current: number | undefined, count: number) => {
  if (!count) {
    return 'No page';
  }

  return current === undefined ? plural(count, 'page') : `Page ${current} of ${count.toLocaleString('en-US')}`;
};

/** The number of the page shown, as a field that goes to another. It's empty on a page PDFium doesn't load, which has no number. */
export const PreviewPageField = ({
  count,
  current,
  onNavigate,
}: {
  count: number;
  current: number | undefined;
  onNavigate: (page: number) => void;
}) => {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const pressFocuses = useRef(false);
  const shown = current === undefined ? '' : String(current);
  const commit = () => {
    const page = draft === null ? undefined : typedPage(draft, count);

    setDraft(null);
    if (page !== undefined && page !== current) {
      onNavigate(page);
    }
  };

  // A press elsewhere in the workspace acts on the page shown. Going to the typed page would change the Inspect button under the pointer.
  useEffect(() => {
    const dropDraft = (event: MouseEvent) => {
      if (!field.current?.closest('section')?.contains(event.target as Node)) {
        setDraft(null);
      }
    };

    window.addEventListener('mousedown', dropDraft, true);

    return () => {
      window.removeEventListener('mousedown', dropDraft, true);
    };
  }, []);

  return (
    <>
      {count ? (
        <label
          className="flex min-w-20 items-center justify-center gap-1.5 text-xs whitespace-nowrap tabular-nums narrow:tap-area"
          htmlFor={id}
        >
          <Input
            ref={field}
            id={id}
            aria-label="Preview page number"
            className={cn(
              'h-7 w-[calc(var(--digits)*1ch+1rem)] rounded-sm px-1.5',
              'text-center text-xs tabular-nums',
              // Above the label's tap area, so a tap places the caret. Safari on iOS zooms the page for a field under 16px.
              'narrow:z-1 supports-[-webkit-touch-callout:none]:narrow:text-subheading'
            )}
            style={{ '--digits': Math.max(2, String(count).length) } as CSSProperties}
            type="text"
            inputMode="numeric"
            enterKeyHint="go"
            autoComplete="off"
            value={draft ?? shown}
            onBlur={(event) => {
              // The field stays the active element when the whole window loses focus, and the number may be half typed.
              if (window.document.activeElement !== event.currentTarget) {
                commit();
              }
            }}
            onChange={(event) => {
              setDraft(event.target.value);
            }}
            onFocus={(event) => {
              if (draft === null) {
                event.target.select();
              }
            }}
            onMouseDown={(event) => {
              pressFocuses.current = window.document.activeElement !== event.currentTarget;
            }}
            onMouseUp={(event) => {
              // WebKit places the caret here, which would clear the selection. A second click can still place it.
              if (pressFocuses.current) {
                event.preventDefault();
              }
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                commit();
              } else if (event.key === 'Escape') {
                setDraft(null);
              } else {
                return;
              }

              // Selected once the number shows, so typing replaces it.
              requestAnimationFrame(() => {
                if (window.document.activeElement === field.current) {
                  field.current?.select();
                }
              });
            }}
          />
          <span aria-hidden="true">/ {count.toLocaleString('en-US')}</span>
        </label>
      ) : (
        <span className="min-w-20 text-center text-xs" aria-hidden="true">
          No page
        </span>
      )}
      {/* Always on the page, because screen readers can miss the text a live region arrives with. */}
      <span className="sr-only" aria-live="polite">
        {pagePlace(current, count)}
      </span>
    </>
  );
};
