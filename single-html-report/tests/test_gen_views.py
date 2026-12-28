# -*- coding: utf-8 -*-
"""gen_views.py：views.json → views.html + business.js + template.html（P3）。

这里不开浏览器（浏览器行为归 tests/test_verify.py）：
只保证「规格错了在生成期就报、生成的 id 与 blocks.js 的约定一致、产物能进 build」。
"""
import contextlib
import io
import json
import pathlib
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
SPEC_DIR = ROOT / "examples" / "spec"
sys.path.insert(0, str(ROOT / "scripts"))

import gen_views as G  # noqa: E402


def load(name):
    return json.loads((SPEC_DIR / name).read_text("utf-8"))


def minimal(**over):
    spec = {"views": [{"id": "a", "label": "A", "blocks": [{"type": "kpi", "items": [
        {"label": "值", "path": "n"}]}]}]}
    spec.update(over)
    return spec


def errors(spec, payload=None, spec_dir=None):
    errs, _ = G.validate(spec, payload if payload is not None else {"n": 1}, spec_dir)
    return errs


class DomIdTest(unittest.TestCase):
    """生成器与 blocks.js 的唯一约定：每个块用哪个容器 id。"""

    def test_each_kind_maps_to_its_own_container(self):
        cases = {
            "kpi": "b-a-2", "notes": "b-a-2", "steps": "b-a-2", "raw": "b-a-2", "calc": "b-a-2",
            "table": "t-a-2", "chart": "c-a-2", "figure": "f-a-2",
            "map": "map",
        }
        for kind, want in cases.items():
            self.assertEqual(G.dom_id("a", 2, {"type": kind}), want, kind)

    def test_generated_html_has_the_same_ids(self):
        vh = G.views_html(load("views.json"))
        for want in ('id="b-overview-0"', 'id="t-overview-2"', 'id="f-overview-3"',
                     'id="map"', 'id="c-chart-0"', 'class="card calc" id="b-calc-0"',
                     'id="b-data-1"', 'id="b-data-2"'):
            self.assertIn(want, vh, want)

    def test_business_js_reads_dom_from_spec(self):
        spec, payload = load("views.json"), load("payload.json")
        errs, _ = G.validate(spec, payload, SPEC_DIR)
        self.assertEqual(errs, [])
        biz = G.business_js(G._clean(_with_dom(spec)))
        self.assertIn("b = v.blocks[bi]", biz)
        self.assertIn("BLOCKS.render(b, document.getElementById(b.dom)", biz)

    def test_every_block_in_generated_template_can_be_looked_up(self):
        """template.html 里的 id 集合必须覆盖 business.js 里所有 R(vi,bi) 的 dom。"""
        with tempfile.TemporaryDirectory() as d:
            G.generate(SPEC_DIR / "views.json", SPEC_DIR / "payload.json", d)
            tpl = (pathlib.Path(d) / "template.html").read_text("utf-8")
            biz = (pathlib.Path(d) / "business.js").read_text("utf-8")
        spec = json.loads(biz.split("var SPEC = ", 1)[1].split(";   /* views.json", 1)[0])
        n = 0
        for v in spec["views"]:
            for b in v["blocks"]:
                if b["type"] == "raw":
                    continue
                n += 1
                self.assertIn('id="%s"' % b["dom"], tpl, b["dom"])
        self.assertGreater(n, 5)


def _with_dom(spec):
    """generate() 会给每个块写 dom；直接调 business_js 时手动补上。"""
    for v in spec["views"]:
        for i, b in enumerate(v["blocks"]):
            b["dom"] = G.dom_id(v["id"], i, b)
    return spec


