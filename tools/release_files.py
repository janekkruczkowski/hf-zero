"""Shared file and privacy checks for local HF Zero releases."""
import hashlib
import json
from pathlib import Path, PurePosixPath
import re

ROOT = Path(__file__).resolve().parents[1]
BUILD = ROOT / 'build'
META = json.loads((ROOT / 'package.json').read_text())
VERSION = META['version']
PACKAGES = (
    f'hf-zero-{VERSION}.tgz',
    f'hf_zero-{VERSION}-py3-none-any.whl',
    f'hf_zero-{VERSION}.tar.gz',
    f'hfzero-{VERSION}.crate',
)
NOTICES = (
    'gpu-dependencies.txt', 'rattle-notices.txt', 'rust-Apache-2.0.txt',
    'rust-COPYRIGHT-library.html', 'rust-LLVM-exception.txt',
    'rust-MIT.txt', 'rust-Unicode-3.0.txt',
)
SKIP = frozenset({
    '.git', '.secrets', 'node_modules', 'vendor', 'reference', 'target', '__pycache__',
    '.venv', '.cache', '.pnpm-store', '.rattle-cache', '.DS_Store', '.ssh', '.aws',
})
UNSAFE = re.compile(
    rb'[/]Users/[A-Za-z0-9_. -]+/|[/]private/var/folders/|[A-Za-z]:\\Users\\[^\\\x00]+\\'
    rb'|sk[_-](?:live|test)[_-][A-Za-z0-9_-]{20,}|(?:ghp_|github_pat_)[a-zA-Z0-9_]{30,}'
    rb'|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|AKIA[A-Z0-9]{16}'
)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def check(name, data):
    parts = PurePosixPath(name).parts
    if (not parts or PurePosixPath(name).is_absolute() or '..' in parts
            or set(parts) & SKIP or any(c in name for c in '\\:\n\r\x00')
            or any(p.startswith('.env') or p.endswith(('.env', '.key', '.pem', '.p12', '.pyc'))
                   for p in parts)):
        raise ValueError(f'Unexpected release path {name!r}')
    if UNSAFE.search(data):
        # Never log matched bytes, even if packaging was run in a public CI job.
        raise ValueError(f'Private path or credential pattern in {name}')
