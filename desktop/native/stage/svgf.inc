// Indirect-only SVGF. The two banks retain fine-scale colour and moments.
// Reuse the retired queue/output range between refinement and final resolve.
R"HLSL(
#ifdef STAGE_GI
uint bounceAddress(uint guide) {
#ifdef STAGE_TREE
    return guide+48u*area();
#else
    return guide+16u*area();
#endif
}
float3 readRGB(uint addr) {
    uint n=area();
    return asfloat(uint3(scratch[addr],scratch[addr+n],scratch[addr+2u*n]));
}
float luminance(float3 c) { return dot(c,float3(.2126f,.7152f,.0722f)); }
float surfaceWeight(uint key,float z,uint k,float otherZ,float stride) {
    if(!k || ((key^k)&0xfffffu)!=0u) return 0.f;
    int3 shift=int3(20,24,28);
    float3 dn=float3(int3((key>>shift)&15u)-int3((k>>shift)&15u));
    float dz=(otherZ-z)/(.0001f+.018f*stride*z);
    return rcp(1.f+dot(dn,dn)+dz*dz);
}
uint temporary(uint i) { return base+area()+i; }
uint packPair(float2 v) {
    uint2 bits=f32tof16(v);
    return bits.x|(bits.y<<16u);
}
float2 unpackPair(uint v) { return f16tof32(uint2(v&65535u,v>>16u)); }
float4 readPacked(uint addr) {
    uint n=area();
    return float4(unpackPair(scratch[addr]),unpackPair(scratch[addr+n]));
}
float4 readSpec(uint addr) { return readPacked(addr+5u*area()); }
// Bits 4..11 are free after moving diffuse variance into packed B/A.
// A point sample has zero spread. Two equally weighted taps reach one.
float historySpread(uint state) { return float((state>>4u)&255u)/255.f; }
struct History { float3 rgb; float2 prior; uint state; };
History loadLobe(uint addr,uint state,bool spec) {
    History h;
    h.rgb=readPacked(addr+(spec?5u:0u)*area()).rgb;
    h.prior=unpackPair(scratch[addr+(spec?2u:3u)*area()]);
    h.state=state;
    return h;
}
// Intersect the old view with the tangent plane first, then solve
// the linearised reflection condition in its two principal directions.
// S = dN/dP is signed. A cylindrical surface has one flat direction.
bool curveShift(float3 surface,float3 delta,float3 n,float3 S,float r,
                inout float3 ray,inout float3 expectedNormal) {
    float facing=dot(n,ray);
    if(facing>=-.0001f) return false;
    float3 t=normalize(cross(abs(n.y)<.9f?float3(0,1,0):float3(1,0,0),n));
    float3 b=cross(n,t);
    float3 origin=surface+delta;
    float3 planar=ray*(dot(n,origin)/facing)-origin;
    float2 step0=float2(dot(t,planar),dot(b,planar));
    float3 view=-normalize(surface);
    float2 u=float2(dot(t,view),dot(b,view));
    float3 M=float3(1.f-u.x*u.x,-u.x*u.y,1.f-u.y*u.y);
    float2 rhs=step0-u*dot(u,step0);
    float3 A=M-2.f*dot(n,surface)*r*S;
    float det=A.x*A.z-A.y*A.y;
    // Reject nearly singular focusing configurations and large rotations.
    if(abs(det)<.0001f*max(1.f,dot(A,A))) return false;
    float2 dx=float2(dot(A.zy*float2(1,-1),rhs),dot(A.yx*float2(-1,1),rhs))/det;
    float2 dn=float2(dot(S.xy,dx),dot(S.yz,dx));
    if(dot(dn,dn)>.04f || dot(dx,dx)>.09f*dot(surface,surface)) return false;
    expectedNormal=normalize(n+dn.x*t+dn.y*b);
    ray=origin+dx.x*t+dx.y*b-.5f*dot(dx,dn)*n;
    return dot(expectedNormal,ray)<-.0001f;
}

