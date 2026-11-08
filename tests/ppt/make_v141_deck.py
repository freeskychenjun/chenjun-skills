"""Build the v1.41 PPT fixtures.

v1.41 fixed three things in scripts/helper/ppt/WppHelper.cs:

1. a text write / a font change used to let WPS re-fit the text frame
   (TextFrame.AutoSize == 1 "shape to fit text"), so ``textbox -H 48`` came
   back as a 31.5 pt box and ``format`` collapsed a 330 pt body box.  The
   helper now turns auto-size off and writes the caller's geometry back.
2. ``\\n`` in a text write was collapsed into a space by WPS, so three lines
   arrived as one.  The helper now turns every line into a real paragraph
   mark (CR).
3. a failing ``text -Items`` batch said only 'no shape named X'; it now names
   the item / the slide and states that nothing was changed.

The deck therefore needs:
  * slide 1: ``body1`` -- a 600x330 pt box (the format-height probe) whose
    frame is explicitly "shape to fit text", i.e. exactly the shape WPS would
    collapse on the old code;
  * slide 2: ``body2`` -- the shape the good ``text -Items`` batch rewrites
    with two lines;
  * slides 3..5: one text box each, so a bad item can point at an existing
    slide 5 with a shape name that does not exist.

Chinese literals live in the generated JSON (v141-meta.json / the item files):
this machine's Windows PowerShell 5.1 reads .ps1 files as ANSI, so every
.ps1 in this folder must stay pure ASCII.

Usage:
    python make_v141_deck.py --out tests\\ppt\\out-v141
"""

import argparse
import json
import os
import shutil
import sys

from pptx import Presentation
from pptx.enum.text import MSO_AUTO_SIZE
from pptx.util import Pt

PAGE_W = 960.0
PAGE_H = 540.0

# The three lines the textbox command gets as -Text (a literal backslash-n
# string: the helper is the one that turns it into paragraphs).
MULTI_LINES = ["行一", "行二", "行三"]
SINGLE_TEXT = "single line"
TEXT_ITEMS_LINES = ["Alpha line", "Beta line"]

BODY_SPECS = {
    "body1": {"slide": 1, "l": 120.0, "t": 120.0, "w": 600.0, "h": 330.0,
              "text": "Original one line"},
    "body2": {"slide": 2, "l": 120.0, "t": 120.0, "w": 600.0, "h": 200.0,
              "text": "Seed two lines box"},
    "body3": {"slide": 3, "l": 120.0, "t": 120.0, "w": 600.0, "h": 120.0,
              "text": "Slide three"},
    "body4": {"slide": 4, "l": 120.0, "t": 120.0, "w": 600.0, "h": 120.0,
              "text": "Slide four"},
    "body5": {"slide": 5, "l": 120.0, "t": 120.0, "w": 600.0, "h": 120.0,
              "text": "Slide five"},
}


def add_box(slide, name, text, l, t, w, h, size=18.0):
    """A named text box that asks WPS to shrink-to-fit its text.

    The explicit SHAPE_TO_FIT_TEXT is the whole point: on the pre-v1.41 helper
    writing text (or changing the font) would leave the box collapsed to the
    text height, so the "h is what I asked for" assertion is meaningful.
    """
    box = slide.shapes.add_textbox(Pt(l), Pt(t), Pt(w), Pt(h))
    box.name = name
    frame = box.text_frame
    frame.word_wrap = True
    frame.auto_size = MSO_AUTO_SIZE.SHAPE_TO_FIT_TEXT
    paragraph = frame.paragraphs[0]
    paragraph.text = text
    for run in paragraph.runs:
        run.font.size = Pt(size)
    return box


def build_deck(path):
    prs = Presentation()
    prs.slide_width = Pt(PAGE_W)
    prs.slide_height = Pt(PAGE_H)
    blank = prs.slide_layouts[6]
    for index in range(5):
        slide = prs.slides.add_slide(blank)
        for name, spec in BODY_SPECS.items():
            if spec["slide"] == index + 1:
                add_box(slide, name, spec["text"], spec["l"], spec["t"],
                        spec["w"], spec["h"])
    prs.save(path)
    return path


def meta():
    return {
        "deckPages": 5,
        "boxName": "v141-box",
        "oneName": "v141-one",
        "boxL": 120.0,
        "boxT": 380.0,
        "boxW": 700.0,
        "boxH": 48.0,
        "boxSize": 18.0,
        "font": "Arial",
        # Literal backslash-n (the documented -Text form); the .ps1 passes it
        # through untouched so the helper has to do the paragraph conversion.
        "multiTextEscaped": "\\n".join(MULTI_LINES),
        "multiLines": MULTI_LINES,
        "singleText": SINGLE_TEXT,
        "textItemsShape": "body2",
        "textItemsSlide": 2,
        "textItemsLines": TEXT_ITEMS_LINES,
        "formatShape": "body1",
        "formatSlide": 1,
        "formatFont": "Arial",
        "formatSize": 16,
        "badItemsShape": "NoSuchShape 9",
        "badItemsSlide": 5,
        "landText": "SHOULD NOT LAND",
        "bodies": BODY_SPECS,
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description="Build the v1.41 PPT fixtures.")
    parser.add_argument("--out", required=True, help="output folder")
    args = parser.parse_args(argv)

    out = os.path.abspath(args.out)
    if not os.path.isdir(out):
        os.makedirs(out)

    deck = os.path.join(out, "v141-deck.pptx")
    pristine = os.path.join(out, "v141-deck.pristine.pptx")
    build_deck(deck)
    shutil.copyfile(deck, pristine)

    info = meta()
    with open(os.path.join(out, "v141-meta.json"), "w", encoding="utf-8") as fh:
        json.dump(info, fh, ensure_ascii=False, indent=2)

    # Two-line write through `text -Items` (one item -> one shape).
    good_items = [{"slide": info["textItemsSlide"],
                   "shape": info["textItemsShape"],
                   "text": "\n".join(TEXT_ITEMS_LINES)}]
    with open(os.path.join(out, "v141-text-items.json"), "w", encoding="utf-8") as fh:
        json.dump({"items": good_items}, fh, ensure_ascii=False, indent=2)

    # Good item first, missing shape second: pass 1 must fail before pass 2
    # writes anything, and the message must name item 2 / slide 5.
    bad_items = [
        {"slide": 1, "shape": "body1", "text": info["landText"]},
        {"slide": info["badItemsSlide"], "shape": info["badItemsShape"],
         "text": "x"},
    ]
    with open(os.path.join(out, "v141-bad-items.json"), "w", encoding="utf-8") as fh:
        json.dump({"items": bad_items}, fh, ensure_ascii=False, indent=2)

    print("deck:  " + deck)
    print("pages: 5, text boxes: " + ", ".join(
        "%s->slide%d" % (name, spec["slide"]) for name, spec in BODY_SPECS.items()))
    return 0


if __name__ == "__main__":
    sys.exit(main())
