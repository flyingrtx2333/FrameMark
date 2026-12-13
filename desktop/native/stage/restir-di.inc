// Included after the material response, inside traceSource. D3D12 only.
R"FM(
#ifdef STAGE_DI
#ifndef STAGE_PBR
struct Surface {
    float3 n,f0,diffuse;
    float alpha,nv;
};
#endif

// Structure of arrays. The first pilot publishes one generation of fresh
// reservoirs. Keeping parents instead of feeding merged samples back into
// themselves bounds correlation and avoids counting duplicate ancestors.
uint diArea() { return uint(d[0].y)*uint(d[0].z); }
uint surfaceKey(uint id,float3 n) {
    uint3 q=uint3(saturate(n*.5f+.5f)*15.f+.5f);
    return (id&0xfffffu)|(q.x<<20u)|(q.y<<24u)|(q.z<<28u);
}
bool compatible(uint addr,uint key,float depth) {
    uint other=shadowBits[addr];
    if(!other || ((key^other)&0xfffffu)!=0u) return false;
    int3 shift=int3(20,24,28);
    float3 error=float3(int3((key>>shift)&15u)-int3((other>>shift)&15u));
    float z=asfloat(shadowBits[addr+diArea()]);
    return dot(error,error)<=2.f && abs(z-depth)<.012f*depth;
}
uint diSource(uint tid,float3 p,float3 n,uint id,uint slot,uint randomKey) {
    uint w=uint(d[0].y), h=uint(d[0].z), area=w*h;
    uint key=surfaceKey(id,n);
    float z=dot(p-d[2].xyz,unit(d[5].xyz));
    if(slot==0u) {
        shadowBits[banks.x+tid]=key;
        shadowBits[banks.x+tid+area]=asuint(z);
    }
    // Pilots read only the previous frame. Refinement reads neighbouring
    // pixels from this frame, after the pilot UAV barrier.
    bool temporal=slot<2u;
    uint bank=temporal?banks.y:banks.x;
    if(bank==0u) return 0u;
    int2 pixel=int2(tid%w,tid/w);
    if(temporal) {
        float3 delta=p-oldCamera[0].xyz;
        float3 x=oldCamera[1].xyz, y=oldCamera[2].xyz, f=oldCamera[3].xyz;
        z=dot(delta,unit(f));
        if(z<=.0001f) return 0u;
        float2 uv=float2(dot(delta,x),dot(delta,y))/max(float2(dot(x,x),dot(y,y)),1.e-12f);
        uv=.5f+.5f*uv*length(f)/z;
        if(any(uv<0.f) || any(uv>=1.f)) return 0u;
        pixel=int2(uv*float2(w,h));
    }
    if(slot!=0u) {
        int step=(randomKey&1u)?1:-1;
        pixel+=(randomKey&2u)?int2(step,0):int2(0,step);
    }
    if(any(pixel<0) || any(pixel>=int2(w,h))) return 0u;
    uint addr=bank+uint(pixel.y)*w+uint(pixel.x);
    if(!compatible(addr,key,z)) return 0u;
    if(slot==0u && banks.z!=0u) shadowBits[banks.x+tid+2u*area]=addr-bank+1u;
    return addr;
}

#ifdef STAGE_GI
bool skipLamp(uint i,float3 p,float3 n) {
    // A disk entirely behind the receiver, or viewed from behind,
    // cannot illuminate it. No random disk warp or BSDF is necessary.
    float4 lamp=d[8u+3u*i];
    if(lamp.w>.5f) {
        float3 delta=lamp.xyz-p;
        float r=lamp.w>2.5f?abs(d[9u+3u*i].w):0.f;
        if(dot(n,delta)<=-r || (lamp.w>2.5f && dot(delta,d[10u+3u*i].xyz)>=0.f))
            return true;
    }
    return false;
}
#endif

struct DirectSample {
    float3 rgb;
    float4 segment;
    float target;
};
DirectSample diEvaluate(Surface s,float3 p,float3 v,float width,float specular,uint code) {
#ifdef STAGE_TREE
    const uint lampBits=10u;
#else
    const uint lampBits=7u;
#endif
    uint i=code&((1u<<lampBits)-1u);
#ifdef STAGE_GI
    if(skipLamp(i,p,s.n)) return (DirectSample)0;
#endif
    // The random variate, not the old direction, is the sample domain.
    // Rebuild the glossy disk proposal and its PDF at the receiving hit.
    LampSamples draw=sampleLamp(i,p,reflect(-v,s.n),width,specular,.5f,dot(s.n,v),
                               3u*((code>>lampBits)&7u),code>>(lampBits+3u),false);
    LampRay ray=draw.first;
    DirectSample r;
    r.segment=float4(ray.direction,ray.stop);
#ifdef STAGE_PBR
    r.rgb=draw.energy*ray.gain*bsdf(s,v,ray.direction).rgb;
#else
    r.rgb=draw.energy*lampResponse(ray,s.n,-v,s.f0,s.diffuse,s.alpha,s.nv);
#endif
    r.target=max(r.rgb.x,max(r.rgb.y,r.rgb.z));
    return r;
}

