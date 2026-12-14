#pragma once
// Single transport kernel for both native APIs. The host has no user
// controlled shader inputs. All radiance and material colours are linear.
constexpr const char* traceSource = R"FM(
#ifdef __METAL_VERSION__
#include <metal_stdlib>
using namespace metal;
#ifdef STAGE_RT
#include <metal_raytracing>
using namespace raytracing;
#define PARAM device const float4* d,instance_acceleration_structure world,
#define PASS d,world,
#define INDEX(x) as_type<uint>(x)
#define BITS(x) as_type<float4>(x)
#else
#define PARAM device const float4* d,
#define PASS d,
#endif
#define LOOP
#else
StructuredBuffer<float4> d : register(t0);
RWStructuredBuffer<float4> image : register(u0);
RWStructuredBuffer<uint> shadowBits : register(u1);
cbuffer ShadowFlags : register(b0) { uint4 pathFlags; uint4 banks; float4 oldCamera[4]; uint4 batch; };
#ifdef STAGE_RT
RaytracingAccelerationStructure world : register(t1);
#define INDEX(x) asuint(x)
#define BITS(x) asfloat(x)
#endif
#define PARAM
#define PASS
#define LOOP [loop]
#define mix lerp
#define fract frac
#endif

struct Hit { float t; uint id; float2 uv; uint primitive; };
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
Hit traceRaw(PARAM float3 origin, float3 dir, float stop, bool shadow) {
    Hit hit;
    hit.t=stop; hit.id=0; hit.uv=float2(0,0); hit.primitive=0;
#ifdef STAGE_RT
    if(stop<=.00025f || dot(dir,dir)<1.e-12f) return hit;
    // A shadow ray may stop at any opaque blocker. All other rays must
    // return the closest surface, including instance and primitive indices.
    #ifdef __METAL_VERSION__
    intersector<triangle_data,instancing> query;
    query.assume_geometry_type(geometry_type::triangle);
    query.accept_any_intersection(shadow);
    auto result=query.intersect(ray(origin,dir,.00025f,stop),world,0xff);
    if(result.type==intersection_type::none) return hit;
    hit.t=result.distance;
    hit.id=uint(d[7].x)+result.instance_id*9u;
    hit.uv=result.triangle_barycentric_coord;
    hit.primitive=result.primitive_id;
    #else
    if(!all(isfinite(dir)) || !all(isfinite(origin)) || !isfinite(stop)) return hit;
    RayDesc r;
    r.Origin=origin; r.Direction=dir; r.TMin=.00025f; r.TMax=stop;
    RayQuery<RAY_FLAG_FORCE_OPAQUE | RAY_FLAG_SKIP_PROCEDURAL_PRIMITIVES> query;
    query.TraceRayInline(world,shadow?RAY_FLAG_ACCEPT_FIRST_HIT_AND_END_SEARCH:RAY_FLAG_NONE,255,r);
    while(query.Proceed()) {}
    if(query.CommittedStatus()!=COMMITTED_TRIANGLE_HIT) return hit;
    hit.t=query.CommittedRayT();
    hit.id=uint(d[7].x)+query.CommittedInstanceIndex()*9u;
    hit.uv=query.CommittedTriangleBarycentrics();
    hit.primitive=query.CommittedPrimitiveIndex();
    #endif
#else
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
    #endif
    return hit;
}
float3 perpendicular(float3 n) {
    return unit(cross(abs(n.y)<.9f?float3(0,1,0):float3(1,0,0),n));
}
float3 hemisphere(float3 n,float2 xi) {
    float phi=6.2831853f*xi.y;
    float3 t=perpendicular(n);
    return n*sqrt(1.f-xi.x)+sqrt(xi.x)*(cos(phi)*t+sin(phi)*cross(n,t));
}
#ifdef STAGE_RT
// Each hit locates the original indexed triangle. UV1 and UV2 are stored
// separately so scenes with just UV0 pay no extra vertex storage.
struct Face { uint3 v; uint3 index; uint extra; };
Face faceAt(PARAM Hit h) {
    float4 meta=d[h.id+8], mesh=d[uint(meta.x)];
    uint k=h.primitive*3u;
    Face f;
    f.index.x=INDEX(d[uint(mesh.y)+k/4u][k%4u]); k++;
    f.index.y=INDEX(d[uint(mesh.y)+k/4u][k%4u]); k++;
    f.index.z=INDEX(d[uint(mesh.y)+k/4u][k%4u]);
    f.v=uint(mesh.x)+2u*f.index;
    f.extra=meta.w>0.f?uint(d[7].w)+uint(meta.w):0u;
    return f;
}
struct Coords { float2 uv; float2 e; float2 f; };
Coords coordsAt(PARAM Face face,float2 bary,uint channel) {
    float2 a,b,c;
    if(channel==0u || face.extra==0u) {
        uint3 v=face.v;
        a=float2(d[v.x].w,d[v.x+1u].w);
        b=float2(d[v.y].w,d[v.y+1u].w);
        c=float2(d[v.z].w,d[v.z+1u].w);
    } else {
        uint3 i=face.extra+face.index;
        a=channel==1u?d[i.x].xy:d[i.x].zw;
        b=channel==1u?d[i.y].xy:d[i.y].zw;
        c=channel==1u?d[i.z].xy:d[i.z].zw;
    }
    Coords r;
    r.e=b-a; r.f=c-a; r.uv=a+r.e*bary.x+r.f*bary.y;
    return r;
}
uint samplerAt(PARAM uint id) {
    uint a=uint(d[7].w);
    return a+1u+uint(d[a].x)*6u+(id-1u)*3u;
}
uint wrapPixel(int i,int size,uint mode) {
    if(mode==0u) return uint(clamp(i,0,size-1));
    int j=(i%(2*size)+2*size)%(2*size);
    if(j<size) return uint(j);
    return uint(mode==1u?j-size:2*size-1-j);
}
float4 rgba(PARAM uint at,uint k,bool srgb) {
    uint bits=INDEX(d[at+k/4u][k%4u]);
    float4 v=float4(bits&255u,(bits>>8u)&255u,(bits>>16u)&255u,bits>>24u)/255.f;
    // Decode before bilinear filtering.
    if(srgb) v.rgb=v.rgb*(v.rgb*(v.rgb*.305306011f+.682171111f)+.012522878f);
    return v;
}
float4 readMap(PARAM uint id,Face face,float2 bary,float footprint) {
    if(id==0u) return float4(1,1,1,1);
    uint s=samplerAt(PASS id);
    float4 desc=d[s], r=d[s+1], t=d[s+2];
    uint flags=uint(r.w);
    Coords c=coordsAt(PASS face,bary,uint(t.w));
    float3 p=float3(c.uv,1.f);
    float2 uv=float2(dot(r.xyz,p),dot(t.xyz,p));
    if((flags&16u)!=0u) uv.y=1.f-uv.y;
    uint at=uint(d[7].w)+uint(desc.x);
    uint w=uint(desc.y), h=uint(desc.z);
    // Project the cone footprint through the triangle and UV transform.
    float area=abs((c.e.x*c.f.y-c.e.y*c.f.x)*(r.x*t.y-r.y*t.x));
    float pixels=footprint*area*float(w*h);
    LOOP for(uint level=1u;level<uint(desc.w) && pixels>2.f;level++) {
        at+=(w*h+3u)/4u;
        w=max(1u,w>>1u); h=max(1u,h>>1u); pixels*=.25f;
    }
    // Reduce repeated coordinates before the signed integer conversion.
    float2 q=clamp(uv,-65536.f,65536.f)*float2(w,h)-.5f;
    int2 i=int2(floor(q));
    float2 f=fract(q);
    uint x0=wrapPixel(i.x,int(w),flags&3u),x1=wrapPixel(i.x+1,int(w),flags&3u);
    uint y0=w*wrapPixel(i.y,int(h),(flags>>2u)&3u),y1=w*wrapPixel(i.y+1,int(h),(flags>>2u)&3u);
    bool srgb=(flags&32u)!=0u;
    return mix(mix(rgba(PASS at,x0+y0,srgb),rgba(PASS at,x1+y0,srgb),f.x),
               mix(rgba(PASS at,x0+y1,srgb),rgba(PASS at,x1+y1,srgb),f.x),f.y);
}
bool cutout(PARAM Hit hit) {
    uint id=uint(d[hit.id+8].z);
    if(id==0u) return false;
    uint m=uint(d[7].w)+1u+(id-1u)*6u;
    if(d[m+1].w<=0.f) return false;
    Face f=faceAt(PASS hit);
    return readMap(PASS uint(d[m].x),f,hit.uv,0.f).w*
           readMap(PASS uint(d[m+5].z),f,hit.uv,0.f).g<d[m+1].w;
}
float3 worldEdge(PARAM uint id,float3 e) {
    return float3(dot(d[id].xyz,e),dot(d[id+1].xyz,e),dot(d[id+2].xyz,e));
}

