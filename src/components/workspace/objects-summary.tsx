import { ArrowUpRight, Braces } from 'lucide-react';
import { useMemo } from 'react';

import type { PdfObjectRecord } from '@/lib/pdf/types';
import type { ScrollPosition } from '@/lib/scroll-restoration';

import { ActionButton } from '@/components/inspector/actions';
import { CountRow } from '@/components/inspector/count-row';
import { Note } from '@/components/inspector/notes';
import { PaneBody, PaneIntro, PaneSubtitle, SectionHeading } from '@/components/inspector/pane';
import { Button } from '@/components/ui/button';
import { countObjectTypes, typeLabel } from '@/lib/object-types';
import { plural } from '@/lib/pdf/plural';
import { useScrollRestoration } from '@/lib/scroll-restoration';
import { useRevealedItemFocus } from '@/lib/use-list-focus';

const TYPES_SHOWN = 30;

const TypeButton = ({ count, label, pressed, onPress }: { count: number; label: string; pressed: boolean; onPress: () => void }) => {
  return (
    <Button
      variant={pressed ? 'secondary' : 'outline'}
      size="sm"
      className="max-w-full forced-colors:aria-pressed:border-2 narrow:tap-area"
      aria-pressed={pressed}
      onClick={onPress}
    >
      <bdi className="truncate">{label}</bdi>{' '}
      <span className="rounded-[4px] bg-muted px-1.25 text-caption text-muted-foreground tabular-nums">
        {count.toLocaleString('en-US')}
      </span>
    </Button>
  );
};

interface TypeFilterProps {
  limit: number;
  objects: PdfObjectRecord[];
  /** The chosen type, or null for all of them. */
  type: string | null;
  onLimitChange: (limit: number) => void;
  onTypeChange: (type: string | null) => void;
}

const TypeFilter = ({ limit, objects, type, onLimitChange, onTypeChange }: TypeFilterProps) => {
  const counts = useMemo(() => {
    return countObjectTypes(objects);
  }, [objects]);
  const chosen = counts.findIndex(([name]) => {
    return name === type;
  });
  const listed = chosen < 0 ? undefined : counts[chosen];
  // A new visit starts with the first types only, which may not include the chosen one.
  const shown = Math.max(limit, Math.ceil((chosen + 1) / TYPES_SHOWN) * TYPES_SHOWN);
  const focus = useRevealedItemFocus<HTMLLIElement>(shown, counts.length);
  const choose = (next: string | null) => {
    // The list keeps its length when the type that made it longer is no longer chosen.
    onLimitChange(shown);
    onTypeChange(next);
  };

  return (
    <>
      <SectionHeading>Filter by type</SectionHeading>
      <ul className="flex flex-wrap gap-1.5 narrow:gap-x-2 narrow:gap-y-4" aria-label="Object types">
        <li>
          <TypeButton
            count={objects.length}
            label="All types"
            pressed={type === null}
            onPress={() => {
              choose(null);
            }}
          />
        </li>
        {counts.slice(0, shown).map(([name, count], index) => {
          return (
            <li
              key={name}
              className="max-w-full focus-visible:rounded-[4px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              {...focus.itemProps(index)}
            >
              <TypeButton
                count={count}
                label={typeLabel(name)}
                pressed={name === type}
                onPress={() => {
                  choose(name);
                }}
              />
            </li>
          );
        })}
      </ul>
      {counts.length > shown && (
        <Button
          variant="ghost"
          size="sm"
          className="mt-3 narrow:tap-area"
          onClick={() => {
            focus.showMore(shown + TYPES_SHOWN);
            onLimitChange(shown + TYPES_SHOWN);
          }}
        >
          Show {plural(Math.min(TYPES_SHOWN, counts.length - shown), 'more type')}
        </Button>
      )}
      <p className="mt-4 text-small [overflow-wrap:anywhere] text-muted-foreground" role="status">
        {listed ? (
          <>
            The explorer lists {listed[1].toLocaleString('en-US')} of {plural(objects.length, 'object')}, of type{' '}
            <bdi>{typeLabel(listed[0])}</bdi>.
          </>
        ) : (
          'The explorer lists every object.'
        )}
      </p>
    </>
  );
};

const ObjectCounts = ({ objects }: { objects: PdfObjectRecord[] }) => {
  const counts = useMemo(() => {
    let packed = 0;
    let streams = 0;

    for (const { provenance, stream } of objects) {
      packed += provenance.type === 'decoded' ? 1 : 0;
      streams += stream ? 1 : 0;
    }

    return { packed, streams };
  }, [objects]);

  return (
    <dl>
      <CountRow label="Indirect objects">{objects.length.toLocaleString('en-US')}</CountRow>
      <CountRow label="Streams">{counts.streams.toLocaleString('en-US')}</CountRow>
      <CountRow label="Stored inside object streams">{counts.packed.toLocaleString('en-US')}</CountRow>
    </dl>
  );
};

/** What the inspector shows for All objects until one is opened. The chosen type filters the explorer's list. */
export const ObjectsSummary = ({
  locked,
  narrow,
  scrollPositionRef,
  onShowList,
  ...filter
}: TypeFilterProps & {
  locked: boolean;
  /** On a small screen the list is in another pane, so a button leads to it. */
  narrow: boolean;
  scrollPositionRef: ScrollPosition;
  onShowList: () => void;
}) => {
  const scroll = useScrollRestoration(scrollPositionRef);

  return (
    <PaneBody {...scroll} role="region" aria-label="Objects summary">
      <PaneIntro icon={Braces} title="All objects">
        {locked && <PaneSubtitle>Objects are unavailable while the document is locked. Unlock it from Overview.</PaneSubtitle>}
      </PaneIntro>
      {!locked && (
        <>
          <ObjectCounts objects={filter.objects} />
          <TypeFilter {...filter} />
          {narrow && (
            <ActionButton className="tap-area mt-4" onClick={onShowList}>
              Show the list
              <ArrowUpRight size={13} />
            </ActionButton>
          )}
          <Note className="mt-5">Counts describe the indexed objects, including ones nothing refers to.</Note>
        </>
      )}
    </PaneBody>
  );
};
