import type { ComponentProps, RefObject } from 'react';

import { ChevronRight } from 'lucide-react';
import { Fragment, useState } from 'react';

import type { PdfObjectRecord, PdfValue } from '@/lib/pdf/types';
import type { ListExpansion } from '@/lib/use-list-expansion';

import { KeyExplanation } from '@/components/inspector/key-explanation';
import { Note } from '@/components/inspector/notes';
import { ReferenceButton } from '@/components/inspector/reference-button';
import { Button } from '@/components/ui/button';
import { objectTitle } from '@/lib/object-names';
import { keyExplanation } from '@/lib/pdf/name-labels';
import { hasSubtype } from '@/lib/pdf/navigation';
import { itemCount, moreItems } from '@/lib/pdf/value-tree';
import { useListExpansion } from '@/lib/use-list-expansion';
import { useListFocus } from '@/lib/use-list-focus';
import { cn } from '@/lib/utils';
const SCALAR_TONE: Record<string, string> = { name: 'text-foreground', string: 'text-pdf-string' };

/** Where a value sits in the tree: shared by every kind of value below. */
interface ValueContext {
  onNavigate: (id: string, path?: string[]) => void;
  expansion?: ListExpansion;
  /** Gives an image's size after a reference to it. */
  imageSizes?: boolean;
  depth: number;
  objects?: Map<string, PdfObjectRecord>;
  ancestors: string[];
  path: string[];
  referenceDepth: number;
}

/** The note after a reference: why it stops, or a way to expand it in place. */
const ReferenceSuffix = ({ value, ...context }: ValueContext & { value: Extract<PdfValue, { type: 'reference' }> }) => {
  const { ancestors, depth, objects, referenceDepth } = context;
  const target = objects?.get(value.ref);

  if (objects && !target) {
    return <span className="text-muted-foreground"> · unavailable reference</span>;
  }

  if (ancestors.includes(value.ref)) {
    return <span className="text-muted-foreground"> · already in this path</span>;
  }

  if (!target) {
    return null;
  }

  if (referenceDepth < 4 && depth < 12) {
    return <InlineReference key={value.ref} target={target} {...context} />;
  }

  return <span className="text-muted-foreground"> · inline depth limit; open object to continue</span>;
};

const ReferenceValue = ({ value, ...context }: ValueContext & { value: Extract<PdfValue, { type: 'reference' }> }) => {
  const { imageSizes, objects } = context;
  const image = imageSizes ? objects?.get(value.ref) : undefined;

  return (
    <span className="inline-block max-w-full align-top">
      <ReferenceButton
        className="pointer-coarse:min-h-11 pointer-coarse:items-center"
        onClick={() => {
          return context.onNavigate(value.ref, context.path);
        }}
        title={`Open object ${value.ref} in the inspector`}
      >
        {value.text}
        <ChevronRight size={12} />
      </ReferenceButton>
      {objects && image && hasSubtype(image, 'Image') && (
        <span className="text-muted-foreground"> · {objectTitle(image, objects).name}</span>
      )}
      <ReferenceSuffix value={value} {...context} />
    </span>
  );
};

/** A dictionary key, with an explanation for the common ones. */
const EntryKey = ({ name }: { name: string }) => {
  const explanation = keyExplanation(name);

  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-1.25',
        // Level with a value beside it. Above its value, only a key with an icon needs the height.
        'pointer-coarse:not-in-data-[slot=pdf-value]:min-h-11',
        !explanation && 'pointer-coarse:items-start pointer-coarse:pt-3.5',
        'font-mono text-detail leading-[inherit] [overflow-wrap:anywhere] text-muted-foreground'
      )}
    >
      <span className="pointer-coarse:min-w-0">/{name}</span>
      {explanation && <KeyExplanation explanation={explanation} name={name} />}
    </div>
  );
};

/** Whether a value's first line is as high as its key's on a touch screen, because it has a key or a reference. */
const startsTall = (value: PdfValue): boolean => {
  return value.type === 'reference' || ((value.type === 'dictionary' || value.type === 'stream') && value.entries.length > 0);
};

