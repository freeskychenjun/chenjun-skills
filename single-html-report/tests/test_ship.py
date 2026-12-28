# -*- coding: utf-8 -*-
"""ship_report.py：一条命令的骨架自检（不开浏览器，几秒内跑完）。

浏览器部分不在这里测——那是 verify 的回归（tests/test_verify.py）。
这里只保证：参数校验、组装+自检链路、报告可解析、失败建议映射、常驻服务的协议客户端。
"""
import contextlib
import io
import json
import os
import pathlib
import socket
import sys
import tempfile
import threading
import unittest
from unittest import mock

try:
    import playwright  # noqa: F401
    HAS_PW = True
except Exception:                                    # pragma: no cover
    HAS_PW = False
if not HAS_PW and os.environ.get("SHT_REQUIRE_BROWSER") == "1":
    raise RuntimeError("SHT_REQUIRE_BROWSER=1 但 playwright 不可用——浏览器测试不允许静默跳过")

ROOT = pathlib.Path(__file__).resolve().parent.parent
EX = ROOT / "examples" / "xiushui"
sys.path.insert(0, str(ROOT / "scripts"))

import ship_report as S  # noqa: E402

BASE = ["--template", str(EX / "template.html"), "--payload", str(EX / "data" / "payload.json"),
        "--geo", str(EX / "data" / "rivers.geojson"),
        "--media", f"img-map={EX / 'assets' / 'map_overview.webp'}",
        "--media", f"v-demo={EX / 'assets' / 'demo.mp4'}",
        "--media", f"a-demo={EX / 'assets' / 'demo.mp3'}",
        "--title", "测试成果", "--version", "9.9", "--author", "测试"]


def run_cli(argv):
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        code = S.main(argv)
    return code, buf.getvalue()


class CliTest(unittest.TestCase):
    def test_no_verify_builds_and_checks(self):
        with tempfile.TemporaryDirectory() as d:
            code, out = run_cli(BASE + ["--out", d, "--no-verify"])
            self.assertEqual(code, 0, out)
            files = list(pathlib.Path(d).glob("*.html"))
            self.assertEqual(len(files), 1, out)
            self.assertIn("体积：内联库", out)
            self.assertIn("✓", out)

    def test_json_report_is_parseable(self):
        with tempfile.TemporaryDirectory() as d:
            code, out = run_cli(BASE + ["--out", d, "--no-verify", "--json"])
            self.assertEqual(code, 0, out)
            data = json.loads(out)
            self.assertTrue(data["ok"])
            self.assertEqual(data["mode"], "skip")
            self.assertEqual(data["failures"], [])
            self.assertGreater(data["sizes"]["total_bytes"], 1000)
            self.assertIn("seconds", data)

    def test_missing_out_is_a_clear_error(self):
        code, out = run_cli(BASE)
        self.assertEqual(code, 1)
        self.assertIn("--out", out)

    def test_missing_payload_is_a_clear_error(self):
        code, out = run_cli(["--out", "x"])
        self.assertEqual(code, 1)
        self.assertIn("--payload", out)

    def test_update_mode_inherits_title_and_bumps_patch(self):
        with tempfile.TemporaryDirectory() as d:
            code, _ = run_cli(BASE + ["--out", d, "--no-verify"])
            self.assertEqual(code, 0)
            old = next(pathlib.Path(d).glob("*.html"))
            code, out = run_cli(["--update", str(old), "--payload", str(EX / "data" / "payload.json"),
                                 "--out", d, "--no-verify"])
            self.assertEqual(code, 0, out)
            names = sorted(p.name for p in pathlib.Path(d).glob("*.html"))
            self.assertEqual(len(names), 2, names)
            self.assertTrue(any("_v9.10_" in n for n in names), names)

    def test_update_mode_major_bump_goes_to_next_major(self):
        with tempfile.TemporaryDirectory() as d:
            code, _ = run_cli(BASE + ["--out", d, "--no-verify"])
            self.assertEqual(code, 0)
            old = next(pathlib.Path(d).glob("*.html"))
            code, out = run_cli(["--update", str(old), "--payload", str(EX / "data" / "payload.json"),
                                 "--bump", "major", "--out", d, "--no-verify"])
            self.assertEqual(code, 0, out)
            names = [p.name for p in pathlib.Path(d).glob("*.html")]
            self.assertTrue(any("_v10.0_" in n for n in names), names)

    def test_use_sends_absolute_paths_and_skip_is_exit_2(self):
        seen = []

        def fake(port, req, **kw):
            seen.append((port, req))
            return {"failures": ["SKIP: Edge 不可用: x"], "warnings": [], "timings": {},
                    "boot_s": 0, "sheet_s": 0, "contact_sheet": ""}

        with tempfile.TemporaryDirectory() as d, mock.patch.object(S, "_client", side_effect=fake):
            code, out = run_cli(BASE + ["--out", d, "--use", "8791", "--json"])
        self.assertEqual(code, 2, out)
        self.assertEqual(seen[0][0], 8791)
        self.assertTrue(pathlib.Path(seen[0][1]["file"]).is_absolute())
        self.assertTrue(pathlib.Path(seen[0][1]["shots"]).is_absolute())


