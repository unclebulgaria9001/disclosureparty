#!/usr/bin/env python3
"""
Build the plain-language summary pages for the 2026 UAP file releases.

Reads:
  dist/uap-2026/files.json       the index of all 602 released items
  dist/uap-2026/summaries.json   the summary text for each item, keyed by id

Writes:
  dist/uap-2026/summaries/<id>.md         one page per item
  dist/uap-2026/summaries/release-NN.md   one list page per release
  dist/uap-2026/files.json                fills "places", "tags", "verdict" and "events" only
                                          ("events" are the titles of the chronology entries
                                          that link the item)

Run from the top folder of the repository:
  python tools/build_uap_2026.py            build everything
  python tools/build_uap_2026.py --relink   also rewrite the summary links in
                                            dist/chronology.md to SUMMARY_LINK

The address used for links to a summary page is set in ONE place, SUMMARY_LINK
below. Change it there, then run with --relink.
"""
import json
import re
import sys
from pathlib import Path
from urllib.parse import quote

ROOT = Path(__file__).resolve().parent.parent
UAP = ROOT / "dist" / "uap-2026"
SUMDIR = UAP / "summaries"

# The one place that decides how a summary page is linked from the chronology.
SUMMARY_LINK = "https://github.com/unclebulgaria9001/disclosureparty/blob/main/dist/uap-2026/summaries/{id}.md"
LIST_LINK = "https://github.com/unclebulgaria9001/disclosureparty/blob/main/dist/uap-2026/summaries/release-{release}.md"

MONTHS = ["January", "February", "March", "April", "May", "June", "July",
          "August", "September", "October", "November", "December"]
TYPE_WORDS = {"pdf": "document", "video": "video", "image": "picture", "audio": "sound recording"}
VERDICT_WORDS = {"finding": "Finding", "claim only": "Claim only", "no verdict": "No verdict"}

CATEGORY_TAGS = {"MilitaryEncounters", "CivilianSightings", "ScientificStudies", "FOIARelease",
                 "LeaksDeclass", "SpaceSatellite", "UnderwaterUSO", "CrashRetrievals", "AbductionCEIII",
                 "LegislationPolicy", "WhistleblowerDisclosures", "HistoricalPreModern"}
GEO_TAGS = {"USA", "Canada", "Mexico", "Europe", "UnitedKingdom", "LatinAmerica", "Asia", "MiddleEast",
            "Africa", "Australia", "International", "Antarctica"}
EXTRA_TAGS = {"RadarContact", "VideoEvidence", "PhotoEvidence", "Infrared", "PilotReport", "MultipleWitness",
              "NuclearSite", "FighterIntercept", "Debunked", "OfficialReport", "AARO", "FBI", "CIA", "NASA",
              "DIA", "Navy", "AAWSAP", "ProjectBlueBook", "GroundTrace", "PhysicalEffects", "Drone",
              "HighAltitudeObjects", "WitnessTestimony", "ContractorClaims", "MassSighting"}

FOOTER = ("*How this summary was made: from the government's own description of the item and, for documents, "
          "from reader reports on a machine-read text copy of the scan. Page numbers are those of the scanned "
          "file and were not re-checked against the scan. Videos, pictures and sound recordings were not "
          "viewed or heard; they are described from the official list. A claim is what a witness or writer "
          "said. A finding is what a government agency itself decided after looking into it.*")


def plain_date(iso):
    """2026-05-08 -> 8 May 2026; 1952-07 -> July 1952; 1952 -> 1952."""
    if not iso:
        return ""
    m = re.fullmatch(r"(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?", str(iso))
    if not m:
        return str(iso)
    y, mo, d = m.groups()
    if mo and d:
        return f"{int(d)} {MONTHS[int(mo) - 1]} {y}"
    if mo:
        return f"{MONTHS[int(mo) - 1]} {y}"
    return y


def url(u):
    return quote(u, safe=":/%?=&#+,;@()'!$*~-._")


def original_word(f):
    """Documents and pictures are on war.gov; videos and recordings are on the military media site."""
    return "on dvidshub.net (the official military media site)" if "dvidshub.net" in f["original_url"] else "file on war.gov"


def clean_tags(tags):
    """Keep only known tags, in a steady order, with a category and a place tag."""
    seen = []
    for t in tags or []:
        t = t.lstrip("#").strip()
        if t in CATEGORY_TAGS | GEO_TAGS | EXTRA_TAGS and t not in seen:
            seen.append(t)
    cats = [t for t in seen if t in CATEGORY_TAGS]
    extra = [t for t in seen if t in EXTRA_TAGS]
    geo = [t for t in seen if t in GEO_TAGS]
    if not cats:
        cats = ["FOIARelease"]
    if not geo:
        geo = ["USA"]
    return cats + extra + geo


def cell(text):
    return " ".join(str(text).split()).replace("|", "\\|")


