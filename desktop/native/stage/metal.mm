#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#include "scene.hpp"
#include "trace.hpp"
#include "shadow-paths.hpp"

int main() {
    @autoreleasepool {
        auto device = MTLCreateSystemDefaultDevice();
        if (!device) return 2;
        NSError* error = nil;
        auto library = [device newLibraryWithSource:[NSString stringWithUTF8String:traceSource]
                                             options:nil error:&error];
        if (!library) { NSLog(@"%@",error); return 3; }
        auto pipeline = [device newComputePipelineStateWithFunction:[library newFunctionWithName:@"render"] error:&error];
        if (!pipeline) { NSLog(@"%@",error); return 4; }
        auto queue = [device newCommandQueue];
        id<MTLBuffer> input = nil, result = nil;
        Scene scene;
        ShadowPaths shadows;
        try {
            while (scene.receive()) @autoreleasepool {
                const size_t inBytes = scene.gpu.size()*16, outBytes = scene.pixels*16;
                if (input.length < inBytes) input = [device newBufferWithLength:inBytes options:MTLResourceStorageModeShared];
                if (result.length < outBytes) result = [device newBufferWithLength:outBytes options:MTLResourceStorageModeShared];
                if (!input || !result) return 5;
                scene.upload(input.contents);
                auto cmd = [queue commandBuffer];
                auto pass = [cmd computeCommandEncoder];
                [pass setComputePipelineState:pipeline];
                [pass setBuffer:input offset:0 atIndex:0];
                [pass setBuffer:result offset:0 atIndex:1];
                shadows.bind(device,pass,scene);
                [pass dispatchThreadgroups:MTLSizeMake((scene.pixels+63)/64,1,1) threadsPerThreadgroup:MTLSizeMake(64,1,1)];
                [pass endEncoding];
                [cmd commit];
                [cmd waitUntilCompleted];
                if (cmd.status != MTLCommandBufferStatusCompleted) return 6;
                scene.send(result.contents);
            }
        } catch (const std::exception& e) {
            std::fprintf(stderr, "%s\n", e.what());
            return 7;
        }
    }
    return 0;
}
