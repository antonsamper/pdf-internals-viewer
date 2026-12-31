/** Why the preview can't show a document PDFium didn't open, by the engine's error code. Undefined for any other error. */
export const unopenedPreviewMessage = (error: unknown): string | undefined => {
  switch ((error as { code?: unknown } | undefined)?.code) {
    case 'DocPasswordRequired':
      return 'This PDF is locked, so the preview can’t show its pages. If Overview asks for a password, enter it there first.';
    case 'DocOpenFailed':
      return 'The preview couldn’t open this PDF. Chrome uses the same engine, so it probably can’t open the file either. Other readers may.';
    default:
      return undefined;
  }
};
