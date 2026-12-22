from pathlib import Path
import tempfile,sys,os,asyncio
root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root/'sdk/python'))
import hfzero as hf
os.environ.setdefault('HFZ_ENGINE',str(root/'build/hfz-portable'))
with tempfile.TemporaryDirectory() as work:
    folder=Path(work)
    input=folder/'clip.html'
    input.write_text('<main data-composition-id="clip" data-fps="8" data-width="64" data-height="32" data-duration="1" data-no-timeline style="background:#3a67cc"></main>')
    assert hf.get_compositions(input)[0]['id']=='clip'
    assert hf.select_composition(input,'clip')['count']==8
    try:hf.select_composition(input,'missing')
    except hf.RenderError as error:assert 'Unknown composition' in str(error)
    else:raise AssertionError('missing id accepted')
    assert hf.render_still(input,frame=4).startswith(b'\x89PNG')
    assert hf.compile_scene(input).startswith(b'HFZ1')
    steps=[];frames=[]
    result=hf.render_frames(input,folder/'frames',frame_range=(2,6),on_progress=steps.append,on_frame=frames.append)
    assert result['count']==4 and [f['frame'] for f in frames]==[2,3,4,5]
    assert steps[0]['progress']==0 and steps[-1]['progress']==1
    assert hf.stitch_frames_to_video(folder/'frames',folder/'movie.mp4',fps=8)['frames']==4
    assert asyncio.run(hf.run_async(input,'inspect'))['id']=='clip'
    print('OK Python sync/async selection, errors, memory output, progress and stitch')
    import subprocess
    raw,w,h=hf.render_still_raw(input,frame=2)
    assert (w,h)==(64,32) and raw==bytes.fromhex('3a67cc')*(w*h)
    rgba,w,h=hf.render_still_raw(input,alpha=True)
    assert rgba==bytes.fromhex('3a67ccff')*(w*h)
    png=hf.encode_png(raw,w,h)
    assert subprocess.check_output(['ffmpeg','-v','error','-i','pipe:0','-f','rawvideo','-pix_fmt','rgb24','-'],input=png)==raw
    assert hf.parse_rscene_config("CONFIG 64 32 30 120\nCONFIG 1 0")['duration']==120
    hf.render_still_file(input,folder/'thumb.png',frame=3)
    assert (folder/'thumb.png').read_bytes().startswith(b'\x89PNG')
    assert hf.version()==hf.__version__
    c=hf.CancelSignal()
    assert not c.wait(.01)
    c.cancel()
    assert c.is_cancelled() and c.is_set() and c.aborted
    try:hf.inspect(input,cancel_signal=c)
    except hf.RenderCancelledError:pass
    else:raise AssertionError('accepted a cancelled render')
    c.reset()
    slow=folder/'slow.html'
    slow.write_text(input.read_text().replace('data-duration="1"','data-duration="60"').replace('</main>','<script>onFrame=()=>new Promise(r=>setTimeout(r,50))</script></main>'))
    for async_mode in [False,True]:
        target=folder/('cancelled-'+str(async_mode)+'.mp4')
        def stop(progress):
            if progress.get('renderedFrames',0)>0:c.cancel()
        try:
            if async_mode:asyncio.run(hf.run_async(slow,'render',target,cancel_signal=c,on_progress=stop))
            else:hf.render_media(slow,target,cancel_signal=c,on_progress=stop)
        except hf.RenderCancelledError:pass
        else:raise AssertionError('cancellation ignored')
        assert c.wait(.1) and not target.exists()
        c.reset()
    print('OK RGB24, RGBA, lossless PNG, config, version, sync and async cancellation')
