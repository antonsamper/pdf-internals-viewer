import type { ReactNode } from 'react';

import { ChevronDown, ChevronRight, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import type { KeptNote } from '@/lib/use-download-notices';

import { cn } from '@/lib/utils';

const FullTextToggle = ({ expanded, label, onToggle }: { expanded: boolean; label: string; onToggle: () => void }) => {
  const Icon = expanded ? ChevronDown : ChevronRight;

  return (
    <button
      type="button"
      className={cn(
        'h-lh shrink-0 rounded-[4px]',
        // The tap area grows upwards, because the next row's controls can start 12px below.
        'narrow:tap-area narrow:before:top-auto narrow:before:bottom-0 narrow:before:left-0 narrow:before:translate-x-0'
      )}
      aria-expanded={expanded}
      aria-label={label}
      onClick={onToggle}
    >
      <Icon aria-hidden="true" size={14} />
    </button>
  );
};

/**
 * One line with a warning icon, in place of a download's size. It starts as one line, the height of the size, because it arrives while the
 * visitor may be pressing a button below, and a click whose press and release straddle a move is lost. A longer text gets a button that
 * shows all of it.
 */
const DownloadLine = ({
  children,
  expanded,
  role,
  toggleLabel,
  onExpandedChange,
}: {
  children: string;
  expanded: boolean;
  role?: 'alert';
  toggleLabel: string;
  onExpandedChange: (expanded: boolean) => void;
}) => {
  const text = useRef<HTMLSpanElement>(null);
  // A text that is already expanded when it mounts was cut off when its button was pressed.
  const [cut, setCut] = useState(expanded);

  useEffect(() => {
    const element = text.current;

    // Expanded text is never cut off, but still needs the button that collapses it.
    if (!element || expanded) {
      return;
    }

    const observer = new ResizeObserver(() => {
      setCut(element.scrollWidth > element.clientWidth);
    });

    observer.observe(element);

    return () => {
      observer.disconnect();
    };
  }, [expanded]);

  return (
    <div className="flex items-start gap-1.25 text-foreground">
      {cut && (
        <FullTextToggle
          expanded={expanded}
          label={toggleLabel}
          onToggle={() => {
            onExpandedChange(!expanded);
          }}
        />
      )}
      <TriangleAlert aria-hidden="true" size={14} className="h-lh shrink-0" />
      <span
        ref={text}
        role={role}
        className={cn('min-w-0', expanded ? '[overflow-wrap:anywhere]' : 'truncate')}
        title={expanded ? undefined : children}
      >
        {children}
      </span>
    </div>
  );
};

interface DownloadLineProps {
  children: string;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
}

const DownloadError = (props: DownloadLineProps) => {
  return <DownloadLine role="alert" toggleLabel="Full error" {...props} />;
};

const DownloadNote = (props: DownloadLineProps) => {
  return <DownloadLine toggleLabel="Full note" {...props} />;
};

/**
 * Keeps the height of a note the visitor expanded while something shorter shows in its place, so the buttons below stay where they are.
 */
export const NoteSpace = ({ children, keptNote }: { children: ReactNode; keptNote: KeptNote | undefined }) => {
  if (!keptNote?.expanded) {
    return children;
  }

  return (
    <div className="grid *:min-w-0 *:[grid-area:1/1]">
      <div className="invisible">
        <DownloadNote expanded onExpandedChange={() => {}}>
          {keptNote.text}
        </DownloadNote>
      </div>
      {children}
    </div>
  );
};

/** Why a download failed, or else the size of one that leaves out some of the stream's data and what it leaves out. */
export const DownloadMessage = ({
  error,
  errorExpanded,
  keptNote,
  note,
  onErrorExpandedChange,
  onNoteChange,
}: {
  error: string | undefined;
  errorExpanded: boolean;
  keptNote: KeptNote | undefined;
  note: string | undefined;
  onErrorExpandedChange: (expanded: boolean) => void;
  onNoteChange: (note: KeptNote) => void;
}) => {
  if (error !== undefined) {
    return (
      <NoteSpace keptNote={keptNote}>
        <DownloadError expanded={errorExpanded} onExpandedChange={onErrorExpandedChange}>
          {error}
        </DownloadError>
      </NoteSpace>
    );
  }

  if (note === undefined) {
    return null;
  }

  return (
    <DownloadNote
      expanded={keptNote?.expanded ?? false}
      onExpandedChange={(expanded) => {
        onNoteChange({ expanded, text: note });
      }}
    >
      {note}
    </DownloadNote>
  );
};
