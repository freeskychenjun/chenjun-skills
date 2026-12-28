# -*- coding: utf-8 -*-
"""把模板 + 数据 + 库 + 媒体组装成一个零外链的 HTML 文件。

组装：
  python build_single_html.py --template T.html --payload data.json [--geo rivers.geojson]
                               [--media id=path ...] --title 标题 --version 0.1 --author 作者 [--date YYYY-MM-DD] --out 目录
更新（只换数据块，不动代码）：
  python build_single_html.py --update 旧.html --payload 新.json [--geo G] --bump major|minor --out 目录
  --bump minor（默认）：次版本 +1，0.1 → 0.2；major：主版本 +1，0.9 → 1.0。patch 是 minor 的旧名，仍可用。

模板占位符：{{LEAFLET_CSS}} {{LEAFLET_JS}} {{ECHARTS_JS}} {{PAYLOAD}} {{SIZE_INFO}}
           {{TITLE}} {{VERSION}} {{DATE}} {{AUTHOR}}
模板标记：  <!--PAYLOAD_START-->…{{PAYLOAD}}…<!--PAYLOAD_END-->   <!-- MEDIA:START --><!-- MEDIA:END -->（媒体块自动生成在中间）
"""
import argparse, base64, datetime, functools, json, pathlib, re, sys
import html as html_mod


TRANSPARENT_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="
MIME = {".webp": "image/webp", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
        ".svg": "image/svg+xml", ".avif": "image/avif",
        ".mp4": "video/mp4", ".m4v": "video/mp4", ".webm": "video/webm", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".ogg": "audio/ogg"}
MEDIA_ID_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_-]*$")
PAYLOAD_START, PAYLOAD_END = "<!--PAYLOAD_START-->", "<!--PAYLOAD_END-->"
MEDIA_START, MEDIA_END = "<!-- MEDIA:START -->", "<!-- MEDIA:END -->"
VERSION_RE = re.compile(r"^(\d+)\.(\d+)$")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
# 版本是「主.次」两段：minor 次版本 +1（默认），major 主版本 +1。patch 是 minor 的旧名（行为一直是次版本 +1），留着兼容旧命令。
BUMP_CHOICES = ("major", "minor", "patch")
BUMP_HELP = "minor（默认）次版本 +1：0.1 → 0.2；major 主版本 +1：0.9 → 1.0；patch 是 minor 的旧名"
ROOT_VENDOR = pathlib.Path(__file__).resolve().parent.parent / "vendor"


def js_sanitize(s: str) -> str:
    """库/脚本文本里出现的 </script 一律转义（HTML 结束标签不分大小写），避免提前结束 script 块。"""
    return re.sub(r"(?i)</script", lambda _m: "<\\/script", s)


def load_json(path):
    """读 JSON：容 UTF-8 BOM，写坏时给文件名 + 行列号的人话错误。"""
    p = pathlib.Path(path)
    try:
        return json.loads(p.read_text("utf-8-sig"))
    except json.JSONDecodeError as e:
        raise ValueError(f"{p.name} 不是合法 JSON：第 {e.lineno} 行第 {e.colno} 列：{e.msg}") from None


def leaflet_css(vendor_dir: pathlib.Path) -> str:
    css = (vendor_dir / "leaflet" / "leaflet.css").read_text("utf-8")
    for img in ["layers.png", "layers-2x.png"]:
        p = vendor_dir / "leaflet" / img
        data = base64.b64encode(p.read_bytes()).decode("ascii") if p.exists() else TRANSPARENT_PNG
        css = css.replace(f"url(images/{img})", "url(data:image/png;base64," + data + ")")
    css = css.replace("url(images/marker-icon.png)", "url(data:image/png;base64," + TRANSPARENT_PNG + ")")
    left = [u for u in re.findall(r"url\(([^)]*)\)", css) if not u.strip("\"' ").startswith(("data:", "#"))]
    if left:
        raise ValueError(f"leaflet.css 仍有非 data URI 引用: {left}")
    return css


