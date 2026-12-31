"""Regenerate original encryption fixtures with independent pypdf 6.14.2.
Requires pypdf[crypto]. Only fixture generation uses Python, never the app.
Run after: node scripts/fixtures/generate-samples.mjs
"""
from pathlib import Path
from io import BytesIO
import re
import zlib
from pypdf.generic import EncodedStreamObject, NameObject, NumberObject
from pypdf import PdfReader, PdfWriter, __version__

assert __version__ == "6.14.2", "Use pinned pypdf 6.14.2 for these fixtures"

root = Path(__file__).resolve().parents[2]
for algorithm in ("RC4-40", "RC4-128", "AES-128", "AES-256"):
    for password in ("", "secret"):
        writer = PdfWriter(clone_from=PdfReader(root / "public/samples/minimal.pdf"))
        writer.add_metadata({"/Title": "Encrypted fixture title"})
        writer.encrypt(password, "owner-secret", algorithm=algorithm,
                       permissions_flag=4294967292 if password else 4294967276)
        name = f"{algorithm}-{'password' if password else 'empty'}.pdf"
        target = root / "tests/fixtures/encryption" / name
        writer.write(target)
        reader = PdfReader(target)
        assert reader.decrypt(password)
        assert len(reader.pages) == 1
        assert reader.metadata.title == "Encrypted fixture title"
        owner = PdfReader(target)
        assert owner.decrypt("owner-secret")


def append_object_stream(objects, root_number):
    """An AES-128 copy of minimal.pdf with an encrypted Flate /ObjStm and an unencrypted incremental xref stream appended.

    objects maps each packed object's number to its source. The packed numbers follow the object stream's, then the
    xref stream takes the next number.
    """
    writer = PdfWriter(clone_from=PdfReader(root / "public/samples/minimal.pdf"))
    writer.encrypt("secret", "owner-secret", algorithm="AES-128")
    base = BytesIO()
    writer.write(base)
    data = base.getvalue()
    previous = int(re.search(rb"startxref\s+(\d+)\s+%%EOF", data).group(1))
    # Find unused IDs rather than relying on writer internals for existing objects.
    first = len(writer._objects) + 1
    assert first == 7  # Minimal input has 5 objects plus the encryption dictionary.
    assert list(objects) == list(range(first + 1, first + 1 + len(objects)))
    header = []
    body = b""
    for number, source in objects.items():
        header.append(f"{number} {len(body)}")
        body += source.encode() + b"\n"
    index = (" ".join(header) + "\n").encode()
    container = EncodedStreamObject()
    container.update({NameObject("/Type"): NameObject("/ObjStm"), NameObject("/Filter"): NameObject("/FlateDecode"), NameObject("/N"): NumberObject(len(objects)), NameObject("/First"): NumberObject(len(index))})
    container._data = zlib.compress(index + body)
    out = BytesIO(data)
    out.seek(0, 2)
    container_offset = out.tell()
    out.write(f"{first} 0 obj\n".encode())
    writer._encryption.encrypt_object(container, first, 0).write_to_stream(out)
    out.write(b"\nendobj\n")
    xref_number = first + 1 + len(objects)
    xref_offset = out.tell()
    rows = [(1, container_offset, 0), *((2, first, i) for i in range(len(objects))), (1, xref_offset, 0)]
    entries = b"".join(bytes([kind]) + value.to_bytes(4, "big") + index.to_bytes(2, "big") for kind, value, index in rows)
    ids = BytesIO()
    writer._ID.write_to_stream(ids)
    out.write(f"{xref_number} 0 obj\n<< /Type /XRef /Size {xref_number + 1} /W [1 4 2] /Index [{first} {len(rows)}] /Prev {previous} /Root {root_number} 0 R /Encrypt {first - 1} 0 R /ID ".encode() + ids.getvalue() + f" /Length {len(entries)} >>\nstream\n".encode() + entries + f"\nendstream\nendobj\nstartxref\n{xref_offset}\n%%EOF\n".encode())
    return out.getvalue()


