#define NOMINMAX
#include <windows.h>
#include <d3d12.h>
#include <d3dcompiler.h>
#include <dxgi1_6.h>
#include <wrl/client.h>
#include <fcntl.h>
#include <io.h>
#include "scene.hpp"
#include "trace.hpp"
#include "shadow-paths.hpp"
#include "stage-dxr.h"
#include "stage-budget.h"
#include "stage-restir.h"
#include "stage-tree.h"
#include "stage-gi.h"
#include "stage-gi-tree.h"

using Microsoft::WRL::ComPtr;
static void check(HRESULT hr) {
    if (FAILED(hr)) {
        char message[64];
        std::snprintf(message,sizeof(message),"D3D12 operation failed (0x%08lX)",static_cast<unsigned long>(hr));
        throw std::runtime_error(message);
    }
}

#include "dx12-dispatch.hpp"
#include "ray-budget.hpp"
#include "restir.hpp"
#include "light-tree.hpp"

struct Backend {
    FrameBindings views;
    RayBudget adaptiveBudget, directBudget, treeBudget, giBudget, giTreeBudget;
    LightTree tree;
    DirectHistory history;
    bool adaptive=false, raw=false, stats=false, uniform=false;
    ComPtr<ID3D12Device> device;
    ComPtr<ID3D12RootSignature> signature;
    ComPtr<ID3D12PipelineState> pipeline;
    ComPtr<ID3D12CommandQueue> queue;
    ComPtr<ID3D12CommandAllocator> allocator;
    ComPtr<ID3D12GraphicsCommandList> list;
    ComPtr<ID3D12Resource> upload, input, output, readback;
    ComPtr<ID3D12Fence> fence;
    ShadowPaths shadows;
    ComPtr<ID3D12Resource> shadowBits;
    HANDLE ready=nullptr;
    UINT64 serial=0;
    ComPtr<ID3D12Device5> rtDevice;
    ComPtr<ID3D12GraphicsCommandList4> rtList;
    std::vector<ComPtr<ID3D12Resource>> bottom;
    ComPtr<ID3D12Resource> top, instances, scratch;

    explicit Backend(bool hardware) {
        ComPtr<IDXGIFactory6> factory;
        check(CreateDXGIFactory1(IID_PPV_ARGS(&factory)));
        DXGI_ADAPTER_DESC1 best{};
        for (UINT index=0;;++index) {
            ComPtr<IDXGIAdapter1> adapter;
            HRESULT hr=factory->EnumAdapterByGpuPreference(index,DXGI_GPU_PREFERENCE_HIGH_PERFORMANCE,IID_PPV_ARGS(&adapter));
            if (hr==DXGI_ERROR_NOT_FOUND) break;
            check(hr);
            DXGI_ADAPTER_DESC1 desc{};
            check(adapter->GetDesc1(&desc));
            if (desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE) continue;
            if (device && best.DedicatedVideoMemory>=desc.DedicatedVideoMemory) continue;
            ComPtr<ID3D12Device> candidate;
            if (SUCCEEDED(D3D12CreateDevice(adapter.Get(),D3D_FEATURE_LEVEL_11_0,IID_PPV_ARGS(&candidate)))) {
                if (hardware) {
                    D3D12_FEATURE_DATA_D3D12_OPTIONS5 options{};
                    D3D12_FEATURE_DATA_SHADER_MODEL model{D3D_SHADER_MODEL_6_5};
                    if (FAILED(candidate->CheckFeatureSupport(D3D12_FEATURE_D3D12_OPTIONS5,&options,sizeof(options))) ||
                        options.RaytracingTier < D3D12_RAYTRACING_TIER_1_1 ||
                        FAILED(candidate->CheckFeatureSupport(D3D12_FEATURE_SHADER_MODEL,&model,sizeof(model))) ||
                        model.HighestShaderModel < D3D_SHADER_MODEL_6_5) continue;
                }
                best=desc;
                device=candidate;
            }
        }
        if (!device) throw std::runtime_error("no D3D12 hardware");
        std::fprintf(stderr,"%s %ls\n",hardware?"DXR 1.1":"D3D12",best.Description);
        D3D12_ROOT_PARAMETER params[5]{};
        views.create(device.Get(),params);
        params[4].ParameterType=D3D12_ROOT_PARAMETER_TYPE_SRV;
        params[4].Descriptor.ShaderRegister=1;
        D3D12_ROOT_SIGNATURE_DESC root{hardware?5u:4u,params};
        ComPtr<ID3DBlob> blob, messages;
        check(D3D12SerializeRootSignature(&root,D3D_ROOT_SIGNATURE_VERSION_1,&blob,&messages));
        check(device->CreateRootSignature(0,blob->GetBufferPointer(),blob->GetBufferSize(),IID_PPV_ARGS(&signature)));
        ComPtr<ID3DBlob> code;
        D3D12_COMPUTE_PIPELINE_STATE_DESC compute{};
        compute.pRootSignature=signature.Get();
        if (hardware) {
            check(device.As(&rtDevice));
            compute.CS={stageDxr,sizeof(stageDxr)};
        } else {
            HRESULT hr=D3DCompile(traceSource, std::strlen(traceSource),nullptr,nullptr,nullptr,"render","cs_5_0",
                                  D3DCOMPILE_OPTIMIZATION_LEVEL3,0,&code,&messages);
            if (FAILED(hr) && messages) std::fprintf(stderr,"%s",static_cast<const char*>(messages->GetBufferPointer()));
            check(hr);
            compute.CS={code->GetBufferPointer(),code->GetBufferSize()};
        }
        check(device->CreateComputePipelineState(&compute,IID_PPV_ARGS(&pipeline)));
        D3D12_COMMAND_QUEUE_DESC commands{};
        commands.Type=D3D12_COMMAND_LIST_TYPE_COMPUTE;
        check(device->CreateCommandQueue(&commands,IID_PPV_ARGS(&queue)));
        check(device->CreateCommandAllocator(commands.Type,IID_PPV_ARGS(&allocator)));
        check(device->CreateCommandList(0,commands.Type,allocator.Get(),pipeline.Get(),IID_PPV_ARGS(&list)));
        if (hardware) check(list.As(&rtList));
        check(list->Close());
        check(device->CreateFence(0,D3D12_FENCE_FLAG_NONE,IID_PPV_ARGS(&fence)));
        ready=CreateEvent(nullptr,FALSE,FALSE,nullptr);
        if(!ready) throw std::runtime_error("fence event unavailable");
    }
    ~Backend() { if(ready) CloseHandle(ready); }

