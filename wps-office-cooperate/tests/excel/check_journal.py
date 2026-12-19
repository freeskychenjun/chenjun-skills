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

import openpyxl

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
WOC = os.path.join(REPO, "scripts", "woc.ps1")
WORK = tempfile.mkdtemp(prefix="woc-journal-")
fails = []


def run(*args, timeout=300):
    cmd = ["powershell", "-NoLogo", "-NoProfile", "-Mta", "-ExecutionPolicy", "Bypass", "-File", WOC] + list(args)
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
    batch = pre.get("path")
    size = os.path.getsize(batch) if batch and os.path.exists(batch) else -1
    check("journal file is small (< 4 KB)", 0 <= size < 4096, size)
    print("     journal bytes: %s" % size)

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
    r = run("excel", "fill", "-Doc", doc, "-Sheet", "Data", "-Range", "E2:E201", "-Formula", "=A2+100")
    pre3 = (r.get("result") or {}).get("preSnapshot") or {}
    check("fill journal covers 200 cells", pre3.get("format") == "journal" and pre3.get("cells") == 200, pre3)
    r = run("excel", "restore", "-Doc", doc, "-Since", pre3.get("path"))
    res = r.get("result") or {}
    check("fill restore puts 200 cells back", r.get("ok") and res.get("restored") == 200, res.get("restored"))
    v = values_of("Data", "Data!E1:E3")
    check("E2 empty again", empty(v[1][0]), v[1][0])
    # one cell of that range changed by hand afterwards: only that cell is counted
    check("human edit inside the journalled range", run("excel", "write", "-Doc", doc, "-Sheet", "Data", "-Cell", "E50", "-Value", "7").get("ok"))
    res = (run("excel", "restore", "-Doc", doc, "-Since", pre3.get("path")).get("result") or {})
    check("restore counts only the 1 cell that differs", res.get("restored") == 1, res.get("restored"))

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

    run("excel", "close", "-Doc", doc)
finally:
    shutil.rmtree(WORK, ignore_errors=True)

print("\n%s (%d failed)" % ("JOURNAL TEST PASS" if not fails else "JOURNAL TEST FAIL: " + ", ".join(fails), len(fails)))
sys.exit(1 if fails else 0)