// Shared subpixel displacement keeps neighbouring primary rays coherent.
// Secondary rays still use independent pixel scrambles.
float2 liveOffset(uint phase) {
    return fract(float2(.5f,.5f)+float(phase%64u)*float2(.754877666f,.569840291f));
}
uint halves(float2 v) {
#ifdef __METAL_VERSION__
    return as_type<uint>(half2(v));
#else
    uint2 h=f32tof16(v);
    return h.x|(h.y<<16u);
#endif
}
// Live pixels are four uint32 words. RGB9E5 leaves room for view depths,
// previous UV, exact instance index and an octahedral normal without
// increasing readback traffic over a single RGBA32F still.
uint packRadiance(float3 c) {
    float peak=max(max(c.x,c.y),max(c.z,1.e-9f));
    uint exponent=uint(clamp(floor(log2(peak))+16.f,0.f,31.f));
    uint3 m=uint3(min(c*exp2(24.f-float(exponent))+.5f,511.f));
    return m.x|(m.y<<9u)|(m.z<<18u)|(exponent<<27u);
}
uint guideKey(PARAM Hit hit,float3 n) {
    n/=max(1.e-8f,abs(n.x)+abs(n.y)+abs(n.z));
    float2 oct=n.xy;
    if(n.z<0.f) oct=(1.f-abs(n.yx))*float2(n.x>=0.f?1.f:-1.f,n.y>=0.f?1.f:-1.f);
    uint2 b=uint2(saturate(.5f*oct+.5f)*255.f+.5f);
    return (hit.id-uint(d[7].x))/9u|(b.x<<16u)|(b.y<<24u);
}
float3 previousHit(PARAM Hit hit,float3 p) {
    uint prev=uint(d[7].y), endIndex=uint(d[7].z);
    if(prev==0u) return float3(0,0,0);
    if(hit.id<endIndex) {
        // The same barycentrics on the previous pose follow both joint
        // animation and morphs. Static vertices use their resident copy.
        uint3 v=faceAt(PASS hit).v;
        if(v.x<endIndex) v+=prev;
        float3 localP=d[v.x].xyz*(1.f-hit.uv.x-hit.uv.y)+d[v.y].xyz*hit.uv.x+d[v.z].xyz*hit.uv.y;
        uint m=prev+hit.id;
        p=worldEdge(PASS m,localP)+float3(d[m].w,d[m+1].w,d[m+2].w);
    }
    float3 delta=p-d[prev+2].xyz;
    float3 x=d[prev+3].xyz,y=d[prev+4].xyz,z=d[prev+5].xyz;
    float depth=dot(delta,unit(z));
    if(depth<=.0001f) return float3(0,0,0);
    float2 xy=float2(dot(delta,x)/max(dot(x,x),1.e-12f),dot(delta,y)/max(dot(y,y),1.e-12f));
    float2 uv=.5f+xy*(.5f*length(z)/depth);
    return float3(clamp(uv,-1.f,2.f),min(65504.f,depth));
}
#endif

