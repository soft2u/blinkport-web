#!/usr/bin/env python3
"""Build a strict static /qr/ bundle and a matching local preview directory."""
from hashlib import sha256
from pathlib import Path
from shutil import copyfile
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

FILES = (
    "index.html",
    "style.css",
    "app.js",
    "transfer-state.js",
    "about.html",
    "story.html",
    "privacy.html",
    "assets/mark.svg",
    "LICENSE",
    "protocol.js",
    "protocol-v2.js",
    "color-qr.js",
    "vendor/qrcode.js",
    "vendor/LICENSE",
    "vendor/PROVENANCE.txt",
)


def main():
    source = Path(__file__).resolve().parent
    output = source / "dist"
    preview = output / "preview" / "qr"
    output.mkdir(exist_ok=True)
    archive = output / "blinkport-web-0.9.zip"
    with ZipFile(archive, "w", compression=ZIP_DEFLATED, compresslevel=9) as bundle:
        for name in FILES:
            contents = (source / name).read_bytes()
            target = preview / name
            target.parent.mkdir(parents=True, exist_ok=True)
            copyfile(source / name, target)
            entry = ZipInfo("qr/" + name, date_time=(2026, 1, 1, 0, 0, 0))
            entry.compress_type = ZIP_DEFLATED
            entry.external_attr = 0o644 << 16
            bundle.writestr(entry, contents)
    with ZipFile(archive) as bundle:
        expected = ["qr/" + name for name in FILES]
        if bundle.namelist() != expected or bundle.testzip() is not None:
            raise RuntimeError("Static archive failed validation")
    print(archive)
    print("SHA256 " + sha256(archive.read_bytes()).hexdigest())
    print(f"Validated {len(FILES)} allowlisted files; preview: {preview.parent}")


if __name__ == "__main__":
    main()
