from pathlib import Path
import subprocess, sys, tempfile, os
root=Path(__file__).resolve().parents[1]
sys.path[:0]=[str(root/"build"),str(root/"sdk/python")]
import hfz_native,native
with tempfile.TemporaryDirectory() as tmp:
    html=Path(tmp)/'index.html'
    html.write_text('<div data-composition-id="ffi" data-no-timeline data-width="10" data-height="6" data-duration="1" style="background:#123456"></div>')
    packed=Path(tmp)/'test.hfz'
    subprocess.run(['node',root/'src/cli.mjs',html,'compile',packed,'3'],check=True)
    src=packed.read_bytes()
    expected=bytes.fromhex('123456ff')*60
    assert native.frame(src,1)==expected
    assert hfz_native.replay(src,1)==expected
    js='const a=require("./build/hfz.node");process.stdout.write(a.frame(require("fs").readFileSync(0),1))'
    assert subprocess.check_output(['node','-e',js],input=src,cwd=root)==expected
    print("OK: ctypes, PyO3 and Node N-API pixel parity")
