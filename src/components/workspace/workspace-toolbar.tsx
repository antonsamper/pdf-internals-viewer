import { ArrowLeft, ArrowRight, TriangleAlert, X } from 'lucide-react';

import type { ExplorationStep } from '@/lib/pdf/exploration-trail';

import { LoadingMessage } from '@/components/inspector/loading-message';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

import type { Section } from './types';
import type { useDocumentSearch } from './use-document-search';

import { ExplorationTrail } from './exploration-trail';
import { SearchForm } from './search-form';

const OpeningProgress = ({ onCancel }: { onCancel: () => void }) => {
  return (
    <LoadingMessage render={<div />} className="ml-2 p-0 text-xs">
      Opening PDF…{' '}
      <Button variant="ghost" size="xs" className="text-xs" onClick={onCancel}>
        Cancel
      </Button>
    </LoadingMessage>
  );
};

/** Two lines at most, so a long message can't grow the toolbar. The Inspector shows the whole reason under Technical details. */
const OpeningError = ({ message, onDismiss }: { message: string; onDismiss: () => void }) => {
  return (
    <div
      role="alert"
      className={cn(
        'flex h-8 min-w-0 flex-1 items-center gap-2',
        'ml-2 pr-px pl-2.5 text-detail leading-tight',
        'rounded-sm border bg-muted [overflow-wrap:anywhere]'
      )}
    >
      <TriangleAlert size={14} className="shrink-0" aria-hidden="true" />
      <span className="line-clamp-2 min-w-0 flex-1" title={message}>
        {message}
      </span>
      <Button variant="ghost" size="icon-sm" aria-label="Dismiss error" onClick={onDismiss}>
        <X size={14} />
      </Button>
    </div>
  );
};

/**
 * Opening progress, then any error, take the trail's place. A row of their own would move the panes when it came or went,
 * and a click in progress would miss.
 */
const ToolbarStatus = ({
  busy,
  error,
  section,
  trail,
  onCancelOpening,
  onDismissError,
  onSelectStep,
}: {
  busy: boolean;
  error: string | null;
  section: Section;
  trail: ExplorationStep[] | undefined;
  onCancelOpening: () => void;
  onDismissError: () => void;
  onSelectStep: (index: number) => void;
}) => {
  if (busy) {
    return <OpeningProgress onCancel={onCancelOpening} />;
  }

  if (error) {
    return <OpeningError message={error} onDismiss={onDismissError} />;
  }

  return <ExplorationTrail section={section} trail={trail} onSelectStep={onSelectStep} />;
};

export const WorkspaceToolbar = ({
  busy,
  canGoBack,
  canGoForward,
  error,
  search,
  section,
  trail,
  onCancelOpening,
  onDismissError,
  onSelectStep,
  onTravel,
}: {
  busy: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  error: string | null;
  search: ReturnType<typeof useDocumentSearch>;
  section: Section;
  trail: ExplorationStep[] | undefined;
  onCancelOpening: () => void;
  onDismissError: () => void;
  onSelectStep: (index: number) => void;
  onTravel: (direction: number) => void;
}) => {
  return (
    <div
      className={cn(
        'flex min-h-11.25 items-center justify-between',
        'gap-5 border-b px-3 py-1.5',
        'narrow:flex-wrap narrow:gap-0.5 narrow:px-2.5 narrow:pt-1 narrow:pb-2'
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-0.75 narrow:min-h-8 narrow:w-full">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Back"
          disabled={!canGoBack}
          onClick={() => {
            return onTravel(-1);
          }}
        >
          <ArrowLeft size={15} />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Forward"
          disabled={!canGoForward}
          onClick={() => {
            return onTravel(1);
          }}
        >
          <ArrowRight size={15} />
        </Button>
        <ToolbarStatus
          busy={busy}
          error={error}
          section={section}
          trail={trail}
          onCancelOpening={onCancelOpening}
          onDismissError={onDismissError}
          onSelectStep={onSelectStep}
        />
      </div>
      <SearchForm busy={busy} search={search} />
    </div>
  );
};
