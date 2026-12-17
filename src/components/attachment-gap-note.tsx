import type { ComponentProps } from 'react';

import { ReferenceButton } from '@/components/inspector/reference-button';
import { MAX_DOWNLOAD_ENTRIES } from '@/lib/pdf/limits';
import { cn } from '@/lib/utils';

/** Objects named in the note before it counts the rest. */
const GAP_OBJECTS_SHOWN = 5;

export const AttachmentNote = ({ className, ...props }: ComponentProps<'p'>) => {
  return <p className={cn('mb-3 text-xs leading-relaxed text-muted-foreground', className)} {...props} />;
};

/** Says which objects the attachment scan couldn't read in full, so the attachment list may be short. */
export const AttachmentGapNote = ({ gaps, onNavigate }: { gaps: string[]; onNavigate: (id: string) => void }) => {
  const shown = gaps.slice(0, GAP_OBJECTS_SHOWN);
  const more = gaps.length - shown.length;
  const one = gaps.length === 1;

  return (
    <AttachmentNote role="note">
      Attachments may be missing. {one ? 'Part of object' : 'Parts of objects'}{' '}
      {shown.map((id, index) => {
        return (
          <span key={id}>
            {index > 0 && (index === shown.length - 1 && !more ? ' and ' : ', ')}
            <ReferenceButton
              onClick={() => {
                return onNavigate(id);
              }}
            >
              {id} obj
            </ReferenceButton>
          </span>
        );
      })}
      {more > 0 && ` and ${more.toLocaleString('en-US')} more`} {one ? 'is' : 'are'} past the inspection limit, and files stored there
      directly aren't listed.
    </AttachmentNote>
  );
};

/**
 * Says the download index stopped at its row limit, so attachments and fonts found after it aren't listed. The limit is document-wide, so
 * the text names the file, not the object it shows beside. Its parent sets the style.
 */
export const DownloadLimitText = () => {
  return (
    <>
      Downloads may be missing from this file. The download list stops at {MAX_DOWNLOAD_ENTRIES.toLocaleString('en-US')} entries, and
      attachments and fonts found after that aren't listed.
    </>
  );
};
