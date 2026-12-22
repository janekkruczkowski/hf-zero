"""Check measured artifacts before copying public metrics into the release."""
import csv
import hashlib
import json
from pathlib import Path
import re
import statistics
import math
from benchmarks.report import validate_frames
from collections import Counter

ROOT = Path(__file__).resolve().parents[1]
B = ROOT/'build'
DOC = ROOT/'docs'
VERSION = '0.3.1'  # Original internal benchmark build, independent of public tags.


def read(name):
    return json.loads((B/(name+'.json')).read_text())


def digest(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


def suite(name, binary):
    result = read(name)
    checks = result['tests']
    assert result['complete'] and result['failed']==0
    assert len(checks)==result['passed']==result['expected']
    assert result['sha256']==digest(B/binary)
    assert all(t['status']=='passed' and t['exit']==0 for t in checks)
    return {**{k:result[k] for k in ['platform','arch','node','engine','sha256','passed','failed']},
            'suites':[row['name'] for row in checks]}


def cases(run):
    assert run['adapter']['hardware'] and run['customShader']
    assert len(run['cases'])==14
    for value in run['cases'].values():
        assert value['psnr']=='exact' and value['delta']==0 and value['max']==0
        assert value['bytes']==96*64*4*8
    return dict(name=run['adapter']['name'], backend=run['adapter']['backend'],
                exactFrames=112, cases=list(run['cases']), customShader=True)


def field_summary(cpu, gpu):
    summary = json.loads((DOC / 'field-benchmark.json').read_text())
    machine = summary['machine']
    assert machine['versions']['hfz'] == VERSION
    assert machine['binaries'] == {'HFZ_ENGINE': cpu, 'HFZ_GPU_BIN': gpu}
    assert machine['route'] == 'native' and machine['driver']['hardware']
    assert machine['driver']['name'] == 'NVIDIA L4'
    assert summary['image']['samePts'] and summary['image']['frames'] == machine['count']
    with (DOC / 'field-frames.csv').open() as f:
        validate_frames(summary, list(csv.DictReader(f)))
    for kind in ('full', 'prefix'):
        segment = summary['series'][kind]
        arms = segment['arms']
        assert segment['duration'] == segment['frames'] / machine['fps']
        assert set(arms) == {'stock', 'gpu', 'buffered'}
        for name, result in arms.items():
            assert len(result['seconds']) == len(result['sha256']) == 3
            assert statistics.median(result['seconds']) == result['medianSeconds']
            assert result['frames'] == segment['frames']
            assert math.isclose(result['costUSD'], result['medianSeconds'] * summary['pricing']['hourUSD'] / 3600)
            assert result['transfer'] == {'stock':'official','gpu':'direct','buffered':'buffered'}[name]
        ratio=arms['stock']['medianSeconds']/arms['gpu']['medianSeconds']
        assert math.isclose(segment['speedup'], ratio)
        assert math.isclose(segment['percentSaved'], 100*(1-1/ratio))
    arms=summary['series']['full']['arms']
    assert len(set(arms['gpu']['sha256'] + arms['buffered']['sha256'])) == 1
    assert summary['image']['sha256'] == [arms[k]['sha256'][0] for k in ('stock','gpu')]
    e=summary['edges']
    assert e['frames'] == machine['count'] and e['pixels']==machine['count']*machine['width']*machine['height']
    assert e['changedOnEdge'] <= min(e['changed'], e['edgeArea'])
    assert math.isclose(e['errorSharePercent'],100*e['changedOnEdge']/e['changed'])
    assert math.isclose(e['edgePercent'],100*e['edgeArea']/e['pixels'])
    assert math.isclose(summary['image']['pctY16']['mean'],100*e['changed']/e['pixels'],abs_tol=1e-5)
    assert not re.search(r'(/Users/|/root/|/private/|sk[_]live[_]|Bearer )',json.dumps(summary))
    return {f:digest(DOC/f) for f in ('field-benchmark.json', 'field-frames.csv')}


def collect():
    binaries={}
    for target in ['hfz','hfz-mesh','hfz-image','hfz-dsp','hfz-codec','hfz-gpu']:
        for suffix in ['-linux-x86_64','-darwin-arm64','.wasm']:
            if suffix=='.wasm' and target in ['hfz-codec','hfz-gpu']:continue
            public = target + ('-portable' if suffix=='-darwin-arm64' and target not in ['hfz-gpu','hfz-codec'] else '') + suffix
            src=B/public.removesuffix('-darwin-arm64')
            binaries[public]={'sha256':digest(src),'bytes':src.stat().st_size}
    tests = [suite('mac-v031-final/summary','hfz-portable'),suite('linux031/summary','hfz-linux-x86_64')]
    archive = [suite('mac-v4/summary','hfz-portable'),suite('linux-summary','hfz-linux-x86_64')]
    cpu=binaries['hfz-linux-x86_64']['sha256']
    gpu=binaries['hfz-gpu-linux-x86_64']['sha256']
    mac=read('mac-v031-final/stress')
    linux=read('stress-linux')
    assert mac['sha256']==tests[0]['sha256'] and linux['sha256']==cpu
    for a,b in zip(mac['cases'],linux['cases'],strict=True):
        assert a['first_two_sha256']==b['first_two_sha256']
        assert a['frames']==b['frames']==900 and b['peak_rss_bytes']>0
    runners=[cases(read('mac-v031-final/'+mode)) for mode in ['metal','vulkan','opencl']]
    demoHash=hashlib.sha256(re.sub(r'src="[^"]+gsap.min.js"','src="gsap.min.js"',
        (ROOT/'example/index.html').read_text()).encode()).hexdigest()
    portraitHash=digest(ROOT/'tools/benchmarks/portrait.html')
    results=[]
    for name in ['modal-comparison','modal-portrait','modal-0.10.57-demo','modal-0.10.57-portrait']:
        test=read(name)
        assert test['rattle']==cpu and test['gpu']==gpu
        adapter=cases(test)
        assert 'NVIDIA L4' in adapter['name'] and adapter['backend']=='OpenCL'
        data=test['benchmark']
        assert data['stock_version'] in ['0.9.21','0.10.57']
        assert data['no_browser_gpu']==(data['stock_version']=='0.9.21')
        assert data['stock_workers']=='auto' and data['gpu_backend']=='opencl'
        portrait=data['scenario']=='portrait'
        assert data['fixture_sha256']==(portraitHash if portrait else demoHash)
        assert int(data['streams'][0]['nb_frames'])==(900 if portrait else 120)
        for key in ('stock','hfz','gpu'):
            series=data['times'][key]
            median=statistics.median(series)
            assert len(series)==3 and min(series)>0 and median==data['medians'][key]
            assert abs(data['ratios'][key]-data['medians']['stock']/median)<1e-8
            if portrait:
                pulses=data['pulse_seconds'][key]
                assert len(pulses)==4 and all(abs(a-b)<=1/30 for a,b in zip(pulses,[.5,10.5,20.5,29.5]))
        results.append(data)
    runners.append(adapter)
    stills=[]
    for name in ['official-compare','official-0.10.57-compare']:
        run=read(name)
        assert len(run['templates'])==6
        for shot in run['templates']:
            assert shot['route']=='native' and shot['width']==1920 and shot['height']==1080
            assert .93 < shot['ssim']<=1
        stills.append(dict(version=run['version'],frames=[
            {k:row[k] for k in ['name','time','ssim','paper'] if k in row} for row in run['templates']]))
    table=(DOC/'HYPERFRAMES.md').read_text()
    for a,b in zip(stills[0]['frames'],stills[1]['frames'],strict=True):
        assert (a['name'],a['time'])==(b['name'],b['time'])
        pair=f"| {a['ssim']:.6f} | {b['ssim']:.6f} |".replace('.',',')
        assert pair in table, 'Update the template comparison for '+a['name']
    linuxReplay=read('linux-replay')[0]
    macReplay=read('mac-replay')[0]
    assert linuxReplay['rgba_sha256']==macReplay['rgba_sha256']==(B/'linux-replay-sha.log').read_text().split()[0]
    assert linuxReplay['binary_bytes']==binaries['hfz-linux-x86_64']['bytes']
    assert macReplay['binary_bytes']==binaries['hfz-portable-darwin-arm64']['bytes']
    first=read('profile-linux-before')
    second=read('profile-linux')
    assert first['pixelsSha256']==second['pixelsSha256'] and second['engineSha256']==cpu
    profile=dict(frames=second['frames'], before_seconds=first['variants']['all'],
                 after_seconds=second['variants']['all'], sha256=second['pixelsSha256'])
    mesh=[re.search(r'\b[a-f0-9]{64}\b',(B/f).read_text()).group() for f in ['linux-mesh-check.log','mac-v031-final/mesh.log']]
    assert mesh[0]==mesh[1]
    assert 'SkSL' in (B/'mac-v031-final/skia.log').read_text()
    assert 'state machine' in (B/'linux-vectors.log').read_text()
    assert 'Docker policy in running worker' in (B/'linux-service.log').read_text()
    for log in ['linux-author.log','mac-v031-final/author.log']:
        assert 'OK percentage padding' in (B/log).read_text()
    assert '550 declaration(s) admitted, 0 not' in (B/'linux-antt.log').read_text()
    for f in ['optimized','linux-mesh-bazel','linux-media-bazel','linux-dsp-bazel']:
        text=(B/(f+'.log')).read_text()
        assert 'Checking the verdict' in text and 'Build completed successfully' in text
    codecs=[]
    for label in ['linux031/codec-report','codec-report']:
        d=read(label)
        assert len(d['records'])==31 and not d['failures']
        codecs.append(dict(platform='Linux' if label=='linux031/codec-report' else 'Darwin',
                           formats=[r['format'] for r in d['records']]))
    images=json.loads((B/'linux-images.log').read_text().splitlines()[-1])
    assert sum(images['cases'].values())==214 and images['min_psnr']>=60
    rows=[[s.strip() for s in line.split('|')[1:-1]] for line in (DOC/'PARITY.md').read_text().splitlines() if re.match(r'^\| \d+ \|',line)]
    assert [int(r[0]) for r in rows]==list(range(1,77))
    before=[r for r in rows if r[2]=='Partial']
    assert len(before)==26 and all(r[3]=='Core' for r in before)
    inventory=list(csv.DictReader((DOC/'symbols.csv').open()))
    assert len(inventory)==1697
    public=dict(version=VERSION,binaries=binaries,validation=tests,
        reference={'workflows':dict(Counter(r[3] for r in rows)),'formerlyPartial':len(before),
                   'indexedDeclarations':len(inventory),'modules':len(set(r['module'] for r in inventory))},
        fieldEvidence=field_summary(cpu, gpu), comparisonVersion='0.3.0', historicalValidation=archive,
        comparison=results,templates=stills,adapters=runners,mediaFormats=codecs,
        linuxStress=linux['cases'],replay=[linuxReplay,macReplay],textureOptimization=profile,
        meshPixels=mesh[0],imageDecoding=images,
        demo={'hfz':digest(B/'rattle-demo.hfz'),'mp4':digest(B/'rattle-demo.mp4')},
        visualExamples={'demo':read('showcase-metrics'),'portrait':read('showcase-portrait')})
    text=json.dumps(public,indent=2,ensure_ascii=False,allow_nan=False)+'\n'
    assert not re.search(r'(/Users/|/root/|/private/|sk[_]live[_]|Bearer )',text)
    (DOC/'measurements.json').write_text(text)
    print('Validated',len(binaries),'binaries,',len(results),'benchmarks,',len(inventory),'symbol mappings')
    print('Workflows:',public['reference'])


if __name__=='__main__':
    collect()
