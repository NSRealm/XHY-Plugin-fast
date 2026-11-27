import contextlib
import importlib.util
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock


SCRIPT_PATH = (
    Path(__file__).resolve().parents[1]
    / "scripts"
    / "run_wechat_mp_article_crawl.py"
)
SPEC = importlib.util.spec_from_file_location(
    "run_wechat_mp_article_crawl",
    SCRIPT_PATH,
)
runner = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(runner)


class WechatRunnerTests(unittest.TestCase):
    def test_controlled_concurrency_defaults_are_forwarded(self):
        with mock.patch(
            "sys.argv",
            ["runner", "--token", "token", "--cookie", "cookie"],
        ):
            args = runner.parse_args()
        project_dir = Path.cwd()

        publish_command = runner.build_publish_command(args, project_dir, None)
        article_command = runner.build_article_command(
            args,
            project_dir,
            None,
            project_dir / "links.txt",
            False,
        )
        cos_command = runner.build_cos_command(
            args,
            project_dir,
            project_dir / "articles.json",
            "958",
            project_dir / "summary.json",
        )

        self.assertEqual(
            publish_command[publish_command.index("--workers") + 1],
            "2",
        )
        self.assertEqual(
            publish_command[publish_command.index("--jitter") + 1],
            "0.4",
        )
        self.assertEqual(
            publish_command[publish_command.index("--max-links") + 1],
            "0",
        )
        self.assertEqual(
            article_command[article_command.index("--workers") + 1],
            "2",
        )
        self.assertEqual(
            article_command[article_command.index("--checkpoint-every") + 1],
            "25",
        )
        self.assertEqual(
            cos_command[cos_command.index("--workers") + 1],
            "8",
        )
        self.assertEqual(
            cos_command[cos_command.index("--per-host-workers") + 1],
            "4",
        )

    def test_risk_stop_does_not_continue_to_cos(self):
        with tempfile.TemporaryDirectory(dir=Path.cwd()) as temp_dir:
            project_dir = Path(temp_dir)
            (project_dir / "links.txt").write_text(
                "https://example.com/article/1\n",
                encoding="utf-8",
            )
            with mock.patch(
                "sys.argv",
                [
                    "runner",
                    "--use-existing-links",
                    "--token",
                    "token",
                    "--cookie",
                    "cookie",
                    "--project-dir",
                    str(project_dir),
                    "--links-output",
                    "links.txt",
                    "--articles-output",
                    "articles.json",
                    "--upload-cos",
                    "--shid",
                    "958",
                ],
            ):
                args = runner.parse_args()

            with (
                mock.patch.object(runner, "parse_args", return_value=args),
                mock.patch.object(runner, "run_command", return_value=3) as run,
            ):
                return_code = runner.main()

        self.assertEqual(return_code, 3)
        self.assertEqual(run.call_count, 1)

    def test_fresh_run_uses_timestamped_run_directory(self):
        with tempfile.TemporaryDirectory(dir=Path.cwd()) as temp_dir:
            project_dir = Path(temp_dir)
            with mock.patch(
                "sys.argv",
                [
                    "runner",
                    "--token",
                    "token",
                    "--cookie",
                    "cookie",
                    "--project-dir",
                    str(project_dir),
                ],
            ):
                args = runner.parse_args()

            with (
                mock.patch.object(runner, "parse_args", return_value=args),
                mock.patch.object(
                    runner,
                    "timestamp_run_dir_name",
                    return_value="wechat_mp_20260731_103000",
                ),
                mock.patch.object(runner, "run_command", return_value=0) as run,
            ):
                return_code = runner.main()

        self.assertEqual(return_code, 0)
        publish_command = run.call_args_list[0].args[0]
        article_command = run.call_args_list[1].args[0]
        expected_dir = project_dir / "outputs" / "wechat_mp_20260731_103000"
        self.assertEqual(
            Path(publish_command[publish_command.index("--output") + 1]),
            expected_dir / "wechat_publish_records.txt",
        )
        self.assertEqual(
            Path(article_command[article_command.index("--output") + 1]),
            expected_dir / "wechat_articles.json",
        )

    def test_video_cover_partial_counts_are_reported_and_block_push(self):
        with tempfile.TemporaryDirectory(dir=Path.cwd()) as temp_dir:
            project_dir = Path(temp_dir)
            (project_dir / "articles.json").write_text("[]", encoding="utf-8")
            with mock.patch(
                "sys.argv",
                [
                    "runner",
                    "--use-existing-articles",
                    "--project-dir",
                    str(project_dir),
                    "--articles-output",
                    "articles.json",
                    "--upload-cos",
                    "--shid",
                    "958",
                    "--push-articles",
                    "--app-key",
                    "unused",
                    "--target-category",
                    "unused",
                ],
            ):
                args = runner.parse_args()

            def run_stage(command, _cwd):
                summary_path = Path(command[command.index("--summary-json") + 1])
                summary_path.parent.mkdir(parents=True, exist_ok=True)
                if "process_wechat_videos.py" in command[1]:
                    summary = {
                        "status": "partial",
                        "videoCount": 2,
                        "uploadedCount": 1,
                        "replacedCount": 1,
                        "coverCount": 2,
                        "coverUploadedCount": 1,
                        "coverCacheHitCount": 0,
                        "coverReplacedCount": 1,
                        "coverFailedCount": 1,
                        "failedCount": 1,
                    }
                    summary_path.write_text(json.dumps(summary), encoding="utf-8")
                    return 2
                summary_path.write_text(
                    json.dumps({"status": "success", "failedCount": 0}),
                    encoding="utf-8",
                )
                return 0

            output = io.StringIO()
            with (
                mock.patch.object(runner, "parse_args", return_value=args),
                mock.patch.object(runner, "run_command", side_effect=run_stage) as run,
                contextlib.redirect_stdout(output),
            ):
                return_code = runner.main()

        self.assertEqual(return_code, 2)
        self.assertEqual(run.call_count, 2)
        rendered = output.getvalue()
        self.assertIn("  cover_candidates: 2", rendered)
        self.assertIn("  cover_uploaded: 1", rendered)
        self.assertIn("  cover_cache_hits: 0", rendered)
        self.assertIn("  cover_replaced: 1", rendered)
        self.assertIn("  cover_failed: 1", rendered)


if __name__ == "__main__":
    unittest.main()
