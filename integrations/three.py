"""Translate JSON animation tracks into the optional native three_pbr packet API."""
from dataclasses import replace
import math,subprocess,json
from fractions import Fraction
from PIL import Image
from three_canvas import ThreeCanvas, ShadowConfig, VideoTexture, directional_light, point_light, ortho_light_vp
from gltf_loader import TextureImage, load_gltf

def blend(a,b,t):
    if isinstance(a,list) and isinstance(b,list) and len(a)==len(b):return [blend(x,y,t) for x,y in zip(a,b)]
    if isinstance(a,(int,float)) and isinstance(b,(int,float)):return a+(b-a)*t
    return a if t<1 else b

def at(value, t):
    if isinstance(value,list):return [at(v,t) for v in value]
    if not isinstance(value,dict):return value
    if "keyframes" not in value:return {k:at(v,t) for k,v in value.items()}
    keys=value['keyframes']
    if not keys or len(keys)>65536:raise ValueError("Invalid 3D keyframes")
    for left,right in zip(keys,keys[1:]):
        if not left['time']<right['time']:raise ValueError('Keyframe times must increase')
        if t<right['time']:
            x=max(0.,(t-left['time'])/(right['time']-left['time']))
            if left.get('ease')=='smooth':x=x*x*(3-2*x)
            if left.get('ease')=='hold':x=0.
            return blend(left['value'],right['value'],x)
    return keys[-1]['value']

def vector(v,n):
    if len(v)!=n or any(not math.isfinite(float(x)) for x in v):raise ValueError(f'Expected {n} finite components')
    return tuple(map(float,v))

fields={'baseColor':'base_color_factor','emissive':'emissive_factor','alphaMode':'alpha_mode',
        'alphaCutoff':'alpha_cutoff','doubleSided':'double_sided','wrapClamp':'wrap_clamp',
        'uvTransform':'uv_transform','unlit':'unlit','metallic':'metallic','roughness':'roughness','shininess':'shininess'}
def material(base,values):
    params={}
    for key,v in values.items():
        name=fields.get(key,key)
        if name not in fields.values():raise ValueError('Unknown material field '+key)
        if name in ('base_color_factor','uv_transform'):v=vector(v,4)
        if name=='emissive_factor':
            v=vector(v,3)
            params['emissive_approx']=v
        if name in ('roughness','metallic','alpha_cutoff') and not 0<=v<=1:raise ValueError('Invalid '+key)
        if name=='alpha_mode' and v not in ('BLEND','MASK','OPAQUE'):raise ValueError('Invalid alpha mode')
        params[name]=v
    return replace(base,**params)

def layer(root,source,opts):
    width,height=opts['width'],opts['height']
    fps=opts['fps']
    if not (1<=width<=8192 and 1<=height<=8192):raise ValueError('Invalid layer size')
    mesh=load_gltf(str(source)).flatten()
    center,radius=mesh.center_radius()
    settings=opts['props']
    camera={'target':center,'distance':max(.01,radius*3),'near':max(.001,radius*.01),'far':max(100,radius*10),
            **opts.get('camera',{}),**settings.get('camera',{})}
    canvas=ThreeCanvas(width,height,fps,harness=str(root/'build/p1/3d_v2_harness'))
    def index(key):
        if str(key).isdigit():i=int(key)
        else:i=next((k for k,m in enumerate(mesh.materials) if m.name==key),-1)
        if i<0 or i>=len(mesh.materials):raise ValueError('Unknown material '+str(key))
        return i
    overrides={index(k):v for k,v in settings.get('materials',{}).items()}
    textures={}
    video={}
    for key,config in settings.get('textures',{}).items():
        i=index(key)
        if config.get('kind')=='video':
            w,h=int(config.get('width',256)),int(config.get('height',256))
            if not (0<w<=4096 and 0<h<=4096):raise ValueError('Invalid texture size')
            cache=max(1,min(16,67108864//(w*h*4)))
            texture=VideoTexture(config['src'],w,h,cache_size=cache)
            # Some short Matroska files report their 1 kHz time base as the
            # nominal frame rate. Prefer the actual stream average.
            details=json.loads(subprocess.check_output(['ffprobe','-v','error','-protocol_whitelist','file','-select_streams','v:0','-show_entries','stream=avg_frame_rate','-of','json',config['src']]))
            avg=details['streams'][0].get('avg_frame_rate')
            if avg and avg!='0/0' and Fraction(avg)>0:texture.fps=float(Fraction(avg))
            video[i]=(texture,config)
        else:
            with Image.open(config['src']) as im:
                if max(im.size)>8192:raise ValueError('Texture exceeds size budget')
                textures[i]=TextureImage(im.width,im.height,im.convert('RGBA').tobytes())
    def render(t):
        local=list(mesh.materials)
        for i,changes in overrides.items():local[i]=material(local[i],at(changes,t))
        scene=replace(mesh,materials=local)
        light_values=at(settings.get('lights',[{'direction':[-.5,-.8,-1.]}]),t)
        lights=[]
        for light in light_values:
            color=vector(light.get('color',[1,1,1]),3)
            if light.get('kind')=='point':lights.append(point_light(vector(light['position'],3),color))
            else:lights.append(directional_light(vector(light['direction'],3),color))
        shadow=None
        shadow_config=at(settings.get('shadow'),t)
        if shadow_config:
            s={} if shadow_config is True else shadow_config
            idx=int(s.get('lightIndex',0))
            if not 0<=idx<len(lights) or lights[idx].kind!='directional':raise ValueError('Shadow needs a directional light')
            size=int(s.get('size',512))
            if not 16<=size<=4096:raise ValueError('Invalid shadow map size')
            light=lights[idx]
            vp=vector(s['matrix'],16) if 'matrix' in s else ortho_light_vp(
                light.direction,center=vector(s.get('center',center),3),half_extent=float(s.get('extent',max(.1,2*radius))),
                distance=float(s.get('distance',max(1.,4*radius))),up=(0,0,1) if abs(light.direction[1])>.99 else (0,1,0))
            shadow=ShadowConfig(list(vp),size,float(s.get('bias',.002)),idx)
        for i,(texture,config) in video.items():
            pos=float(config.get('offset',0))+t*float(config.get('rate',1))
            source_frame=math.floor(pos*texture.fps+1e-8)
            if not config.get('loop',True):source_frame=min(texture.frame_count-1,max(0,source_frame))
            textures[i]=texture.get_frame(source_frame)
        shading={'pbr':0,'blinn-phong':1,'unlit':2}[settings.get('shading','unlit')]
        data=canvas.render_frame(round(t*fps),scene,at(camera,t),lights,
                video_texture_frames=textures,aa=settings.get('aa',True),shading_model=shading,shadow=shadow,
                model=vector(at(settings['model'],t),16) if 'model' in settings else None,
                cull=settings.get('cull',False),shininess=float(settings.get('shininess',32)),
                ambient=vector(at(settings.get('ambient',[.05]*3),t),3),clear=vector(at(settings.get('clear',[0]*3),t),3))
        return Image.frombytes('RGB',(width,height),data).convert('RGBA').tobytes()
    return width,height,render