class SpecModeTest(unittest.TestCase):
    """--spec：一条命令从声明式规格出成品（P3）。浏览器部分在 BrowserSpecTest。"""

    SPEC = ["--spec", str(ROOT / "examples" / "spec" / "views.json"),
            "--payload", str(ROOT / "examples" / "spec" / "payload.json"),
            "--title", "规格测试", "--version", "1.0", "--author", "测试"]

    def test_builds_and_checks_without_browser(self):
        with tempfile.TemporaryDirectory() as d:
            code, out = run_cli(self.SPEC + ["--out", d, "--no-verify"])
            self.assertEqual(code, 0, out)
            self.assertIn("规格：5 个视图 / 10 个块", out)
            self.assertEqual(len(list(pathlib.Path(d).glob("*.html"))), 1, out)
            gen = pathlib.Path(d) / "_spec"
            self.assertTrue((gen / "views.html").is_file())
            self.assertTrue((gen / "business.js").is_file())

    def test_json_reports_spec_counts(self):
        with tempfile.TemporaryDirectory() as d:
            code, out = run_cli(self.SPEC + ["--out", d, "--no-verify", "--json"])
            self.assertEqual(code, 0, out)
            data = json.loads(out)
            self.assertEqual(data["spec"]["views"], 5)
            self.assertEqual(data["spec"]["blocks"], 10)
            self.assertTrue(data["spec"]["generated"].endswith("_spec"), data["spec"])

    def test_assembly_error_is_reported_not_traceback(self):
        with tempfile.TemporaryDirectory() as d:
            p = pathlib.Path(d) / "views.json"
            p.write_text(json.dumps({"views": [{"id": "a", "label": "A", "blocks": [{"type": "notes", "text": "x"}]}]}), "utf-8")
            pl = pathlib.Path(d) / "payload.json"
            pl.write_text("{}", "utf-8")
            code, out = run_cli(["--spec", str(p), "--payload", str(pl), "--out", d + "/o", "--no-verify"])
        self.assertEqual(code, 1, out)
        self.assertIn("组装失败：缺少标题", out)

    def test_check_scope_hint_is_shown_for_non_skeleton_templates(self):
        """自写模板撞上骨架外壳规则时，ship_report 把「check 只适用于骨架产物」说出来。"""
        tpl = (EX / "template.html").read_text("utf-8").replace('<header class="hd" hidden>', '<header class="hd">')
        with tempfile.TemporaryDirectory() as d:
            t = pathlib.Path(d) / "t.html"
            t.write_text(tpl, "utf-8")
            code, out = run_cli(["--template", str(t), "--payload", str(EX / "data" / "payload.json"),
                                 "--title", "自写模板", "--out", d + "/o", "--no-verify"])
        self.assertEqual(code, 1)
        self.assertIn("NO_HIDDEN_SHELL", out)
        self.assertIn("只适用于", out)

    def test_max_size_flags_are_passed_to_check(self):
        with tempfile.TemporaryDirectory() as d:
            code, out = run_cli(SpecModeTest.SPEC + ["--out", d, "--no-verify", "--max-file-mb", "0.0001"])
        self.assertEqual(code, 1, out)
        self.assertIn("SIZE_FILE", out)

    def test_spec_with_update_is_rejected(self):
        code, out = run_cli(self.SPEC + ["--out", "x", "--update", "some.html"])
        self.assertEqual(code, 1)
        self.assertIn("--spec", out)
        self.assertIn("--update", out)

    def test_bad_payload_json_is_a_friendly_error(self):
        with tempfile.TemporaryDirectory() as d:
            pl = pathlib.Path(d) / "payload.json"
            pl.write_bytes(b"\xef\xbb\xbf" + b"{bad")
            code, out = run_cli(["--template", str(EX / "template.html"), "--payload", str(pl), "--title", "T", "--out", d + "/o", "--no-verify"])
        self.assertEqual(code, 1, out)
        self.assertIn("组装失败", out)
        self.assertIn("payload.json", out)

    def test_broken_spec_fails_before_writing_html(self):
        with tempfile.TemporaryDirectory() as d:
            p = pathlib.Path(d) / "views.json"
            p.write_text(json.dumps({"views": [{"id": "a", "label": "A", "blocks": [
                {"type": "table", "path": "nope", "columns": [{"key": "x"}]}]}]}), "utf-8")
            pl = pathlib.Path(d) / "payload.json"
            pl.write_text("{}", "utf-8")
            code, out = run_cli(["--spec", str(p), "--payload", str(pl), "--out", d + "/o"])
            self.assertEqual(code, 1, out)
            self.assertIn("blocks[0](table)", out)
            self.assertEqual(list(pathlib.Path(d + "/o").glob("*.html")), [])


