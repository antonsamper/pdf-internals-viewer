import type { ComponentProps } from 'react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/**
 * An outline button that ignores clicks while it's busy. A disabled one would lose focus, and so would one that lets the pointer through, as
 * the second click of a double-click would land on the card.
 */
export const BusyButton = ({
  busy,
  className,
  onClick,
  ...props
}: Omit<ComponentProps<typeof Button>, 'aria-disabled' | 'onKeyDown' | 'variant'> & { busy: boolean }) => {
  return (
    <Button
      {...props}
      variant="outline"
      className={cn(
        // Busy, it looks the same under the pointer and when pressed.
        'aria-disabled:hover:bg-background aria-disabled:active:not-aria-[haspopup]:translate-y-0 dark:aria-disabled:hover:bg-input/30',
        className
      )}
      aria-disabled={busy || undefined}
      onClick={busy ? undefined : onClick}
      onKeyDown={(event) => {
        // Enter repeats while it's held, and would click again each time the button stops being busy.
        if (event.key === 'Enter' && event.repeat) {
          event.preventDefault();
        }
      }}
    />
  );
};
