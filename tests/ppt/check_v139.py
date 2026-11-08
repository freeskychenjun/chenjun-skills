#!/usr/bin/env python3
"""Assertion checker for the v1.39 PPT acceptance driver (run_v139.ps1).

Reads the resp-<step>.json envelopes captured by run_v139.ps1 and checks the
nine v1.39 acceptance assertions from
docs/feedback/2026-11-05-ppt-photo-page-session.md.  Python is used here (not
PowerShell) because several expected values are Chinese strings.

Usage: python check_v139.py --dir tests/ppt/out-v139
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


def load(folder, name):
    """Load one resp envelope; return its result dict or None after failing."""
    path = os.path.join(folder, "resp-" + name + ".json")
    try:
        with open(path, "r", encoding="utf-8-sig") as fh:
            doc = json.load(fh)
    except Exception as exc:  # noqa: BLE001 - report, never crash
        fail("%s: response missing or not valid JSON (%s)" % (name, exc))
        return None
    if not isinstance(doc, dict) or not doc.get("ok"):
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


def pick(mapping, *names):
    """Return the first present key among names (tolerant of key naming)."""
    for name in names:
        if name in mapping:
            return mapping[name]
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


def near(actual, expected, tolerance):
    return actual is not None and abs(actual - expected) <= tolerance


def is_light(rgb):
    if rgb is None:
        return False
    r, g, b = rgb
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255.0 > 0.55


def hex_equals(value, expected):
    rgb = hex_rgb(value)
    other = hex_rgb(expected)
    return rgb is not None and other is not None and rgb == other


def supersampled(result):
    """Tolerate bool true or an object carrying factor/enabled."""
    value = result.get("supersampled")
    if isinstance(value, bool):
        return value
    if isinstance(value, dict):
        factor = as_number(value.get("factor"))
        if factor is not None:
            return factor >= 2.0
        return bool(value.get("enabled"))
    value = result.get("supersample")
    if isinstance(value, dict):
        factor = as_number(value.get("factor"))
        return factor is not None and factor >= 2.0
    return False


def image_width(path):
    try:
        from PIL import Image
        with Image.open(path) as image:
            return image.width
    except Exception:  # noqa: BLE001 - missing file is reported by caller
        return None


# --------------------------------------------------------------------------
# assertions
# --------------------------------------------------------------------------

def check_textbox_default(folder):
    result = load(folder, "textbox-default")
    if result is None:
        return
    font = as_dict(result.get("font"))
    name_far_east = pick(font, "nameFarEast", "name")
    check(name_far_east == "\u5fae\u8f6f\u96c5\u9ed1",
          "A1 textbox-default: font.nameFarEast is %r, expected \u5fae\u8f6f\u96c5\u9ed1 (font=%r)"
          % (name_far_east, font))
    margins = as_dict(result.get("margins"))
    got = {key: as_number(pick(margins, key)) for key in ("l", "t", "r", "b")}
    check(all(near(value, 0.0, 0.5) for value in got.values()),
          "A1 textbox-default: margins are %r, expected all 0" % (got,))
    check(result.get("fits") is True,
          "A1 textbox-default: fits is %r, expected true" % (result.get("fits"),))


def check_textbox_overflow(folder):
    result = load(folder, "textbox-overflow")
    if result is None:
        return
    fits = result.get("fits")
    need = as_number(result.get("needHeight"))
    check(fits is False or (need is not None and need > 24.0),
          "A2 textbox-overflow: fits=%r needHeight=%r, expected fits false or needHeight > 24"
          % (fits, need))
    if need is None:
        fail("A2 textbox-overflow: needHeight missing from result")
        return
    note = result.get("note")
    note_text = note if isinstance(note, str) else ""
    candidates = {str(int(round(need))), "%.1f" % need, "%.0f" % need}
    check(any(candidate in note_text for candidate in candidates),
          "A2 textbox-overflow: note does not mention needHeight %r (note=%r)"
          % (need, note_text))


def check_textbox_font(folder):
    result = load(folder, "textbox-font")
    if result is None:
        return
    font = as_dict(result.get("font"))
    name_far_east = pick(font, "nameFarEast", "name")
    check(name_far_east == "\u7b49\u7ebf",
          "A3 textbox-font: font.nameFarEast is %r, expected \u7b49\u7ebf (font=%r)"
          % (name_far_east, font))


def check_notes(folder, expected_text):
    written = load(folder, "notes-write")
    if written is not None:
        notes = as_dict(written.get("notes"))
        check(notes.get("mode") == "textbox",
              "A4 notes-write: notes.mode is %r, expected textbox (notes=%r)"
              % (notes.get("mode"), notes))
        check(notes.get("text") == expected_text,
              "A4 notes-write: notes.text is %r, expected %r"
              % (notes.get("text"), expected_text))

    rerun = load(folder, "notes-rerun")
    if rerun is not None:
        notes = as_dict(rerun.get("notes"))
        check(notes.get("mode") == "textbox",
              "A4 notes-rerun: notes.mode is %r, expected textbox (second run must not"
              " flip to the placeholder path)" % (notes.get("mode"),))

    read_back = load(folder, "notes-read")
    if read_back is not None:
        notes = as_dict(read_back.get("notes"))
        check(notes.get("mode") == "textbox",
              "A4 notes-read: notes.mode is %r, expected textbox" % (notes.get("mode"),))
        check(notes.get("text") == expected_text,
              "A4 notes-read: notes.text is %r, expected %r (note: scripts/ppt.ps1"
              " currently needs -Text/-TextFile/-Clear for notes; the read path must"
              " be added for this sub-check)" % (notes.get("text"), expected_text))
    else:
        fail("A4 notes-read: `notes -Slide 3` with no payload did not return a result;"
             " the wrapper still rejects the read form with BAD_ARGS")

    cleared = load(folder, "notes-clear")
    if cleared is not None:
        notes = as_dict(cleared.get("notes"))
        check(notes.get("cleared") is True,
              "A4 notes-clear: notes.cleared is %r, expected true" % (notes.get("cleared"),))

    cover = load(folder, "notes-cover")
    if cover is not None:
        notes = as_dict(cover.get("notes"))
        check(notes.get("mode") == "placeholder",
              "A4 notes-cover: slide 1 notes.mode is %r, expected placeholder"
              % (notes.get("mode"),))


def check_theme(folder):
    detected = load(folder, "theme-detect")
    if detected is not None:
        observed = as_dict(detected.get("observed"))
        check(detected.get("observedAvailable") is True,
              "A5 theme-detect: observedAvailable is %r, expected true"
              % (detected.get("observedAvailable"),))
        check(hex_equals(observed.get("primary"), "#053B58"),
              "A5 theme-detect: observed.primary is %r, expected #053B58"
              % (observed.get("primary"),))
        check(hex_equals(observed.get("accent"), "#EDA103"),
              "A5 theme-detect: observed.accent is %r, expected #EDA103"
              % (observed.get("accent"),))
        check(is_light(hex_rgb(observed.get("surface"))),
              "A5 theme-detect: observed.surface is %r, expected a light colour"
              % (observed.get("surface"),))

    plain = load(folder, "theme-plain")
    if plain is not None:
        check(plain.get("observedAvailable") is False,
              "A5 theme-plain: observedAvailable is %r, expected false"
              % (plain.get("observedAvailable"),))


def check_check_rules(folder):
    lenient = load(folder, "check-decor")
    if lenient is not None:
        issues = lenient.get("issues")
        issues = issues if isinstance(issues, list) else []
        summary = as_dict(lenient.get("summary"))
        decor = [item for item in issues if as_dict(item).get("rule") == "decor-outframe"]
        decor_info = [item for item in decor
                      if str(as_dict(item).get("severity", "")).lower() in ("info", "information")]
        check(len(decor_info) >= 1,
              "A8 check-decor: expected at least one decor-outframe issue with severity"
              " info, got %r" % (decor,))
        outframe = [item for item in issues if as_dict(item).get("rule") == "outframe"]
        blockers = [item for item in outframe
                    if str(as_dict(item).get("severity", "")).lower() == "blocker"]
        check(len(blockers) == 1,
              "A8 check-decor: expected exactly one outframe blocker (the content-bleed"
              " text box), got %r" % (blockers,))
        if blockers:
            shape = str(as_dict(blockers[0]).get("shape", ""))
            check("bleed-content" in shape,
                  "A8 check-decor: outframe blocker shape is %r, expected bleed-content"
                  % (shape,))
        check(as_number(summary.get("blocker")) == 1.0,
              "A8 check-decor: summary.blocker is %r, expected 1 (decorative shapes are"
              " reported as info, the content bleed box as the only blocker)"
              % (summary.get("blocker"),))

    strict = load(folder, "check-strict")
    if strict is not None:
        summary = as_dict(strict.get("summary"))
        count = as_number(summary.get("blocker"))
        check(count is not None and count > 1.0,
              "A8 check-strict: summary.blocker is %r, expected the decorative shapes to"
              " become blockers as well (> 1)" % (summary.get("blocker"),))


def check_render(folder):
    super_run = load(folder, "render-super")
    if super_run is not None:
        check(supersampled(super_run),
              "A9 render-super: supersampled is %r, expected true (factor 2)"
              % (super_run.get("supersampled"),))
        hint = super_run.get("artifactHint")
        check(isinstance(hint, str) and hint.strip() != "",
              "A9 render-super: artifactHint is %r, expected a non-empty hint (13pt text)"
              % (hint,))
        slides = super_run.get("slides")
        slides = slides if isinstance(slides, list) else []
        check(len(slides) == 1,
              "A9 render-super: expected exactly one slide png, got %r" % (slides,))
        if slides:
            path = slides[0]
            width = image_width(path) if isinstance(path, str) else None
            if width is None and isinstance(path, str):
                fail("A9 render-super: cannot read png %r" % (path,))
            else:
                check(width is not None and width >= 1000,
                      "A9 render-super: png width is %r, expected >= 1000" % (width,))

    plain = load(folder, "render-nosuper")
    if plain is not None:
        check(supersampled(plain) is False,
              "A9 render-nosuper: supersampled is %r, expected false"
              % (plain.get("supersampled"),))
        slides = plain.get("slides")
        slides = slides if isinstance(slides, list) else []
        check(len(slides) >= 1 and isinstance(slides[0], str) and os.path.exists(slides[0]),
              "A9 render-nosuper: expected a png on disk, got %r" % (slides,))


def check_crop(folder):
    result = load(folder, "crop")
    if result is None:
        return
    box = as_dict(result.get("boxActual"))
    width = as_number(pick(box, "w", "width"))
    height = as_number(pick(box, "h", "height"))
    left = as_number(pick(box, "l", "left"))
    readjusted = bool(result.get("readjusted"))
    check(near(width, 580.0, 2.0) and near(height, 540.0, 2.0),
          "A6 crop: boxActual is %r, expected w~580 and h~540 (+-2pt, readjusted=%r)"
          % (box, readjusted))
    check(left is not None and width is not None and left + width <= 962.0,
          "A6 crop: boxActual.l + boxActual.w = %r, expected <= 962 (the frame must stay"
          " on the 960pt page)" % (None if left is None or width is None else left + width,))


def check_diff(folder):
    result = load(folder, "diff")
    if result is None:
        return
    summary = as_dict(result.get("summary"))
    check(as_number(summary.get("slidesAdded")) == 1.0,
          "A7 diff: summary.slidesAdded is %r, expected 1" % (summary.get("slidesAdded"),))
    check(as_number(summary.get("indexShift")) == 1.0,
          "A7 diff: summary.indexShift is %r, expected 1" % (summary.get("indexShift"),))
    changed = as_number(summary.get("textChanges"))
    check(changed is not None and changed <= 2.0,
          "A7 diff: summary.textChanges is %r, expected <= 2 (a front insert must not"
          " look like a whole-deck text change)" % (summary.get("textChanges"),))
    # suspectShift is the fallback flag for "a shift may exist but was not resolved"; once the
    # shift is aligned (indexShift == 1) it must stay false, otherwise the field is noise.
    suspect = summary.get("suspectShift", result.get("suspectShift"))
    check(suspect is False,
          "A7 diff: suspectShift is %r, expected false (indexShift is authoritative once the"
          " page keys align)" % (suspect,))


def main():
    parser = argparse.ArgumentParser(description="Check v1.39 PPT acceptance responses")
    parser.add_argument("--dir", required=True, help="driver output folder")
    args = parser.parse_args()

    strings_path = os.path.join(args.dir, "v139-strings.json")
    try:
        with open(strings_path, "r", encoding="utf-8-sig") as fh:
            strings = json.load(fh)
    except Exception as exc:  # noqa: BLE001
        print("cannot read %s: %s" % (strings_path, exc))
        return 1
    notes_text = strings.get("notesText", "hello")

    check_textbox_default(args.dir)
    check_textbox_overflow(args.dir)
    check_textbox_font(args.dir)
    check_notes(args.dir, notes_text)
    check_theme(args.dir)
    check_check_rules(args.dir)
    check_render(args.dir)
    check_crop(args.dir)
    check_diff(args.dir)

    for message in _failures:
        print("FAIL " + message)
    if _failures:
        print("%d check(s) failed (%d assertion(s) executed)" % (len(_failures), _checks[0]))
        return 1
    print("all %d checks passed" % _checks[0])
    return 0


if __name__ == "__main__":
    sys.exit(main())

