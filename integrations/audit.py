import sys, json
from pathlib import Path
root=Path(__file__).resolve().parents[1]/"build/reference"
if not root.is_dir():
    raise SystemExit("Run pnpm extensions:fetch and install numpy + Pillow")
sys.path.insert(0,str(root/"tools"))
from director.perceptual_audit import audit_video,diff_frames

mode,source,*extra=sys.argv[1:]
if mode in ("analyze","waveform"):
    sys.path.insert(0,str(root/"tools/av_sync"))
    from av_sync import analyze_audio
    data=analyze_audio(source,fps=float(extra[0]),use_cache=False)
    if mode=="waveform":
        frames=data["frames"]
        data=dict(waveform=[f["peak"] for f in frames],bands=[[f[k] for k in ("sub_bass","low_mid","vocal_mid","presence_air")] for f in frames],
                  beats=[f["time"] for f in frames if f["is_beat"]],hop=1/data["fps"],bpm=data["bpm"],integratedLufs=data["integratedLufs"],engine=data["simd"])
elif mode=="diff":
    data=diff_frames(source,extra[0],heatmap_out=extra[1] if len(extra)>1 else None)
elif mode=="audit":
    data=audit_video(video_path=source)
elif mode=="heal":
    from director.self_heal import self_heal_rscene
    dest=Path(extra[0])
    if dest.exists() or Path(source).suffix!='.rscene':
        raise ValueError('Expected a .rscene source and an unused destination')
    data=self_heal_rscene(scene_path=source,out_rscene=dest,binary=root/"build/remotion-rattle")
else:
    raise ValueError(mode)
print(json.dumps(data,default=str))
