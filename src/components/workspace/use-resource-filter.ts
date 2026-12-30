import { useState } from 'react';

import type { ResourceCategory } from '@/lib/pdf/resource-catalog';

/** The type and search text chosen in Resources. The explorer lists what they leave, so `onChange` runs when that list changes. */
export const useResourceFilter = (onChange: () => void) => {
  const [category, setCategory] = useState<ResourceCategory>('All');
  const [text, setText] = useState('');

  return {
    category,
    changeCategory: (next: ResourceCategory) => {
      if (next !== category) {
        setCategory(next);
        onChange();
      }
    },
    changeText: (next: string) => {
      if (next !== text) {
        setText(next);
        onChange();
      }
    },
    reset: () => {
      setCategory('All');
      setText('');
    },
    text,
  };
};
