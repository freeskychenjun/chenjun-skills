#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Large-workbook fixture for timing the Excel side of wps-office-cooperate.

    python make_big.py --out <file.xlsx> [--rows 20000] [--cols 12]

Sheet "Big"  : header + N data rows, one formula column (so snapshot has to keep f as well as v).
Sheet "Small": 30 rows, used as the fixed-cost reference.
"""
import argparse
import datetime

import openpyxl
from openpyxl.utils import get_column_letter


def build(path, rows, cols):
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Big"
    heads = ["id", "date", "site", "value", "level", "note"]
    while len(heads) < cols:
        heads.append("q%d" % (len(heads) - 5))
    heads = heads[:cols]
    ws.append(heads)
    day = datetime.date(2024, 1, 1)
    for i in range(rows):
        r = 2 + i
        row = [i + 1, day + datetime.timedelta(days=i % 900), "S%04d" % (i % 500),
               round(10 + (i % 97) * 0.37, 2), ("low", "medium", "high")[i % 3],
               "n%d" % (i % 7) if i % 5 == 0 else None]
        for k in range(6, cols):
            row.append(round((i % 53) * 1.1 + k, 2))
        row = row[:cols]
        # last column is a formula, like a real sheet with a computed column
        row[cols - 1] = "=D%d*2" % r
        ws.append(row)
    for c in range(1, cols + 1):
        ws.column_dimensions[get_column_letter(c)].width = 12

    sm = wb.create_sheet("Small")
    sm.append(["site", "value", "level", "note"])
    for i in range(30):
        sm.append(["S%02d" % (i + 1), 10 + i, ("low", "medium", "high")[i % 3], "n%d" % (i + 1)])
    wb.save(path)
    print("wrote %s  Big=%d rows x %d cols (%d cells)  Small=30 rows" % (path, rows, cols, rows * cols))


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--out", required=True)
    p.add_argument("--rows", type=int, default=20000)
    p.add_argument("--cols", type=int, default=12)
    a = p.parse_args()
    build(a.out, a.rows, a.cols)


if __name__ == "__main__":
    main()
