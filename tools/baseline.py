"""End-to-end comparison including startup, compilation and MP4 encoding.

Rotate the order of identical, cold CLI calls. Include SSIM/PSNR and verify
the actual output dimensions, rate and frame count before reporting ratios.
"""
import json,os,re,shutil,statistics,subprocess,tempfile,time,hashlib
import array,math,sys,wave
from pathlib import Path
root=Path(__file__).resolve().parents[1]
stock=os.environ.get("HYPERFRAMES","hyperframes")
runs=int(os.environ.get("RUNS","3"))
gpu=os.environ.get('HFZ_COMPARE_GPU')
workers=os.environ.get('HFZ_STOCK_WORKERS','1')
case=os.environ.get('HFZ_SCENARIO','demo')
def fixture(folder,case):
    if case not in ('demo','portrait'):raise ValueError('Unsupported test fixture')
    target=folder/'index.html'
    if case=='portrait':
        shutil.copyfile(root/'tools/benchmarks/portrait.html',target)
        subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i','testsrc2=size=320x180:duration=30:rate=30','-an','-c:v','libx264','-pix_fmt','yuv420p','-preset','veryfast','-threads','2',folder/'signal.mp4'],check=True)
        pcm=array.array('h',[0])*1440000
        for second in (.5,10.5,20.5,29.5):
            for i in range(4800):
                pcm[int(second*48000)+i]=round(9000*math.sin(2*math.pi*660*i/48000))
        if sys.byteorder!='little':pcm.byteswap()
        with wave.open(str(folder/'pulses.wav'),'wb') as f:
            f.setnchannels(1); f.setsampwidth(2); f.setframerate(48000); f.writeframes(pcm.tobytes())
    else:
        text=(root/'example/index.html').read_text()
        target.write_text(re.sub('src="[^"]+gsap.min.js"','src="gsap.min.js"',text))
    shutil.copyfile(root/'node_modules/gsap/dist/gsap.min.js',folder/'gsap.min.js')
    return target
def pulses(file):
    data=array.array('h',subprocess.check_output(['ffmpeg','-v','error','-i',file,'-map','0:a:0','-ar','48000','-ac','1','-f','s16le','pipe:1']))
    if sys.byteorder!='little':data.byteswap()
    times=[]
    for i in range(0,len(data),48):
        if max(map(abs,data[i:i+48]))>=800 and (not times or i/48000-times[-1]>.3):times.append(i/48000)
    if len(times)!=4 or any(abs(a-b)>1/30 for a,b in zip(times,[.5,10.5,20.5,29.5])):raise ValueError('Audio pulse drift '+str(times))
    return times
def measure(args):
    start=time.perf_counter()
    r=subprocess.run(args,capture_output=True,timeout=260)
    if r.returncode:raise RuntimeError(' '.join(map(str,args))+'\n'+(r.stdout+r.stderr).decode(errors='replace')[-2500:])
    return time.perf_counter()-start
def info(file):
    return json.loads(subprocess.check_output(["ffprobe","-v","error","-of","json","-show_entries","stream=codec_name,width,height,nb_frames,r_frame_rate",file]))['streams']
def quality(a,b):
    report=subprocess.run(['ffmpeg','-hide_banner','-i',a,'-i',b,'-lavfi','[0:v]split=2[a][b];[1:v]split=2[c][d];[a][c]ssim;[b][d]psnr','-f','null','-'],capture_output=True,text=True,check=True).stderr
    psnr=re.search(r'average:([.0-9]+|inf)',report)[1]
    return {'ssim':float(re.search(r'All:([.0-9]+)',report)[1]),'psnr':float(psnr) if psnr!='inf' else 'exact'}
def compare(inspect_pair=None):
    with tempfile.TemporaryDirectory() as d:
        tmp=Path(d)
        demo=tmp/'demo'
        demo.mkdir()
        entry=fixture(demo,case)
        if not 1<=runs<=10:raise ValueError('Choose 1-10 runs')
        version=subprocess.check_output([stock,'--version'],text=True).strip()
        sound={}
        stock_cmd=[stock,'render',demo,'--workers',workers,'--fps','30','--crf','17','--quiet']
        if os.getenv('HFZ_STOCK_SOFTWARE')=='1':stock_cmd.append('--no-browser-gpu')
        tasks={'stock':stock_cmd+['-o'],'hfz':['node',root/'src/cli.mjs',entry,'render']}
        if gpu:tasks['gpu']=tasks['hfz']+['--backend',gpu,'--hardware']
        values={k:[] for k in tasks}
        for i in range(runs):
            order=list(tasks)
            shift=i%len(order)
            files={k:tmp/f"{k}{i}.mp4" for k in tasks}
            for key in order[shift:]+order[:shift]:
                args=tasks[key]+[files[key]]
                if key!='stock':args+=['30','--crf','17']
                values[key].append(measure(args))
                print(case,i+1,key,round(values[key][-1],3),file=sys.stderr,flush=True)
            streams=info(files['stock'])
            spec=(1080,1920,'900') if case=='portrait' else (1280,720,'120')
            for key,file in files.items():
                tracks=info(file)
                video=next(t for t in tracks if t.get('width'))
                if (video['width'],video['height'],video.get('nb_frames'))!=spec or video['codec_name']!='h264' or video['r_frame_rate']!='30/1':raise ValueError('Unexpected video '+str(tracks))
                if case=='portrait':
                    if len(tracks)!=2 or not any(t.get('codec_name')=='aac' for t in tracks):raise ValueError('Missing AAC')
                    sound[key]=pulses(file)
                elif len(tracks)!=1:raise ValueError('Unexpected tracks')
        med={k:statistics.median(v) for k,v in values.items()}
        fidelity={k:quality(files['stock'],f) for k,f in files.items() if k!='stock'}
        if gpu:fidelity['gpu_vs_rattle']=quality(files['hfz'],files['gpu'])
        if inspect_pair:
            for name in files:
                if name!='stock':
                    inspect_pair(name, files['stock'], files[name])
        return dict(times=values,medians=med,median_ratio=med['stock']/med['hfz'],ratios={k:med['stock']/v for k,v in med.items()},
                    scenario=case,stock_version=version,pulse_seconds=sound,streams=streams,ssim=fidelity['hfz']['ssim'],fidelity=fidelity,bytes_by_engine={k:f.stat().st_size for k,f in files.items()},
                    fixture_sha256=hashlib.sha256(entry.read_bytes()).hexdigest(),stock_workers=workers,
                    no_browser_gpu=os.getenv('HFZ_STOCK_SOFTWARE')=='1',gpu_backend=gpu)
if __name__=='__main__':print(json.dumps(compare(),indent=2))
