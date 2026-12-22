"""Run a repeatable local validation profile. Never provisions a cloud resource."""
from pathlib import Path
import argparse
import hashlib
import json
import os
import platform
import shutil
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
os.chdir(ROOT)
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--full', action='store_true', help='Include local Chrome, WASM, Rust, FFI, Bun, codec matrix and AnTT')
parser.add_argument('--extensions', action='store_true', help='Include separately installed Linux extensions')
parser.add_argument('--docker', action='store_true', help='Require a built hfzero:local container and Docker daemon')
parser.add_argument('--gpu', choices=['vulkan','opencl','metal','all'])
parser.add_argument('--codecs', action='store_true')
parser.add_argument('--stress', action='store_true')
parser.add_argument('--official', action='store_true', help='Compare actual Hyperframes templates using the installed browser')
parser.add_argument('--only', help='Comma separated test names in the selected profile')
parser.add_argument('--name', default='suite')
args = parser.parse_args()
if not args.name.replace('-','').replace('_','').isalnum():
    parser.error('Invalid output name')
env = dict(os.environ, DO_NOT_TRACK='1', HYPERFRAMES_TELEMETRY_DISABLED='1')
build = ROOT/'build'
build.mkdir(exist_ok=True)
logs = build/args.name
logs.mkdir(exist_ok=True)
exe = Path(env['HFZ_ENGINE']).resolve() if 'HFZ_ENGINE' in env else None
if exe is None:
    exe = Path(subprocess.check_output(['node','--input-type=module','-e',
        "import {enginePath} from './src/engine.mjs'; process.stdout.write(enginePath())"],text=True))
if not exe.is_file():
    raise SystemExit('Build a CPU engine first. Try pnpm build:portable or set HFZ_ENGINE.')
env['HFZ_ENGINE'] = str(exe)
if not shutil.which('cargo') and shutil.which('rustup'):
    rust = subprocess.run(['rustup','which','rustc'],text=True,capture_output=True)
    if not rust.returncode:
        env['PATH'] = str(Path(rust.stdout.strip()).parent)+os.pathsep+env['PATH']
report = dict(platform=platform.system(),arch=platform.machine(),engine=exe.name,
              sha256=hashlib.sha256(exe.read_bytes()).hexdigest(),
              node=subprocess.check_output(['node','--version'],text=True).strip(),tests=[])
queue=[]
def task(name, command=None, extra=None, limit=240):
    queue.append((name,command or ['node','tests/'+name+'.mjs'], extra or {},limit))

task('check',[sys.executable,'tests/check.py'])
task('texels',[sys.executable,'tests/texels.py'])
for name in ['motion','series','review','features','author','media','profiles','captions','commands','compat','timing','vectors','mesh','skia','rattle-images','paint','analysis','jsx','director','bridge','exchange','sdk','system','cloud','service']:
    extra={}
    if name in ('compat','timing','jsx') and (args.full or args.official):extra['HFZ_STOCK']='1'
    if name=='rattle-images' and args.extensions:extra['HFZ_COMPARE_IMAGE_ADAPTER']='1'
    if name=='service' and args.docker:extra['HFZ_DOCKER_TEST']='1'
    if name=='captions' and args.full and 'HFZ_WHISPER_SAMPLE' not in env:
        sample=Path('/opt/homebrew/share/whisper.cpp/jfk.wav')
        if sample.is_file() and (Path.home()/'.cache/hyperframes/whisper/models/ggml-small.en.bin').exists():
            extra['HFZ_WHISPER_SAMPLE']=str(sample)
    task(name,extra=extra,limit=480 if name=='captions' else 240)
task('python-sdk',[sys.executable,'tests/python-sdk.py'])
task('deployment')
if args.full or args.codecs:task('codecs')
if args.full or args.official:
    task('official',extra={'HFZ_STOCK':'1'},limit=900)
if args.full:
    for name in ['seek','browser','web','studio','portable-replay']:task(name)
    task('no-node',['bash','tests/no-node.sh'])
    task('proofs',['bash','tools/antt.sh'])
    task('ffi',[sys.executable,'tests/ffi.py'])
    task('rust-sdk',['cargo','test','--offline','--locked','--manifest-path','sdk/rust/Cargo.toml'],{'CARGO_TARGET_DIR':str(build/'rust-sdk')})
if args.extensions:
    task('extensions',['bash','tools/extension-test.sh'])
    task('three',[sys.executable,'tests/three.py'])
    task('reference-models',['bash','tools/antt.sh','--reference'])
if args.stress:
    task('stress',[sys.executable,'tests/stress.py','--report',str(logs/'stress.json')],limit=3600)
if args.gpu:
    for backend in (['opencl','vulkan']+(['metal'] if sys.platform=='darwin' else []) if args.gpu=='all' else [args.gpu]):
        task('gpu-'+backend,['node','tests/gpu.mjs'], {'HFZ_GPU_API':backend,'HFZ_REQUIRE_HARDWARE':'1','HFZ_GPU_REPORT':str(logs/(backend+'.json'))})
if args.only:
    requested=set(args.only.split(','))
    missing=requested-{t[0] for t in queue}
    if missing:parser.error('Not in selected profile: '+', '.join(sorted(missing)))
    queue=[v for v in queue if v[0] in requested]
def save():
    report['passed']=sum(item['status']=='passed' for item in report['tests'])
    report['failed']=len(report['tests'])-report['passed']
    report['complete']=len(report['tests'])==len(queue)
    report['expected']=len(queue)
    (logs/'summary.json').write_text(json.dumps(report,indent=2)+'\n')
save()
for name,command,extra,limit in queue:
    start=time.monotonic()
    log=logs/(name+'.log')
    print('RUN',name,flush=True)
    with log.open('w') as fp:
        try:
            rc=subprocess.run(command,cwd=ROOT,env={**env,**extra},stdout=fp,stderr=subprocess.STDOUT,timeout=limit).returncode
        except (FileNotFoundError,subprocess.TimeoutExpired) as err:
            fp.write(str(err))
            rc=1
    seconds=round(time.monotonic()-start,2)
    status='passed' if rc==0 else 'failed'
    lines=log.read_text(errors='replace').splitlines()
    report['tests'].append(dict(name=name,status=status,seconds=seconds,exit=rc,checks=sum(row.startswith('OK') for row in lines)))
    save()
    print(status,name,seconds,flush=True)
    if rc:print('\n'.join(lines[-10:])[-1300:],flush=True)
print('TOTAL',report['passed'],'passed,',report['failed'],'failed',flush=True)
raise SystemExit(int(report['failed']!=0))
