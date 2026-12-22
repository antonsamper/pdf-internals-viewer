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
