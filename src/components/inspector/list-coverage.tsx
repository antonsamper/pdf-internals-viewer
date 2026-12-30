import type { ComponentProps } from 'react';

import { Disclosure } from '@/components/inspector/disclosure';
import { FileNote } from '@/components/inspector/file-note';

/** What a results list checks and leaves out, for any file. Notes about the open file stay outside it, where they always show. */
export const ListCoverage = (props: Omit<ComponentProps<typeof Disclosure>, 'label'>) => {
  return <Disclosure label="What this list covers" {...props} />;
};

export const RecoveredNote = () => {
  return <FileNote>Structure was recovered. The inspected object set may be incomplete.</FileNote>;
};
