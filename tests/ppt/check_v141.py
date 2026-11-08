#!/usr/bin/env python3
"""Assertion checker for the v1.41 PPT acceptance driver (run_v141.ps1).

Reads the resp-<step>.json envelopes captured by run_v141.ps1 and checks the
three v1.41 acceptance assertions:

  1  a text write / a font change no longer lets WPS shrink the text frame:
     textbox -H 48 must read back h == 48, format on the 600x330 box must read
     back h == 330, and format's readBack carries fontFarEast + h
                                          textbox-multi, textbox-single,
                                          read-boxes, format-one,
                                          read-after-format
  2  \\n is a real paragraph break: the three-line textbox and the two-line
     text -Items write must read back as separate lines, and needHeight must be
     estimated from the line count (three 18 pt lines >> one line)
                                          textbox-multi, textbox-single,
                                          read-boxes, text-items-good,
                                          read-after-text
  3  a failing text -Items names the item and the slide, says nothing was
     changed, and the good item of the same batch did not land either
                                          text-items-bad, read-after-bad

Envelopes are read with utf-8-sig. The only non-ASCII strings asserted here are
the fixture's own Chinese lines; everything else is ASCII. If a Chinese line
comes back mangled, the failure message says so - that is a transport problem
(wrapper stdout encoding), not a helper regression.

Usage: python check_v141.py --dir tests/ppt/out-v141
"""
import argparse
import json
import os
import sys

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

_failures = []
_checks = [0]

# Geometry tolerance: WPS rounds shape geometry to 0.1 pt.
TOL = 0.5


def fail(message):
    _failures.append(message)


def check(condition, message):
    _checks[0] += 1
    if not condition:
        fail(message)
    return bool(condition)


def brief(value):
    try:
        return json.dumps(value, ensure_ascii=False)[:400]
    except (TypeError, ValueError):
        return repr(value)[:400]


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
    """Load one resp envelope; return its result dict or None after failing."""
    doc = read_envelope(folder, name)
    if doc is None:
        return None
    if not doc.get("ok"):
        fail("%s: ok is not true: %s" % (name, brief(doc)))
        return None
    result = doc.get("result")
    if not isinstance(result, dict):
        fail("%s: result is not an object: %s" % (name, brief(doc)))
        return None
    return result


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
    return actual is not None and abs(actual - expected) <= tolerance


def lines_of(text):
    """Paragraph lines of a helper string (read returns LF, WPS uses CR)."""
    if not isinstance(text, str):
        return None
    return text.replace("\r\n", "\n").replace("\r", "\n").split("\n")


def slide_items(result):
    items = result.get("items")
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
    wanted = name.lower()
    for shape in shapes:
        entry = as_dict(shape)
        if str(entry.get("name", "")).lower() == wanted:
            return entry
    for shape in shapes:
        entry = as_dict(shape)
        if wanted in str(entry.get("name", "")).lower():
            return entry
    return None


def shape_names(shapes):
    return [str(as_dict(shape).get("name", "")) for shape in shapes]


def geometry(shape):
    return {
        "l": as_number(as_dict(shape).get("l")),
        "t": as_number(as_dict(shape).get("t")),
        "w": as_number(as_dict(shape).get("w")),
        "h": as_number(as_dict(shape).get("h")),
    }


def check_geometry(shape, label, want):
    got = geometry(shape)
    check(all(near(got[key], want[key]) for key in want),
          "%s: geometry is %r, expected %r (+-%g pt)"
          % (label, got, want, TOL))


# --------------------------------------------------------------------------
# 1. a text write / a font change keeps the frame the caller asked for
# --------------------------------------------------------------------------

