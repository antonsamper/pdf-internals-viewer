import type { PdfDocumentInfo } from './types.ts';

import { saslPrep } from './saslprep.ts';

export type PreparedPasswordForm = NonNullable<PdfDocumentInfo['preparedPassword']>;

/**
 * Puts a password in the form a file expects when the typed one doesn't unlock it. Revisions 2 to 4 get NFC, which gives a
 * decomposed accented letter its Latin-1 byte and leaves every Latin-1 character as it is. NFKC, which SASLprep uses,
 * would turn "²" into "2". Returns `undefined` when SASLprep prohibits the password.
 */
export const preparePassword = (password: string, form: PreparedPasswordForm) => {
  return form === 'nfc' ? password.normalize('NFC') : saslPrep(password);
};
