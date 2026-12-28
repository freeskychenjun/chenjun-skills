# -*- coding: utf-8 -*-
"""单文件 HTML 静态自检。任一 ERROR → 退出码 1。

用法：python check_single_html.py 文件.html [--max-file-mb 30] [--max-video-mb 15]
      [--max-media-mb 20] [--max-data-mb 1] [--max-image-mb 3] [--max-audio-mb 10]
"""
import argparse, pathlib, re, sys
from collections import namedtuple

Issue = namedtuple("Issue", ["level", "code", "message"])
SCRIPT_BLOCK = re.compile(r"<script([^>]*)>(.*?)</script>", re.S)
# gen_views.apply_skeleton 给内联的 blocks.js（视图块运行时）包了一对标记：
# 它里面的 echarts.init / L.map 是运行时字面量，不代表业务文档用了该库，LIB_MISSING 判定时排除这一段。
BLOCKS_RUNTIME_RE = re.compile(r"/\* BLOCKS:RUNTIME:START \*/.*?/\* BLOCKS:RUNTIME:END \*/", re.S)
# 与 build_single_html.LIB_MARKERS 一致的库横幅标记（比体积启发式精确）
LIB_BANNERS = ("Licensed to the Apache Software Foundation", "Leaflet 1.")
EXT_RES_RE = re.compile(r'<(img|link|iframe|video|audio|source|embed|object)\b[^>]*\s(?:src|href|data)=["\']https?://[^"\']+', re.I)
EXT_SRCSET_RE = re.compile(r'<(?:img|source|video|audio|embed|object|iframe)\b[^>]*\s(?:srcset|poster)=["\'][^"\']*https?://', re.I)
EXT_CSS_URL_RE = re.compile(r"""url\(\s*['\"]?https?://[^)\"'\s]+""", re.I)
EXT_CSS_IMPORT_RE = re.compile(r'@import\s+(?:url\(\s*)?["\']?https?://[^"\')\s;]+', re.I)
EXT_ANCHOR_RE = re.compile(r'<a\b[^>]*\shref=["\']https?://[^"\']+', re.I)
EXT_SCRIPT_RE = re.compile(r'\ssrc=["\']https?://[^"\']+', re.I)


JS_KEYWORDS = {"return", "typeof", "case", "in", "of", "new", "delete", "void", "do", "else", "instanceof", "yield", "await", "throw"}
VENDOR = pathlib.Path(__file__).resolve().parent.parent / "vendor"
ATTR_RE = re.compile(r'([\w-]+)="([^"]*)"')

# check 只适用于由骨架（templates/skeleton.html）生成的产物：外壳 hidden、#fallback、data-meta、CSP、viewport
# 都是骨架约定。自写模板会一上来就撞这几条，给一句适用范围提示，省得逐条排查。
SHELL_CODES = ("NO_HIDDEN_SHELL", "NO_CSP", "NO_META", "NO_VIEWPORT")
SKELETON_HINT = ("这几条是骨架（templates/skeleton.html）的约定，check 只适用于由骨架生成的产物；"
                 "自写模板请从骨架复制，只改 VIEWS / BUSINESS / 页脚三处")


def skeleton_hint(issues) -> str:
    """命中外壳约定类规则时返回适用范围提示，否则返回空串。规则名与消息不变，打不打由调用方决定。"""
    return SKELETON_HINT if any(i.code in SHELL_CODES for i in issues) else ""


def _parse_template(js: str, start: int):
    """从 start（开反引号之后）扫到模板结束，返回 (${...} 表达式原文列表, 结束位置)。"""
    pieces, j, n = [], start, len(js)
    while j < n:
        ch = js[j]
        if ch == "\\":
            j += 2
            continue
        if ch == "`":
            return pieces, j + 1
        if ch == "$" and js.startswith("${", j):
            k, depth = j + 2, 1
            while k < n and depth:
                c = js[k]
                if c in "'\"":
                    q = c; k += 1
                    while k < n and js[k] != q:
                        k += 2 if js[k] == "\\" else 1
                    k += 1
                elif c == "`":
                    _, k = _parse_template(js, k + 1)
                elif c == "/" and js.startswith("//", k):
                    nl = js.find("\n", k); k = n if nl < 0 else nl
                elif c == "/" and js.startswith("/*", k):
                    e = js.find("*/", k + 2); k = n if e < 0 else e + 2
                elif c == "{":
                    depth += 1; k += 1
                elif c == "}":
                    depth -= 1
                    if depth == 0:
                        break
                    k += 1
                else:
                    k += 1
            pieces.append(js[j + 2:k])
            j = k + 1
            continue
        j += 1
    return pieces, n


