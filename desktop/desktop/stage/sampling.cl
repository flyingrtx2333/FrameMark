// Scanline OpenEXR rows include two int32 header words. Each lane owns a
// single pixel across all passes. Never modify the headers or reference hits.
#pragma OPENCL FP_CONTRACT OFF

inline float luminance(float3 rgb) { return dot(rgb, (float3)(.2126f,.7152f,.0722f)); }
inline float sat(float v) { return clamp(v,0.f,1.f); }
inline float sq(float v) { return v*v; }
inline float3 read3(global const float *p, int width, constant int *indices) {
    return (float3)(p[width*indices[0]], p[width*indices[1]], p[width*indices[2]]);
}

// Preserve ranked Cryptomatte coverage. IDs are float bit patterns, never
// arithmetic inputs. The view layer has four ranks per ID family.
inline void matte(global float *a, global const float *b, int w, int bw,
                  constant int *ids, float t) {
    if (ids[0]<0) return;
    uint key[8];
    float coverage[8];
    int n = 0;
    for (int j=0; j<8; ++j) {
        int k = (j&3)*2;
        float v = j<4 ? a[w*ids[k+1]]*(1-t) : b[bw*ids[k+1]]*t;
        if (v<=0) continue;
        uint id = as_uint(j<4 ? a[w*ids[k]] : b[bw*ids[k]]);
        int r = 0;
        while (r<n && key[r]!=id) ++r;
        if (r==n) { key[n]=id; coverage[n++]=0; }
        coverage[r] += v;
    }
    for (int j=0; j<4; ++j) {
        int best=-1;
        float peak=0;
        for (int r=0; r<n; ++r)
            if (coverage[r]>peak) { peak=coverage[r]; best=r; }
        a[w*ids[2*j]] = best<0 ? 0 : as_float(key[best]);
        a[w*ids[2*j+1]] = peak;
        if (best>=0) coverage[best]=0;
    }
}

// Unfiltered guides from exactly one preceding pilot pair. Reproject
// variance only. Never put history into the colour, primary depth or motion.
typedef struct { float4 shape, flow, material; } Guide;
kernel void accumulate(global float *left, global const float *right, constant int *idx,
                       global float4 *moments, global float4 *signal,
                       global const Guide *previous, global Guide *next, global uint *counts,
                       int w, int h, int bw, int x0, int y0, int rows, int channels,
                       int samples, int cap, int pilot, int history, int baseRow) {
    int x=get_global_id(0), y=get_global_id(1);
    if (x>=bw || y>=rows) return;
    global float *a = left + (y+baseRow)*(w*channels+2)+2+x+x0;
    global const float *b = right + y*(bw*channels+2)+2+x;
    int i=(y+y0)*w+x+x0;
    int taken = pilot ? samples : convert_int_rte(b[bw*idx[23]]*samples);
    if (taken<1 || taken>samples) { atomic_inc(counts+256); return; }
    int total=pilot ? samples*2 : cap-samples+taken;
    float t=(float)taken/total;
    if (pilot) {
        float ya=luminance(read3(a,w,idx)), yb=luminance(read3(b,w,idx));
        float ga=luminance((read3(a,w,idx+3)+read3(a,w,idx+6))*read3(a,w,idx+9));
        float gb=luminance((read3(b,w,idx+3)+read3(b,w,idx+6))*read3(b,w,idx+9));
        float vl=sq(.5f*(ya-yb)), vg=sq(.5f*(ga-gb));
        float mean=.5f*(ya+yb), gloss=.5f*(ga+gb);
        float observed=sat(max(vl/sq(.025f+max(mean,0.f)),vg/sq(.025f+max(gloss,0.f))));
        float3 albedo=.5f*(read3(a,w,idx+20)+read3(b,w,idx+20));
        Guide now;
        now.shape=(float4)(a[w*idx[12]], read3(a,w,idx+13));
        now.flow=(float4)(a[w*idx[18]],a[w*idx[19]],mean,observed);
        now.material=(float4)(albedo,gloss);
        // A half-resolution history is sufficient for 96-pixel sampling
        // regions. Store only this frame's evidence to avoid feedback.
        int stride=(w+1)/2;
        if (((x|(y+y0))&1)==0) next[((y+y0)/2)*stride+x/2]=now;
        float risk=observed;
        if (history) {
            float2 v=(float2)(a[w*idx[16]],a[w*idx[17]]);
            float2 uv=(float2)(x+v.x,y+y0-v.y);
            float z=now.shape.x;
            if (z>0 && z<1e8f && uv.x>=0 && uv.y>=0 && uv.x<w && uv.y<h) {
                int2 tap=min(convert_int2_rte(uv*.5f),(int2)((w-1)/2,(h-1)/2));
                Guide other=previous[tap.y*stride+tap.x];
                float2 drift=v-other.flow.xy;
                float3 diff=albedo-other.material.xyz;
                if (fabs(other.shape.x-z)<.018f*z+.0002f &&
                    dot(other.shape.yzw,now.shape.yzw)>.95f && dot(drift,drift)<1.4f &&
                    dot(diff,diff)<.025f && fabs(mean-other.flow.z)<.018f+.28f*fabs(mean) &&
                    fabs(gloss-other.material.w)<.012f+.25f*fabs(gloss)) {
                    // Never suppress a newly detected hotspot.
                    risk += .35f*max(other.flow.w-observed,0.f);
                    atomic_inc(counts+(i&255));
                }
            }
        }
        moments[i]=(float4)(vl,vg,risk,0);
        signal[i]=(float4)(ya,yb,luminance(read3(a,w,idx+20)),luminance(read3(b,bw,idx+20)));
    }
    // Demodulated lighting must be merged before overwriting colour.
    for (int k=0; k<channels; ++k) {
        int c=idx[40+k];
        if (c<0) continue;
        float ca=a[w*c],cb=b[bw*c],color=ca+(cb-ca)*t;
        float energy=a[w*k]*ca*(1-t)+b[bw*k]*cb*t;
        a[w*k]=color!=0 ? energy/color : 0.f;
    }
    for (int k=0; k<channels; ++k)
        if (idx[40+k]==-2) a[w*k]+=(b[bw*k]-a[w*k])*t;
    matte(a,b,w,bw,idx+24,t);
    matte(a,b,w,bw,idx+32,t);
    a[w*idx[23]]=(float)total/cap;
}

