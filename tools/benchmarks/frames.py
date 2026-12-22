"""Compare two complete MP4s on their original presentation timestamps.

Run locally. Requires FFmpeg/ffprobe with ssim, psnr and (unless --no-vmaf)
libvmaf. Optional --audio uses numpy. No resizing, retiming or frame skipping.
"""
import argparse
import csv
from fractions import Fraction
import hashlib
import json
import math
from pathlib import Path
import re
import statistics
import subprocess
import tempfile


def capture(*args):
    return subprocess.check_output(args, text=True)


def probe(path):
    data = json.loads(capture('ffprobe','-v','error','-select_streams','v:0','-show_entries',
        'stream=codec_name,pix_fmt,width,height,r_frame_rate,nb_frames,duration,time_base,color_range,color_space,start_time:frame=best_effort_timestamp',
        '-of','json',path))
    stream = data['streams'][0]
    pts = [int(f['best_effort_timestamp'])*Fraction(stream['time_base']) for f in data['frames']]
    if (not pts or (stream.get('nb_frames') and len(pts)!=int(stream['nb_frames']))
        or any(b<=a for a,b in zip(pts,pts[1:]))):
        raise ValueError('Incomplete frames or non-monotone presentation times')
    return stream,pts


def core(path):
    # Require URL-free, machine-readable numbers for every frame.
    return [dict(re.findall(r'([A-Za-z0-9_]+):([^\s]+)',line)) for line in path.read_text().splitlines()]


def read_metadata(file):
    return [float(s.split('=',1)[1]) for s in file.read_text().splitlines()
            if s.startswith('lavfi.signalstats.YAVG=')]


