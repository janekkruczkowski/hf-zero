"""Attribute HFZ1 replay time to command groups in the portrait workload.

Modified streams are diagnostic only. Use --baseline to compare the complete
image stream byte for byte between the original engine and a candidate binary.
"""
from pathlib import Path
import sys,os,io,time,json,statistics,struct,hashlib,subprocess,argparse
from tempfile import TemporaryDirectory

root=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(root/'tools'))
from baseline import fixture

def layers(data):
    textures=[None]
    frame=0
    stream=io.BytesIO(data)
    magic,w,h,count=struct.unpack('<4sIII',stream.read(16))
    assert magic==b'HFZ1'
    def words(n):
        return struct.unpack('<'+'I'*n,stream.read(4*n))
    while frame<count:
        start=stream.tell()
        op=words(1)[0]
        if op==1:
            x,y=words(2)
            textures.append((x,y))
            stream.seek(4*x*y,1)
        elif op==6:
            x,y=textures[words(1)[0]]
            stream.seek(4*x*y,1)
        elif op in (2,13):
            cmd=words(16)
            x,y,X,Y,width,height,radius,alpha,color,idx,u,v,dx,dy,ex,ey=cmd
            if not idx:kind='shape'
            elif textures[idx]==(928,522): kind='video'
            else:kind='text'
            aligned=dx==ey==65536 and dy==ex==0 and u%65536==v%65536==32768 and (not idx or textures[idx]==(width/65536,height/65536))
            yield start,kind,aligned,(X-x)*(Y-y),op,(u,v,dx,dy,ex,ey)
        elif op==4:words(1)
        elif op in [3,5]:frame+=1
        elif op in [7,12]:pass
        elif op in [8,11]:words(2)
        elif op==9:words(words(1)[0]*2+1)
        elif op==10:words(20)
        elif op==14:words(5)
        else:raise ValueError(op)
    assert stream.tell()==len(data)

def timed(engine,target):
    with target.open('rb') as handle:
        start=time.perf_counter()
        subprocess.run([engine],stdin=handle,stdout=subprocess.DEVNULL,check=True)
        return time.perf_counter()-start

def digest(engine,target):
    sha=hashlib.sha256()
    with target.open('rb') as handle:
        proc=subprocess.Popen([engine],stdin=handle,stdout=subprocess.PIPE)
        while True:
            b=proc.stdout.read(1<<20)
            if not b:break
            sha.update(b)
        assert proc.wait()==0
    return sha.hexdigest()

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--engine',default=os.getenv('HFZ_ENGINE','build/hfz-portable'))
    parser.add_argument('--baseline')
    parser.add_argument('--report',default='build/profile.json')
    parser.add_argument('--frames',type=int,default=60)
    parser.add_argument('--runs',type=int,default=3)
    args=parser.parse_args()
    output={'frames':args.frames,'runs':args.runs,'engineSha256':hashlib.sha256(Path(args.engine).read_bytes()).hexdigest()}
    with TemporaryDirectory() as work:
        d=Path(work)
        entry=fixture(d,'portrait')
        file=d/'scene.hfz'
        start=time.perf_counter()
        subprocess.run(['node','src/cli.mjs',entry,'compile',file,'--start','2','--end',str(2+args.frames/30),'--json'],check=True)
        output['compile']=time.perf_counter()-start
        source=file.read_bytes()
        items=list(layers(source))
        report={}
        for kind in ['video','text','shape']:
            report[kind]={'pixels':sum(item[3] for item in items if item[1]==kind),'aligned':sum(item[3] for item in items if item[1]==kind and item[2])}
        print('Coverage',report,flush=True)
        output['layers']=report
        output['variants']={}
        for name,omitted in [('all',[]),('no-video',['video']),('no-text',['text']),('no-shapes',['shape']),('no-layers',['video','text','shape'])]:
            target=d/'sample.hfz'
            last=0
            with target.open('wb') as f:
                for start,kind,*_ in items:
                    if kind in omitted:
                        f.write(memoryview(source)[last:start]);last=start+68
                f.write(memoryview(source)[last:])
            seconds=[timed(args.engine,target) for _ in range(args.runs)]
            output['variants'][name]=statistics.median(seconds)
            print(name,seconds,flush=True)
        output['pixelsSha256']=digest(args.engine,file)
        if args.baseline:
            output['baselineSha256']=digest(args.baseline,file)
            output['samePixels']=output['pixelsSha256']==output['baselineSha256']
            if not output['samePixels']:raise RuntimeError('Changed output pixels')
    Path(args.report).write_text(json.dumps(output,indent=2)+'\n')