// A plane keeps the original virtual point. Its scaled direction is
// finite even for an environment hit (r = 1).
History reflectedHistory(uint i,uint key,float z,uint guide,float gloss) {
    float r=float((guide>>16u)&255u)/255.f;
    uint w=width(), h=uint(d[0].z), at=banks.x+i;
    float2 uv=(float2(i%w,i/w)+.5f)*2.f/float2(w,h)-1.f;
    float3 eye=d[5].xyz+uv.x*d[3].xyz+uv.y*d[4].xyz;
    float3 surface=eye*(z*rsqrt(max(1.e-12f,dot(d[5].xyz,d[5].xyz))));
    float3 delta=d[2].xyz-oldCamera[0].xyz;
    float3 ray=surface+(1.f-r)*delta;
    uint packed=scratch[at+5u*area()];
    float3 normal=normalize(float3((packed>>uint3(0,10,20))&1023u)*(2.f/1023.f)-1.f);
    uint pair=scratch[at+4u*area()];
    float3 S=f16tof32(uint3(pair&65535u,pair>>16u,guide&65535u));
    bool curved=any(S!=0.f);
    float3 predicted=normal;
    if(curved) {
        if(!curveShift(surface,delta,normal,S,r,ray,predicted)) return (History)0;
    } else if(dot(normal,ray)>=-.0001f) return (History)0;
    float3 x=oldCamera[1].xyz, y=oldCamera[2].xyz, f=oldCamera[3].xyz;
    float focal=length(f);
    float vz=dot(ray,f)/max(focal,1.e-6f);
    if(vz<=.0001f) return (History)0;
    float2 q=float2(dot(ray,x),dot(ray,y))/max(float2(dot(x,x),dot(y,y)),1.e-12f);
    q=.5f+.5f*q*focal/vz;
    if(!all(q>=0.f) || !all(q<1.f)) return (History)0;
    float expected=curved?vz:vz*dot(surface+delta,normal)/dot(normal,ray);
    if(expected<=0.f) return (History)0;
    float3 target=floor(saturate(predicted*.5f+.5f)*15.f+.5f);
    // Image boundaries are at integer coordinates, sample centres at i+.5.
    // Validate each tap before weighting either colour or raw moments.
    float2 uvOld=q*float2(w,h);
    int2 centre=int2(uvOld);
    float2 deltaPx=uvOld-.5f-float2(centre);
    // Broad lobes have no single sharp virtual point. Use their
    // nearest reliable hit instead of spreading the motion estimate.
    float2 fxy=gloss>.85f?abs(deltaPx):0.f;
    // Temper small weights to limit repeated diffusion of bright edges.
    fxy=lerp(fxy,smoothstep(0.f,1.f,fxy),.25f);
    int2 dir=int2(sign(deltaPx));
    History h0=(History)0;
    float mass=0.f, best=0.f, square=0.f, meanSquare=0.f;
    // Start at the nearest centre. Horizontal motion needs only two taps.
    uint end=(fxy.x>.001f?1u:0u)|(fxy.y>.001f?2u:0u);
    [loop] for(uint j=0u;j<=end;j++) {
        int2 off=int2(j&1u,j>>1u);
        int2 p=centre+off*dir;
        float2 t=lerp(1.f-fxy,fxy,float2(off));
        float weight=t.x*t.y;
        if(weight<.001f || any(uint2(p)>=uint2(w,h))) continue;
        uint old=banks.y+uint(p.y)*w+uint(p.x), other=scratch[old];
        if(!other || ((key^other)&0xfffffu)) continue;
        float3 dn=target-float3((other>>uint3(20,24,28))&15u);
        if(dot(dn,dn)>2.f) continue;
        float prevZ=asfloat(scratch[old+area()]);
        if(abs(expected-prevZ)>.02f*expected) continue;
        uint addr=bounceAddress(old), state=scratch[addr+4u*area()];
        if(!(state&15u) || !(state&0x0f000000u)) continue;
        float oldR=float((state>>16u)&255u)/255.f;
        if(abs(1.f-oldR-prevZ*(1.f-r)/vz)>.04f+.22f*(1.f-gloss)) continue;
        History tap=loadLobe(addr,state,true);
        h0.rgb+=weight*tap.rgb;
        h0.prior+=weight*tap.prior;
        mass+=weight;
        square+=weight*weight;
        meanSquare+=weight*tap.prior.x*tap.prior.x;
        if(weight>best) { best=weight; h0.state=state; }
    }
    // Do not magnify a sliver across an occlusion boundary.
    if(mass<.45f) return (History)0;
    h0.rgb/=mass;
    h0.prior/=mass;
    // Separate within-tap temporal variance from the local gradient.
    float gradient=max(0.f,meanSquare/mass-h0.prior.x*h0.prior.x);
    h0.prior.y-=.85f*gloss*gloss*gradient;
    float footprint=saturate(2.f*(1.f-square/(mass*mass)));
    h0.state=(h0.state&~0xff0u)|(uint(255.f*footprint+.5f)<<4u);
    return h0;
}
float2 moments(float3 rgb) {
    float y=luminance(rgb);
    return float2(y,y*y);
}
float variance(float2 m) { return max(0.f,m.y-m.x*m.x); }