def js_split(js: str):
    """微型 JS 词法扫描：返回 (去掉字符串/模板/正则/注释的代码, 正则字面量内容列表)。
    正则内容单独保留，因为 lookbehind 检查要看它，而 ?. ?? 检查要看除它之外的代码。"""
    out, regexes, i, n, prev = [], [], 0, len(js), None   # prev: 'op' | 'word' | 'keyword' | 'operand'
    def ident(ch): return ch.isalnum() or ch in "_$"
    while i < n:
        ch = js[i]
        if ch in "'\"":
            q, j = ch, i + 1
            while j < n and js[j] != q:
                j += 2 if js[j] == "\\" else 1
            out.append('""'); i = min(j + 1, n); prev = "operand"; continue
        if ch == "`":
            pieces, j = _parse_template(js, i + 1)
            out.append('""')
            for piece in pieces:      # 模板里的 ${...} 表达式照常检查
                sub_code, sub_regexes = js_split(piece)
                out.append("(" + sub_code + ")")
                regexes.extend(sub_regexes)
            i = j; prev = "operand"; continue
        if ch == "/":
            if js.startswith("//", i):
                j = js.find("\n", i); j = n if j < 0 else j; out.append(" "); i = j; continue
            if js.startswith("/*", i):
                j = js.find("*/", i + 2); j = n if j < 0 else j + 2; out.append(" "); i = j; continue
            if prev in ("op", "keyword", None):
                j, in_cls = i + 1, False
                while j < n and (js[j] != "/" or in_cls):
                    if js[j] == "\\": j += 1
                    elif js[j] == "[": in_cls = True
                    elif js[j] == "]": in_cls = False
                    j += 1
                regexes.append(js[i + 1:j]); j += 1
                while j < n and ident(js[j]): j += 1   # flags
                out.append("//"); i = j; prev = "operand"; continue
            out.append("/"); prev = "op"; i += 1; continue
        if ident(ch) and not ch.isdigit():
            j = i
            while j < n and ident(js[j]): j += 1
            w = js[i:j]; out.append(w); prev = "keyword" if w in JS_KEYWORDS else "word"; i = j; continue
        if ch.isdigit():
            j = i
            while j < n and (ident(js[j]) or js[j] == "."): j += 1
            out.append("0"); prev = "operand"; i = j; continue
        if not ch.isspace():
            out.append(ch); prev = "operand" if ch in ")]}" else "op"
        else:
            out.append(ch)
        i += 1
    return "".join(out), regexes


def _strip_strings(js: str) -> str:
    return js_split(js)[0]


def _fingerprint(rel: str) -> str:
    try:
        return re.sub(r"\s+", "", (VENDOR / rel).read_text("utf-8")[:200])[:80]
    except OSError:
        return ""


def _scan_scripts(html: str):
    """单次遍历全部 <script> 块，大产物上不再反复全文扫描/复制。

    返回 (业务脚本列表, 媒体块 [(id, mime, body)], 数据载荷文本列表, 脚本之间的文本片段列表, 外链脚本 attrs 列表)。
    内联库（带 LIB_BANNERS 横幅）按标记精确识别，不再靠 100 KB 体积启发式。
    """
    biz, media, payloads, segments, ext_scripts = [], [], [], [], []
    prev = 0
    for m in SCRIPT_BLOCK.finditer(html):
        segments.append(html[prev:m.start()])
        prev = m.end()
        attrs, body = m.group(1), m.group(2)
        a = attrs.strip().lower()
        if EXT_SCRIPT_RE.search(" " + attrs):
            ext_scripts.append(attrs.strip())
        if 'type="application/base64"' in a:
            amap = dict(ATTR_RE.findall(attrs))
            media.append((amap.get("id", "?"), amap.get("data-mime", ""), body))
            continue
        if re.search(r'\bid=["\']payload["\']', attrs, re.I):
            payloads.append(body)
        if "src=" in a or 'type="application/' in a or 'type="text/' in a:
            continue
        if any(k in body[:5000] for k in LIB_BANNERS):
            continue  # 内联库（Leaflet 约 147 KB、ECharts 约 1 MB）
        biz.append(body)
    segments.append(html[prev:])
    return biz, media, payloads, segments, ext_scripts