def payload_json(payload: dict, meta: dict) -> str:
    """meta 并入顶层；'<' 转成 \\u003c，JSON 语义不变但不可能提前结束 script 块。"""
    full = {**payload, "meta": {k: meta[k] for k in ("title", "version", "date", "author")}}
    return json.dumps(full, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")


def media_block(media: dict):
    """返回 (媒体块 HTML, base64 总字符数)。每个文件只编码一次。"""
    out, b64_len = [], 0
    for mid, path in media.items():
        p = pathlib.Path(path)
        mime = MIME.get(p.suffix.lower()) or "application/octet-stream"
        b64 = base64.b64encode(p.read_bytes()).decode("ascii"); b64_len += len(b64)
        out.append(f'<script type="application/base64" id="{mid}" data-mime="{mime}">{b64}</script>')
    return "\n".join(out), b64_len


def lib_label(html: str) -> str:
    names = [n for rel, n in (("leaflet/leaflet.js", "Leaflet"), ("echarts/echarts.min.js", "ECharts")) if LIB_MARKERS[rel] in html]
    return " / ".join(names) or "无"


def size_info(lib_b: int, media_b: int, pay_b: int, label: str = "Leaflet / ECharts") -> str:
    return (f"本文件约 __TOTAL__：库代码（{label}）%.2f MB · 媒体 %.2f MB · 数据 %.0f KB · 其余为页面代码。"
            % (lib_b / 1e6, media_b / 1e6, pay_b / 1e3))


def build(template: str, payload: dict, geo, media: dict, meta: dict, vendor_dir: pathlib.Path) -> str:
    """返回完整 HTML 文本。payload/geo/media/meta 任一可为空，meta 需含 title/version/date/author。"""
    vendor_dir = pathlib.Path(vendor_dir)
    if not str(meta.get("title") or "").strip():
        raise ValueError("缺少标题（--title）")
    if not VERSION_RE.match(str(meta.get("version", ""))):
        raise ValueError(f"版本号格式应为 主.次，收到 {meta.get('version')!r}")
    if not DATE_RE.match(str(meta.get("date", ""))):
        raise ValueError(f"日期格式应为 YYYY-MM-DD，收到 {meta.get('date')!r}")
    if PAYLOAD_START not in template or PAYLOAD_END not in template:
        raise ValueError("模板缺少 PAYLOAD 标记（<!--PAYLOAD_START-->…<!--PAYLOAD_END-->）")
    payload = dict(payload or {})
    if "meta" in payload:
        raise ValueError("payload 顶层不得自带 meta 键（构建元数据专用，会覆盖你的数据）——改用其他名字，如 source")
    if geo is not None:
        payload["geo"] = geo
    pay = payload_json(payload, meta)
    template_ids = set(re.findall(r'\bid=["\']([^"\']+)["\']', template))
    for mid in (media or {}):
        if not MEDIA_ID_RE.match(str(mid)):
            raise ValueError(f"媒体 id {mid!r} 只能包含字母、数字、下划线和连字符，且以字母开头")
        if mid in template_ids:
            raise ValueError(f"媒体 id {mid!r} 与模板里已有元素 id 冲突")
    lcss = leaflet_css(vendor_dir) if "{{LEAFLET_CSS}}" in template else ""
    ljs = (vendor_dir / "leaflet" / "leaflet.js").read_text("utf-8") if "{{LEAFLET_JS}}" in template else ""
    ejs = (vendor_dir / "echarts" / "echarts.min.js").read_text("utf-8") if "{{ECHARTS_JS}}" in template else ""
    media_html, media_b64_len = media_block(media or {})
    lib_b = len(lcss.encode("utf-8")) + len(ljs.encode("utf-8")) + len(ejs.encode("utf-8"))
    media_b = sum(pathlib.Path(p).stat().st_size for p in (media or {}).values())
    parts = {"LEAFLET_CSS": lcss, "LEAFLET_JS": js_sanitize(ljs), "ECHARTS_JS": js_sanitize(ejs), "PAYLOAD": pay,
             "SIZE_INFO": size_info(lib_b, media_b, len(pay.encode("utf-8"))).replace(
                 "__TOTAL__", "0.00 MB（其中 base64 媒体 %.2f MB）" % (media_b64_len / 1e6)),
             "TITLE": html_mod.escape(str(meta["title"]), quote=False), "VERSION": str(meta["version"]),
             "DATE": html_mod.escape(str(meta["date"]), quote=False), "AUTHOR": html_mod.escape(str(meta["author"]), quote=False)}
    html = template
    if re.search(re.escape(MEDIA_START) + r"\s*" + re.escape(MEDIA_END), html):
        html = re.sub(re.escape(MEDIA_START) + r"\s*" + re.escape(MEDIA_END), lambda _m: MEDIA_START + "\n" + media_html + "\n" + MEDIA_END, html, count=1)
    elif media_html:
        raise ValueError("模板缺少 MEDIA 标记（<!-- MEDIA:START --><!-- MEDIA:END -->），媒体无处安放")
    # 对模板本身做一次单趟替换：插进去的数据/库代码不再被扫描，既避免数据里的 {{DATE}} 被改写，
    # 也省掉 9 趟 29 MB 全文 replace。
    left = sorted({m.group(0) for m in re.finditer(r"\{\{[A-Z_]+\}\}|__TOTAL__", html) if m.group(0) != "__TOTAL__" and m.group(0)[2:-2] not in parts})
    if left:
        raise ValueError(f"模板占位符未被替换: {left}")
    def _fill(m):
        k = m.group(0)
        if k == "__TOTAL__":
            return "0.00 MB（其中 base64 媒体 %.2f MB）" % (media_b64_len / 1e6)
        return parts[k[2:-2]]
    html = re.sub(r"\{\{[A-Z_]+\}\}|__TOTAL__", _fill, html)
    html = refresh_size_info(html)   # 按实际注入的库重算"库代码（…）X MB"，与体积构成一致
    for mid in (media or {}):
        if f'id="{mid}"' not in html:
            raise ValueError(f"媒体 {mid!r} 未能写入产物（MEDIA 标记异常）")
    return html


_MEDIA_RE = re.compile(r'<script type="application/base64"[^>]*>(.*?)</script>', re.S)
_PAYLOAD_RE = re.compile(re.escape(PAYLOAD_START) + r"\s*<script[^>]*>(.*?)</script>\s*" + re.escape(PAYLOAD_END), re.S)


LIB_MARKERS = {"leaflet/leaflet.js": "Leaflet 1.", "leaflet/leaflet.css": ".leaflet-pane", "echarts/echarts.min.js": "Licensed to the Apache Software Foundation"}


@functools.lru_cache(maxsize=32)
def _lib_text_size(vendor_dir: str, rel: str) -> int:
    return len((pathlib.Path(vendor_dir) / rel).read_text("utf-8").encode("utf-8"))


def library_bytes(html: str, vendor_dir: pathlib.Path = ROOT_VENDOR) -> int:
    """按产物里**实际存在**的库计算体积：删掉 {{ECHARTS_JS}} 后不能再把 ECharts 计进去。"""
    total = 0
    vd = str(vendor_dir)
    for rel, marker in LIB_MARKERS.items():
        if marker in html:
            total += _lib_text_size(vd, rel)
    return total


def _media_total_len(html: str) -> int:
    """内嵌媒体 base64 总字符数：用 str.find 扫（C 实现，比正则 0.27s 快一个量级）。"""
    total = 0
    pos = 0
    while True:
        i = html.find('<script type="application/base64"', pos)
        if i < 0:
            return total
        gt = html.find(">", i)
        if gt < 0:
            return total
        end = html.find("</script>", gt + 1)
        if end < 0:
            return total
        total += end - (gt + 1)
        pos = end + 9


def _payload_len(html: str) -> int:
    i = html.find(PAYLOAD_START)
    if i < 0:
        return 0
    j = html.find(PAYLOAD_END, i)
    if j < 0:
        return 0
    seg = html[i:j]
    a = seg.find("<script")
    gt = seg.find(">", a)
    end = seg.find("</script>", gt + 1)
    if a < 0 or gt < 0 or end < 0:
        return 0
    return len(seg[gt + 1:end].encode("utf-8"))


def size_report(html: str, vendor_dir: pathlib.Path = ROOT_VENDOR) -> dict:
    lib = library_bytes(html, vendor_dir)
    media_b = _media_total_len(html)
    pay_b = _payload_len(html)
    total = len(html.encode("utf-8"))
    return {"total_bytes": total, "lib_bytes": lib, "media_b64_bytes": media_b, "payload_bytes": pay_b, "code_bytes": max(total - lib - media_b - pay_b, 0)}


def bump_version(v: str, how: str) -> str:
    """major：主版本 +1（0.9 → 1.0）；minor / patch：次版本 +1（0.1 → 0.2）。"""
    m = VERSION_RE.match(str(v).strip())
    if not m:
        raise ValueError(f"版本号格式应为 主.次，收到 {v!r}")
    if how not in BUMP_CHOICES:
        raise ValueError(f"--bump 只能是 major / minor（patch 是 minor 的旧名），收到 {how!r}")
    ma, mi = m.groups()
    return f"{int(ma) + 1}.0" if how == "major" else f"{ma}.{int(mi) + 1}"


def output_name(title: str, version: str, date: str) -> str:
    safe = re.sub(r'[?:*/\\<>|"：]', "_", title).strip()
    return f"{safe}_v{version}_{date.replace('-', '')}.html"


def write_out(html: str, title: str, version: str, date: str, out_dir: str, verbose: bool = False) -> pathlib.Path:
    out = pathlib.Path(out_dir); out.mkdir(parents=True, exist_ok=True)
    p = out / output_name(title, version, date)
    if verbose and p.exists():
        print(f"注意：目标文件已存在，将被覆盖：{p}")
    p.write_text(html, "utf-8", newline="\n")
    return p


def report(html: str, p: pathlib.Path) -> None:
    r = size_report(html)
    print(f"输出: {p}  {r['total_bytes']:,} bytes ({r['total_bytes']/1e6:.2f} MB)")
    print(f"  体积构成: 库 {r['lib_bytes']/1e6:.2f} MB | 媒体 base64 {r['media_b64_bytes']/1e6:.2f} MB | 数据 {r['payload_bytes']/1e3:.0f} KB | 页面代码 {r['code_bytes']/1e3:.0f} KB")


_VERSION_TAG_RE = re.compile(r'data-meta="version">v(\d+\.\d+)<')
_DATE_TAG_RE = re.compile(r'(data-meta="date">)(\d{4}-\d{2}-\d{2})(<)')


SIZE_INFO_RE = re.compile(r"本文件约 [^<]*?其余为页面代码。")


def refresh_size_info(html: str, r: dict | None = None) -> str:
    """更新数据后重算"本文件约 X MB"自述。"""
    m = SIZE_INFO_RE.search(html)
    if not m:
        return html
    r = r or size_report(html)
    new = size_info(r["lib_bytes"], round(r["media_b64_bytes"] * 3 / 4), r["payload_bytes"], lib_label(html)).replace("__TOTAL__", "%.2f MB（其中 base64 媒体 %.2f MB）" % (r["total_bytes"] / 1e6, r["media_b64_bytes"] / 1e6))
    return html[:m.start()] + new + html[m.end():]


def meta_of(html: str) -> dict:
    m = _PAYLOAD_RE.search(html)
    if not m:
        return {}
    return json.loads(m.group(1)).get("meta", {})


def update_payload(old_html: str, payload: dict, bump: str, today: str, geo=None):
    """只替换 PAYLOAD 块并递增版本（块外仅 <title>、data-meta="version"、日期、体积自述变化）。
    省略 geo 时继承旧地理数据（传 {} 可清空）。返回 (新 html, 新版本, 新日期)。"""
    m = _PAYLOAD_RE.search(old_html)
    if not m:
        raise ValueError("PAYLOAD 标记缺失，无法就地更新")
    old_json = json.loads(m.group(1))
    old_meta = old_json.get("meta", {})
    vm = _VERSION_TAG_RE.search(old_html)
    old_ver = vm.group(1) if vm else str(old_meta.get("version", ""))
    new_ver = bump_version(old_ver, bump)
    new_meta = {"title": old_meta.get("title", ""), "version": new_ver, "date": today, "author": old_meta.get("author", "")}
    new_payload = dict(payload or {})
    if "meta" in new_payload:
        raise ValueError("payload 顶层不得自带 meta 键")
    if geo is not None:
        new_payload["geo"] = geo
    elif "geo" in old_json:
        new_payload.setdefault("geo", old_json["geo"])
    block = PAYLOAD_START + '\n<script type="application/json" id="payload">' + payload_json(new_payload, new_meta) + "</script>\n" + PAYLOAD_END
    html = old_html[:m.start()] + block + old_html[m.end():]
    html = re.sub(r"(<title>[^<]*?)v" + re.escape(old_ver) + r"([^<]*</title>)", lambda mm: mm.group(1) + "v" + new_ver + mm.group(2), html)
    html = re.sub(r'(data-meta="version">\s*)v' + re.escape(old_ver) + r"(\s*<)", lambda mm: mm.group(1) + "v" + new_ver + mm.group(2), html)
    html = _DATE_TAG_RE.sub(lambda mm: mm.group(1) + today + mm.group(3), html)
    return refresh_size_info(html), new_ver, today


def main(argv=None) -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    ap = argparse.ArgumentParser(description="组装/更新单文件 HTML")
    ap.add_argument("--template"); ap.add_argument("--payload", required=True); ap.add_argument("--geo")
    ap.add_argument("--media", action="append", default=[], help="id=path，可多次"); ap.add_argument("--title"); ap.add_argument("--version", default="0.1")
    ap.add_argument("--author", default=""); ap.add_argument("--date", default=datetime.date.today().isoformat()); ap.add_argument("--out", required=True)
    ap.add_argument("--update"); ap.add_argument("--bump", choices=list(BUMP_CHOICES), default="minor", help=BUMP_HELP)
    a = ap.parse_args(argv)
    try:
        payload = load_json(a.payload)
        geo = load_json(a.geo) if a.geo else None
    except (ValueError, OSError) as e:
        print(f"读取失败：{e}")
        return 1
    media = {}
    for m in a.media:
        mid, sep, path = m.partition("=")
        if not sep or not mid or not path:
            print(f"--media 参数应为 id=路径，收到 {m!r}")
            return 1
        if mid in media:
            print(f"--media 的 id「{mid}」重复（一次构建里媒体块 id 必须唯一）")
            return 1
        media[mid] = path
    if a.update:
        try:
            old_html = pathlib.Path(a.update).read_text("utf-8")
            today = datetime.date.today().isoformat()
            html, ver, date = update_payload(old_html, payload, a.bump, today, geo)
            title = meta_of(html).get("title") or pathlib.Path(a.update).stem.split("_v")[0]
        except (ValueError, OSError) as e:
            print(f"组装失败：{e}")
            return 1
        report(html, write_out(html, title, ver, date, a.out, verbose=True))
        return 0
    meta = {"title": a.title, "version": a.version, "date": a.date, "author": a.author}
    try:
        html = build(pathlib.Path(a.template).read_text("utf-8"), payload, geo, media, meta, ROOT_VENDOR)
    except (ValueError, OSError) as e:
        print(f"组装失败：{e}")
        return 1
    report(html, write_out(html, a.title, a.version, a.date, a.out, verbose=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
