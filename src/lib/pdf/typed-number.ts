/** A typed or pasted number such as "324,115", without the commas the app writes between thousands. Other text is only trimmed. */
export const withoutThousandsCommas = (text: string) => {
  return text.trim().replace(/^\d{1,3}(?:,\d{3})+$/, (number) => {
    return number.replaceAll(',', '');
  });
};
