"""Differential and structural checks for the three independent Rattle image readers.
Requires Pillow for JPEG and GIF references. The PNG oracle is generated in memory.
"""
import io
import math
import os
import random
import struct
import subprocess
import sys
import time
import zlib
import json
from pathlib import Path

from PIL import Image, ImageDraw

binary = os.environ.get('HFZ_IMAGE', 'build/hfz-image-portable')
runs = dict(png=0, jpeg=0, gif=0, invalid=0)
psnr = []


def decode(data, magic, width=0, height=0, invalid=False):
    started = time.monotonic()
    payload = struct.pack('<I', len(data)) + data
    p = subprocess.run([binary], input=payload, timeout=45, capture_output=True)
    assert p.returncode == 0, (p.returncode, p.stderr[:200])
    elapsed = time.monotonic() - started
    raw = p.stdout
    if invalid:
        assert raw in [b'PNGF', b'JPGF', b'GIFF', b'BADF'], (raw[:16], len(data))
        runs['invalid'] += 1
        return
    assert raw.startswith(magic), (magic, raw[:16], len(data))
    w, h, frames = struct.unpack_from('<III', raw, 4)
    assert (w, h) == (width, height)
    return raw, frames, elapsed


def png_chunk(tag, data):
    return struct.pack('>I',len(data))+tag+data+struct.pack('>I',zlib.crc32(tag+data))


