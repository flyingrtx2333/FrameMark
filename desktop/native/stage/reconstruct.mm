// FrameMark's optional Metal implementation of neural.py. The job supplies
// contiguous, page-aligned float32 planes. No paths or shaders come from a shot.
#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#include <unistd.h>

static const char* source = R"FM(
#include <metal_stdlib>
using namespace metal;

struct Size {
    uint width, height, pixels, samples, future, blend;
};

float3 rgb(device const float* p, uint stride) {
    return float3(p[0], p[stride], p[2*stride]);
}

float peak(float3 x) { return max(x.r, max(x.g, x.b)); }
float mean3(float3 x) { return (x.r + x.g + x.b) / 3.f; }

uint at(int2 p, constant Size& s) {
    int2 q = clamp(p, int2(0), int2(s.width-1,s.height-1));
    return uint(q.y)*s.width + uint(q.x);
}

// Plane order follows KEYS in neural.py. Reject each bilinear tap before
// accumulating energy so that a disoccluded surface never inherits its neighbour.
kernel void gatherLight(device const float* current [[buffer(0)]],
                        device const float* previous [[buffer(1)]],
                        device float4* delta [[buffer(2)]],
                        device float4* detail [[buffer(3)]],
                        constant Size& s [[buffer(4)]],
                        uint i [[thread_position_in_grid]]) {
    if (i >= s.pixels) return;
    uint n = s.pixels;
    int2 pos = int2(i % s.width, i / s.width);
    device const float* p = current + i;
    float z = p[0];
    float3 normal = rgb(p+n,n);
    float2 motion = s.future ? -float2(p[4*n],p[5*n]) : float2(p[6*n],p[7*n]);
    float3 albedo = rgb(p+8*n,n);
    float3 color = rgb(p+11*n,n);
    float2 uv = float2(pos) + float2(motion.x, -motion.y);
    float3 energy = 0.f;
    float support = 0.f;
    if (z > 0.f && z < 1.e8f && all(uv >= 0.f) && all(uv < float2(s.width-1,s.height-1))) {
        uint base = uint(uv.y)*s.width + uint(uv.x);
        float2 f = fract(uv);
        for (uint k=0; k<4; k++) {
            float weight = ((k&1) ? f.x : 1.f-f.x) * ((k&2) ? f.y : 1.f-f.y);
            if (weight <= 0.f) continue;
            device const float* q = previous + (base + (k&1) + (k>>1)*s.width);
            if (abs(q[0]-z) >= .03f*z+.002f || dot(normal,rgb(q+n,n)) <= .94f) continue;
            float2 error = s.future ? motion + float2(q[6*n],q[7*n]) : motion - float2(q[4*n],q[5*n]);
            float3 prior = rgb(q+8*n,n);
            if (dot(error,error) >= 1.44f || any(abs(albedo-prior) >= .02f+.10f*albedo)) continue;
            energy += weight*rgb(q+11*n,n) / (.10f+prior);
            support += weight;
        }
    }
    float3 scale = .02f + .5f*(color + mean3(color));
    float3 diff = (energy*(.10f+albedo)/max(support,.5f) - color)/scale;
    float change = peak(abs(diff));
    float confidence = support >= .5f ? saturate(1.f-(change/.26f)*(change/.26f)) : 0.f;
    delta[i] = float4(diff*confidence,confidence);
    float3 box = 0.f;
    for (int y=-1; y<=1; y++)
        for (int x=-1; x<=1; x++)
            box += rgb(current + 11*n + at(pos+int2(x,y),s),n);
    detail[i] = float4((box/9.f-color)/scale,change);
}

