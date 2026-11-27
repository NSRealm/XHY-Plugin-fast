import contextlib
import hashlib
import importlib.util
import io
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock
from urllib.parse import quote

from bs4 import BeautifulSoup


SCRIPT_PATH = (
    Path(__file__).resolve().parents[1]
    / "scripts"
    / "process_wechat_videos.py"
)
SPEC = importlib.util.spec_from_file_location("process_wechat_videos", SCRIPT_PATH)
processor = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(processor)

COS_VIDEO = f"{processor.COS_PREFIX}shy/958/spider/video/video.mp4"
COS_COVER = f"{processor.COS_PREFIX}shy/958/spider/video-cover/cover.jpg"
SOURCE_COVER = "http://mmbiz.qpic.cn/mmbiz_jpg/example/0?wx_fmt=jpeg&from=appmsg"


class FakeResponse:
    def __init__(self, content=b"data", content_type="image/jpeg"):
        self.content = content
        self.headers = {"content-type": content_type}

    def raise_for_status(self):
        return None


class RecordingCosClient:
    def __init__(self):
        self.calls = []

    def put_object(self, **kwargs):
        self.calls.append(kwargs)


def make_iframe(vid="wxv_1", cover=SOURCE_COVER):
    cover_attr = f' data-cover="{quote(cover, safe="")}"' if cover else ""
    return (
        f'<iframe{cover_attr} data-mpvid="{vid}" data-ratio="1.7777777777777777" '
        f'data-src="https://mp.weixin.qq.com/mp/readtemplate?t=pages/video_player_tmpl&amp;action=mpvideo&amp;vid={vid}"></iframe>'
    )


