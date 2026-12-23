import type { ComponentProps, ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable';
import { cn } from '@/lib/utils';

import { focusPhonePane, scrollOpenedView } from './focus-targets';
import { usePressFocus } from './use-press-focus';

const PANES = ['explorer', 'inspector', 'bytes'] as const;

const PaneSwitcher = ({ shown, onShow }: { shown: string; onShow: (pane: string) => void }) => {
  return (
    <nav className="flex gap-1.25 border-b px-3 py-1.25" aria-label="Workspace pane">
      {PANES.map((pane) => {
        return (
          <Button
            key={pane}
            variant={pane === shown ? 'secondary' : 'ghost'}
            className="text-detail"
            onClick={() => {
              return onShow(pane);
            }}
          >
            {pane === 'bytes' ? 'Original bytes' : pane[0].toUpperCase() + pane.slice(1)}
          </Button>
        );
      })}
    </nav>
  );
};

/** On a narrow screen only the pane named `mobilePane` shows. The others leave the page, unless `keepLaidOut` is set. */
const Pane = ({
  children,
  keepLaidOut = false,
  mobilePane,
  name,
  narrow,
  ...sizes
}: Pick<ComponentProps<typeof ResizablePanel>, 'defaultSize' | 'maxSize' | 'minSize'> & {
  children: ReactNode;
  keepLaidOut?: boolean;
  mobilePane: string;
  name: (typeof PANES)[number];
  narrow: boolean;
}) => {
  const shown = !narrow || mobilePane === name;

  if (!shown && !keepLaidOut) {
    return null;
  }

  return (
    <ResizablePanel
      id={name}
      // The library allows touches to pan in one direction only, which also stops pinch zoom.
      className={cn(narrow && 'touch-auto!')}
      data-pane={name}
      inert={!shown}
      {...(!narrow && sizes)}
    >
      {children}
    </ResizablePanel>
  );
};

/**
 * Three resizable panes on wide screens, one switchable pane on narrow ones.
 *
 * The bytes keep one place in the tree at every width, so a resize or a switch of pane never loses the selected byte, the
 * scroll position or keyboard focus. They stay laid out while another pane covers them, because an element without a size
 * can't be scrolled to a new selection.
 */
export const WorkspaceLayout = ({
  bytes,
  explorer,
  inspector,
  mobilePane,
  narrow,
  onMobilePane,
}: {
  bytes: ReactNode;
  explorer: ReactNode;
  inspector: ReactNode;
  mobilePane: string;
  narrow: boolean;
  onMobilePane: (pane: string) => void;
}) => {
  // A control in one pane can open another, which removes or hides the pane it was in. The buttons above the panes stay.
  const pressFocus = usePressFocus(mobilePane, focusPhonePane, scrollOpenedView);
  const view = { mobilePane, narrow };
  // The explorer and inspector are rebuilt at the new width and restore their saved scroll position. Reflowed in place, it drifts.
  const layout = narrow ? 'narrow' : 'wide';

  return (
    <>
      {narrow && <PaneSwitcher shown={mobilePane} onShow={onMobilePane} />}
      <div className="min-h-0 flex-1" data-workspace={narrow ? 'mobile' : 'desktop'} {...(narrow && pressFocus)}>
        <ResizablePanelGroup
          className={cn(narrow && 'relative touch-auto! [&>[data-pane]]:absolute [&>[data-pane]]:inset-0 [&>[inert]]:invisible')}
          orientation="horizontal"
          disabled={narrow}
        >
          <Pane key={`explorer-${layout}`} {...view} name="explorer" defaultSize="20%" minSize="180px" maxSize="35%">
            {explorer}
          </Pane>
          {!narrow && <ResizableHandle key="explorer-handle" />}
          <Pane key={`inspector-${layout}`} {...view} name="inspector" defaultSize="43%" minSize="300px">
            {inspector}
          </Pane>
          {!narrow && <ResizableHandle key="inspector-handle" />}
          <Pane key="bytes" {...view} name="bytes" defaultSize="37%" minSize="290px" keepLaidOut>
            {bytes}
          </Pane>
        </ResizablePanelGroup>
      </div>
    </>
  );
};