def check_frames(folder, meta):
    box_name = str(meta.get("boxName", "v141-box"))
    one_name = str(meta.get("oneName", "v141-one"))
    box_h = as_number(meta.get("boxH")) or 48.0
    box_w = as_number(meta.get("boxW")) or 700.0
    box_l = as_number(meta.get("boxL")) or 120.0
    box_t = as_number(meta.get("boxT")) or 380.0

    result = load(folder, "textbox-multi")
    multi_need = None
    if result is not None:
        added = str(result.get("added", ""))
        check(box_name.lower() in added.lower(),
              "1 textbox-multi: result.added is %r, expected the box name %r"
              % (added, box_name))
        check(near(as_number(result.get("boxHeight")), box_h),
              "1 textbox-multi: result.boxHeight is %r, expected %g (the helper"
              " read the box back after the write)"
              % (result.get("boxHeight"), box_h))
        multi_need = as_number(result.get("needHeight"))
        check(multi_need is not None and multi_need > 60.0,
              "1/2 textbox-multi: needHeight is %r, expected > 60 pt for three"
              " 18 pt lines (it used to be estimated as one line)" % (result.get("needHeight"),))
        check(result.get("fits") is False,
              "1/2 textbox-multi: fits is %r, expected false (three 18 pt lines"
              " do not fit a 48 pt box)" % (result.get("fits"),))
        font = as_dict(result.get("font"))
        check(str(font.get("nameFarEast", "")).lower() == "arial",
              "1 textbox-multi: font.nameFarEast is %r, expected Arial"
              % (font.get("nameFarEast"),))
        check(near(as_number(font.get("size")), 18.0),
              "1 textbox-multi: font.size is %r, expected 18" % (font.get("size"),))

    single = load(folder, "textbox-single")
    if single is not None:
        one_need = as_number(single.get("needHeight"))
        check(one_need is not None and one_need < 40.0,
              "2 textbox-single: needHeight is %r, expected < 40 pt for one"
              " 18 pt line" % (single.get("needHeight"),))
        check(single.get("fits") is True,
              "2 textbox-single: fits is %r, expected true (one 18 pt line fits"
              " a 48 pt box)" % (single.get("fits"),))
        if one_need is not None and multi_need is not None:
            check(multi_need > one_need + 25.0,
                  "2 textbox needHeight: three lines %r vs one line %r; the"
                  " three-line estimate must be at least 25 pt taller"
                  % (multi_need, one_need))

    read_back = load(folder, "read-boxes")
    if read_back is not None:
        shapes = slide_shapes(read_back, 1)
        box = find_shape(shapes, box_name)
        if check(box is not None,
                 "1 read-boxes: no shape named %r on slide 1 (shapes: %r)"
                 % (box_name, shape_names(shapes))):
            check_geometry(box, "1 read-boxes " + box_name,
                           {"l": box_l, "t": box_t, "w": box_w, "h": box_h})
            lines = lines_of(as_dict(box).get("text"))
            check(lines is not None and len(lines) == 3,
                  "2 read-boxes: %s text is %r, expected 3 lines (the \\n became"
                  " one paragraph mark each; the old code collapsed them to a"
                  " single line separated by spaces)" % (box_name, as_dict(box).get("text")))
            if lines is not None and len(lines) == 3:
                check([line.strip() for line in lines] == ["行一", "行二", "行三"],
                      "2 read-boxes: %s lines are %r, expected the fixture's"
                      " three Chinese lines (if this is mojibake, the wrapper"
                      " stdout encoding mangled the response, not the helper)"
                      % (box_name, lines))
        one = find_shape(shapes, one_name)
        if check(one is not None,
                 "1 read-boxes: no shape named %r on slide 1 (shapes: %r)"
                 % (one_name, shape_names(shapes))):
            check(near(geometry(one)["h"], box_h),
                  "1 read-boxes: %s h is %r, expected %g"
                  % (one_name, geometry(one)["h"], box_h))

    fmt = load(folder, "format-one")
    if fmt is not None:
        check(str(fmt.get("shape", "")).lower() == "body1",
              "1 format-one: result.shape is %r, expected body1" % (fmt.get("shape"),))
        read_back_info = as_dict(fmt.get("readBack"))
        check("fontFarEast" in read_back_info,
              "1 format-one: readBack has no 'fontFarEast' key (%r); the v1.41"
              " helper (FormatCmd in scripts/helper/ppt/WppHelper.cs) is not"
              " built into the daemon you are talking to" % (brief(read_back_info),))
        check(str(read_back_info.get("fontFarEast", "")).lower() == "arial",
              "1 format-one: readBack.fontFarEast is %r, expected Arial"
              % (read_back_info.get("fontFarEast"),))
        check(near(as_number(read_back_info.get("h")), 330.0),
              "1 format-one: readBack.h is %r, expected 330 (a font change must"
              " not collapse the box)" % (read_back_info.get("h"),))

    after = load(folder, "read-after-format")
    if after is not None:
        shapes = slide_shapes(after, 1)
        body = find_shape(shapes, "body1")
        if check(body is not None,
                 "1 read-after-format: no shape named 'body1' on slide 1"
                 " (shapes: %r)" % (shape_names(shapes),)):
            check_geometry(body, "1 read-after-format body1",
                           {"l": 120.0, "t": 120.0, "w": 600.0, "h": 330.0})
            check(near(as_number(as_dict(body).get("size")), 16.0),
                  "1 read-after-format: body1 size is %r, expected 16"
                  % (as_dict(body).get("size"),))


