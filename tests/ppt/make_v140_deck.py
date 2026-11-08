#!/usr/bin/env python3
"""make_v140_deck.py - fixtures for the v1.40 PPT acceptance run (run_v140.ps1).

v1.40 fixes three things, and the fixtures below are built so each fix has a
page that can only pass when the fix is really there:

  v140-deck.pptx   5 pages, 960x540 pt.  Cover (slide 1) has NO page number;
                   slides 2..5 each carry a HAND-PLACED page number - a plain
                   text box in the bottom-right corner (12 pt, digits only,
                   top ~505 pt), NOT the WPS slide-number placeholder.  Before
                   v1.40 every one of those pages was reported twice:
                   "12pt body text (floor 14pt)" (fontsize) + "no visible slide
                   number" (pagenum).  Body text on every page is 18 pt so the
                   deck is clean apart from the page-number question.

  v140-blank.pptx  1 empty page; run_v140.ps1 adds shapes to it to prove that
                   `shape -Fill` really paints (and that `-Type line` now
                   refuses instead of silently drawing an ellipse).

  v140-cover.pptx  1 page shaped like a cover that DOES carry a hand-placed
                   page number: `check` must still report "the cover shows a
                   slide number" (the v1.40 suppression must not swallow it).

Writes v140-meta.json (pure ASCII) so run_v140.ps1 can stay pure ASCII too -
Windows PowerShell 5.1 reads .ps1 files as ANSI, so no Chinese literal may
appear in the driver.

Usage: python make_v140_deck.py --out <dir>
Prints the main deck path on the last line.
"""
import argparse
import json
import os
import shutil
import sys

from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.text import PP_ALIGN
from pptx.util import Pt

# 960 x 540 pt == the 16:9 page the wps-office-cooperate PPT presets use.
PAGE_W = 960.0
PAGE_H = 540.0

NAVY = RGBColor(0x05, 0x3B, 0x58)      # headline ink
INK = RGBColor(0x1F, 0x1E, 0x1E)       # body text (18 pt, above the 14 pt floor)
MUTED = RGBColor(0x59, 0x59, 0x59)     # the hand-placed page number (12 pt grey)

# The page number sits in the footer band: check decides "hand page number" with
# Top >= slide height * 0.75 == 405 pt, so 505 is comfortably inside.
NUM_L = 880.0
NUM_T = 505.0
NUM_W = 60.0
NUM_H = 30.0

# The colours the driver paints onto v140-blank.pptx.
FILL_HEX = "#EDA103"      # gold   -> `shape -Action add -Fill`   (was a white block)
FORMAT_HEX = "#053B58"    # navy   -> `format -Fill`              (same order fix)

# Names the driver gives the two probe shapes (read back by name).
FILL_SHAPE = "v140-fill"
FORMAT_SHAPE = "v140-fmt"

# A blank slide with no page number gets appended during the run (scenario D).
ADDED_SLIDE_AT = 6


def _textbox(slide, name, left, top, width, height, text, size, color,
             align=None, bold=False):
    tb = slide.shapes.add_textbox(Pt(left), Pt(top), Pt(width), Pt(height))
    tb.name = name
    tf = tb.text_frame
    tf.word_wrap = True
    para = tf.paragraphs[0]
    if align is not None:
        para.alignment = align
    run = para.add_run()
    run.text = text
    run.font.size = Pt(size)
    run.font.color.rgb = color
    run.font.bold = bold
    return tb


def _page_number(slide, page_no):
    """A hand-placed page number: plain text box, digits only, 12 pt, footer band."""
    return _textbox(
        slide, "num%d" % page_no, NUM_L, NUM_T, NUM_W, NUM_H,
        str(page_no), 12, MUTED, align=PP_ALIGN.RIGHT,
    )


def _blank_slide(prs):
    return prs.slides.add_slide(prs.slide_layouts[6])   # Blank layout