const DictionaryValue = ({ value, ...context }: ValueContext & { value: Extract<PdfValue, { type: 'dictionary' | 'stream' }> }) => {
  return (
    <div className="w-full">
      {value.entries.length === 0 && <span className="text-muted-foreground">Empty dictionary</span>}
      {value.entries.map(({ key, value: child }, index) => {
        const bareKey = key.replace(/^\//, '');

        return (
          <div
            className={cn(
              'grid grid-cols-[minmax(90px,32%)_minmax(0,1fr)] items-start',
              'gap-3 border-b py-2.75',
              // Keys, references and "Expand" are 44px high on a touch screen, so the row needs no space of its own.
              'pointer-coarse:py-0',
              // Inside another entry's value, the two-column row stacks.
              'first:pt-0.75 in-data-[slot=pdf-value]:flex in-data-[slot=pdf-value]:flex-col in-data-[slot=pdf-value]:gap-1.5 in-data-[slot=pdf-value]:last:border-0'
            )}
            key={`${key}-${index}`}
          >
            <EntryKey name={bareKey} />
            <div
              className={cn(
                'min-w-0 text-detail leading-[inherit] [overflow-wrap:anywhere] pointer-coarse:pb-1.5',
                // Level with its key. Aligning the row by baseline instead makes long objects open more slowly in WebKit.
                // An array's items line up with its bracket, so the space goes above that: a reference may come later on the line.
                child.type === 'array'
                  ? 'pointer-coarse:not-in-data-[slot=pdf-value]:[&>div>:first-child]:pt-3.5'
                  : !startsTall(child) && 'pointer-coarse:not-in-data-[slot=pdf-value]:pt-3.5'
              )}
              data-slot="pdf-value"
            >
              <ValueView {...context} value={child} depth={context.depth + 1} path={[...context.path, `/${bareKey}`]} />
            </div>
          </div>
        );
      })}
    </div>
  );
};

/** The inspector keeps a bounded part of very large arrays. The object's warning gives the limits. */
const OmittedItems = ({ count }: { count: number }) => {
  return <span className="text-muted-foreground">… {moreItems(count)} left out by the inspection limit</span>;
};

/**
 * A page's /Contents can list hundreds of thousands of references, and rendering them all at once freezes the tab.
 * A long array shows its first items and, on request, its last ones, with the rest loaded 1,000 at a time.
 */
const ARRAY_ITEMS_SHOWN = 1000;

/** Where keyboard focus lands when an array finishes loading: just before the first item that click revealed. */
interface FocusMarker {
  index: number;
  label: string;
  ref: RefObject<HTMLSpanElement | null>;
}

/** The items of `items` from `start` to `end`, keeping their real indexes in the path. */
const ArrayItems = ({
  items,
  start,
  end,
  marker,
  ...context
}: ValueContext & { items: PdfValue[]; start: number; end: number; marker?: FocusMarker }) => {
  return items.slice(start, end).map((child, offset) => {
    const index = start + offset;
    const item = <ValueView key={index} {...context} value={child} depth={context.depth + 1} path={[...context.path, `[${index}]`]} />;

    if (marker?.index !== index) {
      return item;
    }

    // Tab from the marker continues with the newly shown items, not from the top of the array.
    return (
      <Fragment key={index}>
        <span ref={marker.ref} tabIndex={-1} className="sr-only">
          {marker.label}
        </span>
        {item}
      </Fragment>
    );
  });
};

/** One of the buttons that load more of a long array. */
const ArrayButton = (props: ComponentProps<typeof Button>) => {
  return <Button variant="outline" size="xs" className="text-detail pointer-coarse:min-h-11" {...props} />;
};

const ArrayValue = ({ value, ...context }: ValueContext & { value: Extract<PdfValue, { type: 'array' }> }) => {
  const { store, update } = useListExpansion(context.expansion);
  // Object ids and decoded names can hold spaces, so the parts are joined with a character neither can.
  const key = [...context.ancestors, ...context.path].join('\u0000');
  const shown = store.arrays.get(key) ?? { head: ARRAY_ITEMS_SHOWN, tail: 0 };
  const { length } = value.items;
  const hidden = Math.max(0, length - shown.head - shown.tail);
  const step = Math.min(ARRAY_ITEMS_SHOWN, hidden);
  // Items past the parser's limit are left out, so the last items shown are the last ones it kept.
  const last = value.omitted ? `Show last ${itemCount(step)} kept` : `Show last ${itemCount(step)}`;
  const focus = useListFocus<HTMLSpanElement>(hidden === 0);
  const [revealed, setRevealed] = useState<number>();
  const marker = revealed === undefined ? undefined : { index: revealed, label: `All ${itemCount(length)} shown`, ref: focus.ref };
  const show = (next: typeof shown) => {
    // The click that shows the last hidden items removes the buttons, so focus moves to the first item it revealed.
    if (next.head + next.tail >= length) {
      setRevealed(shown.head);
      focus.expectFocus();
    }

    update((target) => {
      target.arrays.set(key, next);
    });
  };

  // Each click grows the head or the tail by at most the hidden items, so no item ever moves from one list to the other
  // and remounts: the head's items stay mounted as it grows, and so do the tail's.
  return (
    <div className="flex flex-wrap items-baseline gap-1.75 text-detail leading-[inherit]">
      <span className="text-muted-foreground">[</span>
      <ArrayItems {...context} items={value.items} start={0} end={Math.min(shown.head, length - shown.tail)} marker={marker} />
      {hidden > 0 && (
        <>
          <ArrayButton
            onClick={() => {
              return show({ ...shown, head: shown.head + step });
            }}
          >
            Show more items ({hidden.toLocaleString('en-US')} remaining)
          </ArrayButton>
          <ArrayButton
            onClick={() => {
              return show({ ...shown, tail: shown.tail + step });
            }}
          >
            {shown.tail ? `Show ${itemCount(step)} earlier` : last}
          </ArrayButton>
        </>
      )}
      <ArrayItems {...context} items={value.items} start={length - shown.tail} end={length} marker={marker} />
      {value.omitted !== undefined && <OmittedItems count={value.omitted} />}
      <span className="text-muted-foreground">]</span>
    </div>
  );
};

export const ValueView = function ValueView({
  value,
  onNavigate,
  expansion,
  imageSizes,
  depth = 0,
  objects,
  ancestors = [],
  path = [],
  referenceDepth = 0,
}: {
  value: PdfValue;
  onNavigate: (id: string, path?: string[]) => void;
  /** Where long arrays record how far they are expanded, so Back restores them. */
  expansion?: ListExpansion;
  imageSizes?: boolean;
  depth?: number;
  objects?: Map<string, PdfObjectRecord>;
  ancestors?: string[];
  path?: string[];
  referenceDepth?: number;
}) {
  const context = { ancestors, depth, expansion, imageSizes, objects, onNavigate, path, referenceDepth };

  if (depth > 12) {
    return <span className="text-muted-foreground">Expand this object in Source to inspect deeper nesting.</span>;
  }

  if (value.type === 'reference') {
    return <ReferenceValue value={value} {...context} />;
  }

  if (value.type === 'dictionary' || value.type === 'stream') {
    return <DictionaryValue value={value} {...context} />;
  }

  if (value.type === 'array') {
    return <ArrayValue value={value} {...context} />;
  }

  return <span className={cn('font-mono text-detail leading-[inherit] whitespace-pre-wrap', SCALAR_TONE[value.type])}>{value.text}</span>;
};

const InlineReference = function InlineReference({
  target,
  onNavigate,
  expansion,
  imageSizes,
  objects,
  ancestors,
  path,
  referenceDepth,
  depth,
}: {
  target: PdfObjectRecord;
  onNavigate: (id: string, path?: string[]) => void;
  expansion?: ListExpansion;
  imageSizes?: boolean;
  objects?: Map<string, PdfObjectRecord>;
  ancestors: string[];
  path: string[];
  referenceDepth: number;
  depth: number;
}) {
  const [expanded, setExpanded] = useState(false);

  return (
    <details
      className="mt-1.5 text-detail leading-[inherit] pointer-coarse:mt-0"
      onToggle={(event) => {
        return setExpanded(event.currentTarget.open);
      }}
    >
      <summary
        className={cn(
          'cursor-pointer py-0.75 text-muted-foreground pointer-coarse:min-h-11 pointer-coarse:py-3.5',
          'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'
        )}
      >
        Expand {target.id} inline
      </summary>
      {expanded && (
        <div className="mt-2 rounded-[5px] border p-2.5 [overflow-wrap:anywhere]">
          <Note className="mb-2.5">
            {target.label} · {PROVENANCE_LABELS[target.provenance.type] ?? PROVENANCE_LABELS.unknown}
          </Note>
          <ValueView
            value={target.value}
            onNavigate={onNavigate}
            expansion={expansion}
            imageSizes={imageSizes}
            objects={objects}
            ancestors={[...ancestors, target.id]}
            path={path}
            referenceDepth={referenceDepth + 1}
            depth={depth + 1}
          />
        </div>
      )}
    </details>
  );
};

const PROVENANCE_LABELS: Record<PdfObjectRecord['provenance']['type'], string> = {
  decoded: 'Decoded object-stream member',
  file: 'Original-file object',
  unknown: 'Source location unknown',
};