# --------------------------------------------------------------------------
# 2. multi-line text really is multi-line (text -Items path)
# --------------------------------------------------------------------------

def check_text_items(folder, meta, baseline_h=None):
    shape_name = str(meta.get("textItemsShape", "body2"))
    slide_no = as_number(meta.get("textItemsSlide")) or 2.0
    expected = meta.get("textItemsLines") or ["Alpha line", "Beta line"]
    # The height the shape had before the text write (read-boxes reads the
    # whole deck): a text write must leave it alone.  Falls back to the fixture
    # height when the baseline read is missing.
    want_h = baseline_h if baseline_h is not None else 200.0

    result = load(folder, "text-items-good")
    if result is not None:
        check(as_number(result.get("count")) == 1.0,
              "2 text-items-good: result.count is %r, expected 1"
              % (result.get("count"),))
        applied = result.get("applied")
        applied = applied if isinstance(applied, list) else []
        first = as_dict(applied[0]) if applied else {}
        check(str(first.get("shape", "")).lower() == shape_name.lower(),
              "2 text-items-good: applied[0].shape is %r, expected %r"
              % (first.get("shape"), shape_name))

    read_back = load(folder, "read-after-text")
    if read_back is None:
        return
    shapes = slide_shapes(read_back, int(slide_no))
    target = find_shape(shapes, shape_name)
    if not check(target is not None,
                 "2 read-after-text: no shape named %r on slide %d (shapes: %r)"
                 % (shape_name, int(slide_no), shape_names(shapes))):
        return
    lines = lines_of(as_dict(target).get("text"))
    check(lines is not None and len(lines) == len(expected),
          "2 read-after-text: %s text is %r, expected %d lines"
          % (shape_name, as_dict(target).get("text"), len(expected)))
    if lines is not None and len(lines) == len(expected):
        check([line.strip() for line in lines] == list(expected),
              "2 read-after-text: %s lines are %r, expected %r"
              % (shape_name, lines, list(expected)))
    check(near(geometry(target)["h"], want_h),
          "2 read-after-text: %s h is %r, expected %g (the height it had before"
          " the write; a text write must not resize the shape either)"
          % (shape_name, geometry(target)["h"], want_h))


# --------------------------------------------------------------------------
# 3. a failing text -Items batch names the item + slide and writes nothing
# --------------------------------------------------------------------------

