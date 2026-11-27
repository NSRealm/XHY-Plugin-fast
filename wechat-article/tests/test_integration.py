import importlib.util
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]


def load(name):
    spec = importlib.util.spec_from_file_location(name, ROOT / "scripts" / (name + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


exporter = load("export_article_input")
runner = load("run_wechat_mp_article_crawl")


def record(url="https://mp.weixin.qq.com/s/example"):
    return {"url": url, "oldHtmlId": "s", "title": "测试", "content": "<p>正文</p>",
            "publishTime": "2026-11-01 09:12:34", "thumbImg": "https://example.test/cover.png"}


class IntegrationTests(unittest.TestCase):
    def test_long_urls_use_account_message_and_index_not_shared_s_id(self):
        a = record("https://mp.weixin.qq.com/s?__biz=abc&mid=1&idx=1&sn=one&scene=1")
        b = record("https://mp.weixin.qq.com/s?idx=1&mid=2&__biz=abc")
        value, _ = exporter.convert([a, b], "225", ["90071992547409931234"])
        self.assertNotEqual(value["articles"][0]["source"]["id"], value["articles"][1]["source"]["id"])
        a2 = {**a, "url": "http://mp.weixin.qq.com/s?idx=1&mid=1&__biz=abc&sn=two&scene=99#foo"}
        self.assertEqual(exporter.source_identity(a)["id"], exporter.source_identity(a2)["id"])
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            exporter.convert([a, a2], "225", ["1"])

    def test_conversion_preserves_content_time_and_long_ids_and_passes_backend_schema(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            source = directory / "input.json"
            source.write_text(json.dumps([record()]), encoding="utf-8")
            result = exporter.export(source, directory / "normalized", "225", ["90071992547409931234"],
                                     {"branchId": "90071992547409931235"})
            output = Path(result["input"])
            data = json.loads(output.read_text(encoding="utf-8"))
            self.assertEqual(data["publication"], "draft")
            self.assertEqual(data["articles"][0]["publishTime"], record()["publishTime"])
            self.assertEqual((output.parent / data["articles"][0]["htmlFile"]).read_text(encoding="utf-8"), record()["content"])
            self.assertEqual(data["identity"]["branchId"], "90071992547409931235")
            backend = ROOT.parent / "packages/domain/article/input.cjs"
            if backend.exists():
                check = subprocess.run(["node", "-e", "const fs=require('fs');require(process.argv[1]).normalize(JSON.parse(fs.readFileSync(process.argv[2])));", str(backend), str(output)], capture_output=True, text=True)
                self.assertEqual(check.returncode, 0, check.stderr)
            with self.assertRaises(FileExistsError):
                exporter.export(source, output.parent, "225", ["1"])

    def test_missing_date_and_partial_crawl_block_before_output(self):
        with self.assertRaises(ValueError):
            exporter.convert([{**record(), "publishTime": ""}], "225", ["1"])
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            source = directory / "articles.json"
            source.write_text(json.dumps([record()]), encoding="utf-8")
            source.with_name("articles.errors.json").write_text('[{"error":"deleted"}]', encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "Crawl errors"):
                exporter.export(source, directory / "out", "225", ["1"])
            self.assertFalse((directory / "out").exists())
            result = exporter.export(source, directory / "accepted", "225", ["1"], accept_partial=True)
            self.assertTrue(result["acceptedPartialCrawl"])

    def test_all_default_scripts_resolve_after_relocation_and_help_needs_no_credentials(self):
        with tempfile.TemporaryDirectory() as temporary:
            moved = Path(temporary) / "renamed-module"
            shutil.copytree(ROOT, moved, ignore=shutil.ignore_patterns("__pycache__", ".test-tmp", "outputs"))
            entry = moved / "scripts/run_wechat_mp_article_crawl.py"
            result = subprocess.run([sys.executable, "-B", str(entry), "--help"], cwd=temporary, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            spec = importlib.util.spec_from_file_location("relocated_runner", entry)
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            with patch("sys.argv", ["runner"]):
                args = module.parse_args()
            for key in ("publish_script", "article_script", "wrap_script", "cos_uploader_script",
                        "video_processor_script", "category_matcher_script", "article_pusher_script"):
                script = Path(getattr(args, key))
                self.assertTrue(script.is_relative_to(moved))
                result = subprocess.run([sys.executable, "-B", str(script), "--help"], cwd=temporary, capture_output=True, text=True)
                self.assertEqual(result.returncode, 0, result.stderr)

    def test_video_token_is_redacted_and_never_taken_from_environment(self):
        self.assertNotIn("secret-value", runner.printable_command(["python", "script", "--mp-token", "secret-value"]))
        video = load("process_wechat_videos")
        with patch.dict("os.environ", {"WECHAT_MP_TOKEN": "stale"}), patch("sys.argv", ["video", "--content-json", "input", "--shid", "1", "--summary-json", "out"]):
            self.assertEqual(video.parse_args().mp_token, "")


if __name__ == "__main__":
    unittest.main()
