import { ChevronRight } from 'lucide-react';
import { useLayoutEffect, useRef } from 'react';

import type { NamedStep } from '@/lib/object-names';

import { ObjectName } from '@/components/inspector/object-name';
import { ReferenceButton } from '@/components/inspector/reference-button';
import { cn } from '@/lib/utils';

import type { Section } from './types';

import { focusInspectorTitle, focusToolbar, scrollOpenedView } from './focus-targets';
import { uniqueKeys } from './keys';
import { usePressFocus } from './use-press-focus';

const SECTION_LABELS: Partial<Record<Section, string>> = {
  actions: 'Actions',
  issues: 'Issues',
  objects: 'All objects',
  pages: 'Pages',
  resources: 'Resources',
  structure: 'File structure',
};

/** A long name or key is cut here, never the object number after a name. Screen readers get all of it. */
const StepText = ({ label, name }: NamedStep) => {
  return name === undefined ? (
    <ObjectName className="max-w-56 truncate whitespace-pre">{label}</ObjectName>
  ) : (
    <>
      <ObjectName className="max-w-48 truncate font-sans whitespace-pre narrow:max-w-28">{name}</ObjectName>{' '}
      <span className="ml-0.5 whitespace-nowrap text-muted-foreground">{label}</span>
    </>
  );
};

export const ExplorationTrail = ({
  section,
  trail,
  onSelectStep,
}: {
  section: Section;
  trail: NamedStep[] | undefined;
  onSelectStep: (index: number) => void;
}) => {
  const nav = useRef<HTMLElement>(null);
  const steps = trail ?? [];
  const keys = uniqueKeys(steps, (step) => {
    return step.label;
  });
  // Choosing a step drops the ones after it and turns its button into text.
  const pressFocus = usePressFocus(String(steps.length), focusInspectorTitle, scrollOpenedView);
  const fallback = SECTION_LABELS[section] ?? 'Document overview';

  // An opening error takes the trail's place while the open PDF, and focus on one of these steps, stays. This cleanup runs
  // before the step leaves the page.
  useLayoutEffect(() => {
    const shown = nav.current;

    return () => {
      if (shown?.contains(document.activeElement)) {
        focusToolbar();
      }
    };
  }, []);

  // The trail scrolls from its end, where the open step is.
  useLayoutEffect(() => {
    nav.current!.scrollLeft = 0;
  }, [trail]);

  return (
    <nav
      ref={nav}
      className={cn(
        // Reversed, it starts at the end and stays there when the window narrows.
        'flex min-w-0 flex-1 flex-row-reverse items-center overflow-x-auto',
        'ml-2 [scrollbar-width:thin] text-xs',
        'narrow:h-11 narrow:overflow-y-hidden'
      )}
      aria-label="Exploration trail"
      {...pressFocus}
    >
      <div className="mr-auto flex shrink-0 items-center gap-1 max-w360:[&>span:not(:last-child)]:hidden">
        {steps.length ? undefined : fallback}
        {steps.map((step, index) => {
          return (
            <span className="flex shrink-0 items-center gap-1" key={keys[index]}>
              {index > 0 && <ChevronRight size={12} aria-hidden="true" />}
              {index === steps.length - 1 ? (
                <span aria-current="location" className="flex items-baseline gap-1.25 font-mono text-small leading-[inherit]">
                  <StepText {...step} />
                </span>
              ) : (
                <ReferenceButton
                  // The trail's scroll area would cut off a tap area that starts left of its first step.
                  className="narrow:tap-area narrow:before:left-0 narrow:before:translate-x-0"
                  onClick={() => {
                    return onSelectStep(index);
                  }}
                >
                  <StepText {...step} />
                </ReferenceButton>
              )}
            </span>
          );
        })}
      </div>
    </nav>
  );
};
