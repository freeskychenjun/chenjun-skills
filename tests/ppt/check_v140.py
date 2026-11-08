#!/usr/bin/env python3
"""Assertion checker for the v1.40 PPT acceptance driver (run_v140.ps1).

Reads the resp-<step>.json envelopes captured by run_v140.ps1 and checks the
five v1.40 acceptance assertions:

  A  `shape -Fill` / `format -Fill` really paint (read back the fill colour and
     reject the old white-block result)                      shape-fill, read-fill,
                                                             format-fill, read-fmt
  B  `shape -Type line` is refused with BAD_ARGS and no shape is drawn
                                                             shape-line, read-after-line
  C  hand-placed page numbers (12 pt digit text boxes in the footer band) are
     no longer reported as fontsize / pagenum majors         check-before
  D  the suppression does not over-reach: a blank page without a page number is
     still reported                                            check-after
  E  a cover that carries a hand page number is still reported  check-cover

The driver's JSON envelopes are read with utf-8-sig; every expected value here
is ASCII so a console-codepage quirk in the wrapper cannot hide a failure.

Usage: python check_v140.py --dir tests/ppt/out-v140
"""
import argparse
import json
import os
import sys

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

_failures = []
_checks = [0]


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


def hex_rgb(value):
    if not isinstance(value, str):
        return None
    text = value.strip()
    if text.startswith("#"):
        text = text[1:]
    if len(text) != 6:
        return None
    try:
        return tuple(int(text[i:i + 2], 16) for i in (0, 2, 4))
    except ValueError:
        return None


def hex_equals(value, expected):
    return hex_rgb(value) is not None and hex_rgb(value) == hex_rgb(expected)


def near(actual, expected, tolerance):
    return actual is not None and abs(actual - expected) <= tolerance


def is_digits(value):
    if not isinstance(value, str):
        return False
    text = value.strip()
    return text != "" and all("0" <= ch <= "9" for ch in text)


def issues_of(result):
    issues = result.get("issues")
    return issues if isinstance(issues, list) else []


def by_rule(result, rule):
    return [item for item in issues_of(result) if as_dict(item).get("rule") == rule]


def severity_of(issue):
    return str(as_dict(issue).get("severity", "")).lower()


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


# --------------------------------------------------------------------------
# A. fill / format -Fill really paint
# --------------------------------------------------------------------------

def check_fill_shape(folder, meta):
    fill_hex = str(meta.get("fillHex", "#EDA103"))
    fill_shape = str(meta.get("fillShape", "v140-fill"))

    added = load(folder, "shape-fill")
    if added is not None:
        name = str(added.get("added", ""))
        check(fill_shape.lower() in name.lower(),
              "A1 shape-fill: result.added is %r, expected the shape name %r"
              % (name, fill_shape))
        check(str(added.get("type", "")).lower() == "rect",
              "A1 shape-fill: result.type is %r, expected rect" % (added.get("type"),))

    result = load(folder, "read-fill")
    if result is None:
        return
    shapes = slide_shapes(result, 1)
    target = find_shape(shapes, fill_shape)
    if not check(target is not None,
                 "A1 read-fill: no shape named %r on slide 1 (shapes: %r)"
                 % (fill_shape, shape_names(shapes))):
        return
    check("fill" in target,
          "A1 read-fill: the shape object has no 'fill' field (%r); the v1.40"
          " helper (ShapeInfo in scripts/helper/ppt/WppHelper.cs) is not built"
          " into the daemon you are talking to" % (brief(target),))
    value = target.get("fill")
    check(hex_equals(value, fill_hex),
          "A1 read-fill: %s fill is %r, expected %r (write-before-Solid bug)"
          % (fill_shape, value, fill_hex))
    check(not hex_equals(value, "#FFFFFF"),
          "A1 read-fill: %s fill is #FFFFFF (the white-block regression)"
          % (fill_shape,))
    got = {
        "l": as_number(target.get("l")),
        "t": as_number(target.get("t")),
        "w": as_number(target.get("w")),
        "h": as_number(target.get("h")),
    }
    want = {"l": 100.0, "t": 100.0, "w": 200.0, "h": 60.0}
    check(all(near(got[key], want[key], 2.0) for key in want),
          "A1 read-fill: geometry is %r, expected l=100 t=100 w=200 h=60 (+-2pt)"
          % (got,))


