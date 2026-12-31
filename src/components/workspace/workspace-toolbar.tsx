import type { ReactNode } from 'react';

import { ArrowLeft, ArrowRight, TriangleAlert } from 'lucide-react';

import type { ExplorationStep } from '@/lib/pdf/exploration-trail';

import { LoadingMessage } from '@/components/inspector/loading-message';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

import type { Section } from './types';
import type { useDocumentSearch } from './use-document-search';

import { DismissErrorButton } from './dismiss-error-button';
import { ExplorationTrail } from './exploration-trail';
import { focusToolbar, scrollOpenedView } from './focus-targets';
import { SearchForm } from './search-form';
import { usePressFocus } from './use-press-focus';

const OpeningProgress = ({ onCancel }: { onCancel: () => void }) => {
  return (
    <LoadingMessage render={<div />} className="ml-2 p-0 text-xs">
      Opening PDF…{' '}
      <Button variant="ghost" size="xs" className="text-xs narrow:tap-area" onClick={onCancel}>
        Cancel
      </Button>
    </LoadingMessage>
  );
};

/** Two lines at most, so a long message can't grow the toolbar. The Inspector shows the whole reason under Technical details. */
const OpeningError = ({ message, onDismiss }: { message: string; onDismiss: () => void }) => {
  return (
    <div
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
      <DismissErrorButton onDismiss={onDismiss} />
    </div>
  );
};

/**
 * Opening progress, then any error, take the trail's place. A row of their own would move the panes when it came or went,
 * and a click in progress would miss.
 */
const ToolbarStatus = ({
  error,
  opening,
  section,
  trail,
  onCancelOpening,
  onDismissError,
  onSelectStep,
}: {
  error: string | null;
  opening: boolean;
  section: Section;
  trail: ExplorationStep[] | undefined;
  onCancelOpening: () => void;
  onDismissError: () => void;
  onSelectStep: (index: number) => void;
}) => {
  if (opening) {
    return <OpeningProgress onCancel={onCancelOpening} />;
  }

  if (error) {
    return <OpeningError message={error} onDismiss={onDismissError} />;
  }

  return <ExplorationTrail section={section} trail={trail} onSelectStep={onSelectStep} />;
};

const TravelButton = ({
  children,
  enabled,
  label,
  onTravel,
}: {
  children: ReactNode;
  enabled: boolean;
  label: string;
  onTravel: () => void;
}) => {
  // The last step back or forward disables its button. From the toolbar, the next Tab reaches the other one.
  const pressFocus = usePressFocus(String(enabled), focusToolbar, scrollOpenedView);

  return (
    <Button
      variant="ghost"
      size="icon-sm"
      className="narrow:tap-area"
      aria-label={label}
      disabled={!enabled}
      onClick={(event) => {
        pressFocus.onClick(event);
        onTravel();
      }}
    >
      {children}
    </Button>
  );
};

export const WorkspaceToolbar = ({
  busy,
  canGoBack,
  canGoForward,
  error,
  opening,
  search,
  section,
  trail,
  onCancelOpening,
  onDismissError,
  onSelectStep,
  onTravel,
}: {
  /** The workspace is waiting for a new PDF. */
  busy: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  error: string | null;
  /** A file is opening. It can still be under its first check, with the open PDF in place. */
  opening: boolean;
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
      role="group"
      aria-label="Document toolbar"
      className={cn(
        'flex min-h-11.25 items-center justify-between',
        'gap-5 border-b px-3 py-1.5',
        'focus:outline-none',
        'narrow:flex-wrap narrow:gap-0 narrow:px-2.5 narrow:pt-0 narrow:pb-2',
        'narrow:low:pb-0.75'
      )}
      data-document-toolbar=""
      // Takes focus when opening a PDF or dismissing an error removes the focused control, or the last step back or forward
      // disables it. It shows in every phone pane, and Cancel or Dismiss error is next while either is there.
      tabIndex={-1}
    >
      <div className="flex min-w-0 flex-1 items-center gap-0.75 narrow:min-h-11 narrow:basis-full">
        <div className="flex gap-0.75 narrow:gap-4">
          <TravelButton
            label="Back"
            enabled={canGoBack}
            onTravel={() => {
              return onTravel(-1);
            }}
          >
            <ArrowLeft size={15} />
          </TravelButton>
          <TravelButton
            label="Forward"
            enabled={canGoForward}
            onTravel={() => {
              return onTravel(1);
            }}
          >
            <ArrowRight size={15} />
          </TravelButton>
        </div>
        <ToolbarStatus
          error={error}
          opening={opening}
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
