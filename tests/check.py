import os
from pathlib import Path
import json
import subprocess
from tempfile import TemporaryDirectory


def run(*args):
    return subprocess.check_output(args, timeout=90)


def pixels(file):
    return run("ffmpeg", "-v", "error", "-i", file, "-pix_fmt", "rgb24", "-f", "rawvideo", "-")


with TemporaryDirectory() as tmp:
    directory = Path(tmp)
    html = directory / "index.html"
    html.write_text("""<main data-composition-id="a" data-width="64" data-height="32" data-duration="2"
      style="background:#102030">
      <div id="box" class="clip" data-start=".5" data-duration="1"
           style="position:absolute;width:16px;height:16px;background:#fff"></div>
      </main>
      <script>window.__timelines.a=gsap.timeline({paused:true}).to('#box',{x:32,duration:2,ease:'none'})</script>""")
    binary = ["node", "src/cli.mjs" if os.getenv("HFZ_ENGINE") else "tools/portable.mjs"]
    for i, (t, left) in enumerate([("0", None), (".5", 8), ("1", 16), ("1.5", None), ("1", 16)]):
        png = directory / f"{i}.png"
        run(*binary, html, "still", png, t)
        bg = bytes.fromhex("102030")
        row = bg * 64 if left is None else bg * left + b'\xff'*48 + bg*(48-left)
        assert pixels(png) == row*16 + bg*1024, t
    video = directory / "out.mp4"
    run(*binary, html, "render", video, "10")
    meta = json.loads(run("ffprobe", "-v", "error", "-show_streams", "-of", "json", video))["streams"][0]
    assert (meta["nb_frames"], meta["codec_name"], float(meta["duration"])) == ("20", "h264", 2)
    rgb = pixels(video)
    for i in range(20):
        offset = (i*32*64 + 8*64 + int(i*1.6)+8)*3
        assert (rgb[offset]>200) == (5<=i<15), i
    html.write_text(html.read_text().replace('background:#102030','display:table'))
    result = subprocess.run([*binary, html, "check"], capture_output=True)
    assert result.returncode and b'Unsupported display' in result.stderr
    print("OK: pixel positions, clip boundaries, repeated seek, H.264 frames, unsupported CSS")

    import array
    run("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", directory/"tone.wav")
    html.write_text(html.read_text().replace("display:table","background:#102030").replace("</main>", """
    <audio id="tone" src="tone.wav" data-start=".5" data-duration=".5" data-volume=".5"></audio>
    <audio id="later" src="tone.wav" data-start="1.5" data-duration=".25"></audio></main>"""))
    mixed = directory/"mix.mp4"
    run(*binary, html, "render", mixed, "10")
    samples = array.array("h", run("ffmpeg", "-v", "error", "-i", mixed, "-ar", "8000", "-f", "s16le", "-"))
    assert len(samples)>=15990
    assert max(samples[:3000])<50 and max(samples[4500:7500])>1500
    assert max(samples[9000:11000])<50 and max(samples[12500:13500])>3000
    print("OK: AAC mix, delay, volume and trim")

    scene = directory / "demo.hfz"
    run(*binary,"example/index.html","compile",scene,"2")
    import struct
    program=scene.read_bytes()
    assert struct.unpack_from("<4sIII",program) == (b"HFZ1",1280,720,8)
    engine=os.getenv("HFZ_ENGINE", "build/hfz-portable.exe" if os.name=="nt" else "build/hfz-portable")
    # Avoid a pair of simultaneously backpressured pipes on sandbox kernels.
    # Feed the exact HFZ1 file that was just checked.
    with scene.open("rb") as source:
        raw=subprocess.check_output([engine],stdin=source,timeout=60)
    stride=1280*720*4
    assert len(raw)==8*stride
    # At 2s the progress line covers only the first half.
    for x,col in [(100,"c4ff52ff"),(1000,"404940ff")]:
        pos=4*stride+(585*1280+x)*4
        assert raw[pos:pos+4].hex()==col
    assert raw[:stride]!=raw[4*stride:5*stride]
    print("OK: standalone HFZ1 replay, GSAP progress and texture stream")

    (directory / "scene.html").write_text("""<template>
    <style>#root {position:absolute;inset:0;background:var(--bg)}</style>
    <div id="root" data-composition-id="child" data-width="64" data-height="32">
      <div id="item" style="width:8px;height:8px;background:#fff"></div>
      <svg width="8" height="8" style="left:40px;top:16px" xmlns="http://www.w3.org/2000/svg">
        <path d="M0 0H8V8H0Z" fill="#00ff00"/>
      </svg>
    </div>
    <script>window.__timelines.child=gsap.timeline({paused:true}).to('#item',{x:16,duration:1,ease:'none'})</script>
    </template>""")
    html.write_text("""<main data-composition-id="parent" data-width="64" data-height="32"
       data-duration="3" data-no-timeline style="background:#000">
       <div data-composition-src="scene.html" data-composition-id="child"
        data-start="1" data-duration="1" data-variable-values='{"bg":"#ff0000"}'></div>
    </main>""")
    for sec in ["0","1.5","2"]:
        png=directory/f"child-{sec}.png"
        run(*binary,html,"still",png,sec)
        data=pixels(png)
        if sec=="1.5":
            assert data[0:3]==bytes.fromhex("ff0000")
            assert data[24:27]==bytes.fromhex("ffffff")
            i=3*(18*64+42)
            assert data[i:i+3]==bytes.fromhex("00ff00")
        else:
            assert not any(data)
    print("OK: nested scene, independent clock, variables, inline SVG")

    html.write_text("""<main data-composition-id="video" data-width="64" data-height="32"
      data-duration="1" data-no-timeline style="background:#000">
      <video id="movie" muted src="out.mp4" data-start="0.1" data-media-start="0.3"
       data-duration="0.7" style="width:64px;height:32px;object-fit:cover"></video>
    </main>""")
    movie=directory/"video.mp4"
    run(*binary,html,"render",movie,"10")
    decoded=pixels(movie)
    assert len(decoded)==10*64*32*3
    for i in range(10):
        row=(i*32+5)*64*3
        assert (max(decoded[row:row+64*3])>200)==(3<=i<8), i
    print("OK: decoded video trim, texture updates and clip window")

    html.write_text("""<div data-no-timeline data-composition-id="gradient" data-width="64" data-height="32"
    data-duration="1" style="background:linear-gradient(90deg, #ff0000, rgb(0,0,255) 100%)"></div>""")
    frame=directory/"gradient.png"
    run(*binary,html,"still",frame)
    row=pixels(frame)[:64*3]
    assert row[0]>245 and row[2]<10 and row[-1]>245 and row[-3]<10
    print("OK: gradient color stops")

    html.write_text("""<main data-composition-id="grid" data-no-timeline data-width="64"
       data-height="32" data-duration="1" style="background:#fff;display:grid;grid-template-columns:repeat(2, 1fr);gap:8px">
       <div style="background:#ff0000;box-shadow:3px 0 0 #000"></div>
       <div style="background:#00ff00"></div></main>""")
    frame=directory/"grid.png"
    run(*binary,html,"still",frame)
    row=pixels(frame)[64*3*12:64*3*13]
    assert row[:3]==bytes.fromhex("ff0000") and row[87:90]==bytes(3)
    assert row[96:99]==bytes.fromhex("ffffff") and row[-3:]==bytes.fromhex("00ff00")
    print("OK: grid placement, gap and box shadow")