def check_format_fill(folder, meta):
    fill_hex = str(meta.get("fillHex", "#EDA103"))
    format_hex = str(meta.get("formatHex", "#053B58"))
    fill_shape = str(meta.get("fillShape", "v140-fill"))
    format_shape = str(meta.get("formatShape", "v140-fmt"))

    result = load(folder, "format-fill")
    if result is not None:
        name = str(result.get("shape", ""))
        check(format_shape.lower() in name.lower(),
              "A2 format-fill: result.shape is %r, expected %r"
              % (name, format_shape))

    read_back = load(folder, "read-fmt")
    if read_back is None:
        return
    shapes = slide_shapes(read_back, 1)
    target = find_shape(shapes, format_shape)
    if not check(target is not None,
                 "A2 read-fmt: no shape named %r on slide 1 (shapes: %r)"
                 % (format_shape, shape_names(shapes))):
        return
    value = target.get("fill")
    check(hex_equals(value, format_hex),
          "A2 read-fmt: %s fill is %r, expected %r (format -Fill order bug)"
          % (format_shape, value, format_hex))
    check(not hex_equals(value, "#FFFFFF"),
          "A2 read-fmt: %s fill is #FFFFFF (the white-block regression)"
          % (format_shape,))
    # The first shape must keep its own colour: one fix, two shapes.
    other = find_shape(shapes, fill_shape)
    check(other is not None and hex_equals(other.get("fill"), fill_hex),
          "A2 read-fmt: %s fill is %r, expected it to stay %r"
          % (fill_shape, as_dict(other).get("fill"), fill_hex))


# --------------------------------------------------------------------------
# B. -Type line is refused and draws nothing
# --------------------------------------------------------------------------

def check_line_refused(folder):
    doc = read_envelope(folder, "shape-line")
    if doc is None:
        return
    check(doc.get("ok") is False,
          "B shape-line: ok is %r, expected false (a line shape must be refused)"
          % (doc.get("ok"),))
    error = as_dict(doc.get("error"))
    check(error.get("code") == "BAD_ARGS",
          "B shape-line: error.code is %r, expected BAD_ARGS (error=%r)"
          % (error.get("code"), error))
    message = str(error.get("message", ""))
    check("rect" in message.lower(),
          "B shape-line: error.message does not mention the rect divider recipe:"
          " %r" % (message,))
    check("line" in message.lower(),
          "B shape-line: error.message does not say it is about line shapes: %r"
          % (message,))

    read_back = load(folder, "read-after-line")
    if read_back is None:
        return
    shapes = slide_shapes(read_back, 1)
    check(len(shapes) == 2,
          "B read-after-line: slide 1 has %d shapes, expected 2 (the refused line"
          " must not have been drawn as an ellipse): %r"
          % (len(shapes), shape_names(shapes)))
    stray = [as_dict(shape) for shape in shapes
             if (as_number(as_dict(shape).get("h")) or 0.0) < 10.0]
    check(not stray,
          "B read-after-line: a shape with a line-like height is on the page"
          " (%r); the old code drew an ellipse here" % (stray,))


# --------------------------------------------------------------------------
# C. hand page numbers are furniture, not findings
# --------------------------------------------------------------------------

def check_before(folder):
    result = load(folder, "check-before")
    if result is None:
        return
    slides = as_number(result.get("slides"))
    check(slides == 5.0,
          "C check-before: slides is %r, expected 5 (the fixture deck)" % (slides,))

    fontsize = by_rule(result, "fontsize")
    body_text = [item for item in fontsize
                 if "body text" in str(as_dict(item).get("detail", "")).lower()]
    check(not body_text,
          "C check-before: a fontsize issue still calls the 12 pt page numbers body"
          " text: %r" % (body_text,))
    check(not fontsize,
          "C check-before: unexpected fontsize issue(s) on a deck whose body text is"
          " 18 pt and whose page numbers are 12 pt furniture: %r" % (fontsize,))

    pagenum = by_rule(result, "pagenum")
    check(not pagenum,
          "C check-before: pagenum issue(s) on hand-numbered pages (the hand-placed"
          " page numbers are not seen as visible): %r" % (pagenum,))

    summary = as_dict(result.get("summary"))
    check(as_number(summary.get("blocker")) == 0.0,
          "C check-before: summary.blocker is %r, expected 0 (summary=%r)"
          % (summary.get("blocker"), summary))
    check(as_number(summary.get("major")) == 0.0,
          "C check-before: summary.major is %r, expected 0 (the deck has no other"
          " defect): %r" % (summary.get("major"), issues_of(result)))


def check_read_deck(folder, meta):
    """Fixture sanity: the page numbers really are plain digit text boxes."""
    result = load(folder, "read-deck")
    if result is None:
        return
    check(len(slide_items(result)) == 5,
          "C read-deck: read returned %d slides, expected 5"
          % (len(slide_items(result)),))

    expected = [str(n) for n in range(2, int(meta.get("deckPages", 5)) + 1)]
    for slide_no in range(2, int(meta.get("deckPages", 5)) + 1):
        shapes = slide_shapes(result, slide_no)
        numbered = [as_dict(shape) for shape in shapes
                    if is_digits(str(as_dict(shape).get("text", "")))]
        check(bool(numbered),
              "C read-deck: slide %d has no digit text box (shapes: %r)"
              % (slide_no, shapes))
        if not numbered:
            continue
        number = numbered[0]
        check(str(number.get("text", "")).strip() == str(slide_no),
              "C read-deck: slide %d page number is %r"
              % (slide_no, number.get("text")))
        top = as_number(number.get("t"))
        check(top is not None and top >= 540.0 * 0.75,
              "C read-deck: slide %d page number top is %r, expected >= 405 (the"
              " footer band the rule keys on)" % (slide_no, top))
        check(number.get("ph") is None,
              "C read-deck: slide %d page number is a placeholder (%r), not a hand"
              " text box" % (slide_no, number.get("ph")))

    cover_shapes = slide_shapes(result, 1)
    cover_digits = [shape for shape in cover_shapes
                    if is_digits(str(as_dict(shape).get("text", "")))]
    check(not cover_digits,
          "C read-deck: the cover already has a page number (%r); the fixture must"
          " leave it out so check-before proves page 1 is clean"
          % ([as_dict(shape).get("text") for shape in cover_digits],))
    check(len(expected) == 4,
          "C read-deck: fixture meta lists %r page numbers, expected 2..5" % (expected,))