def analyze_audio(reference, test):
    import numpy as np
    sample_rate=16000
    def load(f):
        return np.frombuffer(subprocess.check_output(['ffmpeg','-v','error','-i',f,'-map','0:a:0',
            '-ac','1','-ar',str(sample_rate),'-f','f32le','pipe:1']),dtype='<f4').astype(np.float64)
    def corr(a,b):
        a,b=a-a.mean(),b-b.mean()
        norm=np.linalg.norm(a)*np.linalg.norm(b)
        return float(a@b/norm) if norm>1e-10 else None
    a,b=load(reference),load(test)
    n=min(len(a),len(b))
    result=dict(rate=sample_rate,referenceSamples=len(a),testSamples=len(b),durationDiffMs=(len(b)-len(a))*1000/sample_rate,
                alignedCorrelation=corr(a[:n],b[:n]),windows=[])
    # Compare windows across the track. Positive lag = the test audio is late.
    radius=min(sample_rate*2,n//6)
    d=min(radius//2,int(sample_rate*.25))
    for pos in np.linspace(radius+d,n-radius-d,5).astype(int):
        x=a[pos-radius:pos+radius]
        y=b[pos-radius-d:pos+radius+d]
        x=x-x.mean()
        if np.linalg.norm(x)<1e-4 or np.linalg.norm(y)<1e-4:
            continue
        size=1 << (len(x)+len(y)-2).bit_length()
        values=np.fft.irfft(np.fft.rfft(x[::-1],size)*np.fft.rfft(y,size),size)[len(x)-1:len(y)]
        energy=np.r_[0,np.cumsum(y*y)]
        sums=np.r_[0,np.cumsum(y)]
        norm=np.sqrt(np.maximum(1e-18,(energy[len(x):]-energy[:-len(x)])-
                                 (sums[len(x):]-sums[:-len(x)])**2/len(x)))
        i=int(np.argmax(values/norm))
        result['windows'].append(dict(center=float(pos/sample_rate), lagMs=(i-d)*1000/sample_rate,
                                      correlation=corr(x,y[i:i+len(x)])))
    return result


def compare(reference, candidate, directory, vmaf=True, audio=False):
    reference, candidate=reference.resolve(),candidate.resolve()
    directory=directory.resolve()
    a,at=probe(reference)
    b,bt=probe(candidate)
    if at!=bt or any(a.get(k)!=b.get(k) for k in ('width','height','pix_fmt','r_frame_rate')):
        raise ValueError('Unaligned streams. Fix the source clocks before computing scores')
    if a['pix_fmt']!='yuv420p':
        raise ValueError('This metric profile requires matching YUV 4:2:0 8-bit sources')
    directory.mkdir(exist_ok=True,parents=True)
    opt=":shortest=1:repeatlast=0"
    streams=4 if vmaf else 3
    split=';'.join(f'[{i}:v]split={streams}'+''.join(f'[{c}{n}]' for n in range(streams)) for i,c in enumerate(('d','r')))
    graph=split+(
        ';[d0][r0]ssim=stats_file=ssim.txt'+opt+
        ';[d1][r1]psnr=stats_file=psnr.txt'+opt+
        ';[d2][r2]blend=all_mode=difference'+opt+
        ',signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=mae.txt'
        ",lutyuv=y='if(gte(val,16),255,0)':u=128:v=128,signalstats"
        ',metadata=print:key=lavfi.signalstats.YAVG:file=over.txt')
    if vmaf:
        graph+=';[d3][r3]libvmaf=log_fmt=json:log_path=vmaf.json:n_threads=4:n_subsample=1:model=version=vmaf_v0.6.1'+opt
    with tempfile.TemporaryDirectory(dir=directory) as tmp:
        tmp=Path(tmp)
        # libvmaf requires the distorted input first and the reference second.
        subprocess.run(['ffmpeg','-v','error','-filter_complex_threads','3','-i',candidate,'-i',reference,
                        '-filter_complex',graph,'-an','-f','null','-'],cwd=tmp,check=True)
        s,p=core(tmp/'ssim.txt'),core(tmp/'psnr.txt')
        mae,over=read_metadata(tmp/'mae.txt'),read_metadata(tmp/'over.txt')
        scores=json.loads((tmp/'vmaf.json').read_text())['frames'] if vmaf else [None]*len(s)
        if not len(at)==len(s)==len(p)==len(mae)==len(over)==len(scores):
            raise ValueError('Incomplete metric series')
        rows=[]
        for i,t in enumerate(at):
            if int(s[i]['n'])!=i+1 or int(p[i]['n'])!=i+1 or (vmaf and scores[i]['frameNum']!=i):
                raise ValueError('Unexpected frame number')
            psnr=float(p[i]['psnr_avg'])
            rows.append(dict(frame=i,seconds=round(float(t),7),pts=str(t),
                  ssim=float(s[i]['All']),ssimY=float(s[i]['Y']),ssimU=float(s[i]['U']),ssimV=float(s[i]['V']),
                  psnrDb=psnr if math.isfinite(psnr) else 'inf',mse=float(p[i]['mse_avg']),
                  vmaf=float(scores[i]['metrics']['vmaf']) if vmaf else None,
                  meanAbsY=mae[i],pctY16=round(over[i]*100/255,6)))
    summary=dict(frames=len(rows),samePts=at==bt,reference=a,comparison=b,
                 sha256=[hashlib.sha256(f.read_bytes()).hexdigest() for f in (reference,candidate)],
                 ffmpeg=capture('ffmpeg','-version').splitlines()[0],
                 vmafModel='vmaf_v0.6.1' if vmaf else None)
    for k in ('ssim','ssimY','vmaf','meanAbsY','pctY16'):
        if rows[0][k] is None:continue
        vs=sorted(row[k] for row in rows)
        worst=max if k in ('meanAbsY','pctY16') else min
        summary[k]=dict(mean=statistics.fmean(vs),median=statistics.median(vs),minimum=vs[0],
                        maximum=vs[-1],p05=vs[math.ceil(.05*len(vs))-1],p95=vs[math.ceil(.95*len(vs))-1],
                        worstFrame=worst(rows,key=lambda x:x[k])['frame'])
    mse=statistics.fmean(x['mse'] for x in rows)
    summary.update(psnrDb=10*math.log10(255**2/mse) if mse else 'inf',
                   ssimBelow={str(v):sum(x['ssim']<v for x in rows) for v in (.9,.95,.97,.99)})
    if audio:summary['audio']=analyze_audio(reference,candidate)
    with (directory/'frames.csv').open('w',newline='') as f:
        writer=csv.DictWriter(f,fieldnames=rows[0])
        writer.writeheader()
        writer.writerows(rows)
    (directory/'metrics.json').write_text(json.dumps(summary,indent=2,allow_nan=False)+'\n')
    print(json.dumps({k:summary.get(k) for k in ['frames','samePts','ssim','psnrDb','vmaf','meanAbsY','audio']},indent=2))


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('reference',type=Path)
    parser.add_argument('candidate',type=Path)
    parser.add_argument('directory',type=Path)
    parser.add_argument('--no-vmaf',action='store_true')
    parser.add_argument('--audio',action='store_true')
    args=parser.parse_args()
    compare(args.reference,args.candidate,args.directory,not args.no_vmaf,args.audio)
