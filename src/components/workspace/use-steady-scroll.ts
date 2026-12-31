import type { UIEvent } from 'react';

import { useLayoutEffect, useRef } from 'react';

import { narrowScreen } from './use-mobile-pane';

/** The resizable panels can take another layout to reach their widths. */
const SETTLING_FRAMES = 2;

/**
 * Keeps the Explorer's and Inspector's scroll positions when the window crosses 900px. The text wraps at several widths on the
 * way to the new layout, and the browser's scroll anchoring adds up those moves, which can scroll a long view tens of
 * thousands of pixels away. Spread the result on the element around the panes. The bytes keep their own place.
 */
export const useSteadyScroll = (narrow: boolean) => {
  const ref = useRef<HTMLDivElement>(null);
  const positions = useRef(new WeakMap<Element, { left: number; top: number }>());
  const settling = useRef(false);

  useLayoutEffect(() => {
    const areas = Array.from(ref.current!.querySelectorAll('[data-pane="explorer"] *, [data-pane="inspector"] *')).filter((element) => {
      // The page list keeps its top row in place instead, because its rows are taller at 900px and below.
      return positions.current.has(element) && !element.matches('[data-keeps-place]');
    });
    const restore = () => {
      for (const area of areas) {
        const { left, top } = positions.current.get(area)!;

        area.scrollTop = top;
        area.scrollLeft = left;
      }
    };

    let frame = 0;
    const settle = (remaining: number) => {
      restore();
      settling.current = remaining > 0;

      if (remaining > 0) {
        frame = requestAnimationFrame(() => {
          settle(remaining - 1);
        });
      }
    };

    settle(SETTLING_FRAMES);

    return () => {
      cancelAnimationFrame(frame);
      settling.current = false;
    };
  }, [narrow]);

  return {
    onScrollCapture: ({ target }: UIEvent) => {
      // From when the window crosses 900px until the panes settle, the browser moves the text, not the visitor. A view without a
      // position yet was scrolled just before that.
      const crossing = settling.current || narrowScreen().matches !== narrow;

      if (target instanceof Element && !(crossing && positions.current.has(target))) {
        positions.current.set(target, { left: target.scrollLeft, top: target.scrollTop });
      }
    },
    ref,
  };
};