Hit trace(PARAM float3 origin,float3 dir,float stop,bool shadow) {
#ifdef STAGE_RT
    uint atlas=uint(d[7].w);
    if(atlas!=0u && d[atlas].w>0.f) {
        // A masked surface can reveal another layer, also on shadow rays.
        float skipped=0.f;
        LOOP for(uint layer=0;layer<12;layer++){
            Hit h=traceRaw(PASS origin+dir*skipped,dir,stop-skipped,false);
            h.t+=skipped;
            // HLSL 2018 can evaluate both sides of logical operators. Never
            // read instance attributes for a miss.
            if(h.id==0u || layer==11u) return h;
            if(!cutout(PASS h)) return h;
            skipped=h.t;
        }
    }
#endif
    return traceRaw(PASS origin,dir,stop,shadow);
}

struct Surface {
    float3 n,geom,tangent,diffuse,f0,emission,sheen;
    float2 alpha;
    float coat,coatAlpha,sheenRough,ao,specChance,coatChance;
};
Surface surfaceAt(PARAM Hit h,float3 dir,float width) {
    Surface s;
    float4 base=d[h.id+6], light=d[h.id+7];
    s.ao=1.f; s.coat=0.f; s.coatAlpha=.1f; s.sheenRough=1.f;
    s.sheen=float3(0,0,0); s.f0=float3(.04f,.04f,.04f);
    float anisotropy=0.f;
    float3 w=float3(1.f-h.uv.x-h.uv.y,h.uv);
#ifdef STAGE_RT
    Face f=faceAt(PASS h);
    uint3 v=f.v;
    float4 meta=d[h.id+8];
    float3 e=worldEdge(PASS h.id,d[v.y].xyz-d[v.x].xyz);
    float3 g=worldEdge(PASS h.id,d[v.z].xyz-d[v.x].xyz);
    float3 area=cross(e,g);
    s.geom=unit(area);
    if(dot(s.geom,dir)>0.f) s.geom=-s.geom;
    float3 localN=d[v.x+1].xyz*w.x+d[v.y+1].xyz*w.y+d[v.z+1].xyz*w.z;
    s.n=meta.y>.5f?s.geom:unit(worldEdge(PASS h.id+3u,localN));
    if(dot(s.n,s.geom)<0.f) s.n=-s.n;
    if(dot(s.n,dir)>=0.f) s.n=s.geom;
    s.tangent=perpendicular(s.n);
    if(meta.z>0.f) {
        uint m=uint(d[7].w)+1u+(uint(meta.z)-1u)*6u;
        uint4 ids=uint4(d[m]);
        float4 info=d[m+1], layer=d[m+2], spec=d[m+3], fabric=d[m+4], extra=d[m+5];
        float footprint=width*width/max(1.e-12f,length(area)*max(.1f,-dot(s.geom,dir)));
        base.rgb*=readMap(PASS ids.x,f,h.uv,footprint).rgb;
        float4 orm=readMap(PASS ids.z,f,h.uv,footprint);
        light.w*=orm.g;
        base.w*=(ids.w==ids.z?orm:readMap(PASS ids.w,f,h.uv,footprint)).b;
        float ao=(uint(info.x)==ids.z?orm:readMap(PASS uint(info.x),f,h.uv,footprint)).r;
        s.ao=saturate(1.f+(ao-1.f)*info.z);
        light.rgb*=readMap(PASS uint(info.y),f,h.uv,footprint).rgb;
        s.coat=layer.z*readMap(PASS uint(extra.x),f,h.uv,footprint).r;
        float coatRough=layer.w*readMap(PASS uint(extra.y),f,h.uv,footprint).g;
        s.coatAlpha=max(.0064f,coatRough*coatRough);
        s.f0=saturate(spec.rgb);
        s.sheen=fabric.rgb; s.sheenRough=max(.07f,spec.w);
        anisotropy=fabric.w;
        if(ids.y!=0u || anisotropy>0.f) {
            uint channel=0u;
            if(ids.y!=0u) channel=uint(d[samplerAt(PASS ids.y)+2].w);
            Coords c=coordsAt(PASS f,h.uv,channel);
            float det=c.e.x*c.f.y-c.e.y*c.f.x;
            float3 u=(e*c.f.y-g*c.e.y)*sign(det);
            u-=s.n*dot(u,s.n);
            if(dot(u,u)>1.e-14f) {
                u=unit(u);
                float3 b=cross(s.n,u)*sign(dot(cross(s.n,u),g*c.e.x-e*c.f.x)*det);
                if(ids.y!=0u) {
                    float3 bump=2.f*readMap(PASS ids.y,f,h.uv,footprint).xyz-1.f;
                    float3 n=unit(u*bump.x*layer.x+b*bump.y*layer.y+s.n*bump.z);
                    if(dot(n,dir)<-.001f && dot(n,s.geom)>.01f) s.n=n;
                }
                float3 t=u*cos(extra.w)+b*sin(extra.w);
                s.tangent=unit(t-s.n*dot(t,s.n));
            }
        }
    }
#else
    s.n=unit(d[h.id+3].xyz*w.x+d[h.id+4].xyz*w.y+d[h.id+5].xyz*w.z);
    if(dot(s.n,dir)>0.f) s.n=-s.n;
    s.geom=s.n; s.tangent=perpendicular(s.n);
#endif
    s.emission=light.rgb;
    s.diffuse=base.rgb*(1.f-base.a);
    s.f0=mix(s.f0,base.rgb,base.a);
    float a=max(.0064f,light.w*light.w);
    s.alpha=float2(mix(a,1.f,anisotropy*anisotropy),a);
    s.specChance=mix(.2f,1.f,base.a);
    s.coatChance=.18f*s.coat;
    return s;
}

)FM"
R"FM(
// Sky pixels are linear radiance, north pole first. Rotation affects both
// illumination and the backdrop, sky EV only affects the camera.
float4 sky(PARAM float3 dir,bool camera) {
#ifdef STAGE_RT
    uint atlas=uint(d[7].w);
    if(atlas!=0u && d[atlas].z>0.f) {
        float4 desc=d[samplerAt(PASS uint(d[atlas].z))];
        uint start=atlas+uint(desc.x), w=uint(desc.y), h=uint(desc.z);
        float2 uv=float2(fract(.5f+(atan2(dir.z,dir.x)+d[3].w)*.159154943f),
                         acos(clamp(dir.y,-1.f,1.f))*.318309886f);
        float2 p=uv*float2(w,h)-.5f;
        float2 f=fract(p);
        int2 i=int2(floor(p));
        uint x0=(uint(i.x+int(w)))%w,x1=(x0+1u)%w;
        uint y0=start+uint(max(i.y,0))*w,y1=start+uint(min(i.y+1,int(h)-1))*w;
        float3 color=mix(mix(d[y0+x0].rgb,d[y0+x1].rgb,f.x),mix(d[y1+x0].rgb,d[y1+x1].rgb,f.x),f.y);
        uint x=min(w-1u,uint(uv.x*float(w))),y=min(h-1u,uint(uv.y*float(h)));
        float4 row=d[start+w*h+y];
        float pdf=dot(d[start+y*w+x].rgb,float3(.2126f,.7152f,.0722f))*row.y+row.z;
        return float4(color*d[1].w*(camera?d[4].w:1.f),pdf);
    }
#endif
    return float4(d[6].rgb*(camera?1.f:d[1].w/(d[4].w>0.f?d[4].w:1.f)),0.f);
}
#ifdef STAGE_RT
// Return an index and a continuous uniform position within that cell.
float2 invertCDF(PARAM uint start,uint size,uint channel,float xi) {
    uint lo=0u,hi=size-1u;
    LOOP while(lo<hi) {
        uint mid=(lo+hi)/2u;
        if(d[start+mid][channel]>xi) hi=mid;
        else lo=mid+1u;
    }
    float a=lo==0u?0.f:d[start+lo-1u][channel];
    float b=d[start+lo][channel];
    return float2(float(lo),saturate((xi-a)/max(1.e-15f,b-a)));
}
float3 chooseSky(PARAM float2 xi) {
    uint a=uint(d[7].w);
    float4 desc=d[samplerAt(PASS uint(d[a].z))];
    uint start=a+uint(desc.x),w=uint(desc.y),h=uint(desc.z);
    float2 row=invertCDF(PASS start+w*h,h,0u,xi.y);
    float2 col=invertCDF(PASS start+uint(row.x)*w,w,3u,xi.x);
    float phi=((col.x+col.y)/float(w)-.5f)*6.2831853f-d[3].w;
    float dy=3.14159265f/float(h);
    float ct=mix(cos(row.x*dy),cos((row.x+1.f)*dy),row.y);
    float st=sqrt(max(0.f,1.f-ct*ct));
    return float3(st*cos(phi),ct,st*sin(phi));
}
#endif

