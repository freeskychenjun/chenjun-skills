"""Build the v1.42 PPT fixtures.

v1.42 added three things to scripts/helper/ppt/WppHelper.cs:

1. ``ppt read`` reports ``textColor`` (#RRGGBB or null) and ``bold``
   (true / false / null when the runs disagree) per text shape.
2. ``ppt text`` / ``ppt text -Items`` snapshot the typeface, size, bold and
   colour before replacing the text and restore them afterwards, so a rewrite
   no longer resets the shape to SimSun.
3. ``ppt image -Fit cover|contain`` fits a picture into the -W/-H box without
   stretching it: cover pre-crops to the box aspect, contain centres the whole
   picture.  The result carries ``fit``.

The deck therefore needs:
  * slide 1: ``v142-title`` -- "v1.42 probe" split over two runs, both with an
    explicit latin face (Arial), an east-asian face (Microsoft YaHei), bold and
    deep blue #053B58.  This is the read-side probe.
  * slide 2: ``v142-body`` -- one Chinese paragraph in SimSun / SimSun-EA,
    18 pt, #333333.  The driver rewrites it with "alpha beta gamma" and the
    checker compares the font fields before vs after.
  * slide 3: an empty area for the two image -Fit probes.
  * slide 4: ``v142-bullets`` -- two bullet paragraphs (the second bullet is
    the manual-inspection anchor).
  * slide 5: a closing page, so the deck has the promised five pages.

A 1728x985 gradient photo (``v142-wide.png``) is generated with Pillow in the
same folder.  Pillow is required; when it is missing the builder stops with a
clear message instead of writing a broken fixture.

Every non-ASCII string in this file is written as a ``\\uXXXX`` escape so the
source stays pure ASCII (Windows PowerShell 5.1 reads .ps1 files as ANSI, and
this folder's rule is ASCII-only sources).  The generated meta JSON is written
with ensure_ascii=True, so it is ASCII as well.

Usage:
    python make_v142_deck.py --out tests\\ppt\\out-v142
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
PAGES = 5

TITLE_TEXT = "v1.42 probe"
TITLE_RUNS = ["v1.42 ", "probe"]
TITLE_FONT_LATIN = "Arial"
TITLE_FONT_EA = "\u5fae\u8f6f\u96c5\u9ed1"          # Microsoft YaHei
TITLE_COLOR = "053B58"
TITLE_SIZE = 40.0

BODY_TEXT_BEFORE = (
    "\u7b2c\u4e8c\u9875\u6b63\u6587\uff1a\u6539\u5199\u540e"
    "\u5b57\u4f53\u3001\u5b57\u53f7\u548c\u989c\u8272\u5e94"
    "\u4fdd\u6301\u4e0d\u53d8\u3002"
)
BODY_FONT_LATIN = "SimSun"
BODY_FONT_EA = "\u5b8b\u4f53"                      # SimSun
BODY_COLOR = "333333"
BODY_SIZE = 18.0

BULLET_LINES = [
    "\u7b2c\u4e00\u9879\uff1a\u8bfb\u53d6\u6587\u672c"
    "\u989c\u8272\u4e0e\u52a0\u7c97",
    "\u7b2c\u4e8c\u9879\uff1a\u6539\u5199\u540e\u4fdd"
    "\u7559\u539f\u5b57\u4f53",
]

GRADIENT_W = 1728
GRADIENT_H = 985


def set_east_asian(run, typeface):
    """Set a:ea (the east-asian face) on one run.

    python-pptx only exposes the latin face through ``run.font.name``; the
    east-asian face is the sibling ``a:ea`` element.  Append it after the latin
    element: that is the schema order a:latin, a:ea, a:cs.
    """
    r_pr = run._r.get_or_add_rPr()
    ea = r_pr.find(qn("a:ea"))
    if ea is None:
        ea = r_pr.makeelement(qn("a:ea"), {})
        r_pr.append(ea)
    ea.set("typeface", typeface)


def style_run(run, latin, east_asian, size, color, bold):
    run.font.name = latin
    run.font.size = Pt(size)
    run.font.bold = bold
    run.font.color.rgb = RGBColor.from_string(color)
    set_east_asian(run, east_asian)


def add_box(slide, name, l, t, w, h):
    box = slide.shapes.add_textbox(Pt(l), Pt(t), Pt(w), Pt(h))
    box.name = name
    frame = box.text_frame
    frame.word_wrap = True
    frame.auto_size = MSO_AUTO_SIZE.NONE
    return box


def add_styled_paragraph(frame, text, first, latin, east_asian, size, color,
                         bold):
    paragraph = frame.paragraphs[0] if first else frame.add_paragraph()
    paragraph.text = text
    for run in paragraph.runs:
        style_run(run, latin, east_asian, size, color, bold)
    return paragraph


def add_bullet_paragraph(frame, text, first, latin, east_asian, size, color):
    paragraph = add_styled_paragraph(frame, text, first, latin, east_asian,
                                     size, color, False)
    p_pr = paragraph._p.get_or_add_pPr()
    p_pr.set("marL", "285750")
    p_pr.set("indent", "-285750")
    p_pr.append(p_pr.makeelement(qn("a:buChar"), {"char": "\u2022"}))
    return paragraph


def build_deck(path):
    prs = Presentation()
    prs.slide_width = Pt(PAGE_W)
    prs.slide_height = Pt(PAGE_H)
    blank = prs.slide_layouts[6]

    # Page 1: the read-side probe.  Two runs, both explicitly styled.
    slide = prs.slides.add_slide(blank)
    title = add_box(slide, "v142-title", 60.0, 60.0, 840.0, 90.0)
    paragraph = title.text_frame.paragraphs[0]
    for index, piece in enumerate(TITLE_RUNS):
        run = paragraph.add_run()
        run.text = piece
        style_run(run, TITLE_FONT_LATIN, TITLE_FONT_EA, TITLE_SIZE,
                  TITLE_COLOR, True)
    subtitle = add_box(slide, "v142-subtitle", 60.0, 180.0, 840.0, 50.0)
    add_styled_paragraph(
        subtitle.text_frame,
        "v1.42 \u56de\u5f52\u6d4b\u8bd5\uff1a\u8bfb\u5199"
        "\u4e0e\u56fe\u7247\u9002\u914d",
        True, TITLE_FONT_LATIN, TITLE_FONT_EA, 20.0, "666666", False)

    # Page 2: the shape `ppt text` rewrites.  Style must survive the rewrite.
    slide = prs.slides.add_slide(blank)
    body = add_box(slide, "v142-body", 80.0, 120.0, 800.0, 200.0)
    add_styled_paragraph(body.text_frame, BODY_TEXT_BEFORE, True,
                         BODY_FONT_LATIN, BODY_FONT_EA, BODY_SIZE,
                         BODY_COLOR, False)

    # Page 3: the image -Fit probes land here.
    slide = prs.slides.add_slide(blank)
    caption = add_box(slide, "v142-caption3", 20.0, 500.0, 920.0, 30.0)
    add_styled_paragraph(
        caption.text_frame,
        "\u7b2c\u4e09\u9875\uff1a\u56fe\u7247 -Fit "
        "cover / contain", True, TITLE_FONT_LATIN, TITLE_FONT_EA,
        14.0, "666666", False)

    # Page 4: two bullets, so the second bullet is easy to inspect by hand.
    slide = prs.slides.add_slide(blank)
    bullets = add_box(slide, "v142-bullets", 80.0, 100.0, 800.0, 240.0)
    for index, line in enumerate(BULLET_LINES):
        add_bullet_paragraph(bullets.text_frame, line, index == 0,
                             BODY_FONT_LATIN, BODY_FONT_EA, BODY_SIZE,
                             BODY_COLOR)

    # Page 5: closing page.
    slide = prs.slides.add_slide(blank)
    end = add_box(slide, "v142-end", 60.0, 220.0, 840.0, 80.0)
    add_styled_paragraph(
        end.text_frame,
        "\u7ed3\u675f\u9875\uff1av1.42 \u56de\u5f52\u6d4b\u8bd5",
        True, TITLE_FONT_LATIN, TITLE_FONT_EA, 28.0, "053B58", True)

    prs.save(path)
    return path


def build_gradient(path):
    """Write the 1728x985 fixture picture; Pillow is mandatory."""
    try:
        from PIL import Image
    except Exception as exc:  # noqa: BLE001 - the message is the point
        sys.stderr.write(
            "ERROR: Pillow (PIL) is required to build v142-wide.png; "
            "install it with: python -m pip install pillow\n"
            "       (%s)\n" % (exc,))
        return False

    # Build a small diagonal gradient, then let Pillow scale it up smoothly.
    # Deep blue #053B58 -> teal -> pale sand, so the test picture is obviously
    # a photo-like gradient rather than a flat fill.
    stops = [
        (0.0, (5, 59, 88)),
        (0.55, (0, 122, 158)),
        (1.0, (232, 214, 178)),
    ]
    small_w, small_h = 96, 96
    small = Image.new("RGB", (small_w, small_h))
    pixels = small.load()
    for y in range(small_h):
        for x in range(small_w):
            t = (x + y) / float((small_w - 1) + (small_h - 1))
            lo, hi = stops[0], stops[-1]
            for index in range(len(stops) - 1):
                if stops[index][0] <= t <= stops[index + 1][0]:
                    lo, hi = stops[index], stops[index + 1]
                    break
            span = hi[0] - lo[0]
            k = 0.0 if span <= 0 else (t - lo[0]) / span
            pixels[x, y] = tuple(
                int(round(lo[1][channel] + (hi[1][channel] - lo[1][channel]) * k))
                for channel in range(3))
    image = small.resize((GRADIENT_W, GRADIENT_H), Image.LANCZOS)
    image.save(path, format="PNG")
    return True


def meta():
    return {
        "deckPages": PAGES,
        "pageW": PAGE_W,
        "pageH": PAGE_H,
        "titleShape": "v142-title",
        "titleText": TITLE_TEXT,
        "titleRuns": TITLE_RUNS,
        "titleFontLatin": TITLE_FONT_LATIN,
        "titleFontFarEast": TITLE_FONT_EA,
        "titleColor": "#" + TITLE_COLOR,
        "titleSize": TITLE_SIZE,
        "titleBold": True,
        "bodyShape": "v142-body",
        "bodySlide": 2,
        "bodyTextBefore": BODY_TEXT_BEFORE,
        "bodyTextAfter": "alpha beta gamma",
        "bodyFont": BODY_FONT_LATIN,
        "bodyFontFarEast": BODY_FONT_EA,
        "bodyColor": "#" + BODY_COLOR,
        "bodySize": BODY_SIZE,
        "bodyBold": False,
        "bulletShape": "v142-bullets",
        "bulletSlide": 4,
        "bulletLines": BULLET_LINES,
        "wideImage": "v142-wide.png",
        "wideImageW": GRADIENT_W,
        "wideImageH": GRADIENT_H,
        "coverBox": {"l": 480.0, "t": 0.0, "w": 480.0, "h": 540.0},
        "containBox": {"l": 10.0, "t": 10.0, "w": 300.0, "h": 300.0},
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description="Build the v1.42 PPT fixtures.")
    parser.add_argument("--out", required=True, help="output folder")
    args = parser.parse_args(argv)

    out = os.path.abspath(args.out)
    if not os.path.isdir(out):
        os.makedirs(out)

    deck = os.path.join(out, "v142-deck.pptx")
    pristine = os.path.join(out, "v142-deck.pristine.pptx")
    build_deck(deck)
    shutil.copyfile(deck, pristine)

    picture = os.path.join(out, "v142-wide.png")
    if not build_gradient(picture):
        return 2

    info = meta()
    with open(os.path.join(out, "v142-meta.json"), "w", encoding="utf-8") as fh:
        json.dump(info, fh, ensure_ascii=True, indent=2)

    # stdout is cp1252 on an English Windows runner: never die printing the CJK font names.
    try:
        sys.stdout.reconfigure(errors="backslashreplace")
    except Exception:
        pass
    print("deck:   " + deck)
    print("pages:  %d (%.0f x %.0f pt)" % (PAGES, PAGE_W, PAGE_H))
    print("title:  %s (%s / %s, bold, #%s, %.0f pt)"
          % (info["titleShape"], TITLE_FONT_LATIN, TITLE_FONT_EA,
             TITLE_COLOR, TITLE_SIZE))
    print("body:   %s on slide %d (%s / %s, %.0f pt, #%s)"
          % (info["bodyShape"], info["bodySlide"], BODY_FONT_LATIN,
             BODY_FONT_EA, BODY_SIZE, BODY_COLOR))
    print("image:  %s (%dx%d)" % (picture, GRADIENT_W, GRADIENT_H))
    return 0


if __name__ == "__main__":
    sys.exit(main())
