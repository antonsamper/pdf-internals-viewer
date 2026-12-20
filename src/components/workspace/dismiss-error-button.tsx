import { X } from 'lucide-react';

import { Button } from '@/components/ui/button';

export const DismissErrorButton = ({ onDismiss }: { onDismiss: () => void }) => {
  return (
    <Button variant="ghost" size="icon-sm" className="narrow:tap-area" aria-label="Dismiss error" onClick={onDismiss}>
      <X size={14} />
    </Button>
  );
};
