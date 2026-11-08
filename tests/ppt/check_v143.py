#!/usr/bin/env python3
"""Assertion checker for the v1.43 PPT acceptance driver (run_v143.ps1).

Reads the resp-<step>.json envelopes captured by run_v143.ps1 plus
v143-meta.json (the fixture's own description of the deck) and checks the three
v1.43 acceptance areas:

  1  read-before reports the fixture as built: both named shapes exist, l/t/w/h
     are the requested 800x60 and 800x330 (not the 36.3 / 85.6 pt a pre-v1.43
     sweep left behind), the text is the fixture text and the face is the
     fixture face (Microsoft YaHei)                       read-before
  2  `ppt font -Font <target>` sweeps the deck and keeps every frame: the
     report counts both shapes, and read-after repeats every l/t/w/h of
     read-before (+-0.5 pt) while the face becomes the requested one and the
     text stays put                                     font, read-after
  3  the v1.41 geometry guard and the v1.42 typeface guard still hold together:
     after `text ... -Text <one paragraph>` the body keeps its original
     geometry, shows the new text and still reports the swept face
                                                  text, read-after-text

Envelopes and the meta file are read with utf-8-sig.  This file is pure ASCII:
the only non-ASCII literals are written as \\uXXXX escapes.

Usage: python check_v143.py --dir tests/ppt/out-v143
"""
import argparse
import json
import os
import sys

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

_failures = []
_checks = [0]

# WPS rounds shape geometry to 0.1 pt; the fixture is built at whole points.
TOL = 0.5

GEOMETRY_KEYS = ("l", "t", "w", "h")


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


def same_font_any(value, expected_names):
    return any(same_font(value, name) for name in expected_names)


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
    path = os.path.join(folder, "v143-meta.json")
    try:
        with open(path, "r", encoding="utf-8-sig") as fh:
            doc = json.load(fh)
    except Exception as exc:  # noqa: BLE001 - report, never crash
        fail("v143-meta.json: missing or not valid JSON (%s)" % (exc,))
        return {}
    if not isinstance(doc, dict):
        fail("v143-meta.json: not a JSON object")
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
    return dict((key, as_number(entry.get(key))) for key in GEOMETRY_KEYS)


def box_geometry(box):
    """The meta box (l/t/w/h) as a comparable geometry dict."""
    entry = as_dict(box)
    return dict((key, as_number(entry.get(key))) for key in GEOMETRY_KEYS)


def geometry_near(got, want, tolerance=TOL):
    return all(near(got.get(key), want.get(key), tolerance)
               for key in GEOMETRY_KEYS)


def check_geometry(label, got, want, tolerance=TOL):
    """One check for the whole box: l, t, w and h together."""
    check(geometry_near(got, want, tolerance),
          "%s: geometry is %s, expected %s (+-%g pt)"
          % (label, brief(got), brief(want), tolerance))


def check_geometry_parts(label, got, want, tolerance=TOL):
    """One check per property, so a failure names the property that moved."""
    for key in GEOMETRY_KEYS:
        check(near(got.get(key), want.get(key), tolerance),
              "%s: %s is %r, expected %r (+-%g pt)"
              % (label, key, got.get(key), want.get(key), tolerance))


def check_shape(label, result, slide_no, name):
    """Locate one named shape; returns it as a dict (possibly {} after failing)."""
    shapes = slide_shapes(result, slide_no)
    found = find_shape(shapes, name)
    check(found is not None,
          "%s: no shape named %r on slide %d (shapes: %s)"
          % (label, name, slide_no,
             brief([as_dict(s).get("name") for s in shapes])))
    return as_dict(found)