@unittest.skipUnless(HAS_PW, "playwright 未安装")
class BrowserSpecTest(unittest.TestCase):
    def test_spec_product_passes_browser_verify(self):
        """生成的产物必须过与手写产物同一套 verify（含地图/图表/表格/计算器）。"""
        with tempfile.TemporaryDirectory() as d:
            code, out = run_cli(SpecModeTest.SPEC + ["--out", d])
            self.assertEqual(code, 0, out)
            self.assertIn("验证通过", out)


class HintTest(unittest.TestCase):
    def test_each_known_failure_gets_actionable_advice(self):
        cases = {
            "[desktop] 视图初始化失败（红卡）": "PAYLOAD",
            "[desktop] 视图 overview 表格为空（tbody 0 行）": "rows",
            "[desktop] 视图 map: 地图容器 #map 里没有 leaflet": "geo",
            "[desktop] 视图 chart: 图表容器 .c 里没有 canvas": "echarts.init",
            "[mobile] 触控目标小于 44×44": "44px",
            "[desktop] 横向溢出 24px": "overflow-x",
            "SKIP: Edge 不可用: x": "playwright",
        }
        for fail, needle in cases.items():
            self.assertIn(needle, S.hint_for(fail), fail)

    def test_unknown_failure_falls_back_to_screenshot(self):
        self.assertIn("截图", S.hint_for("某种没见过的错"))


class DaemonProtocolTest(unittest.TestCase):
    """常驻服务的线协议：一行 JSON 请求 ↔ 一行 JSON 响应（不启动浏览器）。"""

    def setUp(self):
        self.srv = socket.socket()
        self.srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.srv.bind(("127.0.0.1", 0))
        self.srv.listen(1)
        self.port = self.srv.getsockname()[1]
        self.seen = []
        self.reply = {"failures": [], "timings": {"desktop": 1.2}, "boot_s": 0, "sheet_s": 0.1}

        def worker():
            conn, _ = self.srv.accept()
            with conn:
                req = json.loads(conn.makefile("r", encoding="utf-8").readline())
                self.seen.append(req)
                conn.sendall((json.dumps(self.reply, ensure_ascii=False) + "\n").encode("utf-8"))

        self.th = threading.Thread(target=worker, daemon=True)
        self.th.start()

    def tearDown(self):
        self.srv.close()

    def test_client_round_trip_and_request_shape(self):
        req = {"file": "a.html", "shots": "s", "mode": "full"}
        resp = S._client(self.port, req, timeout=5)
        self.th.join(5)
        self.assertEqual(resp, self.reply)
        self.assertEqual(self.seen[0], req)

    def test_stop_request(self):
        resp = S._client(self.port, {"stop": True}, timeout=5)
        self.th.join(5)
        self.assertTrue(resp["failures"] == [])


if __name__ == "__main__":
    unittest.main()
