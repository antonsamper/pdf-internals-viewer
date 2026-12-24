/** Whether a page's id is a place in a /Kids array, which ends with the entry's index. An object's id ends with its generation. */
export const isDirectPage = (page: string) => {
  return page.endsWith(']');
};

/**
 * The object a page is written in, when the page is a dictionary directly in a /Kids array. Such a page has no object number, so the
 * page list gives its place instead, such as `2 0 /Kids[1]`, or `6 0 [1]` when the array is an object.
 */
export const directPageOwner = (page: string) => {
  return isDirectPage(page) ? /^(\d+ \d+) /.exec(page)?.[1] : undefined;
};