# This exercises compressed-object decryption and provenance together.
data = append_object_stream({8: "<< /Message (Compressed secret) >>"}, 1)
(root / "tests/fixtures/encryption/AES-128-compressed.pdf").write_bytes(data)
reader = PdfReader(BytesIO(data))
assert reader.decrypt("secret")
assert reader.get_object(8)["/Message"] == "Compressed secret"

# The catalogue and page tree packed in the encrypted object stream, for recovery that has to decrypt it to find them.
data = append_object_stream({
    8: "<< /Type /Catalog /Pages 9 0 R >>",
    9: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    10: "<< /Message (Compressed secret) >>",
}, 8)
(root / "tests/fixtures/encryption/AES-128-compressed-catalog.pdf").write_bytes(data)
reader = PdfReader(BytesIO(data))
assert reader.decrypt("secret")
assert reader.trailer.raw_get("/Root").idnum == 8
assert len(reader.pages) == 1
assert reader.get_object(10)["/Message"] == "Compressed secret"

# An incremental save. pypdf leaves /Encrypt out of the new trailer and writes the changed page unencrypted.
reader = PdfReader(root / "tests/fixtures/encryption/AES-128-password.pdf", password="secret")
writer = PdfWriter(reader, incremental=True)
writer.pages[0].rotate(90)
target = root / "tests/fixtures/encryption/AES-128-password-updated.pdf"
writer.write(target)
saved = target.read_bytes()
original = (root / "tests/fixtures/encryption/AES-128-password.pdf").read_bytes()
assert saved.startswith(original) and b"/Encrypt" not in saved[len(original):]

# AES-256 passwords that SASLprep changes. pypdf prepares the typed password, so each file is keyed on the prepared
# bytes: a non-breaking space becomes a space and a soft hyphen is removed. The unprepared file is keyed on the
# password's plain UTF-8 bytes, as a writer that skips SASLprep would key it.
typed, owner = "pass\u00a0word", "owner\u00adsecret"
for name, algorithm, user_password in (
    ("AES-256-saslprep", "AES-256", typed),
    ("AES-256-R5-saslprep", "AES-256-R5", typed),
    ("AES-256-unprepared", "AES-256", typed.encode()),
):
    writer = PdfWriter(clone_from=PdfReader(root / "public/samples/minimal.pdf"))
    writer.add_metadata({"/Title": "Encrypted fixture title"})
    writer.encrypt(user_password, owner, algorithm=algorithm, permissions_flag=4294967292)
    target = root / "tests/fixtures/encryption" / f"{name}.pdf"
    writer.write(target)
    prepared = isinstance(user_password, str)
    assert PdfReader(target).decrypt(b"pass word") == (1 if prepared else 0)
    assert PdfReader(target).decrypt(typed.encode()) == (0 if prepared else 1)
    assert PdfReader(target).decrypt(b"ownersecret") == 2

# Accented passwords for revisions 2 to 4. pypdf encodes a str password in Latin-1 for these revisions, as writers that
# follow PDFDocEncoding do, so the Latin-1 files are keyed on the passwords' Latin-1 bytes. The UTF-8 file is keyed on
# their UTF-8 bytes, as a writer that encodes every password in UTF-8 would key it.
typed, owner = "café", "propriétaire"
for name, algorithm, encode in (
    ("RC4-40-latin1", "RC4-40", None),
    ("RC4-128-latin1", "RC4-128", None),
    ("AES-128-latin1", "AES-128", None),
    ("AES-128-utf8", "AES-128", "utf-8"),
):
    writer = PdfWriter(clone_from=PdfReader(root / "public/samples/minimal.pdf"))
    writer.add_metadata({"/Title": "Encrypted fixture title"})
    writer.encrypt(typed.encode(encode) if encode else typed, owner.encode(encode) if encode else owner,
                   algorithm=algorithm, permissions_flag=4294967292)
    target = root / "tests/fixtures/encryption" / f"{name}.pdf"
    writer.write(target)
    keyed, other = ("utf-8", "latin-1") if encode else ("latin-1", "utf-8")
    assert PdfReader(target).decrypt(typed.encode(keyed)) == 1
    assert PdfReader(target).decrypt(owner.encode(keyed)) == 2
    assert PdfReader(target).decrypt(typed.encode(other)) == 0
