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

using Microsoft::WRL::ComPtr;
static void check(HRESULT hr) {
    if (FAILED(hr)) throw std::runtime_error("D3D12 operation failed");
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
    Backend() {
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
                best=desc;
                device=candidate;
            }
        }
        if (!device) throw std::runtime_error("no D3D12 hardware");
        std::fprintf(stderr,"D3D12 %ls\n",best.Description);
        D3D12_ROOT_PARAMETER params[4]{};
        views.create(device.Get(),params);
        D3D12_ROOT_SIGNATURE_DESC root{4,params};
        ComPtr<ID3DBlob> blob, messages;
        check(D3D12SerializeRootSignature(&root,D3D_ROOT_SIGNATURE_VERSION_1,&blob,&messages));
        check(device->CreateRootSignature(0,blob->GetBufferPointer(),blob->GetBufferSize(),IID_PPV_ARGS(&signature)));
        ComPtr<ID3DBlob> code;
        HRESULT hr=D3DCompile(traceSource, std::strlen(traceSource),nullptr,nullptr,nullptr,"render","cs_5_0",
                              D3DCOMPILE_OPTIMIZATION_LEVEL3,0,&code,&messages);
        if (FAILED(hr) && messages) std::fprintf(stderr,"%s",static_cast<const char*>(messages->GetBufferPointer()));
        check(hr);
        D3D12_COMPUTE_PIPELINE_STATE_DESC compute{};
        compute.pRootSignature=signature.Get();
        compute.CS={code->GetBufferPointer(),code->GetBufferSize()};
        check(device->CreateComputePipelineState(&compute,IID_PPV_ARGS(&pipeline)));
        D3D12_COMMAND_QUEUE_DESC commands{};
        commands.Type=D3D12_COMMAND_LIST_TYPE_COMPUTE;
        check(device->CreateCommandQueue(&commands,IID_PPV_ARGS(&queue)));
        check(device->CreateCommandAllocator(commands.Type,IID_PPV_ARGS(&allocator)));
        check(device->CreateCommandList(0,commands.Type,allocator.Get(),pipeline.Get(),IID_PPV_ARGS(&list)));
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
        if(state==D3D12_RESOURCE_STATE_UNORDERED_ACCESS) desc.Flags=D3D12_RESOURCE_FLAG_ALLOW_UNORDERED_ACCESS;
        r.Reset();
        check(device->CreateCommittedResource(&props,D3D12_HEAP_FLAG_NONE,&desc,state,nullptr,IID_PPV_ARGS(&r)));
    }
    void render(const Scene& scene) {
        const size_t bytes=scene.pixels*16, sourceBytes=scene.gpu.size()*16;
        // Reserve the tail on full uploads too. Enabling a tree on
        // a resident scene must not discard its geometry via reallocation.
        const size_t capacity=sourceBytes+LightTree::maxBytes;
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
            budget.create(device.Get(),signature.Get(),{},di,useTree,gi);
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
        D3D12_RANGE empty{0,0}, range{0,bytes}, written{0,scene.dynamicOffset?sourceBytes:scene.uploadBytes};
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
        if(tree.upload)
            list->CopyBufferRegion(input.Get(),sourceBytes,upload.Get(),sourceBytes,treeBytes);
        if(scene.dynamicOffset)
            list->CopyBufferRegion(input.Get(),scene.dynamicOffset,upload.Get(),scene.dynamicOffset,sourceBytes-scene.dynamicOffset);
        D3D12_RESOURCE_BARRIER source{};
        source.Type=D3D12_RESOURCE_BARRIER_TYPE_TRANSITION;
        source.Transition={input.Get(),0,D3D12_RESOURCE_STATE_COPY_DEST,D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE};
        list->ResourceBarrier(1,&source);
        list->SetComputeRootSignature(signature.Get());
        views.bind(device.Get(),list.Get(),input.Get(),sourceBytes+treeBytes,
                   output.Get(),scene.pixels,shadowBits.Get(),std::max<size_t>(4,historyBytes/4));
        if(useTree) {
            const auto fields=tree.constants();
            list->SetComputeRoot32BitConstants(3,3,fields.data(),FrameBindings::controls+1);
        }
        if (di) list->SetComputeRoot32BitConstants(3,20,&history.args,4);
        if (adapt) budget.dispatch(list.Get(),UINT(scene.pixels),raw,uniform,useTree?UINT(scene.gpu[1][1]):0);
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
        Backend backend;
        for (int i=1;i<argc;i++) {
            if (!std::strcmp(argv[i],"--adaptive")) backend.adaptive=true;
            if (!std::strcmp(argv[i],"--uniform-resolve")) backend.uniform=true;
            if (!std::strcmp(argv[i],"--raw")) backend.raw=true;
            if (!std::strcmp(argv[i],"--stats")) backend.stats=true;
        }
        Scene scene;
        while(scene.receive()) {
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
