import type { ComponentProps } from 'react';

import { FileNote } from '@/components/inspector/file-note';
import { cn } from '@/lib/utils';

/** What a results list checks and leaves out, for any file. Notes about the open file stay outside it, where they always show. */
export const ListCoverage = ({
  children,
  className,
  open,
  onOpenChange,
  ...props
}: Omit<ComponentProps<'details'>, 'onToggle' | 'open'> & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) => {
  return (
    <details
      className={cn('my-3 rounded-[5px] border text-small leading-[1.7]', className)}
      open={open}
      onToggle={(event) => {
        // Mounting an open disclosure fires a toggle too.
        if (event.currentTarget.open !== open) {
          onOpenChange(event.currentTarget.open);
        }
      }}
      {...props}
    >
      <summary
        className={cn(
          'cursor-pointer px-3 py-2 narrow:py-3',
          'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'
        )}
      >
        What this list covers
      </summary>
      <div className="px-3 pb-1.5">{children}</div>
    </details>
  );
};

export const RecoveredNote = () => {
  return <FileNote>Structure was recovered. The inspected object set may be incomplete.</FileNote>;
};
