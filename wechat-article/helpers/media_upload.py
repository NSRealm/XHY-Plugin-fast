import os
from pathlib import Path
from urllib.parse import quote

import requests


def plugin_enabled():
    return bool(os.getenv("XHY_MEDIA_PORT") and os.getenv("XHY_MEDIA_TOKEN"))


def plugin_upload(filename, body):
    port = int(os.environ["XHY_MEDIA_PORT"])
    with requests.Session() as session:
        session.trust_env = False
        response = session.post(
            f"http://127.0.0.1:{port}/{quote(Path(filename).name)}",
            data=body, headers={"Authorization": os.environ["XHY_MEDIA_TOKEN"]},
            timeout=90, allow_redirects=False,
        )
        response.raise_for_status()
        if not response.text.startswith("https://file.xiehuiyi.com/"):
            raise ValueError("C12: missing COS URL")
        return response.text
