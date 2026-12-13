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
float surfaceWeight(uint key,float z,uint other,float stride) {
    uint k=scratch[other];
    if(!k || ((key^k)&0xfffffu)!=0u) return 0.f;
    int3 shift=int3(20,24,28);
    float3 dn=float3(int3((key>>shift)&15u)-int3((k>>shift)&15u));
    float dz=(asfloat(scratch[other+area()])-z)/(.0001f+.018f*stride*z);
    return rcp(1.f+dot(dn,dn)+dz*dz);
}
// For a plane mirror, the virtual point is the first hit extended by
// the reflected segment. Scale it by 1 - parallax so the sky is finite.
// The return value is a one-based link into the *indirect* history only.
uint reflectedPixel(uint i,uint key,float z,uint guide,float gloss) {
    float r=float((guide>>16u)&255u)/255.f;
    uint w=width(), h=uint(d[0].z);
    float2 uv=(float2(i%w,i/w)+.5f)*2.f/float2(w,h)-1.f;
    float3 eye=d[5].xyz+uv.x*d[3].xyz+uv.y*d[4].xyz;
    float3 surface=eye*(z*rsqrt(max(1.e-12f,dot(d[5].xyz,d[5].xyz))));
    float3 delta=d[2].xyz-oldCamera[0].xyz;
    float3 ray=surface+(1.f-r)*delta;
    float3 x=oldCamera[1].xyz, y=oldCamera[2].xyz, f=oldCamera[3].xyz;
    float focal=length(f);
    float vz=dot(ray,f)/max(focal,1.e-6f);
    if(vz<=.0001f) return 0u;
    float2 q=float2(dot(ray,x),dot(ray,y))/max(float2(dot(x,x),dot(y,y)),1.e-12f);
    q=.5f+.5f*q*focal/vz;
    if(!all(q>=0.f) || !all(q<1.f)) return 0u;
    uint2 p=min(uint2(q*float2(w,h)),uint2(w-1u,h-1u));
    uint pixel=p.y*w+p.x;
    uint old=banks.y+pixel, other=scratch[old];
    if(!other || ((key^other)&0xfffffu)) return 0u;
    // The ray from the previous eye must still intersect this receiver
    // before the virtual point. Reject a changed tangent or occluder.
    uint3 shift=uint3(20,24,28);
    float3 nc=float3((key>>shift)&15u);
    float3 dn=nc-float3((other>>shift)&15u);
    if(dot(dn,dn)>1.f) return 0u;
    float3 normal=nc-7.5f;
    float denom=dot(normal,ray);
    if(denom>=-.0001f) return 0u;
    float expected=vz*dot(surface+delta,normal)/denom;
    float prevZ=asfloat(scratch[old+area()]);
    if(expected<=0.f || abs(expected-prevZ)>.02f*expected) return 0u;
    uint prev=scratch[bounceAddress(old)+4u*area()];
    if(((prev>>24u)&15u)==0u) return 0u;
    float oldR=float((prev>>16u)&255u)/255.f;
    float error=abs(1.f-oldR-prevZ*(1.f-r)/vz);
    if(error>.04f+.22f*(1.f-gloss)) return 0u;
    return pixel+1u;
}

uint temporary(uint i) { return base+area()+4u*i; }

