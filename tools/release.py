"""Build a source-only archive from reviewed files; no Git or npm install required."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import re
import subprocess
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
FILES = """
.gitignore AGENTS.md HANDOFF.md LICENSE README.md SOURCE_MAP.md THIRD_PARTY_NOTICES.md
START.cmd 起動確認.cmd package.json package-lock.json
.agents/skills/mesh-studio/SKILL.md .agents/skills/mesh-studio/agents/openai.yaml
ai/cli.mjs ai/edit.cjs ai/local.mjs
core/brief.mjs core/brush.mjs core/sample.mjs core/sample.py core/smooth.py
docs/AI.md docs/DESIGN.md docs/QUICKSTART.en.md docs/RELEASE.md
editor/devices.mjs editor/editor.mjs editor/en.mjs editor/geometry.mjs editor/help.mjs editor/i18n.mjs editor/index.html editor/style.css editor/viewer.mjs
server/app.mjs server/ai-link.mjs server/devices.mjs server/model-io.mjs
server/projects.mjs server/sample.mjs server/start.mjs server/workspace.mjs
tests/ai.test.mjs tests/browser.test.mjs tests/devices.test.mjs
tests/large-mesh.mjs tests/models.test.mjs tests/server.test.mjs tests/startup.mjs tests/touch.test.mjs
tools/release.py output/.gitignore projects/.gitignore
""".split()

# Block common accidental disclosures. This supplements manual review.
CHECKS = {
    'machine path': r'(?i)\b[a-z]:[\\/](?!/)|/(?:Users|home)/[^/\s]+/',
    'email address': r'(?i)[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b',
    'private URL': r'(?i)https?://(?:(?:192\.168|10\.\d+|172\.(?:1[6-9]|2\d|3[01]))\.\d+\.\d+|(?:localhost|127\.0\.0\.1):\d+/(?:ai/|[?]join))',
    'session identifier': r'(?i)\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b',
    'credential': r'-----BEGIN (?:\w+ )?PRIVATE KEY-----|(?:gh[pousr]_|github_pat_|npm_|sk-(?:proj-)?)[A-Za-z0-9_-]{20,}',
    'embedded asset': r'data:[^,\s]+;base64,[a-zA-Z0-9+/]{256,}',
}


def collect():
    if len(set(FILES)) != len(FILES):
        raise SystemExit('Duplicate file in release list')
    result = {}
    for name in sorted(FILES):
        if name not in {'projects/.gitignore', 'output/.gitignore'} and (
            Path(name).is_absolute() or '..' in Path(name).parts or
            set(Path(name).parts) & {'projects', 'output', '.local', '.git', '.venv', 'node_modules'}
        ):
            raise SystemExit(f'Local work cannot be released: {name}')
        path = ROOT / name
        if path.resolve() != path or not path.is_file():
            raise SystemExit(f'Missing file or symlink: {name}')
        text = path.read_text(encoding='utf-8')
        for label, pattern in CHECKS.items():
            match = re.search(pattern, text)
            if match:
                line = text.count('\n', 0, match.start()) + 1
                raise SystemExit(f'{name}:{line}: review {label}')
        if name.endswith('.md'):
            for link in re.findall(r'\]\(([^)\s]+)\)', text):
                local = link.split('#')[0]
                if not local or local.startswith(('https://', 'http://')):
                    continue
                target = (path.parent / local).resolve()
                if not target.is_relative_to(ROOT) or target.relative_to(ROOT).as_posix() not in FILES:
                    raise SystemExit(f'{name}: unpublished link {local}')
        if name.endswith('.cmd'):
            text = text.replace('\n', '\r\n')
        result[name] = text.encode('utf-8')
    pkg = json.loads(result['package.json'])
    lock = json.loads(result['package-lock.json'])['packages']
    notices = result['THIRD_PARTY_NOTICES.md'].decode()
    if pkg['license'] != 'MIT' or lock['']['license'] != 'MIT':
        raise SystemExit('Check project license')
    for name, entry in lock.items():
        if not name:
            continue
        module = name.removeprefix('node_modules/')
        if f'{module}/v/{entry["version"]}' not in notices or entry['license'] not in notices:
            raise SystemExit(f'Review third-party notice: {name}')
    return result


def check_git(expected):
    def git(*args):
        return subprocess.check_output(['git', *args], cwd=ROOT)
    if Path(git('rev-parse', '--show-toplevel').decode().strip()).resolve() != ROOT:
        raise SystemExit('Run the check at the root of a dedicated repository')
    tracked = {s.decode('utf-8') for s in git('ls-files', '-z').split(b'\0') if s}
    if tracked != expected:
        raise SystemExit(f'Review tracked files: extra {sorted(tracked-expected)}, missing {sorted(expected-tracked)}')
    if git('diff', '--name-only'):
        raise SystemExit('Review unstaged changes before releasing')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true', help='check only, do not build a ZIP')
    parser.add_argument('--check-git', action='store_true', help='also require exactly the reviewed files in the Git index')
    args = parser.parse_args()
    files = collect()
    if args.check_git:
        check_git(set(files))
    print(f'Checked {len(files)} source files')
    if args.check:
        return
    folder = ROOT / 'output' / 'release'
    if folder.resolve() != folder:
        raise SystemExit('Refusing linked output directory')
    folder.mkdir(parents=True, exist_ok=True)
    archive = folder / 'PetitMesh-source.zip'
    if archive.is_symlink():
        raise SystemExit('Refusing linked archive')
    with ZipFile(archive, 'w') as out:
        for name, content in files.items():
            item = ZipInfo('PetitMesh/' + name, (2026, 1, 1, 0, 0, 0))
            item.create_system = 3
            item.external_attr = 0o100644 << 16
            out.writestr(item, content, compress_type=ZIP_DEFLATED)
    with ZipFile(archive) as check:
        if (check.namelist() != ['PetitMesh/' + name for name in files] or
                check.comment or any(item.comment or item.extra for item in check.infolist()) or
                check.testzip() or any(check.read('PetitMesh/' + k) != v for k, v in files.items())):
            raise SystemExit('Archive verification failed')
    print(archive.name, sha256(archive.read_bytes()).hexdigest())


if __name__ == '__main__':
    main()
