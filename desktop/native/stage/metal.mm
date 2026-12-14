#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#include "scene.hpp"
#include "trace.hpp"
#include "shadow-paths.hpp"

// A bottom-level structure per unique indexed mesh, plus a single top level
// for all instances. The input buffer is shared with the shading kernel.
struct MetalWorld {
    NSMutableArray<id<MTLAccelerationStructure>>* bottom = [NSMutableArray array];
    id<MTLAccelerationStructure> top = nil;
    id<MTLBuffer> instances = nil, scratch = nil;

    void build(id<MTLDevice> device, id<MTLCommandBuffer> cmd, id<MTLBuffer> input, const Scene& scene) {
        if (!scene.transform) return;
        if (scene.full) {
            [bottom removeAllObjects];
            top = nil;
            instances = [device newBufferWithLength:scene.instances*sizeof(MTLAccelerationStructureInstanceDescriptor)
                                            options:MTLResourceStorageModeShared];
            if (!instances) throw std::runtime_error("instance allocation");
        }
        size_t count = scene.full ? scene.meshes.size() : scene.moving;
        NSMutableArray<MTLPrimitiveAccelerationStructureDescriptor*>* meshes = [NSMutableArray array];
        size_t bytes = 0;
        std::vector<size_t> offsets;
        for (size_t i = 0; i < count; i++) {
            const auto& m = scene.meshes[i];
            auto geo = [MTLAccelerationStructureTriangleGeometryDescriptor descriptor];
            geo.vertexBuffer = input;
            geo.vertexBufferOffset = m.start*16;
            geo.vertexStride = 32;
            geo.indexBuffer = input;
            geo.indexBufferOffset = m.indices*16;
            geo.indexType = MTLIndexTypeUInt32;
            geo.triangleCount = m.faces;
            geo.opaque = YES;
            auto desc = [MTLPrimitiveAccelerationStructureDescriptor descriptor];
            desc.geometryDescriptors = @[geo];
            if (i < scene.moving) desc.usage = MTLAccelerationStructureUsageRefit;
            auto sizes = [device accelerationStructureSizesWithDescriptor:desc];
            if (scene.full) {
                auto structure = [device newAccelerationStructureWithSize:sizes.accelerationStructureSize];
                if (!structure) throw std::runtime_error("mesh allocation");
                [bottom addObject:structure];
            }
            [meshes addObject:desc];
            offsets.push_back(bytes);
            // Builds on the same encoder can overlap, so never alias scratch ranges.
            bytes += (std::max<size_t>(1, scene.full ? sizes.buildScratchBufferSize : sizes.refitScratchBufferSize)+255)&~size_t(255);
        }
        auto records = static_cast<MTLAccelerationStructureInstanceDescriptor*>(instances.contents);
        for (size_t i = 0; i < scene.instances; i++) {
            const auto* rows = scene.instance(i);
            auto& record = records[i];
            record.options = MTLAccelerationStructureInstanceOptionOpaque;
            record.mask = 0xff;
            record.intersectionFunctionTableOffset = 0;
            record.accelerationStructureIndex = uint32_t(scene.geometry(i));
            for (int c = 0; c < 4; c++)
                record.transformationMatrix.columns[c] = MTLPackedFloat3Make(rows[0][c],rows[1][c],rows[2][c]);
        }
        auto desc = [MTLInstanceAccelerationStructureDescriptor descriptor];
        desc.instancedAccelerationStructures = bottom;
        desc.instanceCount = scene.instances;
        desc.instanceDescriptorBuffer = instances;
        desc.usage = MTLAccelerationStructureUsageRefit;
        auto sizes = [device accelerationStructureSizesWithDescriptor:desc];
        if (scene.full) top = [device newAccelerationStructureWithSize:sizes.accelerationStructureSize];
        bytes = std::max<size_t>(bytes,scene.full ? sizes.buildScratchBufferSize : sizes.refitScratchBufferSize);
        if (scratch.length < bytes) scratch = [device newBufferWithLength:bytes options:MTLResourceStorageModePrivate];
        if (!top || !scratch) throw std::runtime_error("world allocation");
        if (count) {
            auto build = [cmd accelerationStructureCommandEncoder];
            for (size_t i = 0; i < count; i++) {
                if (scene.full)
                    [build buildAccelerationStructure:bottom[i] descriptor:meshes[i] scratchBuffer:scratch scratchBufferOffset:offsets[i]];
                else
                    [build refitAccelerationStructure:bottom[i] descriptor:meshes[i] destination:nil
                                       scratchBuffer:scratch scratchBufferOffset:offsets[i]];
            }
            [build endEncoding];
        }
        auto build = [cmd accelerationStructureCommandEncoder];
        if (scene.full)
            [build buildAccelerationStructure:top descriptor:desc scratchBuffer:scratch scratchBufferOffset:0];
        else
            [build refitAccelerationStructure:top descriptor:desc destination:nil scratchBuffer:scratch scratchBufferOffset:0];
        [build endEncoding];
    }

