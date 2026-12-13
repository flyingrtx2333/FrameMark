// Included inside traceSource for both Metal and HLSL.
R"FM(
struct ShadowSample {
    uint reusable;
    uint visible;
    float noise;
};
#ifdef __METAL_VERSION__
#define SHADOW_REF thread ShadowSample&
#else
#define SHADOW_REF inout ShadowSample
#endif

// Decouple primary light draws from the four observations used to
// change their density. Camera and secondary-ray sequences stay intact.
uint lampSeed(uint seed,uint phase) {
    return phase<4u?seed:seed+0x85ebca6bu;
}

// Sample a mixture of the whole disk and a GGX-like distribution around
// the mirror ray's intersection. xyz is a unit disk offset, w compensates
// for the complete proposal relative to uniform area.
float4 lampDisk(float3 axis,float3 center,float radius,float3 mirror,float alpha,
                float specular,float noise,float2 xi) {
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

#ifdef __METAL_VERSION__
// Each word holds 24 visibility bits and a compressed luminance observation.
// History only steers the proposal after all four pilot samples are current.
float pilotNoise(uint4 words) {
    float4 y=float4(words>>24u)*(1.f/255.f);
    float avg=(y.x+y.y+y.z+y.w)*.25f;
    float4 delta=y-avg;
    return saturate(sqrt(dot(delta,delta))/(.025f+avg));
}
uint packPilot(uint visible,float3 light) {
    float y=max(0.f,dot(light,float3(.2126f,.7152f,.0722f)));
    return visible | (uint(saturate(sqrt(y/(1.f+y)))*255.f+.5f)<<24u);
}
#endif
)FM"