class ProcessWechatVideosTests(unittest.TestCase):
    def run_main(self, records, *, cover_side_effect=COS_COVER, allow_partial=False):
        temp = tempfile.TemporaryDirectory(dir=Path.cwd())
        self.addCleanup(temp.cleanup)
        temp_dir = Path(temp.name)
        content_path = temp_dir / "articles.json"
        summary_path = temp_dir / "summary.json"
        content_path.write_text(json.dumps(records, ensure_ascii=False), encoding="utf-8")
        args = SimpleNamespace(
            content_json=str(content_path),
            shid="958",
            summary_json=str(summary_path),
            cos_config="unused.config",
            cookie="cookie",
            cookie_file=None,
            mp_token="token",
            timeout=9,
            retries=1,
            dry_run=False,
            allow_partial_exit_zero=allow_partial,
        )

        def direct_url(vid, *_args, **_kwargs):
            return f"https://video.example/{vid}.mp4"

        def uploaded_video(*_args, **_kwargs):
            return COS_VIDEO

        with (
            mock.patch.object(processor, "parse_args", return_value=args),
            mock.patch.object(processor, "read_cos_config", return_value={"prodBucket": "bucket"}),
            mock.patch.object(processor, "build_client", return_value=object()),
            mock.patch.object(processor, "resolve_video_url_with_api", side_effect=direct_url) as resolve_video,
            mock.patch.object(processor, "upload_video", side_effect=uploaded_video) as upload_video,
            mock.patch.object(processor, "upload_cover") as upload_cover,
        ):
            if isinstance(cover_side_effect, BaseException):
                upload_cover.side_effect = cover_side_effect
            elif callable(cover_side_effect):
                upload_cover.side_effect = cover_side_effect
            else:
                upload_cover.return_value = cover_side_effect
            with contextlib.redirect_stdout(io.StringIO()):
                return_code = processor.main()

        rewritten = json.loads(content_path.read_text(encoding="utf-8"))
        summary = json.loads(summary_path.read_text(encoding="utf-8"))
        events = [
            json.loads(line)
            for line in summary_path.with_suffix(".events.jsonl").read_text(encoding="utf-8").splitlines()
            if line.strip()
        ]
        return return_code, rewritten, summary, events, resolve_video, upload_video, upload_cover

    def test_iframe_candidates_decodes_percent_encoded_cover(self):
        candidates = processor.iframe_candidates(make_iframe())

        self.assertEqual(len(candidates), 1)
        self.assertEqual(candidates[0]["cover"], SOURCE_COVER)

    def test_upload_cover_uses_image_content_type_and_stable_cos_key(self):
        client = RecordingCosClient()
        response = FakeResponse(content=b"jpeg", content_type="image/jpeg")
        with mock.patch.object(processor.requests, "get", return_value=response) as requests_get:
            result = processor.upload_cover(
                client,
                "bucket",
                "958",
                SOURCE_COVER,
                "https://mp.weixin.qq.com/article",
                "cookie",
                9,
                1,
            )

        requests_get.assert_called_once_with(
            SOURCE_COVER,
            headers=processor.request_headers("https://mp.weixin.qq.com/article", "cookie"),
            timeout=9,
        )
        filename = hashlib.sha256(SOURCE_COVER.encode("utf-8")).hexdigest()[:24] + ".jpg"
        expected_key = f"shy/958/spider/video-cover/{filename}"
        self.assertEqual(
            client.calls,
            [
                {
                    "Bucket": "bucket",
                    "Body": b"jpeg",
                    "Key": expected_key,
                    "StorageClass": "STANDARD",
                }
            ],
        )
        self.assertEqual(result, processor.COS_PREFIX + expected_key)

    def test_main_uploads_cover_and_rewrites_poster(self):
        records = [{"title": "article", "url": "https://mp.weixin.qq.com/a", "content": make_iframe()}]

        rc, rewritten, summary, _events, _resolve, upload_video, upload_cover = self.run_main(records)

        soup = BeautifulSoup(rewritten[0]["content"], "html.parser")
        video = soup.find("video")
        self.assertEqual(rc, 0)
        self.assertIsNone(soup.find("iframe"))
        self.assertEqual(video.get("src"), COS_VIDEO)
        self.assertEqual(video.get("poster"), COS_COVER)
        self.assertNotIn("mmbiz.qpic.cn", rewritten[0]["content"])
        self.assertEqual(upload_video.call_count, 1)
        self.assertEqual(upload_cover.call_count, 1)
        self.assertEqual(summary["videoCount"], 1)
        self.assertEqual(summary["uploadedCount"], 1)
        self.assertEqual(summary["replacedCount"], 1)
        self.assertEqual(summary["coverCount"], 1)
        self.assertEqual(summary["coverUploadedCount"], 1)
        self.assertEqual(summary["coverCacheHitCount"], 0)
        self.assertEqual(summary["coverReplacedCount"], 1)
        self.assertEqual(summary["coverFailedCount"], 0)
        self.assertEqual(summary["failedCount"], 0)

    def test_duplicate_cover_uploads_once_and_rewrites_twice(self):
        records = [
            {
                "url": "https://mp.weixin.qq.com/a",
                "content": make_iframe("wxv_1") + make_iframe("wxv_2"),
            }
        ]

        rc, rewritten, summary, _events, _resolve, upload_video, upload_cover = self.run_main(records)

        posters = [video.get("poster") for video in BeautifulSoup(rewritten[0]["content"], "html.parser").find_all("video")]
        self.assertEqual(rc, 0)
        self.assertEqual(upload_video.call_count, 2)
        self.assertEqual(upload_cover.call_count, 1)
        self.assertEqual(posters, [COS_COVER, COS_COVER])
        self.assertEqual(summary["coverCount"], 2)
        self.assertEqual(summary["coverUploadedCount"], 1)
        self.assertEqual(summary["coverCacheHitCount"], 1)
        self.assertEqual(summary["coverReplacedCount"], 2)
        self.assertEqual(summary["coverFailedCount"], 0)

    def test_cover_failure_leaves_iframe_unchanged_and_fails(self):
        original = make_iframe()
        records = [{"url": "https://mp.weixin.qq.com/a", "content": original}]

        rc, rewritten, summary, events, _resolve, upload_video, upload_cover = self.run_main(
            records,
            cover_side_effect=RuntimeError("boom"),
        )

        self.assertEqual(rc, 1)
        self.assertEqual(rewritten[0]["content"], original)
        self.assertEqual(upload_cover.call_count, 1)
        self.assertEqual(upload_video.call_count, 0)
        self.assertEqual(summary["status"], "failed")
        self.assertEqual(summary["replacedCount"], 0)
        self.assertEqual(summary["coverFailedCount"], 1)
        self.assertEqual(summary["failedCount"], 1)
        failure = next(item for item in events if item.get("error"))
        self.assertEqual(failure["stage"], "cover-upload")
        self.assertEqual(failure["coverUrl"], SOURCE_COVER)
        self.assertNotIn("cookie", json.dumps(failure))

    def test_duplicate_failed_cover_is_attempted_once(self):
        first = make_iframe("wxv_1")
        second = make_iframe("wxv_2")
        records = [{"url": "https://mp.weixin.qq.com/a", "content": first + second}]

        rc, rewritten, summary, _events, _resolve, upload_video, upload_cover = self.run_main(
            records,
            cover_side_effect=RuntimeError("boom"),
        )

        self.assertEqual(rc, 1)
        self.assertEqual(rewritten[0]["content"], first + second)
        self.assertEqual(upload_cover.call_count, 1)
        self.assertEqual(upload_video.call_count, 0)
        self.assertEqual(summary["coverCount"], 2)
        self.assertEqual(summary["coverFailedCount"], 2)
        self.assertEqual(summary["failedCount"], 2)

    def test_missing_cover_rewrites_video_without_poster(self):
        records = [
            {
                "url": "https://mp.weixin.qq.com/a",
                "content": make_iframe("wxv_no_cover", cover=""),
            }
        ]

        rc, rewritten, summary, _events, _resolve, upload_video, upload_cover = self.run_main(records)

        video = BeautifulSoup(rewritten[0]["content"], "html.parser").find("video")
        self.assertEqual(rc, 0)
        self.assertEqual(video.get("src"), COS_VIDEO)
        self.assertIsNone(video.get("poster"))
        self.assertEqual(upload_video.call_count, 1)
        self.assertEqual(upload_cover.call_count, 0)
        self.assertEqual(summary["coverCount"], 0)
        self.assertEqual(summary["coverFailedCount"], 0)

    def test_existing_video_poster_is_backfilled_without_reuploading_video(self):
        content = (
            '<section data-wechat-video-replaced="true">'
            f'<video controls poster="{SOURCE_COVER}" src="{COS_VIDEO}"></video>'
            "</section>"
        )
        records = [{"url": "https://mp.weixin.qq.com/a", "content": content}]

        rc, rewritten, summary, _events, resolve_video, upload_video, upload_cover = self.run_main(records)

        video = BeautifulSoup(rewritten[0]["content"], "html.parser").find("video")
        self.assertEqual(rc, 0)
        self.assertEqual(video.get("src"), COS_VIDEO)
        self.assertEqual(video.get("poster"), COS_COVER)
        self.assertEqual(resolve_video.call_count, 0)
        self.assertEqual(upload_video.call_count, 0)
        self.assertEqual(upload_cover.call_count, 1)
        self.assertEqual(summary["videoCount"], 0)
        self.assertEqual(summary["coverCount"], 1)
        self.assertEqual(summary["coverUploadedCount"], 1)
        self.assertEqual(summary["coverReplacedCount"], 1)

    def test_existing_cos_poster_is_idempotent(self):
        content = f'<video poster="{COS_COVER}" src="{COS_VIDEO}"></video>'

        rc, rewritten, summary, _events, resolve_video, upload_video, upload_cover = self.run_main(
            [{"url": "https://mp.weixin.qq.com/a", "content": content}]
        )

        self.assertEqual(rc, 0)
        self.assertEqual(rewritten[0]["content"], content)
        self.assertEqual(resolve_video.call_count, 0)
        self.assertEqual(upload_video.call_count, 0)
        self.assertEqual(upload_cover.call_count, 0)
        self.assertEqual(summary["coverCount"], 1)
        self.assertEqual(summary["coverCacheHitCount"], 1)
        self.assertEqual(summary["coverReplacedCount"], 0)


if __name__ == "__main__":
    unittest.main()
