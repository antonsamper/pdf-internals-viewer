import { useEffect, useRef, useState } from 'react';
/** Start bounded work when its row is visible, not for the whole list. `live` also says when it's scrolled away, to drop work not started. */
export const useVisible = function useVisible(live = false) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!ref.current) {
      return;
    }

    const observer = new IntersectionObserver((entries) => {
      const shown = entries.at(-1)?.isIntersecting ?? false;

      setVisible(shown);

      if (shown && !live) {
        observer.disconnect();
      }
    });

    observer.observe(ref.current);

    return () => {
      return observer.disconnect();
    };
  }, [live]);

  return { ref, visible };
};
