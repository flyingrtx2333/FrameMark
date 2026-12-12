// FrameMark's optional Metal implementation of neural.py. The job supplies
// contiguous, page-aligned float32 planes. No paths or shaders come from a shot.
#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#include <unistd.h>

struct Reconstruction {
    id<MTLDevice> device;
    id<MTLCommandQueue> queue;
    id<MTLComputePipelineState> gather, resolve;

    explicit Reconstruction(const char* source) {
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
extern "C" int FMReconstructV3(unsigned width, unsigned height, unsigned samples,
                               void* now, void* old, const float* weights, void* result,
                               unsigned mode, void* first, const char* source) {
    @autoreleasepool {
        if (!width || !height || width>8192 || height>8192 || !samples || !weights || !source) return -1;
        if (mode>2 || (mode==2 && !first)) return -1;
        static Reconstruction gpu(source);
        if (!gpu.queue) return -1;
        const unsigned n = width*height, size[] = {width,height,n,samples,mode,mode==1 && first ? 1u : 0u};
        auto current = gpu.shared(now,n*16ull*sizeof(float));
        auto previous = gpu.shared(old,n*15ull*sizeof(float));
        auto output = gpu.shared(result,n*4ull*sizeof(float));
        auto history = first ? gpu.shared(first,n*4ull*sizeof(float)) : current;
        // The first observation needs no 9x9 filter or inference scratch.
        auto delta = mode==0 ? output : [gpu.device newBufferWithLength:n*16ull options:MTLResourceStorageModePrivate];
        auto detail = mode==0 ? output : [gpu.device newBufferWithLength:n*16ull options:MTLResourceStorageModePrivate];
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
        [pass setBuffer:history offset:0 atIndex:5];
        [pass setBuffer:output offset:0 atIndex:6];
        [pass setBuffer:count offset:0 atIndex:7];
        [pass dispatchThreadgroups:MTLSizeMake((n+127)/128,1,1) threadsPerThreadgroup:MTLSizeMake(128,1,1)];
        if (mode!=0) {
            [pass memoryBarrierWithScope:MTLBarrierScopeBuffers];
            [pass setComputePipelineState:gpu.resolve];
            [pass setBytes:weights length:207*sizeof(float) atIndex:5];
            [pass dispatchThreadgroups:MTLSizeMake((width+15)/16,(height+15)/16,1)
                  threadsPerThreadgroup:MTLSizeMake(16,16,1)];
        }
        [pass endEncoding];
        [cmd commit];
        [cmd waitUntilCompleted];
        if (cmd.status != MTLCommandBufferStatusCompleted) return -1;
        return *static_cast<unsigned*>(count.contents);
    }
}

