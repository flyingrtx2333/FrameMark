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

// The fourth component is inverse density relative to uniform disk area.
// Both candidates use the same projected footprint and angular basis.
float4 diskPoint(float3 radial,float u,float3 focus,float b,float prob) {
    bool glossy=u<prob;
    float3 offset=radial*sqrt(max(0.f,(u-prob)/(1.f-prob)));
    float3 delta=offset-focus;
    float3 direction=glossy?radial:unit(delta);
    // Invert r^2/(b^2+r^2) truncated at the rim D along this direction.
    float h=dot(focus,direction);
    float D=sqrt(max(0.f,1.f-dot(focus,focus)+h*h))-h;
    float d2=max(D*D,1.e-8f), b2=b*b, r2=dot(delta,delta);
    if(glossy) {
        float z=u/max(prob,1.e-10f);
        r2=b2*z*d2/(b2+(1.f-z)*d2);
        offset=focus+sqrt(r2)*radial;
    }
    float pdf=b2*(1.f+b2/d2)/((b2+r2)*(b2+r2));
    return float4(offset,1.f/(1.f-prob+prob*pdf));
}

struct LampRay {
    float3 direction;
    float stop,gain;
};
struct LampSamples {
    float3 energy;
    LampRay first,other;
    bool paired;
};
LampRay localLamp(float3 delta,float type,float4 aim,float weight) {
    float reach=max(.001f,length(delta));
    float3 l=delta/reach;
    float gain=weight/max(.01f,reach*reach);
    if(type>2.5f) gain*=max(0.f,-dot(l,aim.xyz));
    else if(type>1.5f) gain*=smoothstep(aim.w,min(1.f,aim.w+.05f),-dot(l,aim.xyz));
    LampRay result={l,reach-.002f,gain};
    return result;
}
LampSamples sampleLamp(PARAM uint i,float3 p,float3 mirror,float alpha,float specular,
                       float noise,float nv,uint phase,uint seed,bool refine) {
    uint at=8u+3u*i;
    float4 lamp=d[at], energy=d[at+1], aim=d[at+2];
    LampRay sun={lamp.xyz,1.e6f-.002f,1.f};
    LampSamples result={energy.rgb,sun,sun,false};
    if(lamp.w<=.5f) return result;
    if(lamp.w<=2.5f) {
        result.first=localLamp(lamp.xyz-p,lamp.w,aim,1.f);
        return result;
    }
    float2 xi=sequence2(phase,seed+i*733u);
    float3 axis=aim.xyz, center=lamp.xyz-p;
    float3 tangent=unit(cross(abs(axis.y)<.9f?float3(0,1,0):float3(1,0,0),axis));
    float angle=6.2831853f*xi.y;
    float3 radial=tangent*cos(angle)+cross(axis,tangent)*sin(angle);
    float facing=-dot(mirror,axis), height=-dot(center,axis);
    float radiusScaled=energy.w*facing, width=2.f*alpha*height;
    float4 disk=float4(radial*sqrt(xi.x),1.f);
    if(facing>.05f && height>0.f && width<radiusScaled && specular>0.f) {
        float3 projected=mirror*height-center*facing;
        float extent=radiusScaled+width;
        if(dot(projected,projected)<extent*extent) {
            float3 focus=projected/radiusScaled;
            float spread=width/radiusScaled, off=length(focus);
            float b=max(spread,.004f);
            float prob=min(.94f,specular*(.75f+.25f*noise))*(1.f-spread*spread)
                      *saturate(1.f+(1.f-off)/b);
            if(nv>0.f) b=max(.004f,b*sqrt(clamp(nv/facing,.36f,2.25f)));
            focus*=min(1.f,.999f/max(off,.001f));
            disk=diskPoint(radial,xi.x,focus,b,prob);
            // Only the geometric footprint triggers pairing. Deciding
            // after observing radiance or visibility would bias the mean.
            if(refine) {
                float4 alt=diskPoint(-radial,fract(xi.x+.5f),focus,b,prob);
                result.other=localLamp(lamp.xyz+energy.w*alt.xyz-p,lamp.w,aim,alt.w);
                result.paired=true;
            }
        }
    }
    result.first=localLamp(lamp.xyz+energy.w*disk.xyz-p,lamp.w,aim,disk.w);
    return result;
}

// Weighted reservoir for disk samples or indirect light candidates.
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
)FM"