def main(argv=None):
    parser = argparse.ArgumentParser(description="Check the v1.43 PPT responses.")
    parser.add_argument("--dir", required=True, help="folder with resp-*.json")
    args = parser.parse_args(argv)
    folder = os.path.abspath(args.dir)

    meta = load_meta(folder)
    pages = as_number(meta.get("deckPages")) or 2.0
    title_name = str(meta.get("titleShape", "v143-title"))
    title_slide = int(as_number(meta.get("titleSlide")) or 1)
    title_box = box_geometry(meta.get("titleBox")
                             or {"l": 80.0, "t": 60.0, "w": 800.0, "h": 60.0})
    title_text = str(meta.get("titleText", ""))
    title_font_ea = str(meta.get("titleFontFarEast",
                                 "\u5fae\u8f6f\u96c5\u9ed1"))
    body_name = str(meta.get("bodyShape", "v143-body"))
    body_slide = int(as_number(meta.get("bodySlide")) or 2)
    body_box = box_geometry(meta.get("bodyBox")
                            or {"l": 80.0, "t": 140.0, "w": 800.0, "h": 330.0})
    body_text = norm_text(str(meta.get("bodyText", "")))
    body_lines = meta.get("bodyLines")
    body_line_count = len(body_lines) if isinstance(body_lines, list) else 3
    body_font_ea = str(meta.get("bodyFontFarEast",
                                "\u5fae\u8f6f\u96c5\u9ed1"))
    font_target = str(meta.get("fontTarget", "\u5b8b\u4f53"))
    aliases = meta.get("fontTargetAliases")
    font_aliases = ([font_target] + [str(a) for a in aliases]
                    if isinstance(aliases, list) else [font_target, "SimSun"])
    body_text_after = str(meta.get("bodyTextAfter", ""))

    # ------------------------------------------------------------------
    # 1. the fixture as built (read-before)
    # ------------------------------------------------------------------
    before = load(folder, "read-before")
    items = slide_items(before)
    check(as_number(before.get("slides")) == pages and len(items) == pages,
          "read-before: expected %g pages read over 2 items, got slides=%r"
          " items=%s" % (pages, before.get("slides"), brief(items)))
    check(any(as_number(as_dict(i).get("i")) == float(title_slide)
              for i in items),
          "read-before: slide %d is missing (items: %s)"
          % (title_slide, brief([as_dict(i).get("i") for i in items])))
    check(any(as_number(as_dict(i).get("i")) == float(body_slide)
              for i in items),
          "read-before: slide %d is missing (items: %s)"
          % (body_slide, brief([as_dict(i).get("i") for i in items])))

    title_before = check_shape("read-before", before, title_slide, title_name)
    title_geo_before = geometry(title_before)
    check_geometry("read-before title", title_geo_before, title_box)
    check(norm_text(title_before.get("text")) == title_text,
          "read-before: title text is %r, expected %r"
          % (title_before.get("text"), title_text))
    check(same_font(title_before.get("fontFarEast"), title_font_ea),
          "read-before: title fontFarEast is %r, expected the fixture face %r"
          % (title_before.get("fontFarEast"), title_font_ea))

    body_before = check_shape("read-before", before, body_slide, body_name)
    body_geo_before = geometry(body_before)
    check_geometry("read-before body", body_geo_before, body_box)
    body_text_before = norm_text(body_before.get("text"))
    check(body_text_before == body_text,
          "read-before: body text is %r, expected %r"
          % (body_before.get("text"), body_text))
    check(len([line for line in (body_text_before or "").splitlines()
               if line.strip()]) == body_line_count,
          "read-before: body has %d non-empty lines, expected %d real paragraphs"
          % (len([line for line in (body_text_before or "").splitlines()
                  if line.strip()]), body_line_count))
    check(same_font(body_before.get("fontFarEast"), body_font_ea),
          "read-before: body fontFarEast is %r, expected the fixture face %r"
          % (body_before.get("fontFarEast"), body_font_ea))

    # ------------------------------------------------------------------
    # 2. the whole-deck font sweep keeps the geometry
    # ------------------------------------------------------------------
    font = load(folder, "font")
    shapes_swept = as_number(font.get("shapes"))
    check(shapes_swept is not None and shapes_swept >= 2.0,
          "font: result.shapes is %r, expected at least 2 (both text shapes)"
          % (font.get("shapes"),))
    check(as_number(font.get("failed")) == 0.0,
          "font: failed is %r, expected 0" % (font.get("failed"),))

    after = load(folder, "read-after")
    title_after = check_shape("read-after", after, title_slide, title_name)
    check_geometry_parts("read-after title", geometry(title_after),
                         title_geo_before)
    check(norm_text(title_after.get("text")) == title_text,
          "read-after: title text is %r, expected it unchanged at %r"
          % (title_after.get("text"), title_text))
    check(same_font_any(title_after.get("fontFarEast"), font_aliases)
          and same_font_any(title_after.get("font"), font_aliases),
          "read-after: title font is %r/%r, expected %r after the sweep"
          % (title_after.get("font"), title_after.get("fontFarEast"),
             font_target))

    body_after = check_shape("read-after", after, body_slide, body_name)
    check_geometry_parts("read-after body", geometry(body_after),
                         body_geo_before)
    check(norm_text(body_after.get("text")) == body_text_before,
          "read-after: body text is %r, expected it unchanged at %r"
          % (body_after.get("text"), body_text_before))
    check(same_font_any(body_after.get("fontFarEast"), font_aliases)
          and same_font_any(body_after.get("font"), font_aliases),
          "read-after: body font is %r/%r, expected %r after the sweep"
          % (body_after.get("font"), body_after.get("fontFarEast"), font_target))

    # ------------------------------------------------------------------
    # 3. a text rewrite: geometry (v1.41) and typeface (v1.42) both survive
    # ------------------------------------------------------------------
    text = load(folder, "text")
    applied = text.get("applied")
    applied = applied if isinstance(applied, list) else []
    check(as_number(text.get("count")) == 1.0 and len(applied) == 1,
          "text: count is %r (expected 1) with %d applied item(s)"
          % (text.get("count"), len(applied)))
    first = as_dict(applied[0]) if applied else {}
    check(str(first.get("shape", "")) == body_name,
          "text: applied shape is %r, expected %r"
          % (first.get("shape"), body_name))
    check(norm_text(first.get("textAfter")) == body_text_after,
          "text: textAfter is %r, expected %r"
          % (first.get("textAfter"), body_text_after))

    after_text = load(folder, "read-after-text")
    body_final = check_shape("read-after-text", after_text, body_slide,
                             body_name)
    check_geometry_parts("read-after-text body", geometry(body_final),
                         body_geo_before)
    check(norm_text(body_final.get("text")) == body_text_after,
          "read-after-text: body text is %r, expected %r"
          % (body_final.get("text"), body_text_after))
    check(same_font_any(body_final.get("fontFarEast"), font_aliases)
          and same_font_any(body_final.get("font"), font_aliases),
          "read-after-text: body font is %r/%r, expected the sweep's %r to"
          " survive the rewrite"
          % (body_final.get("font"), body_final.get("fontFarEast"),
             font_target))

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