def _business_scripts(html: str):
    """兼容旧调用：返回业务脚本体列表。"""
    return _scan_scripts(html)[0]


def _plain_len(s: str) -> int:
    """非空白字符数：base64 通常无空白，避免为计数复制整段 21 MB 文本。"""
    if not s:
        return 0
    if not any(c in s for c in " \t\r\n"):
        return len(s)
    return len(re.sub(r"\s+", "", s))


def check(html: str, max_file_mb: float = 30, max_video_mb: float = 15,
          max_media_mb: float = 20, max_data_mb: float = 1,
          max_image_mb: float = 3, max_audio_mb: float = 10):
    issues = []
    size = len(html.encode("utf-8"))
    biz_scripts, media_blocks, payloads, segments, ext_scripts = _scan_scripts(html)
    # 外链：script[src]、资源元素 src/href、CSS url()。在脚本之间的文本片段上扫，不再复制全文。
    for attrs_txt in ext_scripts:
        issues.append(Issue("ERROR", "EXT_LINK", f"外部脚本: <script {attrs_txt[:70]}>"))
    for seg in segments:
        for m in EXT_RES_RE.finditer(seg):
            issues.append(Issue("ERROR", "EXT_LINK", f"外部资源: {m.group(0)[:80]}"))
        for m in EXT_SRCSET_RE.finditer(seg):
            issues.append(Issue("ERROR", "EXT_LINK", f"外部资源: {m.group(0)[:80]}"))
        for m in EXT_CSS_URL_RE.finditer(seg):
            issues.append(Issue("ERROR", "EXT_LINK", f"CSS 外链: {m.group(0)[:80]}"))
        for m in EXT_CSS_IMPORT_RE.finditer(seg):
            issues.append(Issue("ERROR", "EXT_LINK", f"CSS 外链: {m.group(0)[:80]}"))
        for m in EXT_ANCHOR_RE.finditer(seg):
            issues.append(Issue("WARN", "EXT_LINK", f"文本外链（微信内点击会跳走）: {m.group(0)[:80]}"))
    # CSP
    csp = re.search(r'<meta http-equiv="Content-Security-Policy" content="([^"]*)"', html)
    if not csp:
        issues.append(Issue("ERROR", "NO_CSP", "缺少 CSP meta，无法自证离线"))
    elif "connect-src 'none'" not in csp.group(1):
        issues.append(Issue("ERROR", "CSP_CONNECT", "CSP 应含 connect-src 'none'"))
    # 基本标记
    if 'name="viewport"' not in html:
        issues.append(Issue("ERROR", "NO_VIEWPORT", "缺少 viewport meta"))
    for key in ("version", "date"):
        if f'data-meta="{key}"' not in html:
            issues.append(Issue("ERROR", "NO_META", f"页脚缺少 data-meta=\"{key}\""))
    titles = re.findall(r"<title>(.*?)</title>", html, re.S)
    if not titles:
        issues.append(Issue("ERROR", "NO_META", "缺少 <title>"))
    elif not titles[0].strip():
        issues.append(Issue("ERROR", "NO_META", "<title> 为空"))
    # 作者（编制单位）不展示在页脚：字段可有可无，但写了就不能是空的
    for key in ("author", "version", "date"):
        if re.search(rf'data-meta="{key}">\s*<', html):
            issues.append(Issue("ERROR", "NONEMPTY_META", f"data-meta=\"{key}\" 的内容为空"))
    footer = re.search(r'<footer\b.*?</footer>', html, re.S)
    if footer and re.search(r"在此写明|在此填写|\bTODO\b|\bTBD\b|XXX", footer.group(0)):
        issues.append(Issue("ERROR", "PLACEHOLDER_TEXT", "页脚仍有占位文案（在此写明 / TODO 等）"))
    if footer and "编制" in footer.group(0) and 'data-meta="author"' not in footer.group(0):
        issues.append(Issue("ERROR", "DANGLING_AUTHOR", "页脚有「编制」字样却没有作者字段（data-meta=\"author\"），会显示一个空的编制单位"))
    has_echarts = any(k in html for k in ("Licensed to the Apache Software Foundation",))
    has_leaflet = "Leaflet 1." in html
    # 业务脚本只做一次词法切分，库缺失/命名/坐标/语法基线都复用结果
    for js in biz_scripts:
        code, regexes = js_split(js)
        code_no_blocks = _strip_strings(BLOCKS_RUNTIME_RE.sub("", js)) if "BLOCKS:RUNTIME:START" in js else code
        if re.search(r"\becharts\s*\.", code_no_blocks) and not has_echarts:
            issues.append(Issue("ERROR", "LIB_MISSING", "业务脚本用了 echarts 但产物未注入 ECharts（模板缺 {{ECHARTS_JS}} 或位置错误）"))
        if re.search(r"\bL\.(map|tileLayer|geoJSON|circleMarker|layerGroup)\s*\(", code_no_blocks) and not has_leaflet:
            issues.append(Issue("ERROR", "LIB_MISSING", "业务脚本用了 Leaflet 但产物未注入（模板缺 {{LEAFLET_JS}}）"))
        for m in re.finditer(r"(\b[A-Za-z_$][\w$]*)\s*=\s*L\.layerGroup\s*\(", code):
            if re.search(r"\b" + re.escape(m.group(1)) + r"\.getBounds\s*\(", code):
                issues.append(Issue("WARN", "LAYERGROUP_BOUNDS", f"{m.group(1)} = L.layerGroup() 没有 getBounds()（只在 featureGroup 上），fitBounds 会抛错整图空白"))
        # 高德底图是 GCJ-02：直接把原始几何喂给 Leaflet 的绘制入口，多半漏了转换（偏差约 500–700 m）
        converted = set(re.findall(r"\b([A-Za-z_$][\w$]*)\s*=\s*(?:toGCJ|wgs2gcj)\s*\(", code))
        for m in re.finditer(r"\bL\.(geoJSON|polygon|polyline)\s*\(", code):
            k, depth = m.end(), 1
            while k < len(code):
                c = code[k]
                if c in "([{":
                    depth += 1
                elif c in ")]}":
                    depth -= 1
                    if depth == 0:
                        break
                elif c == "," and depth == 1:
                    break
                k += 1
            arg = code[m.end():k].strip()
            if not arg:
                continue
            if re.search(r"\b(?:toGCJ|wgs2gcj)\s*\(", arg):
                continue
            if re.fullmatch(r"[A-Za-z_$][\w$]*", arg) and arg in converted:
                continue
            issues.append(Issue("WARN", "GCJ_RAW_GEOMETRY", f"L.{m.group(1)}({arg[:40]}…) 未经 toGCJ/wgs2gcj：高德是 GCJ-02，原始 WGS84 几何会偏 500–700 m"))
        if re.search(r"\(\?<[=!]", code) or any(re.search(r"\(\?<[=!]", r) for r in regexes):
            issues.append(Issue("ERROR", "LOOKBEHIND", "业务脚本含 RegExp lookbehind（iOS < 16.4 不支持）"))
        if re.search(r"\?\.[a-zA-Z_\[(]", code):
            issues.append(Issue("ERROR", "SYNTAX_ES2020", "业务脚本含可选链 ?.（ES2020），改为 ES2017 写法"))
        if re.search(r"\?\?[^?]", code):
            issues.append(Issue("ERROR", "SYNTAX_ES2020", "业务脚本含空值合并 ??（ES2020）"))
        if re.search(r"\bthis\.#", code):
            issues.append(Issue("ERROR", "SYNTAX_ES2020", "业务脚本含 class 私有字段 #x"))
    # 视频用法
    for m in re.finditer(r"<video\b[^>]*>", html):
        tag = m.group(0)
        if re.search(r'src=["\']data:', tag):
            issues.append(Issue("ERROR", "VIDEO_DATA_URI", "视频不得用 data URI（iOS 卡顿），应 base64 script → Blob URL"))
        if "playsinline" not in tag:
            issues.append(Issue("ERROR", "NO_PLAYSINLINE", "<video> 缺少 playsinline（iOS 会强制全屏）"))
    # dvh 回退
    if html.count("100dvh") > html.count("100vh"):
        issues.append(Issue("ERROR", "DVH_ONLY", "100dvh 必须有同样次数的 100vh 回退（老 XWeb 不支持 dvh）"))
    # 占位符残留（数据载荷里字面上的 {{DATE}} 是合法数据，不是未替换的模板占位符）
    ph_text = html
    for pb in payloads:
        if re.search(r"\{\{[A-Z_]+\}\}|__TOTAL__", pb):
            ph_text = ph_text.replace(pb, "", 1)
    left = re.findall(r"\{\{[A-Z_]+\}\}|__TOTAL__", ph_text)
    if left:
        issues.append(Issue("ERROR", "PLACEHOLDER", f"未替换的占位符: {sorted(set(left))}"))
    # 预览模式外壳：只查外壳元素（header.hd / footer.ft / main / nav.tabbar），视图内的 <header> 小标题不管
    for pat in [r"<header\b[^>]*class=\"[^\"]*\bhd\b[^\"]*\"[^>]*>", r"<footer\b[^>]*class=\"[^\"]*\bft\b[^\"]*\"[^>]*>", r"<main\b[^>]*>", r'<nav\b[^>]*class="[^"]*\btabbar\b[^"]*"[^>]*>']:
        for m in re.finditer(pat, html):
            if "hidden" not in m.group(0):
                issues.append(Issue("ERROR", "NO_HIDDEN_SHELL", f"{m.group(0)[:50]} 需带 hidden（预览模式只显示提醒）"))
    if 'id="fallback"' not in html:
        issues.append(Issue("ERROR", "NO_HIDDEN_SHELL", "缺少 #fallback 预览提醒区块"))
    # 体积
    if size > max_file_mb * 1e6:
        issues.append(Issue("ERROR", "SIZE_FILE", f"文件 {size/1e6:.2f} MB 超过上限 {max_file_mb} MB"))
    total_media = 0
    for mid, mime, body in media_blocks:
        raw = _plain_len(body) * 3 / 4
        total_media += raw
        if mime.startswith("video/") and raw > max_video_mb * 1e6:
            issues.append(Issue("ERROR", "SIZE_VIDEO", f"视频 {mid} 解码后约 {raw/1e6:.2f} MB 超过上限 {max_video_mb} MB（手机内存）"))
        elif mime.startswith("image/") and raw > max_image_mb * 1e6:
            issues.append(Issue("ERROR", "SIZE_IMAGE", f"图片 {mid} 解码后约 {raw/1e6:.2f} MB 超过上限 {max_image_mb} MB（手机内存）"))
        elif mime.startswith("audio/") and raw > max_audio_mb * 1e6:
            issues.append(Issue("ERROR", "SIZE_AUDIO", f"音频 {mid} 解码后约 {raw/1e6:.2f} MB 超过上限 {max_audio_mb} MB（手机内存）"))
    if total_media > max_media_mb * 1e6:
        issues.append(Issue("ERROR", "SIZE_MEDIA_TOTAL", f"内嵌媒体合计解码后约 {total_media/1e6:.2f} MB 超过上限 {max_media_mb} MB（手机内存）"))
    for pb in payloads:
        raw = len(pb.encode("utf-8"))
        if raw > max_data_mb * 1e6:
            issues.append(Issue("ERROR", "SIZE_DATA", f"数据载荷约 {raw/1e6:.2f} MB 超过上限 {max_data_mb} MB（内联大表请裁到页面需要的一段）"))
    return issues


