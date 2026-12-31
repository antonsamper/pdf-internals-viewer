import type { ListExpansion } from '@/lib/use-list-expansion';

import { ReferenceButton } from '@/components/inspector/reference-button';
import { Button } from '@/components/ui/button';
import { pageRanges } from '@/lib/page-ranges';
import { useListExpansion } from '@/lib/use-list-expansion';
import { useRevealedItemFocus } from '@/lib/use-list-focus';
import { cn } from '@/lib/utils';

const PAGES_SHOWN = 5;
/** Shows the rest at once in nearly every file. One can have hundreds of thousands of pages. */
const PAGES_STEP = 2000;

interface ResourcePagesProps {
  expansion: ListExpansion | undefined;
  id: string;
  pages: number[];
  onOpenPage: (page: number) => void;
}

export const ResourcePages = ({ expansion, id, pages, onOpenPage }: ResourcePagesProps) => {
  const { store, update } = useListExpansion(expansion);
  const limit = store.pages.get(id) ?? PAGES_SHOWN;
  const focus = useRevealedItemFocus<HTMLButtonElement>(limit, pages.length);
  const showMore = () => {
    focus.showMore(limit + PAGES_STEP);

    update((target) => {
      target.pages.set(id, limit + PAGES_STEP);
    });
  };

  return (
    <div className="flex flex-wrap items-center gap-x-3 text-xs">
      <p className={cn('text-muted-foreground', pages.length !== 1 && 'w-full')}>
        Available to: {pages.length ? pages.length > 1 && pageRanges(pages) : 'No page found in the indexed resource paths.'}
      </p>
      {pages.slice(0, limit).map((page, index) => {
        return (
          <ReferenceButton
            key={page}
            {...focus.itemProps(index)}
            tabIndex={undefined}
            className="min-h-6 items-center narrow:min-h-11 narrow:min-w-11"
            onClick={() => {
              onOpenPage(page);
            }}
          >
            Page {page}
          </ReferenceButton>
        );
      })}
      {pages.length > limit && (
        <Button variant="outline" size="sm" className="narrow:tap-area narrow:my-2" onClick={showMore}>
          Show more pages ({(pages.length - limit).toLocaleString('en-US')} remaining)
        </Button>
      )}
    </div>
  );
};
