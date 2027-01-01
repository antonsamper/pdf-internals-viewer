/**
 * What the `/P` value of the standard security handler asks readers not to allow, in plain words. From ISO 32000-1 table 22, which
 * numbers the bits from 1. Revision 2 defines bits 3 to 6 only, and they cover what later revisions give bits of their own.
 */
export const restrictions = (permissions: number, revision: number): string[] => {
  const allows = (bit: number) => {
    return (permissions & (1 << (bit - 1))) !== 0;
  };

  const hasLaterBits = revision >= 3;
  const asks: [refused: boolean, words: string][] = [
    [!allows(3), 'Printing'],
    [allows(3) && hasLaterBits && !allows(12), 'Printing at full quality'],
    [!allows(5), 'Copying text and images'],
    // PDF 2.0, which revision 6 belongs to, tells readers to ignore this bit.
    [revision < 6 && !allows(hasLaterBits ? 10 : 5), 'Reading the text with a screen reader'],
    [!allows(4), 'Changing the content'],
    // Bit 4 leaves out what bit 11 controls, so from revision 3 it doesn't allow this.
    [!allows(hasLaterBits ? 11 : 4), 'Adding, rotating or deleting pages'],
    [!allows(6), 'Adding comments'],
    // Bit 6 names forms itself, and bit 9 allows them without it, so either is enough.
    [!allows(6) && !(hasLaterBits && allows(9)), 'Filling in or signing forms'],
  ];

  return asks.flatMap(([refused, words]) => {
    return refused ? [words] : [];
  });
};