// Evaluate the same mixture we sample. The returned RGB includes N.L and
// alpha holds the complete proposal density in solid angle.
float fifth(float x) { float q=x*x; return q*q*x; }
float ggxExtent(Surface s,float3 v,float nv) {
    float2 t=float2(dot(v,s.tangent),dot(v,cross(s.n,s.tangent)))*s.alpha;
    return sqrt(nv*nv+dot(t,t));
}
#ifdef STAGE_GI
float4 bsdfLobes(Surface s,float3 v,float3 l,out float3 diffuse) {
    diffuse=0.f;
#else
float4 bsdf(Surface s,float3 v,float3 l) {
#endif
    float nl=dot(s.n,l);
    if(nl<=0.f || dot(s.geom,l)<=0.f) return float4(0,0,0,0);
    float nv=max(.0001f,dot(s.n,v));
    float3 h=unit(l+v);
    float nh=saturate(dot(s.n,h)), vh=saturate(dot(h,v));
    float2 q=float2(dot(h,s.tangent),dot(h,cross(s.n,s.tangent)))/s.alpha;
    float k=dot(q,q)+nh*nh;
    float dist=.318309886f/(s.alpha.x*s.alpha.y*k*k);
    float gv=ggxExtent(s,v,nv);
    float vis=.5f/max(1.e-8f,nl*gv+nv*ggxExtent(s,l,nl));
    float3 F=s.f0+(1.f-s.f0)*fifth(saturate(1.f-vh));
    float3 baseLobe=s.diffuse*(1.f-F)*.318309886f;
    float3 brdf=baseLobe+F*(dist*vis);
    float pdf=mix(nl*.318309886f,dist*.5f/(nv+gv),s.specChance);
    if(dot(s.sheen,s.sheen)>0.f) {
        float inv=1.f/s.sheenRough;
        float sheenD=(2.f+inv)*.159154943f*pow(max(0.f,1.f-nh*nh),.5f*inv);
        baseLobe*=1.f-.157f*s.sheen;
        brdf=brdf*(1.f-.157f*s.sheen)+s.sheen*sheenD/(4.f*max(.001f,nl+nv-nl*nv));
    }
    if(s.coat>0.f) {
        float a2=s.coatAlpha*s.coatAlpha;
        float t=nh*nh*(a2-1.f)+1.f;
        float dc=.318309886f*a2/(t*t);
        float gc=sqrt(nv*nv*(1.f-a2)+a2);
        float vc=.5f/max(1.e-8f,nl*gc+nv*sqrt(nl*nl*(1.f-a2)+a2));
        float fc=s.coat*(.04f+.96f*fifth(saturate(1.f-vh)));
        baseLobe*=1.f-fc;
        brdf=brdf*(1.f-fc)+dc*vc*fc;
        pdf=mix(pdf,dc*.5f/(nv+gc),s.coatChance);
    }
#ifdef STAGE_GI
    diffuse=baseLobe*nl;
#endif
    return float4(brdf*nl,pdf);
}
#ifdef STAGE_GI
float4 bsdf(Surface s,float3 v,float3 l) {
    float3 unused;
    return bsdfLobes(s,v,l,unused);
}
#endif
float3 scatter(Surface s,float3 v,float u,float2 xi) {
    if(u>=s.coatChance+(1.f-s.coatChance)*s.specChance) return hemisphere(s.n,xi);
    float2 alpha=u<s.coatChance?float2(s.coatAlpha,s.coatAlpha):s.alpha;
    // GGX visible-normal sampling avoids wasted paths at grazing angles.
    float3 bitangent=cross(s.n,s.tangent);
    float3 view=unit(float3(dot(s.tangent,v)*alpha.x,dot(bitangent,v)*alpha.y,dot(s.n,v)));
    float3 t=unit(view.z<.99999f?float3(-view.y,view.x,0):float3(1,0,0));
    float phi=xi.y*6.2831853f;
    float2 disk=sqrt(xi.x)*float2(cos(phi),sin(phi));
    disk.y=mix(sqrt(max(0.f,1.f-disk.x*disk.x)),disk.y,.5f*(1.f+view.z));
    float3 localH=t*disk.x+cross(view,t)*disk.y+view*sqrt(max(0.f,1.f-dot(disk,disk)));
    float3 h=unit(s.tangent*localH.x*alpha.x+bitangent*localH.y*alpha.y+s.n*max(0.f,localH.z));
    return reflect(-v,h);
}

#define STAGE_PBR
)FM"
#include "light-tree.inc"
#include "restir-di.inc"
#include "restir-gi.inc"
R"FM(
float3 directLight(PARAM Surface s,float3 p,float3 v,uint seed,uint phase,uint groupSize,SHADOW_REF path) {
    float3 sum=s.emission;
    float3 mirror=reflect(-v,s.n);
    float width=sqrt(s.alpha.x*s.alpha.y);
    float specular=s.specChance;
    if(s.coat>.0f && s.coatAlpha<width) {
        width=s.coatAlpha;
        specular=max(.5f*s.coat,specular*.5f);
    }
    uint count=uint(d[1].y);
    float projection=manyLamps(d[1].y)?dot(s.n,v):0.f;
    if(groupSize==1u) {
        LOOP for(uint i=0u;i<count;i++) {
            uint bit=i<24u?(1u<<(i&31u)):0u;
            if((path.reusable&bit)!=0u && (path.visible&bit)==0u) continue;
#ifdef STAGE_GI
            if(skipLamp(i,p,s.n)) continue;
#endif
            LampSamples draws=sampleLamp(PASS i,p,mirror,width,specular,path.noise,projection,phase,seed,true);
            LampRay lamp=draws.first;
            float3 value;
            float4 segment;
            if(draws.paired) {
                // Opposite samples share one visibility query. Select
                // using the response before the lamp colour is applied.
                LampRay other=draws.other;
                LampGroup pool={0.f,float3(0,0,0),float4(0,0,0,0)};
                uint key=seed+phase*0x9e3779b9u+i*997u+0x3c6ef372u;
                pool=offerLight(pool,lamp,bsdf(s,v,lamp.direction).rgb*lamp.gain,key);
                pool=offerLight(pool,other,bsdf(s,v,other.direction).rgb*other.gain,key+1u);
                if(pool.total<=0.f) continue;
                value=pool.normalized*(.5f*pool.total);
                segment=pool.segment;
            } else {
                if(lamp.gain<=0.f || dot(s.n,lamp.direction)<=0.f || dot(s.geom,lamp.direction)<=0.f) continue;
                value=bsdf(s,v,lamp.direction).rgb*lamp.gain;
                segment=float4(lamp.direction,lamp.stop);
            }
            if((path.reusable&bit)==0u) {
                if(trace(PASS p,segment.xyz,segment.w,true).id!=0u) continue;
                path.visible|=bit;
            }
            sum+=draws.energy*value;
        }
        return sum;
    }
    // Keep the first hit exact. At later bounces, evaluate the BSDF
    // for each candidate but trace one shadow per nonempty group.
    LOOP for(uint start=0u;start<count;start+=groupSize) {
        LampGroup pool={0.f,float3(0,0,0),float4(0,0,0,0)};
        LOOP for(uint i=start;i<min(start+groupSize,count);i++) {
#ifdef STAGE_GI
            if(skipLamp(i,p,s.n)) continue;
#endif
            LampSamples draws=sampleLamp(PASS i,p,mirror,width,specular,path.noise,projection,phase,seed,false);
            LampRay lamp=draws.first;
            if(lamp.gain<=0.f || dot(s.n,lamp.direction)<=0.f || dot(s.geom,lamp.direction)<=0.f) continue;
            uint key=seed+phase*0x9e3779b9u+i*997u+0xb5297a4du;
            pool=offerLight(pool,lamp,draws.energy*lamp.gain*bsdf(s,v,lamp.direction).rgb,key);
        }
        if(pool.total>0.f) {
            if(trace(PASS p,pool.segment.xyz,pool.segment.w,true).id==0u)
                sum+=pool.normalized*pool.total;
        }
    }
    return sum;
}