// A 16x16 tile shares its four-pixel halo. The horizontal reduction stays
// inside the threadgroup, avoiding another full-resolution intermediate.
kernel void resolveLight(device const float* current [[buffer(0)]],
                         device const float4* delta [[buffer(2)]],
                         device const float4* detail [[buffer(3)]],
                         constant Size& s [[buffer(4)]],
                         constant float* weights [[buffer(5)]],
                         device float4* output [[buffer(6)]],
                         device atomic_uint* accepted [[buffer(7)]],
                         device const float4* first [[buffer(8)]],
                         uint2 pos [[thread_position_in_grid]],
                         uint2 local [[thread_position_in_threadgroup]],
                         uint tid [[thread_index_in_threadgroup]]) {
    threadgroup float4 tile[24*24], rows[24*16];
    int2 corner = int2(pos-local)-4;
    for (uint k=tid; k<24*24; k+=256)
        tile[k] = delta[at(corner+int2(k%24,k/24),s)];
    threadgroup_barrier(mem_flags::mem_threadgroup);
    for (uint k=tid; k<24*16; k+=256) {
        float4 sum = 0.f;
        for (uint j=0; j<9; j++) sum += tile[(k/16)*24+(k%16)+j];
        rows[k] = sum;
    }
    threadgroup_barrier(mem_flags::mem_threadgroup);
    if (pos.x >= s.width || pos.y >= s.height) return;
    uint i = pos.y*s.width+pos.x, n = s.pixels;
    float4 sum = 0.f;
    for (uint j=0; j<9; j++) sum += rows[tid+j*16];
    float4 full = delta[i];
    float3 low = sum.xyz/max(sum.w,1.f);
    float3 high = (full.xyz-low*full.w)*saturate(sum.w/20.f);
    float spread = 0.f;
    for (int y=-1; y<=1; y++)
        for (int x=-1; x<=1; x++)
            spread += min(.25f,peak(abs(detail[at(int2(pos)+int2(x,y),s)].xyz)));
    device const float* p = current + i;
    float3 color = rgb(p+11*n,n);
    float rough = peak(abs(detail[i].xyz));
    float3 spatial = detail[i].xyz*saturate(1.f-(rough/.13f)*(rough/.13f))*full.w;
    float input[11] = {full.w, sum.w/81.f, detail[i].w*10.f, peak(abs(low))*16.f,
                       peak(abs(high))*12.f, rough*20.f, spread*2.f,
                       length(s.future ? float2(p[4*n],p[5*n]) : float2(p[6*n],p[7*n]))*.5f,
                       mean3(rgb(p+8*n,n))*3.f, mean3(color)*2.f, sqrt(16.f/float(s.samples))};
    // L1[8][11], B1[8], L2[3][8], B2[3] are supplied directly by Python.
    float3 logits = float3(weights[120],weights[121],weights[122]);
    for (uint k=0; k<8; k++) {
        float h = weights[88+k];
        for (uint j=0; j<11; j++) h += weights[k*11+j]*clamp(input[j],0.f,3.f);
        logits += max(0.f,h)*float3(weights[96+k],weights[104+k],weights[112+k]);
    }
    float3 w = float3(.5f,.65f,1.f)/(1.f+exp(clamp(-logits,-30.f,30.f)));
    float protect = saturate(2.f-peak(color));
    float factor = .55f/max(.55f,w.x+w.y);
    float3 change = (w.x*full.xyz+w.y*high)*factor + (w.z-.25f)*spatial;
    float3 cap = (.02f+.5f*(color+mean3(color)))*protect;
    float3 correction = cap*clamp(change,-.085f,.085f);
    if (s.blend) correction = clamp(.65f*(correction+(first[i].xyz-color)), -.085f*cap, .085f*cap);
    output[i] = float4(max(color+correction,min(color,0.f)),1.f);
    uint hits = simd_sum(uint(protect*(w.x+w.y)*full.w > .05f));
    if (simd_is_first()) atomic_fetch_add_explicit(accepted,hits,memory_order_relaxed);
}
)FM";

struct Reconstruction {
    id<MTLDevice> device;
    id<MTLCommandQueue> queue;
    id<MTLComputePipelineState> gather, resolve;

