import { createContext, useContext, useReducer, useState } from 'react';

type ObjectNotices = {
  /** Why each row's last download failed. */
  errors: Map<string, string>;
  /** Rows whose error shows in full. */
  expanded: Set<string>;
  /** The row whose executable-file warning is open. */
  warning?: string;
};

/**
 * What the download rows show after a click, by object id, so it outlasts the pane. Crossing 900px builds the pane again, and a phone removes
 * it while another pane shows. Mutable visit-local storage, like ListExpansion.
 */
export type DownloadNotices = Map<string, ObjectNotices>;

export const newDownloadNotices = (): DownloadNotices => {
  return new Map();
};

/** The visit's notices. Without a provider, they last as long as the component that reads them. */
export const DownloadNoticesContext = createContext<DownloadNotices | undefined>(undefined);

const noticesOf = (store: DownloadNotices, objectId: string): ObjectNotices => {
  return store.get(objectId) ?? { errors: new Map(), expanded: new Set() };
};

/** One object's download notices, and ways to change them and rerender. */
export const useDownloadNotices = (objectId: string) => {
  const [local] = useState(newDownloadNotices);
  const store = useContext(DownloadNoticesContext) ?? local;
  const [, rerender] = useReducer((count: number) => {
    return count + 1;
  }, 0);
  const update = (change: (target: ObjectNotices) => void) => {
    const target = noticesOf(store, objectId);

    change(target);
    store.set(objectId, target);
    rerender();
  };

  return {
    ...noticesOf(store, objectId),
    /** `undefined` clears the row's error. Either way, the row's next error starts as one line. */
    setError: (row: string, error: string | undefined) => {
      update((target) => {
        target.expanded.delete(row);

        if (error === undefined) {
          target.errors.delete(row);
        } else {
          target.errors.set(row, error);
        }
      });
    },
    setExpanded: (row: string, expanded: boolean) => {
      update((target) => {
        if (expanded) {
          target.expanded.add(row);
        } else {
          target.expanded.delete(row);
        }
      });
    },
    /** `open` left out toggles from the latest state, so two clicks before a render still close the warning. */
    setWarning: (row: string, open?: boolean) => {
      update((target) => {
        target.warning = (open ?? target.warning !== row) ? row : undefined;
      });
    },
  };
};
