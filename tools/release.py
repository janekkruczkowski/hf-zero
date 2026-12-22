"""Build reproducible ZIPs from an explicit source tree and measured binaries."""
import argparse
from pathlib import Path
import stat
import tempfile
import json
import zipfile

from release_files import BUILD, META, NOTICES, PACKAGES, ROOT, SKIP, VERSION, check, digest

FILES = """
.bazelrc .bazelversion .dockerignore .gitignore .prettierignore .prettierrc.json
Dockerfile LICENSE MODULE.bazel README.md THIRD_PARTY.md hfz.crates package.json
pnpm-lock.yaml pnpm-workspace.yaml
""".split()
FOLDERS = '.github cloud docs engine example gpu integrations proofs sdk src tests tools'.split()
SUFFIXES = frozenset("""
.antt .bazel .c .cl .css .csv .dockerignore .h .html .js .json .lock .md .mjs .py .rs
.rt .sh .toml .wgsl .yaml .yml
""".split())


def sources():
    yield from FILES
    for folder in FOLDERS:
        top = ROOT / folder
        if not top.is_dir() or top.is_symlink():
            raise ValueError('Missing or linked source folder ' + folder)
        for item in sorted(top.rglob('*')):
            rel = item.relative_to(ROOT)
            if set(rel.parts) & (SKIP | {'build'}) or any(part.endswith('.egg-info') for part in rel.parts):
                continue
            if item.is_symlink():
                raise ValueError('Unexpected source symlink ' + str(rel))
            if item.is_dir() or item.suffix == '.pyc':
                continue
            if item.name not in ('Dockerfile', 'LICENSE') and item.suffix not in SUFFIXES:
                raise ValueError('Review new file type before releasing ' + str(rel))
            if any(part.startswith('.') and part != '.github' for part in rel.parts):
                raise ValueError('Unexpected hidden file ' + str(rel))
            yield rel.as_posix()


def binaries():
    evidence = json.loads((ROOT / 'docs/measurements.json').read_text())
    required = set(META['publishConfig']['executableFiles'])
    required.update(x for x in META['files'] if x.endswith('.wasm'))
    measured = {'build/' + k for k in evidence['binaries']}
    if evidence['version'] != VERSION or measured != required or len(measured) != 16:
        raise ValueError('Reconcile package targets with measured binaries')
    for group in evidence['validation']:
        if not group['passed'] or group['failed'] or len(group['suites']) != group['passed']:
            raise ValueError('Missing test results for ' + group['platform'])
    for name, expected in evidence['binaries'].items():
        data = (BUILD / name).read_bytes()
        if expected != {'bytes': len(data), 'sha256': digest(data)}:
            raise ValueError('Untested or stale binary ' + name)
        yield 'build/' + name
    for ext in ('hfz', 'mp4'):
        file = 'rattle-demo.' + ext
        if digest((BUILD / file).read_bytes()) != evidence['demo'][ext]:
            raise ValueError('Demo mismatch ' + file)
        yield 'build/' + file
    yield 'build/studio.png'
    for f in NOTICES:
        yield 'build/notices/' + f
    for f in [*PACKAGES, 'SHA256SUMS']:
        yield 'build/dist/' + f


def store(z, path, data, executable=False):
    info = zipfile.ZipInfo(path)
    info.create_system = 3
    info.external_attr = (stat.S_IFREG | (0o755 if executable else 0o644)) << 16
    z.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)


def make_zip(target, entries, prefix=''):
    hashes = []
    with zipfile.ZipFile(target, 'w') as archive:
        for name in sorted(entries):
            path = ROOT / name
            if not path.is_file() or path.is_symlink() or path.resolve() != path:
                raise ValueError('Missing or linked release input ' + name)
            data = path.read_bytes()
            check(name, data)
            if not data:
                raise ValueError('Empty release input ' + name)
            executable = name in META['publishConfig']['executableFiles'] or name.endswith('.sh') or name == 'src/cli.mjs'
            if name in META['publishConfig']['executableFiles'] and not path.stat().st_mode & 0o111:
                raise ValueError('Not executable ' + name)
            store(archive, prefix + name, data, executable)
            hashes.append(digest(data) + '  ' + name)
        if prefix:
            store(archive, prefix + 'SHA256SUMS', ('\n'.join(hashes) + '\n').encode())
    with zipfile.ZipFile(target) as archive:
        if len(archive.namelist()) != len(set(archive.namelist())) or archive.testzip():
            raise ValueError('Duplicate entries or invalid ZIP')
    print('OK', target.name, len(hashes), 'inputs,', target.stat().st_size, 'bytes')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-only', action='store_true')
    args = parser.parse_args()
    BUILD.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=BUILD) as work:
        tmp = Path(work)
        source = tmp / 'hf-zero-source.zip'
        release = tmp / 'hf-zero.zip'
        files = list(sources())
        make_zip(source, files)
        if not args.source_only:
            make_zip(release, files + list(binaries()), 'hf-zero/')
            hashes = [digest(path.read_bytes()) + '  ' + path.name for path in (source, release)]
            hashes += [digest((BUILD / 'dist' / p).read_bytes()) + '  dist/' + p for p in PACKAGES]
            sums = tmp / 'SHA256SUMS'
            sums.write_text('\n'.join(hashes) + '\n')
            release.replace(BUILD / release.name)
            sums.replace(BUILD / sums.name)
        source.replace(BUILD / source.name)


if __name__ == '__main__':
    main()
