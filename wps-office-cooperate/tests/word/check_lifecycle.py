#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Word collaboration lifecycle regression (DOC_CLOSED, finish, close, save-as, quit).

Runs against temporary copies of the committed Word fixture. Never opens a user document
and never calls `quit` for cleanup: only the temporary test copies are closed/removed.
"""
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(__file__).resolve().parents[2]
WORD = ROOT / "scripts" / "word.ps1"
SRC = ROOT / "tests" / "word" / "corpus" / "report-300.pristine.docx"
WORK = ROOT / ".tmp"
A = WORK / "lifecycle-a.docx"
B = WORK / "lifecycle-b.docx"
C = WORK / "lifecycle-c.docx"
D = WORK / "lifecycle-d.docx"
F = WORK / "lifecycle-f.docx"
G = WORK / "lifecycle-g.docx"
STRANGER = WORK / "lifecycle-stranger.docx"
COM_PS = WORK / "lifecycle-com.ps1"
TAG = "〔AI接管中〕"

COM_SCRIPT = """param([string]$Action, [string]$ProgId, [string]$Path)
$ErrorActionPreference = 'Stop'
$app = [System.Runtime.InteropServices.Marshal]::GetActiveObject($ProgId)
$full = [System.IO.Path]::GetFullPath($Path)
if ($Action -eq 'open') {
  $null = $app.Documents.Open($full, $false, $false, $false)
} else {
  foreach ($d in $app.Documents) { if ([string]$d.FullName -eq $full) { $d.Close(0) } }
}
"""


def run(*args, timeout=300):
    p = subprocess.run(
        ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(WORD), *map(str, args)],
        capture_output=True, timeout=timeout,
    )
    out = p.stdout.decode("utf-8", "replace").strip()
    try:
        return json.loads(out)
    except ValueError:
        raise SystemExit("not JSON from word %s: %s / %s"
                         % (args[0], out[:400], p.stderr.decode("utf-8", "replace")[:400]))


def raw_com(action, path, progid="KWPS.Application"):
    if not COM_PS.exists():
        COM_PS.write_text(COM_SCRIPT, encoding="utf-8")
    subprocess.run(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(COM_PS),
                    "-Action", action, "-ProgId", progid, "-Path", str(path)],
                   capture_output=True, timeout=120, check=(action == "open"))


def check(label, cond, detail=""):
    print(("  PASS  " if cond else "  FAIL  ") + label + (("  <- " + str(detail)) if detail else ""))
    return bool(cond)


def status_for(path):
    docs = (run("status").get("result") or {}).get("documents") or []
    want = os.path.normcase(os.path.abspath(str(path)))
    for d in docs:
        try:
            if os.path.normcase(os.path.abspath(str(d.get("path", "")))) == want:
                return d
        except Exception:
            pass
    return {}


def open_clean_copy(dst):
    try:
        shutil.copyfile(SRC, dst)
    except PermissionError:
        raw_com("close", dst)
        time.sleep(0.5)
        shutil.copyfile(SRC, dst)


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
    if not SRC.exists():
        raise SystemExit("corpus missing: %s" % SRC)
    WORK.mkdir(exist_ok=True)
    cleanup()
    ok = True
    try:
        for p in (A, B, C, D, F, G, STRANGER):
            open_clean_copy(p)

        print("== W1 open A and B, B has unsaved content ==")
        r = run("open", "-Doc", str(A))
        ok &= check("open A", r.get("ok"), r)
        r = run("open", "-Doc", str(B))
        ok &= check("open B (active)", r.get("ok"), r)
        r = run("comment", "-Doc", str(B), "-Para", "1", "-Text", "unsaved B edit")
        ok &= check("B gets an unsaved edit", r.get("ok"), r)
        b_before = status_for(B)
        b_text_before = run("read", "-Doc", str(B), "-From", "1", "-Count", "2")
        ok &= check("B is unsaved", b_before.get("saved") is False, b_before)
        ok &= check("B caption is hinted", TAG in str(b_before.get("caption", "")), b_before.get("caption"))

        print("== W2 user closes A, later write to A returns DOC_CLOSED and does not reopen ==")
        raw_com("close", A)
        time.sleep(0.8)
        r = run("comment", "-Doc", str(A), "-Para", "1", "-Text", "must not write")
        ok &= check("write to closed A fails with DOC_CLOSED", r.get("ok") is False and (r.get("error") or {}).get("code") == "DOC_CLOSED", r)
        ok &= check("A was not reopened", not status_for(A), status_for(A))
        b_after = status_for(B)
        ok &= check("B still open", bool(b_after), b_after)
        ok &= check("B still unsaved", b_after.get("saved") is False, b_after)
        ok &= check("B caption unchanged", str(b_after.get("caption", "")) == str(b_before.get("caption", "")), (b_before.get("caption"), b_after.get("caption")))
        b_text_after = run("read", "-Doc", str(B), "-From", "1", "-Count", "2")
        ok &= check("B text unchanged", b_text_after.get("result", {}).get("items") == b_text_before.get("result", {}).get("items"),
                    (b_text_before.get("result", {}).get("items"), b_text_after.get("result", {}).get("items")))

        print("== W3 finish -Doc A skips without fallback or reopen ==")
        r = run("finish", "-Doc", str(A), "-Quiet")
        res = r.get("result") or {}
        ok &= check("finish reports skipped", r.get("ok") and res.get("skipped") is True and res.get("reason") == "DOC_CLOSED", r)
        ok &= check("finish did not reopen A", not status_for(A), status_for(A))
        b_after = status_for(B)
        ok &= check("finish did not clear B's hint", b_after.get("hinted") is True, b_after)

        print("== W4 explicit reopen A works ==")
        r = run("open", "-Doc", str(A), "-NoHint")
        ok &= check("explicit reopen A", r.get("ok"), r)
        r = run("read", "-Doc", str(A), "-Count", "1")
        ok &= check("read A after explicit reopen", r.get("ok"), r)
        run("close", "-Doc", str(A), "-Discard")

        print("== W5 close guards: -Save / -Discard are explicit ==")
        r = run("open", "-Doc", str(C), "-NoHint")
        ok &= check("open C", r.get("ok"), r)
        ok &= check("C gets an unsaved edit", run("comment", "-Doc", str(C), "-Para", "1", "-Text", "close guard").get("ok"))
        r = run("close", "-Doc", str(C))
        ok &= check("close without flags refuses unsaved", r.get("ok") is False and (r.get("error") or {}).get("code") == "UNSAVED", r)
        ok &= check("C stays open after refusal", bool(status_for(C)), status_for(C))
        r = run("close", "-Doc", str(C), "-Save", "-Discard")
        ok &= check("close with both -Save and -Discard is BAD_ARGS", r.get("ok") is False and (r.get("error") or {}).get("code") == "BAD_ARGS", r)
        ok &= check("C still open after BAD_ARGS", bool(status_for(C)))
        r = run("close", "-Doc", str(C), "-Save")
        ok &= check("close -Save succeeds", r.get("ok"), r)
        ok &= check("C is closed", not status_for(C))
        r = run("open", "-Doc", str(C), "-NoHint")
        ok &= check("reopen C after -Save", r.get("ok"), r)
        run("close", "-Doc", str(C), "-Discard")

        r = run("open", "-Doc", str(D), "-NoHint")
        ok &= check("open D", r.get("ok"), r)
        ok &= check("D gets an unsaved edit", run("comment", "-Doc", str(D), "-Para", "1", "-Text", "discard me").get("ok"))
        r = run("close", "-Doc", str(D), "-Discard")
        res = r.get("result") or {}
        ok &= check("close -Discard succeeds and reports discarded", r.get("ok") and res.get("discarded") is True, r)
        ok &= check("D is closed", not status_for(D))

        print("== W6 quit refuses unsaved / non-task documents ==")
        # quit is called only to assert refusal; cleanup never uses it.
        r = run("quit")
        ok &= check("quit refused while B is unsaved", r.get("ok") is False and (r.get("error") or {}).get("code") == "QUIT_REFUSED", r)
        ok &= check("B still open after refused quit", bool(status_for(B)), status_for(B))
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
        ok &= check("quit refused with an untracked document open", r.get("ok") is False and (r.get("error") or {}).get("code") == "QUIT_REFUSED", r)
        ok &= check("stranger still open after refused quit", bool(status_for(STRANGER)), status_for(STRANGER))
        raw_com("close", STRANGER)
        time.sleep(0.5)

        print("== W7 save-as migrates the attachment marker ==")
        r = run("open", "-Doc", str(F), "-NoHint")
        ok &= check("open F", r.get("ok"), r)
        r = run("save", "-Doc", str(F), "-As", str(G))
        ok &= check("save F as G", r.get("ok"), r)
        raw_com("close", G)
        time.sleep(0.8)
        r = run("read", "-Doc", str(G), "-Count", "1")
        ok &= check("closed renamed G returns DOC_CLOSED", r.get("ok") is False and (r.get("error") or {}).get("code") == "DOC_CLOSED", r)
        r = run("open", "-Doc", str(G), "-NoHint")
        ok &= check("explicit reopen G works", r.get("ok"), r)
        run("close", "-Doc", str(G), "-Discard")
    finally:
        cleanup()

    print("RESULT:", "ALL PASS" if ok else "FAILURES PRESENT")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
