#pragma once
// Single transport kernel for both native APIs. The host has no user
// controlled shader inputs. All radiance and material colours are linear.
constexpr const char* traceSource = R"FM(
#ifdef __METAL_VERSION__
#include <metal_stdlib>
using namespace metal;
#define PARAM device const float4* d,
#define PASS d,
#define LOOP
#else
StructuredBuffer<float4> d : register(t0);
RWStructuredBuffer<float4> image : register(u0);
#define PARAM
#define PASS
#define LOOP [loop]
#define mix lerp
#define fract frac
#endif

struct Hit { float t; uint id; float2 uv; };
float3 unit(float3 a) { return a*rsqrt(max(dot(a,a),1.e-18f)); }
uint scramble(uint x) {
    x ^= x>>16; x*=0x7feb352du; x^=x>>15; x*=0x846ca68bu; return x^(x>>16);
}
float random01(uint x) {return float(scramble(x)>>8)*0.000000059604644775390625f;}
// Pixel-scrambled two-dimensional low-discrepancy sequence. Keep the
// phase independent of dispatch size so still refinement can resume.
float2 sequence2(uint phase,uint seed) {
    return fract(float2(random01(seed),random01(seed+1u))+
                 float(phase)*float2(.754877666f,.569840291f));
}

)FM"
#include "light-sampling.inc"
R"FM(
Hit trace(PARAM float3 origin, float3 dir, float stop, bool shadow) {
    Hit hit;
    hit.t=stop; hit.id=0; hit.uv=float2(0,0);
    float3 inv=1.0f/(dir+float3(abs(dir.x)<1.e-10f?1.e-10f:0.f,
        abs(dir.y)<1.e-10f?1.e-10f:0.f,abs(dir.z)<1.e-10f?1.e-10f:0.f));
    uint node=uint(d[7].x);
    uint endIndex=uint(d[7].y);
    LOOP while(node<endIndex) {
        float4 lo=d[node], hi=d[node+1];
        float3 a=(lo.xyz-origin)*inv, b=(hi.xyz-origin)*inv;
        float3 nearT=min(a,b), farT=max(a,b);
        if(max(max(nearT.x,nearT.y),max(nearT.z,0.f))>min(min(farT.x,farT.y),min(farT.z,hit.t))) {
            node=uint(lo.w);
            continue;
        }
        node+=2;
        LOOP for(uint k=0;k<uint(hi.w);k++,node+=8) {
            float3 v=d[node].xyz;
            float3 e=d[node+1].xyz-v, f=d[node+2].xyz-v;
            float3 q=cross(dir,f);
            float det=dot(e,q);
            if(abs(det)<1.e-9f) continue;
            float3 w=origin-v;
            float u=dot(w,q)/det;
            if(u<0.f||u>1.f) continue;
            float3 r=cross(w,e);
            float v2=dot(dir,r)/det;
            if(v2<0.f||u+v2>1.f) continue;
            float t=dot(f,r)/det;
            if(t>0.00025f && t<hit.t) {
                hit.t=t; hit.id=node; hit.uv=float2(u,v2);
                if(shadow) return hit;
            }
        }
    }
    return hit;
}
float3 surfaceNormal(PARAM Hit h, float3 ray) {
    float3 n=unit(d[h.id+3].xyz*(1.f-h.uv.x-h.uv.y)+d[h.id+4].xyz*h.uv.x+d[h.id+5].xyz*h.uv.y);
    return dot(n,ray)>0.f?-n:n;
}
float3 hemisphere(float3 n,float2 xi) {
    float r=xi.x, phi=6.2831853f*xi.y;
    float3 tangent=unit(cross(abs(n.y)<.9f?float3(0,1,0):float3(1,0,0),n));
    return n*sqrt(1.f-r)+sqrt(r)*(cos(phi)*tangent+sin(phi)*cross(n,tangent));
}
// Shadowed direct lighting, including emissive surfaces. Area lamps use
// a sampled disk. GGX highlights and diffuse transport share one albedo.
float3 shade(PARAM Hit hit,float3 p,float3 n,float3 ray,uint seed,uint phase,SHADOW_REF path) {
    float4 base=d[hit.id+6], emission=d[hit.id+7];
    float3 diffuse=base.rgb*(1.f-base.a);
    float3 radiance=emission.rgb+diffuse*d[6].rgb*d[1].w;
    float3 f0=mix(float3(.04f,.04f,.04f),base.rgb,base.a);
    float a=max(.045f,emission.w*emission.w);
    float nv=max(.001f,dot(n,-ray));
    float3 mirror=reflect(ray,n);
    float width=a, specular=mix(.2f,1.f,base.a);
    LOOP for(uint i=0;i<uint(d[1].y);i++){
        uint bit=1u<<i;
        if((path.reusable&bit)!=0u && (path.visible&bit)==0u) continue;
        uint at=8u+3u*i;
        float4 lamp=d[at], energy=d[at+1], aim=d[at+2];
        float3 l=lamp.xyz;
        float reach=1.e6f, gain=1.f;
        if(lamp.w>.5f){
            if(lamp.w>2.5f) {
                float4 disk=lampDisk(aim.xyz,l-p,energy.w,mirror,width,specular,path.noise,
                                     sequence2(phase,seed+i*733u));
                l+=energy.w*disk.xyz;
                gain=disk.w;
            }
            l-=p;
            reach=max(.001f,length(l)); l/=reach;
            gain/=max(.01f,reach*reach);
            if(lamp.w>2.5f) gain*=max(0.f,-dot(l,aim.xyz));
            else if(lamp.w>1.5f) gain*=smoothstep(aim.w,min(1.f,aim.w+.05f),-dot(l,aim.xyz));
        }
        float nl=dot(n,l);
        if(nl<=0.f||gain<=0.f) continue;
        if((path.reusable&bit)==0u) {
            if(trace(PASS p+n*.001f,l,reach-.002f,true).id!=0u) continue;
            path.visible|=bit;
        }
        float3 h=unit(l-ray);
        float nh=max(0.f,dot(n,h));
        float k=nh*nh*(a*a-1.f)+1.f;
        float distribution=a*a/(k*k);
        float visibility=.5f/max(.0001f,nl*sqrt(nv*nv*(1.f-a*a)+a*a)+nv*sqrt(nl*nl*(1.f-a*a)+a*a));
        float3 F=f0+(1.f-f0)*pow(max(0.f,1.f-dot(h,l)),5.f);
        radiance+=energy.rgb*(gain*nl*.318309886f)*(diffuse*(1.f-F)+F*distribution*visibility);
    }
    return radiance;
}

