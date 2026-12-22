// One command per dispatch. Bytes in storage are RGBA8, premultiplied except
// for sampled assets and explicitly straight-alpha output.
@group(0) @binding(0) var<storage,read_write> dst: array<u32>;
@group(0) @binding(1) var<storage,read> src: array<u32>;
@group(0) @binding(2) var<storage,read> other: array<u32>;
@group(0) @binding(3) var<storage,read_write> accum: array<vec4u>;
@group(0) @binding(4) var<storage,read> p: array<u32>;

fn sat(v:f32)->f32{return clamp(v,0.0,1.0);}
fn unpack(c:u32)->vec4u{return (vec4u(c)>>vec4u(0,8,16,24))&vec4u(255);}
fn pack(c:vec4u)->u32{return c.r|(c.g<<8u)|(c.b<<16u)|(c.a<<24u);}
fn bytes(x:vec4f)->vec4u{return vec4u(clamp(x,vec4f(0),vec4f(1))*255.0+vec4f(0.5));}
fn f(i:u32)->f32{return f32(bitcast<i32>(p[i]))/65536.0;}
fn premul(x:vec4f)->vec4f{return vec4f(x.rgb*x.a,x.a);}
fn straight(x:vec4f)->vec4f{return vec4f(x.rgb/max(x.a,1e-9),x.a);}
fn color(c:u32)->vec4f{return vec4f(unpack(c))/255.0;}
fn over(b:vec4u,s:vec4u,opacity:u32)->vec4u {
  let a=(s.a*opacity+127u)/255u;
  let rgb=(s.rgb*a+b.rgb*(255u-a)+vec3u(127))/255u;
  return vec4u(rgb,a+(b.a*(255u-a)+127u)/255u);
}

fn texel(coord:vec2u)->vec4f {
  return premul(color(src[coord.y*p[21]+coord.x]));
}
fn bilinear(uv:vec2f)->vec4u {
  let dim=vec2u(p[21],p[22]);
  let q=clamp(uv*vec2f(dim)-vec2f(.5),vec2f(0),vec2f(dim-vec2u(1)));
  let lo=vec2u(q);
  let hi=min(lo+vec2u(1),dim-vec2u(1));
  let t=floor(fract(q)*256.0+vec2f(.5))/256.0;
  let a=mix(texel(lo),texel(vec2u(hi.x,lo.y)),t.x);
  let b=mix(texel(vec2u(lo.x,hi.y)),texel(hi),t.x);
  return bytes(straight(mix(a,b,t.y)));
}
fn draw(id:vec2u,aa:bool){
  let xy=id+vec2u(p[5],p[6]);
  if xy.x>=p[7] || xy.y>=p[8]{return;}
  let size=vec2f(f(9),f(10));
  let r=f(11);
  let m=mat2x2f(f(17),f(18),f(19),f(20));
  let pos=vec2f(f(15),f(16))+m*vec2f(id);
  let q=min(pos,size-pos);
  var a=p[12];
  if aa{
    let dt=transpose(m);
    let scale=max(vec2f(length(dt[0]),length(dt[1])),vec2f(1.0/65536.0));
    var coverage=1.0;
    if q.x>=r || q.y>=r {
      let edge=clamp(vec2f(.5)+q/scale,vec2f(0),vec2f(1));
      coverage=edge.x*edge.y;
    }else{
      let k=vec2f(r)-q;
      coverage=sat(.5+(r-length(k))*length(k)/max(length(k*scale),1e-8));
    }
    a=u32(f32(a)*coverage+.5);
    if a==0u{return;}
  }else if any(pos<vec2f(0))||any(pos>=size)||length(max(vec2f(r)-q,vec2f(0)))>r{return;}
  let index=xy.y*p[1]+xy.x;
  var c=unpack(p[13]);
  if p[14]>0u{
    if aa{c=bilinear(pos/size);}
    else{
      let dim=vec2u(p[21],p[22]);
      let coord=min(vec2u(pos/size*vec2f(dim)),dim-vec2u(1));
      c=unpack(src[coord.y*dim.x+coord.x]);
    }
  }
  dst[index]=pack(over(unpack(dst[index]),c,a));
}

