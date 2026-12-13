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
RWStructuredBuffer<uint> shadowBits : register(u1);
cbuffer ShadowFlags : register(b0) { uint4 pathFlags; uint4 banks; float4 oldCamera[4]; uint4 batch; };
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
float3 lampResponse(LampRay lamp,float3 n,float3 ray,float3 f0,float3 diffuse,float a,float nv) {
    float3 l=lamp.direction, h=unit(l-ray);
    float nl=dot(n,l);
    if(nl<=0.f) return float3(0,0,0);
    float nh=max(0.f,dot(n,h));
    float k=nh*nh*(a*a-1.f)+1.f;
    float distribution=a*a/(k*k);
    float visibility=.5f/max(.0001f,nl*sqrt(nv*nv*(1.f-a*a)+a*a)+nv*sqrt(nl*nl*(1.f-a*a)+a*a));
    float3 F=f0+(1.f-f0)*pow(max(0.f,1.f-dot(h,l)),5.f);
    return (lamp.gain*nl*.318309886f)*(diffuse*(1.f-F)+F*distribution*visibility);
}
)FM"
#include "light-tree.inc"
#include "restir-di.inc"
#include "restir-gi.inc"
R"FM(
// Shadowed direct lighting, including emissive surfaces. Area lamps use
// a sampled disk. GGX highlights and diffuse transport share one albedo.
float3 shade(PARAM Hit hit,float3 p,float3 n,float3 ray,uint seed,uint phase,uint groupSize,uint tid,SHADOW_REF path) {
    float4 base=d[hit.id+6], emission=d[hit.id+7];
    float3 diffuse=base.rgb*(1.f-base.a);
    float3 radiance=emission.rgb+diffuse*d[6].rgb*d[1].w;
    float3 f0=mix(float3(.04f,.04f,.04f),base.rgb,base.a);
    float a=max(.045f,emission.w*emission.w);
    float nv=max(.001f,dot(n,-ray));
    float3 mirror=reflect(ray,n);
    float width=a, specular=mix(.2f,1.f,base.a);
    uint count=uint(d[1].y);
    float projection=manyLamps(d[1].y)?nv:0.f;
#if defined(STAGE_DI) && (!defined(STAGE_GI) || defined(STAGE_TREE))
    Surface s={n,f0,diffuse,a,nv};
    return radiance+resampleDirect(s,p,-ray,width,specular,seed,phase/(groupSize==1u?3u:7u),tid,hit.id,groupSize==1u);
#else
    if(groupSize==1u) {
        LOOP for(uint i=0u;i<count;i++) {
            uint bit=i<24u?(1u<<(i&31u)):0u;
            if((path.reusable&bit)!=0u && (path.visible&bit)==0u) continue;
#ifdef STAGE_GI
            if(skipLamp(i,p,n)) continue;
#endif
            LampSamples draws=sampleLamp(PASS i,p,mirror,width,specular,path.noise,projection,phase,seed,true);
            LampRay lamp=draws.first;
            float3 value=float3(0,0,0);
            float4 segment=float4(0,0,0,0);
            if(draws.paired) {
                // Opposite samples share one visibility query. Select
                // using the response before the lamp colour is applied.
                LampRay other=draws.other;
                LampGroup pool={0.f,float3(0,0,0),float4(0,0,0,0)};
                uint key=seed+phase*0x9e3779b9u+i*997u+0x3c6ef372u;
                pool=offerLight(pool,lamp,lampResponse(lamp,n,ray,f0,diffuse,a,nv),key);
                pool=offerLight(pool,other,lampResponse(other,n,ray,f0,diffuse,a,nv),key+1u);
                if(pool.total<=0.f) continue;
                value=pool.normalized*(.5f*pool.total);
                segment=pool.segment;
            } else {
                if(lamp.gain<=0.f || dot(n,lamp.direction)<=0.f) continue;
                value=lampResponse(lamp,n,ray,f0,diffuse,a,nv);
                segment=float4(lamp.direction,lamp.stop);
            }
            if((path.reusable&bit)==0u) {
                if(trace(PASS p+n*.001f,segment.xyz,segment.w,true).id!=0u) continue;
                path.visible|=bit;
            }
            radiance+=draws.energy*value;
        }
    } else {
        // Keep the first hit exact. At later bounces, evaluate the BSDF
        // for each candidate but trace one shadow per nonempty group.
        LOOP for(uint start=0u;start<count;start+=groupSize) {
            LampGroup pool={0.f,float3(0,0,0),float4(0,0,0,0)};
            LOOP for(uint i=start;i<min(start+groupSize,count);i++) {
#ifdef STAGE_GI
                if(skipLamp(i,p,n)) continue;
#endif
                LampSamples draws=sampleLamp(PASS i,p,mirror,width,specular,path.noise,projection,phase,seed,false);
                LampRay lamp=draws.first;
                if(lamp.gain<=0.f || dot(n,lamp.direction)<=0.f) continue;
                uint key=seed+phase*0x9e3779b9u+i*997u+0xb5297a4du;
                pool=offerLight(pool,lamp,draws.energy*lampResponse(lamp,n,ray,f0,diffuse,a,nv),key);
            }
            if(pool.total>0.f) {
                if(trace(PASS p+n*.001f,pool.segment.xyz,pool.segment.w,true).id==0u)
                    radiance+=pool.normalized*pool.total;
            }
        }
    }
    return radiance;
#endif
}

