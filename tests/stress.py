"""Long-running raw replay, no disk-sized output or external footage."""
import argparse
import hashlib
import json
import os
import struct
import subprocess
import sys
import tempfile
import time
from pathlib import Path

def packet(*words):
    return struct.pack('<'+'I'*len(words), *words)

def scene(w,h,n):
    data=bytearray(packet(0x315a4648,w,h,n))
    for i in range(n):
        x,y=20+(i*17)%(w-300),20+(i*5)%(h-200)
        data+=packet(4,0xff342411,13,x,y,x+240,y+120,240<<16,120<<16,16<<16,255,
                     0xff50ffcd,0,32768,32768,65536,0,0,65536,3)
    return data

def test(binary,w,h,frames):
    with tempfile.TemporaryFile() as source:
        source.write(scene(w,h,2))
        source.seek(0)
        raw=subprocess.check_output([binary],stdin=source,timeout=90)
    stride=w*h*4
    assert len(raw)==2*stride
    for i in (0,1):
        pixel=lambda x,y: raw[i*stride+(w*y+x)*4:i*stride+(w*y+x+1)*4]
        assert pixel(1,1)==bytes.fromhex('112434ff')
        assert pixel(24,70)==bytes.fromhex('cdff50ff' if i==0 else '112434ff')
        assert pixel(110,75)==bytes.fromhex('cdff50ff')
    digest=hashlib.sha256(raw).hexdigest()
    del raw
    with tempfile.TemporaryFile() as tmp:
        tmp.write(scene(w,h,frames))
        tmp.seek(0)
        start=time.monotonic()
        # After fork on Linux, ru_maxrss can include the Python parent's
        # earlier sampling buffers. Use a tiny GNU time process as the parent
        # of the measured binary and read the child's MaxRSS in KiB.
        timed=sys.platform=='linux' and Path('/usr/bin/time').exists()
        metrics=tempfile.TemporaryFile() if timed else None
        if timed:
            subprocess.run(['/usr/bin/time','-f','%M',binary],stdin=tmp,stdout=subprocess.DEVNULL,stderr=metrics,check=True)
            metrics.seek(0)
            peak=int(metrics.read().splitlines()[-1])*1024
            metrics.close()
        elif sys.platform!='linux' and hasattr(os,'wait4'):
            p=subprocess.Popen([binary],stdin=tmp,stdout=subprocess.DEVNULL)
            pid,status,usage=os.wait4(p.pid,0)
            p.returncode=os.waitstatus_to_exitcode(status)
            assert p.returncode==0,p.returncode
            peak=usage.ru_maxrss*(1 if sys.platform=='darwin' else 1024)
        else:
            subprocess.run([binary],stdin=tmp,stdout=subprocess.DEVNULL,timeout=360,check=True)
            peak=None
        seconds=time.monotonic()-start
    return dict(width=w,height=h,frames=frames,seconds=round(seconds,3),fps=round(frames/seconds,2),
                peak_rss_bytes=peak,raw_bytes=stride*frames,first_two_sha256=digest)

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--frames',type=int,default=900)
    parser.add_argument('--engine',default=os.environ.get('HFZ_ENGINE','build/hfz-portable'))
    parser.add_argument('--report',default='build/stress.json')
    args=parser.parse_args()
    assert 2<=args.frames<=10000
    result=dict(sha256=hashlib.sha256(Path(args.engine).read_bytes()).hexdigest(),cases=[])
    for size in [(1080,1920),(3840,2160)]:
        data=test(args.engine,*size,args.frames)
        result['cases'].append(data)
        print(json.dumps(data),flush=True)
    Path(args.report).write_text(json.dumps(result,indent=2)+'\n')
