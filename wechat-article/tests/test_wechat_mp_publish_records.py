import importlib.util
import json
import tempfile
import threading
import time
import unittest
import urllib.parse
from pathlib import Path
from unittest import mock


SCRIPT_PATH = Path(__file__).resolve().parents[1] / "scripts" / "wechat_mp_publish_records.py"
SPEC = importlib.util.spec_from_file_location(
    "wechat_mp_publish_records",
    SCRIPT_PATH,
)
publish = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(publish)


def page_payload(begin, total=15, has_items=True):
    publish_page = {
        "publish_list": (
            [
                {
                    "publish_info": {
                        "sent_info": {
                            "publish_time": 1_700_000_000 + begin,
                            "msgid": f"msg-{begin}",
                        },
                        "appmsgex": [
                            {
                                "aid": f"aid-{begin}",
                                "title": f"title-{begin}",
                                "link": f"https://mp.weixin.qq.com/s/{begin}",
                            }
                        ],
                    }
                }
            ]
            if has_items
            else []
        ),
    }
    if total is not None:
        publish_page["total_count"] = total
    return {
        "base_resp": {"ret": 0},
        "publish_page": publish_page,
    }


class FrequencyControlTests(unittest.TestCase):
    def test_frequency_control_response_is_risk_control(self):
        for message in ('freq control', 'unknown error'):
            with self.subTest(message=message):
                with self.assertRaises(publish.PublishRiskControlError):
                    publish.check_response({'base_resp': {'ret': 200013, 'err_msg': message}})


class FakeResponse:
    def __init__(self, status_code, payload=None):
        self.status_code = status_code
        self.encoding = "utf-8"
        self.content = (
            json.dumps(payload, ensure_ascii=False).encode("utf-8")
            if payload is not None
            else b""
        )

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_value, traceback):
        return False

    def raise_for_status(self):
        return None


class FakeSession:
    def __init__(self, tracker, status_code=200):
        self.tracker = tracker
        self.status_code = status_code

    def mount(self, *args, **kwargs):
        return None

    def close(self):
        return None

    def get(self, url, *args, **kwargs):
        begin = int(
            urllib.parse.parse_qs(
                urllib.parse.urlsplit(url).query
            )["begin"][0]
        )
        with self.tracker["lock"]:
            self.tracker["events"].append(("start", begin))
            self.tracker["active"] += 1
            self.tracker["maxActive"] = max(
                self.tracker["maxActive"],
                self.tracker["active"],
            )
        delays = {0: 0.01, 5: 0.05, 10: 0.01}
        time.sleep(delays.get(begin, 0.01))
        with self.tracker["lock"]:
            self.tracker["active"] -= 1
            self.tracker["events"].append(("end", begin))
        return FakeResponse(
            self.status_code,
            page_payload(begin) if self.status_code == 200 else None,
        )


class WechatPublishRecordsTests(unittest.TestCase):
    def build_args(self, output_path, *extra):
        argv = [
            "publish",
            "--token",
            "token",
            "--cookie",
            "cookie",
            "--output",
            str(output_path),
            "--sleep",
            "0",
            "--jitter",
            "0",
            "--workers",
            "2",
            "--retries",
            "1",
            *extra,
        ]
        with mock.patch("sys.argv", argv):
            return publish.parse_args()

    def test_first_page_validates_then_remaining_pages_prefetch_in_order(self):
        tracker = {
            "lock": threading.Lock(),
            "events": [],
            "active": 0,
            "maxActive": 0,
        }
        with tempfile.TemporaryDirectory(dir=Path.cwd()) as temp_dir:
            output_path = Path(temp_dir) / "links.txt"
            args = self.build_args(output_path)
            with (
                mock.patch.object(publish, "parse_args", return_value=args),
                mock.patch.object(
                    publish.requests,
                    "Session",
                    side_effect=lambda: FakeSession(tracker),
                ),
            ):
                return_code = publish.main()
            links = output_path.read_text(encoding="utf-8").splitlines()

        self.assertEqual(return_code, 0)
        self.assertEqual(
            links,
            [
                "https://mp.weixin.qq.com/s/0",
                "https://mp.weixin.qq.com/s/5",
                "https://mp.weixin.qq.com/s/10",
            ],
        )
        self.assertGreater(tracker["maxActive"], 1)
        self.assertLess(
            tracker["events"].index(("end", 0)),
            tracker["events"].index(("start", 5)),
        )

    def test_http_429_stops_without_starting_followup_pages(self):
        tracker = {
            "lock": threading.Lock(),
            "events": [],
            "active": 0,
            "maxActive": 0,
        }
        with tempfile.TemporaryDirectory(dir=Path.cwd()) as temp_dir:
            output_path = Path(temp_dir) / "links.txt"
            args = self.build_args(
                output_path,
                "--risk-pause",
                "0",
                "--risk-stop-after",
                "1",
            )
            with (
                mock.patch.object(publish, "parse_args", return_value=args),
                mock.patch.object(
                    publish.requests,
                    "Session",
                    side_effect=lambda: FakeSession(tracker, status_code=429),
                ),
            ):
                return_code = publish.main()
            output_exists = output_path.exists()

        self.assertEqual(return_code, 3)
        self.assertFalse(output_exists)
        self.assertEqual(tracker["events"], [("start", 0), ("end", 0)])

    def test_missing_total_count_falls_back_to_sequential_pagination(self):
        calls = []

        def fake_request(args, cookie, begin, session=None, request_gate=None):
            calls.append(begin)
            return page_payload(
                begin,
                total=None,
                has_items=begin < 10,
            )

        with tempfile.TemporaryDirectory(dir=Path.cwd()) as temp_dir:
            output_path = Path(temp_dir) / "links.txt"
            args = self.build_args(output_path)
            with (
                mock.patch.object(publish, "parse_args", return_value=args),
                mock.patch.object(
                    publish,
                    "request_json",
                    side_effect=fake_request,
                ),
                mock.patch.object(publish, "crawl_known_pages") as known_pages,
            ):
                return_code = publish.main()
            links = output_path.read_text(encoding="utf-8").splitlines()

        self.assertEqual(return_code, 0)
        self.assertEqual(calls, [0, 5, 10])
        self.assertEqual(
            links,
            [
                "https://mp.weixin.qq.com/s/0",
                "https://mp.weixin.qq.com/s/5",
            ],
        )
        known_pages.assert_not_called()

    def test_max_links_stops_ordered_processing_early(self):
        tracker = {
            "lock": threading.Lock(),
            "events": [],
            "active": 0,
            "maxActive": 0,
        }
        with tempfile.TemporaryDirectory(dir=Path.cwd()) as temp_dir:
            output_path = Path(temp_dir) / "links.txt"
            args = self.build_args(output_path, "--max-links", "2")
            with (
                mock.patch.object(publish, "parse_args", return_value=args),
                mock.patch.object(
                    publish.requests,
                    "Session",
                    side_effect=lambda: FakeSession(tracker),
                ),
            ):
                return_code = publish.main()
            links = output_path.read_text(encoding="utf-8").splitlines()

        self.assertEqual(return_code, 0)
        self.assertEqual(
            links,
            [
                "https://mp.weixin.qq.com/s/0",
                "https://mp.weixin.qq.com/s/5",
            ],
        )


if __name__ == "__main__":
    unittest.main()