def packrow(seq, bits):
    if bits == 8:
        return bytes(seq)
    if bits == 16:
        return struct.pack('>'+'H'*len(seq), *seq)
    row = bytearray((len(seq)*bits+7)//8)
    for k, v in enumerate(seq):
        row[k*bits//8] |= v << (8 - bits - k*bits%8)
    return row


def paeth(a, b, c):
    return min([a, b, c], key=lambda v: abs(a+b-c-v))


def png(kind, bits, interlace, level, w=27, h=19):
    channels = {0:1,2:3,3:1,4:2,6:4}[kind]
    high = (1 << bits)-1
    pixels = [[(x*19 + y*13 + k*121 + (x*y*41) + (x*x*y*7)) & high
               for k in range(channels)] for y in range(h) for x in range(w)]
    header = struct.pack('>IIBBBBB',w,h,bits,kind,0,0,interlace)
    chunks = [png_chunk(b'IHDR', header)]
    if kind == 3:
        palette = [((i*29)%256,(i*97)%256,(i*51)%256,(i*12)%256) for i in range(1<<bits)]
        chunks += [png_chunk(b'PLTE', bytes(v for p in palette for v in p[:3])),
                   png_chunk(b'tRNS', bytes(p[3] for p in palette))]
    if kind in (0,2):
        chunks.append(png_chunk(b'tRNS', packrow(pixels[0],16)))
    expected=bytearray()
    for p in pixels:
        if kind==3:
            expected.extend(palette[p[0]])
        else:
            values=[x>>8 if bits==16 else x*255//high for x in p]
            expected.extend(values[:3] if kind in (2,6) else values[:1]*3)
            expected.append(values[-1] if kind in (4,6) else (0 if p==pixels[0] else 255))
    passes = [(0,0,8,8),(4,0,8,8),(0,4,4,8),(2,0,4,4),(0,2,2,4),(1,0,2,2),(0,1,1,2)] if interlace else [(0,0,1,1)]
    stride = (bits * channels+7)//8
    stream = bytearray()
    for x0,y0,dx,dy in passes:
        if x0>=w:continue
        previous=None
        for i,y in enumerate(range(y0,h,dy)):
            row = packrow([v for x in range(x0,w,dx) for v in pixels[y*w+x]],bits)
            ft=(i+level)%5
            stream.append(ft)
            for pos, value in enumerate(row):
                a=row[pos-stride] if pos>=stride else 0
                b=previous[pos] if previous else 0
                c=previous[pos-stride] if previous and pos>=stride else 0
                stream.append((value-[0,a,b,(a+b)//2,paeth(a,b,c)][ft])%256)
            previous=row
    packed=zlib.compress(stream,level)
    chunks.extend(png_chunk(b'IDAT',packed[i:i+101]) for i in range(0,len(packed),101))
    chunks.append(png_chunk(b'IEND',b''))
    data=b'\x89PNG\r\n\x1a\n'+b''.join(chunks)
    result,n,_=decode(data,b'PNGO',w,h)
    assert n==1 and result[16:]==expected,(kind,bits,interlace,level)
    runs['png']+=1
    return data


def jpeg(size,sub,mode,progressive,options):
    w,h=size
    rgb=bytes(v for y in range(h) for x in range(w) for v in ((x*17+y*2)&255,(x*3+y*13)&255,(x*5+y*7)&255))
    img=Image.frombytes('RGB',size,rgb).convert(mode)
    buf=io.BytesIO()
    img.save(buf,'JPEG',quality=91,subsampling=sub,progressive=progressive,**options)
    data=buf.getvalue()
    actual,n,elapsed=decode(data,b'JPG0',w,h)
    assert n==1 and len(actual)==w*h*4+20 and actual[16:20]==bytes(4)
    expected=Image.open(io.BytesIO(data)).convert('RGBA').tobytes()
    delta=[abs(a-b) for a,b in zip(actual[20:], expected)]
    mse=sum(d*d for d in delta)/(3*w*h)
    quality=10*math.log10(255**2/mse) if mse else 200
    psnr.append(quality)
    assert quality>60 and max(delta)<=4,(size,sub,mode,progressive,options,quality,max(delta))
    runs['jpeg']+=1
    if w>1000: print('OK full JPEG',w,h,round(quality,2),'dB',round(elapsed,3),'s')
    return data


def gif(interlace,disposal,colors):
    size=(57,41)
    frames=[]
    for i in range(5):
        img=Image.new('P',size,0)
        img.putpalette([c for n in range(colors) for c in ((n*117+i*27)&255,(n*73)&255,(n*5)&255)])
        draw=ImageDraw.Draw(img)
        for y in range(10,30):
            for x in range(5*i,5*i+25):
                draw.point((x,y),fill=1+(x*y+13*i)%(colors-1))
        frames.append(img)
    out=io.BytesIO()
    delays=[30,50,90,100,120]
    frames[0].save(out,format='GIF',save_all=True,append_images=frames[1:],duration=delays,loop=0,
        disposal=disposal,transparency=0,interlace=interlace,optimize=False)
    data=out.getvalue()
    expected=Image.open(io.BytesIO(data))
    actual,n,_=decode(data,b'GIF0',*size)
    assert n==expected.n_frames
    offset=16
    for i in range(n):
        expected.seek(i)
        a=expected.convert('RGBA').tobytes()
        assert struct.unpack_from('<I',actual,offset)[0]==expected.info['duration']//10
        b=actual[offset+8:offset+8+len(a)]
        assert len(a)==len(b)
        for j in range(0,len(a),4):
            if a[j+3]==b[j+3]==0:continue
            assert a[j:j+4]==b[j:j+4],(interlace,disposal,colors,i,j,a[j:j+4],b[j:j+4])
        offset+=8+len(a)
    assert offset==len(actual)
    runs['gif']+=1
    return data


for kind,depths in [(0,[1,2,4,8,16]),(2,[8,16]),(3,[1,2,4,8]),(4,[8,16]),(6,[8,16])]:
    for depth in depths:
        for inter in (0,1):
            for level in [0,1,6,9]:
                p=png(kind,depth,inter,level)
for w,h in [(1,1),(1,9),(3,1),(3,3)]:
    png(6,8,1,6,w,h)
print('OK',runs['png'],'PNG cases, all colors, depths, scanline filters, zlib levels and Adam7',flush=True)
for sub in [0,1,2]:
    for size in [(32,32),(47,31),(1,1),(123,45)]:
        for progressive in [False,True]:
            for opts in [{'optimize':True},{'restart_marker_blocks':2}]:
                j=jpeg(size,sub,'RGB',progressive,opts)
for mode in ['L','CMYK']:
    for progressive in [False,True]:jpeg((99,51),0,mode,progressive,{})
if '--full' in sys.argv:jpeg((1920,1080),2,'RGB',False,{})
print('OK',runs['jpeg'],'JPEG cases. Worst PSNR vs Pillow',round(min(psnr),3),'dB',flush=True)
for inter in [False,True]:
    for disp in [0,1,2,3]:
        for colors in [4,16,256]:g=gif(inter,disp,colors)
print('OK',runs['gif'],'animated GIF sequences and frame delays',flush=True)
for data in (p,j,g):
    for k in [5,12,len(data)//2,len(data)-1]:
        decode(data[:k],b'',invalid=True)
bad=bytearray(p)
bad[19]^=1
decode(bytes(bad),b'',invalid=True)
print('OK',runs['invalid'],'clean rejections of truncated files and bad checksum')
print(json.dumps({'cases':runs,'min_psnr':round(min(psnr),5)}))
