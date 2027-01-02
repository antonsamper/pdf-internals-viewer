import { Bookmark, Trash2 } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';

import { ObjectName } from '@/components/inspector/object-name';
import { ReferenceButton } from '@/components/inspector/reference-button';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

const savedText = (saved: boolean) => {
  return saved ? 'Saved in this browser for this PDF.' : 'Browser storage unavailable. Saved places are kept only while this file is open.';
};

const BookmarkTitle = ({ label, title }: Pick<NamedBookmark<unknown>, 'label' | 'title'>) => {
  return (
    <span className="min-w-0 [overflow-wrap:anywhere]">
      {title ? (
        <>
          <ObjectName>{title.name}</ObjectName>
          {title.type && ` · ${title.type}`} · <span className="whitespace-nowrap">{title.number}</span>
          {title.tab && ` · ${title.tab}`}
        </>
      ) : (
        label
      )}
    </span>
  );
};

/** A change can remove the button that had focus. Undo gets it, then the place that came back, or the heading if there is neither. */
const useChangeFocus = (changed?: SessionBookmark<unknown>) => {
  const heading = useRef<HTMLHeadingElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const change = changed && `${changed.change} ${changed.key}`;
  const seen = useRef(change);

  useLayoutEffect(() => {
    if (change !== seen.current && document.activeElement === document.body) {
      (button.current ?? heading.current)?.focus();
    }

    seen.current = change;
  }, [change]);

  return { button, heading };
};

/** Shows what was typed until it's saved. Going back to the old note meanwhile would move the cursor, and lose letters. */
const NoteField = ({ id, note, onNote }: { id: string; note: string; onNote: (note: string) => Promise<void> }) => {
  const [typed, setTyped] = useState<{ text: string }>();

  return (
    <textarea
      id={id}
      value={typed?.text ?? note}
      maxLength={2000}
      rows={2}
      placeholder="Add a note…"
      className={cn(
        'mt-1 block w-full px-2 py-1',
        'bg-background text-xs text-foreground',
        'resize-y rounded-md border',
        'focus-visible:outline-2 focus-visible:outline-ring'
      )}
      onChange={async (event) => {
        const latest = { text: event.target.value };

        setTyped(latest);
        await onNote(latest.text);

        // Leaves text typed since, which is still being saved.
        setTyped((current) => {
          return current === latest ? undefined : current;
        });
      }}
    />
  );
};

export const SessionBookmarks = function SessionBookmarks<T>({
  bookmarks,
  saved,
  onVisit,
  onNote,
  onRemove,
  onUndo,
}: {
  saved: boolean;
  bookmarks: NamedBookmark<T>[];
  onVisit: (selection: T) => void;
  onNote: (key: number, note: string) => Promise<void>;
  onRemove: (key: number) => void;
  onUndo: () => void;
}) {
  const changed = bookmarks.find(({ change }) => {
    return change;
  });
  const focus = useChangeFocus(changed);
  const [height, setHeight] = useState<number>();
  const count = bookmarks.length - Number(changed?.change === 'Removed');

  return (
    <section className="max-h-[35%] shrink-0 overflow-auto border-t px-3 py-3" aria-label="Saved places">
      <h2 ref={focus.heading} tabIndex={-1} className="flex items-center gap-2 text-xs font-[550]">
        <Bookmark size={13} />
        Saved places <span className="text-muted-foreground">{count.toLocaleString('en-US')}</span>
      </h2>
      {/* Always on the page, because screen readers can miss the text a live region arrives with. */}
      <p className={cn('text-xs leading-relaxed text-muted-foreground', bookmarks.length > 0 && 'mt-3 mb-2')} role="status">
        {bookmarks.length > 0 && <span className={count ? undefined : 'invisible'}>{savedText(saved)}</span>}
      </p>
      <p className="sr-only" role="status">
        <span key={changed?.key}>
          {changed?.change} {changed && <BookmarkTitle {...changed} />}
        </span>
      </p>
      <ul
        className="space-y-3"
        onKeyDown={(event) => {
          // A change moves focus to another button, which Enter would press too while it's held.
          if (event.repeat && event.key === 'Enter' && event.target instanceof HTMLButtonElement) {
            event.preventDefault();
          }
        }}
      >
        {bookmarks.map((bookmark) => {
          if (bookmark.change === 'Removed') {
            return (
              // As tall as the place it replaces, so nothing moves under the pointer.
              <li key={`removed-${bookmark.key}`} className="text-xs" style={{ minHeight: height }}>
                Removed <BookmarkTitle {...bookmark} />
                <Button ref={focus.button} variant="outline" size="sm" className="mt-1.5 flex narrow:min-h-11" onClick={onUndo}>
                  Undo
                </Button>
              </li>
            );
          }

          return (
            <li key={bookmark.key} className="min-w-0">
              <div className="flex items-start gap-1">
                <ReferenceButton
                  ref={bookmark.change && focus.button}
                  className="min-w-0 flex-1 text-left break-words whitespace-normal"
                  onClick={() => {
                    return onVisit(bookmark.selection);
                  }}
                >
                  <BookmarkTitle label={bookmark.label} title={bookmark.title} />
                </ReferenceButton>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Remove saved place ${bookmark.label}`}
                  onClick={(event) => {
                    setHeight(event.currentTarget.closest('li')?.offsetHeight);
                    onRemove(bookmark.key);
                  }}
                >
                  <Trash2 size={13} />
                </Button>
              </div>
              <label className="mt-1 block text-xs text-muted-foreground" htmlFor={`bookmark-note-${bookmark.key}`}>
                Note for <BookmarkTitle label={bookmark.label} title={bookmark.title} />
              </label>
              <NoteField
                id={`bookmark-note-${bookmark.key}`}
                note={bookmark.note}
                onNote={(note) => {
                  return onNote(bookmark.key, note);
                }}
              />
            </li>
          );
        })}
      </ul>
    </section>
  );
};

export interface SessionBookmark<T> {
  key: number;
  label: string;
  selection: T;
  note: string;
  /** What the last change did to it. Never stored. */
  change?: 'Removed' | 'Restored';
}

interface NamedBookmark<T> extends SessionBookmark<T> {
  /** What the bookmarked object is and its number, when the open document has it. */
  title?: { name: string; number: string; tab?: string; type?: string };
}
