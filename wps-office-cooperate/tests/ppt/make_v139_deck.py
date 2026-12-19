#!/usr/bin/env python3
"""make_v139_deck.py - fixture for the v1.39 PPT acceptance run (run_v139.ps1).

Builds a 960x540 pt (16:9) deck whose defects are the ones the photo-page session
reported, one per slide, so check_v139.py can say "this command now reports X":

  slide 1  decorative bleed (dark #053B58 blocks/ellipses off the page, accent bars
           #EDA103, white surface) + a title layout with notes placeholders
  slide 2  13 pt light-grey body text (the small-type render hint) and a filled text
           box that really bleeds off the right edge
  slide 3  blank layout whose NOTES page has no body placeholder: `notes` must fall
           back to a named textbox instead of failing with 0x800A0009
  slide 4  a wide picture; crop_v139 uses v139-wide.png (1728x985) as the source of a
           cover crop into 580x540 (WPS used to re-lay the frame 96 pt off page)

Also writes v139-strings.json with the Chinese literals, because run_v139.ps1 must
stay pure ASCII (Windows PowerShell 5.1 reads .ps1 as ANSI) and it has to pass those
literals as arguments (font names, the long overflow text, the notes text).

Usage: python make_v139_deck.py --out <dir>
Prints the deck path on the last line.
"""
import argparse
import json
import os
import shutil
import sys

from PIL import Image
from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE, PP_PLACEHOLDER
from pptx.util import Pt

# 960 x 540 pt == the 16:9 page the wps-office-cooperate PPT presets use.
PAGE_W = 960.0
PAGE_H = 540.0

DARK = RGBColor(0x05, 0x3B, 0x58)      # RGB(5, 59, 88)   - the deck primary
ACCENT = RGBColor(0xED, 0xA1, 0x03)    # RGB(237, 161, 3) - the deck accent
WHITE = RGBColor(0xFF, 0xFF, 0xFF)     # the surface
GREY = RGBColor(0xBF, 0xC7, 0xCC)      # 13 pt body text (light, small)
MID = RGBColor(0x1F, 0x4E, 0x79)       # the bleeding content box

# The Chinese literals the driver has to pass on the command line.
STRINGS = {
    "defaultFont": "微软雅黑",          # DeckTheme default font (no -Font => this one)
    "overrideFont": "等线",             # -Font override
    "textShort": "abc",                 # one line, fits a 300x60 box
    "textLong": (
        "这段文字在三百点宽、二十四点高的文本框里一定放不下，"
        "用来验证 textbox 在高度不足时会不会如实报告所需高度，"
        "并且提示调用方增加高度、缩小字号或者删减内容。"
    ),
    "notesText": "hello",
    "notesCoverText": "x",
    "bleedBoxText": "页面右侧的内容框带真实文字，整体越过页面右边缘",
    "title": "v1.39 版式验收",
    "subtitle": "PPT 照片页会话反馈回归",
    "bodyLine": (
        "第十三点的浅灰正文放在这里，用来触发渲染时的极小字号提示；"
        "这段文字本身不越界，越界的是它下面的那个内容框。"
    ),
}


def _rect(slide, name, left, top, width, height, color, shape=MSO_SHAPE.RECTANGLE):
    sp = slide.shapes.add_shape(shape, Pt(left), Pt(top), Pt(width), Pt(height))
    sp.name = name
    sp.fill.solid()
    sp.fill.fore_color.rgb = color
    sp.line.fill.background()
    return sp


def _textbox(slide, name, left, top, width, height, text, size, color):
    tb = slide.shapes.add_textbox(Pt(left), Pt(top), Pt(width), Pt(height))
    tb.name = name
    tf = tb.text_frame
    tf.word_wrap = True
    p = tf.paragraphs[0]
    run = p.add_run()
    run.text = text
    run.font.size = Pt(size)
    run.font.color.rgb = color
    return tb


def _build_slide1(prs):
    """Decorative-heavy cover: the colours the v1.39 `theme -Detect` must find.

    The dark blocks add up to more area than the white surface (568400 vs 518400 pt^2)
    so a fill-area sampler picks #053B58 as primary and #FFFFFF as surface; the small
    #EDA103 bars are the accent.  All bleed shapes have no text and an area above 15%
    of the page, so `check` classifies them as decorative.
    """
    slide = prs.slides.add_slide(prs.slide_layouts[0])   # Title Slide layout
    _rect(slide, "surface", 0, 0, PAGE_W, PAGE_H, WHITE)

    # dark bleed blocks: 138000 + 145200 + 78000 + 123200 + 84000 = 568400 pt^2
    _rect(slide, "bleed-left", -80, -60, 460, 300, DARK)
    _rect(slide, "bleed-top-right", 600, -70, 440, 330, DARK, MSO_SHAPE.OVAL)
    _rect(slide, "bleed-right", 820, 300, 260, 300, DARK)
    _rect(slide, "bleed-bottom", 240, 400, 560, 220, DARK)
    _rect(slide, "bleed-bottom-left", -60, 320, 300, 280, DARK, MSO_SHAPE.OVAL)

    # accent bars, inside the page (they are not part of the bleed)
    _rect(slide, "accent-line-1", 60, 470, 200, 10, ACCENT)
    _rect(slide, "accent-line-2", 720, 40, 160, 8, ACCENT)
    _rect(slide, "accent-block", 500, 110, 90, 70, ACCENT)

    slide.shapes.title.text = STRINGS["title"]
    slide.placeholders[1].text = STRINGS["subtitle"]
    # keep the notes body placeholder on this slide: `notes -Slide 1` must report
    # mode "placeholder" here (slide 3 is the one whose placeholder is missing)
    slide.notes_slide  # noqa: B018 - creating the notes page is the point
    return slide


