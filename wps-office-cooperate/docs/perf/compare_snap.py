#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Compare two snapshot JSON files cell by cell (ignores the 'taken' timestamp).

    python compare_snap.py old.json new.json
"""
import json
import sys


def load(path):
    with open(path, "r", encoding="utf-8") as fh:
        return json.load(fh)


def main():
    a, b = load(sys.argv[1]), load(sys.argv[2])
    sa = {s["name"]: s for s in a["sheets"]}
    sb = {s["name"]: s for s in b["sheets"]}
    problems = []
    if set(sa) != set(sb):
        problems.append("sheet sets differ: %r vs %r" % (sorted(sa), sorted(sb)))
    total = 0
    for name in sorted(set(sa) & set(sb)):
        x, y = sa[name], sb[name]
        if x["used"] != y["used"]:
            problems.append("%s: used range %r vs %r" % (name, x["used"], y["used"]))
        cx, cy = x["cells"], y["cells"]
        total += len(cx)
        if len(cx) != len(cy):
            problems.append("%s: cell count %d vs %d" % (name, len(cx), len(cy)))
        only_a = set(cx) - set(cy)
        only_b = set(cy) - set(cx)
        if only_a:
            problems.append("%s: %d cells only in old (e.g. %s)" % (name, len(only_a), sorted(only_a)[:5]))
        if only_b:
            problems.append("%s: %d cells only in new (e.g. %s)" % (name, len(only_b), sorted(only_b)[:5]))
        diff = [k for k in cx if k in cy and cx[k] != cy[k]]
        if diff:
            problems.append("%s: %d cells differ in value/formula (e.g. %s: %r vs %r)"
                            % (name, len(diff), diff[0], cx[diff[0]], cy[diff[0]]))
    print("cells compared: %d" % total)
    if problems:
        print("MISMATCH")
        for p in problems:
            print("  " + p)
        return 1
    print("IDENTICAL (sheet names, used ranges, every cell key, every value and formula)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