fn lum(x:vec3f)->f32{return dot(x,vec3f(.30,.59,.11));}
fn lo(x:vec3f)->f32{return min(min(x.x,x.y),x.z);}
fn hi(x:vec3f)->f32{return max(max(x.x,x.y),x.z);}
fn blend(b:vec3f,s:vec3f,mode:u32)->vec3f{
  let o=vec3f(1);let z=vec3f(0);let h=vec3f(.5);
  switch mode{
    case 1u:{return b*s;}
    case 2u:{return b+s-b*s;}
    case 3u:{return select(o-2.0*(o-b)*(o-s),2.0*b*s,b<=h);}
    case 4u:{return min(b,s);}
    case 5u:{return max(b,s);}
    case 6u:{return min(o,b/max(o-s,vec3f(1e-8)));}
    case 7u:{return o-min(o,(o-b)/max(s,vec3f(1e-8)));}
    case 8u:{return select(o-2.0*(o-b)*(o-s),2.0*b*s,s<=h);}
    case 9u:{
      let d=select(sqrt(b),((16.0*b-vec3f(12))*b+vec3f(4))*b,b<=vec3f(.25));
      return select(b+(2.0*s-o)*(d-b),b-(o-2.0*s)*b*(o-b),s<=h);
    }
    case 10u:{return abs(b-s);}
    case 11u:{return b+s-2.0*b*s;}
    default:{
      var c=select(b,s,mode==12u||mode==14u);
      let l=select(lum(b),lum(s),mode==15u);
      if mode<=13u{
        let aim=select(s,b,mode==12u);
        c=(c-vec3f(lo(c)))*((hi(aim)-lo(aim))/max(hi(c)-lo(c),1e-8));
      }
      c+=vec3f(l-lum(c));
      if lo(c)<0.0{return vec3f(l)+(c-vec3f(l))*(l/(l-lo(c)));}
      if hi(c)>1.0{return vec3f(l)+(c-vec3f(l))*((1.0-l)/(hi(c)-l));}
      return c;
    }
  }
}

fn composite(i:u32){
  let b=unpack(dst[i]);let s=unpack(src[i]);let mode=p[5];let a=(s.a*p[6]+127u)/255u;
  if mode==18u||mode==17u{
    dst[i]=pack((b*select(a,255u-a,mode==17u)+vec4u(127))/255u);return;
  }
  if a==0u{return;}
  if mode==0u||mode==16u||b.a==0u{
    dst[i]=pack(min(vec4u(255),(s*p[6]+b*select(255u-a,255u,mode==16u)+vec4u(127))/255u));return;
  }
  let cb=vec3f(b.rgb)/f32(b.a);
  let cs=vec3f(s.rgb)/f32(s.a);
  let x=f32(a)/255.0;let y=f32(b.a)/255.0;
  dst[i]=pack(bytes(vec4f(cb*y*(1.0-x)+cs*x*(1.0-y)+blend(cb,cs,mode)*x*y,x+y-x*y)));
}
fn blur(i:u32,xy:vec2u){
  let radius=i32(p[5]);
  let step=select(1,i32(p[1]),p[6]==1u);
  let maxn=select(i32(p[1]),i32(p[2]),p[6]==1u);
  let coord=select(i32(xy.x),i32(xy.y),p[6]==1u);
  var sum=vec4u(0);
  for(var j = -radius;j<=radius;j++){
    if coord+j>=0&&coord+j<maxn{sum+=unpack(src[i32(i)+step*j])*p[7+radius+j];}
  }
  dst[i]=pack((sum+vec4u(32768))/65536u);
}
fn colorMatrix(i:u32){
  let input=straight(color(dst[i]));
  if input.a==0.0{return;}
  var out=vec4f(0);
  for(var k=0u;k<4u;k++){
    let j=5u+k*5u;
    out[k]=sat(dot(input,vec4f(f(j),f(j+1u),f(j+2u),f(j+3u)))+f(j+4u));
  }
  dst[i]=pack(bytes(premul(out)));
}
fn transform(pos:vec2f,c:f32,s:f32,cube:bool)->vec4f{
  let x=pos.x;let y=pos.y;
  if !cube{
    let den=4.0*abs(c)+x*s;
    if den<=.000001{return vec4f(2);}
    let u=x*4.0/den;
    return vec4f(u,y*(4.0-u*s)*.25,.55+.45*abs(c),select(0.,1.,c<0.0));
  }
  if x<=3.0*(c-s)/(4.0-c-s){
    let den=3.0*c+x*s;
    if den<=.000001{return vec4f(2);}
    let u=(x*(4.0-c)+3.0*s)/den;
    return vec4f(u,y*(4.0-u*s-c)/3.0,.65+.35*c,0);
  }
  let den=3.0*s-x*c;
  if den<=.000001{return vec4f(2);}
  let u=(x*(4.0-s)-3.0*c)/den;
  return vec4f(u,y*(4.0-s+u*c)/3.0,.65+.35*s,1);
}

