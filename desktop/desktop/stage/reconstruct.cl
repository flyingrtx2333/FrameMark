// Metal and OpenCL 1.2 use planar floats in neural.read_frame order.
// Only the current frame needs the per-pixel sample count.
#ifdef __METAL_VERSION__
#include <metal_stdlib>
using namespace metal;
#define BUFFER(i) [[buffer(i)]]
#define V2(x,y) float2(x,y)
#define I2(x,y) int2(x,y)
#define ATOMIC device atomic_uint*
#define SYNC() threadgroup_barrier(mem_flags::mem_threadgroup)
#else
#define BUFFER(i)
#define V2(x,y) (float2)(x,y)
#define I2(x,y) (int2)(x,y)
#define ATOMIC volatile __global uint*
#define SYNC() barrier(CLK_LOCAL_MEM_FENCE)
#define device __global
#define threadgroup __local
#define saturate(v) clamp(v,0.f,1.f)
#endif

typedef struct {
    // 0 stores history, 1 resolves the next observation, 2 flushes history alone.
    uint width, height, pixels, samples, mode, blend;
#ifndef __METAL_VERSION__
    uint origin, beginRow, endRow;
#endif
} Size;

inline float3 rgb(device const float* p, uint stride) {
    float3 v = {p[0], p[stride], p[2*stride]};
    return v;
}

inline float peak(float3 x) { return max(x.x, max(x.y, x.z)); }
inline float mean3(float3 x) { return (x.x+x.y+x.z)/3.f; }

inline uint at(int2 p, Size s) {
    int2 q = clamp(p, I2(0,0), I2((int)s.width-1,(int)s.height-1));
    return (uint)q.y*s.width + (uint)q.x;
}

