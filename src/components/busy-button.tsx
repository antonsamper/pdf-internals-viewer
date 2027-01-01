import type { ComponentProps } from 'react';

import { Button } from '@/components/ui/button';

/** Ignores clicks while it's busy. A disabled button would lose focus. */
export const BusyButton = ({
  busy,
  onClick,
  ...props
}: Omit<ComponentProps<typeof Button>, 'aria-disabled' | 'onKeyDown'> & { busy: boolean }) => {
  return (
    <Button
      {...props}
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
