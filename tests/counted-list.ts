/** A copy of a list that counts how often its items are read. A search of the whole list counts one read for each item. */
export const countedList = <T>(items: T[]) => {
  let reads = 0;

  return {
    list: new Proxy([...items], {
      get: (target, key, receiver) => {
        if (typeof key === 'string' && /^\d+$/.test(key)) {
          reads++;
        }

        return Reflect.get(target, key, receiver);
      },
    }),
    reads: () => {
      return reads;
    },
  };
};
