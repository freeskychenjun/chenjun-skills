#!/usr/bin/env python3
"""Offline docs/publish manifest link check for wps-office-cooperate.

Checks (no network, no WPS, no writes):
  1. publish.ps1's $includes literal list plus its dynamic docs/*.png and
     scripts/helper/**/*.cs entries all point to existing files.
  2. Every reference/*.md file is registered in publish.ps1 (otherwise a split
     reference page would be missing from the deployed package).
  3. Every relative markdown link/image in shipped markdown (SKILL.md, README.md,
     reference/*.md) resolves to an existing file. Targets under reference/,
     scripts/, docs/*.png or the shipped root markdown files must also be in the
     publish manifest. docs/*.md links are repository-only docs and are allowed
     when the file exists (README links release-checklist.md with a note that it
     is not shipped).

Exit 0 = pass, 1 = failures, 2 = could not read publish.ps1.
"""
import pathlib
import re
import sys
import urllib.parse

ROOT = pathlib.Path(__file__).resolve().parent.parent
PUBLISH = ROOT / "publish.ps1"

LINK_RX = re.compile(r"!?\[[^\]]*\]\(([^)\n]+)\)")
FENCE_RX = re.compile(r"```.*?```", re.S)
INLINE_CODE_RX = re.compile(r"`[^`\n]*`")


def fail(msg):
    print("FAIL  " + msg)


def read_text(path):
    return path.read_text(encoding="utf-8")


def strip_code(text):
    """Blank fenced blocks and inline code while keeping line count intact."""
    def blank(match):
        return "\n" * match.group(0).count("\n")
    text = FENCE_RX.sub(blank, text)
    text = INLINE_CODE_RX.sub(lambda m: " " * len(m.group(0)), text)
    return text


def main():
    if not PUBLISH.is_file():
        print("docs-links: FAIL - publish.ps1 not found: " + str(PUBLISH))
        return 2

    source = read_text(PUBLISH)
    block = re.search(r"\$includes\s*=\s*@\((.*?)\n\)", source, re.S)
    if not block:
        print("docs-links: FAIL - could not parse $includes in publish.ps1")
        return 2

    errors = []
    skill_md = ROOT / "SKILL.md"
    if skill_md.is_file():
        skill_size = skill_md.stat().st_size
        if skill_size > 12 * 1024:
            errors.append(f"SKILL.md is {skill_size} bytes, above the 12 KiB entry limit (12288 bytes)")
    literal = [p.replace("\\", "/") for p in re.findall(r"'([^']+)'", block.group(1))]
    manifest = set(literal)

    # publish.ps1 appends docs\*.png (when docs exists) and every helper\**\*.cs.
    if (ROOT / "docs").is_dir():
        for p in (ROOT / "docs").glob("*.png"):
            if p.is_file():
                manifest.add(p.relative_to(ROOT).as_posix())
    helper_dir = ROOT / "scripts" / "helper"
    if helper_dir.is_dir():
        for p in helper_dir.rglob("*.cs"):
            if p.is_file():
                manifest.add(p.relative_to(ROOT).as_posix())

    for rel in sorted(manifest):
        if not (ROOT / rel).is_file():
            errors.append("publish manifest entry does not exist: " + rel)

    # Every reference page must be registered explicitly in publish.ps1.
    ref_dir = ROOT / "reference"
    if ref_dir.is_dir():
        for p in sorted(ref_dir.glob("*.md")):
            rel = p.relative_to(ROOT).as_posix()
            if rel not in manifest:
                errors.append(rel + " exists but is not registered in publish.ps1 $includes")

    shipped_docs = []
    for rel in ("SKILL.md", "README.md"):
        if (ROOT / rel).is_file():
            shipped_docs.append(ROOT / rel)
    if ref_dir.is_dir():
        shipped_docs.extend(sorted(ref_dir.glob("*.md")))
    # Also catch any other markdown explicitly listed in the manifest.
    for rel in sorted(manifest):
        if rel.endswith(".md"):
            p = ROOT / rel
            if p.is_file() and p not in shipped_docs:
                shipped_docs.append(p)

    link_count = 0
    for doc in shipped_docs:
        rel_doc = doc.relative_to(ROOT).as_posix()
        text = strip_code(read_text(doc))
        for match in LINK_RX.finditer(text):
            raw = match.group(1).strip()
            if not raw:
                continue
            if raw.startswith("<") and ">" in raw:
                target = raw[1:].split(">", 1)[0]
            else:
                target = raw.split()[0]
            if re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*:", target):
                continue
            target = target.split("#", 1)[0]
            if not target:
                continue
            target = urllib.parse.unquote(target).replace("\\", "/")
            line = text[:match.start()].count("\n") + 1
            resolved = (doc.parent / target).resolve()
            try:
                rel_target = resolved.relative_to(ROOT).as_posix()
            except ValueError:
                errors.append(f"{rel_doc}:{line}: link escapes the skill directory: {raw}")
                continue
            link_count += 1
            if not resolved.is_file():
                errors.append(f"{rel_doc}:{line}: broken link: {raw}")
                continue
            needs_package = (
                rel_target in ("SKILL.md", "README.md")
                or rel_target.startswith("reference/")
                or rel_target.startswith("scripts/")
                or (rel_target.startswith("docs/") and rel_target.lower().endswith(".png"))
            )
            if needs_package and rel_target not in manifest:
                errors.append(
                    f"{rel_doc}:{line}: link target {rel_target} is not in the publish package "
                    f"(add it to publish.ps1 $includes): {raw}"
                )

    if errors:
        for err in errors:
            fail(err)
        print(f"docs-links: FAIL - {len(errors)} problem(s)")
        return 1

    entry = f", SKILL.md {skill_md.stat().st_size} B" if skill_md.is_file() else ""
    print(
        f"docs-links: PASS - {len(shipped_docs)} shipped doc(s), {link_count} relative link(s) resolved, "
        f"{len(manifest)} publish manifest file(s){entry} (entry limit 12 KiB)"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
