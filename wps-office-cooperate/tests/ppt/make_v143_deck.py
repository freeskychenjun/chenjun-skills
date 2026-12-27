"""Build the v1.43 PPT fixtures.

v1.43 fixes one thing in scripts/helper/ppt/WppHelper.cs:

``ppt font -Font X`` (the whole-deck font sweep) rewrote every run's typeface
without pinning the text frame.  WPS re-fits a frame whose run font changes
(``TextFrame.AutoSize`` is "shape to fit text" on a box built by hand), so a
330 pt body box came back as 85.6 pt and a 60 pt cover title as 36.3 pt.  The
sweep now pins the geometry with PinFrame/RestoreFrame around the write, the
same way text / textbox / format already did in v1.41.

The deck therefore needs exactly the shape WPS would collapse:
  * slide 1: ``v143-title`` -- 800x60 pt, one line, 18 pt;
  * slide 2: ``v143-body``  -- 800x330 pt, three real paragraphs, 18 pt.

Both frames explicitly ask WPS to shrink-to-fit
(``MSO_AUTO_SIZE.SHAPE_TO_FIT_TEXT``): that is the form that gets flattened, so
"h came back as 60 / 330" is a meaningful assertion rather than a tautology.

Both boxes are built with latin Arial + east-asian Microsoft YaHei, so the
driver's ``font -Font`` (SimSun) is a visible change: read-before reports
Microsoft YaHei, read-after reports SimSun.  A deck that merely used the WPS
default face would make the font half of the check a no-op.

Chinese literals live in the generated JSON (v143-meta.json): this machine's
Windows PowerShell 5.1 reads .ps1 files as ANSI, so every .ps1 in this folder
must stay pure ASCII, and the meta file is written with ensure_ascii=True.

Usage:
    python make_v143_deck.py --outdir tests\\ppt\\out-v143
"""

import argparse
import json
import os
import shutil
import sys

from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.text import MSO_AUTO_SIZE
from pptx.oxml.ns import qn
from pptx.util import Pt

PAGE_W = 960.0
PAGE_H = 540.0
PAGES = 2

FONT_LATIN = "Arial"
FONT_EA = "\u5fae\u8f6f\u96c5\u9ed1"          # Microsoft YaHei
FONT_TARGET = "\u5b8b\u4f53"                  # SimSun
FONT_TARGET_ALIASES = [FONT_TARGET, "SimSun"]
FONT_SIZE = 18.0
TEXT_COLOR = "333333"

TITLE_SHAPE = "v143-title"
TITLE_SLIDE = 1
TITLE_TEXT = "\u5c01\u9762\u6807\u9898"       # cover title
TITLE_BOX = {"l": 80.0, "t": 60.0, "w": 800.0, "h": 60.0}

BODY_SHAPE = "v143-body"
BODY_SLIDE = 2
BODY_LINES = [
    # line 1: this box is 330 pt tall and must stay that way
    "\u7b2c\u4e00\u884c\uff1a\u6b63\u6587\u6846\u9ad8"
    "\u4e09\u767e\u4e09\u5341\u78c5\uff0c\u6362\u5b57"
    "\u4f53\u540e\u4e0d\u5f97\u538b\u6241\u3002",
    # line 2: v1.43 keeps the geometry on a whole-deck font sweep
    "\u7b2c\u4e8c\u884c\uff1av1.43 \u8ba9\u6574\u7a3f "
    "font \u4fdd\u4f4f\u6587\u672c\u6846\u51e0\u4f55\u3002",
    # line 3: the same deck proves a text rewrite keeps it too
    "\u7b2c\u4e09\u884c\uff1a\u540c\u6837\u7528\u4e8e"
    "\u9a8c\u8bc1\u6362\u6587\u5b57\u540e\u51e0\u4f55"
    "\u4e0d\u53d8\u3002",
]
BODY_TEXT = "\n".join(BODY_LINES)
BODY_TEXT_AFTER = "\u53ea\u6709\u4e00\u6bb5"   # "only one paragraph"
BODY_BOX = {"l": 80.0, "t": 140.0, "w": 800.0, "h": 330.0}


def set_east_asian(run, typeface):
    """Set a:ea (the east-asian face) on one run.

    python-pptx only exposes the latin face through ``run.font.name``; the
    east-asian face is the sibling ``a:ea`` element, appended after a:latin so
    the schema order a:latin, a:ea, a:cs is kept.
    """
    r_pr = run._r.get_or_add_rPr()
    ea = r_pr.find(qn("a:ea"))
    if ea is None:
        ea = r_pr.makeelement(qn("a:ea"), {})
        r_pr.append(ea)
    ea.set("typeface", typeface)


def style_run(run, size):
    run.font.name = FONT_LATIN
    run.font.size = Pt(size)
    run.font.bold = False
    run.font.color.rgb = RGBColor.from_string(TEXT_COLOR)
    set_east_asian(run, FONT_EA)


