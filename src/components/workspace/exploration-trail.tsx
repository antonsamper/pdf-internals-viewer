import { ChevronRight } from 'lucide-react';
import { useLayoutEffect, useRef } from 'react';

import type { ExplorationStep } from '@/lib/pdf/exploration-trail';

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

export const ExplorationTrail = ({
  section,
  trail,
  onSelectStep,
}: {
  section: Section;
  trail: ExplorationStep[] | undefined;
  onSelectStep: (index: number) => void;
}) => {
  const nav = useRef<HTMLElement>(null);
  const steps = trail ?? [];
  const keys = uniqueKeys(steps, (step) => {
    return step.id ?? 'root';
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

  return (
    <nav
      ref={nav}
      className={cn(
        'flex min-w-0 flex-1 items-center overflow-x-auto',
        'ml-2 [scrollbar-width:thin] gap-1 text-xs',
        'narrow:h-11 narrow:overflow-y-hidden',
        'max-w360:[&>span:not(:last-child)]:hidden'
      )}
      aria-label="Exploration trail"
      {...pressFocus}
    >
      {steps.length ? undefined : fallback}
      {steps.map((step, index) => {
        return (
          <span className="flex shrink-0 items-center gap-1" key={keys[index]}>
            {index > 0 && <ChevronRight size={12} aria-hidden="true" />}
            {index === steps.length - 1 ? (
              <span aria-current="location" className="font-mono text-small leading-[inherit]">
                {step.label}
              </span>
            ) : (
              <ReferenceButton
                // The trail's scroll area would cut off a tap area that starts left of its first step.
                className="narrow:tap-area narrow:before:left-0 narrow:before:translate-x-0"
                onClick={() => {
                  return onSelectStep(index);
                }}
              >
                {step.label}
              </ReferenceButton>
            )}
          </span>
        );
      })}
    </nav>
  );
};
