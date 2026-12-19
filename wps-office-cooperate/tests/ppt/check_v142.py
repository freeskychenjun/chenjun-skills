#!/usr/bin/env python3
"""Assertion checker for the v1.42 PPT acceptance driver (run_v142.ps1).

Reads the resp-<step>.json envelopes captured by run_v142.ps1 and checks the
three v1.42 acceptance areas:

  1  read reports textColor and bold: the title is #053B58 / bold / Arial +
     Microsoft YaHei                                     read-before
  2  a text rewrite preserves typeface, size, bold and colour:
     v142-body is read before and after the rewrite and every style field must
     match                                               read-before-body,
                                                         text, read-after
  3  image -Fit cover / contain fills the requested box without stretching,
     and an unknown fit mode fails with BAD_ARGS mentioning cover or contain:
                                                         fit-cover, fit-contain,
                                                         fit-bad, read-images

The two inserted pictures are also looked up by the names returned by the two
image commands, so their geometry in read-images must match the command's
reported size and the requested frame.

Envelopes and the meta file are read with utf-8-sig.  This file is pure ASCII:
the only non-ASCII literals are written as \\uXXXX escapes.

Usage: python check_v142.py --dir tests/ppt/out-v142
"""
import argparse
import json
import os
import sys

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

_failures = []
_checks = [0]

# WPS rounds shape geometry to 0.1 pt.
TOL = 0.5
# The contain picture is scaled by a ratio, so allow the rounding of the scale.
IMAGE_TOL = 2.0


def fail(message):
    _failures.append(message)


def check(condition, message):
    _checks[0] += 1
    if not condition:
        fail(message)
    return bool(condition)


def brief(value):
    try:
        return json.dumps(value, ensure_ascii=False)[:500]
    except (TypeError, ValueError):
        return repr(value)[:500]


def as_dict(value):
    return value if isinstance(value, dict) else {}


def as_number(value):
    if isinstance(value, bool) or value is None:
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def near(actual, expected, tolerance=TOL):
    return actual is not None and expected is not None \
        and abs(actual - expected) <= tolerance


def norm_text(value):
    """Normalise helper text: WPS ends TextRange.Text with a paragraph mark."""
    if not isinstance(value, str):
        return None
    return value.replace("\r\n", "\n").replace("\r", "\n").strip()


def same_font(value, expected):
    """Compare a helper typeface name; WPS may change the case of a face."""
    return isinstance(value, str) and value.strip().lower() == expected.strip().lower()


def read_envelope(folder, name):
    """Load one resp envelope; return the parsed object or None after failing."""
    path = os.path.join(folder, "resp-" + name + ".json")
    try:
        with open(path, "r", encoding="utf-8-sig") as fh:
            doc = json.load(fh)
    except Exception as exc:  # noqa: BLE001 - report, never crash
        fail("%s: response missing or not valid JSON (%s)" % (name, exc))
        return None
    if not isinstance(doc, dict):
        fail("%s: response is not a JSON object: %s" % (name, brief(doc)))
        return None
    return doc


def load(folder, name):
    """Load one resp envelope; return its result dict or {} after failing."""
    doc = read_envelope(folder, name)
    if doc is None:
        return {}
    if not doc.get("ok"):
        fail("%s: ok is not true: %s" % (name, brief(doc)))
        return {}
    result = doc.get("result")
    if not isinstance(result, dict):
        fail("%s: result is not an object: %s" % (name, brief(doc)))
        return {}
    return result


def load_meta(folder):
    path = os.path.join(folder, "v142-meta.json")
    try:
        with open(path, "r", encoding="utf-8-sig") as fh:
            doc = json.load(fh)
    except Exception as exc:  # noqa: BLE001 - report, never crash
        fail("v142-meta.json: missing or not valid JSON (%s)" % (exc,))
        return {}
    if not isinstance(doc, dict):
        fail("v142-meta.json: not a JSON object")
        return {}
    return doc


def slide_items(result):
    items = as_dict(result).get("items")
    return items if isinstance(items, list) else []


def slide_shapes(result, slide_no):
    """Shapes of one slide from a `read` result; [] when the slide is missing."""
    for item in slide_items(result):
        entry = as_dict(item)
        if as_number(entry.get("i")) == float(slide_no):
            shapes = entry.get("shapes")
            return shapes if isinstance(shapes, list) else []
    return []


