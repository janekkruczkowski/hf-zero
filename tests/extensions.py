"""Exercise optional engines through actual HyperFrames HTML, never via a mock."""
import os, subprocess, tempfile, pathlib, sys, json, shutil
from pathlib import Path
root=Path(__file__).resolve().parents[1]
ref=root/'build/reference'
env=os.environ.copy()
env.setdefault('HFZ_ENGINE',str(root/'build/hfz-portable'))
with tempfile.TemporaryDirectory() as work:
    d=Path(work)
    (d/'test.skia').write_text(json.dumps(dict(schema="skia-ir-v1",width=64,height=64,clear="#123456",commands=[dict(cmd="DrawCircle",cx=32,cy=32,r=22,paint=dict(color="#ee6699"))])))
    (d/'test.rscene').write_text("RSCENE\nCONFIG 64 64 30 30\nBG 0 30 20 30 40 100 80 60\n")
    (d/'test.tsx').write_text('''import React from 'react';
import {registerRoot,Composition,AbsoluteFill} from 'remotion';
const Test=()=> <AbsoluteFill style={{backgroundColor:"red"}}><div style={{width:20,height:30,backgroundColor:"blue"}}/></AbsoluteFill>;
registerRoot(()=> <Composition id="Test" component={Test} fps={30} width={64} height={64} durationInFrames={30}/>);''')
    (d/'leak.json').write_text('{"duration":1}')
    (d/'test.scene').write_text(json.dumps({'schema':'rattle-scene-ir/1','id':'sample','width':64,'height':64,'fps':30,'durationInFrames':30,'layers':[{'type':'Layer','directive':'BG','params':[0,30,20,30,40,100,80,60]}]}))
    cases={'scene-ir':'test.scene','tsx':'test.tsx','light-leak':'leak.json','lottie':'tools/lottie/fixtures/real/LottieLogo1.json','rive':'tools/rive/fixtures/coin.riv','skia':'test.skia','gltf':'tools/three_pbr/fixtures/BoxTextured.glb','rscene':'test.rscene','gpu':'test.rscene'}
    for mode in sys.argv[1:] or ['lottie','rive']:
        asset=Path(cases[mode])
        if (ref/asset).is_file():shutil.copyfile(ref/asset,d/asset.name)
        html=d/'index.html'
        kind='rscene' if mode=='gpu' else mode
        backend='gpu' if mode=='gpu' else os.environ.get('HFZ_LAYER_DRIVER','cpu')
        html.write_text(f'''<main data-composition-id="test" data-width="64" data-height="64" data-no-timeline data-duration="1" style="background:#010203"><hf-layer data-kind="{kind}" data-backend="{backend}" src="{asset.name}"></hf-layer></main>''')
        out=d/(mode+'.png')
        subprocess.run(['node',root/'src/cli.mjs',html,'still',out,'0.6'],env=env,check=True,timeout=90)
        rgb=subprocess.check_output(['ffmpeg','-v','error','-i',out,'-pix_fmt','rgb24','-f','rawvideo','-'])
        assert len(rgb)==64*64*3 and len(set(rgb[i:i+3] for i in range(0,len(rgb),3)))>1,mode
        print('OK',mode,flush=True)
