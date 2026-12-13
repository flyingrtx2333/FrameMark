// Included inside traceSource for both Metal and HLSL.
R"FM(
struct ShadowSample {
    uint reusable;
    uint visible;
    float noise;
    uint history;
};
#ifdef __METAL_VERSION__
#define SHADOW_REF thread ShadowSample&
#else
#define SHADOW_REF inout ShadowSample
#endif

#ifdef __METAL_VERSION__
// Compile away the reservoir and history branches for small rigs.
constant bool useLightGroups [[function_constant(0)]];
bool manyLamps(float count) { return useLightGroups; }
#else
bool manyLamps(float count) { return count>=8.f; }
#endif

// History never answers a moved camera's visibility query. Bit 31
// marks the previous view, bit 30 replays a previously refined sample.
uint shadowGroup(ShadowSample path) {
    bool transition=(path.history>>31u)!=0u && ((path.history^path.visible)&0xffffffu)!=0u;
    return (transition || (path.history&0x40000000u)!=0u) ? 2u : 4u;
}

// Decouple primary light draws from the four observations used to
// change their density. Camera and secondary-ray sequences stay intact.
uint lampSeed(uint seed,uint phase) {
    return phase<4u?seed:seed+0x85ebca6bu;
}

// Sample a mixture of the whole disk and a GGX-like distribution around
// the mirror ray's intersection. xyz is a unit disk offset, w compensates
// for the complete proposal relative to uniform area.
float4 lampDisk(float3 axis,float3 center,float radius,float3 mirror,float alpha,
                float specular,float noise,float nv,float2 xi) {
    float3 tangent=unit(cross(abs(axis.y)<.9f?float3(0,1,0):float3(1,0,0),axis));
    float angle=6.2831853f*xi.y;
    float3 radial=tangent*cos(angle)+cross(axis,tangent)*sin(angle);
    float facing=-dot(mirror,axis);
    float height=-dot(center,axis);
    // Reject broad or off-disk footprints before normalising.
    float radiusScaled=radius*facing, width=2.f*alpha*height;
    if(facing>.05f && height>0.f && width<radiusScaled && specular>0.f) {
        float3 projected=mirror*height-center*facing;
        float extent=radiusScaled+width;
        if(dot(projected,projected)<extent*extent) {
            float3 focus=projected/radiusScaled;
            float spread=width/radiusScaled, off=length(focus);
            // Keep a uniform component even for a perfect conductor. A
            // footprint outside the aperture is progressively de-emphasized.
            float b=max(spread,.004f);
            float prob=min(.94f,specular*(.75f+.25f*noise))*(1.f-spread*spread)
                      *saturate(1.f+(1.f-off)/b);
            // Projected area scales with N.V divided by the light cosine.
            // Only adjust the conditional width, leaving the mixture
            // selection intact as the view or the lamp turns.
            if(nv>0.f) b=max(.004f,b*sqrt(clamp(nv/facing,.36f,2.25f)));
            focus*=min(1.f,.999f/max(off,.001f));
            bool glossy=xi.x<prob;
            float3 samplePoint=radial*sqrt(max(0.f,(xi.x-prob)/(1.f-prob)));
            float3 delta=samplePoint-focus;
            float3 direction=glossy?radial:unit(delta);
            // D is the distance from the focus to the rim at this angle.
            // Invert the radial CDF r^2/(b^2+r^2), conditioned on r <= D.
            float h=dot(focus,direction);
            float D=sqrt(max(0.f,1.f-dot(focus,focus)+h*h))-h;
            float d2=max(D*D,1.e-8f), b2=b*b, r2=dot(delta,delta);
            if(glossy) {
                float u=xi.x/max(prob,1.e-10f);
                r2=b2*u*d2/(b2+(1.f-u)*d2);
                samplePoint=focus+sqrt(r2)*radial;
            }
            float pdf=b2*(1.f+b2/d2)/((b2+r2)*(b2+r2));
            return float4(samplePoint,1.f/(1.f-prob+prob*pdf));
        }
    }
    return float4(radial*sqrt(xi.x),1.f);
}

struct LampRay {
    float3 direction,energy;
    float stop,gain;
};
LampRay sampleLamp(PARAM uint i,float3 p,float3 mirror,float width,float specular,
                   float noise,float nv,uint phase,uint seed) {
    uint at=8u+3u*i;
    float4 lamp=d[at], energy=d[at+1], aim=d[at+2];
    float3 l=lamp.xyz;
    float reach=1.e6f, gain=1.f;
    if(lamp.w>.5f) {
        if(lamp.w>2.5f) {
            float4 disk=lampDisk(aim.xyz,l-p,energy.w,mirror,width,specular,noise,nv,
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
    LampRay r={l,energy.rgb,reach-.002f,gain};
    return r;
}

// Weighted reservoir over a small group of indirect light candidates.
// The chosen ray contributes C_i / (w_i / total) when it is visible.
struct LampGroup {
    float total;
    float3 normalized;
    float4 segment;
};
LampGroup offerLight(LampGroup pool,LampRay lamp,float3 value,uint key) {
    float weight=max(abs(value.x),max(abs(value.y),abs(value.z)));
    if(weight>0.f) {
        pool.total+=weight;
        if(pool.total==weight || random01(key)*pool.total<weight) {
            pool.normalized=value/weight;
            pool.segment=float4(lamp.direction,lamp.stop);
        }
    }
    return pool;
}

#ifdef __METAL_VERSION__
// In many-light scenes the upper bit stores the indirect refinement decision.
// History only steers the proposal after all four pilot samples are current.
float pilotNoise(uint4 words,bool many) {
    uint top=many?127u:255u;
    float4 y=float4((words>>24u)&top)/float(top);
    float avg=(y.x+y.y+y.z+y.w)*.25f;
    float4 delta=y-avg;
    return saturate(sqrt(dot(delta,delta))/(.025f+avg));
}
uint packPilot(ShadowSample path,float3 light,bool many) {
    float y=max(0.f,dot(light,float3(.2126f,.7152f,.0722f)));
    float quantized=saturate(sqrt(y/(1.f+y)))*(many?127.f:255.f);
    uint refined=(many && shadowGroup(path)==2u)?0x80000000u:0u;
    return path.visible | (uint(quantized+.5f)<<24u) | refined;
}
#endif
)FM"
