"""Make a self-contained, private, per-frame comparison from one Modal run.

The HTML embeds both videos. Only the optional aggregate JSON omits the media.
Inspect and authorize any output before sharing it.
"""
import argparse
import base64
import csv
import hashlib
import json
import math
from pathlib import Path
import statistics


def read(path):
    return json.loads(path.read_text())


def sha(data):
    return hashlib.sha256(data).hexdigest()


def summarize(folder, quality, prices):
    events = read(folder / 'run.json')
    machine = events[0]
    cfg = read(folder / 'request.json')
    if machine['kind'] != 'machine' or events[-1]['kind'] != 'complete':
        raise ValueError('Expected a complete run')
    results = read(quality / 'metrics.json')
    if machine['route'] != 'native' or not machine['driver']['hardware']:
        raise ValueError('Expected native replay on hardware')
    if not results['samePts'] or results['frames'] != machine['count']:
        raise ValueError('Check presentation times')
    rates = {k:float(prices[k]) for k in ('cpu_hour_cost','gpu_hour_cost_l4','mem_gib_hour_cost')}
    if any(not math.isfinite(rate) or rate < 0 for rate in rates.values()):
        raise ValueError('Expected finite non-negative resource rates')
    per_hour = (rates['gpu_hour_cost_l4'] + machine['cores'] * rates['cpu_hour_cost'] +
                machine['memoryGiB'] * rates['mem_gib_hour_cost'])
    arms = ('stock','gpu','buffered','cpu')
    series = {}
    for kind in ('full','prefix'):
        times = {}
        for arm in arms:
            runs = [r for r in events if r['kind'] == kind and r['engine']==arm]
            if not runs:
                continue
            if len({r['frames'] for r in runs})!=1 or [r['round'] for r in runs]!=list(range(1,len(runs)+1)):
                raise ValueError('Incomplete series')
            durations=[r['seconds'] for r in runs]
            expected = {'stock': ('hyperframes','official'), 'gpu': ('opencl','direct'),
                        'buffered': ('opencl','buffered'), 'cpu': ('native','direct')}[arm]
            if any((r['backend'],r['transfer']) != expected or
                   not math.isfinite(r['seconds']) or r['seconds'] <= 0 for r in runs):
                raise ValueError('Unexpected engine, transport or timing')
            median=statistics.median(durations)
            times[arm]=dict(seconds=durations,medianSeconds=median,
                frames=runs[0]['frames'],firstBytes=runs[0]['bytes'],
                costUSD=per_hour*median/3600,backend=runs[0]['backend'],transfer=runs[0]['transfer'],
                sha256=[r['sha256'] for r in runs])
        if times:
            if len({(t['frames'],len(t['seconds'])) for t in times.values()})!=1:
                raise ValueError('Different sample sizes or frame counts')
            ratio=times['stock']['medianSeconds']/times['gpu']['medianSeconds']
            series[kind] = dict(arms=times, speedup=ratio, percentSaved=100*(1-1/ratio),
                frames=times['stock']['frames'],duration=times['stock']['frames']/cfg['fps'])
    if 'full' not in series or series['full']['frames']!=machine['count']:
        raise ValueError('Missing full-length comparison')
    for k,i in [('stock',0),('gpu',1)]:
        digest=sha((folder / (k+'.mp4')).read_bytes())
        if digest!=results['sha256'][i] or digest!=series['full']['arms'][k]['sha256'][0]:
            raise ValueError('First measured files do not match score inputs')
    meta={k:machine[k] for k in ['versions','driver','cores','memoryGiB','route','features',
                                'binaries','sourceSha256','width','height','fps','count','duration']}
    diags={r['mode']:{k:r[k] for k in ['seconds','bytes','rgbaBytes'] if k in r}
           for r in events if r['kind']=='diagnostic'}
    return dict(machine=meta, crf=cfg['crf'], series=series, pricing=dict(hourUSD=per_hour, rates=rates),
                diagnostics=diags, image=results, method=dict(
                    reference='Hyperframes CLI, automatic workers and browser GPU selection',
                    candidate='HF Zero, OpenCL hardware replay, direct pipe to FFmpeg',
                    metricPair='First full render of each engine, decoded at the original PTS',
                    elapsed='Cold CLI start through closed MP4. Excludes provisioning, upload, probing and transfer.',
                    cost='Per-render estimate based on wall time and requested resources. Excludes credits, setup, downloads and QA.'))


