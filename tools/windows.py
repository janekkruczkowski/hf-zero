"""Build the Windows CPU download from this run's source and verified CLI files."""
from pathlib import Path
import tarfile
import zipfile

build = Path('build')
dist = build / 'dist'
target = dist / 'hf-zero-windows-x64.zip'
with zipfile.ZipFile(build / 'hf-zero-source.zip') as source, \
        zipfile.ZipFile(target, 'w', compression=zipfile.ZIP_DEFLATED) as out, \
        tarfile.open(next(dist.glob('hf-zero-*.tgz'))) as cli:
    for name in source.namelist():
        out.writestr(name, source.read(name))
    for stem in ('hfz', 'hfz-image', 'hfz-dsp', 'hfz-mesh'):
        for suffix in ('-portable-win32-x64.exe', '.wasm'):
            file = build / (stem + suffix)
            data = file.read_bytes()
            if not data or cli.extractfile('package/' + file.as_posix()).read() != data:
                raise ValueError(file)
            out.writestr(file.as_posix(), data)
    for notice in sorted((build / 'notices').glob('*.txt')):
        out.write(notice)
with zipfile.ZipFile(target) as archive:
    if archive.testzip() or 'package.json' not in archive.namelist():
        raise ValueError(target)
