#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""Build the single-file Chinese user guide.

用法:
    python docs/build-user-guide.py            # 全量构建（图片转 WebP 内嵌）
    python docs/build-user-guide.py --check    # 只做结构校验，不写文件

片段来自 .tmp/manual-parts/，输出 docs/user-guide.html。
"""
from __future__ import annotations

import base64
import io
import re
import sys
from html.parser import HTMLParser
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
# 片段随仓库提交在 docs/user-guide.parts/；.tmp/manual-parts 是写作阶段的暂存
PARTS = ROOT / "docs" / "user-guide.parts"
if not PARTS.exists():
    PARTS = ROOT / ".tmp" / "manual-parts"
OUT = ROOT / "docs" / "user-guide.html"

ORDER = [
    "shell-head.html",
    "hero.html",
    "c01-overview.html",
    "c02-quickstart.html",
    "c03-howitworks.html",
    "word.html",
    "excel.html",
    "ppt.html",
    "c07-multitask.html",
    "c08-install.html",
    "c09-safety.html",
    "c10-troubleshoot.html",
    "c11-appendix.html",
    "shell-tail.html",
]

CHAPTER_IDS = [
    "overview", "quickstart", "howitworks", "word", "excel", "ppt",
    "multitask", "install", "safety", "troubleshoot", "appendix",
]

IMAGES = {
    "word-0": "docs/video-assets/word-0.png",
    "word-1": "docs/video-assets/word-1.png",
    "word-2": "docs/video-assets/word-2.png",
    "word-3": "docs/video-assets/word-3.png",
    "word-revise": "docs/example-revisions.png",
    "word-table": "docs/example-table.png",
    "excel-1": "docs/video-assets/excel-1.png",
    "ppt-overview": "docs/example-ppt-overview.png",
    "ppt-1": "docs/video-assets/ppt-1.png",
    "ppt-2": "docs/video-assets/ppt-2.png",
    "ppt-3": "docs/video-assets/ppt-3.png",
}

CLASS_WHITELIST = {
    # 结构
    "chapter", "chapter-head", "chapter-kicker", "chapter-sub", "lead",
    # 卡片
    "cards", "cols-2", "cols-3", "card", "card-ico", "w", "x", "p",
    # 表格 / 代码 / 提示
    "table-wrap", "tbl", "code", "callout", "tip", "warn", "note",
    # 列表 / 图片 / 行内
    "steps", "shot", "pill", "kbd", "ok", "warnp", "small",
}

VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input",
        "link", "meta", "param", "source", "track", "wbr"}


class BalanceChecker(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=False)
        self.stack: list[tuple[str, int]] = []
        self.errors: list[str] = []

    def handle_starttag(self, tag, attrs):
        if tag not in VOID:
            self.stack.append((tag, self.getpos()[0]))

    def handle_startendtag(self, tag, attrs):
        pass

    def handle_endtag(self, tag):
        if tag in VOID:
            return
        if not self.stack:
            self.errors.append(f"L{self.getpos()[0]}: 多余的 </{tag}>")
            return
        open_tag, line = self.stack[-1]
        if open_tag == tag:
            self.stack.pop()
        else:
            self.errors.append(
                f"L{self.getpos()[0]}: </{tag}> 与 L{line} 的 <{open_tag}> 不匹配")
            # 尝试向上找一层，避免一个错误引发雪崩
            for i in range(len(self.stack) - 1, -1, -1):
                if self.stack[i][0] == tag:
                    del self.stack[i:]
                    break


def encode_image(rel: str, max_w: int = 1800, quality: int = 84) -> tuple[str, int]:
    path = ROOT / rel
    if not path.exists():
        raise SystemExit(f"[x] 缺少图片: {rel}")
    im = Image.open(path)
    if im.mode in ("RGBA", "LA", "P"):
        im = im.convert("RGBA")
        bg = Image.new("RGB", im.size, (255, 255, 255))
        bg.paste(im, mask=im.split()[-1])
        im = bg
    else:
        im = im.convert("RGB")
    if max_w and im.width > max_w:
        h = max(1, round(im.height * max_w / im.width))
        im = im.resize((max_w, h), Image.LANCZOS)
    buf = io.BytesIO()
    im.save(buf, "WEBP", quality=quality, method=6)
    raw = buf.getvalue()
    uri = "data:image/webp;base64," + base64.b64encode(raw).decode("ascii")
    print(f"    {rel:<38} {im.width}x{im.height}  {len(raw)/1024:6.1f} KB")
    return uri, len(raw)


def check_fragment(name: str, html: str) -> list[str]:
    problems: list[str] = []
    # 片段不允许自带外壳（注意 <header> 不算 <head>）
    if "<!doctype" in html.lower():
        problems.append(f"{name}: 出现不允许的 <!doctype")
    for m in re.finditer(r"<\s*(html|head|body|style|script)\b", html, re.I):
        problems.append(f"{name}: 出现不允许的 <{m.group(1).lower()}>")
    # class 白名单
    for m in re.finditer(r'class="([^"]*)"', html):
        for token in m.group(1).split():
            if token not in CLASS_WHITELIST:
                problems.append(f"{name}: 未在白名单的 class `{token}`")
    # 内联样式 / 外链
    if re.search(r'\sstyle="', html):
        problems.append(f"{name}: 存在内联 style")
    if re.search(r'(src|href)="https?://', html):
        problems.append(f"{name}: 存在外链")
    # 标签配对
    checker = BalanceChecker()
    checker.feed(html)
    checker.close()
    for err in checker.errors:
        problems.append(f"{name}: {err}")
    for tag, line in checker.stack:
        problems.append(f"{name}: L{line} 的 <{tag}> 未闭合")
    return problems


def main() -> int:
    check_only = "--check" in sys.argv

    missing = [p for p in ORDER if not (PARTS / p).exists()]
    if missing:
        raise SystemExit("[x] 缺少片段: " + ", ".join(missing))

    texts = {p: (PARTS / p).read_text(encoding="utf-8").strip() for p in ORDER}
    chapter_text = "\n".join(texts[p] for p in ORDER)

    problems: list[str] = []
    for p in ORDER:
        if p.startswith(("shell-", "hero")):
            continue
        problems += check_fragment(p, texts[p])

    # 章节数量与 id
    sections = re.findall(r'<section class="chapter" id="([^"]+)"', chapter_text)
    if sections != CHAPTER_IDS:
        problems.append(f"章节 id 序列不符: {sections}")
    # 页内锚点都能落地
    ids = set(re.findall(r'\sid="([^"]+)"', chapter_text))
    for target in re.findall(r'href="#([^"]+)"', chapter_text):
        if target not in ids:
            problems.append(f"页内锚点 #{target} 没有对应的 id")
    # 图片键
    used = re.findall(r'data-img="([^"]+)"', chapter_text)
    unknown = [k for k in used if k not in IMAGES]
    if unknown:
        problems.append(f"未登记的 data-img 键: {sorted(set(unknown))}")
    dup = {k for k in used if used.count(k) > 1}
    if dup:
        print(f"[i] 重复使用的图片键（会复用同一份 base64）: {sorted(dup)}")

    if problems:
        print("[x] 校验未通过：")
        for p in problems:
            print("   -", p)
        return 1
    print(f"[ok] 片段校验通过：{len(sections)} 章，{len(used)} 处图片，"
          f"{len(chapter_text)/1024:.1f} KB 源文本")

    if check_only:
        return 0

    print("[i] 图片 → WebP base64：")
    encoded: dict[str, str] = {}
    total_img = 0
    for key in dict.fromkeys(used):
        uri, size = encode_image(IMAGES[key])
        encoded[key] = uri
        total_img += size

    def inject(match: re.Match) -> str:
        tag = match.group(0)
        found = re.search(r'data-img="([^"]+)"', tag)
        if not found:            # 例如 lightbox 里由 JS 填 src 的图片
            return tag
        key = found.group(1)
        # 去掉片段里可能写死的 src（相对仓库根写的路径在 docs/ 下会失效）
        tag = re.sub(r'\ssrc="[^"]*"', "", tag)
        tag = re.sub(r'\sdata-img="[^"]*"', "", tag)
        uri = encoded[key]
        return tag[:-1].rstrip() + f' src="{uri}" loading="lazy" decoding="async">'

    html = re.sub(r"<img\b[^>]*>", inject, chapter_text)
    if "data-img=" in html:
        raise SystemExit("[x] 仍有未注入的 data-img")
    # 片段里指向仓库文件的相对链接，从 docs/ 出去要回一层
    html = re.sub(r'href="((?:SKILL|README)\.md[^"]*)"', r'href="../\1"', html)
    html = re.sub(r'href="((?:reference|scripts|tests|docs)/[^"#:]+)"',
                  r'href="../\1"', html)

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(html, encoding="utf-8")
    print(f"[ok] 输出 {OUT.relative_to(ROOT)}  "
          f"{OUT.stat().st_size/1024/1024:.2f} MB "
          f"(图片 {total_img/1024/1024:.2f} MB)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