    void bind(id<MTLComputeCommandEncoder> pass) {
        [pass setAccelerationStructure:top atBufferIndex:2];
        for (id<MTLAccelerationStructure> mesh in bottom) [pass useResource:mesh usage:MTLResourceUsageRead];
    }
};

int main(int argc, char** argv) {
    @autoreleasepool {
        auto device = MTLCreateSystemDefaultDevice();
        if (!device) return 2;
        bool hardware = argc>1 && !std::strcmp(argv[1],"--rt");
        bool probe = argc>1 && !std::strcmp(argv[1],"--probe");
        if (hardware || probe) {
            if (@available(macOS 14.0, *)) {
                if (!device.supportsRaytracing || ![device supportsFamily:MTLGPUFamilyApple9]) return 8;
            } else return 8;
            if (probe) { std::puts("stage-rt-v4"); return 0; }
        }
        auto options = [MTLCompileOptions new];
        if (hardware) options.preprocessorMacros = @{@"STAGE_RT":@1};
        NSError* error = nil;
        auto library = [device newLibraryWithSource:[NSString stringWithUTF8String:traceSource]
                                             options:options error:&error];
        if (!library) { NSLog(@"%@",error); return 3; }
        id<MTLComputePipelineState> pipelines[2] = {nil,nil};
        auto queue = [device newCommandQueue];
        id<MTLBuffer> input = nil, result = nil;
        MetalWorld world;
        Scene scene;
        ShadowPaths shadows;
        try {
            while (scene.receive(hardware)) @autoreleasepool {
                // The resident scene supplies the count even for camera-only packets.
                bool many = scene.gpu[1][1] >= ShadowPaths::groupThreshold;
                if (!pipelines[many]) {
                    auto constants = [MTLFunctionConstantValues new];
                    [constants setConstantValue:&many type:MTLDataTypeBool atIndex:0];
                    auto function = [library newFunctionWithName:@"render" constantValues:constants error:&error];
                    if (!function) { NSLog(@"%@",error); return 4; }
                    pipelines[many] = [device newComputePipelineStateWithFunction:function error:&error];
                    if (!pipelines[many]) { NSLog(@"%@",error); return 4; }
                }
                const size_t inBytes = scene.bufferBytes(), outBytes = scene.pixels*16;
                if (input.length < inBytes) input = [device newBufferWithLength:inBytes options:MTLResourceStorageModeShared];
                if (result.length < outBytes) result = [device newBufferWithLength:outBytes options:MTLResourceStorageModeShared];
                if (!input || !result) return 5;
                scene.upload(input.contents);
                auto cmd = [queue commandBuffer];
                if (hardware) world.build(device,cmd,input,scene);
                auto pass = [cmd computeCommandEncoder];
                [pass setComputePipelineState:pipelines[many]];
                [pass setBuffer:input offset:0 atIndex:0];
                [pass setBuffer:result offset:0 atIndex:1];
                shadows.bind(device,pass,scene);
                if (hardware) world.bind(pass);
                [pass dispatchThreadgroups:MTLSizeMake((scene.pixels+63)/64,1,1) threadsPerThreadgroup:MTLSizeMake(64,1,1)];
                [pass endEncoding];
                [cmd commit];
                [cmd waitUntilCompleted];
                if (cmd.status != MTLCommandBufferStatusCompleted) { NSLog(@"%@",cmd.error); return 6; }
                scene.send(result.contents);
            }
        } catch (const std::exception& e) {
            std::fprintf(stderr, "%s\n", e.what());
            return 7;
        }
    }
}