def _cover(prs):
    slide = _blank_slide(prs)
    _textbox(slide, "head", 80, 120, 800, 80,
             "v1.40 PPT 回归验收", 32, NAVY, bold=True)
    _textbox(slide, "body", 80, 220, 800, 120,
             "封面不放手摆页码：第 1 页不应触发页码规则，也不应有字号误报。",
             18, INK)
    return slide


def _content_page(prs, page_no):
    slide = _blank_slide(prs)
    _textbox(slide, "head", 80, 60, 800, 60,
             "第 %d 页" % page_no, 32, NAVY, bold=True)
    _textbox(slide, "body", 80, 150, 800, 130,
             "这一页的正文是十八点，高于十四点的正文下限，用来确认页面上没有别的"
             "字号问题。页面右下角的页码是手摆的文本框，不是页码占位符。",
             18, INK)
    _page_number(slide, page_no)
    return slide


def build_deck(path, pages=5):
    """5-page deck: cover without a page number, pages 2..5 with hand numbers."""
    prs = Presentation()
    prs.slide_width = Pt(PAGE_W)
    prs.slide_height = Pt(PAGE_H)
    _cover(prs)
    for page_no in range(2, pages + 1):
        _content_page(prs, page_no)
    prs.save(path)
    return path


def build_blank(path):
    prs = Presentation()
    prs.slide_width = Pt(PAGE_W)
    prs.slide_height = Pt(PAGE_H)
    _blank_slide(prs)
    prs.save(path)
    return path


def build_cover_with_number(path):
    """A cover-shaped page that DOES carry a hand-placed page number."""
    prs = Presentation()
    prs.slide_width = Pt(PAGE_W)
    prs.slide_height = Pt(PAGE_H)
    slide = _blank_slide(prs)
    _textbox(slide, "head", 80, 120, 800, 80,
             "封面误标页码", 32, NAVY, bold=True)
    _textbox(slide, "body", 80, 220, 800, 120,
             "这一页是第一页，却放了手摆页码；页码规则应当仍然报出来。",
             18, INK)
    _page_number(slide, 1)
    prs.save(path)
    return path


def build(out_dir):
    out_dir = os.path.abspath(out_dir)
    if not os.path.isdir(out_dir):
        os.makedirs(out_dir)
    deck = os.path.join(out_dir, "v140-deck.pptx")
    blank = os.path.join(out_dir, "v140-blank.pptx")
    cover = os.path.join(out_dir, "v140-cover.pptx")
    meta = os.path.join(out_dir, "v140-meta.json")

    build_deck(deck)
    # pristine copy: the driver works on v140-deck.pptx and restores this on a re-run
    shutil.copyfile(deck, os.path.join(out_dir, "v140-deck.pristine.pptx"))
    build_blank(blank)
    build_cover_with_number(cover)

    data = {
        "deckPages": 5,
        "blankPages": 1,
        "coverPages": 1,
        "pageNumbers": [str(n) for n in range(2, 6)],
        "coverPageNumber": "1",
        "addedSlideAt": ADDED_SLIDE_AT,
        "pageNumberTop": NUM_T,
        "pageNumberSize": 12,
        "bodySize": 18,
        "fillHex": FILL_HEX,
        "formatHex": FORMAT_HEX,
        "fillShape": FILL_SHAPE,
        "formatShape": FORMAT_SHAPE,
    }
    with open(meta, "w", encoding="utf-8", newline="\n") as fh:
        # ASCII only on purpose: PowerShell reads this with ConvertFrom-Json and
        # must not depend on the console codepage.
        json.dump(data, fh, ensure_ascii=True, indent=2, sort_keys=True)
        fh.write("\n")
    return deck


def main(argv=None):
    ap = argparse.ArgumentParser(description="build the v1.40 PPT acceptance fixtures")
    ap.add_argument("--out", required=True, help="directory to write the decks into")
    args = ap.parse_args(argv)
    try:
        deck = build(args.out)
    except Exception as exc:   # noqa: BLE001 - the driver shows this on failure
        sys.stderr.write("make_v140_deck.py failed: %s\n" % exc)
        return 1
    print(deck)
    return 0


if __name__ == "__main__":
    sys.exit(main())
