"""Build Linux renderer on a short-lived CPU-only worker, not on the paid GPU."""
from pathlib import Path
import modal
app=modal.App("hfzero-wgpu-builder")
root=Path(__file__).resolve().parent.parent.parent
image=(modal.Image.from_registry("rust:1.93-bookworm",add_python="3.12")
       .add_local_file(root/'gpu/Cargo.toml','/opt/hfz/gpu/Cargo.toml',copy=True)
       .add_local_file(root/'gpu/Cargo.lock','/opt/hfz/gpu/Cargo.lock',copy=True)
       .run_commands("cd /opt/hfz/gpu && mkdir src && echo 'fn main(){}' >src/main.rs && cargo fetch --target x86_64-unknown-linux-gnu --locked")
       .add_local_dir(root/"gpu/src","/opt/hfz/gpu/src"))
@app.function(image=image,cpu=6,memory=8192,max_containers=1,retries=0,timeout=650)
def compile_gpu():
    import os,subprocess,hashlib
    env=dict(os.environ,CARGO_TARGET_DIR='/tmp/target')
    p=subprocess.run(['cargo','build','--release','--locked','--offline','-j','5'],cwd='/opt/hfz/gpu',env=env,text=True,capture_output=True)
    if p.returncode:raise RuntimeError((p.stdout+p.stderr)[-2000:])
    data=Path('/tmp/target/release/hfz-gpu').read_bytes()
    print('Linux ELF',hashlib.sha256(data).hexdigest())
    return data
@app.local_entrypoint()
def main():
    import hashlib
    data=compile_gpu.remote()
    assert data[:4]==b'\x7fELF'
    file=root/'build/hfz-gpu-linux-x86_64'
    file.write_bytes(data)
    file.chmod(0o755)
    print(len(data),hashlib.sha256(data).hexdigest())
