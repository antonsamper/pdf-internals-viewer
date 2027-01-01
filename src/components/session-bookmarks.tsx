import { Bookmark, Trash2 } from 'lucide-react';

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

export const SessionBookmarks = function SessionBookmarks<T>({
  bookmarks,
  saved,
  onVisit,
  onNote,
  onRemove,
}: {
  saved: boolean;
  bookmarks: NamedBookmark<T>[];
  onVisit: (selection: T) => void;
  onNote: (key: number, note: string) => void;
  onRemove: (key: number) => void;
}) {
  return (
    <section className="max-h-[35%] shrink-0 overflow-auto border-t px-3 py-3" aria-label="Saved places">
      <h2 className="flex items-center gap-2 text-xs font-[550]">
        <Bookmark size={13} />
        Saved places <span className="text-muted-foreground">{bookmarks.length.toLocaleString('en-US')}</span>
      </h2>
      {/* Always on the page, because screen readers can miss the text a live region arrives with. */}
      <p className={cn('text-xs leading-relaxed text-muted-foreground', bookmarks.length > 0 && 'mt-3 mb-2')} role="status">
        {bookmarks.length > 0 && savedText(saved)}
      </p>
      <ul className="space-y-3">
        {bookmarks.map((bookmark) => {
          return (
            <li key={bookmark.key} className="min-w-0">
              <div className="flex items-start gap-1">
                <ReferenceButton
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
                  onClick={() => {
                    return onRemove(bookmark.key);
                  }}
                >
                  <Trash2 size={13} />
                </Button>
              </div>
              <label className="mt-1 block text-xs text-muted-foreground" htmlFor={`bookmark-note-${bookmark.key}`}>
                Note for <BookmarkTitle label={bookmark.label} title={bookmark.title} />
              </label>
              <textarea
                id={`bookmark-note-${bookmark.key}`}
                value={bookmark.note}
                maxLength={2000}
                rows={2}
                placeholder="Add a note…"
                className={cn(
                  'mt-1 block w-full px-2 py-1',
                  'bg-background text-xs text-foreground',
                  'resize-y rounded-md border',
                  'focus-visible:outline-2 focus-visible:outline-ring'
                )}
                onChange={(event) => {
                  return onNote(bookmark.key, event.target.value);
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
}

interface NamedBookmark<T> extends SessionBookmark<T> {
  /** What the bookmarked object is and its number, when the open document has it. */
  title?: { name: string; number: string; tab?: string; type?: string };
}
