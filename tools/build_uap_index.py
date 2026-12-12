#!/usr/bin/env python3
"""Build the search index for uap-files.html from dist/uap-2026/files.json.

Standard library only. Run from the repository root after files.json, text/ or
summaries/ change:

    python tools/build_uap_index.py

Writes (all under dist/uap-2026/search-index/):
  meta.json     every file's details (no full text), with the summary as text,
                and each file's page count, so the page can search titles and
                summaries and show results without downloading the full text.
  words/<xx>.json  the full-text word index, split by the first two letters of
                each word, so a search downloads only the one or two small
                pieces it needs instead of 24 MB of text.
                Each word maps to [[file number, first page it is on, times], ...].

Page breaks in text/<ID>.txt: a form feed character, or a line such as
"--- Page 3 ---", "=== Page 3 ===", "[Page 3]" or "Page 3 of 10".
"""
import json
import re
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "dist" / "uap-2026"
OUT = DATA / "search-index"

PAGE_LINE = re.compile(r"^\s*(?:[-=]{2,}\s*page\s+(\d+).*|\[\s*page\s+(\d+)\s*\]|page\s+(\d+)\s+of\s+\d+)\s*$",
                       re.IGNORECASE | re.MULTILINE)
WORD = re.compile(r"[a-z0-9][a-z0-9'’-]*[a-z0-9]|[a-z0-9]", re.IGNORECASE)
# very common words: searching for them alone finds everything, so they are left out of the index
STOP = set("""a about above after again against all also am an and any are as at be because been before being
below between both but by can could did do does doing down during each few for from further had has have having
he her here hers herself him himself his how i if in into is it its itself just me more most my myself no nor
not now of off on once only or other our ours ourselves out over own same she should so some such than that the
their theirs them themselves then there these they this those through to too under until up very was we were
what when where which while who whom why will with would you your yours yourself yourselves""".split())


def norm(word):
    """Lower case, curly apostrophes made straight, possessive 's dropped."""
    w = word.lower().replace("’", "'")
    return w[:-2] if w.endswith("'s") else w


def words(text):
    for m in WORD.finditer(text):
        w = norm(m.group(0))
        if len(w) >= 2 and w not in STOP and not w.isdigit() or (w.isdigit() and len(w) == 4):
            yield w                                   # keep 4-digit numbers: they are usually years


MARKER = re.compile(r"^=== page (\d+) ===\s*$", re.IGNORECASE | re.MULTILINE)


def split_pages(text):
    """Return a list of page texts (page 1 first).

    The data's own "=== page N ===" lines win when present: document text also
    contains lines like "Page 3 of 10", which are not page breaks there."""
    marks = list(MARKER.finditer(text)) or list(PAGE_LINE.finditer(text))
    if not marks:                                     # page-marker lines win: extracted text has stray form feeds
        return text.split("\f") if "\f" in text else [text]
    pages = [text[:marks[0].start()]] if text[:marks[0].start()].strip() else []
    for i, m in enumerate(marks):
        end = marks[i + 1].start() if i + 1 < len(marks) else len(text)
        pages.append(text[m.end():end])
    return pages


def resolve(value, folder, fid, ext):
    """A field may hold the text itself or a path to a file; returns (text or None, relative path or None)."""
    if isinstance(value, str) and value.strip().endswith(ext) and "\n" not in value:
        rel = value.strip().lstrip("./")
        for pre in ("dist/uap-2026/", "uap-2026/"):          # files.json paths start at dist/
            if rel.startswith(pre):
                rel = rel[len(pre):]
                break
        p = DATA / rel
        return (p.read_text(encoding="utf-8", errors="replace") if p.exists() else None), rel
    if isinstance(value, str) and value.strip():
        return value, None
    p = DATA / folder / f"{fid}{ext}"
    if p.exists():
        return p.read_text(encoding="utf-8", errors="replace"), f"{folder}/{fid}{ext}"
    return None, None


def plain_summary(md):
    """Markdown summary -> plain text for searching and showing (headings, links and emphasis removed)."""
    if not md:
        return ""
    s = re.sub(r"^#+\s*", "", md, flags=re.MULTILINE)
    s = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", s)
    s = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", s)
    s = re.sub(r"[*_`>]+", "", s)
    return re.sub(r"\s+", " ", s).strip()


def main():
    src = DATA / "files.json"
    if not src.exists():
        sys.exit(f"missing {src}")
    raw = json.loads(src.read_text(encoding="utf-8"))
    rows = raw["files"] if isinstance(raw, dict) else raw
    meta, index = [], defaultdict(dict)                 # index[word][file number] = [first page, count]
    missing_text = 0
    for n, r in enumerate(rows):
        fid = str(r.get("id") or n)
        text, text_path = resolve(r.get("text"), "text", fid, ".txt")
        summary, summary_path = resolve(r.get("summary"), "summaries", fid, ".md")
        pages = split_pages(text) if text else []
        if not text:
            missing_text += 1
        for pno, page in enumerate(pages, 1):
            for w in words(page):
                hit = index[w].get(n)
                if hit is None:
                    index[w][n] = [pno, 1]
                else:
                    hit[1] += 1
        keep = {k: r.get(k) for k in ("id", "title", "agency", "release", "release_date", "doc_date", "type",
                                      "original_url", "places", "tags", "verdict", "events",
                                      "top", "top_reason", "top_group") if r.get(k) not in (None, "", [])}
        keep["id"] = fid
        keep["pages"] = r.get("pages") or len(pages) or None
        keep["text_pages"] = len(pages)
        keep["text_path"] = text_path
        keep["summary"] = plain_summary(summary)
        keep["summary_path"] = summary_path
        meta.append(keep)

    OUT.mkdir(parents=True, exist_ok=True)
    words_dir = OUT / "words"
    words_dir.mkdir(exist_ok=True)
    for old in words_dir.glob("*.json"):
        old.unlink()
    shards = defaultdict(dict)
    for w, hits in index.items():
        shards[shard_key(w)][w] = [[f, p, c] for f, (p, c) in sorted(hits.items())]
    for key, part in shards.items():
        (words_dir / f"{key}.json").write_text(json.dumps(part, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    (OUT / "meta.json").write_text(json.dumps({"files": meta, "shards": sorted(shards)}, ensure_ascii=False,
                                              separators=(",", ":")), encoding="utf-8")
    size = sum(p.stat().st_size for p in words_dir.glob("*.json"))
    print(f"{len(meta)} files ({missing_text} without text), {len(index)} words in {len(shards)} pieces, "
          f"{size / 1e6:.1f} MB of word index; largest piece "
          f"{max((p.stat().st_size for p in words_dir.glob('*.json')), default=0) / 1e3:.0f} KB")


def shard_key(w):
    """First two letters or digits of the word; anything else goes in '_'."""
    k = re.sub(r"[^a-z0-9]", "", w[:2])
    return k if len(k) == 2 else (k + "_" if k else "__")


if __name__ == "__main__":
    main()