    Reconstruction() {
        device = MTLCreateSystemDefaultDevice();
        if (!device || !device.hasUnifiedMemory) return;
        NSError* error = nil;
        auto library = [device newLibraryWithSource:[NSString stringWithUTF8String:source] options:nil error:&error];
        if (library) gather = [device newComputePipelineStateWithFunction:[library newFunctionWithName:@"gatherLight"]
                                                                    error:&error];
        if (gather) resolve = [device newComputePipelineStateWithFunction:[library newFunctionWithName:@"resolveLight"]
                                                                     error:&error];
        if (resolve && resolve.maxTotalThreadsPerThreadgroup >= 256) queue = [device newCommandQueue];
        if (error) NSLog(@"FrameMark reconstruction: %@",error);
    }

    id<MTLBuffer> shared(void* data, size_t bytes) {
        size_t page = getpagesize();
        if (!data || uintptr_t(data)%page) return nil;
        return [device newBufferWithBytesNoCopy:data length:((bytes+page-1)/page)*page
                                         options:MTLResourceStorageModeShared deallocator:nil];
    }
};

// Blender calls this synchronously on its render thread. NumPy owns all mappings
// until the command completes. Failure always leaves the CPU path available.
extern "C" int FMReconstructV1(unsigned width, unsigned height, unsigned samples,
                               void* now, void* old, const float* weights, void* result,
                               unsigned future, void* first) {
    @autoreleasepool {
        if (!width || !height || width>8192 || height>8192 || !samples || !weights) return -1;
        static Reconstruction gpu;
        if (!gpu.queue) return -1;
        const unsigned n = width*height, size[] = {width,height,n,samples,future,first ? 1u : 0u};
        auto current = gpu.shared(now,n*14ull*sizeof(float));
        auto previous = gpu.shared(old,n*14ull*sizeof(float));
        auto output = gpu.shared(result,n*4ull*sizeof(float));
        auto history = first ? gpu.shared(first,n*4ull*sizeof(float)) : current;
        auto delta = [gpu.device newBufferWithLength:n*16ull options:MTLResourceStorageModePrivate];
        auto detail = [gpu.device newBufferWithLength:n*16ull options:MTLResourceStorageModePrivate];
        auto count = [gpu.device newBufferWithLength:sizeof(unsigned) options:MTLResourceStorageModeShared];
        if (!current || !previous || !output || !history || !delta || !detail || !count) return -1;
        *static_cast<unsigned*>(count.contents) = 0;
        auto cmd = [gpu.queue commandBuffer];
        auto pass = [cmd computeCommandEncoder];
        if (!pass) return -1;
        [pass setComputePipelineState:gpu.gather];
        [pass setBuffer:current offset:0 atIndex:0];
        [pass setBuffer:previous offset:0 atIndex:1];
        [pass setBuffer:delta offset:0 atIndex:2];
        [pass setBuffer:detail offset:0 atIndex:3];
        [pass setBytes:size length:sizeof(size) atIndex:4];
        [pass dispatchThreadgroups:MTLSizeMake((n+127)/128,1,1) threadsPerThreadgroup:MTLSizeMake(128,1,1)];
        [pass memoryBarrierWithScope:MTLBarrierScopeBuffers];
        [pass setComputePipelineState:gpu.resolve];
        [pass setBytes:weights length:123*sizeof(float) atIndex:5];
        [pass setBuffer:output offset:0 atIndex:6];
        [pass setBuffer:count offset:0 atIndex:7];
        [pass setBuffer:history offset:0 atIndex:8];
        [pass dispatchThreadgroups:MTLSizeMake((width+15)/16,(height+15)/16,1)
              threadsPerThreadgroup:MTLSizeMake(16,16,1)];
        [pass endEncoding];
        [cmd commit];
        [cmd waitUntilCompleted];
        if (cmd.status != MTLCommandBufferStatusCompleted) return -1;
        return *static_cast<unsigned*>(count.contents);
    }
}

