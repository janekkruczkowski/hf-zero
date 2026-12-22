"""Inspect every entry of the local JS, Python and Rust archives."""
from pathlib import Path
import json
import sys
import tarfile
import zipfile

from release_files import META, NOTICES, PACKAGES, ROOT, VERSION, check, digest


def check_package(file):
    required = {
        PACKAGES[0]: {
            'package/src/cli.mjs', 'package/LICENSE', 'package/cloud/index.mjs',
            'package/build/notices/gpu-dependencies.txt', 'package/package.json',
            *('package/' + value[2:] for value in META['exports'].values()),
        },
        PACKAGES[1]: {'hfzero.py', f'hf_zero-{VERSION}.dist-info/licenses/LICENSE'},
        PACKAGES[2]: {f'hf_zero-{VERSION}/hfzero.py', f'hf_zero-{VERSION}/LICENSE'},
        PACKAGES[3]: {f'hfzero-{VERSION}/src/lib.rs', f'hfzero-{VERSION}/LICENSE'},
    }[file.name]
    seen = set()

    def inspect(name, data, mode):
        if name in seen:
            raise ValueError('Duplicate entry ' + name)
        seen.add(name)
        check(name, data)
        if name.endswith('/LICENSE') and data != (ROOT / 'LICENSE').read_bytes():
            raise ValueError('Incorrect HF Zero license in ' + name)
        if file.name != PACKAGES[0]:
            return
        rel = name.removeprefix('package/')
        if rel == 'package.json':
            pkg = json.loads(data)
            if pkg.get('private') or pkg['version'] != VERSION or pkg['license'] != META['license']:
                raise ValueError('Unexpected pnpm package metadata')
            for group in ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']:
                if any(x == 'remotion' or x.startswith('@remotion/') for x in pkg.get(group, {})):
                    raise ValueError('Unexpected framework dependency in ' + group)
        elif name.startswith('package/'):
            source = ROOT / rel
            if not source.is_file() or source.is_symlink() or source.read_bytes() != data:
                raise ValueError('Missing or stale input for ' + name)
        if rel in [*META['publishConfig']['executableFiles'], 'src/cli.mjs'] and not mode & 0o111:
            raise ValueError('Missing executable bit on ' + name)

    if file.name.endswith('.whl'):
        with zipfile.ZipFile(file) as archive:
            for entry in archive.infolist():
                if (entry.external_attr >> 16) & 0o170000 == 0o120000:
                    raise ValueError('Unexpected wheel symlink')
                inspect(entry.filename, archive.read(entry), entry.external_attr >> 16)
    else:
        if file.name.endswith('.tgz'):
            for path in [*META['publishConfig']['executableFiles'], *('build/notices/' + n for n in NOTICES)]:
                if (ROOT / path).is_file():
                    required.add('package/' + path)
            for folder in ['src', 'docs', 'sdk/player', 'cloud', 'example']:
                for path in (ROOT / folder).rglob('*'):
                    if path.is_file() and not path.name.startswith('.') and path.suffix != '.pyc':
                        required.add('package/' + path.relative_to(ROOT).as_posix())
        with tarfile.open(file) as archive:
            for entry in archive:
                if entry.isdir():
                    check(entry.name, b'')
                    continue
                if not entry.isfile():
                    raise ValueError('Unexpected archive link or special file ' + entry.name)
                inspect(entry.name, archive.extractfile(entry).read(), entry.mode)
    if missing := required - seen:
        raise ValueError(f'Missing files in {file.name}: {sorted(missing)}')
    print('OK', file.name, len(seen), 'files', file.stat().st_size, 'bytes')


if __name__ == '__main__':
    dist = Path(sys.argv[1])
    hashes = []
    for package in PACKAGES:
        path = dist / package
        check_package(path)
        hashes.append(digest(path.read_bytes()) + '  ' + package)
    (dist / 'SHA256SUMS').write_text('\n'.join(hashes) + '\n')
