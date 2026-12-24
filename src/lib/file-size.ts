/** "1 byte" or "1,024 bytes". */
export const byteLabel = function byteLabel(bytes: number): string {
  return `${bytes.toLocaleString()} ${bytes === 1 ? 'byte' : 'bytes'}`;
};

export const fileSize = function fileSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }

  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KiB`;
  }

  return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
};

/**
 * What a download's size line says when the file leaves out a cut-off last row, or `undefined` when it doesn't or its size isn't known
 * yet. `note` says how much is left out, and `stored` is the stream's size in the PDF, for a line that gives it.
 */
export const cutRowDownloadText = function cutRowDownloadText(
  bytes: number | undefined,
  note: string | undefined,
  stored?: number
): string | undefined {
  if (bytes === undefined || !note) {
    return undefined;
  }

  return `Download: ${fileSize(bytes)}, without the cut-off last row${stored === undefined ? '' : ` · In PDF: ${fileSize(stored)}`}. ${note}`;
};
