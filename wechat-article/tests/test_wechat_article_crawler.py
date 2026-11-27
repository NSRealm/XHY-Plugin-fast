import importlib.util
import json
import tempfile
import threading
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock


SCRIPT_PATH = Path(__file__).resolve().parents[1] / "scripts" / "wechat_article_crawler.py"
SPEC = importlib.util.spec_from_file_location("wechat_article_crawler", SCRIPT_PATH)
crawler = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(crawler)


class FakeResponse:
    def __init__(self, status_code, content=b""):
        self.status_code = status_code
        self.content = content
        self.encoding = "utf-8"

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_value, traceback):
        return False

    def raise_for_status(self):
        return None


class FakeSession:
    def __init__(self, response):
        self.response = response

    def get(self, *args, **kwargs):
        return self.response


class ConcurrentSession:
    def __init__(self, tracker):
        self.tracker = tracker

    def mount(self, *args, **kwargs):
        return None

    def close(self):
        return None

    def get(self, url, *args, **kwargs):
        with self.tracker["lock"]:
            self.tracker["active"] += 1
            self.tracker["maxActive"] = max(
                self.tracker["maxActive"],
                self.tracker["active"],
            )
        time.sleep(0.03)
        with self.tracker["lock"]:
            self.tracker["active"] -= 1
        slug = url.rsplit("/", 1)[-1]
        source = (
            f'<meta property="og:title" content="{slug}">'
            f'<div id="js_content"><p>{slug}</p></div>'
        )
        return FakeResponse(200, source.encode("utf-8"))


class WechatArticleCrawlerTests(unittest.TestCase):
    def test_checkpoint_round_trip_preserves_retry_output_order(self):
        first_url = "https://mp.weixin.qq.com/s/first"
        retry_url = "https://mp.weixin.qq.com/s/retry"
        first = {"url": first_url, "title": "first"}
        retry = {"url": retry_url, "title": "retry"}

        with tempfile.TemporaryDirectory(dir=Path.cwd()) as temp_dir:
            checkpoint_path = Path(temp_dir) / "articles.checkpoint.jsonl"
            crawler.append_checkpoint(checkpoint_path, 1, retry)
            loaded = crawler.load_checkpoint(checkpoint_path)

        record_by_url = {first_url: first, retry_url: loaded[0]}
        ordered = crawler.build_ordered_records(
            [retry_url],
            record_by_url,
            [first],
        )

        self.assertEqual([item["url"] for item in ordered], [first_url, retry_url])

    def test_risk_response_stops_cleanly_and_releases_gate(self):
        gate = crawler.ControlledRequestGate(
            workers=3,
            base_interval=0,
            jitter=0,
            risk_pause=0,
            risk_stop_after=1,
            recovery_successes=2,
        )
        session = FakeSession(FakeResponse(429))

        with self.assertRaises(crawler.CrawlStopped):
            crawler.fetch_html(
                "https://mp.weixin.qq.com/s/risk",
                "",
                timeout=1,
                retries=1,
                session=session,
                request_gate=gate,
            )

        self.assertEqual(gate.active, 0)
        self.assertEqual(gate.current_limit, 1)

    def test_gate_restores_concurrency_after_successful_recovery(self):
        gate = crawler.ControlledRequestGate(
            workers=3,
            base_interval=0,
            jitter=0,
            risk_pause=0,
            risk_stop_after=3,
            recovery_successes=2,
        )

        gate.report_risk("verification")
        gate.report_success()
        self.assertEqual(gate.current_limit, 1)
        gate.report_success()

        self.assertEqual(gate.current_limit, 3)
        self.assertEqual(gate.risk_incidents, 0)

    def test_gate_coalesces_inflight_risk_responses_during_pause(self):
        gate = crawler.ControlledRequestGate(
            workers=3,
            base_interval=0,
            jitter=0,
            risk_pause=60,
            risk_stop_after=2,
            recovery_successes=2,
        )

        self.assertEqual(gate.report_risk("first"), "")
        self.assertEqual(gate.report_risk("same burst"), "")
        self.assertEqual(gate.risk_incidents, 1)

        gate.pause_until = time.monotonic() - 1
        stop_reason = gate.report_risk("second incident")

        self.assertIn("已停止本轮", stop_reason)
        self.assertEqual(gate.risk_incidents, 2)

    def test_main_crawls_concurrently_and_writes_source_order(self):
        tracker = {
            "lock": threading.Lock(),
            "active": 0,
            "maxActive": 0,
        }
        urls = [f"https://example.com/article/{index}" for index in range(6)]

        with tempfile.TemporaryDirectory(dir=Path.cwd()) as temp_dir:
            temp_path = Path(temp_dir)
            input_path = temp_path / "links.txt"
            output_path = temp_path / "articles.json"
            input_path.write_text("\n".join(urls) + "\n", encoding="utf-8")
            args = SimpleNamespace(
                input=str(input_path),
                output=str(output_path),
                cookie="",
                cookie_file=None,
                timeout=1.0,
                retries=1,
                sleep=0.0,
                jitter=0.0,
                workers=3,
                checkpoint_every=2,
                checkpoint_jsonl=None,
                risk_pause=0.0,
                risk_stop_after=2,
                risk_recovery_successes=2,
                overwrite=False,
            )

            with (
                mock.patch.object(crawler, "parse_args", return_value=args),
                mock.patch.object(
                    crawler.requests,
                    "Session",
                    side_effect=lambda: ConcurrentSession(tracker),
                ),
            ):
                return_code = crawler.main()

            records = json.loads(output_path.read_text(encoding="utf-8"))
            checkpoint_path = crawler.default_checkpoint_path(output_path)

        self.assertEqual(return_code, 0)
        self.assertGreater(tracker["maxActive"], 1)
        self.assertEqual([record["url"] for record in records], urls)
        self.assertFalse(checkpoint_path.exists())


if __name__ == "__main__":
    unittest.main()
