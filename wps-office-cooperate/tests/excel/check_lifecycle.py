#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Excel collaboration lifecycle regression (DOC_CLOSED, finish, close, save-as, quit)."""
import json
import os
import subprocess
import sys
import time
from pathlib import Path

import openpyxl

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(__file__).resolve().parents[2]
EXCEL = ROOT / "scripts" / "excel.ps1"
WORK = ROOT / ".tmp"
A = WORK / "excel-lifecycle-a.xlsx"
B = WORK / "excel-lifecycle-b.xlsx"
C = WORK / "excel-lifecycle-c.xlsx"
D = WORK / "excel-lifecycle-d.xlsx"
F = WORK / "excel-lifecycle-f.xlsx"
G = WORK / "excel-lifecycle-g.xlsx"
STRANGER = WORK / "excel-lifecycle-stranger.xlsx"
COM_PS = WORK / "excel-lifecycle-com.ps1"
TAG = "〔AI接管中〕"

COM_SCRIPT = """param([string]$Action, [string]$ProgId, [string]$Path)
$ErrorActionPreference = 'Stop'
$app = [System.Runtime.InteropServices.Marshal]::GetActiveObject($ProgId)
$full = [System.IO.Path]::GetFullPath($Path)
if ($Action -eq 'open') {
  $null = $app.Workbooks.Open($full)
} else {
  foreach ($w in $app.Workbooks) { if ([string]$w.FullName -eq $full) { $w.Close($false) } }
}
"""


def run(*args, timeout=300):
    p = subprocess.run(
        ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(EXCEL), *map(str, args)],
        capture_output=True, timeout=timeout,
    )
    out = p.stdout.decode("utf-8", "replace").strip()
    try:
        return json.loads(out)
    except ValueError:
        raise SystemExit("not JSON from excel %s: %s / %s"
                         % (args[0], out[:400], p.stderr.decode("utf-8", "replace")[:400]))


def raw_com(action, path, progid="KET.Application"):
    if not COM_PS.exists():
        COM_PS.write_text(COM_SCRIPT, encoding="utf-8")
    subprocess.run(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(COM_PS),
                    "-Action", action, "-ProgId", progid, "-Path", str(path)],
                   capture_output=True, timeout=120, check=(action == "open"))


def check(label, cond, detail=""):
    print(("  PASS  " if cond else "  FAIL  ") + label + (("  <- " + str(detail)) if detail else ""))
    return bool(cond)


def build(path):
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Data"
    ws["A1"] = "k"
    ws["B1"] = "v"
    ws["A2"] = "x"
    ws["B2"] = 1
    wb.save(path)


def status_for(path):
    books = (run("status").get("result") or {}).get("workbooks") or []
    want = os.path.normcase(os.path.abspath(str(path)))
    for b in books:
        try:
            if os.path.normcase(os.path.abspath(str(b.get("path", "")))) == want:
                return b
        except Exception:
            pass
    return {}


def cleanup():
    for path in (A, B, C, D, F, G, STRANGER):
        try:
            run("close", "-Doc", str(path), "-Discard")
        except Exception:
            pass
        try:
            raw_com("close", path)
        except Exception:
            pass
        try:
            if path.exists():
                path.unlink()
        except OSError:
            pass
    try:
        if COM_PS.exists():
            COM_PS.unlink()
    except OSError:
        pass