    void reserve(ComPtr<ID3D12Resource>& r,size_t bytes,D3D12_HEAP_TYPE type,D3D12_RESOURCE_STATES state) {
        if (r && r->GetDesc().Width>=bytes) return;
        D3D12_HEAP_PROPERTIES props{};
        props.Type=type;
        D3D12_RESOURCE_DESC desc{};
        desc.Dimension=D3D12_RESOURCE_DIMENSION_BUFFER;
        desc.Width=bytes;
        desc.Height=desc.DepthOrArraySize=desc.MipLevels=desc.SampleDesc.Count=1;
        desc.Layout=D3D12_TEXTURE_LAYOUT_ROW_MAJOR;
        if(state==D3D12_RESOURCE_STATE_UNORDERED_ACCESS || state==D3D12_RESOURCE_STATE_RAYTRACING_ACCELERATION_STRUCTURE)
            desc.Flags=D3D12_RESOURCE_FLAG_ALLOW_UNORDERED_ACCESS;
        r.Reset();
        check(device->CreateCommittedResource(&props,D3D12_HEAP_FLAG_NONE,&desc,state,nullptr,IID_PPV_ARGS(&r)));
    }
    void buildWorld(const Scene& scene) {
        if (!scene.transform) return;
        if (scene.full) bottom.resize(scene.meshes.size());
        size_t count=scene.full?scene.meshes.size():scene.moving;
        std::vector<D3D12_RAYTRACING_GEOMETRY_DESC> meshes(count);
        std::vector<D3D12_BUILD_RAYTRACING_ACCELERATION_STRUCTURE_DESC> builds(count+1);
        UINT64 scratchBytes=0;
        auto prepare=[&](size_t i,ComPtr<ID3D12Resource>& dest,bool movable) {
            auto& build=builds[i];
            build.Inputs.DescsLayout=D3D12_ELEMENTS_LAYOUT_ARRAY;
            build.Inputs.Flags=movable?D3D12_RAYTRACING_ACCELERATION_STRUCTURE_BUILD_FLAG_ALLOW_UPDATE:
                D3D12_RAYTRACING_ACCELERATION_STRUCTURE_BUILD_FLAG_PREFER_FAST_TRACE;
            D3D12_RAYTRACING_ACCELERATION_STRUCTURE_PREBUILD_INFO info{};
            rtDevice->GetRaytracingAccelerationStructurePrebuildInfo(&build.Inputs,&info);
            if (!info.ResultDataMaxSizeInBytes) throw std::runtime_error("invalid geometry");
            if (scene.full)
                reserve(dest,info.ResultDataMaxSizeInBytes,D3D12_HEAP_TYPE_DEFAULT,D3D12_RESOURCE_STATE_RAYTRACING_ACCELERATION_STRUCTURE);
            else {
                build.Inputs.Flags|=D3D12_RAYTRACING_ACCELERATION_STRUCTURE_BUILD_FLAG_PERFORM_UPDATE;
                build.SourceAccelerationStructureData=dest->GetGPUVirtualAddress();
            }
            build.DestAccelerationStructureData=dest->GetGPUVirtualAddress();
            build.ScratchAccelerationStructureData=scratchBytes;
            UINT64 size=scene.full?info.ScratchDataSizeInBytes:info.UpdateScratchDataSizeInBytes;
            scratchBytes+=(size+255)&~UINT64(255);
        };
        for(size_t i=0;i<count;i++){
            const auto& m=scene.meshes[i];
            auto& g=meshes[i];
            g.Type=D3D12_RAYTRACING_GEOMETRY_TYPE_TRIANGLES;
            g.Flags=D3D12_RAYTRACING_GEOMETRY_FLAG_OPAQUE;
            auto& t=g.Triangles;
            t.VertexFormat=DXGI_FORMAT_R32G32B32_FLOAT;
            t.IndexFormat=DXGI_FORMAT_R32_UINT;
            t.VertexCount=UINT(m.vertices);
            t.IndexCount=UINT(m.faces*3);
            t.VertexBuffer={input->GetGPUVirtualAddress()+m.start*16,32};
            t.IndexBuffer=input->GetGPUVirtualAddress()+m.indices*16;
            auto& desc=builds[i].Inputs;
            desc.Type=D3D12_RAYTRACING_ACCELERATION_STRUCTURE_TYPE_BOTTOM_LEVEL;
            desc.NumDescs=1;
            desc.pGeometryDescs=&g;
            prepare(i,bottom[i],i<scene.moving);
        }
        reserve(instances,scene.instances*sizeof(D3D12_RAYTRACING_INSTANCE_DESC),D3D12_HEAP_TYPE_UPLOAD,D3D12_RESOURCE_STATE_GENERIC_READ);
        D3D12_RANGE empty{0,0};
        void* data=nullptr;
        check(instances->Map(0,&empty,&data));
        for(size_t i=0;i<scene.instances;i++){
            D3D12_RAYTRACING_INSTANCE_DESC draw{};
            std::memcpy(draw.Transform,scene.instance(i),sizeof(draw.Transform));
            draw.InstanceMask=255;
            draw.AccelerationStructure=bottom[scene.geometry(i)]->GetGPUVirtualAddress();
            static_cast<D3D12_RAYTRACING_INSTANCE_DESC*>(data)[i]=draw;
        }
        instances->Unmap(0,nullptr);
        auto& desc=builds[count].Inputs;
        desc.Type=D3D12_RAYTRACING_ACCELERATION_STRUCTURE_TYPE_TOP_LEVEL;
        desc.NumDescs=UINT(scene.instances);
        desc.InstanceDescs=instances->GetGPUVirtualAddress();
        prepare(count,top,true);
        reserve(scratch,std::max<UINT64>(scratchBytes,256),D3D12_HEAP_TYPE_DEFAULT,D3D12_RESOURCE_STATE_UNORDERED_ACCESS);
        D3D12_RESOURCE_BARRIER barrier{};
        barrier.Type=D3D12_RESOURCE_BARRIER_TYPE_UAV;
        for(size_t i=0;i<=count;i++){
            if(i==count && count) list->ResourceBarrier(1,&barrier);
            builds[i].ScratchAccelerationStructureData+=scratch->GetGPUVirtualAddress();
            rtList->BuildRaytracingAccelerationStructure(&builds[i],0,nullptr);
        }
        list->ResourceBarrier(1,&barrier);
    }
    void render(const Scene& scene) {
        const size_t bytes=scene.pixels*16, sourceBytes=scene.gpu.size()*16;
        // Reserve the tail on full uploads too. Enabling a tree on
        // a resident scene must not discard its geometry via reallocation.
        const size_t capacity=scene.bufferBytes()+LightTree::maxBytes;
        reserve(upload,capacity,D3D12_HEAP_TYPE_UPLOAD,D3D12_RESOURCE_STATE_GENERIC_READ);
        reserve(input,capacity,D3D12_HEAP_TYPE_DEFAULT,D3D12_RESOURCE_STATE_COPY_DEST);
        reserve(output,bytes,D3D12_HEAP_TYPE_DEFAULT,D3D12_RESOURCE_STATE_UNORDERED_ACCESS);
        const bool eligible=RayBudget::accepts(scene);
        if (scene.adaptive && !eligible) throw std::runtime_error("invalid adaptive batch");
        const bool adapt=(scene.adaptive || adaptive || uniform) && eligible;
        const bool useTree=LightTree::enabled(scene);
        const bool gi=DirectHistory::supportsIndirect(scene,useTree);
        if((gi || useTree) && uniform) throw std::runtime_error("uniform reservoir batch");
        if(tree.prepare(scene,useTree)) history.previous.clear();
        const size_t treeBytes=tree.packed.size()*sizeof(Vec);
        const bool di=gi || useTree || (!uniform && DirectHistory::supports(scene));
        RayBudget& budget=gi?(useTree?giTreeBudget:giBudget):
                          useTree?treeBudget:(di?directBudget:adaptiveBudget);
        if (adapt && !budget.trace)
            budget.create(device.Get(),signature.Get(),
                          !rtList?D3D12_SHADER_BYTECODE{}:
                          gi && useTree?D3D12_SHADER_BYTECODE{stageGiTree,sizeof(stageGiTree)}:
                          gi?D3D12_SHADER_BYTECODE{stageGi,sizeof(stageGi)}:
                          useTree?D3D12_SHADER_BYTECODE{stageTree,sizeof(stageTree)}:
                          di?D3D12_SHADER_BYTECODE{stageRestir,sizeof(stageRestir)}:
                             D3D12_SHADER_BYTECODE{stageBudget,sizeof(stageBudget)},di,useTree,gi);
        const bool resolved=adapt && (!raw || uniform);
        const bool report=adapt && stats && !uniform;
        const size_t offset=(RayBudget::header+scene.pixels)*sizeof(UINT);
        const size_t historyBytes=history.prepare(scene,adapt?bytes+offset:ShadowPaths::requiredBytes(scene),di,gi,useTree);
        // Even disabled probe/live dispatches require a valid root UAV.
        reserve(shadowBits,std::max<size_t>(historyBytes,16),D3D12_HEAP_TYPE_DEFAULT,
                D3D12_RESOURCE_STATE_UNORDERED_ACCESS);
        const auto flags=shadows.prepare(scene,!adapt && historyBytes!=0);
        input->SetName(L"Stage input");
        output->SetName(L"Stage radiance");
        shadowBits->SetName(L"Stage visibility and history");
        reserve(readback,bytes+(report?12:0),D3D12_HEAP_TYPE_READBACK,D3D12_RESOURCE_STATE_COPY_DEST);
        void* data=nullptr;
        const size_t priorBytes=scene.previous.size()*sizeof(Vec);
        D3D12_RANGE empty{0,0}, range{0,bytes}, written{0,(scene.dynamicOffset||priorBytes)?sourceBytes+priorBytes:scene.uploadBytes};
        check(upload->Map(0,&empty,&data));
        scene.upload(data);
        if(tree.upload) {
            std::memcpy(static_cast<char*>(data)+sourceBytes,tree.packed.data(),treeBytes);
            written.End=sourceBytes+treeBytes;
        }
        upload->Unmap(0,&written);
        check(allocator->Reset());
        check(list->Reset(allocator.Get(),pipeline.Get()));
        list->CopyBufferRegion(input.Get(),0,upload.Get(),0,scene.uploadBytes);
        if(priorBytes)
            list->CopyBufferRegion(input.Get(),sourceBytes,upload.Get(),sourceBytes,priorBytes);
        if(tree.upload)
            list->CopyBufferRegion(input.Get(),sourceBytes,upload.Get(),sourceBytes,treeBytes);
        if(scene.dynamicOffset)
            list->CopyBufferRegion(input.Get(),scene.dynamicOffset,upload.Get(),scene.dynamicOffset,sourceBytes-scene.dynamicOffset);
        D3D12_RESOURCE_BARRIER source{};
        source.Type=D3D12_RESOURCE_BARRIER_TYPE_TRANSITION;
        source.Transition={input.Get(),0,D3D12_RESOURCE_STATE_COPY_DEST,D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE};
        list->ResourceBarrier(1,&source);
        list->SetComputeRootSignature(signature.Get());
        if (rtList) {
            buildWorld(scene);
            list->SetComputeRootShaderResourceView(4,top->GetGPUVirtualAddress());
        }
        views.bind(device.Get(),list.Get(),input.Get(),sourceBytes+treeBytes+priorBytes,
                   output.Get(),scene.pixels,shadowBits.Get(),std::max<size_t>(4,historyBytes/4));
        if(useTree) {
            const auto fields=tree.constants();
            list->SetComputeRoot32BitConstants(3,3,fields.data(),FrameBindings::controls+1);
        }
        if (di) list->SetComputeRoot32BitConstants(3,20,&history.args,4);
        if (adapt) budget.dispatch(list.Get(),scene,raw,uniform,useTree?UINT(scene.gpu[1][1]):0);
        else {
            list->SetComputeRoot32BitConstants(3,UINT(flags.size()),flags.data(),0);
            FrameBindings::trace(list.Get(),UINT((scene.pixels+63)/64));
        }
        std::swap(source.Transition.StateBefore,source.Transition.StateAfter);
        list->ResourceBarrier(1,&source);
        auto transfer=[&](ID3D12Resource* resource, size_t dest, size_t src, size_t size) {
            D3D12_RESOURCE_BARRIER barrier{};
            barrier.Type=D3D12_RESOURCE_BARRIER_TYPE_TRANSITION;
            barrier.Transition={resource,0,D3D12_RESOURCE_STATE_UNORDERED_ACCESS,D3D12_RESOURCE_STATE_COPY_SOURCE};
            list->ResourceBarrier(1,&barrier);
            list->CopyBufferRegion(readback.Get(),dest,resource,src,size);
            std::swap(barrier.Transition.StateBefore,barrier.Transition.StateAfter);
            list->ResourceBarrier(1,&barrier);
        };
        if (resolved) transfer(shadowBits.Get(),0,offset,bytes);
        else transfer(output.Get(),0,0,bytes);
        if (report) transfer(shadowBits.Get(),bytes,0,12);
        check(list->Close());
        ID3D12CommandList* lists[]={list.Get()};
        queue->ExecuteCommandLists(1,lists);
        check(queue->Signal(fence.Get(),++serial));
        check(fence->SetEventOnCompletion(serial,ready));
        if(WaitForSingleObject(ready,8000)!=WAIT_OBJECT_0) throw std::runtime_error("D3D12 timeout");
        check(device->GetDeviceRemovedReason());
        if (report) range.End+=12;
        check(readback->Map(0,&range,&data));
        if (report) {
            auto counts=static_cast<const UINT*>(data)+scene.pixels*4;
            std::fprintf(stderr,"budget %u %u %u\n",counts[0],counts[1],counts[2]);
            std::fflush(stderr);
        }
        scene.send(data);
        readback->Unmap(0,&empty);
    }
};
int main(int argc,char** argv){
    _setmode(_fileno(stdin),_O_BINARY);
    _setmode(_fileno(stdout),_O_BINARY);
    try {
        for(int i=1;i<argc;i++) if (!std::strcmp(argv[i],"--dred")) enableDiagnostics();
        const bool probe=argc>1 && !std::strcmp(argv[1],"--probe");
        const bool hardware=probe || (argc>1 && !std::strcmp(argv[1],"--rt"));
        Backend backend(hardware);
        if (probe) { std::puts("stage-rt-v4"); return 0; }
        for (int i=1;i<argc;i++) {
            if (!std::strcmp(argv[i],"--adaptive")) backend.adaptive=true;
            if (!std::strcmp(argv[i],"--uniform-resolve")) backend.uniform=true;
            if (!std::strcmp(argv[i],"--raw")) backend.raw=true;
            if (!std::strcmp(argv[i],"--stats")) backend.stats=true;
        }
        Scene scene;
        while(scene.receive(hardware)) {
            try { backend.render(scene); }
            catch (...) {
                reportFailure(backend.device.Get(),scene,backend.serial);
                throw;
            }
        }
        return 0;
    } catch (const std::exception& e) {
        std::fprintf(stderr,"%s\n",e.what());
        return 1;
    }
}
