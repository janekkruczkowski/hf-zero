// Straight RGBA, normalized UV and timeline time in seconds.
float4 hfz(float4 pixel,float2 uv,float time,uint frame){
    float m=smoothstep(0.f,1.f,uv.x);
    float t=.65f+.35f*cos(time*6.283185f);
    return (float4)(mix(pixel.xyz,1.f-pixel.xyz,m*t),pixel.w);
}
