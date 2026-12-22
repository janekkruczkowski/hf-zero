"""Inventory a pinned source checkout. Count declarations, never infer equivalence from a name."""
from pathlib import Path
import re,csv,subprocess,ast,collections
from module_map import MODULES
root=Path(__file__).resolve().parents[1]
ref=root/'build/reference'
commit=subprocess.check_output(['git','-C',ref,'rev-parse','HEAD'],text=True).strip()
if commit!='7314f7168bce61e7de83dfa598fbcb44548b20d1':raise SystemExit('Unexpected reference revision')
paths=subprocess.check_output(['git','-C',ref,'ls-files'],text=True).splitlines()
dest=root/'docs'
dest.mkdir(exist_ok=True)
data=[]
def row(p,name,n,lang):
    bits=p.split('/')
    area='/'.join(bits[:2])
    ids,source,suite=MODULES[area]
    test=(root/'tests'/suite).resolve()
    if not (root/source).is_file() or not test.is_file():raise ValueError('Broken crosswalk '+area)
    data.append((area,lang,name,p,n,'https://github.com/codejunkie99/zerochrome/blob/'+commit+'/'+p+'#L'+str(n),ids,source,test.relative_to(root).as_posix()))
for p in paths:
    if p.split('/')[0] not in ['crates','packages','tools','sdk','cloud','studio']:continue
    if re.search(r'(^|/)(tests?|test-app|test_|fixtures|build|benchmarks|examples)|\.test\.',p):continue
    file=ref/p
    ext=file.suffix
    if ext=='.py' or file.name=='remotion-rattle':
        tree=ast.parse(file.read_text())
        for f in tree.body:
            if isinstance(f,(ast.FunctionDef,ast.AsyncFunctionDef)) and not f.name.startswith('_'):row(p,f.name,f.lineno,'Python')
            if isinstance(f,ast.ClassDef):
                for m in f.body:
                    if isinstance(m,(ast.FunctionDef,ast.AsyncFunctionDef)) and not m.name.startswith('_'):row(p,f.name+'.'+m.name,m.lineno,'Python')
    if ext in ['.rt','.rs','.mjs','.js','.ts','.h','.wgsl']:
        for n,line in enumerate(file.read_text().splitlines(),1):
            if ext in ['.rt','.rs']:
                pat=r'^\s*pub\s+(?:(?:unsafe|async|const)\s+)*fn\s+(\w+)'
            elif ext=='.h':pat=r'^\s*[^()]*?\b(rr_\w+)\s*\('
            elif ext=='.wgsl':pat=r'^\s*fn\s+(\w+)'
            else:pat=r'^\s*export\s+(?:default\s+)?(?:async\s+)?(?:function|class|const)\s+(\w+)'
            hit=re.match(pat,line)
            if hit:row(p,hit[1],n,ext[1:])
with (dest/'symbols.csv').open('w',newline='') as out:
    writer=csv.writer(out)
    writer.writerow(['module','language','symbol','file','line','source','related_workflow_ids','hf_subsystem','workflow_test'])
    writer.writerows(data)
print(len(data),'named declarations')
for name,n in sorted(collections.Counter(r[0] for r in data).items()):print(name,n)
