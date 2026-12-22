"""Run a bundled fixture locally and produce a pasteable, path-free GitHub report."""
import argparse
import contextlib
import io
import json
import os
from pathlib import Path
import platform
import re
import subprocess
import tempfile

import baseline
from benchmarks import frames


def version(value):
    match = re.fullmatch(r'v?(\d+\.\d+\.\d+)', value.strip())
    if not match:
        raise ValueError('Expected a numeric release version')
    return match[1]


def label(file):
    name = Path(file).name.lower()
    if name.endswith('.wasm'):
        return 'Wasm'
    if 'portable' in name:
        return 'Portable CPU'
    if name == 'hfz-linux-x86_64':
        return 'Rattle CPU'
    return 'Local CPU'


def report(result, scores, engine):
    source = version(result['stock_version'])
    hfz = version(json.loads((baseline.root / 'package.json').read_text())['version'])
    node = version(subprocess.check_output(['node', '-v'], text=True))
    system = {'Linux': 'Linux', 'Darwin': 'macOS', 'Windows': 'Windows'}.get(platform.system(), 'Other')
    arch = platform.machine().lower()
    if arch not in {'x86_64', 'amd64', 'aarch64', 'arm64', 'x64', 'i386', 'armv7l'}:
        arch = 'other'
    spec = next(track for track in result['streams'] if track.get('width'))
    info = f"{int(spec['width'])} × {int(spec['height'])}, {int(spec['nb_frames'])} frames"
    mode = 'software' if result['no_browser_gpu'] else 'automatic'
    lines = [
        f"### HF Zero {hfz} vs Hyperframes {source}",
        '',
        f"{system} {arch} · Node {node} · {result['scenario']} · {info} · 30 fps · H.264 CRF 17",
        f"Browser GPU {mode}, workers {result['stock_workers']}. Fixture HTML SHA-256 \u0060{result['fixture_sha256']}\u0060.",
        '',
        '| Renderer | Wall time in seconds | Median | Time ratio | Mean SSIM | Lowest SSIM (frame) |',
        '| --- | --- | ---: | ---: | ---: | ---: |',
    ]
    tags = {'stock': 'Hyperframes', 'hfz': f'HF Zero · {engine}',
            'gpu': 'HF Zero · ' + (result['gpu_backend'] or '').upper()}
    for key, times in result['times'].items():
        med = result['medians'][key]
        ratio = result['ratios'][key]
        trials = ', '.join(f'{v:.3f}' for v in times)
        row = f'| {tags[key]} | {trials} | {med:.3f} s | {ratio:.2f}× |'
        if key == 'stock':
            lines.append(row + ' reference | reference |')
        else:
            ss = scores[key]['ssim']
            lines.append(row + f" {ss['mean']:.6f} | {ss['minimum']:.6f} (#{ss['worstFrame']}) |")
    lines += [
        '',
        'Each trial starts a fresh CLI process. The ratio is Hyperframes time divided by candidate time.',
        'Frame scores compare the final pair at matching timestamps. Frame numbers start at zero.',
    ]
    return '\n'.join(lines) + '\n'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--scene', choices=['demo','portrait'], default='demo')
    parser.add_argument('--runs', type=int, choices=range(1,11), default=3)
    parser.add_argument('--gpu', choices=['metal','opencl','vulkan'])
    parser.add_argument('--software-browser', action='store_true')
    args = parser.parse_args()
    baseline.case = args.scene
    baseline.runs = args.runs
    baseline.workers = 'auto'
    baseline.gpu = args.gpu
    os.environ.update(CI='1', DO_NOT_TRACK='1', HYPERFRAMES_TELEMETRY_DISABLED='1',
                      HFZ_STOCK_SOFTWARE='1' if args.software_browser else '0')
    doctor = json.loads(subprocess.check_output(['node', baseline.root / 'src/cli.mjs', 'doctor']))
    if not doctor['ready']:
        raise SystemExit('Run pnpm hfz doctor and resolve the local prerequisites first.')
    engine = label(doctor['replay']['file'])
    scores = {}

    def inspect(name, reference, candidate):
        with tempfile.TemporaryDirectory() as d:
            folder = Path(d)
            with contextlib.redirect_stdout(io.StringIO()):
                frames.compare(reference, candidate, folder, vmaf=False)
            scores[name] = json.loads((folder / 'metrics.json').read_text())

    result = baseline.compare(inspect_pair=inspect)
    output = report(result, scores, engine)
    path = baseline.root / 'build'
    path.mkdir(exist_ok=True)
    # A unique name avoids overwriting reports or following an old link.
    with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=path, prefix='benchmark-',
                                    suffix='.md', delete=False) as dest:
        dest.write(output)
    print(output)
    print('Local file under build/' + Path(dest.name).name + '. Nothing was posted.')


if __name__ == '__main__':
    main()
