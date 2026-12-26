#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Batch-journal behaviour regression for the Excel side (v1.46).

    python check_journal.py            (or: run_journal.ps1)

write / fill / replace store only the ranges they write as a numbered batch journal. This proves:
  * the journal is small and diff / restore work on exactly those ranges;
  * a human edit made elsewhere after the batch survives `restore -Since <journal>`;
  * restore counts only the cells that really differ;
  * selective restore leaves cells the journal does not cover alone (notInJournal);
  * the full `snapshot` path (whole sheets, extras cleared) is unchanged.

Everything runs on a generated workbook in a temp folder; no user document is opened.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time

import openpyxl

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
WOC = os.path.join(REPO, "scripts", "woc.ps1")
WORK = tempfile.mkdtemp(prefix="woc-journal-")
fails = []


def run(*args, timeout=300):
    cmd = ["powershell", "-NoLogo", "-NoProfile", "-Mta", "-ExecutionPolicy", "Bypass", "-File", WOC] + list(map(str, args))
    p = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout)
    try:
        return json.loads(p.stdout.strip())
    except Exception:
        return {"ok": False, "raw": p.stdout[:400], "stderr": p.stderr[:400]}


def check(name, cond, detail=""):
    print(("PASS " if cond else "FAIL ") + name + (("   " + str(detail)[:220]) if (detail and not cond) else ""))
    if not cond:
        fails.append(name)


def build(path):
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Data"
    ws.append(["a", "b", "c", "d"])
    for i in range(200):
        r = 2 + i
        ws.append([i + 1, "=A%d*2" % r, "s%03d" % (i % 40), round(i * 1.5, 2)])
    other = wb.create_sheet("Other")
    other.append(["k", "v"])
    other.append(["x", 1])
    wb.save(path)


doc = os.path.join(WORK, "journal.xlsx")
build(doc)
items_path = os.path.join(WORK, "items.json")
with open(items_path, "w", encoding="utf-8") as fh:
    json.dump({"items": [
        {"sheet": "Data", "cell": "A2", "value": 999},
        {"sheet": "Data", "range": "C5:D7", "values": [["x1", 1], ["x2", 2], ["x3", 3]]},
        {"sheet": "Data", "cell": "D10", "formula": "=A10+1"},
        {"sheet": "Other", "cell": "B2", "value": 42},
        {"sheet": "Data", "range": "F2:G3", "formula": "=A2+1"},
    ]}, fh)


def values_of(sheet, rng):
    r = run("excel", "read", "-Doc", doc, "-Sheet", sheet, "-Range", rng)
    return (r.get("result") or {}).get("values") or []


def empty(v):
    return v in ("", None)


