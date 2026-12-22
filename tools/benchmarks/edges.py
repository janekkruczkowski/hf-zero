"""Locate large luma differences near sharp edges in a measured pair of videos.

Run frames.py first. Requires NumPy and FFmpeg. Input order is significant.
"""
import argparse
from contextlib import contextmanager, ExitStack
import csv
import hashlib
import json
from pathlib import Path
import subprocess

import numpy as np


@contextmanager
def frames(path, shape):
    proc = subprocess.Popen(
        ['ffmpeg', '-v', 'error', '-xerror', '-i', path, '-map', '0:v:0',
         '-vf', 'extractplanes=y', '-pix_fmt', 'gray', '-fps_mode', 'passthrough',
         '-an', '-f', 'rawvideo', 'pipe:1'], stdout=subprocess.PIPE)
    size = shape[0] * shape[1]

    def read():
        data = proc.stdout.read(size)
        if len(data) != size:
            raise ValueError('Missing or truncated frame')
        return np.frombuffer(data, dtype=np.uint8).reshape(shape).astype(np.int16)

    try:
        yield read
        if proc.stdout.read(1) or proc.wait() != 0:
            raise ValueError('Unexpected frame count or decoder failure')
    finally:
        proc.stdout.close()
        if proc.poll() is None:
            proc.kill()
        proc.wait()


def edge_band(x):
    # Mark both sides of each 4-neighbour step in the reference image.
    mask = np.zeros(x.shape, dtype=bool)
    horizontal = np.abs(np.diff(x, axis=1)) >= 30
    vertical = np.abs(np.diff(x, axis=0)) >= 30
    mask[:, :-1] |= horizontal
    mask[:, 1:] |= horizontal
    mask[:-1] |= vertical
    mask[1:] |= vertical
    # Extend two pixels in each direction without wrapping at the border.
    wide = mask.copy()
    for r in (1, 2):
        wide[:-r] |= mask[r:]
        wide[r:] |= mask[:-r]
    target = wide.copy()
    for r in (1, 2):
        target[:, :-r] |= wide[:, r:]
        target[:, r:] |= wide[:, :-r]
    return target


def analyze(reference, candidate, directory):
    info = json.loads((directory / 'metrics.json').read_text())
    shape = (info['reference']['height'], info['reference']['width'])
    hashes = [hashlib.sha256(p.read_bytes()).hexdigest() for p in (reference, candidate)]
    if not info['samePts'] or hashes != info['sha256']:
        raise ValueError('Pass the same ordered pair of files as frames.py')
    rows = []
    with ExitStack() as stack:
        scores = csv.DictReader(stack.enter_context((directory / 'frames.csv').open()))
        ref, fast = [stack.enter_context(frames(p, shape)) for p in (reference, candidate)]
        for i, sample in enumerate(scores):
            x = ref()
            delta = np.abs(x - fast())
            bad = delta >= 16
            if (i != int(sample['frame']) or
                    abs(float(np.mean(bad)) * 100 - float(sample['pctY16'])) > .0005 or
                    abs(float(np.mean(delta)) - float(sample['meanAbsY'])) > .002):
                raise ValueError('Disagreement with FFmpeg on frame ' + str(i))
            band = edge_band(x)
            rows.append([i, int(bad.sum()), int(band.sum()), int((band & bad).sum())])
    if not rows or len(rows) != info['frames']:
        raise ValueError('Incomplete series')
    pixels = len(rows) * shape[0] * shape[1]
    changed, area, near = np.asarray(rows, dtype=np.int64)[:, 1:].sum(axis=0).tolist()
    report = dict(frames=len(rows), pixels=pixels, changed=changed, edgeArea=area,
                  changedOnEdge=near, edgePercent=100 * area / pixels,
                  errorSharePercent=100 * near / changed if changed else None)
    with (directory / 'edges.csv').open('w', newline='') as f:
        out = csv.writer(f)
        out.writerow(['frame', 'diff16', 'edgeBand', 'diff16InBand'])
        out.writerows(rows)
    (directory / 'edges.json').write_text(json.dumps(report, indent=2) + '\n')
    print(report)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('reference', type=Path)
    parser.add_argument('candidate', type=Path)
    parser.add_argument('directory', type=Path)
    args = parser.parse_args()
    analyze(args.reference, args.candidate, args.directory)