#ifdef __METAL_VERSION__
kernel void render(device const float4* d [[buffer(0)]],device float4* image [[buffer(1)]],
                   device uint* shadowBits [[buffer(3)]],constant uint4& pathFlags [[buffer(4)]],
                   uint tid [[thread_position_in_grid]]) {
#else
[numthreads(64,1,1)]
void render(uint tid:SV_DispatchThreadID) {
#endif
    uint w=uint(d[0].y), h=uint(d[0].z), samples=uint(d[0].w);
    if(tid>=w*h) return;
    uint x=tid%w, y=tid/w;
    bool monitor=d[0].x>.5f;
    float3 origin=d[2].xyz,axis=float3(0,0,0);
    if(!monitor) {
        origin+=float3(x%8,y%8,y/8)*d[2].w;
        uint side=x/8;
        axis=side<2?float3(1,0,0):(side<4?float3(0,1,0):float3(0,0,1));
        if(side%2!=0) axis=-axis;
    }
    float4 total=float4(0,0,0,0);
#ifdef __METAL_VERSION__
    bool record=(pathFlags.x>>31u)!=0u;
    float noise=.5f;
#endif
    LOOP for(uint i=0;i<samples;i++) {
        uint seed=scramble(tid), phase=i+uint(d[1].z);
        ShadowSample primary={0u,0u,.5f};
#ifdef __METAL_VERSION__
        if(record && phase<4u) {
            primary.reusable=pathFlags[phase]&0xffffffu;
            if(primary.reusable!=0u)
                primary.visible=shadowBits[tid+phase*w*h]&primary.reusable;
        } else if((pathFlags.x&0x40000000u)!=0u) {
            // Only this thread ever touches these four words. Load once,
            // after any pilot written earlier in this same dispatch.
            if(i==0u || phase==4u) {
                uint stride=w*h;
                noise=pilotNoise(uint4(shadowBits[tid],shadowBits[tid+stride],
                                      shadowBits[tid+2u*stride],shadowBits[tid+3u*stride]));
            }
            primary.noise=noise;
        }
#endif
        float2 xi=sequence2(phase,seed);
        float2 uv=2.f*(float2(x,y)+xi)/float2(w,h)-1.f;
        float3 ray=monitor?unit(d[5].xyz+uv.x*d[3].xyz+uv.y*d[4].xyz):hemisphere(axis,xi);
        float rangeT=monitor?1.e6f:6.f*d[2].w;
        Hit hit=trace(PASS origin,ray,rangeT,false);
        float3 light=monitor?d[6].rgb:float3(0,0,0);
        if(hit.id!=0u) {
            float3 p=origin+ray*hit.t, n=surfaceNormal(PASS hit,ray);
            light=shade(PASS hit,p,n,ray,lampSeed(seed+2u,phase),phase*3u,primary);
            if(monitor){
                float4 material=d[hit.id+6];
                float3 scatter=hemisphere(n,sequence2(phase*5u,seed+5u));
                bool metal=fract(random01(seed+7u)+float(phase)*.618033989f)<material.w;
                float roughness=d[hit.id+7].w;
                if(metal) scatter=unit(mix(reflect(ray,n),scatter,roughness*roughness));
                float3 start=p+n*.001f;
                Hit other=trace(PASS start,scatter,1.e6f,false);
                float3 bounced=float3(0,0,0);
                if(other.id!=0u) {
                    float3 q=start+scatter*other.t;
                    ShadowSample secondary={0u,0u,.5f};
                    bounced=shade(PASS other,q,surfaceNormal(PASS other,scatter),scatter,seed+10u,phase*7u,secondary);
                } else if(metal) bounced=d[6].rgb;
                light+=material.rgb*bounced;
            }
        }
        float depth=hit.id==0u?0.f:hit.t*dot(ray,d[5].xyz);
#ifdef __METAL_VERSION__
        if(record && phase<4u) {
            shadowBits[tid+phase*w*h]=packPilot(primary.visible,light);
        }
#endif
        total+=float4(clamp(light,0.f,64.f),monitor?depth:hit.t);
    }
    image[tid]=total/float(samples);
}
)FM";

