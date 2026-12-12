#!/usr/bin/env python3
"""Package the 2026 UFO files data into one zip for people to download.

Standard library only. Run from anywhere after a new government release has
been added (files.json, text/ and summaries/ updated):

    python tools/package_uap_data.py              # writes build/uap-2026-data.zip
    python tools/package_uap_data.py out.zip      # or a path of your choice

The zip holds dist/uap-2026/files.json, text/ and summaries/ under one folder,
uap-2026-data/, with a short README.txt. The search index is left out: it is
only for the website. Upload the zip as the asset "uap-2026-data.zip" of the
GitHub release "uap-2026-data" (replace the old asset), so the link
https://github.com/unclebulgaria9001/disclosureparty/releases/latest/download/uap-2026-data.zip
keeps working.
"""
import json
import sys
import zipfile
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "dist" / "uap-2026"
TOP = "uap-2026-data"

README = """2026 UFO files data
===================

What is in this folder
- files.json: the list of all {items} items in the US government's 2026 UFO/UAP
  releases: title, agency, release, dates, pages, kind of file, places, tags,
  and the link to the original file.
- text/: the text of the {texts} documents, one .txt file each. Each page starts
  with a line like "=== page 3 ===". The text was read by machine from scans,
  so some of it is garbled.
- summaries/: a plain-language summary of each item ({summaries} .md files),
  plus one list per release.

The original files are not included. They are on war.gov (documents and
pictures) and dvidshub.net (video and audio); files.json links to each one.
Personal email addresses and phone numbers were removed from the text.

How to open it
- files.json opens in any web browser (drag it onto a browser window) or in
  a text editor.
- The .txt and .md files open in Notepad, TextEdit or any text editor.

Search it online: https://unclebulgaria9001.github.io/disclosureparty/uap-files.html
Source: https://github.com/unclebulgaria9001/disclosureparty

Packaged on {today}.
"""


def main():
    out = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "build" / "uap-2026-data.zip"
    out.parent.mkdir(parents=True, exist_ok=True)
    files_json = DATA / "files.json"
    if not files_json.exists():
        sys.exit(f"missing {files_json}")
    raw = json.loads(files_json.read_text(encoding="utf-8"))
    rows = raw["files"] if isinstance(raw, dict) else raw
    texts = sorted((DATA / "text").glob("*.txt"))
    summaries = sorted((DATA / "summaries").glob("*.md"))
    with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        z.writestr(f"{TOP}/README.txt", README.format(items=len(rows), texts=len(texts), summaries=len(summaries),
                                                      today=date.today().isoformat()))
        z.write(files_json, f"{TOP}/files.json")
        for p in texts:
            z.write(p, f"{TOP}/text/{p.name}")
        for p in summaries:
            z.write(p, f"{TOP}/summaries/{p.name}")
    print(f"{out}: {len(rows)} items, {len(texts)} texts, {len(summaries)} summaries, "
          f"{out.stat().st_size / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