fn transition(i:u32,id:vec2u){
  let dim=vec2u(p[1],p[2]);let wh=vec2f(dim);
  let kind=p[5];let dir=p[6];let t=f(7);let c=f(8);let s=f(9);
  if t<=0.0{dst[i]=src[i];return;}
  if t>=1.0{dst[i]=other[i];return;}
  let vertical=dir==2u||dir==3u;let neg=dir==1u||dir==3u;
  let xy=vec2f(id)+vec2f(.5);
  var weight=t;
  if kind==1u{
    let size=select(dim.x,dim.y,vertical);
    let axis=select(id.x,id.y,vertical);
    let shift=u32(t*f32(size)+.5);
    let loc=select(axis,size-1u-axis,neg)+shift;
    let u=select(loc%size,size-1u-loc%size,neg);
    let idx=select(id.y*dim.x+u,u*dim.x+id.x,vertical);
    dst[i]=select(src[idx],other[idx],loc>=size);return;
  }
  if kind==2u{
    let x=select(xy.x,wh.x-xy.x,dir==1u||dir==5u||dir==7u);
    let y=select(xy.y,wh.y-xy.y,dir==3u||dir==6u||dir==7u);
    if dir<2u{weight=sat(.5+t*wh.x-x);}
    else if dir<4u{weight=sat(.5+t*wh.y-y);}
    else{weight=sat(.5+(t*(wh.x+wh.y)-x-y)*.70710678);}
  }
  if kind==3u{
    weight=0.0;
    for(var k=0u;k<4u;k++){
      let v=xy-wh*.5+select(vec2f(-.25),vec2f(.25),vec2u(k%2u,k/2u)>vec2u(0));
      let crossed=s*v.y+c*v.x<=0.0;
      if (t<=.5&&v.x>=0.0&&crossed)||(t>.5&&(v.x>=0.0||crossed)){weight+=.25;}
    }
  }
  if kind==4u{weight=sat(.5+t*length(wh)*.5-length(xy-wh*.5));}
  if kind==5u||kind==6u{
    let signX=select(1.0,-1.0,neg);
    let normal=xy/wh*2.0-vec2f(1);
    let face=transform(select(normal,normal.yx,vertical)*vec2f(signX,1),c,s,kind==6u);
    let mapped=face.xy*vec2f(signX,1);
    let uv=select(mapped,mapped.yx,vertical);
    if all(abs(uv)<=vec2f(1)){
      let point=vec2u((uv*.5+vec2f(.5))*wh);
      if all(point<dim){
        let pos=point.y*dim.x+point.x;
        let value=select(src[pos],other[pos],face.w>.5);
        dst[i]=pack(bytes(color(value)*vec4f(vec3f(face.z),1)));return;
      }
    }
    dst[i]=src[i];return;
  }
  if kind==7u{weight=select(0.0,1.0,t>=.5);}
  dst[i]=pack(bytes(mix(color(src[i]),color(other[i]),weight)));
}

//__EFFECT__

@compute @workgroup_size(8,8)
fn main(@builtin(global_invocation_id) id:vec3u){
  let xy=id.xy;
  if xy.x>=p[1]||xy.y>=p[2]{return;}
  let i=xy.y*p[1]+xy.x;
  switch p[0]{
    case 2u,13u:{draw(xy,p[0]==13u);}
    case 4u:{dst[i]=p[5];}
    case 8u:{composite(i);}
    case 9u:{blur(i,xy);}
    case 14u:{transition(i,xy);}
    case 10u:{colorMatrix(i);}
    case 11u:{
      let next=accum[i]+unpack(dst[i])*p[5];
      if p[6]==0u{accum[i]=next;dst[i]=0u;}
      else{dst[i]=pack((next+vec4u(p[7]/2u))/p[7]);accum[i]=vec4u(0);}
    }
    default:{
      var out=straight(color(dst[i]));
      if p[5]!=0u{
        out=hfz(out,(vec2f(xy)+vec2f(.5))/vec2f(f32(p[1]),f32(p[2])),bitcast<f32>(p[4]),p[3]);
      }
      if p[0]==3u{out=premul(out);}
      dst[i]=pack(bytes(out));
    }
  }
}