#ifdef __METAL_VERSION__
kernel void render(device const float4* d [[buffer(0)]],device float4* image [[buffer(1)]],
                   device uint* shadowBits [[buffer(3)]],constant uint4& pathFlags [[buffer(4)]],
                   uint tid [[thread_position_in_grid]]) {
#else
[numthreads(64,1,1)]
void render(uint tid:SV_DispatchThreadID) {
    tid+=batch.x;
#endif
    uint w=uint(d[0].y), h=uint(d[0].z), samples=uint(d[0].w);
#ifdef STAGE_BUDGET
    // Each aligned four-sample request owns eight disjoint phases. First
    // trace two pilots. A compact queue then assigns 2, 4 or 6 extra paths.
    uint tier=pathFlags.x;
    if(tier!=0u) {
        tier=tid<pathFlags.z?1u:(tid<pathFlags.w?2u:3u);
        uint start=tier==1u?0u:(tier==2u?pathFlags.z:pathFlags.w);
        if(tid-start>=shadowBits[tier-1u]) return;
        tid=shadowBits[pathFlags.y+2u*w*h+tid];
    }
    bool fixedBatch=tier==0u && pathFlags.w!=0u;
    samples=tier==0u?(fixedBatch?4u:2u):2u*tier;
    float3 firstLight=float3(0,0,0);
#ifdef STAGE_TREE
    float brightest=0.f;
#endif
#endif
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
#ifdef STAGE_GI
    float3 indirectSum=0.f, specSum=0.f;
#endif
    bool record=(pathFlags.x>>31u)!=0u;
    float noise=.5f;
    LOOP for(uint i=0;i<samples;i++) {
        uint seed=scramble(tid), phase=i+uint(d[1].z);
        ShadowSample primary={0u,0u,.5f,0u};
#ifdef STAGE_BUDGET
        if(!fixedBatch) phase=i+2u*uint(d[1].z)+(tier==0u?0u:2u);
#else
        if(record && phase<4u) {
            primary.reusable=pathFlags[phase]&0xffffffu;
            if((pathFlags[phase]&0x20ffffffu)!=0u) {
                uint word=shadowBits[tid+phase*w*h];
                primary.visible=word&primary.reusable;
                if((pathFlags[phase]&0x20000000u)!=0u)
                    primary.history=(word&0xffffffu)|0x80000000u;
                else if(manyLamps(d[1].y))
                    primary.history=(word&0x80000000u)>>1u;
            }
        } else if((pathFlags.x&0x40000000u)!=0u) {
            // Only this thread ever touches these four words. Load once,
            // after any pilot written earlier in this same dispatch.
            if(i==0u || phase==4u) {
                uint stride=w*h;
                noise=pilotNoise(uint4(shadowBits[tid],shadowBits[tid+stride],
                                      shadowBits[tid+2u*stride],shadowBits[tid+3u*stride]),manyLamps(d[1].y));
            }
            primary.noise=noise;
        }
#endif
#ifdef STAGE_GI
        if((phase&7u)==0u) shadowBits[giBase(banks.x+tid)]=0u;
#endif
        float2 xi=sequence2(phase,seed);
#ifdef STAGE_DI
        // Each prefix of two covers opposite quadrants. Each prefix
        // of four covers all quadrants, even after adaptive compaction.
        uint pairIndex=phase>>1u;
        xi=sequence2(pairIndex>>1u,seed);
        xi=frac(xi+.5f*float2((phase^pairIndex)&1u,phase&1u));
#endif
        float2 uv=2.f*(float2(x,y)+xi)/float2(w,h)-1.f;
        float3 ray=monitor?unit(d[5].xyz+uv.x*d[3].xyz+uv.y*d[4].xyz):hemisphere(axis,xi);
        float rangeT=monitor?1.e6f:6.f*d[2].w;
        Hit hit=trace(PASS origin,ray,rangeT,false);
        float3 light=monitor?d[6].rgb:float3(0,0,0);
        if(hit.id!=0u) {
            float3 p=origin+ray*hit.t, n=surfaceNormal(PASS hit,ray);
            light=shade(PASS hit,p,n,ray,lampSeed(seed+2u,phase),phase*3u,1u,tid,primary);
            if(monitor){
                float4 material=d[hit.id+6];
                float3 scatter=hemisphere(n,sequence2(phase*5u,seed+5u));
                bool metal=fract(random01(seed+7u)+float(phase)*.618033989f)<material.w;
                float roughness=d[hit.id+7].w;
                if(metal) scatter=unit(mix(reflect(ray,n),scatter,roughness*roughness));
                float3 start=p+n*.001f;
                float3 bounced=float3(0,0,0);
#ifdef STAGE_GI
                bool publish=(phase&7u)==0u;
#ifndef STAGE_TREE
                if(publish) diSource(tid,p,n,hit.id,0u,seed);
#endif
                Surface receiver={n,float3(0,0,0),material.rgb,roughness,1.f};
                bool fresh=true;
                float3 unused;
                if(!metal) fresh=!giReuse(tid,hit.id,receiver,start,-ray,phase,seed,bounced,unused);
                if(fresh) {
#endif
                    Hit other=trace(PASS start,scatter,1.e6f,false);
                    if(other.id!=0u) {
                        float3 q=start+scatter*other.t;
                        ShadowSample secondary={0u,0u,.5f,0u};
                        uint groupSize=manyLamps(d[1].y)?shadowGroup(primary):1u;
                        bounced=shade(PASS other,q,surfaceNormal(PASS other,scatter),scatter,
                                      seed+10u,phase*7u,groupSize,tid,secondary);
                    } else if(metal) bounced=d[6].rgb;
#ifdef STAGE_GI
                    if(metal && giNeedsGuide(tid,phase,hit.id,n,p)) {
                        float gloss=smoothstep(.3f,.8f,material.w)*(1.f-smoothstep(.0064f,.095f,roughness*roughness));
                        if(gloss>=.5f/15.f) giShape(tid,hit,n);
                        giMirror(tid,gloss,hit.t,other.t,other.id==0u);
                    }
                    if(publish && !metal) {
                        Bounce path=giPath(scatter,dot(n,scatter)*.318309886f);
                        if(other.id!=0u) giHit(path,start+scatter*other.t,surfaceNormal(PASS other,scatter),scatter,other.t);
                        giPublish(tid,path,bounced);
                    }
                }
                float3 contribution=max(0.f,min(material.rgb*bounced,64.f-light));
                indirectSum+=contribution;
                if(metal) specSum+=contribution;
#endif
                light+=material.rgb*bounced;
            }
        }
        float depth=hit.id==0u?0.f:hit.t*dot(ray,d[5].xyz);
#ifdef STAGE_BUDGET
        if(tier==0u) {
            if(i==0u) firstLight=clamp(light,0.f,64.f);
            else if(i==1u) {
                float3 delta=abs(firstLight-clamp(light,0.f,64.f));
                shadowBits[pathFlags.y+tid]=asuint((delta.x+delta.y+delta.z)/3.f);
            }
        }
#else
        if(record && phase<4u) {
            shadowBits[tid+phase*w*h]=packPilot(primary,light,manyLamps(d[1].y));
        }
#endif
        total+=float4(clamp(light,0.f,64.f),monitor?depth:hit.t);
#ifdef STAGE_TREE
        brightest=max(brightest,dot(clamp(light,0.f,64.f),float3(1,1,1)));
#endif
    }
#ifdef STAGE_BUDGET
    if(tier!=0u) {
        float4 pilots=2.f*image[tid];
        total+=pilots;
        samples+=2u;
#ifdef STAGE_TREE
        // Bound the brighter pilot by half the sum plus half the L1
        // difference. Refinement can also produce a new isolated spike.
        uint addr=pathFlags.y+tid;
        float residual=asfloat(shadowBits[addr]);
        float peak=max(brightest,.5f*(dot(pilots.rgb,float3(1,1,1))+3.f*residual));
        float energy=dot(total.rgb,float3(1,1,1));
        if(brightest>.75f*energy) residual=max(residual,brightest/(3.f*float(samples)));
        // After classification, use the sign to distinguish a repeated
        // highlight from an impulse. Keep the magnitude for spatial weights.
        shadowBits[addr]=asuint(peak<.65f*energy?-residual:residual);
#endif
    }
#endif
#ifdef STAGE_GI
    giAccumulate(tid,indirectSum,specSum,tier!=0u,samples);
#endif
    image[tid]=total/float(samples);
}
)FM";