// Power heuristic for the two proposals that can reach an environment
// light. Mesh hits never contribute a second copy of the sky.
float mis(float p,float other) {
    return p*p/max(1.e-20f,p*p+other*other);
}
float4 transport(PARAM float3 origin,float3 dir,float rangeT,bool monitor,uint seed,uint phase,uint tid,SHADOW_REF primary
#ifdef STAGE_GI
                 ,inout float3 indirectSum,inout float3 specSum
#endif
                 ) {
    float3 weight=float3(1,1,1), sum=float3(0,0,0);
    float depth=0.f, travel=0.f, previousPdf=0.f;
    uint limit=d[6].w>0.f?uint(d[6].w):2u;
#ifdef STAGE_RT
    bool live=d[0].x>1.5f;
    float3 prior=float3(0,0,0);
    uint keyBits=0u;
    uint a=uint(d[7].w);
    bool env=a!=0u && d[a].z>0.f && d[1].w>0.f;
#endif
#ifdef STAGE_GI
    float3 localLight=0.f, specShare=0.f;
    float gloss=0.f;
    Bounce path=(Bounce)0;
    float3 direct=0.f, throughput=1.f;
    bool publish=(phase&7u)==0u;
#endif
    LOOP for(uint hop=0u;hop<=limit;hop++) {
        Hit hit=trace(PASS origin,dir,rangeT,hop==limit);
#ifdef STAGE_GI
        if(hop==1u && gloss>0.f) giMirror(tid,gloss,travel,hit.t,hit.id==0u);
#endif
        if(hop==0u) depth=monitor?(hit.id==0u?0.f:hit.t*dot(dir,unit(d[5].xyz))):hit.t;
        if(hit.id==0u) {
            if(monitor || hop!=0u) {
                float4 light=sky(PASS dir,hop==0u);
                float scale=hop==0u || light.w==0.f?1.f:mis(previousPdf,light.w);
#ifdef STAGE_GI
                if(hop==0u) localLight=light.rgb;
                if(hop==1u && publish) {
                    path.normal=asuint(light.w);
                    giPublish(tid,path,light.rgb);
                    publish=false;
                }
#endif
                sum+=weight*light.rgb*scale;
            }
            break;
        }
        if(hop==limit) break;
        travel+=hit.t;
        Surface s=surfaceAt(PASS hit,dir,travel*d[5].w);
#ifdef STAGE_GI
        if(hop==1u && publish) giHit(path,origin+dir*hit.t,s.geom,dir,hit.t);
#endif
#ifdef STAGE_RT
        if(live && hop==0u) {
            prior=previousHit(PASS hit,origin+dir*hit.t);
            keyBits=guideKey(PASS hit,s.n);
        }
#endif
        float3 p=origin+dir*hit.t+s.geom*.0008f;
        uint key=seed+31u+hop*113u;
        ShadowSample samplePath={0u,0u,.5f,0u};
        uint lightKey=key;
        if(hop==0u) {
            samplePath=primary;
            lightKey=lampSeed(key,phase);
        }
        uint groupSize=(hop==0u || !manyLamps(d[1].y))?1u:shadowGroup(primary);
#ifdef STAGE_DI
        float width=sqrt(s.alpha.x*s.alpha.y), specular=s.specChance;
        if(s.coat>0.f && s.coatAlpha<width) {
            width=s.coatAlpha;
            specular=max(.5f*s.coat,specular*.5f);
        }
        uint instance=hit.id;
#ifdef STAGE_RT
        instance=1u+(hit.id-uint(d[7].x))/9u;
#endif
#if defined(STAGE_GI) && !defined(STAGE_TREE)
        if(hop==0u && publish) diSource(tid,p,s.n,instance,0u,key);
        sum+=weight*directLight(PASS s,p,-dir,lightKey,phase*(3u+hop*6u),groupSize,samplePath);
#else
        sum+=weight*(s.emission+resampleDirect(s,p,-dir,width,specular,lightKey,phase,tid,instance,hop==0u));
#endif
#else
        sum+=weight*directLight(PASS s,p,-dir,lightKey,phase*(3u+hop*6u),groupSize,samplePath);
#endif
        if(hop==0u) primary.visible=samplePath.visible;
        if(hop+1u==limit && d[1].w<=0.f) break;
        weight*=s.ao;
#ifdef STAGE_RT
        if(env) {
            float3 sun=chooseSky(PASS sequence2(phase*(7u+hop*6u),key+8u));
            float4 b=bsdf(s,-dir,sun);
            if(b.w>0.f && trace(PASS p,sun,1.e6f,true).id==0u) {
                float4 light=sky(PASS sun,false);
                sum+=weight*b.rgb*light.rgb*(mis(light.w,b.w)/max(1.e-12f,light.w));
            }
        }
#endif
#ifdef STAGE_GI
        if(hop==0u) {
            localLight=sum;
            // A below-surface draw has zero mass but still counts in M.
            if(publish) shadowBits[giBase(banks.x+tid)]=asuint(-1.f);
            float3 indirect;
            if(!publish) {
                if(giReuse(tid,instance,s,p,-dir,phase,key,indirect,specShare)) {
                    sum+=weight*indirect;
                    break;
                }
                if((phase&7u)>=2u) {
                    float3 pilotSpec;
                    float3 pilot=giPilots(tid,pilotSpec);
                    specShare=saturate(pilotSpec/max(pilot,1.e-12f));
                    sum+=pilot;
                    break;
                }
            }
        }
#endif
        float2 xi=sequence2(phase*(5u+hop*6u),key+2u);
        float u=fract(random01(key+5u)+float(phase)*.618033989f);
        float3 l=scatter(s,-dir,u,xi);
#ifdef STAGE_GI
        // Split the evaluated BSDF, not the random sampling technique.
        float3 baseLobe;
        float4 b=bsdfLobes(s,-dir,l,baseLobe);
        if(hop==0u) specShare=saturate(1.f-baseLobe/max(b.rgb,1.e-12f));
#else
        float4 b=bsdf(s,-dir,l);
#endif
        if(b.w<=1.e-10f) break;
        weight*=b.rgb/b.w;
        previousPdf=b.w;
#ifdef STAGE_GI
        if(max(max(weight.x*throughput.x,weight.y*throughput.y),weight.z*throughput.z)<.0001f) break;
        if(hop==0u && u<s.coatChance+(1.f-s.coatChance)*s.specChance) {
            if(giNeedsGuide(tid,phase,instance,s.n,p)) {
                float sharp=u<s.coatChance?s.coatAlpha:max(s.alpha.x,s.alpha.y);
                float fraction=u<s.coatChance?s.coat:smoothstep(.42f,.85f,s.specChance);
                gloss=fraction*(1.f-smoothstep(.0064f,.095f,sharp));
                if(gloss>=.5f/15.f) giShape(tid,hit,s.n);
            }
        }
        if(hop==0u && publish) {
            path=giPath(l,b.w);
            direct=sum;
            throughput=weight;
            sum=0.f;
            weight=1.f;
        }
#else
        if(max(max(weight.x,weight.y),weight.z)<.0001f) break;
#endif
        origin=p; dir=l; rangeT=1.e6f;
    }
#ifdef STAGE_GI
    if(path.invPdf>0.f && publish) giPublish(tid,path,sum);
    sum=direct+throughput*sum;
    float3 contribution=max(0.f,min(sum,64.f)-localLight);
    indirectSum+=contribution;
    specSum+=specShare*contribution;
#endif
    sum=clamp(sum,0.f,64.f);
#ifdef STAGE_RT
    if(live) {
        uint4 packedPixel=uint4(packRadiance(sum),halves(float2(min(depth,65504.f),prior.z)),halves(prior.xy),keyBits);
        return BITS(packedPixel);
    }
#endif
    return float4(sum,depth);
}