// The signals have independent motion, rejection, history length and
// moments. Do not let a moving reflection invalidate the diffuse history.
float4 accumulateLobe(float3 rgb,float2 local,History h,bool valid,bool spec,
                      out uint age,out uint result) {
    age=valid?1u:0u;
    float2 m=moments(rgb);
    float spatial=variance(local);
    uint state=h.state;
    uint previous=spec?(state&15u):(state>>28u);
    if(previous) {
        float3 history=h.rgb;
        float2 prior=h.prior;
        float sigma=sqrt(max(spatial,.25f*variance(prior)));
        float oldY=luminance(history);
        float shift=abs(oldY-local.x);
        // The first moment precedes spatial feedback. Recover part
        // of its lost peak only when both time and signal agree.
        if(spec && previous>=2u && (state&0x0f000000u)>=0x0d000000u) {
            float gloss=float((state>>24u)&15u)/15.f;
            float coherent=saturate(prior.x*prior.x/(1.e-6f+prior.y));
            float footprint=historySpread(state);
            float restore=clamp((prior.x-oldY)/max(oldY,.0001f),0.f,.25f+.125f*footprint);
            // The curved-footprint filter already favours resolved
            // peaks. Limit feedback there and on weak glossy lobes.
            float blend=(state&32768u)?.25f:.5f;
            blend+=footprint*((state&32768u)?.15f:.40f);
            history*=1.f+blend*gloss*gloss*coherent*restore;
            // The history footprint straddles a bright edge even after
            // the current observation goes dark. Attenuate that residual.
            float dark=saturate(1.f-2.f*m.x/(oldY+.0001f));
            history*=1.f-.45f*footprint*dark*saturate(1.f-2.f*coherent);
        }
        float trust=saturate(2.f-shift/(.003f+.12f*local.x+1.5f*sigma));
        age=1u+uint(trust*min(previous,7u));
        float keep=1.f-rcp(float(age));
        rgb=lerp(rgb,history,keep);
        m=lerp(m,prior,keep);
    }
    result=packPair(m);
    float v=lerp(spatial,variance(m),saturate((float(age)-1.f)/5.f));
    return float4(rgb,v/max(1.f,float(age)));
}

)HLSL"
R"HLSL(
// One 8x8 block and its one-pixel border. Cache only the data used
// by the two variance estimates, not the full RGB path state.
groupshared uint tileKey[100], tileGuide[100];
groupshared float tileZ[100];
groupshared float4 tileMoments[100];

void stageMoments(uint k,uint key,float z,uint guide,float3 diffuse,float3 spec) {
    tileKey[k]=key;
    tileZ[k]=z;
    tileGuide[k]=guide;
    tileMoments[k]=float4(moments(diffuse),moments(spec));
}

