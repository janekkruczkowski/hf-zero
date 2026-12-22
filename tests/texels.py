"""Independent pixel oracle for integral textured translations in HFZ1."""
from pathlib import Path
import os, math, random, struct, subprocess
from tempfile import TemporaryFile

def words(*v):
    return struct.pack('<'+'I'*len(v),*v)

rng=random.Random(8023371)
w,h,frames=53,31,300
tex_w,tex_h=33,23
program=bytearray(words(0x315a4648,w,h,frames))
expected=bytearray()
for f in range(frames):
    tex=bytearray()
    for j in range(tex_w*tex_h):
        alpha=255 if f%3==0 else 0 if f%7==0 else rng.choice((0,0,1,33,128,254,255,255))
        tex.extend((rng.randrange(256),rng.randrange(256),rng.randrange(256),alpha))
    program+=words(6,1) if f else words(1,tex_w,tex_h)
    program+=tex
    canvas=bytearray(w*h*4)
    if f%3!=1:
        color=bytes([42,101,(f*37)%256,255])
        program+=words(4)+color
        canvas[:]=color*(w*h)
    if f%13==0:
        program+=words(3)
        expected+=canvas
        continue
    x,y=rng.randrange(-tex_w+1,w),rng.randrange(-tex_h+1,h)
    x0,y0=max(0,x),max(0,y)
    x1,y1=min(w,x+tex_w),min(h,y+tex_h)
    alpha=rng.choice((0,1,29,128,193,254,255,255,255))
    radius=rng.choice((0,0,.125,1,3.25,7.875,11,11.5))
    program+=words(13,x0,y0,x1,y1,tex_w<<16,tex_h<<16,int(radius*65536),alpha,0,1,
                   (x0-x)*65536+32768,(y0-y)*65536+32768,65536,0,0,65536)
    for py in range(y0,y1):
        for px in range(x0,x1):
            u,v=px-x,py-y
            dx=max(0,radius-min(u+.5,tex_w-u-.5))
            dy=max(0,radius-min(v+.5,tex_h-v-.5))
            coverage=1 if not (dx and dy) else max(0,min(1,radius+.5-math.hypot(dx,dy)))
            level=int(coverage*alpha+.5)
            src=4*(v*tex_w+u)
            dst=4*(py*w+px)
            a=(tex[src+3]*level+127)//255
            for k in range(3):
                canvas[dst+k]=(tex[src+k]*a+canvas[dst+k]*(255-a)+127)//255
            canvas[dst+3]=a+(canvas[dst+3]*(255-a)+127)//255
    program+=words(3)
    expected+=canvas
bin=os.getenv('HFZ_ENGINE',str(Path('build/hfz-portable.exe' if os.name=='nt' else 'build/hfz-portable')))
with TemporaryFile() as source:
    source.write(program)
    source.seek(0)
    actual=subprocess.check_output([bin],stdin=source,timeout=60)
assert len(actual)==len(expected)
if actual!=expected:
    i=next(i for i,(a,b) in enumerate(zip(actual,expected)) if a!=b)
    raise ValueError(f'Unexpected pixel at byte {i} of frame {i//(4*w*h)}: {actual[i]} vs {expected[i]}')
print('OK 300 frames, clipped opaque and translucent texels, fractional-radius edges and frame clears')