// Test each bilinear tap before gathering irradiance. A visible emitter or
// a disoccluded surface may neither inherit nor donate a temporal sample.
kernel void gatherLight(device const float* current BUFFER(0),
                        device const float* previous BUFFER(1),
                        device float4* delta BUFFER(2),
                        device float4* detail BUFFER(3),
#ifdef __METAL_VERSION__
                        constant Size& s BUFFER(4),
                        device const float4* history BUFFER(5),
                        device float4* result BUFFER(6),
                        ATOMIC accepted BUFFER(7), uint i [[thread_position_in_grid]]) {
#else
                        Size s, device const float4* history, device float4* result, ATOMIC accepted) {
    uint i = get_global_id(0);
#endif
    if (i >= s.pixels) return;
    uint n = s.pixels;
    int2 pos = I2((int)(i%s.width),(int)(i/s.width));
    device const float* p = current+i;
    float z = p[0];
    float3 normal = rgb(p+n,n);
    float2 motion = s.mode == 1 ? -V2(p[4*n],p[5*n]) : V2(p[6*n],p[7*n]);
    float3 albedo = rgb(p+8*n,n);
    float3 color = rgb(p+11*n,n);
    float2 uv = V2(pos.x+motion.x,pos.y-motion.y);
#ifndef __METAL_VERSION__
    // Round in full-frame coordinates even when the input is a strip.
    uv.y = (pos.y+s.origin-motion.y)-s.origin;
#endif
    if (all(fabs(motion) < 1.f/4096.f)) uv = V2(pos.x,pos.y);
    float3 energy = 0.f;
    float support = 0.f;
    if (s.mode != 2 && z > 0.f && z < 1.e8f && p[14*n] >= 0.f && all(uv >= 0.f) && all(uv < V2(s.width-1,s.height-1))) {
        uint base = (uint)uv.y*s.width + (uint)uv.x;
        float2 f = uv-floor(uv);
        for (uint k=0; k<4; k++) {
            float weight = ((k&1) ? f.x : 1.f-f.x) * ((k&2) ? f.y : 1.f-f.y);
            if (weight <= 0.f) continue;
            device const float* q = previous + base + (k&1) + (k>>1)*s.width;
            if (q[14*n] < 0.f || fabs(q[0]-z) >= .03f*z+.002f || dot(normal,rgb(q+n,n)) <= .94f) continue;
            float2 error = s.mode == 1 ? motion+V2(q[6*n],q[7*n]) : motion-V2(q[4*n],q[5*n]);
            float3 prior = rgb(q+8*n,n);
            if (dot(error,error) >= 1.44f || any(fabs(albedo-prior) >= .02f+.10f*albedo)) continue;
            energy += weight*rgb(q+11*n,n)/(.10f+prior);
            support += weight;
        }
    }
    float3 scale = .02f + max(.5f*(color+mean3(color)),0.f);
    float3 diff = (energy*(.10f+albedo)/max(support,.5f)-color)/scale;
    float3 box = 0.f;
    float noise = 0.f;
    float2 gradient = 0.f;
    for (int y=-1; y<=1; y++) {
        for (int x=-1; x<=1; x++) {
            uint j = at(pos+I2(x,y),s);
            if (s.mode != 0) {
                float3 tap = rgb(current+11*n+j,n);
                box += tap;
                if (s.blend && (x == 0 || y == 0)) gradient += V2(x,y)*(.5f*mean3(tap));
            }
            noise += max(current[14*n+j],0.f);
        }
    }
    noise /= 9.f;
    if (support < .5f) diff = 0.f;
    float ratio = peak(fabs(diff))/(.24f+min(2.f*noise,.85f));
    float confidence = support >= .5f ? saturate(1.f-ratio*ratio) : 0.f;
    uint hit = confidence > .1f ? 1u : 0u;
#ifdef __METAL_VERSION__
    uint hits = simd_sum(hit);
    if (simd_is_first() && hits) atomic_fetch_add_explicit(accepted,hits,memory_order_relaxed);
#else
    if (hit && (uint)pos.y >= s.beginRow && (uint)pos.y < s.endRow)
        atomic_inc(accepted+get_local_id(0));
#endif
    float4 observation = {diff.x,diff.y,diff.z,confidence};
    if (s.mode == 0) {
        result[i] = observation;
        return;
    }
    float4 spatial;
    spatial.xyz = (box/9.f-color)/scale;
    spatial.w = noise;
    detail[i] = spatial;
    if (s.mode == 2) observation = history[i];
    observation.xyz *= observation.w;
    if (s.blend) {
        // OpenCL aliases history and result. Only access our own pixel here,
        // then leave the common residual for the second dispatch.
        float4 prior = history[i];
        float3 lower = min(max(diff,prior.xyz),0.f), boost = max(min(diff,prior.xyz),0.f);
        float3 neg = min(max(lower,spatial.xyz),0.f);
        float3 posDelta = max(min(boost,spatial.xyz),0.f);
        float rough = peak(fabs(spatial.xyz)), noisy = saturate(5.f*noise);
        float variation = peak(fabs(diff-prior.xyz));
        float gate = saturate(.12f+variation*1.65f)*noisy*saturate(1.7f-rough);
        float level = saturate(peak(color));
        // The specular pattern can slide independently of the receiver.
        // Estimate normal flow from the two warped neighbours and the
        // current cross gradient, without fetching more history samples.
        float slope = clamp(.5f*mean3((diff-prior.xyz)*scale),-1.f,1.f);
        float norm = dot(gradient,gradient);
        float floorValue = .02f+(.08f+.3f*noise)*max(mean3(color),0.f);
        float velocity = slope/(norm+floorValue*floorValue);
        float travel = max(max(fabs(p[4*n]),fabs(p[5*n])),max(fabs(p[6*n]),fabs(p[7*n])));
        float overlap = saturate(4.f*travel)*saturate(2.f-travel/4.f);
        float stable = (1.f-saturate(norm*velocity*velocity))*saturate(1.f-rough);
        prior.xyz *= prior.w;
        observation = .5f*(observation+prior);
        observation.xyz -= 2.f*level*(1.f-level)*max(observation.xyz-boost,0.f);
        float4 common;
        common.xyz = (neg+posDelta)*gate*(1.f-observation.w)
                   + .42f*(lower+boost)*noisy*stable*overlap*saturate(2.f*observation.w)*saturate(4.f*variation);
        common.w = 0.f;
        result[i] = common;
    }
    delta[i] = observation;
}