[numthreads(8,8,1)]
void reproject(uint3 id:SV_DispatchThreadID,uint3 lane:SV_GroupThreadID,uint index:SV_GroupIndex) {
    uint w=width(), h=uint(d[0].z), n=area();
    bool inside=id.x<w && id.y<h;
    // Padded threads still populate their shared slots and reach the
    // barrier. Keep every global read in range, even on a 2x2 image.
    uint i=min(id.y*w+id.x,n-1u);
    uint at=banks.x+i, key=inside?scratch[at]:0u, addr=bounceAddress(at);
    float3 total=readRGB(addr);
    float3 spec=min(total,readSpec(addr).rgb);
    float3 diffuse=total-spec;
    float z=key?asfloat(scratch[at+n]):0.f;
    uint guide=scratch[at+3u*n];
    uint center=11u+10u*lane.y+lane.x;
    stageMoments(center,key,z,guide,diffuse,spec);
    if(index<36u) {
        // Two complete rows and two side columns excluding their corners.
        uint2 edge=index<20u?uint2(index%10u,index<10u?0u:9u):
                             uint2(index<28u?0u:9u,1u+((index-20u)&7u));
        uint2 q=id.xy-lane.xy+edge-1u;
        uint j=banks.x+min(q.y*w+q.x,n-1u);
        uint k=q.x<w && q.y<h?scratch[j]:0u;
        float3 c=readRGB(bounceAddress(j));
        float3 s=min(c,readSpec(bounceAddress(j)).rgb);
        stageMoments(edge.y*10u+edge.x,k,k?asfloat(scratch[j+n]):0.f,scratch[j+3u*n],c-s,s);
    }
    GroupMemoryBarrierWithGroupSync();
    if(!inside) return;
    float4 sum=image[i];
    image[i]=float4(max(0.f,sum.rgb-total),sum.w);
    float gloss=float((guide>>24u)&15u)/15.f;
    bool fillMiss=gloss>0.f && ((guide>>16u)&255u)==255u;
    float2 support=0.f;
    float4 local=tileMoments[center];
    float mass=1.f;
    if(key) {
        [unroll] for(int dy=-1;dy<=1;dy++) {
            [unroll] for(int dx=-1;dx<=1;dx++) {
                if(!dx && !dy) continue;
                uint j=center+10*dy+dx;
                float weight=surfaceWeight(key,z,tileKey[j],tileZ[j],1.f);
                float4 m=tileMoments[j];
                if(fillMiss) {
                    uint g=tileGuide[j], r=(g>>16u)&255u;
                    if((g&0x0f000000u) && r<255u) support+=float2(r,1.f)*weight*(.001f+m.z);
                }
                local+=weight*m;
                mass+=weight;
            }
        }
    }
    local/=mass;
    if(fillMiss && support.y>.01f)
        guide=(guide&0x0f00ffffu)|(uint(support.x/support.y+.5f)<<16u);
    bool valid=key!=0u && z>0.f && abs(z-sum.w)<=.012f*z;
    History hd=(History)0, hs=(History)0;
    uint footprint=0u;
    if(valid && banks.z && banks.y) {
        uint pixel=scratch[at+2u*n];
        bool moving=any(d[2].xyz!=oldCamera[0].xyz) || any(d[3].xyz!=oldCamera[1].xyz) ||
                    any(d[4].xyz!=oldCamera[2].xyz) || any(d[5].xyz!=oldCamera[3].xyz);
        bool project=gloss>0.f && moving;
        // A dark 3x3 mirror neighbourhood has no signal to carry.
        // Keep the diffuse link independent, including at mirror edges.
        if(project && (gloss<=.85f || local.z>0.f)) {
            hs=reflectedHistory(i,key,z,guide,gloss);
            footprint=hs.state&0xff0u;
        }
        if(pixel && pixel<=n) {
            uint old=bounceAddress(banks.y+pixel-1u), state=scratch[old+4u*n];
            if(state>>28u) hd=loadLobe(old,state,false);
            if((state&15u) && (!project || (!hs.state && gloss<=.85f))) {
                hs=loadLobe(old,state,true);
                hs.state&=~0xff0u;
            }
        }
    }
    // A changing mirror normal compresses reflected detail. Preserve
    // resolved highlights only when this angular footprint is significant.
    uint curved=0u;
    if(gloss>0.f) {
        uint pair=scratch[at+4u*n];
        float3 S=f16tof32(uint3(pair&65535u,pair>>16u,guide&65535u));
        float reach=z*float((guide>>16u)&255u)/255.f;
        if(dot(S,S)*reach*reach>.04f) curved=32768u;
    }
    uint ageD,ageS,mD,mS;
    float4 a=accumulateLobe(diffuse,local.xy,hd,valid,false,ageD,mD);
    float4 b=accumulateLobe(spec,local.zw,hs,valid,true,ageS,mS);
    scratch[addr+3u*n]=mD;
    // Only the owning lane reads its precise normal. Reuse that slot
    // until filterFine can safely retire the raw blue plane (halo reads).
    scratch[at+5u*n]=mS;
    scratch[addr+4u*n]=(ageD<<28u)|(guide&0x0fff0000u)|ageS|curved|footprint;
    uint t=temporary(i);
    scratch[t]=packPair(a.xy);
    scratch[t+n]=packPair(a.zw);
    scratch[t+2u*n]=packPair(b.xy);
    scratch[t+3u*n]=packPair(b.zw);
}

