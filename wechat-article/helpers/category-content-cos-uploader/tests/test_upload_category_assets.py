import importlib.util
import os
import threading
import time
import unittest
from pathlib import Path
from unittest import mock


SCRIPT_PATH = Path(__file__).resolve().parents[1] / "scripts" / "upload_category_assets.py"
SPEC = importlib.util.spec_from_file_location("upload_category_assets", SCRIPT_PATH)
assets = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(assets)


class FakeUploader:
    def __init__(self):
        self.calls = []

    def upload(self, original_url, base_url=None):
        self.calls.append({"originalUrl": original_url, "baseUrl": base_url})
        return f"https://pcweb.shanghuiyidisk.com/shy/929/spider/upload/{Path(original_url).name}"


class FakeTransferResources:
    def __init__(self, config, workers):
        self.config = config
        self.workers = workers

    def get(self):
        return object(), object()

    def close(self):
        return None


class ConcurrentFakeUploader:
    def __init__(self, cached_urls=None):
        self.cached_urls = set(cached_urls or [])
        self.successes = {}
        self.failures = {}
        self.active_by_host = {}
        self.max_active_by_host = {}
        self.max_active = 0
        self.active = 0
        self.lock = threading.Lock()
        self.remember_threads = []

    def get_cached(self, full_url):
        return "cached" if full_url in self.cached_urls else None

    def transfer(
        self,
        full_url,
        base_url=None,
        client=None,
        download_session=None,
        download_guard=None,
    ):
        host = assets.urlparse(full_url).netloc
        with download_guard:
            with self.lock:
                self.active += 1
                self.active_by_host[host] = self.active_by_host.get(host, 0) + 1
                self.max_active = max(self.max_active, self.active)
                self.max_active_by_host[host] = max(
                    self.max_active_by_host.get(host, 0),
                    self.active_by_host[host],
                )
            time.sleep(0.02)
            with self.lock:
                self.active -= 1
                self.active_by_host[host] -= 1
        return f"https://pcweb.shanghuiyidisk.com/{Path(full_url).name}"

    def remember_success(self, full_url, cos_url):
        self.remember_threads.append(threading.get_ident())
        self.successes[full_url] = cos_url

    def remember_failure(self, full_url, error):
        self.remember_threads.append(threading.get_ident())
        self.failures[full_url] = str(error)


class UploadCategoryAssetsTests(unittest.TestCase):
    def test_process_content_records_uploads_and_replaces_thumb_img(self):
        records = [
            {
                "url": "https://example.com/news/1.html",
                "thumbImg": "/upload/cover.jpg",
                "content": "<p>body</p>",
            }
        ]
        summary = {"replacedCount": 0, "skippedCount": 0, "mappings": [], "failures": []}
        uploader = FakeUploader()

        changed = assets.process_content_records(records, uploader, summary)

        self.assertTrue(changed)
        self.assertEqual(
            records[0]["thumbImg"],
            "https://pcweb.shanghuiyidisk.com/shy/929/spider/upload/cover.jpg",
        )
        self.assertEqual(uploader.calls[0]["baseUrl"], "https://example.com/news/1.html")
        self.assertEqual(summary["replacedCount"], 1)
        self.assertEqual(summary["mappings"][0]["source"], "thumbImg")

    def test_count_content_candidates_includes_thumb_img(self):
        records = [
            {
                "thumbImg": "https://example.com/cover.png",
                "content": '<img src="https://example.com/body.jpg">',
            }
        ]

        self.assertEqual(assets.count_content_candidates(records), 2)

    def test_asset_key_is_stable_and_url_scoped(self):
        first = assets.stable_asset_key("10", "https://a.example/file.jpg", "file.jpg")
        again = assets.stable_asset_key("10", "https://a.example/file.jpg", "file.jpg")
        other = assets.stable_asset_key("10", "https://b.example/file.jpg", "file.jpg")
        self.assertEqual(first, again)
        self.assertNotEqual(first, other)

    def test_cos_config_can_come_entirely_from_environment(self):
        values = {
            "COS_REGION": "ap-test",
            "COS_SECRET_ID": "id",
            "COS_SECRET_KEY": "key",
            "COS_BUCKET": "bucket",
        }
        with mock.patch.dict(os.environ, values, clear=False):
            config = assets.read_cos_config("does-not-exist.config")
        self.assertEqual(config["Region"], "ap-test")
        self.assertEqual(config["prodBucket"], "bucket")

    def test_process_outer_links_uploads_and_replaces_thumb_img(self):
        records = [
            {
                "thumbImg": "cover.jpg",
                "remoteUrl": "https://example.com/detail.html",
            }
        ]
        summary = {"replacedCount": 0, "skippedCount": 0, "mappings": [], "failures": []}
        uploader = FakeUploader()

        changed = assets.process_outer_links(records, uploader, summary, "https://example.com/news/")

        self.assertTrue(changed)
        self.assertEqual(
            records[0]["thumbImg"],
            "https://pcweb.shanghuiyidisk.com/shy/929/spider/upload/cover.jpg",
        )
        self.assertEqual(uploader.calls[0]["baseUrl"], "https://example.com/news/")
        self.assertEqual(summary["mappings"][0]["source"], "outerThumbImg")

    def test_count_outer_candidates_includes_thumb_img(self):
        records = [
            {
                "thumbImg": "https://example.com/cover.png",
                "remoteUrl": "https://example.com/report.pdf",
            }
        ]

        self.assertEqual(assets.count_outer_candidates(records), 2)

    def test_collect_asset_candidates_deduplicates_normalized_urls(self):
        records = [
            {
                "url": "https://example.com/news/1.html",
                "thumbImg": "/media/cover.jpg",
                "content": (
                    '<img src="/media/body.png">'
                    '<img data-src="https://example.com/media/body.png">'
                ),
            }
        ]

        candidates = assets.collect_asset_candidates(records, None)

        self.assertEqual(
            set(candidates),
            {
                "https://example.com/media/cover.jpg",
                "https://example.com/media/body.png",
            },
        )

    def test_preload_assets_limits_hosts_and_commits_on_main_thread(self):
        candidates = {
            **{
                f"https://a.example/{index}.jpg": None
                for index in range(4)
            },
            **{
                f"https://b.example/{index}.jpg": None
                for index in range(4)
            },
        }
        cached_url = "https://a.example/0.jpg"
        uploader = ConcurrentFakeUploader({cached_url})
        summary = {
            "cacheHitCount": 0,
            "transferredCount": 0,
            "transferFailedCount": 0,
        }
        main_thread = threading.get_ident()

        with mock.patch.object(
            assets,
            "ThreadLocalTransferResources",
            FakeTransferResources,
        ):
            assets.preload_assets(
                candidates,
                uploader,
                summary,
                config={},
                workers=4,
                per_host_workers=2,
            )

        self.assertEqual(summary["cacheHitCount"], 1)
        self.assertEqual(summary["transferredCount"], 7)
        self.assertEqual(summary["transferFailedCount"], 0)
        self.assertGreater(uploader.max_active, 1)
        self.assertLessEqual(max(uploader.max_active_by_host.values()), 2)
        self.assertTrue(
            all(thread_id == main_thread for thread_id in uploader.remember_threads)
        )


if __name__ == "__main__":
    unittest.main()
