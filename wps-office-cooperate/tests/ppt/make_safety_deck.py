#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Build the two-slide fixture for ppt safety regressions (create/close/finish/restore)."""

import argparse
import os
import shutil
import sys

from pptx import Presentation
from pptx.util import Inches


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    out = os.path.abspath(args.out)
    os.makedirs(out, exist_ok=True)
    prs = Presentation()
    prs.slide_width = Inches(13.333)
    prs.slide_height = Inches(7.5)
    blank = prs.slide_layouts[6]
    for title in ("Overview", "Conclusion"):
        slide = prs.slides.add_slide(blank)
        tb = slide.shapes.add_textbox(Inches(0.8), Inches(1.0), Inches(11.0), Inches(1.0))
        tb.name = "title"
        tb.text_frame.text = title
        bb = slide.shapes.add_textbox(Inches(0.8), Inches(2.5), Inches(11.0), Inches(1.0))
        bb.name = "body"
        bb.text_frame.text = title + " body"
    deck = os.path.join(out, "safety-deck.pptx")
    prs.save(deck)
    shutil.copyfile(deck, os.path.join(out, "safety-deck.pristine.pptx"))
    print(deck)
    return 0


if __name__ == "__main__":
    sys.exit(main())