def validate_frames(info, rows):
    fps=info['machine']['fps']
    scores=info['image']
    if len(rows)!=scores['frames'] or not rows or any(
        int(r['frame'])!=i or not math.isclose(float(r['seconds']),i/fps,abs_tol=1e-5)
        for i,r in enumerate(rows)):
        raise ValueError('Missing or unordered scores')
    for key in ['vmaf','ssim','ssimY','pctY16','meanAbsY']:
        if key=='vmaf' and not scores.get('vmaf'):
            continue
        values=[float(r[key]) for r in rows]
        worst=max if key in ('pctY16','meanAbsY') else min
        if (not all(math.isfinite(v) for v in values)
                or not math.isclose(statistics.fmean(values), scores[key]['mean'], abs_tol=1e-7)
                or scores[key]['minimum'] != min(values) or scores[key]['maximum'] != max(values)
                or scores[key]['worstFrame'] != values.index(worst(values))):
            raise ValueError('Cross-check failed for '+key)
    mse=statistics.fmean(float(r['mse']) for r in rows)
    if ((mse==0 and scores['psnrDb']!='inf') or
            (mse and not math.isclose(10*math.log10(255**2/mse),scores['psnrDb'],abs_tol=1e-6))):
        raise ValueError('PSNR does not match the frame series')


def build(args):
    info=summarize(args.run,args.metrics,read(args.rates))
    with (args.metrics / 'frames.csv').open() as f:
        rows=list(csv.DictReader(f))
    validate_frames(info, rows)
    edges=args.metrics / 'edges.json'
    if edges.exists():
        with (args.metrics / 'edges.csv').open() as f:
            bands=list(csv.DictReader(f))
        machine=info['machine']
        size=machine['width']*machine['height']
        if len(rows)!=len(bands) or any(row['frame']!=band['frame'] or
                abs(float(row['pctY16'])-int(band['diff16'])*100/size)>.0005
                for row,band in zip(rows,bands)):
            raise ValueError('Edge measurements do not correspond to this run')
        edge=read(edges)
        for key,column in [('changed','diff16'),('edgeArea','edgeBand'),('changedOnEdge','diff16InBand')]:
            if edge[key]!=sum(int(b[column]) for b in bands):
                raise ValueError('Incorrect totals for '+key)
        if edge['pixels']!=size*len(rows) or edge['frames']!=len(rows):
            raise ValueError('Incorrect edge dimensions')
        info['edges']=edge
    if args.summary:
        args.summary.write_text(json.dumps(info,indent=2,ensure_ascii=False,allow_nan=False)+'\n')
    doc=Path(__file__).with_name('viewer.html').read_text()
    data=dict(summary=info, title=args.title,
              csv=(args.metrics/'frames.csv').read_text(),
              stock=base64.b64encode((args.run/'stock.mp4').read_bytes()).decode('ascii'),
              gpu=base64.b64encode((args.run/'gpu.mp4').read_bytes()).decode('ascii'))
    if args.notes:
        data['notes']=read(args.notes)
        if not isinstance(data['notes'],list) or not all(isinstance(n,str) for n in data['notes']):
            raise ValueError('Notes must be a JSON array of strings')
    payload=json.dumps(data,ensure_ascii=False,separators=(',',':'),allow_nan=False).replace('<',r'\u003c')
    if doc.count('__REPORT_DATA__')!=1:
        raise ValueError('Unexpected template')
    args.output.write_text(doc.replace('__REPORT_DATA__',payload))
    print('Private video report',len(rows),'frames,',args.output.stat().st_size,'bytes')


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    for key in ('run','metrics','rates','output'):
        parser.add_argument('--'+key,type=Path,required=True)
    parser.add_argument('--title',default='Projekt Hyperframes')
    parser.add_argument('--notes',type=Path)
    parser.add_argument('--summary',type=Path)
    build(parser.parse_args())
