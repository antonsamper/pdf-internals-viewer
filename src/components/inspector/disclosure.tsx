import type { ComponentProps } from 'react';

import { cn } from '@/lib/utils';

/** A bordered disclosure in a pane. The visit keeps whether it is open, so Back finds the pane at the same height. */
export const Disclosure = ({
  children,
  className,
  label,
  name,
  open,
  onOpenChange,
  ...props
}: Omit<ComponentProps<'details'>, 'name' | 'onToggle' | 'open'> & {
  label: string;
  /** What screen readers call it, when the label alone doesn't tell it from others in the pane. It has to start with the label. */
  name?: string;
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
        aria-label={name}
        className={cn(
          'cursor-pointer px-3 py-2 narrow:py-3',
          'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'
        )}
      >
        {label}
      </summary>
      <div className="px-3 pb-1.5">{children}</div>
    </details>
  );
};
