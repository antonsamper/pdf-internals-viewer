import type { MouseEvent, ReactNode } from 'react';

import { TriangleAlert } from 'lucide-react';
import { Component } from 'react';

import { ActionButton, ActionRow, LoadAgainButton } from '@/components/inspector/actions';
import { focusInspectorTitle } from '@/components/workspace/focus-targets';
import { AppFileError, loadAdvice } from '@/lib/app-files';
import { cn } from '@/lib/utils';

interface PanelBoundaryProps {
  children: ReactNode;
  /** What failed, as it reads after "Couldn't show": "the explorer", "the Decoded tab". */
  label: string;
  /** A change here, such as another object or section, clears the failure so the new content gets a fresh try. */
  resetKey: string;
  /** Somewhere else to go when trying again fails, such as another tab. */
  moveOn?: { label: string; onClick: (event: MouseEvent) => void };
  /** Set inside a body that already scrolls and has padding, such as a tab panel. */
  inline?: boolean;
}

interface PanelBoundaryState {
  error: unknown;
  failed: boolean;
  resetKey: string;
}

const errorText = (error: unknown) => {
  return error instanceof Error ? error.message || error.name : String(error);
};

const PanelFailure = ({
  error,
  inline,
  label,
  moveOn,
  onRetry,
}: Omit<PanelBoundaryProps, 'children' | 'resetKey'> & { error: unknown; onRetry: () => void }) => {
  const missingFile = error instanceof AppFileError;
  const title = `${missingFile ? "Couldn't load" : "Couldn't show"} ${label}`;

  return (
    <section
      role="alert"
      aria-label={title}
      className={cn(!inline && 'h-full min-h-0 flex-1 overflow-auto p-5.5 max-w480:p-4.5')}
      data-panel-failure=""
    >
      <TriangleAlert size={24} className="text-muted-foreground" aria-hidden="true" />
      <h2 className="mt-3.5 mb-3 text-subheading font-[550]">{title}</h2>
      <p className="mb-3 max-w-[65ch] text-small leading-[1.8] text-muted-foreground">
        {missingFile
          ? loadAdvice(error.gone)
          : 'This view hit an error while showing this file. The rest of the workspace still works, and the error stays in this browser.'}
      </p>
      <details className="my-5 text-small">
        <summary className="cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-3 focus-visible:outline-ring">
          Technical details
        </summary>
        <pre className="mt-2.5 rounded-[5px] bg-muted p-3 [overflow-wrap:anywhere] whitespace-pre-wrap">{errorText(error)}</pre>
      </details>
      <ActionRow>
        {missingFile ? (
          <LoadAgainButton
            gone={error.gone}
            onClick={(event) => {
              onRetry();

              // The button goes away. After a pointer click, the preview takes focus itself once it shows.
              if (event.detail === 0) {
                focusInspectorTitle();
              }
            }}
          />
        ) : (
          <ActionButton onClick={onRetry}>Try again</ActionButton>
        )}
        {moveOn && <ActionButton onClick={moveOn.onClick}>{moveOn.label}</ActionButton>}
      </ActionRow>
    </section>
  );
};

/**
 * Keeps a render error inside one panel, so the rest of the workspace stays mounted. React logs the error through the root's
 * error handlers in `main.tsx`. Children render with no wrapper, so layouts that style direct children are unaffected.
 */
export class PanelBoundary extends Component<PanelBoundaryProps, PanelBoundaryState> {
  state: PanelBoundaryState = { error: undefined, failed: false, resetKey: this.props.resetKey };

  static getDerivedStateFromError(error: unknown): Partial<PanelBoundaryState> {
    return { error, failed: true };
  }

  static getDerivedStateFromProps(props: PanelBoundaryProps, state: PanelBoundaryState): Partial<PanelBoundaryState> | null {
    return props.resetKey === state.resetKey ? null : { error: undefined, failed: false, resetKey: props.resetKey };
  }

  render() {
    if (!this.state.failed) {
      return this.props.children;
    }

    return (
      <PanelFailure
        error={this.state.error}
        inline={this.props.inline}
        label={this.props.label}
        moveOn={this.props.moveOn}
        onRetry={() => {
          this.setState({ error: undefined, failed: false });
        }}
      />
    );
  }
}
