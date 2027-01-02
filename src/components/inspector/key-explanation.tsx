import { Info } from 'lucide-react';
import { useState } from 'react';

import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

/** An icon that explains a dictionary key. Hover and keyboard focus show the text, and a press keeps it until the next one. */
export const KeyExplanation = ({ explanation, name }: { explanation: string; name: string }) => {
  const [shown, setShown] = useState<'briefly' | 'kept' | null>(null);

  return (
    <Tooltip
      open={shown !== null}
      onOpenChange={(open, { reason }) => {
        setShown((current) => {
          if (open) {
            return current ?? 'briefly';
          }

          return current === 'kept' && reason === 'trigger-hover' ? current : null;
        });
      }}
    >
      <TooltipTrigger
        aria-label={`Explain /${name}`}
        // The text is outside the pane while it shows, so screen readers get it from the button, shown or not.
        aria-description={explanation}
        aria-expanded={shown !== null}
        className={cn(
          'inline-flex bg-transparent p-0 text-muted-foreground opacity-70',
          // A 44px area over the end of the key, which never reaches the value. The outer margin keeps room for it. Not `tap-area`:
          // an object can have thousands of icons, and that many positioned areas make WebKit scroll at half the speed.
          'pointer-coarse:my-4 pointer-coarse:before:-my-4 pointer-coarse:before:-mr-3 pointer-coarse:before:-ml-8 pointer-coarse:before:size-11'
        )}
        closeOnClick={false}
        onClick={() => {
          setShown((current) => {
            return current === 'kept' ? null : 'kept';
          });
        }}
      >
        <Info size={12} />
      </TooltipTrigger>
      <TooltipContent>{explanation}</TooltipContent>
    </Tooltip>
  );
};
