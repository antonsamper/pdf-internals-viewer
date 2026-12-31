import { useState } from 'react';

import type { ResourceCategory } from '@/lib/pdf/resource-catalog';

/** The type, search text and order chosen in Resources. The explorer's list follows them, so `onChange` runs when that list changes. */
export const useResourceFilter = (onChange: () => void) => {
  const [category, setCategory] = useState<ResourceCategory>('All');
  const [text, setText] = useState('');
  const [largestFirst, setLargestFirst] = useState(false);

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
    order: {
      change: (next: boolean) => {
        setLargestFirst(next);
        onChange();
      },
      largestFirst,
    },
    reset: () => {
      setCategory('All');
      setText('');
      setLargestFirst(false);
    },
    text,
  };
};

export type ResourceOrder = ReturnType<typeof useResourceFilter>['order'];