def summary_page(f, s):
    kind = TYPE_WORDS.get(f["type"], f["type"])
    if f["type"] == "pdf" and f.get("pages"):
        kind += f", {f['pages']} pages"
    lines = [f"# {f['id']}: {f['title']}" if f["title"] != f["id"] else f"# {f['id']}", ""]
    lines.append(f"- **Release:** {f['release']} (published {plain_date(f['release_date'])}) - "
                 f"[all files in this release](release-{f['release']}.md)")
    lines.append(f"- **Agency:** {f['agency']}")
    lines.append(f"- **Kind of item:** {kind}")
    if f.get("doc_date"):
        lines.append(f"- **Date of the event or paper:** {plain_date(f['doc_date'])}")
    if s.get("places"):
        lines.append(f"- **Places:** {'; '.join(s['places'])}")
    lines.append(f"- **Original {original_word(f)}:** [{f['id']}]({url(f['original_url'])})")
    if f.get("text"):
        lines.append(f"- **Text copy (machine-read, may be garbled):** [{f['id']}.txt](../text/{quote(f['id'])}.txt)")
    lines += ["", "## What it is", "", s["what"].strip(), "", "## Claims", ""]
    lines += [f"- {c.strip()}" for c in s.get("claims") or []] or ["- None recorded in this item."]
    lines += ["", "## Findings", ""]
    lines += [f"- {c.strip()}" for c in s.get("findings") or []] or ["- None. No agency conclusion is given in this item."]
    if s.get("pages"):
        lines += ["", "## Key pages", ""] + [f"- {p.strip()}" for p in s["pages"]]
    if s.get("events"):
        lines += ["", "## In the chronology", ""] + [f"- {e}" for e in s["events"]]
    note = (s.get("verdict_note") or "").strip()
    lines += ["", "## Verdict", "", f"**{VERDICT_WORDS[s['verdict']]}.** {note}".rstrip(), "", "---", "", FOOTER, ""]
    return "\n".join(lines)


def release_page(release, files, summaries):
    rows = [f for f in files if f["release"] == release]
    date = plain_date(rows[0]["release_date"])
    counts = {}
    for f in rows:
        counts[f["type"]] = counts.get(f["type"], 0) + 1
    parts = ", ".join(f"{n} {TYPE_WORDS[t]}{'s' if n != 1 else ''}" for t, n in sorted(counts.items(), key=lambda x: -x[1]))
    out = [f"# 2026 UAP file release {release} (published {date})", "",
           f"{len(rows)} items: {parts}. Published by the United States Department of War at https://www.war.gov/UFO/.", "",
           "Each row links a plain-language summary and the original (documents and pictures on war.gov, "
           "videos and sound recordings on dvidshub.net, the official military media site). "
           "**Verdict** says whether the item holds an agency finding, only claims, or no verdict.", "",
           "| ID | Title | Kind | Verdict | Original |", "|---|---|---|---|---|"]
    for f in sorted(rows, key=lambda f: f["id"]):
        s = summaries[f["id"]]
        out.append(f"| [{cell(f['id'])}]({quote(f['id'])}.md) | {cell(f['title'])} | {TYPE_WORDS.get(f['type'], f['type'])} "
                   f"| {VERDICT_WORDS[s['verdict']]} | [{'dvidshub.net' if 'dvidshub.net' in f['original_url'] else 'war.gov'}]({url(f['original_url'])}) |")
    out += ["", "---", "", FOOTER, ""]
    return "\n".join(out)


def relink_chronology():
    path = ROOT / "dist" / "chronology.md"
    raw = path.read_bytes().decode("utf-8-sig")
    pat = re.compile(r"\((?:https?://[^)\s]*?/)?(?:dist/)?uap-2026/summaries/(release-)?([^)\s/]+?)\.md\)")

    def swap(m):
        if m.group(1):
            return "(" + LIST_LINK.format(release=m.group(2)) + ")"
        return "(" + SUMMARY_LINK.format(id=m.group(2)) + ")"
    new = pat.sub(swap, raw)
    if new != raw:
        path.write_bytes(("﻿" + new).encode("utf-8"))
    print("chronology links rewritten" if new != raw else "chronology links already current")


def main():
    files_path = UAP / "files.json"
    raw_bytes = files_path.read_bytes()
    crlf = b"\r\n" in raw_bytes  # keep the file's own line endings
    raw = raw_bytes.decode("utf-8").replace("\r\n", "\n")
    files = json.loads(raw)
    summaries = json.loads((UAP / "summaries.json").read_text(encoding="utf-8"))
    missing = [f["id"] for f in files if f["id"] not in summaries]
    if missing:
        sys.exit(f"No summary for {len(missing)} items, for example {missing[:5]}")
    SUMDIR.mkdir(parents=True, exist_ok=True)
    for f in files:
        s = summaries[f["id"]]
        if s["verdict"] not in VERDICT_WORDS:
            sys.exit(f"{f['id']}: verdict must be one of {list(VERDICT_WORDS)}")
        (SUMDIR / f"{f['id']}.md").write_text(summary_page(f, s), encoding="utf-8", newline="\n")
        f["places"] = list(s.get("places") or [])
        f["tags"] = clean_tags(s.get("tags"))
        f["verdict"] = s["verdict"]
        f["events"] = list(s.get("events") or [])
    for release in sorted({f["release"] for f in files}):
        (SUMDIR / f"release-{release}.md").write_text(release_page(release, files, summaries), encoding="utf-8", newline="\n")
    indent = 1 if raw.startswith("[\n {") else 2
    text = json.dumps(files, indent=indent, ensure_ascii="\\u" in raw)
    text += "\n" if raw.endswith("\n") else ""
    files_path.write_bytes((text.replace("\n", "\r\n") if crlf else text).encode("utf-8"))
    print(f"{len(files)} summary pages and {len({f['release'] for f in files})} release pages written")
    if "--relink" in sys.argv:
        relink_chronology()


if __name__ == "__main__":
    main()