// A true edge has coherent contrast in independent estimates. Encourage
// more sampling at repeatable texture transitions, not at isolated spikes.
kernel void structure(global const float4 *signal, global float4 *moments, int w, int h) {
    int x=get_global_id(0), y=get_global_id(1), i=y*w+x;
    if (x>=w || y>=h) return;
    float4 c=signal[i];
    float4 detail=c-.25f*(signal[i-(x>0)]+signal[i+(x<w-1)]+
                           signal[i-w*(y>0)]+signal[i+w*(y<h-1)]);
    float agree=sat((min(fabs(detail.x),fabs(detail.y))-fabs(detail.x-detail.y)*.5f)/
                    (.002f+.08f*fabs(c.x+c.y)));
    float edge=sat((min(fabs(detail.z),fabs(detail.w))-.5f*fabs(detail.z-detail.w))/
                   (.008f+.04f*fabs(c.z+c.w)));
    float protect=detail.x*detail.y>0 && detail.z*detail.w>0 ? agree*edge : 0.f;
    float4 m=moments[i];
    m.z=max(m.z,.16f*protect);
    m.w=protect;
    moments[i]=m;
}

inline float3 exchange(global const float *a, global const float *b, float p, float q) {
    if (p<=0 || q<=0 || fabs(a[0]-b[0])>=.01f*min(a[0],b[0])) return 0.f;
    float3 first=vload3(0,a+14),second=vload3(0,b+14);
    float l=luminance(first),r=luminance(second);
    float energy=l+r, noise=p+q;
    if (energy<=.02f || noise<=sq(.004f+.06f*energy)) return 0.f;
    float3 dn=vload3(0,a+1)-vload3(0,b+1),da=vload3(0,a+8)-vload3(0,b+8);
    if (dot(dn,dn)>=.12f || dot(da,da)>=.035f) return 0.f;
    return (second-first)*(.16f*noise/(noise+sq(l-r)+1e-9f));
}

kernel void reflectFilter(global const float *rays, global const float *noise,
                          global float *out, int w, int h, int offset, int rows) {
    int x=get_global_id(0), y=get_global_id(1);
    if (x>=w || y>=rows) return;
    int i=(y+offset)*w+x;
    global const float *a=rays+i*23;
    float3 d=0.f;
    if (x>0) d+=exchange(a,a-23,noise[i],noise[i-1]);
    if (x<w-1) d+=exchange(a,a+23,noise[i],noise[i+1]);
    if (y+offset>0) d+=exchange(a,a-w*23,noise[i],noise[i-w]);
    if (y+offset<h-1) d+=exchange(a,a+w*23,noise[i],noise[i+w]);
    vstore3(d,y*w+x,out);
}

