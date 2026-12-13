// Fresh paths only. The pilot bank is immutable during refinement;
// merged paths never become proposals in a later frame.
R"FM(
#ifdef STAGE_GI
uint giBase(uint surface) {
#ifdef STAGE_TREE
    return surface+38u*diArea();
#else
    return surface+6u*diArea();
#endif
}
// Share the variance word with SVGF. The upper half contains four
// bits of history length, four of glossy confidence and eight of
// reflected distance / total length. A sky miss is at infinity.
void giMirror(uint tid,float strength,float nearT,float farT,bool sky) {
    uint gloss=uint(15.f*saturate(strength)+.5f);
    if(!gloss) return;
    float r=sky?1.f:farT/max(.0001f,nearT+farT);
    uint ratio=uint(255.f*saturate(r)+.5f);
    shadowBits[banks.x+tid+3u*diArea()]|=(gloss<<24u)|(ratio<<16u);
}
uint giPack(float3 d0) {
    uint3 v=uint3(saturate(d0*.5f+.5f)*1023.f+.5f);
    return v.x|(v.y<<10u)|(v.z<<20u);
}
float3 giUnpack(uint bits) {
    uint3 v=(bits>>uint3(0,10,20))&1023u;
    return unit(float3(v)*(2.f/1023.f)-1.f);
}
// A diffuse first draw on mixed materials need not discard motion from
// a glossy second pilot. Both pilots run serially in the same invocation.
// Never borrow a guide across a silhouette or from the refinement queue.
bool giNeedsGuide(uint tid,uint phase,uint id,float3 n,float3 p) {
    uint slot=phase&7u;
    if(slot==0u) return true;
    if(slot!=1u) return false;
    uint at=banks.x+tid;
    if(shadowBits[at+3u*diArea()]&0x0f000000u) return false;
    return compatible(at,surfaceKey(id,n),dot(p-d[2].xyz,unit(d[5].xyz)));
}
// Signed normal derivative in a tangent frame. Retain both axes: a
// cylinder changes parallax across its axis but not along the axis.
// Direct RGB is still unused here. Its three planes are retired at resolve.
void giShape(uint tid,Hit h,float3 n) {
    if(!banks.z || !banks.y || all(d[2].xyz==oldCamera[0].xyz)) return;
    uint size=diArea(), at=banks.x+tid;
    uint packed=giPack(n);
    shadowBits[at+5u*size]=packed;
    shadowBits[at+4u*size]=0u;
#ifdef STAGE_RT
    if(d[h.id+8].y>.5f) return;
    uint3 v=faceAt(h).v;
    float3 e=worldEdge(h.id,d[v.y].xyz-d[v.x].xyz);
    float3 g=worldEdge(h.id,d[v.z].xyz-d[v.x].xyz);
    float3 a=worldEdge(h.id+3u,d[v.x+1].xyz);
    float3 u=worldEdge(h.id+3u,d[v.y+1].xyz-d[v.x+1].xyz);
    float3 w=worldEdge(h.id+3u,d[v.z+1].xyz-d[v.x+1].xyz);
#else
    float3 e=d[h.id+1].xyz-d[h.id].xyz, g=d[h.id+2].xyz-d[h.id].xyz;
    float3 a=d[h.id+3].xyz;
    float3 u=d[h.id+4].xyz-a, w=d[h.id+5].xyz-a;
#endif
    if(dot(u,u)+dot(w,w)==0.f) return;
    // Project the derivative of the normalized, interpolated normal.
    // Reject slivers and large normal-map perturbations.
    float3 raw=a+h.uv.x*u+h.uv.y*w;
    float scale=dot(raw,n);
    if(scale*scale<.99f*dot(raw,raw) || abs(scale)<1.e-8f) return;
    n=giUnpack(packed);
    float3 t=unit(cross(abs(n.y)<.9f?float3(0,1,0):float3(1,0,0),n));
    float3 b=cross(n,t);
    float det=dot(cross(e,g),n);
    if(det*det<1.e-8f*dot(e,e)*dot(g,g) || abs(det)<1.e-12f) return;
    float3 du=(u*dot(g,b)-w*dot(e,b))/(det*scale);
    float3 dv=(w*dot(e,t)-u*dot(g,t))/(det*scale);
    float3 S=float3(dot(du,t),.5f*(dot(du,b)+dot(dv,t)),dot(dv,b));
    if(!all(abs(S)<65504.f)) return;
    uint3 bits=f32tof16(S);
    shadowBits[at+4u*size]=bits.x|(bits.y<<16u);
    shadowBits[at+3u*size]=bits.z;
}
// A single fresh proposal has inverse weight 1/pdf. Store the second
// vertex, outgoing radiance and reciprocal geometry term in ten planes.
// A sky path stores its direction and environment proposal PDF instead.
struct Bounce {
    float3 vertex;
    float invG, invPdf;
    uint normal, incident;
};
Bounce giPath(float3 l,float pdf) {
    Bounce b=(Bounce)0;
    b.vertex=l;
    b.incident=giPack(l);
    b.invPdf=1.f/max(pdf,1.e-10f);
    return b;
}
void giHit(inout Bounce b,float3 p,float3 n,float3 l,float t) {
    float cosOut=-dot(n,l);
    if(cosOut<=.025f || t<=.003f) b.invPdf=0.f;
    b.vertex=p;
    b.normal=giPack(n);
    b.invG=t*t/max(cosOut,.025f);
}
void giPublish(uint tid,Bounce b,float3 radiance) {
    uint at=giBase(banks.x+tid), size=diArea();
    if(b.invPdf<=0.f || !all(isfinite(radiance))) return;
    shadowBits[at]=asuint(b.invPdf);
    shadowBits[at+size]=asuint(b.invG);
    shadowBits[at+2u*size]=b.normal;
    shadowBits[at+3u*size]=b.incident;
    [unroll] for(uint k=0;k<3;k++) {
        shadowBits[at+(4u+k)*size]=asuint(b.vertex[k]);
        shadowBits[at+(7u+k)*size]=asuint(radiance[k]);
    }
}
// Planes 10..12 keep total indirect light at full precision until the
// direct subtraction. 15..16 carry a bounded half-precision subset.
// Refinement reads only its own pilot colours, never a neighbour's.
float3 giPilots(uint tid,out float3 reflected) {
    uint n=diArea(), at=giBase(banks.x+tid)+10u*n;
    uint rg=shadowBits[at+5u*n];
    reflected=f16tof32(uint3(rg&65535u,rg>>16u,shadowBits[at+6u*n]&65535u));
    return asfloat(uint3(shadowBits[at],shadowBits[at+n],shadowBits[at+2u*n]));
}
void giAccumulate(uint tid,float3 sum,float3 reflected,bool refine,uint samples) {
    uint n=diArea(), addr=giBase(banks.x+tid)+10u*n;
    if(refine) {
        float3 pilot;
        sum+=2.f*giPilots(tid,pilot);
        reflected+=2.f*pilot;
    }
    float inv=rcp(float(samples));
    [unroll] for(uint k=0;k<3;k++) shadowBits[addr+k*n]=asuint(sum[k]*inv);
    uint3 bits=f32tof16(min(sum,reflected)*inv);
    shadowBits[addr+5u*n]=bits.x|(bits.y<<16u);
    shadowBits[addr+6u*n]=bits.z;
}
struct IndirectReservoir {
    float total, count;
    float3 chroma;
#ifdef STAGE_PBR
    float3 specShare;
#endif
    float4 segment;
};
void giOffer(inout IndirectReservoir r,uint source,Surface s,float3 p,float3 v,uint seed) {
    uint at=giBase(source), size=diArea();
    float invPdf=asfloat(shadowBits[at]);
    if(invPdf<0.f) { r.count+=1.f; return; }
    if(invPdf==0.f) return;
    float invG=asfloat(shadowBits[at+size]);
    float3 vertex, incoming;
    [unroll] for(uint k=0;k<3;k++) {
        vertex[k]=asfloat(shadowBits[at+(4u+k)*size]);
        incoming[k]=asfloat(shadowBits[at+(7u+k)*size]);
    }
    float3 l=vertex;
    float distance=1.e6f, jacobian=1.f;
    if(invG>0.f) {
        float3 delta=vertex-p;
        float d2=dot(delta,delta);
        if(d2<=9.e-6f) return;
        float inv=rsqrt(d2);
        l=delta*inv;
        // Shift solid angle between the source and receiving surfaces.
        float3 n=giUnpack(shadowBits[at+2u*size]);
        jacobian=-dot(n,l)*invG/d2;
        // Retain rejected connections as null observations instead of
        // conditioning the reservoir on only distant, unobstructed paths.
        if(jacobian<.5f || jacobian>2.f ||
           dot(l,giUnpack(shadowBits[at+3u*size]))<.995f) {
            r.count+=1.f;
            return;
        }
        distance=d2*inv-.0008f;
    }
#ifdef STAGE_PBR
    float3 diffuse;
    float4 b=bsdfLobes(s,v,l,diffuse);
    float ratio=b.w*invPdf*jacobian;
    if(ratio<=0.f) { r.count+=1.f; return; }
    if(ratio<.25f || ratio>4.f) return;
    if(invG==0.f) {
        float skyPdf=asfloat(shadowBits[at+2u*size]);
        incoming*=b.w*b.w/max(1.e-20f,b.w*b.w+skyPdf*skyPdf);
    }
    float3 rgb=b.rgb*incoming*(invPdf*jacobian);
#else
    float ratio=dot(s.n,l)*.318309886f*invPdf*jacobian;
    if(ratio<=0.f) { r.count+=1.f; return; }
    if(ratio<.25f || ratio>4.f) return;
    float3 rgb=incoming*ratio;
#endif
    // Count zero-radiance paths too. Excluding them biases corners bright.
    float mass=max(rgb.x,max(rgb.y,rgb.z));
    r.count+=1.f;
    r.total+=mass;
    if(random01(seed)*r.total<mass) {
        r.chroma=rgb/mass;
#ifdef STAGE_PBR
        r.specShare=saturate(1.f-diffuse/max(b.rgb,1.e-12f));
#endif
        r.segment=float4(l,distance);
    }
}
bool giPreviousPixel(float3 p,out int2 pixel,out float z) {
    uint w=uint(d[0].y), h=uint(d[0].z);
    pixel=int2(0,0);
    float3 delta=p-oldCamera[0].xyz;
    float3 x=oldCamera[1].xyz, y=oldCamera[2].xyz, f=oldCamera[3].xyz;
    z=dot(delta,unit(f));
    if(z<=.0001f) return false;
    float2 uv=float2(dot(delta,x),dot(delta,y))/max(float2(dot(x,x),dot(y,y)),1.e-12f);
    uv=.5f+.5f*uv*length(f)/z;
    if(any(uv<0.f) || any(uv>=1.f)) return false;
    pixel=min(int2(w,h)-1,int2(uv*float2(w,h)));
    return true;
}
bool giReuse(uint tid,uint instance,Surface s,float3 p,float3 v,uint phase,uint seed,out float3 value,
             out float3 specShare) {
    specShare=0.f;
    value=0.f;
    uint slot=phase&7u;
    if(slot==0u) return false;
    // The second pilot may read only the completed previous bank.
    // Refinement slots are launched after the current pilot barrier.
    bool previous=slot==1u;
    if(previous && (!banks.z || !banks.y)) return false;
#ifdef STAGE_PBR
    if(s.specChance>.52f || s.coat>.4f) return false;
#endif
    uint w=uint(d[0].y), h=uint(d[0].z);
    int2 here=int2(tid%w,tid/w);
    float depth=dot(p-d[2].xyz,unit(d[5].xyz));
    uint key=surfaceKey(instance,s.n);
    // Common random numbers avoid changing the whole spatial pattern
    // when the camera moves by only a fraction of a pixel.
    uint rng=scramble(seed+phase*0x85ebca6bu);
    IndirectReservoir r=(IndirectReservoir)0;
    int2 prev;
    float z;
    uint bank=banks.x;
    if(banks.z && banks.y && giPreviousPixel(p,prev,z)) {
        uint addr=banks.y+uint(prev.y)*w+uint(prev.x);
        if(compatible(addr,key,z)) giOffer(r,addr,s,p,v,rng);
        if(previous) {
            here=prev;
            depth=z;
            bank=banks.y;
        }
    } else if(previous) return false;
    // Cycle through three different neighbours including diagonals.
    [loop] for(uint j=0u;j<3u;j++) {
        uint code=(rng+3u*j)&7u;
        int2 step=int2(code&1u?1:-1,code&2u?1:-1);
        if(code<4u) step=(code&1u)?int2(step.y,0):int2(0,step.y);
        int2 q=here+step;
        if(any(q<0) || any(q>=int2(w,h))) continue;
        uint addr=bank+uint(q.y)*w+uint(q.x);
        if(compatible(addr,key,depth)) giOffer(r,addr,s,p,v,rng+j+1u);
    }
    if(r.count==0.f) return false;
#ifdef STAGE_PBR
    specShare=r.specShare;
#endif
    // Pay visibility at the receiver for the selected path only.
    if(r.total>0.f && trace(p,r.segment.xyz,r.segment.w,true).id==0u)
        value=r.chroma*(r.total/r.count);
    return true;
}
#endif
)FM"
