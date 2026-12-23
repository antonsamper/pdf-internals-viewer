import { ChevronDown, ChevronRight, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { cn } from '@/lib/utils';

const FullErrorToggle = ({ expanded, onToggle }: { expanded: boolean; onToggle: () => void }) => {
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
      aria-label="Full error"
      onClick={onToggle}
    >
      <Icon aria-hidden="true" size={14} />
    </button>
  );
};

/**
 * Why a download failed, in place of its size. It starts as one line, the height of the size, because it arrives while the visitor may be
 * pressing a button below, and a click whose press and release straddle a move is lost. A longer error gets a button that shows all of it.
 */
export const DownloadError = ({
  children,
  expanded,
  onExpandedChange,
}: {
  children: string;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
}) => {
  const text = useRef<HTMLSpanElement>(null);
  // An error that is already expanded when it mounts was cut off when its button was pressed.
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
        <FullErrorToggle
          expanded={expanded}
          onToggle={() => {
            onExpandedChange(!expanded);
          }}
        />
      )}
      <TriangleAlert aria-hidden="true" size={14} className="h-lh shrink-0" />
      <span
        ref={text}
        role="alert"
        className={cn('min-w-0', expanded ? '[overflow-wrap:anywhere]' : 'truncate')}
        title={expanded ? undefined : children}
      >
        {children}
      </span>
    </div>
  );
};
