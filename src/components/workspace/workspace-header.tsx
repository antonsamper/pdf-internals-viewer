import type { ComponentProps, MouseEvent, ReactNode } from 'react';

import { BookOpen, File as FileIcon, FolderOpen, X } from 'lucide-react';

import type { SitePath } from '@/lib/site-content';

import { ContentHeaderLinks, HeaderLink } from '@/components/content-navigation';
import { SiteHeader } from '@/components/site-header';
import { Button } from '@/components/ui/button';
import { fileSize } from '@/lib/file-size';
import { sitePage } from '@/lib/site-content';
import { cn } from '@/lib/utils';

type FollowLink = (event: MouseEvent<HTMLElement>) => boolean;

const closeLabel = (busy: boolean) => {
  return busy ? 'Cancel opening PDF' : 'Close PDF';
};

/**
 * Header actions shrink to 36px squares of icon only once the header becomes a grid.
 * This stays a class list because it goes on both a `Button` and a `HeaderLink`.
 */
const ACTION_COMPACT = 'max-w600:size-9 max-w600:p-0';

/** A header action's text label, hidden when the action shrinks to its icon. */
const ActionLabel = ({ children }: { children: ReactNode }) => {
  return (
    <span data-action-label="" className="max-w600:hidden">
      {children}
    </span>
  );
};

const PublicPageActions = ({
  busy,
  filename,
  path,
  onClose,
  onFollowLink,
}: {
  busy: boolean;
  filename: string;
  path: SitePath;
  onClose: () => void;
  onFollowLink: FollowLink;
}) => {
  return (
    <>
      <ContentHeaderLinks path={sitePage(path)!.path} onFollowLink={onFollowLink} />
      {filename && (
        <Button
          // The tap area sits off centre, because the menu on the left is closer than the theme button.
          className="narrow:tap-area narrow:before:-left-1.25 narrow:before:translate-x-0"
          variant="ghost"
          size="icon-sm"
          onClick={onClose}
          aria-label={closeLabel(busy)}
          title={closeLabel(busy)}
        >
          <X size={15} aria-hidden="true" />
        </Button>
      )}
    </>
  );
};

const FileName = ({ byteCount, filename }: { byteCount: number; filename: string }) => {
  return (
    <div
      data-filename=""
      className={cn(
        'flex min-w-0 flex-1 items-center gap-2.25',
        'text-small text-muted-foreground',
        'max-w600:col-start-2 max-w600:row-start-1 max-w600:text-detail',
        !filename && 'max-w600:hidden'
      )}
    >
      {filename ? (
        <>
          <FileIcon className="shrink-0 max-w600:hidden" size={14} />
          <span
            className={cn(
              'max-w-[50vw] overflow-hidden text-ellipsis whitespace-nowrap text-foreground',
              'min-w600:narrow:max-w-[25vw]',
              'max-w600:max-w-none'
            )}
            title={filename}
          >
            {filename}
          </span>
          <span className="shrink-0 text-detail narrow:hidden">{fileSize(byteCount)}</span>
        </>
      ) : (
        <span>Local workspace</span>
      )}
    </div>
  );
};

/** The header's Open or Close button. Its tap area grows to the right, because the guide link is closer than the theme button. */
const FileButton = (props: Omit<ComponentProps<typeof Button>, 'className' | 'size'>) => {
  return (
    <Button className={cn(ACTION_COMPACT, 'narrow:tap-area narrow:before:-left-px narrow:before:translate-x-0')} size="sm" {...props} />
  );
};

const OpenButton = (props: Pick<ComponentProps<typeof Button>, 'onClick' | 'variant'>) => {
  return (
    <FileButton aria-label="Open PDF" title="Open PDF (⌘/Ctrl + O), or drop a file anywhere" {...props}>
      <FolderOpen size={15} aria-hidden="true" />
      <ActionLabel>Open PDF</ActionLabel>
    </FileButton>
  );
};

const CloseButton = ({ busy, onClick }: { busy: boolean; onClick: () => void }) => {
  return (
    <FileButton variant="ghost" onClick={onClick} aria-label={closeLabel(busy)} title={closeLabel(busy)}>
      <X size={15} aria-hidden="true" />
      <ActionLabel>{closeLabel(busy)}</ActionLabel>
    </FileButton>
  );
};

const WorkspaceActions = ({
  busy,
  byteCount,
  filename,
  narrow,
  onClose,
  onFollowLink,
  onOpenFile,
}: {
  busy: boolean;
  byteCount: number;
  filename: string;
  narrow: boolean;
  onClose: () => void;
  onFollowLink: FollowLink;
  onOpenFile: () => void;
}) => {
  return (
    <>
      <span className="h-4.75 w-px bg-border max-w600:hidden" />
      <FileName byteCount={byteCount} filename={filename} />
      <div
        className={cn('flex items-center gap-2', 'max-w600:col-start-3 max-w600:row-start-1', 'max-w480:gap-0.5')}
        data-header-actions=""
      >
        <HeaderLink
          // The tap area grows to the left, over the gap beside the filename, because the next button is closer.
          className={cn(ACTION_COMPACT, 'narrow:tap-area narrow:before:-right-px narrow:before:left-auto narrow:before:translate-x-0')}
          href="/guide"
          aria-label="User guide"
          title="User guide"
          onClick={onFollowLink}
        >
          <BookOpen size={15} aria-hidden="true" /> <ActionLabel>User guide</ActionLabel>
        </HeaderLink>
        {/* At 900px and below there is no room for both, and Overview has the action instead. */}
        {!(filename && narrow) && <OpenButton variant={filename ? 'outline' : 'default'} onClick={onOpenFile} />}
        {filename && <CloseButton busy={busy} onClick={onClose} />}
      </div>
    </>
  );
};

export const WorkspaceHeader = ({
  busy,
  byteCount,
  filename,
  narrow,
  path,
  onClose,
  onFollowLink,
  onHome,
  onOpenFile,
}: {
  busy: boolean;
  byteCount: number;
  filename: string;
  narrow: boolean;
  path: SitePath;
  onClose: () => void;
  onFollowLink: FollowLink;
  onHome: () => void;
  onOpenFile: () => void;
}) => {
  return (
    <SiteHeader
      content={path !== '/'}
      href={import.meta.env.BASE_URL}
      onIdentityClick={(event) => {
        if (onFollowLink(event)) {
          onHome();
        }
      }}
    >
      {path !== '/' ? (
        <PublicPageActions busy={busy} filename={filename} path={path} onClose={onClose} onFollowLink={onFollowLink} />
      ) : (
        <WorkspaceActions
          busy={busy}
          byteCount={byteCount}
          filename={filename}
          narrow={narrow}
          onClose={onClose}
          onFollowLink={onFollowLink}
          onOpenFile={onOpenFile}
        />
      )}
    </SiteHeader>
  );
};
