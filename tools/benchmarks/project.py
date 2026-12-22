"""Benchmark the same unedited Hyperframes project in sequential cold CLI processes."""
from pathlib import Path
import hashlib
import json
import math
import os
import resource
import shutil
import signal
import statistics
import subprocess
import time


def digest(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def measure(args, limit, direct=False):
    before = resource.getrusage(resource.RUSAGE_CHILDREN)
    start = time.monotonic()
    env = dict(os.environ, HFZ_DIRECT_PIPE='1' if direct else '0')
    process = subprocess.Popen(args, env=env, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                               start_new_session=True, errors='replace')
    try:
        log, errors = process.communicate(timeout=limit)
    except subprocess.TimeoutExpired:
        os.killpg(process.pid, signal.SIGKILL)
        process.communicate()
        raise RuntimeError('Render exceeded time limit') from None
    wall = time.monotonic() - start
    after = resource.getrusage(resource.RUSAGE_CHILDREN)
    if process.returncode:
        raise RuntimeError((log+errors)[-1400:])
    return dict(seconds=wall, user=after.ru_utime-before.ru_utime, system=after.ru_stime-before.ru_stime), log


def check_output(path, width, height, count, fps, sound):
    probe=json.loads(subprocess.check_output([
        'ffprobe','-v','error','-show_entries',
        'stream=codec_type,codec_name,width,height,pix_fmt,nb_frames,duration,sample_rate,channels,r_frame_rate,start_time,color_range,color_space,color_transfer',
        '-of','json',path]))
    streams = probe['streams']
    video = next(s for s in streams if s['codec_type']=='video')
    num, den = map(int,video['r_frame_rate'].split('/'))
    ok=(video['width'],video['height'],video['codec_name'],int(video['nb_frames']),num/den)==(
        width,height,'h264',count,fps)
    if not ok or (sound and not any(s.get('codec_name')=='aac' for s in streams)):
        raise ValueError('Stream mismatch '+str(streams))
    return streams


def run(root, base, cfg, start):
    os.environ.update(CI='true', HYPERFRAMES_TELEMETRY_DISABLED='1', DO_NOT_TRACK='1')
    stock = '/opt/hf/node_modules/.bin/hyperframes'
    cli = ['node',str(root/'src/cli.mjs')]
    source=base/'input'
    folder=base/'project'
    def reset():
        if folder.exists():
            shutil.rmtree(folder)
        shutil.copytree(source,folder)
        for k,v in cfg['inputs'].items():
            if digest(folder/k)!=v:
                raise RuntimeError('Modified input '+k)
    def get(*args):
        return subprocess.check_output(args,timeout=45,text=True).strip()
    def left():
        return cfg['budget']-(time.monotonic()-start)
    reset()
    actual=get(stock,'--version')
    if actual!=cfg['stock']:
        raise RuntimeError('Unexpected CLI version '+actual)
    hw=json.loads(get(*cli,'gpu-info','--backend','opencl','--hardware'))
    if 'NVIDIA L4' not in hw['name'] or not hw['hardware']:
        raise RuntimeError('Expected hardware OpenCL on L4')
    routing=json.loads(get(*cli,'compat',folder))
    if routing['route']!='native':
        raise ValueError('Native-only benchmark requires native routing: '+str(routing)[:700])
    plan=json.loads(get(*cli,'info',folder,'--fps',str(cfg['fps'])))
    width,height,count=plan['width'],plan['height'],plan['count']
    audio=any(x.get('tag')=='audio' for x in plan.get('tracks',[]))
    cgroup=Path('/sys/fs/cgroup')
    limits={n:(cgroup/n).read_text().strip() for n in ('cpu.max','memory.max') if (cgroup/n).is_file()}
    versions=dict(hfz=json.loads(get(*cli,'--version'))['version'], stock=actual,
                  ffmpeg=get('ffmpeg','-version').splitlines()[0],node=get('node','--version'))
    binaries={k:digest(os.environ[k]) for k in ['HFZ_ENGINE','HFZ_GPU_BIN']}
    sourcehash=hashlib.sha256()
    for module in sorted((root/'src').rglob('*')):
        if module.is_file():
            sourcehash.update(str(module.relative_to(root)).encode()+b'\0'+module.read_bytes())
    yield dict(kind='machine',versions=versions,limits=limits,driver=hw,cores=8,memoryGiB=16,
               width=width,height=height,count=count,fps=cfg['fps'],duration=plan['duration'],
               route=routing['route'],features=routing['features'],binaries=binaries,
               sourceSha256=sourcehash.hexdigest(),setup=time.monotonic()-start)
    if cfg['probe']:
        yield dict(kind='complete',elapsed=time.monotonic()-start)
        return
    fps=cfg['fps']
    common=['--fps',str(fps),'--crf',str(cfg['crf'])]
    engines=['stock','gpu']+(['cpu'] if cfg['cpu'] else [])+(['buffered'] if cfg['buffered'] else [])
    history={k:[] for k in engines}
    def execute(key,index,prefix):
        reset()
        out=base/(key+'.mp4')
        out.unlink(missing_ok=True)
        args=([stock,'render',str(folder),'--workers','auto','--quiet'] if key=='stock'
              else [*cli,'render',str(folder),'--compat','native','--json']+
              (['--backend','opencl','--hardware'] if key in ['gpu','buffered'] else []))
        args += [*common,'-o',str(out)]
        if prefix:
            args += ['--end',str(prefix)]
        stats,stdout=measure(args,min(620,max(2,left()-4)),direct=key in ('gpu','cpu'))
        frames=math.ceil(prefix*fps-1e-9) if prefix else count
        streams=check_output(out,width,height,frames,fps,audio)
        export = {} if key=='stock' else json.loads(stdout.splitlines()[-1])
        backend='hyperframes' if key=='stock' else export['backend']
        if backend!={'stock':'hyperframes','cpu':'native','gpu':'opencl','buffered':'opencl'}[key]:
            raise RuntimeError('Unexpected backend '+backend)
        if (export.get('transfer')=='direct')!=(key in ('gpu','cpu')):
            raise RuntimeError('Unexpected frame transfer mode')
        result=dict(kind='prefix' if prefix else 'full',engine=key,round=index,backend=backend,
                    frames=frames,probe=streams,command=args,bytes=out.stat().st_size,
                    sha256=digest(out),elapsed=time.monotonic()-start,
                    transfer=export.get('transfer','buffered' if key!='stock' else 'official'),**stats)
        if not prefix:
            history[key].append(stats['seconds'])
            if index==1:
                result['media']=out.read_bytes()
        return result

    # Rotate first position to avoid giving either engine the same order each time.
    # Preserve the first complete outputs regardless of timing or quality.
    for i in range(cfg['repeats']):
        if i and left() < 60+1.4*sum(max(times) for times in history.values()):
            break
        for key in engines[i%len(engines):]+engines[:i%len(engines)]:
            print('Starting full render',key,i+1,flush=True)
            yield execute(key,i+1,0)
    prefix=cfg['prefix']
    if 0<prefix<plan['duration']:
        for i in range(cfg['repeats']):
            if left()<65+2*sum(max(v) for v in history.values())*prefix/plan['duration']:
                break
            for key in reversed(engines[i%len(engines):]+engines[:i%len(engines)]):
                print('Starting prefix',key,i+1,flush=True)
                yield execute(key,i+1,prefix)
    # Diagnostic variants discard outputs. Their elapsed times overlap in the
    # standard pipeline and must never be subtracted as independent stages.
    if cfg['diagnostics'] and left()>max(100, 1.6*max(history['gpu'])):
        # Compiled video textures can be large. Skip a disk trace over 6 GiB.
        trace = base/'instructions.hfz'
        small = width*height*4*count<6*1024**3 or 'video' not in routing['features']
        for name, mode, flags in [('prepare','compile' if small else 'check',[str(trace)] if small else []),
                                  ('replay','bench',['--backend','opencl','--hardware'])]:
            reset()
            if left()<65:
                break
            try:
                stats,stdout=measure([*cli,str(folder),mode,*flags,'--fps',str(fps),'--json'],max(1,left()-12))
                yield dict(kind='diagnostic',mode=name,output=stdout[-480:],**stats)
            except RuntimeError as err:
                yield dict(kind='diagnostic-error',mode=name,error=str(err)[:300])
        if trace.is_file() and left()>max(60,1.3*max(history['gpu'])):
            with trace.open('rb') as program:
                t0=time.monotonic()
                env=dict(os.environ,HFZ_FPS=str(fps),HFZ_GPU_API='opencl',HFZ_GPU_HARDWARE='1')
                subprocess.run([os.environ['HFZ_GPU_BIN']],stdin=program,stdout=subprocess.DEVNULL,
                               timeout=left()-10,check=True,env=env)
                seconds=time.monotonic()-t0
            yield dict(kind='diagnostic',mode='preparedGPU',seconds=seconds,bytes=trace.stat().st_size,
                       rgbaBytes=width*height*count*4,sha256=digest(trace))
    yield dict(kind='complete',elapsed=time.monotonic()-start,
               medians={k:statistics.median(v) for k,v in history.items()})
