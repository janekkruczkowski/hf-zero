"""Check HF-specific laws and, on request, the nine original reference models.
The checker reports definitions as well as theorems. Never add these counts together.
"""
import hashlib, json, os, re, shutil, subprocess, sys, tempfile
from pathlib import Path

root = Path(__file__).resolve().parents[1]
compiler = Path(os.environ["ANTT_ROOT"])
def check(folder, origin):
    with tempfile.TemporaryDirectory() as tmp:
        dest = Path(tmp)
        src = dest/"src"
        shutil.copytree(folder/"src", src)
        data = json.loads((folder/'antt-project.json').read_text())
        data['mounts'] = dict(std=str(compiler/'lib'), native=str(compiler/'lib/native'))
        (dest/'antt-project.json').write_text(json.dumps(data))
        digest = hashlib.sha256()
        for f in sorted(src.rglob('*.antt')):
            digest.update(str(f.relative_to(src)).encode())
            digest.update(f.read_bytes())
        run = subprocess.run([compiler/'bin/antt','check','-j','2','--no-cache','src'], cwd=tmp, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        print(data["name"],run.stdout.strip(),flush=True)
        if run.returncode:raise SystemExit(run.returncode)
        return dict(origin=origin,name=data['name'],sha256=digest.hexdigest(),output=run.stdout.strip())
results=[]
ref=root/'build/reference'
if '--reference' in sys.argv or '--all' in sys.argv:
    if subprocess.check_output(['git','-C',ref,'rev-parse','HEAD'],text=True).strip()!='7314f7168bce61e7de83dfa598fbcb44548b20d1':
        raise SystemExit("Wrong reference revision")
    folders=[ref/'specs',*sorted((ref/'crates').glob('*/specs_p1'))]
    if len(folders)!=9:raise SystemExit('Missing reference models')
    for f in folders:
        subprocess.run(['git','-C',ref,'diff','--exit-code','HEAD','--',f.relative_to(ref)],check=True)
        results.append(check(f,'ZeroChrome'))
if '--reference' not in sys.argv:
    subprocess.run([sys.executable,root/'tools/contracts.py','--check'],check=True)
    results.append(check(root/'proofs','HF Zero'))
(root/'build'/('reference-specs.json' if '--reference' in sys.argv else 'proof-report.json')).write_text(json.dumps(results,indent=2)+'\n')
