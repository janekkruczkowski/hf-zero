"""Probe the HTML -> glTF -> Rattle path with a real animated material and video."""
from pathlib import Path
import tempfile,subprocess,shutil,os,json
root=Path(__file__).resolve().parents[1]
env=dict(os.environ)
env.setdefault('HFZ_ENGINE',str(root/'build/hfz-linux-x86_64'))
with tempfile.TemporaryDirectory() as work:
    d=Path(work)
    shutil.copyfile(root/'build/reference/tools/three_pbr/fixtures/BoxTextured.glb',d/'box.glb')
    def pictures(cfg,name):
        (d/'scene.json').write_text(json.dumps(cfg))
        (d/'index.html').write_text('<main data-composition-id="3d" data-duration="1" data-no-timeline data-width="96" data-height="96"><hf-layer data-kind="gltf" data-scene="scene.json" src="box.glb"></hf-layer></main>')
        file=d/(name+'.rgba')
        subprocess.run(['node',root/'src/cli.mjs',d/'index.html','raw',file,'2'],env=env,check=True,timeout=90)
        data=file.read_bytes()
        assert len(data)==96*96*4*2
        return data[:96*96*4],data[96*96*4:]
    lights=[{'direction':[.2,1,.4],'color':[1,1,1]},{'kind':'point','position':[1,1,2],'color':[.4,.4,.4]}]
    material={'roughness':.8,'metallic':.25,'baseColor':[.7,.7,.7,1],'emissive':{'keyframes':[{'time':0,'value':[.9,0,0]},{'time':.5,'value':[0,0,.9]}]}}
    a,b=pictures({'shading':'pbr','materials':{'0':material},'lights':lights,'shadow':{'size':128,'bias':.002},'camera':{'yaw_deg':24}},'color')
    assert a!=b and sum(a[::4])>sum(b[::4]) and sum(a[2::4])<sum(b[2::4])
    print('OK PBR, two lights, shadow map, animated emissive')
    raw=(bytes((255,10,5))*16**2+bytes((0,35,255))*16**2)
    subprocess.run(['ffmpeg','-v','error','-f','rawvideo','-pix_fmt','rgb24','-s','16x16','-r','2','-i','pipe:0','-c:v','ffv1',d/'palette.mkv'],input=raw,check=True)
    a,b=pictures({'shading':'unlit','textures':{'0':{'kind':'video','src':'palette.mkv','width':16,'height':16}}},'video')
    assert a!=b and sum(a[::4])>sum(b[::4]) and sum(a[2::4])<sum(b[2::4])
    print('OK material-indexed video texture and source clock')