def _build_slide2(prs):
    """13 pt light-grey body text + one filled box that really bleeds off the page."""
    slide = prs.slides.add_slide(prs.slide_layouts[6])   # Blank layout
    _textbox(slide, "body-text", 60, 90, 840, 220, STRINGS["bodyLine"], 13, GREY)
    box = _rect(slide, "bleed-content", 860, 200, 200, 80, MID)
    tf = box.text_frame
    tf.word_wrap = True
    p = tf.paragraphs[0]
    run = p.add_run()
    run.text = STRINGS["bleedBoxText"]
    run.font.size = Pt(14)
    run.font.color.rgb = WHITE
    return slide


def _build_slide3(prs):
    """Blank slide whose notes page has NO body placeholder (the P0-2 case).

    Only the slide-image placeholder is kept: the notes page of a blank layout has
    no body placeholder, and leaving the slide-number placeholder would let the old
    "Placeholders(2)" code write there instead of failing, so it is removed too.
    """
    slide = prs.slides.add_slide(prs.slide_layouts[6])   # Blank layout
    notes = slide.notes_slide
    for shp in list(notes.shapes):
        if not shp.is_placeholder:
            continue
        try:
            ph_type = shp.placeholder_format.type
        except (AttributeError, ValueError):
            continue
        if ph_type != PP_PLACEHOLDER.SLIDE_IMAGE:
            shp._element.getparent().remove(shp._element)
    return slide


def _build_slide4(prs, wide_png):
    """A wide picture; crop_v139 cuts this 1728x985 source into a 580x540 box."""
    slide = prs.slides.add_slide(prs.slide_layouts[6])   # Blank layout
    pic = slide.shapes.add_picture(wide_png, Pt(40), Pt(30), Pt(640), Pt(365))
    pic.name = "wide-photo"
    return slide


def _make_wide_png(path):
    """1728x985 landscape source (aspect 1.754) with a dark->accent gradient."""
    width, height = 1728, 985
    img = Image.new("RGB", (width, height))
    pixels = img.load()
    top = (0x05, 0x3B, 0x58)
    bottom = (0xED, 0xA1, 0x03)
    for y in range(height):
        t = y / float(height - 1)
        row = (
            int(round(top[0] + (bottom[0] - top[0]) * t)),
            int(round(top[1] + (bottom[1] - top[1]) * t)),
            int(round(top[2] + (bottom[2] - top[2]) * t)),
        )
        for x in range(width):
            pixels[x, y] = row
    img.save(path, "PNG")


def build(out_dir):
    out_dir = os.path.abspath(out_dir)
    if not os.path.isdir(out_dir):
        os.makedirs(out_dir)
    deck = os.path.join(out_dir, "v139-deck.pptx")
    wide_png = os.path.join(out_dir, "v139-wide.png")
    strings = os.path.join(out_dir, "v139-strings.json")

    _make_wide_png(wide_png)

    prs = Presentation()
    prs.slide_width = Pt(PAGE_W)
    prs.slide_height = Pt(PAGE_H)

    _build_slide1(prs)
    _build_slide2(prs)
    _build_slide3(prs)
    _build_slide4(prs, wide_png)

    prs.save(deck)
    # a pristine copy: the driver works on v139-deck.pptx and can restore this if a
    # later step bleeds into a re-run
    shutil.copyfile(deck, os.path.join(out_dir, "v139-deck.pristine.pptx"))

    with open(strings, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(STRINGS, fh, ensure_ascii=False, indent=2, sort_keys=True)
        fh.write("\n")
    return deck


def main(argv=None):
    ap = argparse.ArgumentParser(description="build the v1.39 PPT acceptance fixture")
    ap.add_argument("--out", required=True, help="directory to write the deck and assets into")
    args = ap.parse_args(argv)
    try:
        deck = build(args.out)
    except Exception as exc:   # noqa: BLE001 - the driver shows this on failure
        sys.stderr.write("make_v139_deck.py failed: %s\n" % exc)
        return 1
    print(deck)
    return 0


if __name__ == "__main__":
    sys.exit(main())
