"""Build a portable skill ZIP from an explicit reviewed allowlist (stdlib only)."""
import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
import zipfile

ROOT = Path(__file__).resolve().parents[1]
NAME = 'xiehuiyi-automatic'
BLOCKED = {'.git', '.private', 'outputs', 'node_modules', 'xhy-admin-bk', '__pycache__'}


def collect(root):
    manifest = json.loads((root / 'packaging/skill-files.json').read_text(encoding='utf-8'))
    files = {}
    for relative in manifest['files']:
        p = PurePosixPath(relative)
        if (p.is_absolute() or '..' in p.parts or '\\' in relative or ':' in relative
                or set(p.parts) & BLOCKED or relative in files
                or p.suffix in {'.dpapi', '.har', '.log', '.tmp'} or p.name.startswith('.env')):
            raise ValueError('Unsafe package path: ' + relative)
        source = root.joinpath(*p.parts)
        if not source.resolve().is_relative_to(root.resolve()):
            raise ValueError('Package path escapes root: ' + relative)
        for parent in [source, *source.parents]:
            if parent == root:
                break
            if parent.is_symlink() or (hasattr(parent, 'is_junction') and parent.is_junction()):
                raise ValueError('Package links are forbidden: ' + relative)
        files[relative] = source.read_bytes()
    for required in ['SKILL.md', 'package.json', 'package-lock.json', 'scripts/install-skill.ps1']:
        if required not in files:
            raise ValueError('Missing required file: ' + required)
    return files


def build(root, output):
    files = collect(root)
    package = {'schemaVersion': 1, 'name': NAME, 'version': '0.1.0', 'files': [
        {'path': p, 'sha256': hashlib.sha256(data).hexdigest(), 'bytes': len(data)}
        for p, data in sorted(files.items())]}
    files['package-manifest.json'] = (json.dumps(package, ensure_ascii=False, indent=2) + '\n').encode('utf-8')
    output.parent.mkdir(parents=True, exist_ok=True)
    checksum = output.with_suffix(output.suffix + '.sha256')
    if output.exists() or checksum.exists():
        raise FileExistsError('Use a new output filename; existing releases are not overwritten.')
    with zipfile.ZipFile(output, 'x', compression=zipfile.ZIP_DEFLATED) as z:
        for relative, data in sorted(files.items()):
            entry = zipfile.ZipInfo(NAME + '/' + relative, date_time=(2026, 10, 21, 0, 0, 0))
            entry.compress_type = zipfile.ZIP_DEFLATED
            entry.external_attr = 0o100644 << 16
            z.writestr(entry, data)
    with checksum.open('x', encoding='utf-8') as f:
        f.write(hashlib.sha256(output.read_bytes()).hexdigest() + '  ' + output.name + '\n')
    return {'archive': str(output.resolve()), 'files': len(files), 'bytes': output.stat().st_size}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=Path, required=True)
    print(json.dumps(build(ROOT, parser.parse_args().out), ensure_ascii=False))
