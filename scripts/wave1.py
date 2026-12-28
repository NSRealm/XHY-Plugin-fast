import hashlib
import json
import zipfile
from collections import Counter, defaultdict
from io import BytesIO
from pathlib import Path


RELEASE = "wave1-isolated-acceptance-20261226"
INDEX = "18e04ed9e3ee4c0ec95ab0a731bf2cbcf0afa5f52c3475680d130bd141e72718"
PORTABLE = "088ef83a53e71ef0ac8edfd3cf18e23804aa8623481002d1678297f9a6a525c5"


def digest(data):
    return hashlib.sha256(data).hexdigest()


def projections(folder):
    # C6, C13: import only the published summaries and portable cards, never audit archives.
    index = (folder / "strong708/narratives/signed708-narrative-index.json").read_bytes().replace(b"\r\n", b"\n")
    portable = (folder / "static125/wave1-static125-portable.zip").read_bytes()
    if digest(index) != INDEX or digest(portable) != PORTABLE:
        raise ValueError("C13: Wave 1 验收资料与已核对的版本不一致")
    for row in json.loads(index)["rows"]:
        pin = row["effectiveContractPinnedSHA256"] or row["frozenContractSHA256"]
        yield row, dict(scope=row["scope"], summary=row["summary"]), (row["frozenContractSHA256"], pin)
    with zipfile.ZipFile(BytesIO(portable)) as archive:
        for line in archive.read("source-qualified-125.jsonl").splitlines():
            row = json.loads(line)
            card = row["answerCard"]
            yield card, dict(scope=card["coverage"], answerCard=card, retrievalText=row["retrievalText"]), ()


def apply_wave1(catalog, source, key):
    discovery = catalog["discovery"]
    patch = source / "artifacts/review-fix-20261214/v2-backend"
    if discovery["source"]["backendSnapshot"] != json.loads((patch / "PACKAGE.json").read_bytes())["snapshot"]:
        raise ValueError("C13: 目录后端版本与审查包不一致")
    targets = defaultdict(list)
    for entry in catalog["entries"]:
        ev = discovery["operations"].get(entry["id"], {})
        for item in [ev, *ev.get("variants", [])]:
            item.pop("wave1", None)
            if item.get("route"):
                targets[item["handler"].split("/")[0], item["route"]].append((entry, item))

    seen, unlinked = set(), []
    counts, linked = Counter(), Counter()
    for row, projection, pins in projections(source / "artifacts" / RELEASE):
        identity = service, route = row["service"], row["routeId"]
        if identity in seen:
            raise ValueError(f"C13: Wave 1 重复路由 {identity}")
        seen.add(identity)
        lane = projection["scope"]
        counts[lane] += 1
        rel = Path("backend/out/contracts") / service / "routes" / (route + ".json")
        file = patch / rel
        if not file.exists():
            file = source / "narratives/v2.0.0-rc.1" / rel
        raw = file.read_bytes().replace(b"\r\n", b"\n")
        contract = json.loads(raw)
        if (contract["service"]["module"], contract["routeId"]) != identity or (pins and digest(raw) not in pins):
            raise ValueError(f"C13: Wave 1 契约不匹配 {identity}")
        if identity not in targets:
            unlinked.append(dict(service=service, route=route, **projection))
            continue
        linked[lane] += 1
        # C4, C13: never infer an operation by title or transfer evidence between path variants.
        api = contract["route"]
        path = api["resolvedPath"] or api["pathTemplate"]
        for entry, item in targets[identity]:
            request = item.get("path") or entry["path"]
            if entry["service"] == "admin" and not request.startswith("/admin/"):
                request = "/admin" + request
            if entry["service"] == "external" and entry.get("authOnly"):
                request = entry.get("frontendRequest", {}).get("path") or request
            method = entry["method"]
            if (not item.get("sourceChecked") or item["handler"].split("#")[0] != contract["handler"]["file"]
                    or method not in api["methods"] or key(method, path) != key(method, request)):
                raise ValueError(f"C4: Wave 1 操作归属不一致 {entry['id']}")
            item["wave1"] = projection
    discovery["wave1"] = dict(release=RELEASE, counts=counts, linked=linked, unlinked=unlinked)
    print(f"Wave 1: {len(seen)} 条，匹配 {sum(linked.values())} 条，未关联 {len(unlinked)} 条", dict(linked))