def main(argv=None) -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    ap = argparse.ArgumentParser(description="单文件 HTML 静态自检")
    ap.add_argument("file"); ap.add_argument("--max-file-mb", type=float, default=30); ap.add_argument("--max-video-mb", type=float, default=15)
    ap.add_argument("--max-media-mb", type=float, default=20); ap.add_argument("--max-data-mb", type=float, default=1)
    ap.add_argument("--max-image-mb", type=float, default=3); ap.add_argument("--max-audio-mb", type=float, default=10)
    a = ap.parse_args(argv)
    html = pathlib.Path(a.file).read_text("utf-8")
    issues = check(html, a.max_file_mb, a.max_video_mb, a.max_media_mb, a.max_data_mb, a.max_image_mb, a.max_audio_mb)
    errs = [i for i in issues if i.level == "ERROR"]; warns = [i for i in issues if i.level == "WARN"]
    for i in issues:
        print(f"  [{i.level}] {i.code}: {i.message}")
    hint = skeleton_hint(issues)
    if hint:
        print(f"  提示：{hint}")
    print(f"检查 {pathlib.Path(a.file).name}: {len(html.encode('utf-8'))/1e6:.2f} MB · ERROR {len(errs)} · WARN {len(warns)} → {'通过' if not errs else '未通过'}")
    return 1 if errs else 0


if __name__ == "__main__":
    sys.exit(main())