class ValidateTest(unittest.TestCase):
    def test_clean_spec_passes(self):
        self.assertEqual(errors(load("views.json"), load("payload.json"), SPEC_DIR), [])

    def test_missing_kpi_path_points_at_the_block(self):
        spec = minimal()
        spec["views"][0]["blocks"][0]["items"][0]["path"] = "stats.nope"
        e = errors(spec)
        self.assertTrue(any("blocks[0](kpi)" in x and "stats.nope" in x for x in e), e)

    def test_kpi_on_object_is_rejected(self):
        spec = minimal()
        spec["views"][0]["blocks"][0]["items"][0]["path"] = "obj"
        e = errors(spec, {"obj": {"x": 1}})
        self.assertTrue(any("不是标量" in x for x in e), e)

    def test_table_unknown_column_names_first_row_keys(self):
        spec = minimal()
        spec["views"][0]["blocks"] = [{"type": "table", "path": "rows",
                                       "columns": [{"key": "nope", "label": "N"}]}]
        e = errors(spec, {"rows": [{"a": 1}]})
        self.assertTrue(any("nope" in x and "第一行的键" in x for x in e), e)

    def test_table_empty_rows_is_an_error(self):
        spec = minimal()
        spec["views"][0]["blocks"] = [{"type": "table", "path": "rows",
                                       "columns": [{"key": "a", "label": "A"}]}]
        e = errors(spec, {"rows": []})
        self.assertTrue(any("空数组" in x for x in e), e)

    def test_chart_series_length_must_match_x(self):
        spec = minimal()
        spec["views"][0]["blocks"] = [{"type": "chart", "x": "xs",
                                       "series": [{"path": "ys"}]}]
        e = errors(spec, {"xs": [1, 2, 3], "ys": [1, 2]})
        self.assertTrue(any("2 个点" in x and "3" in x for x in e), e)

    def test_two_maps_are_rejected(self):
        spec = minimal()
        spec["views"][0]["blocks"] = [{"type": "map"}, {"type": "map"}]
        e = errors(spec)
        self.assertTrue(any("只能有一张地图" in x for x in e), e)

    def test_calc_formula_variable_must_be_an_input(self):
        spec = minimal()
        spec["views"][0]["blocks"] = [{"type": "calc",
                                       "inputs": [{"id": "q", "label": "Q"}],
                                       "outputs": [{"formula": "q / area"}]}]
        e = errors(spec)
        self.assertTrue(any("area" in x and "不是 inputs 的 id" in x for x in e), e)

    def test_calc_input_id_must_be_a_usable_variable_name(self):
        spec = minimal()
        spec["views"][0]["blocks"] = [{"type": "calc", "inputs": [{"id": "2q", "label": "Q"}],
                                       "outputs": [{"formula": "2q * 2"}]}]
        e = errors(spec)
        self.assertTrue(any("能当变量名" in x for x in e), e)

    def test_notes_rejects_script_tags(self):
        spec = minimal()
        spec["views"][0]["blocks"] = [{"type": "notes", "html": "<p>ok</p><script>x()</script>"}]
        e = errors(spec)
        self.assertTrue(any("<script>" in x and "白名单" in x for x in e), e)

    def test_text_with_closing_script_is_rejected(self):
        spec = minimal()
        spec["views"][0]["blocks"][0]["heading"] = "别写 </script> 在这"
        e = errors(spec)
        self.assertTrue(any("</script" in x for x in e), e)

    def test_media_must_exist_and_be_used_once(self):
        spec = minimal()
        spec["media"] = [{"id": "m1", "path": "nope.png", "mime": "image/png"}]
        spec["views"][0]["blocks"] = [{"type": "figure", "media": "m1"},
                                      {"type": "figure", "media": "m1"}]
        e = errors(spec, spec_dir=SPEC_DIR)
        self.assertTrue(any("文件不存在" in x for x in e), e)
        self.assertTrue(any("已被" in x and "用过" in x for x in e), e)

    def test_media_id_and_mime_are_validated(self):
        spec = minimal()
        spec["media"] = [{"id": "bad id!", "path": "x.png", "mime": "text/html"}]
        e = errors(spec)
        self.assertTrue(any("只能包含字母" in x for x in e), e)
        self.assertTrue(any("mime" in x and "image/" in x for x in e), e)

    def test_figure_without_media(self):
        spec = minimal()
        spec["views"][0]["blocks"] = [{"type": "figure"}]
        e = errors(spec)
        self.assertTrue(any("缺 media" in x for x in e), e)

    def test_notes_rejects_event_and_style_attributes(self):
        spec = minimal()
        for h in ('<p onclick="x()">ok</p>', '<p style="color:red">ok</p>'):
            spec["views"][0]["blocks"] = [{"type": "notes", "html": h}]
            e = errors(spec)
            self.assertTrue(any("事件属性" in x or "style" in x for x in e), (h, e))

    def test_calc_rejects_unsupported_formula_chars(self):
        spec = minimal()
        spec["views"][0]["blocks"] = [{"type": "calc", "inputs": [{"id": "q", "label": "Q"}],
                                       "outputs": [{"formula": "q ^ 2"}]}]
        e = errors(spec)
        self.assertTrue(any("不支持的字符" in x for x in e), e)

    def test_map_points_out_of_range_are_rejected(self):
        spec = minimal()
        spec["views"][0]["blocks"] = [{"type": "map", "points": "pts"}]
        e = errors(spec, {"pts": [{"lon": 200, "lat": 30}]})
        self.assertTrue(any("超出范围" in x for x in e), e)

    def test_raw_block_with_closing_script_is_rejected(self):
        spec = minimal()
        spec["views"][0]["blocks"] = [{"type": "raw", "html": "<script>x</script>"}]
        e = errors(spec)
        self.assertTrue(any("不能出现" in x and "</script" in x for x in e), e)

    def test_view_id_must_be_lowercase(self):
        spec = {"views": [{"id": "View_A", "label": "A", "blocks": [{"type": "map"}]}]}
        e = errors(spec)
        self.assertTrue(any("小写字母开头" in x for x in e), e)

    def test_bad_json_names_line_and_column(self):
        with tempfile.TemporaryDirectory() as d:
            p = pathlib.Path(d) / "views.json"
            p.write_text('{"views": [', "utf-8")
            with self.assertRaises(G.SpecError) as cm:
                G.generate(p, SPEC_DIR / "payload.json", d)
            self.assertIn("不是合法 JSON", str(cm.exception))


class GenerateTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def test_writes_three_files_with_lf(self):
        r = G.generate(SPEC_DIR / "views.json", SPEC_DIR / "payload.json", self.dir)
        self.assertEqual(r["views"], 5)
        self.assertEqual(r["blocks"], 10)
        for name in ("views.html", "business.js", "template.html"):
            p = pathlib.Path(self.dir) / name
            self.assertTrue(p.is_file(), name)
            self.assertNotIn(b"\r\n", p.read_bytes(), name + " 必须是 LF")
        self.assertEqual(set(r["files"]), {"views.html", "business.js", "template.html"})

    def test_template_keeps_shell_and_replaces_demo_views(self):
        G.generate(SPEC_DIR / "views.json", SPEC_DIR / "payload.json", self.dir)
        tpl = (pathlib.Path(self.dir) / "template.html").read_text("utf-8")
        self.assertIn('id="view-overview"', tpl)
        self.assertIn("templates/blocks.js", tpl)          # blocks.js 已内联
        self.assertIn("var BLOCKS = ", tpl)
        self.assertIn("var SPEC = ", tpl)
        self.assertNotIn("示例：把这里换成你的视图", tpl)   # 骨架里的演示视图被换掉
        self.assertNotIn("数据来源：在此写明。", tpl)       # 页脚占位被填（spec.footer）
        self.assertNotIn('data-meta="author"', tpl)      # 页脚不显示编制单位
        self.assertNotIn("编制：", tpl)                   # 也不留空的「编制：」标签
        self.assertIn('data-meta="version"', tpl); self.assertIn('data-meta="date"', tpl)

    def test_check_mode_writes_nothing(self):
        r = G.generate(SPEC_DIR / "views.json", SPEC_DIR / "payload.json", self.dir, write=False)
        self.assertTrue(r["ok"])
        self.assertEqual(r["files"], {})
        self.assertEqual(list(pathlib.Path(self.dir).iterdir()), [])

    def test_media_paths_are_resolved_for_the_caller(self):
        r = G.generate(SPEC_DIR / "views.json", SPEC_DIR / "payload.json", self.dir)
        self.assertEqual(len(r["media"]), 1)
        m = r["media"][0]
        self.assertEqual(m["id"], "img-overview")
        self.assertTrue(pathlib.Path(m["path"]).is_file())
        self.assertTrue(m["mime"].startswith("image/"))
        biz = (pathlib.Path(self.dir) / "business.js").read_text("utf-8")
        self.assertIn("var MEDIA_SRC = {};", biz, "figure 块自带解码，不能再进 MEDIA_SRC 造成二次解码")

    def test_unused_libraries_are_trimmed_from_generated_template(self):
        spec = {"views": [{"id": "a", "label": "A", "blocks": [{"type": "notes", "text": "只读"}]}]}
        views = pathlib.Path(self.dir) / "views.json"
        payload = pathlib.Path(self.dir) / "payload.json"
        views.write_text(json.dumps(spec, ensure_ascii=False), "utf-8")
        payload.write_text("{}", "utf-8")
        out = pathlib.Path(self.dir) / "out"
        G.generate(views, payload, out)
        tpl = (out / "template.html").read_text("utf-8")
        for ph in ("{{LEAFLET_CSS}}", "{{LEAFLET_JS}}", "{{ECHARTS_JS}}"):
            self.assertNotIn(ph, tpl, ph)

    def test_map_only_spec_keeps_leaflet_and_drops_echarts(self):
        spec = {"views": [{"id": "a", "label": "A", "blocks": [{"type": "map"}]}]}
        views = pathlib.Path(self.dir) / "views.json"
        payload = pathlib.Path(self.dir) / "payload.json"
        views.write_text(json.dumps(spec, ensure_ascii=False), "utf-8")
        payload.write_text("{}", "utf-8")
        out = pathlib.Path(self.dir) / "out"
        G.generate(views, payload, out)
        tpl = (out / "template.html").read_text("utf-8")
        self.assertIn("{{LEAFLET_JS}}", tpl)
        self.assertIn("{{LEAFLET_CSS}}", tpl)
        self.assertNotIn("{{ECHARTS_JS}}", tpl)

    def test_line_separators_are_escaped_in_business_js(self):
        spec = {"views": [{"id": "a", "label": "A\u2028B", "blocks": [{"type": "notes", "text": "x"}]}]}
        views = pathlib.Path(self.dir) / "views.json"
        payload = pathlib.Path(self.dir) / "payload.json"
        views.write_text(json.dumps(spec, ensure_ascii=False), "utf-8")
        payload.write_text("{}", "utf-8")
        out = pathlib.Path(self.dir) / "out"
        G.generate(views, payload, out)
        biz = (out / "business.js").read_text("utf-8")
        self.assertNotIn("\u2028", biz)
        self.assertIn("\\u2028", biz)

    def test_clean_strips_internal_keys_but_keeps_dom(self):
        spec = {"views": [{"id": "a", "label": "A", "blocks": [
            {"type": "figure", "media": "m", "dom": "f-a-0", "_media": [{"id": "m"}],
             "_payload": {"x": 1}}]}]}
        c = G._clean(spec)
        b = c["views"][0]["blocks"][0]
        self.assertEqual(b["dom"], "f-a-0")
        self.assertNotIn("_media", b)
        self.assertNotIn("_payload", b)

    def test_generated_business_js_is_valid_javascript(self):
        """business.js 是片段（在闭包里跑），外面包一层再用 node --check 验语法。"""
        node = shutil.which("node")
        if not node:
            self.skipTest("没装 node")
        G.generate(SPEC_DIR / "views.json", SPEC_DIR / "payload.json", self.dir)
        biz = (pathlib.Path(self.dir) / "business.js").read_text("utf-8")
        wrapped = pathlib.Path(self.dir) / "wrapped.js"
        wrapped.write_text("(function () {\nvar HOOKS = {}, P = {}, $ = function () {};\n"
                           + biz + "\n})();\n", "utf-8")
        p = subprocess.run([node, "--check", str(wrapped)], capture_output=True, text=True)
        self.assertEqual(p.returncode, 0, p.stderr)