// Require local evidence of noise, so a single specular sample cannot
// enable aggressive filtering on a sharp edge. The bounded score keeps
// outliers from dominating. Only read X and only write Y (scalar lanes).
kernel void reflectionSupport(global float *guides, int w, int h, float weight) {
    int x=get_global_id(0), y=get_global_id(1);
    if (x>=w || y>=h) return;
    int i=y*w+x;
    float share=guides[4*i+1];
    if (share<=.42f) return;
    float score=0.f;
    int count=0;
    for (int r=max(y-2,0);r<=min(y+2,h-1);++r)
        for (int c=max(x-2,0);c<=min(x+2,w-1);++c) {
            float p=guides[4*(r*w+c)];
            score+=p/(p+sq(.04f));
            count++;
        }
    float evidence=sat(share)*smoothstep(.08f,.32f,score/count);
    guides[4*i+1]=weight==1.f ? evidence : mix(.42f,evidence,weight);
}

// The denoising albedo can follow the reflected image. Discriminate
// reflective surfaces with the actual glossy colour and the first hit.
// guides = (pilot noise after detail rejection, glossy share, glossy
// colour luminance, unprotected coverage). All tests are symmetric.
inline float3 glossyPair(global const float *a, global const float *b,
                         float4 p, float4 q, int axial, float scarce) {
    float3 fine = axial ? exchange(a,b,p.x,q.x) : 0.f;
    float share = sat((min(p.y,q.y)-.42f)*3.f);
    if (share<=0 || p.x<=0 || q.x<=0) return fine;
    float3 dn=vload3(0,a+1)-vload3(0,b+1);
    float depth=fabs(a[0]-b[0])/(1e-5f+.007f*min(a[0],b[0]));
    float surface=sat(1.5f-1.5f*depth)*sat(1.5f-9.f*dot(dn,dn));
    surface*=sat(1.5f-1.5f*fabs(p.z-q.z)/(.018f+.18f*min(p.z,q.z)));
    float3 l=vload3(0,a+14), r=vload3(0,b+14);
    float energy=max(luminance(l+r),0.f), noise=p.x+q.x;
    // For short pilots, use more of the same-surface neighbours only
    // where the support pass has already confirmed local glossy noise.
    float floor2=sq(.004f+.075f*energy)*(1.f-.65f*scarce);
    float strength=share*sat(energy*12.f)*noise/(noise+floor2);
    float3 diff=r-l;
    float contrast=dot(diff,diff)/3.f;
    float trust=noise/(noise+(.14f-.10f*scarce)*contrast+1e-10f);
    // At most 4 * .16 + 4 * .075 of the centre can leave this pixel.
    float amount=(axial ? .155f : .075f)*surface*trust*min(p.w,q.w);
    return mix(fine,diff*amount,strength);
}

// The glossy estimate can exceed the visible radiance after the joint
// reconstruction. Limit exchange by the darker endpoint and RGB contrast
// of the complete surface response. Emission and sky remain independent.
inline float3 surfaceLight(global const float *ray) {
    return vload3(0,ray+11)+vload3(0,ray+14)+vload3(0,ray+17)+vload3(0,ray+20);
}

inline float shadowLimit(float3 a, float3 b) {
    float dim=max(0.f,min(luminance(a),luminance(b)));
    float contrast=length(a-b)*.57735027f;
    return sat(1.55f*(dim+.001f)/(contrast+.001f));
}

kernel void reflectionResolve(global const float *rays, global const float4 *guides,
                              global float *out, int w, int h, int offset, int rows, int top, float guard, float scarce) {
    int x=get_global_id(0), y=get_global_id(1);
    if (x>=w || y>=rows) return;
    int i=(y+offset)*w+x;
    global const float *a=rays+i*23;
    float3 d=0.f;
    guides+=top*w;
    if (guides[i].x>0) {
        float3 center=guard>0 ? surfaceLight(a) : 0.f;
        for (int dy=-1;dy<=1;++dy) {
            if (y+offset+dy<0 || y+offset+dy>=h) continue;
            for (int dx=-1;dx<=1;++dx) {
                if ((!dx && !dy) || x+dx<0 || x+dx>=w) continue;
                int j=i+dy*w+dx;
                if (guides[j].x<=0) continue;
                global const float *b=rays+j*23;
                float3 flux=glossyPair(a,b,guides[i],guides[j],dx*dy==0,scarce);
                // Identical weights in both directions conserve linear RGB.
                if (guard>0) flux*=mix(1.f,shadowLimit(center,surfaceLight(b)),guard);
                d+=flux;
            }
        }
    }
    vstore3(d,y*w+x,out);
}
