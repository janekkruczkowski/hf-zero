"""Build upstream protocol executables from the pinned manifests, without hard-coded workstation paths.

These optional comparison executables use ZeroChrome's unverified stage0 ABI.
They are independent of the verified HF Zero raster crate.
"""
from pathlib import Path
import subprocess,re,shutil
base=Path(__file__).resolve().parents[1]
ref=base/'build/reference'
rattle=base/'vendor/rattle/rattle'
expected='7314f7168bce61e7de83dfa598fbcb44548b20d1'
if subprocess.check_output(['git','-C',ref,'rev-parse','HEAD'],text=True).strip()!=expected:
    raise SystemExit('Run pnpm extensions:fetch first')
failures=[]
for folder in sorted((ref/'p1_harness').iterdir()):
    mode=folder.name
    if mode=='unified_suite':continue
    manifest=(ref/'scripts/p1'/('build_'+('' if mode=='fonts_layout' else 'remotion_')+mode+'.sh')).read_text()
    # Adapt only the optional fixture drivers to the current borrow checker.
    # Fixed-size scratch arrays have disjoint ownership; the actual kernels are unchanged.
    stage=base/'build/fixtures'/mode
    stage.mkdir(parents=True,exist_ok=True)
    shutil.copyfile(ref/'LICENSE',stage/'LICENSE')
    def scratch(match):
        name,kind,length=match.groups()
        init={'styles':'default_flex_style()','nodes':'node_box_empty()'}.get(kind,'0'+kind)
        return f'let mut scratch_{name} = [{init}; {length}];\n    let {name} = &mut scratch_{name}[..];'
    for source in folder.glob('*.rt'):
        code=source.read_text()
        if mode=='math4':code=code.replace('struct Line {','#[derive(Drop)]\nstruct Line {')
        if mode=='fonts_layout':
            code=re.sub(r'let (\w+) = alloc_(i64|u32|u8|u64|styles|nodes)\(arena, ([0-9 *]+)\);',scratch,code)
        (stage/source.name).write_text(code)
    crates=['core='+str(rattle/'library/core/src/lib.rt')]
    for name,file,deps in re.findall(r'^(\w+) /home/antigravity/remotion-rattle/([\w./]+\.rt)(.*)$',manifest,re.M):
        dependencies=','.join(['core']+[dep for dep in deps.split() if dep not in (name,'core')])
        if file.endswith('main.rt'):
            name='hf_'+mode
            file=stage/'main.rt'
        crates.append(f'{name}={ref/file},{dependencies}')
    out=ref/'build/p1'/(mode+'_harness')
    out.parent.mkdir(exist_ok=True,parents=True)
    result=subprocess.run([rattle/'build/rattle','build','--unproved','-O3','--whole-program','--crate-name','hf_'+mode,'--output',out,'--library-crates','core,std',*crates])
    if result.returncode:
        failures.append(mode)
        continue
    out.chmod(0o755)
    print(mode,out.stat().st_size,flush=True)
if failures: raise SystemExit("Failed upstream harnesses: "+", ".join(failures))