[numthreads(64,1,1)]
void reproject(uint i:SV_DispatchThreadID) {
    uint n=area();
    if(i>=n) return;
    uint at=banks.x+i, key=scratch[at], addr=bounceAddress(at);
    float4 sum=image[i];
    float3 rgb=readRGB(addr);
    // Keep direct lighting separate throughout both spatial passes.
    image[i]=float4(max(0.f,sum.rgb-rgb),sum.w);
    float z=key?asfloat(scratch[at+n]):0.f;
    float y=luminance(rgb);
    float2 moments=float2(y,y*y);
    uint guide=scratch[at+3u*n]&0x0fff0000u;
    float gloss=float(guide>>24u)/15.f;
    uint ratio=(guide>>16u)&255u;
    // Nearby specular observations help a pilot that missed a thin
    // reflected light. The staging plane is immutable until resolve.
    bool fillMiss=gloss>0.f && ratio==255u;
    float2 support=0.f;
    float2 local=moments;
    float mass=1.f;
    int2 p=int2(i%width(),i/width());
    // Newly exposed pixels need a spatial variance estimate until enough
    // frames have been accepted for this particular surface.
    [loop] for(int dy=-1;dy<=1;dy++) {
        [loop] for(int dx=-1;dx<=1;dx++) {
            int2 q=p+int2(dx,dy);
            if(!key || (!dx && !dy) || any(q<0) || any(q>=int2(width(),d[0].z))) continue;
            uint j=banks.x+q.x+q.y*width();
            float w=surfaceWeight(key,z,j,1.f);
            float l=luminance(readRGB(bounceAddress(j)));
            if(fillMiss) {
                uint g=scratch[j+3u*n];
                uint r=(g>>16u)&255u;
                if(g && r<255u) support+=float2(r,1.f)*w*(.001f+l);
            }
            local+=w*float2(l,l*l);
            mass+=w;
        }
    }
    local/=mass;
    float spatial=max(0.f,local.y-local.x*local.x);
    if(fillMiss && support.y>.01f)
        guide=(guide&0x0f000000u)|(uint(support.x/support.y+.5f)<<16u);
    uint pixel=scratch[at+2u*n];
    uint age=1u;
    // Mixed foreground/background coverage must neither consume history
    // nor seed the next frame with the wrong surface's radiance.
    if(!key || z<=0.f || abs(z-sum.w)>.012f*z) age=0u;
    if(age && banks.z && banks.y && gloss>0.f && any(d[2].xyz!=oldCamera[0].xyz)) {
        uint linked=reflectedPixel(i,key,z,guide,gloss);
        if(linked || gloss>.85f) pixel=linked;
    }
    if(age && banks.z && banks.y && pixel && pixel<=n) {
        uint old=bounceAddress(banks.y+pixel-1u);
        uint previous=scratch[old+4u*n]>>28u;
        if(previous) {
            float3 history=readRGB(old);
            uint pair=scratch[old+3u*n];
            float2 prior=f16tof32(uint2(pair&65535u,pair>>16u));
            float sigma=sqrt(max(spatial,.25f*(prior.y-prior.x*prior.x)));
            float shift=abs(luminance(history)-local.x);
            float trust=saturate(2.f-shift/(.003f+.12f*local.x+1.5f*sigma));
            age=1u+uint(trust*min(previous,7u));
            float keep=1.f-rcp(float(age));
            rgb=lerp(rgb,history,keep);
            moments=lerp(moments,prior,keep);
        }
    }
    float temporal=max(0.f,moments.y-moments.x*moments.x);
    float variance=lerp(spatial,temporal,saturate((float(age)-1.f)/5.f));
    uint2 halfs=f32tof16(moments);
    scratch[addr+3u*n]=halfs.x|(halfs.y<<16u);
    scratch[addr+4u*n]=(age<<28u)|guide;
    uint outAt=temporary(i);
    uint4 bits=asuint(float4(rgb,variance/max(1.f,float(age))));
    [unroll] for(uint c=0;c<4;c++) scratch[outAt+c]=bits[c];
}

float4 waveInput(uint i,bool fine) {
    if(fine) {
        uint t=temporary(i);
        return asfloat(uint4(scratch[t],scratch[t+1u],scratch[t+2u],scratch[t+3u]));
    }
    uint addr=bounceAddress(banks.x+i);
    return float4(readRGB(addr),f16tof32(scratch[addr+4u*area()]&65535u));
}
// Two non-decimated scales. Propagate variance with squared coefficients.
// Only the first scale feeds history to avoid recursively blurring detail.
float4 wavelet(uint i,bool fine) {
    uint at=banks.x+i, key=scratch[at];
    float4 center=waveInput(i,fine);
    if(!key) return center;
    uint state=scratch[bounceAddress(at)+4u*area()];
    float gloss=float((state>>24u)&15u)/15.f;
    gloss*=gloss;
    int step=fine?1:2;
    int2 p=int2(i%width(),i/width());
    float z=asfloat(scratch[at+area()]);
    float y=luminance(center.rgb);
    float4 total=center;
    float mass=1.f;
    [loop] for(int dy=-1;dy<=1;dy++) {
        [loop] for(int dx=-1;dx<=1;dx++) {
            int2 q=p+step*int2(dx,dy);
            if((!dx && !dy) || any(q<0) || any(q>=int2(width(),d[0].z))) continue;
            uint j=q.x+q.y*width();
            float w=surfaceWeight(key,z,banks.x+j,float(step));
            if(w==0.f) continue;
            float4 b=waveInput(j,fine);
            float diff=y-luminance(b.rgb);
            float v=.000004f+lerp(10.f,7.f,gloss)*(center.w+b.w);
            w*=1.f-(fine?.1f:.32f)*gloss;
            w*=(dx*dy==0?.82f:.62f)*v/(v+diff*diff);
            total+=float4(b.rgb,w*b.w)*w;
            mass+=w;
        }
    }
    return total/float4(mass,mass,mass,mass*mass);
}
[numthreads(64,1,1)]
void filterFine(uint i:SV_DispatchThreadID) {
    uint n=area();
    if(i>=n) return;
    float4 value=wavelet(i,true);
    uint at=bounceAddress(banks.x+i);
    [unroll] for(uint c=0;c<3;c++) scratch[at+c*n]=asuint(value[c]);
    scratch[at+4u*n]|=f32tof16(value.w);
}
#endif
)HLSL"
