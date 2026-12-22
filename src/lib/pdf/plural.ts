/** "1 byte", "1,024 bytes" or "2 more entries". Pass `words` when adding an "s" to `word` doesn't give the plural. */
export const plural = (value: number, word: string, words = `${word}s`) => {
  return `${value.toLocaleString('en-US')} ${value === 1 ? word : words}`;
};
