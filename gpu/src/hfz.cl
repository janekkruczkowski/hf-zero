// OpenCL implementation of the HFZ1 instruction set.
// Each dispatch uses a bounded region. The host validates every buffer size.
#pragma OPENCL FP_CONTRACT OFF
#define F(i) ((float)as_int(p[i])/65536.0f)
inline float sat(float x){return clamp(x,0.f,1.f);}
inline uint4 unpack(uint c){return convert_uint4(as_uchar4(c));}
inline uint pack(uint4 v){return as_uint(convert_uchar4(v));}
inline uint4 bytes(float4 v){return convert_uint4(clamp(v,0.f,1.f)*255.f+.5f);}
inline float4 color(uint v){return convert_float4(unpack(v))/255.f;}
inline float4 premul(float4 v){return (float4)(v.xyz*v.w,v.w);}
inline float4 straight(float4 v){return (float4)(v.xyz/max(v.w,1e-9f),v.w);}
inline uint over(uint4 b,uint4 s,uint opacity) {
    uint a=(s.w*opacity+127u)/255u;
    return pack(((uint4)(s.xyz*a,255u*a)+b*(255u-a)+127u)/255u);
}
inline uint4 sample_texture(__global const uint *src,uint2 dim,float2 uv,int aa){
    if(!aa){
        uint2 c=min(convert_uint2(uv*convert_float2(dim)),dim-1u);
        return unpack(src[c.y*dim.x+c.x]);
    }
    float2 q=clamp(uv*convert_float2(dim)-.5f,(float2)(0.f),convert_float2(dim-1u));
    uint2 lo=convert_uint2(q),hi=min(lo+1u,dim-1u);
    float2 t=floor((q-floor(q))*256.f+.5f)/256.f;
    float4 a=mix(premul(color(src[lo.y*dim.x+lo.x])),premul(color(src[lo.y*dim.x+hi.x])),t.x);
    float4 b=mix(premul(color(src[hi.y*dim.x+lo.x])),premul(color(src[hi.y*dim.x+hi.x])),t.x);
    return bytes(straight(mix(a,b,t.y)));
}
inline void draw(__global uint *dst,__global const uint *src,__global const uint *p,uint2 id){
    uint2 xy=id+(uint2)(p[5],p[6]);
    if(xy.x>=p[7]||xy.y>=p[8])return;
    const int aa=p[0]==13;
    float2 size=(float2)(F(9),F(10));
    float2 dx=(float2)(F(17),F(18)),dy=(float2)(F(19),F(20));
    float2 pos=(float2)(F(15),F(16))+((float)id.x*dx+(float)id.y*dy);
    float r=F(11);
    float2 q=min(pos,size-pos);
    uint a=p[12];
    if(aa){
        float2 scale=max(sqrt(dx*dx+dy*dy),1.f/65536.f);
        float coverage;
        if(q.x>=r||q.y>=r){
            float2 edge=clamp(.5f+q/scale,0.f,1.f);
            coverage=edge.x*edge.y;
        }else{
            float2 k=r-q;
            coverage=sat(.5f+(r-length(k))*length(k)/max(length(k*scale),1e-8f));
        }
        a=(uint)((float)a*coverage+.5f);
        if(!a)return;
    }else if(any(pos<0.f)||any(pos>=size)||length(max(r-q,0.f))>r)return;
    uint4 c=p[14]?sample_texture(src,(uint2)(p[21],p[22]),pos/size,aa):unpack(p[13]);
    uint i=xy.y*p[1]+xy.x;
    dst[i]=over(unpack(dst[i]),c,a);
}
inline float lum(float3 c){return dot(c,(float3)(.3f,.59f,.11f));}
inline float low(float3 c){return min(c.x,min(c.y,c.z));}
inline float high(float3 c){return max(c.x,max(c.y,c.z));}
inline float3 blend(float3 b,float3 s,uint mode){
    switch(mode){
        case 1:return b*s;
        case 2:return b+s-b*s;
        case 3:return select(1.f-2.f*(1.f-b)*(1.f-s),2.f*b*s,b<=.5f);
        case 4:return min(b,s);
        case 5:return max(b,s);
        case 6:return min(b/max(1.f-s,1e-8f),1.f);
        case 7:return 1.f-min((1.f-b)/max(s,1e-8f),1.f);
        case 8:return select(1.f-2.f*(1.f-b)*(1.f-s),2.f*b*s,s<=.5f);
        case 9:{
            float3 d=select(sqrt(b),((16.f*b-12.f)*b+4.f)*b,b<=.25f);
            return select(b+(2.f*s-1.f)*(d-b),b-(1.f-2.f*s)*b*(1.f-b),s<=.5f);
        }
        case 10:return fabs(b-s);
        case 11:return b+s-2.f*b*s;
        default:{
            float3 c=(mode==12||mode==14)?s:b;
            float l=mode==15?lum(s):lum(b);
            if(mode<=13){
                float3 goal=mode==12?b:s;
                c=(c-low(c))*((high(goal)-low(goal))/max(high(c)-low(c),1e-8f));
            }
            c+=l-lum(c);
            if(low(c)<0.f)return l+(c-l)*(l/(l-low(c)));
            if(high(c)>1.f)return l+(c-l)*((1.f-l)/(high(c)-l));
            return c;
        }
    }
}
inline uint composite(uint4 b,uint4 s,uint mode,uint opacity){
    uint a=(s.w*opacity+127u)/255u;
    if(mode==18||mode==17)return pack((b*(mode==17?255u-a:a)+127u)/255u);
    if(!a)return pack(b);
    if(mode==0||mode==16||!b.w)return pack(min((s*opacity+b*(mode==16?255u:255u-a)+127u)/255u,255u));
    float3 cb=convert_float3(b.xyz)/(float)b.w,cs=convert_float3(s.xyz)/(float)s.w;
    float x=(float)a/255.f,y=(float)b.w/255.f;
    return pack(bytes((float4)(cb*y*(1.f-x)+cs*x*(1.f-y)+blend(cb,cs,mode)*x*y,x+y-x*y)));
}
inline float4 face_uv(float2 pos,float c,float s,int cube){
    float x=pos.x,y=pos.y,den,u;
    if(!cube){
        den=4.f*fabs(c)+x*s;
        if(den<=1e-6f)return (float4)(2.f);
        u=x*4.f/den;
        return (float4)(u,y*(4.f-u*s)*.25f,.55f+.45f*fabs(c),c<0.f?1.f:0.f);
    }
    if(x<=3.f*(c-s)/(4.f-c-s)){
        den=3.f*c+x*s;
        if(den<=1e-6f)return (float4)(2.f);
        u=(x*(4.f-c)+3.f*s)/den;
        return (float4)(u,y*(4.f-u*s-c)/3.f,.65f+.35f*c,0.f);
    }
    den=3.f*s-x*c;
    if(den<=1e-6f)return (float4)(2.f);
    u=(x*(4.f-s)-3.f*c)/den;
    return (float4)(u,y*(4.f-s+u*c)/3.f,.65f+.35f*s,1.f);
}
inline uint transition(__global const uint *src,__global const uint *other,__global const uint *p,uint2 id,uint i){
    uint2 dim=(uint2)(p[1],p[2]);
    float2 wh=convert_float2(dim),xy=convert_float2(id)+.5f;
    uint kind=p[5],dir=p[6];
    float t=F(7),c=F(8),s=F(9),weight=t;
    if(t<=0.f)return src[i];
    if(t>=1.f)return other[i];
    int vertical=dir==2||dir==3,neg=dir==1||dir==3;
    if(kind==1){
        uint size=vertical?dim.y:dim.x,axis=vertical?id.y:id.x;
        uint loc=(neg?size-1-axis:axis)+(uint)(t*(float)size+.5f);
        uint u=neg?size-1-loc%size:loc%size;
        uint idx=vertical?u*dim.x+id.x:id.y*dim.x+u;
        return loc>=size?other[idx]:src[idx];
    }
    if(kind==2){
        float x=(dir==1||dir==5||dir==7)?wh.x-xy.x:xy.x;
        float y=(dir==3||dir==6||dir==7)?wh.y-xy.y:xy.y;
        weight=sat(.5f+(dir<2?t*wh.x-x:dir<4?t*wh.y-y:(t*(wh.x+wh.y)-x-y)*.70710678f));
    }
    if(kind==3){
        weight=0.f;
        for(int k=0;k<4;k++){
            float2 v=xy-wh*.5f+(float2)(k%2?.25f:-.25f,k/2?.25f:-.25f);
            int crossed=s*v.y+c*v.x<=0.f;
            if((t<=.5f&&v.x>=0.f&&crossed)||(t>.5f&&(v.x>=0.f||crossed)))weight+=.25f;
        }
    }
    if(kind==4)weight=sat(.5f+t*length(wh)*.5f-length(xy-wh*.5f));
    if(kind==5||kind==6){
        float2 flip=(float2)(neg?-1.f:1.f,1.f),normal=xy/wh*2.f-1.f;
        float4 face=face_uv((vertical?normal.yx:normal)*flip,c,s,kind==6);
        float2 mapped=face.xy*flip,uv=vertical?mapped.yx:mapped;
        if(all(fabs(uv)<=1.f)){
            uint2 coord=convert_uint2((uv*.5f+.5f)*wh);
            if(all(coord<dim)){
                uint pos=coord.y*dim.x+coord.x;
                uint value=face.w>.5f?other[pos]:src[pos];
                return pack(bytes(color(value)*(float4)(face.z,face.z,face.z,1.f)));
            }
        }
        return src[i];
    }
    if(kind==7)weight=t>=.5f?1.f:0.f;
    return pack(bytes(mix(color(src[i]),color(other[i]),weight)));
}
//__EFFECT__
__kernel void raster(__global uint *dst,__global const uint *src,__global const uint *other,
                     __global uint4 *accum,__global const uint *p){
    uint2 xy=(uint2)(get_global_id(0),get_global_id(1));
    if(xy.x>=p[1]||xy.y>=p[2])return;
    uint i=xy.y*p[1]+xy.x;
    switch(p[0]){
        case 2:case 13:draw(dst,src,p,xy);break;
        case 4:dst[i]=p[5];break;
        case 8:dst[i]=composite(unpack(dst[i]),unpack(src[i]),p[5],p[6]);break;
        case 9:{
            int r=(int)p[5],stride=p[6]?(int)p[1]:1;
            int n=p[6]?(int)p[2]:(int)p[1],coord=p[6]?(int)xy.y:(int)xy.x;
            uint4 sum=(uint4)(0);
            for(int j=max(-coord,-r);j<=min(r,n-1-coord);j++)
                sum+=unpack(src[(int)i+stride*j])*p[7+r+j];
            dst[i]=pack((sum+32768u)/65536u);
            break;
        }
        case 10:{
            float4 in=straight(color(dst[i])),out=(float4)(0.f);
            if(!in.w)break;
            for(uint k=0;k<4;k++){
                uint j=5u+k*5u;
                out[k]=sat(dot(in,(float4)(F(j),F(j+1),F(j+2),F(j+3)))+F(j+4));
            }
            dst[i]=pack(bytes(premul(out)));
            break;
        }
        case 11:{
            uint4 next=accum[i]+unpack(dst[i])*p[5];
            if(!p[6]){accum[i]=next;dst[i]=0u;}
            else{dst[i]=pack((next+p[7]/2u)/p[7]);accum[i]=(uint4)(0);}
            break;
        }
        case 14:dst[i]=transition(src,other,p,xy,i);break;
        default:{
            float4 out=straight(color(dst[i]));
            if(p[5])out=hfz(out,(convert_float2(xy)+.5f)/(float2)((float)p[1],(float)p[2]),as_float(p[4]),p[3]);
            dst[i]=pack(bytes(p[0]==3?premul(out):out));
        }
    }
}
