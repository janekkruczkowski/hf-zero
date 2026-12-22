"""Collect installed license files for the optional native distribution.

Run on the Linux build host with --rattle-only, then copy the resulting
rattle-notices.txt next to the Linux ELF on the release machine.
"""
import argparse
import hashlib
import json
import os
import re
import subprocess
import shutil
import sys
from pathlib import Path

root=Path(__file__).resolve().parents[1]
os.chdir(root)
out=root/'build'
out.mkdir(exist_ok=True)
parser=argparse.ArgumentParser()
parser.add_argument('--rattle-only',action='store_true')
parser.add_argument('--offline',action='store_true')
args=parser.parse_args()
def contents(f):
    return f.read_text(errors='replace').strip()
def header(title):
    return '\n'+'='*70+'\n'+title+'\n'+'='*70+'\n'
def license_file(f):
    return f.is_file() and f.suffix.lower() not in ['.rt','.c','.rs','.so'] and re.match(r'^(?:license|licence|notice|copyright|unlicense|copying)(?:[._-]|$)',f.name,re.I)
src=root/'vendor/rattle'
rattle=out/'rattle-notices.txt'
if (src/'NOTICE').exists():
    rev=subprocess.check_output(['git','-C',src,'rev-parse','HEAD'],text=True).strip()
    if rev!='3237c1496bb7566637d2bacf51c67d8c984d4e56':raise SystemExit('Unexpected Rattle revision')
    files=[src/'NOTICE',src/'LICENSE',src/'rattle/NOTICE']
    files+=[f for f in sorted((src/'rattle/library/third_party').rglob('*')) if license_file(f)]
    lines=['Rattle standard library at https://github.com/anthropics/rattle/tree/'+rev]
    for f in files:
        lines.extend([header(str(f.relative_to(src))),contents(f)])
    rattle.write_text('\n'.join(lines)+'\n')
if args.rattle_only:
    if not rattle.exists():raise SystemExit('Build the native renderer before collecting notices')
    print('Rattle notices ready:',rattle.stat().st_size,'bytes')
    sys.exit()
notices=out/'notices'
notices.mkdir(exist_ok=True)
if (out/'hfz-linux-x86_64').exists():
    if not rattle.exists():raise SystemExit('Collect build/rattle-notices.txt on the Rattle build machine first')
    shutil.copy2(rattle,notices/rattle.name)
if not shutil.which('cargo'):
    rustup=subprocess.check_output(['rustup','which','rustc'],text=True).strip()
    os.environ['PATH']=str(Path(rustup).parent)+os.pathsep+os.environ['PATH']
rust=Path(subprocess.check_output(['rustc','--print','sysroot'],text=True).strip())/'share/doc/rust'
for f in ['COPYRIGHT-library.html','licenses/Apache-2.0.txt','licenses/MIT.txt','licenses/Unicode-3.0.txt','licenses/LLVM-exception.txt']:
    if (rust/f).exists():shutil.copy2(rust/f,notices/('rust-'+Path(f).name))
packages={}
for target in ['aarch64-apple-darwin','x86_64-unknown-linux-gnu']:
    cmd=['cargo','metadata','--locked','--manifest-path','gpu/Cargo.toml','--format-version','1','--filter-platform',target]
    if args.offline:cmd.append('--offline')
    for pkg in json.loads(subprocess.check_output(cmd))['packages']:
        if pkg.get('source') is not None:packages[pkg['id']]=pkg
lines=['HF Zero GPU dependency notices','Packages for the macOS arm64 and Linux x86-64 build targets.','Each dependency remains available under its own stated terms.']
texts={}
for key,p in sorted(packages.items(),key=lambda v:v[1]['name']):
    src=Path(p['manifest_path']).parent
    authors=', '.join(p['authors'])
    license_name=p['license'] or p.get('license_file','')
    lines+=[header(p['name']+' '+p['version']),p.get('repository') or 'https://crates.io/crates/'+p['name'],authors,license_name]
    files=sorted(f for f in src.iterdir() if license_file(f))
    if p.get('license_file') and src/p['license_file'] not in files: files.append(src/p['license_file'])
    if not files:
        if 'Apache-2.0' in license_name: files=[rust/'licenses/Apache-2.0.txt']
        elif 'MIT' in license_name: files=[rust/'licenses/MIT.txt']
        else:lines.append('License text at https://spdx.org/licenses/'+license_name+'.html')
    for f in files:
        body=contents(f)
        digest=hashlib.sha256(body.encode()).hexdigest()[:16]
        texts[digest]=body
        lines.append('Text '+digest+' ('+f.name+')')
for digest,body in sorted(texts.items()):
    lines.extend([header('Text '+digest),body])
(notices/'gpu-dependencies.txt').write_text('\n'.join(lines)+'\n')
print(len(packages),'dependencies,',len(texts),'unique notices and license texts')
