import { useState } from 'react';

/** The type chosen in All objects. The explorer lists the objects it leaves, so `onChange` runs when that list changes. */
export const useObjectType = (onChange: () => void) => {
  const [type, setType] = useState<string | null>(null);

  return {
    change: (next: string | null) => {
      if (next !== type) {
        setType(next);
        onChange();
      }
    },
    reset: () => {
      setType(null);
    },
    type,
  };
};
