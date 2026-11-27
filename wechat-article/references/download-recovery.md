# Source Download Recovery

Use this procedure when source image/file downloads fail with `401`, `403`, `567`, `Forbidden`, `RemoteDisconnected`, anti-hotlink content, or equivalent refusal.

1. Stop before publishing and preserve the original source URLs.
2. Identify the source-site and CDN domains from failure events.
3. Obtain an exported Patchright/Playwright storage state, cookie JSON, or raw Cookie header from the user when needed.
4. Convert a raw Cookie header into Patchright cookie objects with name, value, domain, path, expiry, security flags, and same-site value.
5. Retry only failed/partial categories with `--download-backend patchright`.
6. Send browser-like User-Agent/Accept headers and the source article URL as Referer. Include cookies for every relevant supplied domain.
7. Continue downstream only after success or explicit acceptance of unreplaced source links.

Do not repeat the same refused request with the unchanged `requests` backend. Distinguish source-download failures from COS upload/credential failures.
