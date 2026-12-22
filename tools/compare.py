"""Compare full RGBA streams across engines on identical prepared input."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import statistics
import struct
import subprocess
import time


def replay(binary, scene, repeats):
    timings = []
    with scene.open("rb", buffering=0) as src:
        magic, w, h, frames = struct.unpack("<4sIII", src.read(16))
        if magic != b"HFZ1":
            raise ValueError("Bad magic")
        src.seek(0)
        with subprocess.Popen([binary], stdin=src, stdout=subprocess.PIPE) as p:
            digest = hashlib.sha256()
            count = 0
            while chunk := p.stdout.read(1024*1024):
                digest.update(chunk)
                count += len(chunk)
            if p.wait() or count != 4*w*h*frames:
                raise RuntimeError("Renderer failed or returned the wrong frame count")
        for _ in range(repeats):
            src.seek(0)
            start = time.perf_counter()
            subprocess.run([binary], stdin=src, stdout=subprocess.DEVNULL, check=True)
            timings.append(time.perf_counter() - start)
        return dict(engine=Path(binary).name, binary_bytes=os.stat(binary).st_size,
                    width=w, height=h, frames=frames, rgba_sha256=digest.hexdigest(),
                    seconds=timings, median_fps=frames/statistics.median(timings))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("scene", type=Path)
    parser.add_argument("binaries", nargs="+")
    parser.add_argument("--repeats", type=int, default=3)
    args = parser.parse_args()
    if args.repeats < 1:
        parser.error("Expected positive repetitions")
    rows = [replay(b, args.scene, args.repeats) for b in args.binaries]
    print(json.dumps(rows, indent=2))
    if len({r["rgba_sha256"] for r in rows}) != 1:
        raise SystemExit("Raw frame mismatch")