class BlocksRuntimeTest(unittest.TestCase):
    """templates/blocks.js 的纯函数行为：在 node 里直接跑 BLOCKS.render（没装 node 就跳过）。"""
    @classmethod
    def setUpClass(cls):
        cls.node = shutil.which("node")
        if not cls.node:
            raise unittest.SkipTest("没装 node")
        cls.blocks_js = (ROOT / "templates" / "blocks.js").read_text("utf-8")

    def render(self, block, payload):
        """返回 BLOCKS.render 写进容器 innerHTML 的内容；外壳的 esc 按骨架里的实现照抄一份。"""
        js = ("var captured = ''; var el = { set innerHTML(v) { captured = v; } };\n"
              "function esc(s) { return String(s == null ? '' : s).replace(/[&<>\"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '\"': '&quot;' }[c]; }); }\n"
              "var P = " + json.dumps(payload, ensure_ascii=False) + ";\n" + self.blocks_js +
              "\nBLOCKS.render(" + json.dumps(block, ensure_ascii=False) + ", el, P, {});\nconsole.log(captured);\n")
        p = subprocess.run([self.node, "-e", js], capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(p.returncode, 0, p.stderr)
        return p.stdout.strip()

    def test_kpi_without_digits_shows_the_value_as_is(self):
        """不写 digits：整数不带小数位，小数不丢信息（最高水位 24.59 不能显示成 25）。"""
        items = [{"label": "测站", "path": "n"}, {"label": "最高水位", "path": "z"}, {"label": "面积", "path": "a"}]
        html = self.render({"type": "kpi", "items": items}, {"n": 5, "z": 24.59, "a": 1234.5})
        for want in ['<div class="v">5</div>', '<div class="v">24.59</div>', '<div class="v">1234.5</div>']:
            self.assertIn(want, html)

    def test_kpi_explicit_digits_still_win(self):
        items = [{"label": "最高水位", "path": "z", "digits": 0}, {"label": "面积", "path": "a", "digits": 1}]
        html = self.render({"type": "kpi", "items": items}, {"z": 24.59, "a": 1234.5})
        self.assertIn('<div class="v">25</div>', html)
        self.assertIn('<div class="v">1234.5</div>', html)

    def test_float_noise_does_not_show_up(self):
        html = self.render({"type": "kpi", "items": [{"label": "x", "path": "x"}]}, {"x": 0.1 + 0.2})
        self.assertIn('<div class="v">0.3</div>', html)


class SkeletonTest(unittest.TestCase):
    SKEL = "<html>\n<!-- VIEWS:START -->\n旧视图\n<!-- VIEWS:END -->\n" \
           "/* BUSINESS:START */\n旧业务\n/* BUSINESS:END */\n" \
           '<span data-meta="subtitle">单文件交互式成果</span>\n数据来源：在此写明。\n</html>'

    def test_replaces_both_regions(self):
        t = G.apply_skeleton(self.SKEL, "<section>新</section>", "var B=1;", "var C=2;",
                             footer="某中心 2026", subtitle="副标题")
        self.assertIn("<section>新</section>", t)
        self.assertIn("/* BLOCKS:RUNTIME:START */\nvar B=1;\n/* BLOCKS:RUNTIME:END */\nvar C=2;", t)
        self.assertNotIn("旧视图", t)
        self.assertNotIn("旧业务", t)
        self.assertIn("某中心 2026", t)
        self.assertIn("副标题", t)

    def test_missing_marker_is_a_spec_error(self):
        with self.assertRaises(G.SpecError) as cm:
            G.apply_skeleton(self.SKEL.replace("<!-- VIEWS:END -->", ""), "x", "y", "z")
        self.assertIn("骨架标记异常", str(cm.exception))

    def test_unused_lib_placeholders_are_removed(self):
        skel = ("<style>\n{{LEAFLET_CSS}}\n</style>\n"
                "<script>{{LEAFLET_JS}}</script>\n<script>{{ECHARTS_JS}}</script>\n" + self.SKEL)
        t = G.apply_skeleton(skel, "v", "b", "z", needed_libs=set())
        for ph in ("{{LEAFLET_CSS}}", "{{LEAFLET_JS}}", "{{ECHARTS_JS}}"):
            self.assertNotIn(ph, t)
        t = G.apply_skeleton(skel, "v", "b", "z", needed_libs={"leaflet"})
        self.assertIn("{{LEAFLET_JS}}", t)
        self.assertNotIn("{{ECHARTS_JS}}", t)

    def test_footer_placeholder_must_exist_when_footer_given(self):
        with self.assertRaises(G.SpecError):
            G.apply_skeleton(self.SKEL.replace("数据来源：在此写明。", "别的"), "x", "y", "z",
                             footer="某中心")


class CliTest(unittest.TestCase):
    def run_cli(self, argv):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            code = G.main(argv)
        return code, buf.getvalue()

    def test_check_mode_exit_0_without_writing(self):
        with tempfile.TemporaryDirectory() as d:
            code, out = self.run_cli(["--spec", str(SPEC_DIR / "views.json"),
                                      "--payload", str(SPEC_DIR / "payload.json"),
                                      "--out", d, "--check"])
            self.assertEqual(code, 0, out)
            self.assertIn("OK：5 个视图 / 10 个块", out)
            self.assertEqual(list(pathlib.Path(d).iterdir()), [])

    def test_json_summary(self):
        code, out = self.run_cli(["--spec", str(SPEC_DIR / "views.json"),
                                  "--payload", str(SPEC_DIR / "payload.json"),
                                  "--out", tempfile.mkdtemp(), "--check", "--json"])
        self.assertEqual(code, 0, out)
        data = json.loads(out.splitlines()[-1])
        self.assertTrue(data["ok"])
        self.assertEqual(data["media"][0]["id"], "img-overview")

    def test_bad_spec_exits_2_with_location(self):
        with tempfile.TemporaryDirectory() as d:
            spec = minimal()
            spec["views"][0]["blocks"][0]["items"][0]["path"] = "nope"
            p = pathlib.Path(d) / "views.json"
            p.write_text(json.dumps(spec, ensure_ascii=False), "utf-8")
            payload = pathlib.Path(d) / "payload.json"
            payload.write_text("{}", "utf-8")
            code, out = self.run_cli(["--spec", str(p), "--payload", str(payload), "--out", d])
            self.assertEqual(code, 2, out)
            self.assertIn("blocks[0](kpi)", out)
            self.assertIn("nope", out)


class ReviewRegressionTest(unittest.TestCase):
    """2026-12-28 评审修复的回归：保留 id、mime 回写、白名单绕过、标量校验、BOM、裁库后 check。"""

    def test_resize_view_id_is_reserved(self):
        spec = minimal()
        spec["views"][0]["id"] = "resize"
        e = errors(spec)
        self.assertTrue(any("保留名" in x for x in e), e)

    def test_view_label_closing_script_is_rejected_case_insensitively(self):
        spec = minimal()
        spec["views"][0]["label"] = "A</ScRiPt><b>x"
        e = errors(spec)
        self.assertTrue(any("</script" in x for x in e), e)

    def test_figure_mime_is_written_into_spec_block(self):
        spec = minimal()
        spec["media"] = [{"id": "m1", "path": str((SPEC_DIR / "assets" / "overview.png").resolve()), "mime": "image/png"}]
        spec["views"][0]["blocks"] = [{"type": "figure", "media": "m1"}]
        with tempfile.TemporaryDirectory() as d:
            vp, pp = pathlib.Path(d) / "views.json", pathlib.Path(d) / "payload.json"
            vp.write_text(json.dumps(spec, ensure_ascii=False), "utf-8")
            pp.write_text(json.dumps({"n": 1}), "utf-8")
            G.generate(vp, pp, pathlib.Path(d) / "out")
            biz = (pathlib.Path(d) / "out" / "business.js").read_text("utf-8")
        self.assertIn('"mime":"image/png"', biz)

    def test_notes_attribute_bypass_variants_are_rejected(self):
        for h in ('<p/onclick="x()">ok</p>', '<p title="a>b" onclick=x>ok</p>'):
            spec = minimal()
            spec["views"][0]["blocks"] = [{"type": "notes", "html": h}]
            e = errors(spec)
            self.assertTrue(any("事件属性" in x or "style" in x for x in e), (h, e))

    def test_calc_input_path_must_be_scalar(self):
        spec = minimal()
        spec["views"][0]["blocks"] = [{"type": "calc", "inputs": [{"id": "q", "path": "obj"}], "outputs": [{"formula": "q * 2"}]}]
        e = errors(spec, {"obj": {"x": 1}})
        self.assertTrue(any("不是标量" in x for x in e), e)

    def test_payload_with_bom_is_accepted(self):
        with tempfile.TemporaryDirectory() as d:
            vp = pathlib.Path(d) / "views.json"
            pp = pathlib.Path(d) / "payload.json"
            vp.write_text(json.dumps(minimal(), ensure_ascii=False), "utf-8")
            pp.write_bytes(b"\xef\xbb\xbf" + json.dumps({"n": 1}).encode("utf-8"))
            r = G.generate(vp, pp, pathlib.Path(d) / "out", write=False)
        self.assertTrue(r["ok"])

    def test_spec_chart_only_and_map_only_pass_check(self):
        import build_single_html as B
        import check_single_html as C
        meta = {"title": "T", "version": "0.1", "date": "2026-12-08", "author": "x"}
        cases = [
            ({"views": [{"id": "a", "label": "A", "blocks": [{"type": "chart", "x": "xs", "series": [{"path": "ys"}]}]}]},
             {"xs": [1, 2], "ys": [3, 4]}),
            ({"views": [{"id": "a", "label": "A", "blocks": [{"type": "map"}]}]}, {}),
        ]
        for spec, payload in cases:
            with tempfile.TemporaryDirectory() as d:
                vp, pp = pathlib.Path(d) / "views.json", pathlib.Path(d) / "payload.json"
                vp.write_text(json.dumps(spec, ensure_ascii=False), "utf-8")
                pp.write_text(json.dumps(payload), "utf-8")
                out = pathlib.Path(d) / "out"
                G.generate(vp, pp, out, footer="测试")
                tpl = (out / "template.html").read_text("utf-8")
                self.assertIn("/* BLOCKS:RUNTIME:START */", tpl)
                html = B.build(tpl, payload, None, {}, meta, ROOT / "vendor")
                issues = C.check(html)
            self.assertNotIn("LIB_MISSING", {i.code for i in issues}, issues)
            self.assertEqual([i for i in issues if i.level == "ERROR"], [], issues)


if __name__ == "__main__":
    unittest.main()
