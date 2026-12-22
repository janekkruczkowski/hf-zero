"""One ephemeral L4, both versioned renderers and an explicit project allowlist.

Example for a local project with a single script stored next to index.html
    modal run -m tools.modal.compare_project --project ./project --files index.html,gsap.min.js --output build/demo-ab
List every local file. The execution environment has no outbound network access.
Only benchmark trusted projects which you may process in your Modal workspace.
No automatic fallback or production deployment.
"""
import hashlib
import json
import math
import os
from pathlib import Path
import modal

os.environ['HFZ_STOCK'] = '1'
os.environ.setdefault('HFZ_REFERENCE','0.10.57')
from tools.modal.render import image, root

app = modal.App('hfzero-project-ab')
image = image.add_local_file(root/'tools/benchmarks/project.py','/opt/hfz/tools/benchmarks/project.py')
for binary in ('hfz-image', 'hfz-mesh', 'hfz-dsp'):
    name = 'build/'+binary+'-linux-x86_64'
    image = image.add_local_file(root/name,'/opt/hfz/'+name)


def inputs(folder, files):
    allowed = {'.mp4','.mp3','.m4a','.ogg','.webm','.mov','.wav','.flac','.js','.mjs','.json',
               '.html','.css','.png','.jpg','.jpeg','.gif','.webp','.avif','.svg','.woff','.woff2',
               '.otf','.ttf','.vtt','.srt','.lottie','.riv','.glb','.gltf','.bin'}
    folder = Path(folder).resolve(strict=True)
    data = {}
    total = 0
    for name in files.split(','):
        name = name.strip()
        path = folder / name
        if (not name or name in data or path.suffix.lower() not in allowed
                or any(x.startswith('.') or x in {'node_modules','build','vendor-private'}
                       for x in Path(name).parts)
                or not path.is_relative_to(folder) or path.resolve(strict=True) != path
                or not path.is_file() or Path(name).is_absolute() or '\\' in name):
            raise ValueError('Unsafe, duplicate or missing input ' + name)
        total += path.stat().st_size
        if total > 250 * 1024**2:
            raise ValueError('File set exceeds 250 MiB')
        data[name] = path.read_bytes()
    if 'index.html' not in data:
        raise ValueError('Include index.html explicitly')
    return data


@app.function(image=image, gpu='L4', cpu=(8.0,8.0), memory=(16384,16384),
              timeout=1740,max_containers=1,block_network=True,
              serialized=True,include_source=False)
def compare(files, config):
    from pathlib import Path
    import runpy
    import os
    import tempfile
    import shutil
    import time
    start = time.monotonic()
    work = Path('/opt/hfz')
    os.chdir(work)
    with tempfile.TemporaryDirectory() as d:
        base=Path(d)
        source=base/'input'
        for name,value in files.items():
            dest=source/name
            if not dest.resolve().is_relative_to(source):
                raise ValueError('Project path escaped staging folder')
            dest.parent.mkdir(parents=True,exist_ok=True)
            dest.write_bytes(value)
        for key,name in [('HFZ_ENGINE','hfz'),('HFZ_GPU_BIN','hfz-gpu'),
                         ('HFZ_IMAGE','hfz-image'),('HFZ_DSP','hfz-dsp'),('HFZ_MESH','hfz-mesh')]:
            target=base/(name+'-linux-x86_64')
            shutil.copyfile(work/'build'/target.name,target)
            target.chmod(0o755)
            os.environ[key]=str(target)
        module=runpy.run_path(str(work/'tools/benchmarks/project.py'))
        # A network-isolated worker cannot rely on general object storage for
        # large return values. Keep each result inside the Modal RPC channel.
        for event in module['run'](work,base,config,start):
            movie=event.pop('media',None)
            print('Measured',event['kind'],event.get('engine',''),event.get('round',''),
                  round(event.get('seconds',0),5),flush=True)
            yield event
            if movie is not None:
                for off in range(0,len(movie),256*1024):
                    yield dict(kind='part',engine=event['engine'],offset=off,
                               data=movie[off:off+256*1024])


@app.local_entrypoint()
def main(project: str,output: str,files: str='index.html',repeats: int=3,crf: int=16,
         prefix: float=4.0, fps: int=30, budget_seconds: int=1500, probe: bool=False,
         cpu: bool=False,diagnostics: bool=True,buffered: bool=False):
    if not 1<=repeats<=5 or not 1<=fps<=120 or not 0<=crf<=51 or not 30<=budget_seconds<=1650 or not math.isfinite(prefix) or prefix<0:
        raise ValueError('Invalid benchmark configuration')
    data=inputs(project,files)
    output=Path(output)
    output.mkdir(parents=True,exist_ok=False)
    config=dict(repeats=repeats, fps=fps, crf=crf, prefix=prefix, budget=budget_seconds,
                stock=os.environ['HFZ_REFERENCE'],probe=probe,cpu=cpu,diagnostics=diagnostics,buffered=buffered,
                inputs={k:hashlib.sha256(v).hexdigest() for k,v in data.items()})
    (output/'request.json').write_text(json.dumps(config,indent=2)+'\n')
    print('Allowlist',len(data),'files',sum(map(len,data.values())),'bytes')
    events=[]
    transfers={}
    for event in compare.remote_gen(data,config):
        key=event.get('engine')
        if event['kind']=='full' and event['round']==1:
            if key not in {'stock','gpu','cpu','buffered'} or key in transfers:
                raise ValueError('Unexpected output stream')
            transfers[key]=[event,0,hashlib.sha256()]
        if event['kind']=='part':
            meta,offset,digest=transfers[key]
            chunk=event['data']
            if event['offset']!=offset or not chunk or offset+len(chunk)>meta['bytes']:
                raise ValueError('Unexpected transfer offset')
            part=output/(key+'.part')
            with part.open('ab' if offset else 'xb') as dest:
                dest.write(chunk)
            transfers[key][1]+=len(chunk)
            digest.update(chunk)
            if offset+len(chunk)==meta['bytes']:
                if digest.hexdigest()!=meta['sha256']:
                    raise ValueError('MP4 checksum mismatch')
                part.rename(output/(key+'.mp4'))
                del transfers[key]
            continue
        events.append(event)
        with (output/'events.jsonl').open('a') as log:
            log.write(json.dumps(event,ensure_ascii=False)+'\n')
        print(str({k:v for k,v in event.items() if k not in ('command','probe','binaries')})[:650],flush=True)
    if not events or events[-1].get('kind')!='complete' or transfers:
        raise RuntimeError('Incomplete run')
    (output/'run.json').write_text(json.dumps(events,indent=2,ensure_ascii=False)+'\n')