// A 16x16 tile shares its four-pixel halo. Only the horizontal reduction
// needs temporary storage. All lanes participate before the bounds check.
kernel void resolveLight(device const float* current BUFFER(0),
#ifdef __METAL_VERSION__
                         device const float4* delta BUFFER(2),
                         device const float4* detail BUFFER(3),
                         constant Size& s BUFFER(4),
#else
                         device const float4* delta,
                         device const float4* detail,
                         Size s,
#endif
                         constant float* weights BUFFER(5),
#ifdef __METAL_VERSION__
                         device float4* result BUFFER(6),
                         uint2 pos [[thread_position_in_grid]],
                         uint tid [[thread_index_in_threadgroup]]) {
    int2 xy = int2(pos);
#else
                         device float4* result) {
    int2 xy = I2(get_global_id(0),get_global_id(1));
    uint tid = get_local_id(1)*16+get_local_id(0);
#endif
    threadgroup float4 tile[24*24], rows[24*16];
    int2 corner = xy - I2((int)(tid%16),(int)(tid/16)) - 4;
    for (uint k=tid; k<24*24; k+=256)
        tile[k] = delta[at(corner+I2((int)(k%24),(int)(k/24)),s)];
    SYNC();
    for (uint k=tid; k<24*16; k+=256) {
        float4 sum = 0.f;
        for (uint j=0; j<9; j++) sum += tile[(k/16)*24+(k%16)+j];
        rows[k] = sum;
    }
    SYNC();
    if ((uint)xy.x >= s.width || (uint)xy.y >= s.height) return;
    uint i = xy.y*s.width+xy.x, n = s.pixels;
    float4 sum = 0.f;
    for (uint j=0; j<9; j++) sum += rows[tid+j*16];
    float4 full = delta[i];
    float3 low = sum.xyz/max(sum.w,1.f);
    float3 high = (full.xyz-low*full.w)*saturate(sum.w/20.f);
    float spread = 0.f;
    for (int y=-1; y<=1; y++)
        for (int x=-1; x<=1; x++)
            spread += min(.25f,peak(fabs(detail[at(xy+I2(x,y),s)].xyz)));
    device const float* p = current+i;
    float3 color = rgb(p+11*n,n);
    float3 diff = full.xyz/max(full.w,1.e-8f);
    float rough = peak(fabs(detail[i].xyz)), noise = detail[i].w;
    float ratio = rough/(.12f+.18f*noise);
    float3 spatial = detail[i].xyz*saturate(1.f-ratio*ratio)*full.w;
    float samples = clamp(p[15*n]*s.samples,1.f,(float)s.samples);
    float features[13] = {full.w, sum.w/81.f, peak(fabs(diff))*6.f, peak(fabs(low))*16.f,
                          peak(fabs(high))*8.f, rough*12.f, spread*(12.f/9.f),
                          length(s.mode == 1 ? V2(p[4*n],p[5*n]) : V2(p[6*n],p[7*n]))*.5f,
                          mean3(rgb(p+8*n,n))*3.f, mean3(color)*2.f, sqrt(16.f/samples),
                          noise*4.f, peak(fabs(diff-detail[i].xyz))*8.f};
    // L1[12][13], B1[12], L2[3][12], B2[3]. Both hosts pass the same weights.
    float3 logits = {weights[204],weights[205],weights[206]};
    for (uint k=0; k<12; k++) {
        float h = weights[156+k];
        for (uint j=0; j<13; j++) h += weights[k*13+j]*clamp(features[j],0.f,3.f);
        float3 column = {weights[168+k],weights[180+k],weights[192+k]};
        logits += max(0.f,h)*column;
    }
    float3 gain = {.5f,.65f,1.f};
    float3 w = gain/(1.f+exp(clamp(-logits,-30.f,30.f)));
    float protect = saturate(2.f-peak(color));
    float factor = .55f/max(.55f,w.x+w.y);
    float3 mean = full.xyz-high;
    float alignment = 2.f*dot(mean, full.xyz)/(.000144f+dot(mean,mean)+dot(full.xyz,full.xyz));
    float shift = saturate((peak(fabs(mean))-.008f)/.027f);
    float coherent = shift*saturate(1.f-2.f*features[6])*saturate(2.f*alignment-.5f)*saturate(sum.w/40.f);
    float3 change = ((w.x*full.xyz+w.y*high)*factor + (w.z-.25f)*spatial)*(1.f-coherent);
    float3 cap = (.02f+max(.5f*(color+mean3(color)),0.f))*protect;
    if (s.blend) change = 1.3f*change + .65f*result[i].xyz*(1.f-coherent);
    float3 correction = cap*clamp(change,-.16f,.16f);
    float4 rgba;
    rgba.xyz = max(color+correction,min(color,0.f));
    rgba.w = 1.f;
    result[i] = rgba;
}