# --------------------------------------------------------------------------
# D. a blank page without a page number is still reported
# --------------------------------------------------------------------------

def check_after(folder, meta):
    added = load(folder, "slide-add")
    at = int(meta.get("addedSlideAt", 6))
    if added is not None:
        check(as_number(added.get("added")) == float(at),
              "D slide-add: result.added is %r, expected %d"
              % (added.get("added"), at))
        check(as_number(added.get("slides")) == float(at),
              "D slide-add: result.slides is %r, expected %d"
              % (added.get("slides"), at))

    result = load(folder, "check-after")
    if result is None:
        return
    check(as_number(result.get("slides")) == float(at),
          "D check-after: slides is %r, expected %d"
          % (result.get("slides"), at))

    pagenum = by_rule(result, "pagenum")
    check(len(pagenum) == 1,
          "D check-after: %d pagenum issue(s), expected exactly 1 (the appended"
          " blank page): %r" % (len(pagenum), pagenum))
    if len(pagenum) != 1:
        return
    issue = as_dict(pagenum[0])
    check(as_number(issue.get("slide")) == float(at),
          "D check-after: the pagenum issue is on slide %r, expected %d"
          % (issue.get("slide"), at))
    check(severity_of(issue) == "major",
          "D check-after: pagenum severity is %r, expected major"
          % (issue.get("severity"),))
    check("no visible slide number" in str(issue.get("detail", "")).lower(),
          "D check-after: pagenum detail is %r, expected the 'no visible slide"
          " number' message" % (issue.get("detail"),))

    summary = as_dict(result.get("summary"))
    check(as_number(summary.get("blocker")) == 0.0,
          "D check-after: summary.blocker is %r, expected 0"
          % (summary.get("blocker"),))
    fontsize = by_rule(result, "fontsize")
    check(not fontsize,
          "D check-after: the 12 pt hand page numbers on slides 2..5 became fontsize"
          " issues again after the slide was appended: %r" % (fontsize,))


# --------------------------------------------------------------------------
# E. a cover with a hand page number is still reported
# --------------------------------------------------------------------------

def check_cover(folder):
    result = load(folder, "check-cover")
    if result is None:
        return
    check(as_number(result.get("slides")) == 1.0,
          "E check-cover: slides is %r, expected 1" % (result.get("slides"),))

    pagenum = by_rule(result, "pagenum")
    check(len(pagenum) == 1,
          "E check-cover: %d pagenum issue(s), expected exactly 1 for the cover"
          " with a hand page number: %r" % (len(pagenum), pagenum))
    if len(pagenum) != 1:
        return
    issue = as_dict(pagenum[0])
    check(as_number(issue.get("slide")) == 1.0,
          "E check-cover: the pagenum issue is on slide %r, expected 1"
          % (issue.get("slide"),))
    check(severity_of(issue) == "major",
          "E check-cover: pagenum severity is %r, expected major"
          % (issue.get("severity"),))
    check("the cover shows a slide number" in str(issue.get("detail", "")).lower(),
          "E check-cover: pagenum detail is %r, expected 'the cover shows a slide"
          " number'" % (issue.get("detail"),))

    fontsize = by_rule(result, "fontsize")
    check(not fontsize,
          "E check-cover: the cover's 12 pt page number is still a fontsize issue:"
          " %r" % (fontsize,))
    summary = as_dict(result.get("summary"))
    check(as_number(summary.get("blocker")) == 0.0,
          "E check-cover: summary.blocker is %r, expected 0"
          % (summary.get("blocker"),))


def main():
    parser = argparse.ArgumentParser(description="Check v1.40 PPT acceptance responses")
    parser.add_argument("--dir", required=True, help="driver output folder")
    args = parser.parse_args()

    meta_path = os.path.join(args.dir, "v140-meta.json")
    try:
        with open(meta_path, "r", encoding="utf-8-sig") as fh:
            meta = json.load(fh)
        if not isinstance(meta, dict):
            raise ValueError("not a JSON object")
    except Exception as exc:  # noqa: BLE001
        print("cannot read %s: %s" % (meta_path, exc))
        return 1

    check_fill_shape(args.dir, meta)
    check_format_fill(args.dir, meta)
    check_line_refused(args.dir)
    check_before(args.dir)
    check_read_deck(args.dir, meta)
    check_after(args.dir, meta)
    check_cover(args.dir)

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