def add_box(slide, name, box, size=FONT_SIZE):
    """A named text box that asks WPS to shrink-to-fit its text.

    The explicit SHAPE_TO_FIT_TEXT is the whole point: on the pre-v1.43 helper a
    whole-deck font sweep left the box collapsed to the text height, so the
    "h is what I asked for" assertion is meaningful.
    """
    shape = slide.shapes.add_textbox(Pt(box["l"]), Pt(box["t"]),
                                     Pt(box["w"]), Pt(box["h"]))
    shape.name = name
    frame = shape.text_frame
    frame.word_wrap = True
    frame.auto_size = MSO_AUTO_SIZE.SHAPE_TO_FIT_TEXT
    return shape


def write_paragraphs(frame, lines, size=FONT_SIZE):
    """One real paragraph per line (a LF inside one paragraph is another thing)."""
    for index, line in enumerate(lines):
        paragraph = frame.paragraphs[0] if index == 0 else frame.add_paragraph()
        paragraph.text = line
        for run in paragraph.runs:
            style_run(run, size)


def build_deck(path):
    prs = Presentation()
    prs.slide_width = Pt(PAGE_W)
    prs.slide_height = Pt(PAGE_H)
    blank = prs.slide_layouts[6]

    # Page 1: the 60 pt cover title the sweep used to shrink to 36.3 pt.
    slide = prs.slides.add_slide(blank)
    title = add_box(slide, TITLE_SHAPE, TITLE_BOX)
    write_paragraphs(title.text_frame, [TITLE_TEXT])

    # Page 2: the 330 pt body box the sweep used to shrink to 85.6 pt.
    slide = prs.slides.add_slide(blank)
    body = add_box(slide, BODY_SHAPE, BODY_BOX)
    write_paragraphs(body.text_frame, BODY_LINES)

    prs.save(path)
    return path


def meta():
    return {
        "deckPages": PAGES,
        "pageW": PAGE_W,
        "pageH": PAGE_H,
        "deck": "v143-deck.pptx",
        "pristine": "v143-deck.pristine.pptx",
        "autoSize": "SHAPE_TO_FIT_TEXT",
        "titleShape": TITLE_SHAPE,
        "titleSlide": TITLE_SLIDE,
        "titleBox": dict(TITLE_BOX),
        "titleText": TITLE_TEXT,
        "titleSize": FONT_SIZE,
        "titleFontLatin": FONT_LATIN,
        "titleFontFarEast": FONT_EA,
        "bodyShape": BODY_SHAPE,
        "bodySlide": BODY_SLIDE,
        "bodyBox": dict(BODY_BOX),
        "bodyText": BODY_TEXT,
        "bodyLines": list(BODY_LINES),
        "bodySize": FONT_SIZE,
        "bodyFont": FONT_LATIN,
        "bodyFontFarEast": FONT_EA,
        "fontTarget": FONT_TARGET,
        "fontTargetAliases": list(FONT_TARGET_ALIASES),
        "bodyTextAfter": BODY_TEXT_AFTER,
        "textColor": "#" + TEXT_COLOR,
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description="Build the v1.43 PPT fixtures.")
    parser.add_argument("--outdir", required=True, help="output folder")
    args = parser.parse_args(argv)

    out = os.path.abspath(args.outdir)
    if not os.path.isdir(out):
        os.makedirs(out)

    deck = os.path.join(out, "v143-deck.pptx")
    pristine = os.path.join(out, "v143-deck.pristine.pptx")
    build_deck(deck)
    shutil.copyfile(deck, pristine)

    info = meta()
    with open(os.path.join(out, "v143-meta.json"), "w", encoding="utf-8") as fh:
        json.dump(info, fh, ensure_ascii=True, indent=2)

    # stdout is cp1252 on an English Windows runner: never die printing the CJK font names.
    try:
        sys.stdout.reconfigure(errors="backslashreplace")
    except Exception:
        pass
    print("deck:  " + deck)
    print("pages: %d (%.0f x %.0f pt)" % (PAGES, PAGE_W, PAGE_H))
    print("title: %s on slide %d (%.0fx%.0f pt, %.0f pt, %s / %s)"
          % (TITLE_SHAPE, TITLE_SLIDE, TITLE_BOX["w"], TITLE_BOX["h"],
             FONT_SIZE, FONT_LATIN, FONT_EA))
    print("body:  %s on slide %d (%.0fx%.0f pt, %d paragraphs, %.0f pt)"
          % (BODY_SHAPE, BODY_SLIDE, BODY_BOX["w"], BODY_BOX["h"],
             len(BODY_LINES), FONT_SIZE))
    print("sweep: font -Font <target> must keep both heights (60 / 330)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
