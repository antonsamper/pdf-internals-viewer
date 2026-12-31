Original project-owned PDFs encrypted with independent pypdf 6.14.2.

The script encrypts `public/samples/minimal.pdf`, so run `node scripts/fixtures/generate-samples.mjs` first.
Then regenerate from the repository root with `python3 scripts/fixtures/generate-encryption-fixtures.py`
(requires `pypdf[crypto]==6.14.2`). Python is only a fixture-generation tool.

- `*-empty.pdf`: empty opening password, owner password `owner-secret`, copying restricted.
- `*-password.pdf`: opening password `secret`, owner password `owner-secret`.
- `AES-128-compressed.pdf`: opening password `secret`; encrypted Flate object stream
  appended with an incremental xref stream. Its contained dictionary has
  `/Message (Compressed secret)`. pypdf independently reads it back during generation.
- `AES-128-compressed-catalog.pdf`: built the same way, with the catalogue (8 0), the page tree (9 0)
  and the `/Message` dictionary (10 0) in the object stream, and the xref stream's `/Root` pointing at 8 0.
- `AES-128-password-updated.pdf`: `AES-128-password.pdf` with its page rotated by an incremental save. pypdf
  leaves `/Encrypt` out of the new trailer and writes the page unencrypted.
- `AES-256-saslprep.pdf` (revision 6) and `AES-256-R5-saslprep.pdf` (revision 5): opening password
  `pass\u00a0word` (with a non-breaking space), owner password `owner\u00adsecret` (with a soft hyphen).
  pypdf applies SASLprep, so the files are keyed on `pass word` and `ownersecret`.
- `AES-256-unprepared.pdf`: the same passwords, but the opening password is keyed on its plain
  UTF-8 bytes, as a writer that skips SASLprep would key it.
- `RC4-40-latin1.pdf` (revision 2), `RC4-128-latin1.pdf` (revision 3) and `AES-128-latin1.pdf` (revision 4):
  opening password `café`, owner password `propriétaire`, keyed on their Latin-1 bytes, as pypdf encodes them
  for these revisions.
- `AES-128-utf8.pdf`: the same passwords keyed on their UTF-8 bytes.

The fixtures cover RC4 revisions 2/3, AES revision 4, and AES revisions 5 and 6.
AES-256 fixtures use an unsigned `/P`, exercising the R6 `/Perms` comparison patch
in `scripts/prepare-parser.mjs`, which compares both values as signed 32-bit integers.
All non-compressed fixtures have one page and the title `Encrypted fixture title`.
Random encryption salts/IVs mean regeneration changes the bytes.