float3 resampleDirect(Surface s,float3 p,float3 v,float width,float specular,
                      uint seed,uint phase,uint tid,uint instance,bool primary) {
    uint count=uint(d[1].y), slot=phase&7u, area=diArea();
    uint key=scramble(seed+phase*0x9e3779b9u+banks.w*0x27d4eb2du);
    uint diskSeed=seed+scramble((phase>>3u)+banks.w*0x85ebca6bu);
#ifdef STAGE_TREE
    uint sampleBits=(diskSeed<<13u)|(slot<<10u);
#else
    uint sampleBits=(diskSeed<<10u)|(slot<<7u);
#endif
    uint source=0;
    if(primary) source=diSource(tid,p,s.n,instance,slot,key);
    float3 result=0;
    uint stride=1u;
#ifdef STAGE_TREE
    // Increase stratification as the population grows. Keep the same
    // sixteen history pairs, distributed evenly across the primary cut.
    stride=count>=512u?4u:(count>=256u?2u:1u);
#endif
    uint bands=(primary?16u:8u)*stride;
#ifdef STAGE_TREE
    // Exclude these lights from every sampled stratum and history bank.
    [loop] for(uint j=0u;j<batch.z;j++) {
        DirectSample hard=diEvaluate(s,p,v,width,specular,sampleBits|treeLamp(j));
        if(hard.target>0.f) {
            if(trace(p,hard.segment.xyz,hard.segment.w,true).id==0u) result+=hard.rgb;
        }
    }
#endif
    [loop] for(uint band=0;band<bands;band++) {
        uint salt=scramble(key+band*0x85ebca6bu);
#ifdef STAGE_TREE
        // Antithetic subpixel pairs share the same stratum but traverse
        // complementary halves of its proposal distribution.
        float u=frac(random01(diskSeed+band*7331u+0x8da6b343u)+float(slot)*.5f+float(slot>>1u)*.381966f);
        Leaf leaf=sampleLeaf(bands+band,p,s.n,u);
        uint k=leaf.size;
        float inverseInclusion=leaf.inverse;
#else
        uint first=band*count/bands, size=(band+1u)*count/bands-first;
        uint k=min(size,primary?8u:6u);
        uint start=k==size?0u:uint(random01(salt)*float(size));
        float inverseInclusion=float(size)/float(k);
#endif
        float total=0, uniformWeight=0;
        uint selected=0, uniformCode=0;
        DirectSample chosen=(DirectSample)0;
        [loop] for(uint j=0;j<k;j++) {
#ifdef STAGE_TREE
            uint lamp=treeLamp(leaf.first+j);
#else
            uint lamp=first+start+j;
            if(lamp>=first+size) lamp-=size;
#endif
            uint code=sampleBits|lamp;
            DirectSample candidate=diEvaluate(s,p,v,width,specular,code);
            if(j==uint(random01(salt+28u)*float(k))) { uniformCode=code; uniformWeight=candidate.target; }
            total+=candidate.target;
            if(random01(salt+2u*j+2u)*total<candidate.target) {
                chosen=candidate;
                selected=code;
            }
        }
        bool stored=primary && band%stride==0u;
        uint plane=(6u+2u*(band/stride))*area;
        if(stored && slot==0u) {
            // A 1/8 uniform mixture preserves support across moving
            // lights, backfaces and glossy lobes. Include both proposal stages.
            bool fallback=total<=0.f || random01(salt+29u)<.125f;
            float t=fallback?uniformWeight:chosen.target;
            float q=total>0.f?.125f+.875f*float(k)*t/total:1.f;
            shadowBits[banks.x+tid+plane]=fallback?uniformCode:selected;
            shadowBits[banks.x+tid+plane+area]=asuint(inverseInclusion*float(k)/q);
        }
        // Both parents represent the entire stratum. Combine two
        // independently normalized estimates by weighted reservoir
        // sampling. The selected segment always pays current visibility.
        float mass=total*inverseInclusion;
        if(stored && source!=0u) {
            uint code=shadowBits[source+plane];
            float W=asfloat(shadowBits[source+plane+area]);
            DirectSample reused=diEvaluate(s,p,v,width,specular,code);
            float history=.125f*W*reused.target;
            mass=.875f*mass+history;
            if(random01(salt+31u)*mass<history) chosen=reused;
        }
        if(chosen.target>0.f) {
            if(trace(p,chosen.segment.xyz,chosen.segment.w,true).id==0u)
                result+=chosen.rgb*(mass/chosen.target);
        }
    }
    return result;
}
#endif
)FM"
