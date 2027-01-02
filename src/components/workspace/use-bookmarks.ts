import { useEffect, useMemo, useRef, useState } from 'react';

import type { SessionBookmark } from '@/components/session-bookmarks';

import { bookmarkLabel, documentBookmarkKey, readBookmarks, writeBookmarks } from '@/lib/pdf/bookmark-storage';

import type { Selection } from './types';

/** The list is in the order of its keys, so a place goes back where it was even after another tab changed the list. */
const insertPlace = (places: SessionBookmark<Selection>[], place: SessionBookmark<Selection>) => {
  return places.concat(place).toSorted((a, b) => {
    return a.key - b.key;
  });
};

/** Session bookmarks for the open document, synchronised across browser tabs. */
export const useBookmarks = () => {
  const [bookmarks, setBookmarks] = useState<SessionBookmark<Selection>[]>([]);
  const activeStorageKey = useRef<string | null>(null);
  const [storageKey, setStorageKey] = useState<string | null>(null);
  const [saved, setSaved] = useState(true);
  // What the last change did. A removed place is held in memory only.
  const [{ removed, restoredKey }, setChange] = useState<{ removed?: SessionBookmark<Selection>; restoredKey?: number }>({});
  /** Undo can be pressed again while the first press waits for the lock. Weak, so it doesn't keep the note in memory. */
  const undone = useRef(new WeakSet<SessionBookmark<Selection>>());
  const rows = useMemo(() => {
    if (removed) {
      return insertPlace(bookmarks, { ...removed, change: 'Removed' });
    }

    return bookmarks.map((place): SessionBookmark<Selection> => {
      return place.key === restoredKey ? { ...place, change: 'Restored' } : place;
    });
  }, [bookmarks, removed, restoredKey]);

  useEffect(() => {
    if (!storageKey) {
      return;
    }

    const sync = (event: StorageEvent) => {
      if (event.key !== storageKey && event.key !== null) {
        return;
      }

      try {
        setBookmarks(readBookmarks(storageKey));
        setSaved(true);
      } catch {
        setSaved(false);
      }
    };

    window.addEventListener('storage', sync);

    return () => {
      return window.removeEventListener('storage', sync);
    };
  }, [storageKey]);

  /** Resolves once the change is saved. */
  const update = async (mutate: (current: SessionBookmark<Selection>[]) => SessionBookmark<Selection>[]) => {
    const key = storageKey;
    const apply = () => {
      if (activeStorageKey.current !== key) {
        return;
      }

      let current = bookmarks;

      if (key && saved) {
        try {
          current = readBookmarks(key);
        } catch {}
      }

      const next = mutate(current);

      setBookmarks(next);
      setSaved(key ? writeBookmarks(key, next) : false);
    };

    // Serialize edits across tabs, reading the latest snapshot inside the lock.
    if (key && navigator.locks) {
      await navigator.locks.request(key, apply);
    } else {
      apply();
    }
  };

  const add = (selection: Selection, pages: string[]) => {
    if (!selection.id && !selection.range) {
      return;
    }

    update((current) => {
      setChange({});

      return current.concat({
        key: (current.at(-1)?.key ?? 0) + 1,
        label: bookmarkLabel(selection, pages),
        note: '',
        selection: { ...selection },
      });
    });
  };

  /** Resolves false when the request was superseded while the key was computed. */
  const load = async (original: Uint8Array<ArrayBuffer>, isCurrent: () => boolean) => {
    try {
      const key = await documentBookmarkKey(original);

      if (!isCurrent()) {
        return false;
      }

      const stored = readBookmarks(key);

      activeStorageKey.current = key;
      setBookmarks(stored);
      setStorageKey(key);
    } catch {
      if (!isCurrent()) {
        return false;
      }

      setSaved(false);
    }

    return true;
  };

  const reset = () => {
    activeStorageKey.current = null;
    setStorageKey(null);
    setSaved(true);
    setBookmarks([]);
    setChange({});
  };

  return {
    add,
    load,
    remove: (key: number) => {
      return update((current) => {
        const place = current.find((bookmark) => {
          return bookmark.key === key;
        });

        if (place) {
          setChange({ removed: place });
        }

        return current.filter((bookmark) => {
          return bookmark.key !== key;
        });
      });
    },
    reset,
    rows,
    saved,
    setNote: (key: number, note: string) => {
      return update((current) => {
        setChange({});

        return current.map((bookmark) => {
          return bookmark.key === key ? { ...bookmark, note } : bookmark;
        });
      });
    },
    undoRemove: () => {
      if (removed && !undone.current.has(removed)) {
        undone.current.add(removed);

        update((current) => {
          // Another tab can have given the key to a place saved since.
          const taken = current.some((bookmark) => {
            return bookmark.key === removed.key;
          });
          const key = taken ? current.at(-1)!.key + 1 : removed.key;

          setChange({ restoredKey: key });

          return insertPlace(current, { ...removed, key });
        });
      }
    },
  };
};
