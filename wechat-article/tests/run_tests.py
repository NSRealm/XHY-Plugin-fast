"""Run all imported and integration regressions without production requests."""
import os
from pathlib import Path
import subprocess
import sys

root = Path(__file__).resolve().parents[1]
env = {**os.environ, "PYTHONDONTWRITEBYTECODE": "1", "PYTHONIOENCODING": "utf-8"}
failed = False
for directory in [root, *(root / "helpers" / name for name in
                         ("category-content-cos-uploader", "category-article-pusher", "get-category"))]:
    print("Testing " + directory.name, flush=True)
    result = subprocess.run([sys.executable, "-B", "-m", "unittest", "discover", "-s", "tests", "-p", "test_*.py"],
                            cwd=directory, env=env, check=False)
    failed = failed or result.returncode != 0
raise SystemExit(1 if failed else 0)
