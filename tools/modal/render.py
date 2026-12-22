"""One isolated L4 worker. No persistent app, volume, private projects or user secrets.

Build the Rattle and GPU Linux binaries first. Then run
    modal run tools/modal/render.py
    HFZ_STOCK=1 modal run tools/modal/render.py --runs 3
    HFZ_STOCK=1 modal run tools/modal/render.py --runs 3 --scenario portrait
    HFZ_STOCK=1 HFZ_REFERENCE=0.10.57 modal run tools/modal/render.py --runs 3
"""
from pathlib import Path
import modal,os
reference=os.getenv('HFZ_REFERENCE','0.9.21')
if reference not in ('0.9.21','0.10.57'):raise ValueError('Unsupported Hyperframes release')

app=modal.App("hfzero-compare")
root=Path(__file__).resolve().parent.parent.parent
deps="ffmpeg ca-certificates ocl-icd-libopencl1 fonts-liberation fonts-dejavu-core libnss3 libnspr4 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libgbm1 libasound2 libpango-1.0-0 libcairo2 libx11-6 libxcb1 libxext6".split()
image=(modal.Image.from_registry("node:22-bookworm-slim",add_python="3.12")
       .apt_install(*deps)
       .run_commands("mkdir -p /etc/OpenCL/vendors /opt/pnpm /opt/hfz /opt/hf && echo libnvidia-opencl.so.1 >/etc/OpenCL/vendors/nvidia.icd",
                     "node -e \"fetch('https://registry.npmjs.org/pnpm/-/pnpm-11.15.1.tgz').then(async r=>require('fs').writeFileSync('/tmp/manager.tgz',Buffer.from(await r.arrayBuffer())))\" && tar -C /opt/pnpm -xzf /tmp/manager.tgz && ln -s /opt/pnpm/package/bin/pnpm.mjs /usr/local/bin/pnpm && chmod +x /opt/pnpm/package/bin/pnpm.mjs")
       .env({"CI":"true","HFZ_GPU_API":"opencl","HFZ_REQUIRE_HARDWARE":"1","HFZ_GPU_HARDWARE":"1",
             "HFZ_ENGINE":"/opt/hfz/build/hfz-linux-x86_64","HFZ_GPU_BIN":"/opt/hfz/build/hfz-gpu-linux-x86_64"}))
for name in ['package.json','pnpm-lock.yaml','pnpm-workspace.yaml']:
    image=image.add_local_file(root/name,'/opt/hfz/'+name,copy=True)
image=image.run_commands('cd /opt/hfz && pnpm install --frozen-lockfile --prod')
if os.environ.get("HFZ_STOCK")=="1":
    image=image.run_commands("""cd /opt/hf && echo '{"name":"hfz-baseline","private":true,"pnpm":{"onlyBuiltDependencies":[]}}' >package.json && pnpm add --ignore-scripts --save-exact hyperframes@"""+reference+""" && ./node_modules/.bin/hyperframes browser ensure""")
    image=image.env({'HFZ_REFERENCE':reference})
for name in ['src','example','tests']:
    image=image.add_local_dir(root/name,'/opt/hfz/'+name,ignore=['**/__pycache__/**','**/*.pyc'])
for file in ['build/hfz-linux-x86_64','build/hfz-gpu-linux-x86_64','tools/baseline.py','tools/benchmarks/portrait.html']:
    image=image.add_local_file(root/file,'/opt/hfz/'+file)
def execute(benchmark=False,runs=1,scenario='demo'):
    import json,os,subprocess,time,hashlib,shutil
    start=time.monotonic()
    work=Path('/opt/hfz')
    os.chdir(work)
    env=dict(os.environ)
    env.update(HFZ_SCENARIO=scenario,HYPERFRAMES_TELEMETRY_DISABLED='1',DO_NOT_TRACK='1')
    for key in ['HFZ_ENGINE','HFZ_GPU_BIN']:
        target=Path('/tmp')/Path(env[key]).name
        shutil.copyfile(env[key],target)
        target.chmod(0o755)
        env[key]=str(target)
    def run(*cmd,timeout=140):
        child=subprocess.run(cmd,capture_output=True,env=env,text=True,timeout=timeout)
        if child.returncode:raise RuntimeError(' '.join(cmd)+'\n'+child.stdout[-1800:]+'\n'+child.stderr[-2200:])
        return child.stdout
    def digest(key):return hashlib.sha256(Path(env[key]).read_bytes()).hexdigest()
    env['HFZ_GPU_REPORT']='/tmp/hfz.json'
    result={'rattle':digest('HFZ_ENGINE'),'gpu':digest('HFZ_GPU_BIN')}
    print(run('node','tests/gpu.mjs'))
    result.update(json.loads(Path(env['HFZ_GPU_REPORT']).read_text()))
    if 'NVIDIA L4' not in result['adapter']['name'] or not result['adapter']['hardware']:
        raise RuntimeError('Hardware check failed')
    if benchmark:
        ref=os.environ.get('HFZ_REFERENCE','0.9.21')
        env.update(HYPERFRAMES='/opt/hf/node_modules/.bin/hyperframes',RUNS=str(runs),HFZ_COMPARE_GPU='opencl',HFZ_STOCK_WORKERS='auto',HFZ_STOCK_SOFTWARE='1' if ref=='0.9.21' else '0')
        result['benchmark']=json.loads(run('python','tools/baseline.py',timeout=960))
        if result['benchmark']['stock_version']!=ref:raise RuntimeError('Unexpected Hyperframes version')
    result['seconds']=time.monotonic()-start
    return result
@app.function(image=image,gpu="L4",cpu=8,memory=16384,timeout=1020,max_containers=1,retries=0)
def verify(benchmark,runs,scenario):return execute(benchmark,runs,scenario)
@app.local_entrypoint()
def main(runs:int=3,scenario:str='demo'):
    import json
    if not 1<=runs<=5:raise ValueError('runs must be between 1 and 5')
    benchmark=os.environ.get("HFZ_STOCK")=="1"
    if scenario not in ('demo','portrait'):raise ValueError('Expected demo or portrait')
    report=verify.remote(benchmark,runs,scenario)
    dest='modal-portrait.json' if scenario=='portrait' else 'modal-comparison.json'
    if reference!='0.9.21':dest='modal-'+reference+'-'+scenario+'.json'
    (root/'build'/(dest if benchmark else 'modal-l4.json')).write_text(json.dumps(report,indent=2))
    print(json.dumps(report,indent=2))
