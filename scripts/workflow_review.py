import json
import os
import re
import subprocess
from collections import Counter, defaultdict
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


# C1, C14: 只在开发机读取源码。工作流使用当前检出的文件，不依赖历史审查包的行号。
def source_dirs(bundle=None):
    def checkout(name):
        folder = bundle / f"{name}-main (1)" / name if bundle else None
        return folder if folder and folder.is_dir() else ROOT.parent / "xhy-main" / name

    java = Path(os.environ.get("XHY_JAVA", checkout("xhy")))
    console = Path(os.environ.get("XHY_CONSOLE", checkout("console")))
    for folder in (console / "src/api", console / "src/views", java / "xhy-api/src/main/java"):
        if not folder.is_dir():
            raise ValueError(f"C14: 缺少源码目录 {folder}，请核对 XHY_CONSOLE 和 XHY_JAVA")
    return java, console


# C13: 保留请求路径字符串，忽略注释里的请求。
def source_text(file):
    return re.sub(r'''//[^\n]*|/\*.*?\*/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\x60(?:\\.|[^\x60\\])*\x60''',
                  lambda m: " " + "\n" * m[0].count("\n") if m[0].startswith("/") else m[0], file.read_text("utf-8-sig"), flags=re.S)


def check_workflows(java, console):
    js = "import {processContracts} from './dsh-plugin/src/process-http.mjs'; console.log(JSON.stringify(processContracts()))"
    expected = json.loads(subprocess.check_output(["node", "--input-type=module", "-e", js], cwd=ROOT))
    backend, frontend = defaultdict(list), defaultdict(set)
    for file in java.glob("*/src/main/java/**/*Controller.java"):
        text = source_text(file)
        base = re.search(r'@RequestMapping\s*\(\s*"([^"]+)"\s*\)[^{}]*\bclass\s+\w+', text)
        if not base:
            continue
        prefix = "/" + base[1].strip("/") + "/"
        if not any(path.startswith(prefix) for path in expected):
            continue
        for action in re.finditer(r'@(Get|Post)Mapping\s*\(\s*"([^"]+)"\s*\)', text):
            path = prefix + action[2].strip("/")
            if path not in expected:
                continue
            method = re.match(r'(?:(?!@\w+Mapping|\bpublic\b).)*\bpublic\s+[^;{}()]+\(([^{}]*)\)\s*(?:throws [^{]+)?\{',
                              text[action.end():], re.S)
            if not method:
                raise ValueError(f"C13: 无法定位 {path} 方法签名 {file}")
            backend[path].append("get" if action[1] == "Get" else "json" if "@RequestBody" in method[1] else "form")

    for file in [*(console / "src/api").rglob("*.js"), console / "src/plugins/cos.js"]:
        for call in re.finditer(r'''http\.(get|post|json)\s*\(\s*(config\.resource_url\s*\+\s*)?['"\x60](/[\w/]+)['"\x60]''',
                                source_text(file)):
            path = ("/resource" if call[2] else "/admin") + call[3]
            frontend[path].add("form" if call[1] == "post" else call[1])

    for path, codec in expected.items():
        if backend[path] != [codec]:
            raise ValueError(f"C14: 后端请求方式与工作流不符 {path} 预期 {codec}，找到 {backend[path]}")
        if not path.startswith("/mms/") and codec not in frontend[path]:
            raise ValueError(f"C14: 管理后台未找到对应请求 {codec} {path}")
    counts = Counter(path.split("/")[1] for path in expected)
    print(f"C14 工作流源码核验通过 {dict(counts)}，后端 {java}，管理后台 {console}")


if __name__ == "__main__":
    check_workflows(*source_dirs())
