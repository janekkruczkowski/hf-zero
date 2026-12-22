"""Pinned optional render backends. One process per live layer, one request per sampled frame."""
import json,sys,struct,subprocess,re,shutil,tempfile
from pathlib import Path

root=Path(__file__).resolve().parents[1]/"build/reference"
if not (root/"LICENSE").exists():
    raise SystemExit("Missing extensions. Run pnpm extensions first.")
kind,filename,cfg=sys.argv[1:4]
opts=json.loads(cfg)
source=Path(filename)
sys.path[:0]=[str(root/"tools"/lib) for lib in ("light_leaks","transitions_extra","rive","lottie","skia_gpu","three_pbr","scene_ir")]
fps=opts["fps"]
if kind=="light-leak":
    from light_leaks import render_light_leak_rgba
    config=json.loads(source.read_text())
    width,height=opts["width"],opts["height"]
    def render(t):
        return render_light_leak_rgba(width,height,t*fps,config.get("duration",1)*fps,seed=config.get("seed",1),hue_shift_deg=config.get("hue",0),intensity=config.get("intensity",1))
elif kind=="lottie":
    from player import LottieAnimation
    anim=LottieAnimation(str(source),loop=opts["loop"])
    width,height=anim.width,anim.height
    def render(t):
        return anim.render_rgba(round(t*anim.fps*65536))
elif kind=="rive":
    from rive_runtime import RiveAnimation
    anim=RiveAnimation(str(source),animation=opts.get("animation"),artboard=opts.get("artboard"),loop=opts["loop"])
    width,height=anim.size
    def render(t):
        return anim.render_at_frame(t*anim.fps)
elif kind=="skia":
    from skia_ir import render_rgba
    dl=json.loads(source.read_text())
    width,height=dl["width"],dl["height"]
    def render(t):
        return render_rgba(dl,round(t*fps),fps,t).tobytes()
elif kind=="gltf":
    from three import layer
    width,height,render=layer(root,source,opts)
elif kind in ("rscene","scene-ir","tsx"):
    from PIL import Image
    asset_root=source.parent
    if kind=="scene-ir":
        from scene_ir import ir_to_rscene
        text=ir_to_rscene(json.loads(source.read_text()),asset_root=str(source.parent))[0]
    elif kind=="tsx":
        from gpu_rscene_runner import compile_tsx_to_rscene
        text,_=compile_tsx_to_rscene(source,comp_id=opts.get("composition"),props=opts.get("props"))
        # The TSX compiler emits absolute font paths. Copy only declared
        # project assets and installed fonts into an isolated asset directory.
        staging=tempfile.TemporaryDirectory()
        asset_root=Path(staging.name)
        staged={}
        def resource(match):
            filename=Path(match[2])
            if not filename.is_absolute():filename=source.parent/filename
            filename=filename.resolve(strict=True)
            if not filename.is_relative_to(source.parent) and not (
                match[1].startswith("FONT ") and filename.is_relative_to("/usr/share/fonts")
                and filename.suffix.lower() in (".ttf",".otf")
            ):raise ValueError("Unapproved asset outside the project")
            if filename not in staged:
                staged[filename]=str(len(staged))+filename.suffix
                shutil.copyfile(filename,asset_root/staged[filename])
            return match[1]+'"'+staged[filename]+'"'
        text=re.sub(r'(?m)^((?:FONT|IMG|IMG_MASK|SPRITE|AUDIO_FILE) [^"\n]*)"([^"]+)"',resource,text)
    else:
        text=source.read_text()
    text=re.sub(r'(?mi)^\s*RENDER\s+.*$', '',text)
    width,height,rate,count=map(int,re.search(r'(?m)^CONFIG\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)',text).groups())
    if opts.get("gpu"):
        from gpu_rscene_runner import get_renderer,parse_rscene
        renderer=get_renderer()
        scene=parse_rscene(text)
    def render(t):
        frame=min(count-1,int(t*rate+1e-6))
        if opts.get("gpu"):
            data,_=renderer.render_rscene_frame(scene,frame,asset_root=str(asset_root))
            return data.tobytes()
        buf=(text+f"\nRENDER raw {frame} {frame+1}\n").encode()
        data=subprocess.check_output([root/"build/remotion-rattle","--asset-root",asset_root],input=buf,timeout=120,cwd=asset_root)
        if len(data)!=width*height*3:raise ValueError("Bad scene length")
        return Image.frombytes("RGB",(width,height),data).convert("RGBA").tobytes()
else:
    raise ValueError("Unknown layer "+kind)
out=sys.stdout.buffer
out.write(struct.pack("<II",width,height))
out.flush()
for line in sys.stdin:
    data=render(float(line))
    if len(data)!=width*height*4:raise ValueError("Unexpected frame layout")
    out.write(data)
    out.flush()