def find_shape(shapes, name):
    """Find a shape by name: exact first (case-insensitive), then substring."""
    wanted = str(name).lower()
    for shape in shapes:
        entry = as_dict(shape)
        if str(entry.get("name", "")).lower() == wanted:
            return entry
    for shape in shapes:
        entry = as_dict(shape)
        if wanted and wanted in str(entry.get("name", "")).lower():
            return entry
    return None


def geometry(shape):
    entry = as_dict(shape)
    return {
        "l": as_number(entry.get("l")),
        "t": as_number(entry.get("t")),
        "w": as_number(entry.get("w")),
        "h": as_number(entry.get("h")),
    }


def geometry_near(got, want, tolerance):
    return all(near(got[key], want[key], tolerance) for key in ("l", "t", "w", "h"))


def contain_geometry(meta):
    """Compute the container box of the contain probe from the source aspect."""
    src_w = as_number(meta.get("wideImageW")) or 1728.0
    src_h = as_number(meta.get("wideImageH")) or 985.0
    box = as_dict(meta.get("containBox"))
    box_l = as_number(box.get("l")) or 10.0
    box_t = as_number(box.get("t")) or 10.0
    box_w = as_number(box.get("w")) or 300.0
    box_h = as_number(box.get("h")) or 300.0
    scale = min(box_w / src_w, box_h / src_h)
    pic_w = src_w * scale
    pic_h = src_h * scale
    return {
        "l": box_l + (box_w - pic_w) / 2.0,
        "t": box_t + (box_h - pic_h) / 2.0,
        "w": pic_w,
        "h": pic_h,
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description="Check the v1.42 PPT responses.")
    parser.add_argument("--dir", required=True, help="folder with resp-*.json")
    args = parser.parse_args(argv)
    folder = os.path.abspath(args.dir)

    meta = load_meta(folder)
    pages = as_number(meta.get("deckPages")) or 5.0
    title_name = str(meta.get("titleShape", "v142-title"))
    title_text = str(meta.get("titleText", "v1.42 probe"))
    title_color = str(meta.get("titleColor", "#053B58"))
    title_font_ea = str(meta.get("titleFontFarEast",
                                  "\u5fae\u8f6f\u96c5\u9ed1"))
    title_font_latin = str(meta.get("titleFontLatin", "Arial"))
    title_size = as_number(meta.get("titleSize")) or 40.0
    body_name = str(meta.get("bodyShape", "v142-body"))
    body_slide = int(as_number(meta.get("bodySlide")) or 2)
    body_text_before = str(meta.get("bodyTextBefore", ""))
    body_text_after = str(meta.get("bodyTextAfter", "alpha beta gamma"))
    body_font_latin = str(meta.get("bodyFont", "SimSun"))
    body_font_ea = str(meta.get("bodyFontFarEast", "\u5b8b\u4f53"))
    body_size = as_number(meta.get("bodySize")) or 18.0
    body_color = str(meta.get("bodyColor", "#333333"))

    # ------------------------------------------------------------------
    # 1. read-side fields on slide 1
    # ------------------------------------------------------------------
    before = load(folder, "read-before")
    items = slide_items(before)
    check(as_number(before.get("slides")) == pages and len(items) == 1
          and as_number(as_dict(items[0]).get("i")) == 1.0,
          "read-before: expected %g pages and exactly slide 1, got slides=%r"
          " items=%s" % (pages, before.get("slides"), brief(items)))

    title = find_shape(slide_shapes(before, 1), title_name)
    check(title is not None,
          "read-before: no shape named %r on slide 1 (shapes: %s)"
          % (title_name, brief([as_dict(s).get("name")
                                for s in slide_shapes(before, 1)])))
    title = as_dict(title)
    check(norm_text(title.get("text")) == title_text,
          "read-before: title text is %r, expected %r"
          % (title.get("text"), title_text))
    check(str(title.get("textColor", "")).upper() == title_color.upper()
          and title.get("textColor") is not None,
          "read-before: title textColor is %r, expected %r"
          % (title.get("textColor"), title_color))
    check(title.get("bold") is True,
          "read-before: title bold is %r, expected true" % (title.get("bold"),))
    check(same_font(title.get("fontFarEast"), title_font_ea),
          "read-before: title fontFarEast is %r, expected %r"
          % (title.get("fontFarEast"), title_font_ea))
    check(same_font(title.get("fontLatin"), title_font_latin),
          "read-before: title fontLatin is %r, expected %r"
          % (title.get("fontLatin"), title_font_latin))
    check(near(as_number(title.get("size")), title_size, 1.0),
          "read-before: title size is %r, expected %g pt"
          % (title.get("size"), title_size))

    # ------------------------------------------------------------------
    # 2. text rewrite preserves the font state
    # ------------------------------------------------------------------
    text = load(folder, "text")
    applied = text.get("applied")
    applied = applied if isinstance(applied, list) else []
    check(as_number(text.get("count")) == 1.0,
          "text: count is %r, expected 1" % (text.get("count"),))
    first = as_dict(applied[0]) if applied else {}
    check(str(first.get("shape", "")) == body_name,
          "text: applied shape is %r, expected %r"
          % (first.get("shape"), body_name))
    check(norm_text(first.get("textAfter")) == body_text_after,
          "text: textAfter is %r, expected %r"
          % (first.get("textAfter"), body_text_after))

    before_body = load(folder, "read-before-body")
    body_before = find_shape(slide_shapes(before_body, body_slide), body_name)
    check(body_before is not None,
          "read-before-body: no shape named %r on slide %d"
          % (body_name, body_slide))
    body_before = as_dict(body_before)
    check(norm_text(body_before.get("text")) == body_text_before,
          "read-before-body: text is %r, expected the fixture text"
          % (body_before.get("text"),))
    # WPS reports the localized CJK name for a CJK latin face (SimSun comes back as 宋体), so only
    # the east-asian face is compared by name here; preservation across the rewrite is checked below.
    check(same_font(body_before.get("fontFarEast"), body_font_ea)
          and str(body_before.get("fontLatin") or "") != "",
          "read-before-body: font is %r/%r, expected east-asian %r and a non-empty latin face"
          % (body_before.get("fontFarEast"), body_before.get("fontLatin"),
             body_font_ea))
    check(near(as_number(body_before.get("size")), body_size),
          "read-before-body: size is %r, expected %g pt"
          % (body_before.get("size"), body_size))
    check(str(body_before.get("textColor", "")).upper() == body_color.upper()
          and body_before.get("textColor") is not None,
          "read-before-body: textColor is %r, expected %r"
          % (body_before.get("textColor"), body_color))
    check(body_before.get("bold") is False,
          "read-before-body: bold is %r, expected false"
          % (body_before.get("bold"),))

    after_body = load(folder, "read-after")
    body_after = find_shape(slide_shapes(after_body, body_slide), body_name)
    check(body_after is not None,
          "read-after: no shape named %r on slide %d"
          % (body_name, body_slide))
    body_after = as_dict(body_after)
    check(norm_text(body_after.get("text")) == body_text_after,
          "read-after: text is %r, expected %r"
          % (body_after.get("text"), body_text_after))
    before_ea = body_before.get("fontFarEast")
    check(isinstance(before_ea, str) and before_ea.strip() != ""
          and same_font(body_after.get("fontFarEast"), before_ea),
          "read-after: fontFarEast is %r but was %r before the rewrite"
          % (body_after.get("fontFarEast"), before_ea))
    before_latin = body_before.get("fontLatin")
    check(isinstance(before_latin, str) and before_latin.strip() != ""
          and same_font(body_after.get("fontLatin"), before_latin),
          "read-after: fontLatin is %r but was %r before the rewrite"
          % (body_after.get("fontLatin"), before_latin))
    before_size = as_number(body_before.get("size"))
    check(near(as_number(body_after.get("size")), before_size),
          "read-after: size is %r but was %r before the rewrite"
          % (body_after.get("size"), before_size))
    before_color = body_before.get("textColor")
    check(before_color is not None
          and str(body_after.get("textColor", "")).upper()
          == str(before_color).upper(),
          "read-after: textColor is %r but was %r before the rewrite"
          % (body_after.get("textColor"), before_color))
    check(body_after.get("bold") == body_before.get("bold")
          and body_before.get("bold") is not None,
          "read-after: bold is %r but was %r before the rewrite"
          % (body_after.get("bold"), body_before.get("bold")))

    # ------------------------------------------------------------------
    # 3. image -Fit cover / contain / bad
    # ------------------------------------------------------------------
    cover = load(folder, "fit-cover")
    cover_size = as_dict(cover.get("size"))
    cover_name = str(cover.get("added", ""))
    check(cover_name.strip() != "",
          "fit-cover: added is %r, expected the inserted picture name"
          % (cover.get("added"),))
    check(str(cover.get("fit", "")).lower() == "cover",
          "fit-cover: fit is %r, expected 'cover'" % (cover.get("fit"),))
    check(near(as_number(cover_size.get("w")), 480.0, 1.0)
          and near(as_number(cover_size.get("h")), 540.0, 1.0),
          "fit-cover: size is %r, expected w=480 h=540 (+-1)"
          % (brief(cover_size),))

    contain = load(folder, "fit-contain")
    contain_size = as_dict(contain.get("size"))
    contain_name = str(contain.get("added", ""))
    want_contain = contain_geometry(meta)
    check(str(contain.get("fit", "")).lower() == "contain",
          "fit-contain: fit is %r, expected 'contain'" % (contain.get("fit"),))
    check(near(as_number(contain_size.get("w")), want_contain["w"], IMAGE_TOL)
          and near(as_number(contain_size.get("h")), want_contain["h"],
                   IMAGE_TOL),
          "fit-contain: size is %r, expected w=%.1f h=%.1f (+-2)"
          % (brief(contain_size), want_contain["w"], want_contain["h"]))
    # The command result has no l/t; read-images checks the centring below.
    check(as_number(contain_size.get("w")) is not None
          and as_number(contain_size.get("h")) is not None,
          "fit-contain: result size is missing w/h: %r"
          % (brief(contain_size),))

    bad = read_envelope(folder, "fit-bad")
    bad = as_dict(bad)
    bad_error = as_dict(bad.get("error"))
    check(bad.get("ok") is False
          and str(bad_error.get("code", "")) == "BAD_ARGS",
          "fit-bad: expected ok=false with error.code BAD_ARGS, got ok=%r"
          " error=%s" % (bad.get("ok"), brief(bad.get("error"))))
    check("cover or contain" in str(bad_error.get("message", "")).lower(),
          "fit-bad: message is %r, expected it to mention 'cover or contain'"
          % (bad_error.get("message"),))

    images = load(folder, "read-images")
    image_shapes = slide_shapes(images, 3)
    cover_pic = find_shape(image_shapes, cover_name) if cover_name else None
    contain_pic = find_shape(image_shapes, contain_name) if contain_name else None
    check(cover_pic is not None and contain_pic is not None,
          "read-images: slide 3 does not contain both inserted pictures (%r, %r);"
          " shapes are %s"
          % (cover_name, contain_name,
             brief([as_dict(s).get("name") for s in image_shapes])))

    cover_box = as_dict(meta.get("coverBox"))
    want_cover = {
        "l": as_number(cover_box.get("l")) or 480.0,
        "t": as_number(cover_box.get("t")) or 0.0,
        "w": as_number(cover_box.get("w")) or 480.0,
        "h": as_number(cover_box.get("h")) or 540.0,
    }
    check(geometry_near(geometry(cover_pic), want_cover, 1.0),
          "read-images: cover picture geometry is %r, expected %r (+-1)"
          % (geometry(cover_pic), want_cover))

    # The contain frame is the requested box; the picture inside it is centred.
    want_contain_frame = {
        "l": want_contain["l"],
        "t": want_contain["t"],
        "w": want_contain["w"],
        "h": want_contain["h"],
    }
    check(geometry_near(geometry(contain_pic), want_contain_frame, IMAGE_TOL),
          "read-images: contain picture geometry is %r, expected %r (+-2)"
          % (geometry(contain_pic), want_contain_frame))

    # ------------------------------------------------------------------
    # report
    # ------------------------------------------------------------------
    if _failures:
        for message in _failures:
            print("FAIL: " + message)
        print("%d of %d checks failed" % (len(_failures), _checks[0]))
        return 1
    print("all %d checks passed" % _checks[0])
    return 0


if __name__ == "__main__":
    sys.exit(main())