def main():
    WORK.mkdir(exist_ok=True)
    cleanup()
    ok = True
    try:
        # G is a SaveAs destination. Pre-creating it prompts for overwrite in WPS.
        if G.exists():
            raise RuntimeError("save-as destination still exists after cleanup")
        for p in (A, B, C, D, F, STRANGER):
            build(p)

        print("== E1 open A and B, B has unsaved content ==")
        r = run("open", "-Doc", str(A))
        ok &= check("open A", r.get("ok"), r)
        r = run("open", "-Doc", str(B))
        ok &= check("open B (active)", r.get("ok"), r)
        r = run("write", "-Doc", str(B), "-Sheet", "Data", "-Cell", "B2", "-Value", 99)
        ok &= check("B gets an unsaved write", r.get("ok"), r)
        b_before = status_for(B)
        ok &= check("B is unsaved", b_before.get("saved") is False, b_before)
        ok &= check("B caption is hinted", TAG in str(b_before.get("caption", "")), b_before.get("caption"))

        print("== E2 user closes A, later command returns DOC_CLOSED without reopening ==")
        raw_com("close", A)
        time.sleep(0.8)
        r = run("write", "-Doc", str(A), "-Sheet", "Data", "-Cell", "B2", "-Value", 5)
        ok &= check("write to closed A fails with DOC_CLOSED", r.get("ok") is False and (r.get("error") or {}).get("code") == "DOC_CLOSED", r)
        ok &= check("A was not reopened", not status_for(A), status_for(A))
        b_after = status_for(B)
        ok &= check("B still open and unsaved", bool(b_after) and b_after.get("saved") is False, b_after)
        ok &= check("B caption unchanged", str(b_after.get("caption", "")) == str(b_before.get("caption", "")),
                    (b_before.get("caption"), b_after.get("caption")))

        print("== E3 finish -Doc A skips without touching B ==")
        r = run("finish", "-Doc", str(A), "-Quiet")
        res = r.get("result") or {}
        ok &= check("finish reports skipped", r.get("ok") and res.get("skipped") is True and res.get("reason") == "DOC_CLOSED", r)
        ok &= check("finish did not reopen A", not status_for(A), status_for(A))
        b_after = status_for(B)
        ok &= check("finish did not clear B's hint", b_after.get("hinted") is True, b_after)

        print("== E4 explicit reopen A works ==")
        r = run("open", "-Doc", str(A), "-NoHint")
        ok &= check("explicit reopen A", r.get("ok"), r)
        r = run("read", "-Doc", str(A), "-Sheet", "Data", "-Range", "A1:B2")
        ok &= check("read A after reopen", r.get("ok"), r)
        run("close", "-Doc", str(A), "-Discard")

        print("== E5 close guards: -Save / -Discard are explicit ==")
        ok &= check("open C", run("open", "-Doc", str(C), "-NoHint").get("ok"))
        ok &= check("C gets an unsaved write", run("write", "-Doc", str(C), "-Sheet", "Data", "-Cell", "B2", "-Value", 7).get("ok"))
        r = run("close", "-Doc", str(C))
        ok &= check("close without flags refuses unsaved", r.get("ok") is False and (r.get("error") or {}).get("code") == "UNSAVED", r)
        ok &= check("C stays open after refusal", bool(status_for(C)))
        r = run("close", "-Doc", str(C), "-Save", "-Discard")
        ok &= check("close with both -Save and -Discard is BAD_ARGS", r.get("ok") is False and (r.get("error") or {}).get("code") == "BAD_ARGS", r)
        r = run("close", "-Doc", str(C), "-Save")
        ok &= check("close -Save succeeds", r.get("ok"), r)
        ok &= check("C is closed", not status_for(C))
        ok &= check("reopen C after -Save", run("open", "-Doc", str(C), "-NoHint").get("ok"))
        run("close", "-Doc", str(C), "-Discard")

        ok &= check("open D", run("open", "-Doc", str(D), "-NoHint").get("ok"))
        ok &= check("D gets an unsaved write", run("write", "-Doc", str(D), "-Sheet", "Data", "-Cell", "B2", "-Value", 8).get("ok"))
        r = run("close", "-Doc", str(D), "-Discard")
        res = r.get("result") or {}
        ok &= check("close -Discard succeeds and reports discarded", r.get("ok") and res.get("discarded") is True, r)
        ok &= check("D is closed", not status_for(D))

        print("== E6 quit refuses unsaved / non-task workbooks ==")
        # quit is called only to assert refusal; cleanup never uses it.
        r = run("quit")
        ok &= check("quit refused while B is unsaved", r.get("ok") is False and (r.get("error") or {}).get("code") == "QUIT_REFUSED", r)
        ok &= check("B still open after refused quit", bool(status_for(B)))
        # Keep the COM instance alive until the outside file has been opened.
        raw_com("open", STRANGER)
        time.sleep(0.5)
        if not status_for(STRANGER):
            raise RuntimeError("untracked fixture was not opened")
        run("close", "-Doc", str(B), "-Discard")
        ok &= check("B closed explicitly", not status_for(B))
        if not check("untracked fixture present before quit", bool(status_for(STRANGER))):
            raise RuntimeError("untracked fixture missing before quit")
        r = run("quit")
        ok &= check("quit refused with an untracked workbook open", r.get("ok") is False and (r.get("error") or {}).get("code") == "QUIT_REFUSED", r)
        ok &= check("stranger still open after refused quit", bool(status_for(STRANGER)))
        raw_com("close", STRANGER)
        time.sleep(0.5)

        print("== E7 save-as migrates the attachment marker ==")
        ok &= check("open F", run("open", "-Doc", str(F), "-NoHint").get("ok"))
        r = run("save", "-Doc", str(F), "-As", str(G))
        ok &= check("save F as G", r.get("ok"), r)
        raw_com("close", G)
        time.sleep(0.8)
        r = run("read", "-Doc", str(G), "-Sheet", "Data", "-Range", "A1:B2")
        ok &= check("closed renamed G returns DOC_CLOSED", r.get("ok") is False and (r.get("error") or {}).get("code") == "DOC_CLOSED", r)
        ok &= check("explicit reopen G works", run("open", "-Doc", str(G), "-NoHint").get("ok"))
        run("close", "-Doc", str(G), "-Discard")
    finally:
        cleanup()

    print("RESULT:", "ALL PASS" if ok else "FAILURES PRESENT")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
