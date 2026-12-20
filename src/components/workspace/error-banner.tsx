import { Notice } from '@/components/inspector/notes';

import { DismissErrorButton } from './dismiss-error-button';

export const ErrorBanner = ({ message, onDismiss }: { message: string; onDismiss: () => void }) => {
  return (
    <Notice className="items-center justify-between" role="alert">
      <span>{message}</span>
      <DismissErrorButton onDismiss={onDismiss} />
    </Notice>
  );
};