try:
    check("open", run("excel", "open", "-Doc", doc, "-NoHint").get("ok"))

    # ---- write: journal, diff, a human edit elsewhere, restore
    r = run("excel", "write", "-Doc", doc, "-Items", items_path)
    check("write ok", r.get("ok"), r)
    pre = (r.get("result") or {}).get("preSnapshot") or {}
    check("preSnapshot is a journal", pre.get("format") == "journal", pre)
    check("journal has 5 ranges / 13 cells", pre.get("ranges") == 5 and pre.get("cells") == 13, pre)
    check("preSnapshot is a completed v2 journal", pre.get("version") == 2 and pre.get("completed") is True, pre)
    batch = pre.get("path")
    size = os.path.getsize(batch) if batch and os.path.exists(batch) else -1
    check("journal file is small (< 4 KB)", 0 <= size < 4096, size)
    print("     journal bytes: %s" % size)
    raw_batch = json.load(open(batch, encoding="utf-8"))
    jbook = (raw_batch.get("workbook") or {}).get("path", "")
    check("journal records the workbook identity", os.path.normcase(os.path.abspath(jbook)) == os.path.normcase(os.path.abspath(doc)), raw_batch.get("workbook"))
    entry0 = (raw_batch.get("entries") or [{}])[0]
    check("journal entry has before, after and completed", "formula" in entry0 and "after" in entry0 and entry0.get("completed") is True, entry0)

    r = run("excel", "diff", "-Doc", doc, "-Since", batch)
    res = r.get("result") or {}
    check("diff -Since journal ok", r.get("ok"), r)
    check("diff reports the 13 written cells", res.get("totalChanges") == 13, res.get("totalChanges"))
    check("diff says it is a journal", res.get("format") == "journal", res.get("format"))
    check("nothing was reported as uncaptured", res.get("notCaptured") is None, res.get("notCaptured"))

    check("human edit elsewhere", run("excel", "write", "-Doc", doc, "-Sheet", "Data", "-Cell", "H1", "-Value", "human").get("ok"))

    r = run("excel", "restore", "-Doc", doc, "-Since", batch)
    res = r.get("result") or {}
    check("restore -Since journal ok", r.get("ok"), r)
    check("restore put 13 cells back", res.get("restored") == 13, res.get("restored"))
    check("restore cleared nothing", res.get("cleared") == 0, res.get("cleared"))
    v = values_of("Data", "Data!A1:H12")
    check("A2 back to 1", str(v[1][0]) == "1", v[1][0])
    b2 = v[1][1]
    check("B2 formula recalculated to 2", (isinstance(b2, dict) and str(b2.get("v")) == "2" and b2.get("f") == "=A2*2"), b2)
    check("C5:D7 back to the fixture", str(v[4][2]).startswith("s") and str(v[4][3]) == "4.5", (v[4][2], v[4][3]))
    check("D10 back to its value 12", str(v[9][3]) == "12", v[9][3])
    check("F2:G3 (a multi-cell formula write) empty again", empty(v[1][5]) and empty(v[1][6]) and empty(v[2][5]) and empty(v[2][6]), (v[1][5], v[1][6], v[2][5], v[2][6]))
    check("H1 human edit survived", str(v[0][7]) == "human", v[0][7])
    v = values_of("Other", "Other!A1:B2")
    check("Other!B2 back to 1", str(v[1][1]) == "1", v[1][1])
    res = (run("excel", "diff", "-Doc", doc, "-Since", batch).get("result") or {})
    check("diff after restore is 0", res.get("totalChanges") == 0, res.get("totalChanges"))

    # ---- selective restore against a journal
    r = run("excel", "write", "-Doc", doc, "-Items", items_path)
    batch2 = ((r.get("result") or {}).get("preSnapshot") or {}).get("path")
    r = run("excel", "restore", "-Doc", doc, "-Since", batch2, "-Cells", "Data!A2,Data!Z9")
    res = r.get("result") or {}
    check("selective restore ok", r.get("ok"), r)
    check("selective restored 1 cell", res.get("restored") == 1, res.get("restored"))
    check("Z9 reported as not in the journal", res.get("notInJournal") == ["Data!Z9"], res.get("notInJournal"))
    v = values_of("Data", "Data!A1:D7")
    check("A2 restored selectively", str(v[1][0]) == "1", v[1][0])
    check("C5 still x1 (not listed)", str(v[4][2]) == "x1", v[4][2])
    res = (run("excel", "restore", "-Doc", doc, "-Since", batch2).get("result") or {})
    check("full journal restore puts the other 12 back", res.get("restored") == 12, res.get("restored"))

    # ---- fill
    fill_started = time.time()
    r = run("excel", "fill", "-Doc", doc, "-Sheet", "Data", "-Range", "E2:E201", "-Formula", "=A2+100")
    fill_secs = time.time() - fill_started
    pre3 = (r.get("result") or {}).get("preSnapshot") or {}
    fill_bytes = os.path.getsize(pre3.get("path")) if pre3.get("path") and os.path.exists(pre3.get("path")) else -1
    print("     fill journal bytes: %s, fill command seconds: %.2f" % (fill_bytes, fill_secs))
    check("fill journal covers 200 cells and is completed", pre3.get("format") == "journal" and pre3.get("cells") == 200 and pre3.get("completed") is True, pre3)
    check("fill journal stays small (< 64 KB)", 0 <= fill_bytes < 65536, fill_bytes)
    r = run("excel", "restore", "-Doc", doc, "-Since", pre3.get("path"))
    res = r.get("result") or {}
    check("fill restore puts 200 cells back", r.get("ok") and res.get("restored") == 200, res.get("restored"))
    v = values_of("Data", "Data!E1:E3")
    check("E2 empty again", empty(v[1][0]), v[1][0])
    # The previous restore emptied E51. Refill before testing a conflict.
    r = run("excel", "fill", "-Doc", doc, "-Sheet", "Data", "-Range", "E2:E201", "-Formula", "=A2+100")
    pre3 = (r.get("result") or {}).get("preSnapshot") or {}
    check("fresh conflict journal", r.get("ok") and pre3.get("completed") is True, r)
    e51 = values_of("Data", "Data!E51:E51")[0][0]
    check("E51 has the formula result before conflict", isinstance(e51, dict) and str(e51.get("v")) == "150" and e51.get("f") == "=A51+100", e51)
    # one cell of that range changed by hand afterwards: the whole range is protected
    check("human edit inside the journalled range", run("excel", "write", "-Doc", doc, "-Sheet", "Data", "-Cell", "E50", "-Value", "7").get("ok"))
    r = run("excel", "restore", "-Doc", doc, "-Since", pre3.get("path"))
    res = r.get("result") or {}
    check("range with a manual edit is not overwritten", r.get("ok") and res.get("restored") == 0 and res.get("conflictCount") == 1, res)
    check("conflict names the edited cell", any(c.get("cell") == "E50" for c in (res.get("conflicts") or [])), res.get("conflicts"))
    check("conflicting range is reported as skipped", "Data!E2:E201" in (res.get("skippedRanges") or []), res.get("skippedRanges"))
    v = values_of("Data", "Data!E50:E50")
    check("manual edit E50 survives the conflicted restore", str(v[0][0]) == "7", v[0][0])
    r = run("excel", "restore", "-Doc", doc, "-Since", pre3.get("path"), "-Cells", "Data!E51")
    res = r.get("result") or {}
    check("selective restore still restores an untouched cell", r.get("ok") and res.get("restored") == 1, res)
    check("E51 selective restore is empty again", empty(values_of("Data", "Data!E51:E51")[0][0]))

    # ---- replace
    r = run("excel", "replace", "-Doc", doc, "-Sheet", "Data", "-Column", "c", "-Find", "s0", "-Replace", "S0")
    res = r.get("result") or {}
    pre4 = res.get("preSnapshot") or {}
    check("replace journal", pre4.get("format") == "journal" and res.get("applied") == 200, (pre4, res.get("applied")))
    r = run("excel", "restore", "-Doc", doc, "-Since", pre4.get("path"))
    res = r.get("result") or {}
    check("replace restore puts 200 cells back", r.get("ok") and res.get("restored") == 200, res.get("restored"))
    v = values_of("Data", "Data!C1:C6")
    check("C2 back to s000", str(v[1][0]) == "s000", v[1][0])

    # ---- the full snapshot path is unchanged
    check("full snapshot ok", run("excel", "snapshot", "-Doc", doc).get("ok"))
    check("write after snapshot", run("excel", "write", "-Doc", doc, "-Sheet", "Data", "-Cell", "A3", "-Value", "777").get("ok"))
    res = (run("excel", "diff", "-Doc", doc, "-Since", "last").get("result") or {})
    check("full diff sees the edit and its cascade", res.get("totalChanges", 0) >= 2, res.get("totalChanges"))
    check("full restore ok", run("excel", "restore", "-Doc", doc, "-Since", "last").get("ok"))

    # ---- v2 conflict protection: a later human edit is never overwritten
    r = run("excel", "write", "-Doc", doc, "-Sheet", "Other", "-Cell", "B2", "-Value", 20)
    check("write Other!B2 = 20", r.get("ok"), r)
    conflict_batch = ((r.get("result") or {}).get("preSnapshot") or {}).get("path")
    check("human overwrites Other!B2 = 30", run("excel", "write", "-Doc", doc, "-Sheet", "Other", "-Cell", "B2", "-Value", 30).get("ok"))
    r = run("excel", "restore", "-Doc", doc, "-Since", conflict_batch)
    res = r.get("result") or {}
    check("restore keeps the later human value 30", r.get("ok") and res.get("restored") == 0 and res.get("conflictCount") == 1, res)
    check("conflict report names Other!B2", any(c.get("sheet") == "Other" and c.get("cell") == "B2" for c in (res.get("conflicts") or [])), res.get("conflicts"))
    v = values_of("Other", "Other!B2:B2")
    check("Other!B2 is still 30", str(v[0][0]) == "30", v[0][0])

    # ---- workbook ownership: a journal from A is refused by B (same sheet names)
    other = os.path.join(WORK, "other.xlsx")
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Data"
    ws["A1"] = "keep"
    ws["B2"] = 1
    ws2 = wb.create_sheet("Other")
    ws2["B2"] = 1
    wb.save(other)
    check("other workbook opens", run("excel", "open", "-Doc", other, "-NoHint").get("ok"))
    r = run("excel", "restore", "-Doc", other, "-Since", conflict_batch)
    check("journal from another workbook is refused", r.get("ok") is False and (r.get("error") or {}).get("code") == "JOURNAL_MISMATCH", r)
    r = run("excel", "diff", "-Doc", other, "-Since", conflict_batch)
    check("diff with another workbook's journal is refused", r.get("ok") is False and (r.get("error") or {}).get("code") == "JOURNAL_MISMATCH", r)
    r = run("excel", "read", "-Doc", other, "-Sheet", "Other", "-Range", "Other!B2:B2")
    res = r.get("result") or {}
    actual = (res.get("book") or {}).get("path", "")
    check("readback targets the other workbook", os.path.normcase(actual) == os.path.normcase(other), actual)
    v = res.get("values") or []
    check("other workbook cells untouched", str(v[0][0]) == "1", v[0][0])

    # ---- legacy journal (no identity / no post-write evidence): preview only
    check("write Data!A5 = 123", run("excel", "write", "-Doc", doc, "-Sheet", "Data", "-Cell", "A5", "-Value", 123).get("ok"))
    legacy = os.path.join(WORK, "legacy-journal.json")
    with open(legacy, "w", encoding="utf-8") as fh:
        json.dump({"format": "journal", "taken": "2026-01-01 00:00:00",
                   "meta": {"cmd": "write", "seq": 1, "sheets": ["Data"], "ranges": 1, "cells": 1},
                   "entries": [{"sheet": "Data", "range": "A5", "rows": 1, "cols": 1, "formula": 1}]}, fh)
    r = run("excel", "diff", "-Doc", doc, "-Since", legacy)
    res = r.get("result") or {}
    check("legacy journal is still readable by diff", r.get("ok") and res.get("totalChanges", 0) >= 1, res)
    r = run("excel", "restore", "-Doc", doc, "-Since", legacy)
    res = r.get("result") or {}
    check("legacy journal restore is preview-only", r.get("ok") and res.get("previewOnly") is True and res.get("restored") == 0 and res.get("wouldRestore", 0) >= 1, res)
    check("legacy preview lists reasons", bool(res.get("reasons")), res.get("reasons"))
    v = values_of("Data", "Data!A5:A5")
    check("legacy preview wrote nothing (A5 still 123)", str(v[0][0]) == "123", v[0][0])

    # ---- v2 journal with missing post-write evidence also previews only
    r = run("excel", "write", "-Doc", doc, "-Sheet", "Data", "-Cell", "A6", "-Value", 55)
    fresh = ((r.get("result") or {}).get("preSnapshot") or {}).get("path")
    incomplete = os.path.join(WORK, "incomplete-journal.json")
    jr = json.load(open(fresh, encoding="utf-8"))
    jr["entries"][0]["completed"] = False
    jr["entries"][0].pop("after", None)
    with open(incomplete, "w", encoding="utf-8") as fh:
        json.dump(jr, fh)
    r = run("excel", "restore", "-Doc", doc, "-Since", incomplete)
    res = r.get("result") or {}
    check("incomplete journal restore is preview-only", r.get("ok") and res.get("previewOnly") is True and res.get("restored") == 0, res)
    check("incomplete preview lists reasons", bool(res.get("reasons")), res.get("reasons"))
    v = values_of("Data", "Data!A6:A6")
    check("incomplete preview wrote nothing (A6 still 55)", str(v[0][0]) == "55", v[0][0])

    # Close the two small workbooks before the large-sheet timing check (one workbook in WPS).
    try:
        run("excel", "close", "-Doc", doc, "-Discard")
    except Exception:
        pass
    try:
        run("excel", "close", "-Doc", other, "-Discard")
    except Exception:
        pass

    # ---- large-sheet journal size and timing remain proportional to the written range
    big = os.path.join(WORK, "big.xlsx")
    bw = openpyxl.Workbook()
    bws = bw.active
    bws.title = "Big"
    bws.append(["a", "b"])
    for i in range(1000):
        bws.append([i + 1, (i + 1) * 2])
    bw.save(big)
    check("big workbook opens", run("excel", "open", "-Doc", big, "-NoHint").get("ok"))
    big_started = time.time()
    r = run("excel", "fill", "-Doc", big, "-Sheet", "Big", "-Range", "C2:C1001", "-Formula", "=A2+1")
    big_secs = time.time() - big_started
    prebig = ((r.get("result") or {}).get("preSnapshot") or {})
    big_bytes = os.path.getsize(prebig.get("path")) if prebig.get("path") and os.path.exists(prebig.get("path")) else -1
    print("     big fill journal bytes: %s, command seconds: %.2f" % (big_bytes, big_secs))
    check("big fill journal covers 1000 cells and is completed", r.get("ok") and prebig.get("cells") == 1000 and prebig.get("completed") is True, prebig)
    check("big journal stays proportional (< 128 KB)", 0 <= big_bytes < 131072, big_bytes)
    check("big fill command stays under 60 s", big_secs < 60.0, big_secs)
    r = run("excel", "restore", "-Doc", big, "-Since", prebig.get("path"))
    res = r.get("result") or {}
    check("big fill journal restores 1000 cells", r.get("ok") and res.get("restored") == 1000, res.get("restored"))

    try:
        run("excel", "close", "-Doc", big, "-Discard")
    except Exception:
        pass
finally:
    # An exception before the ordinary close calls must not leave fixtures open.
    for name in ("journal.xlsx", "other.xlsx", "big.xlsx"):
        path = os.path.join(WORK, name)
        if os.path.isfile(path):
            try:
                run("excel", "close", "-Doc", path, "-Discard")
            except Exception as exc:
                print("cleanup warning", name, exc)
    shutil.rmtree(WORK, ignore_errors=True)

print("\n%s (%d failed)" % ("JOURNAL TEST PASS" if not fails else "JOURNAL TEST FAIL: " + ", ".join(fails), len(fails)))
sys.exit(1 if fails else 0)
