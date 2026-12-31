import type { ComponentProps, ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable';
import { cn } from '@/lib/utils';

import { focusObjectList, focusShownPane, scrollOpenedView } from './focus-targets';
import { usePressFocus } from './use-press-focus';
import { useSteadyScroll } from './use-steady-scroll';

const PANES = ['explorer', 'inspector', 'bytes'] as const;

const PaneSwitcher = ({ shown, onShow }: { shown: string; onShow: (pane: string) => void }) => {
  return (
    <nav
      className={cn(
        'flex gap-1.25 border-b px-3 py-1.25',
        // Beside the search, which comes just before these buttons in the toolbar.
        'low:min-w600:-mt-11.25 low:min-w600:mb-px low:min-w600:h-11 low:min-w600:self-end low:min-w600:border-b-0 low:min-w600:py-1.5'
      )}
      aria-label="Workspace pane"
    >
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

/** On a narrow screen only the pane named `mobilePane` shows. The others stay on the page, inert and invisible. */
const Pane = ({
  children,
  defaultSize,
  mobilePane,
  name,
  narrow,
  ...limits
}: Pick<ComponentProps<typeof ResizablePanel>, 'defaultSize' | 'maxSize' | 'minSize'> & {
  children: ReactNode;
  mobilePane: string;
  name: (typeof PANES)[number];
  narrow: boolean;
}) => {
  const shown = !narrow || mobilePane === name;

  return (
    <ResizablePanel
      id={name}
      // The library allows touches to pan in one direction only, which also stops pinch zoom.
      className="touch-auto!"
      data-pane={name}
      inert={!shown}
      // Kept on narrow screens too: without it the panes become equal, and after another resize the library restores that when wide.
      defaultSize={defaultSize}
      {...(!narrow && limits)}
    >
      {children}
    </ResizablePanel>
  );
};

/**
 * The library also starts a drag from beside the divider: up to 10px away on a touch screen, or 5px when a mouse is the main
 * pointer. The browser can take a touch on a pane there as a scroll and cancel the drag, so on a device with touch the divider
 * covers that strip itself.
 */
const PaneDivider = () => {
  return <ResizableHandle className="pointer-coarse:after:w-5 any-pointer-coarse:z-1 pointer-fine:any-pointer-coarse:after:w-2.5" />;
};

/**
 * Three resizable panes on wide screens, one switchable pane on narrow ones.
 *
 * Each pane keeps one place in the tree at every width, so a resize or a switch of pane never loses what the visitor chose or
 * typed in it, a running download, the scroll position or keyboard focus. Hidden panes stay laid out, because an element
 * without a size loses its scroll position and can't be scrolled to a new selection.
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
  // A control in one pane can open another, which hides the pane it was in. The buttons above the panes stay.
  // One that opens the explorer leads to its list, whose keys work from the row that has focus.
  const pressFocus = usePressFocus(
    mobilePane,
    () => {
      return focusObjectList() || focusShownPane();
    },
    () => {
      return focusObjectList() || scrollOpenedView();
    }
  );
  const steadyScroll = useSteadyScroll(narrow);
  const view = { mobilePane, narrow };

  return (
    <>
      {narrow && <PaneSwitcher shown={mobilePane} onShow={onMobilePane} />}
      <div className="min-h-0 flex-1" data-workspace={narrow ? 'mobile' : 'desktop'} {...steadyScroll} {...(narrow && pressFocus)}>
        <ResizablePanelGroup
          className={cn('touch-auto!', narrow && 'relative [&>[data-pane]]:absolute [&>[data-pane]]:inset-0 [&>[inert]]:invisible')}
          orientation="horizontal"
          disabled={narrow}
        >
          <Pane key="explorer" {...view} name="explorer" defaultSize="20%" minSize="180px" maxSize="35%">
            {explorer}
          </Pane>
          {!narrow && <PaneDivider key="explorer-handle" />}
          <Pane key="inspector" {...view} name="inspector" defaultSize="43%" minSize="300px">
            {inspector}
          </Pane>
          {!narrow && <PaneDivider key="inspector-handle" />}
          <Pane key="bytes" {...view} name="bytes" defaultSize="37%" minSize="290px">
            {bytes}
          </Pane>
        </ResizablePanelGroup>
      </div>
    </>
  );
};
