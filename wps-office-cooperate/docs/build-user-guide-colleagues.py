#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""Build the colleague-facing single-file guide.

和 build-user-guide.py 共用同一套外壳（CSS / 侧栏 / lightbox / JS），
只替换「书名」与目录：章节换成同事向的 8 章，皮肤与构建逻辑完全复用。

用法:
    python docs/build-user-guide-colleagues.py            # 全量构建
    python docs/build-user-guide-colleagues.py --check    # 只校验片段与结构

片段目录与详细版相同（docs/user-guide.parts/），输出 docs/user-guide-colleagues.html。
"""
from __future__ import annotations

import importlib.util
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("bgu", HERE / "build-user-guide.py")
bgu = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(bgu)

ROOT = bgu.ROOT
PARTS = bgu.PARTS
OUT = ROOT / "docs" / "user-guide-colleagues.html"

ORDER = [
    "shell-head.html",
    "hero-colleague.html",
    "p01-what.html",
    "p02-start.html",
    "p03-feel.html",
    "p04-notice.html",
    "p05-scope.html",
    "p06-trouble.html",
    "p07-faq.html",
    "p08-more.html",
    "shell-tail.html",
]

CHAPTER_IDS = ["what", "start", "feel", "notice", "scope", "trouble", "faq", "more"]

TOC = [
    ("what", "它能做什么"),
    ("start", "怎么开始"),
    ("feel", "用起来什么样"),
    ("notice", "注意事项"),
    ("scope", "什么交给它"),
    ("trouble", "遇到问题"),
    ("faq", "常见问题"),
    ("more", "再深入一点"),
]

TITLE = "WPS Office 协作指引 · 同事版"
DESC = ("给同事看的 WPS Office 协作说明：AI 能在 Word / 表格 / 演示里做什么、"
        "用之前要注意什么、出了问题怎么办。不含命令细节。")


def sub_once(html: str, pattern: str, repl: str, what: str) -> str:
    new, n = re.subn(pattern, repl, html, flags=re.S)
    if n != 1:
        raise SystemExit(f"[x] 改写外壳失败（{what}）：命中 {n} 次")
    return new


def chrome_head(html: str) -> str:
    html = sub_once(html, r"<title>.*?</title>",
                    f"<title>{TITLE}</title>", "title")
    html = sub_once(html, r'<meta name="description" content="[^"]*">',
                    f'<meta name="description" content="{DESC}">', "description")
    html = sub_once(html, r'<span class="brand-name">[^<]*</span>',
                    '<span class="brand-name">WPS 协作指引</span>', "brand-name")
    html = sub_once(html, r'<span class="brand-sub">[^<]*</span>',
                    '<span class="brand-sub">同事版</span>', "brand-sub")
    html = sub_once(
        html,
        r'<div class="topbar-right">.*?</div>',
        ('<div class="topbar-right">\n'
         '    <a class="tb-link" href="#start">怎么开始</a>\n'
         '    <a class="tb-link" href="#notice">注意事项</a>\n'
         '    <a class="tb-link" href="#trouble">遇到问题</a>\n'
         '    <span class="ver-pill">v1.38</span>\n'
         '  </div>'),
        "topbar-right")

    items = "\n".join(
        f'      <li><a href="#{cid}"><span class="n">{i:02d}</span>{name}</a></li>'
        for i, (cid, name) in enumerate(TOC, 1))
    html = sub_once(html, r'<ol class="toc" id="tocList">.*?</ol>',
                    f'<ol class="toc" id="tocList">\n{items}\n    </ol>', "toc")

    html = sub_once(
        html,
        r'<div class="side-card">.*?</div>',
        ('<div class="side-card">\n'
         '      <b>只想先看五分钟</b>\n'
         '      01 它能做什么 + 02 怎么开始，看完就能用；<br>\n'
         '      动手之前，务必扫一眼 04 注意事项；<br>\n'
         '      卡住了 → 06 遇到问题怎么办。\n'
         '    </div>'),
        "side-card")
    html = sub_once(html, r'<p class="side-foot">.*?</p>',
                    ('<p class="side-foot">同事版 · v1.38 · 2026-11-05<br>'
                     'Windows + WPS · 无需微软 Office</p>'), "side-foot")
    return html


def chrome_tail(html: str) -> str:
    links = "\n".join(
        f'    <a href="#{cid}">{i:02d} {name}</a>'
        for i, (cid, name) in enumerate(TOC, 1))
    return sub_once(
        html,
        r'<footer class="foot">.*?</footer>',
        ('<footer class="foot">\n'
         '  <div>\n'
         '    <div class="foot-brand">WPS 协作指引 · 同事版</div>\n'
         '    <p>给同事看的简版说明：讲它能做什么、要注意什么、出错怎么办，不写命令细节。'
         '需要逐条命令与参数时，看同目录下的 <code>user-guide.html</code>（详细版）；'
         '正式口径以仓库 <code>SKILL.md</code> 为准。</p>\n'
         '  </div>\n'
         f'  <nav class="foot-links" aria-label="章节目录">\n{links}\n  </nav>\n'
         '</footer>'),
        "footer")


def main() -> int:
    check_only = "--check" in sys.argv

    missing = [p for p in ORDER if not (PARTS / p).exists()]
    if missing:
        raise SystemExit("[x] 缺少片段: " + ", ".join(missing))

    texts = {p: (PARTS / p).read_text(encoding="utf-8").strip() for p in ORDER}
    body = "\n".join(texts[p] for p in ORDER[1:-1])

    problems: list[str] = []
    for p in ORDER[1:-1]:
        if p.startswith("hero"):        # hero 复用详细版外壳类名，不按片段白名单校验
            continue
        problems += bgu.check_fragment(p, texts[p])

    sections = re.findall(r'<section class="chapter" id="([^"]+)"', body)
    if sections != CHAPTER_IDS:
        problems.append(f"章节 id 序列不符: {sections}")
    ids = set(re.findall(r'\sid="([^"]+)"', body))
    for target in re.findall(r'href="#([^"]+)"', body):
        if target not in ids:
            problems.append(f"页内锚点 #{target} 没有对应的 id")
    used = re.findall(r'data-img="([^"]+)"', body)
    unknown = [k for k in used if k not in bgu.IMAGES]
    if unknown:
        problems.append(f"未登记的 data-img 键: {sorted(set(unknown))}")

    if problems:
        print("[x] 校验未通过：")
        for p in problems:
            print("   -", p)
        return 1
    print(f"[ok] 片段校验通过：{len(sections)} 章，{len(used)} 处图片，"
          f"{len(body)/1024:.1f} KB 源文本")

    if check_only:
        return 0

    print("[i] 图片 → WebP base64：")
    encoded: dict[str, str] = {}
    total_img = 0
    for key in dict.fromkeys(used):
        uri, size = bgu.encode_image(bgu.IMAGES[key])
        encoded[key] = uri
        total_img += size

    def inject(match: re.Match) -> str:
        tag = match.group(0)
        found = re.search(r'data-img="([^"]+)"', tag)
        if not found:
            return tag
        key = found.group(1)
        tag = re.sub(r'\ssrc="[^"]*"', "", tag)
        tag = re.sub(r'\sdata-img="[^"]*"', "", tag)
        return tag[:-1].rstrip() + (f' src="{encoded[key]}" '
                                    'loading="lazy" decoding="async">')

    body = re.sub(r"<img\b[^>]*>", inject, body)
    if "data-img=" in body:
        raise SystemExit("[x] 仍有未注入的 data-img")

    head = chrome_head(texts["shell-head.html"])
    tail = chrome_tail(texts["shell-tail.html"])
    html = head + "\n" + body + "\n" + tail

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(html, encoding="utf-8")
    print(f"[ok] 输出 {OUT.relative_to(ROOT)}  "
          f"{OUT.stat().st_size/1024:.0f} KB (图片 {total_img/1024/1024:.2f} MB)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