struct Lobes { float4 diffuse,spec; };
Lobes waveInput(uint i,bool fine) {
    Lobes r;
    uint addr=fine?temporary(i):bounceAddress(banks.x+i);
    r.diffuse=readPacked(addr);
    r.spec=readPacked(addr+(fine?2u:5u)*area());
    return r;
}
// Both scales share addresses and surface tests but never mix lobe
// radiance or variance. Only the fine scale feeds the next frame.
Lobes wavelet(uint i,bool fine) {
    uint at=banks.x+i, key=scratch[at];
    Lobes center=waveInput(i,fine);
    if(!key) return center;
    uint state=scratch[bounceAddress(at)+4u*area()];
    float gloss=float((state>>24u)&15u)/15.f;
    // A fully dark, confident mirror with zero variance has no
    // local support. Keep gathering for rough or mixed surfaces.
    if(gloss>.85f && !any(center.diffuse) && !any(center.spec)) return center;
    gloss*=gloss;
    int step=fine?1:2;
    int2 p=int2(i%width(),i/width());
    float z=asfloat(scratch[at+area()]);
    float2 y=float2(luminance(center.diffuse.rgb),luminance(center.spec.rgb));
    // Protect thin, resolved highlights. Keep the stronger gather for
    // a noisy dark tail, where weak spatial filtering amplifies flicker.
    float signal=y.y*y.y;
    float detail=(state&32768u)?gloss*signal/(signal+.8f*center.spec.w+1.e-6f):0.f;
    float2 scale=float2(10.f,10.f-3.f*gloss-4.f*detail);
    float2 gain=float2(1.f,1.f-(fine?.1f:.32f)*gloss-(fine?.4f:.55f)*detail);
    // Interpolated history already filters the mirror. Back off the
    // spatial pass only where a resolved signal survived reprojection.
    float footprint=historySpread(state);
    float resolved=signal/(signal+.5f*center.spec.w+1.e-6f);
    gain.y*=1.f-(fine?.82f:.45f)*gloss*footprint*resolved;
    Lobes total=center;
    float2 mass=1.f;
    [unroll] for(int dy=-1;dy<=1;dy++) {
        [unroll] for(int dx=-1;dx<=1;dx++) {
            int2 q=p+step*int2(dx,dy);
            if((!dx && !dy) || any(q<0) || any(q>=int2(width(),d[0].z))) continue;
            uint j=q.x+q.y*width();
            float surface=surfaceWeight(key,z,scratch[banks.x+j],asfloat(scratch[banks.x+j+area()]),float(step));
            if(surface==0.f) continue;
            Lobes b=waveInput(j,fine);
            float2 diff=y-float2(luminance(b.diffuse.rgb),luminance(b.spec.rgb));
            float2 v=.000004f+scale*float2(center.diffuse.w+b.diffuse.w,center.spec.w+b.spec.w);
            float2 w=surface*(dx*dy==0?.82f:.62f)*gain*v/(v+diff*diff);
            total.diffuse+=float4(b.diffuse.rgb,w.x*b.diffuse.w)*w.x;
            total.spec+=float4(b.spec.rgb,w.y*b.spec.w)*w.y;
            mass+=w;
        }
    }
    total.diffuse/=float4(mass.xxx,mass.x*mass.x);
    total.spec/=float4(mass.yyy,mass.y*mass.y);
    return total;
}
[numthreads(64,1,1)]
void filterFine(uint i:SV_DispatchThreadID) {
    uint n=area();
    if(i>=n) return;
    Lobes value=wavelet(i,true);
    uint at=bounceAddress(banks.x+i);
    scratch[at]=packPair(value.diffuse.xy);
    scratch[at+n]=packPair(value.diffuse.zw);
    scratch[at+2u*n]=scratch[banks.x+i+5u*n];
    scratch[at+5u*n]=packPair(value.spec.xy);
    scratch[at+6u*n]=packPair(value.spec.zw);
}
#endif
)HLSL"
