import { useId, useMemo } from 'react';

import type { PageTreeState } from '@/components/page-tree';
import type { PdfActionReport, PdfBookmark } from '@/lib/pdf/document-actions';

import { FileNote } from '@/components/inspector/file-note';
import { ObjectName } from '@/components/inspector/object-name';
import { SectionHeading } from '@/components/inspector/pane';
import { NodeLabel, NodeToggle } from '@/components/page-tree';
import { Button } from '@/components/ui/button';
import { useRevealedItemFocus } from '@/lib/use-list-focus';
import { cn } from '@/lib/utils';

const BOOKMARKS_SHOWN = 50;
/** Deeper lists keep this indent, so names still have room on a phone. */
const MAX_INDENT = 6;

interface BookmarkNode extends PdfBookmark {
  /** Its place in the whole list, which the saved list state uses. */
  key: string;
  children: BookmarkNode[];
}

const nestBookmarks = (bookmarks: PdfBookmark[]) => {
  const roots: BookmarkNode[] = [];
  const lists = [roots];

  bookmarks.forEach((bookmark, index) => {
    const node = { ...bookmark, children: [], key: String(index) };

    lists[bookmark.level].push(node);
    lists[bookmark.level + 1] = node.children;
  });

  return roots;
};

interface BookmarkListProps {
  state: PageTreeState;
  onOpenPage: (page: number) => void;
  onViewportsChange: (patch: { documentBookmarks: PageTreeState }) => void;
}

const BookmarkRow = ({
  node: { children, detail, key, name, page },
  nested,
  state,
  onOpenPage,
  onViewportsChange,
}: BookmarkListProps & {
  node: BookmarkNode;
  /** Whether the row keeps room for a toggle. */
  nested: boolean;
}) => {
  const expanded = state.expanded.has(key);
  const label = name || 'Unnamed bookmark';
  const toggle = () => {
    const next = new Set(state.expanded);

    if (!next.delete(key)) {
      next.add(key);
    }

    onViewportsChange({ documentBookmarks: { ...state, expanded: next } });
  };

  return (
    <div className="flex min-h-7.5 rounded-[5px] hover:bg-accent narrow:min-h-11">
      {nested && (
        <NodeToggle
          expanded={expanded}
          label={`${expanded ? 'Collapse' : 'Expand'} ${label}`}
          tabStop
          onToggle={children.length ? toggle : undefined}
        />
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <NodeLabel
          tabStop={Boolean(page)}
          onSelect={
            page
              ? () => {
                  onOpenPage(page);
                }
              : undefined
          }
        >
          <ObjectName className={cn('min-w-0', !name && 'text-muted-foreground')}>{label}</ObjectName>
          {page && <span className="whitespace-nowrap text-muted-foreground">Page {page.toLocaleString('en-US')}</span>}
        </NodeLabel>
        {detail && <p className="mr-1.25 mb-1.75 text-caption [overflow-wrap:anywhere] text-muted-foreground">{detail}</p>}
      </div>
    </div>
  );
};

const BookmarkList = ({
  labelId,
  level = 0,
  listKey = 'top',
  nodes,
  ...list
}: BookmarkListProps & { labelId?: string; level?: number; listKey?: string; nodes: BookmarkNode[] }) => {
  const { state, onViewportsChange } = list;
  const limit = state.limits[listKey] ?? BOOKMARKS_SHOWN;
  const focus = useRevealedItemFocus<HTMLLIElement>(limit, nodes.length);
  // Names in one list line up, and those in a nested list start further in than the name above them.
  const nested =
    level > 0 ||
    nodes.some(({ children }) => {
      return children.length;
    });

  return (
    <>
      <ul aria-labelledby={labelId} className={cn(level > 0 && level < MAX_INDENT && 'ml-2.5 border-l pl-1.75')}>
        {nodes.slice(0, limit).map((node, index) => {
          return (
            <li
              key={node.key}
              {...focus.itemProps(index)}
              className="focus-visible:rounded-[4px] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
            >
              <BookmarkRow {...list} nested={nested} node={node} />
              {node.children.length > 0 && state.expanded.has(node.key) && (
                <BookmarkList {...list} level={level + 1} listKey={node.key} nodes={node.children} />
              )}
            </li>
          );
        })}
      </ul>
      {nodes.length > limit && (
        <Button
          variant="outline"
          size="sm"
          className="my-2 narrow:min-h-11"
          onClick={() => {
            focus.showMore(limit + BOOKMARKS_SHOWN);
            onViewportsChange({ documentBookmarks: { ...state, limits: { ...state.limits, [listKey]: limit + BOOKMARKS_SHOWN } } });
          }}
        >
          Show more ({(nodes.length - limit).toLocaleString('en-US')} remaining)
        </Button>
      )}
    </>
  );
};

/** The PDF's own bookmarks. One that does anything but go to a page is text, with a line that says what it is. */
export const DocumentBookmarks = ({
  report: { bookmarkNote, bookmarks },
  ...list
}: BookmarkListProps & { report: Pick<PdfActionReport, 'bookmarkNote' | 'bookmarks'> }) => {
  const id = useId();
  const nodes = useMemo(() => {
    return nestBookmarks(bookmarks);
  }, [bookmarks]);

  if (!bookmarks.length && !bookmarkNote) {
    return null;
  }

  return (
    <section aria-labelledby={id}>
      <SectionHeading>
        <span id={id}>Bookmarks in this PDF</span>{' '}
        <span className="font-normal text-muted-foreground tabular-nums">{bookmarks.length.toLocaleString('en-US')}</span>
      </SectionHeading>
      {bookmarkNote && <FileNote>Some bookmarks may be missing. {bookmarkNote}</FileNote>}
      <BookmarkList {...list} labelId={id} nodes={nodes} />
    </section>
  );
};