def check_bad_items(folder, meta):
    bad_shape = str(meta.get("badItemsShape", "NoSuchShape 9"))
    bad_slide = as_number(meta.get("badItemsSlide")) or 5.0
    land_text = str(meta.get("landText", "SHOULD NOT LAND"))

    doc = read_envelope(folder, "text-items-bad")
    if doc is not None:
        check(doc.get("ok") is False,
              "3 text-items-bad: ok is %r, expected false (item 2 names a shape"
              " that does not exist)" % (doc.get("ok"),))
        error = as_dict(doc.get("error"))
        check(error.get("code") == "BAD_ARGS",
              "3 text-items-bad: error.code is %r, expected BAD_ARGS (error=%r)"
              % (error.get("code"), error))
        message = str(error.get("message", ""))
        folded = message.lower()
        check("item 2 of 2" in folded,
              "3 text-items-bad: message does not name the failing item: %r" % (message,))
        check(("slide " + str(int(bad_slide))) in folded,
              "3 text-items-bad: message does not name slide %d: %r"
              % (int(bad_slide), message))
        check("no item was changed" in folded,
              "3 text-items-bad: message does not say nothing was changed: %r"
              % (message,))
        check(bad_shape.lower() in folded,
              "3 text-items-bad: message does not name the missing shape %r: %r"
              % (bad_shape, message))

    read_back = load(folder, "read-after-bad")
    if read_back is None:
        return
    shapes = slide_shapes(read_back, 1)
    body = find_shape(shapes, "body1")
    if check(body is not None,
             "3 read-after-bad: no shape named 'body1' on slide 1 (shapes: %r)"
             % (shape_names(shapes),)):
        text = str(as_dict(body).get("text", "")).strip()
        check(text == "Original one line",
              "3 read-after-bad: body1 text is %r, expected 'Original one line';"
              " the good item of the failed batch must not have been written"
              % (text,))
        check(land_text not in text,
              "3 read-after-bad: body1 carries the failed batch's text %r"
              % (text,))
        check(near(geometry(body)["h"], 330.0),
              "3 read-after-bad: body1 h is %r, expected 330 (the failed batch"
              " must touch nothing)" % (geometry(body)["h"],))

    shapes = slide_shapes(read_back, 2)
    body2 = find_shape(shapes, "body2")
    if check(body2 is not None,
             "3 read-after-bad: no shape named 'body2' on slide 2 (shapes: %r)"
             % (shape_names(shapes),)):
        lines = lines_of(as_dict(body2).get("text")) or []
        check(len(lines) == 2,
              "3 read-after-bad: body2 text is %r, expected the two lines from"
              " the earlier successful batch" % (as_dict(body2).get("text"),))


# --------------------------------------------------------------------------
# main
# --------------------------------------------------------------------------

def main(argv=None):
    parser = argparse.ArgumentParser(description="Check the v1.41 PPT acceptance run.")
    parser.add_argument("--dir", required=True, help="folder with resp-*.json")
    args = parser.parse_args(argv)

    folder = os.path.abspath(args.dir)
    if not os.path.isdir(folder):
        print("missing output folder " + folder)
        return 1

    meta = {}
    meta_path = os.path.join(folder, "v141-meta.json")
    if os.path.isfile(meta_path):
        try:
            with open(meta_path, "r", encoding="utf-8-sig") as fh:
                meta = json.load(fh)
        except Exception as exc:  # noqa: BLE001
            print("FAIL %s: meta not readable (%s)" % (meta_path, exc))

    check_frames(folder, meta)

    baseline_h = None
    baseline = load(folder, "read-boxes")
    if baseline is not None:
        shape_name = str(meta.get("textItemsShape", "body2"))
        slide_no = int(as_number(meta.get("textItemsSlide")) or 2.0)
        found = find_shape(slide_shapes(baseline, slide_no), shape_name)
        if found is not None:
            baseline_h = geometry(found)["h"]
    check_text_items(folder, meta, baseline_h)
    check_bad_items(folder, meta)

    for message in _failures:
        print("FAIL " + message)
    if _failures:
        print("%d check(s) failed (%d assertion(s) executed)"
              % (len(_failures), _checks[0]))
        return 1
    print("all %d checks passed" % _checks[0])
    return 0


if __name__ == "__main__":
    sys.exit(main())