#ifdef __METAL_VERSION__
kernel void render(device const float4* d [[buffer(0)]],device float4* image [[buffer(1)]],
#ifdef STAGE_RT
                   instance_acceleration_structure world [[buffer(2)]],
#endif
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
#ifdef STAGE_RT
        if(d[0].x>1.5f) xi=liveOffset(phase);
#endif
        float2 uv=2.f*(float2(x,y)+xi)/float2(w,h)-1.f;
        float3 lens=float3(0,0,0);
        if(monitor && d[2].w>0.f) {
            float2 aperture=sequence2(phase*13u,seed+11u);
            float angle=6.2831853f*aperture.y;
            lens=d[2].w*sqrt(aperture.x)*(cos(angle)*unit(d[3].xyz)+sin(angle)*unit(d[4].xyz));
        }
        float3 ray=monitor?unit(d[5].xyz+uv.x*d[3].xyz+uv.y*d[4].xyz-lens):hemisphere(axis,xi);
        float rangeT=monitor?1.e6f:6.f*d[2].w;
        float4 result=transport(PASS origin+lens,ray,rangeT,monitor,seed,phase,tid,primary
#ifdef STAGE_GI
                                ,indirectSum,specSum
#endif
                                );
#ifdef STAGE_RT
        // Do not perform floating point operations on packed motion bits.
        if(d[0].x>1.5f) { image[tid]=result; return; }
#endif
#ifdef STAGE_BUDGET
        if(tier==0u) {
            if(i==0u) firstLight=result.rgb;
            else if(i==1u) {
                float3 delta=abs(firstLight-result.rgb);
                shadowBits[pathFlags.y+tid]=asuint((delta.x+delta.y+delta.z)/3.f);
            }
        }
#else
        if(record && phase<4u) {
            shadowBits[tid+phase*w*h]=packPilot(primary,result.rgb,manyLamps(d[1].y));
        }
#endif
        total+=result;
#ifdef STAGE_TREE
        brightest=max(brightest,dot(result.rgb,float3(1,1,1)));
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

