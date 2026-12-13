#pragma once

// All calls finish at a fence before the next request can rewrite this
// heap. Bind the logical lengths, never the capacity of a larger old frame.
struct FrameBindings {
    ComPtr<ID3D12DescriptorHeap> heap;
    D3D12_DESCRIPTOR_RANGE ranges[3]{};
    UINT increment=0;
    static constexpr UINT controls=24;

    void create(ID3D12Device* device,D3D12_ROOT_PARAMETER* params) {
        D3D12_DESCRIPTOR_HEAP_DESC hd{};
        hd.Type=D3D12_DESCRIPTOR_HEAP_TYPE_CBV_SRV_UAV;
        hd.Flags=D3D12_DESCRIPTOR_HEAP_FLAG_SHADER_VISIBLE;
        hd.NumDescriptors=3;
        check(device->CreateDescriptorHeap(&hd,IID_PPV_ARGS(&heap)));
        increment=device->GetDescriptorHandleIncrementSize(hd.Type);
        for(UINT i=0;i<3;i++) {
            auto& r=ranges[i];
            r.RangeType=i?D3D12_DESCRIPTOR_RANGE_TYPE_UAV:D3D12_DESCRIPTOR_RANGE_TYPE_SRV;
            r.NumDescriptors=1;
            r.BaseShaderRegister=i==2?1:0;
            params[i].ParameterType=D3D12_ROOT_PARAMETER_TYPE_DESCRIPTOR_TABLE;
            params[i].DescriptorTable={1,&r};
        }
        params[3].ParameterType=D3D12_ROOT_PARAMETER_TYPE_32BIT_CONSTANTS;
        params[3].Constants.Num32BitValues=controls+4;
    }

    void bind(ID3D12Device* device,ID3D12GraphicsCommandList* list,ID3D12Resource* input,
              size_t bytes,ID3D12Resource* output,size_t pixels,ID3D12Resource* scratch,size_t words) {
        if(bytes%16 || bytes>input->GetDesc().Width || 16*pixels>output->GetDesc().Width ||
           !words || 4*words>scratch->GetDesc().Width) throw std::runtime_error("invalid GPU view extent");
        auto cpu=heap->GetCPUDescriptorHandleForHeapStart();
        D3D12_SHADER_RESOURCE_VIEW_DESC srv{};
        srv.ViewDimension=D3D12_SRV_DIMENSION_BUFFER;
        srv.Shader4ComponentMapping=D3D12_DEFAULT_SHADER_4_COMPONENT_MAPPING;
        srv.Buffer.NumElements=UINT(bytes/16);
        srv.Buffer.StructureByteStride=16;
        device->CreateShaderResourceView(input,&srv,cpu);
        D3D12_UNORDERED_ACCESS_VIEW_DESC uav{};
        uav.ViewDimension=D3D12_UAV_DIMENSION_BUFFER;
        auto add=[&](ID3D12Resource* resource,UINT stride,UINT count) {
            cpu.ptr+=increment;
            uav.Buffer.NumElements=count;
            uav.Buffer.StructureByteStride=stride;
            device->CreateUnorderedAccessView(resource,nullptr,&uav,cpu);
        };
        add(output,16,UINT(pixels));
        add(scratch,4,UINT(words));
        auto h=heap.Get();
        list->SetDescriptorHeaps(1,&h);
        auto gpu=heap->GetGPUDescriptorHandleForHeapStart();
        for(UINT i=0;i<3;i++,gpu.ptr+=increment) list->SetComputeRootDescriptorTable(i,gpu);
        const UINT zero[controls+4]{};
        list->SetComputeRoot32BitConstants(3,controls+4,zero,0);
    }

    // Primary paths and compacted refinement slots are disjoint across
    // slices. Preserve global IDs and keep the UAV barrier after the pass.
    static void trace(ID3D12GraphicsCommandList* list,UINT groups) {
        constexpr UINT chunk=256;
        for(UINT i=0;i<groups;i+=chunk) {
            list->SetComputeRoot32BitConstant(3,i*64,controls);
            list->Dispatch(std::min(chunk,groups-i),1,1);
        }
    }
};

static void enableDiagnostics() {
    ComPtr<ID3D12DeviceRemovedExtendedDataSettings> settings;
    if(SUCCEEDED(D3D12GetDebugInterface(IID_PPV_ARGS(&settings)))) {
        settings->SetAutoBreadcrumbsEnablement(D3D12_DRED_ENABLEMENT_FORCED_ON);
        settings->SetPageFaultEnablement(D3D12_DRED_ENABLEMENT_FORCED_ON);
    }
}

static void reportFailure(ID3D12Device* device,const Scene& scene,UINT64 serial) {
    HRESULT reason=device->GetDeviceRemovedReason();
    const auto& g=scene.gpu;
    std::fprintf(stderr,"stage request=%llu size=%.0fx%.0f lights=%.0f restir=%d tree=%d upload=%zu reason=0x%08lX\n",
                 serial,g[0][1],g[0][2],g[1][1],int(scene.restir),int(scene.lightTree),scene.uploadBytes,
                 static_cast<unsigned long>(reason));
    ComPtr<ID3D12DeviceRemovedExtendedData> data;
    if(SUCCEEDED(reason) || FAILED(device->QueryInterface(IID_PPV_ARGS(&data)))) return;
    D3D12_DRED_AUTO_BREADCRUMBS_OUTPUT bc{};
    if(SUCCEEDED(data->GetAutoBreadcrumbsOutput(&bc))) {
        for(auto n=bc.pHeadAutoBreadcrumbNode;n;n=n->pNext) {
            if(!n->pLastBreadcrumbValue || !n->pCommandHistory) continue;
            UINT done=*n->pLastBreadcrumbValue;
            if(done>=n->BreadcrumbCount) continue;
            UINT dispatches=0;
            for(UINT i=0;i<done;i++) dispatches+=n->pCommandHistory[i]==D3D12_AUTO_BREADCRUMB_OP_DISPATCH;
            std::fprintf(stderr,"stage GPU progress=%u/%u dispatches=%u nextOp=%u\n",
                         done,n->BreadcrumbCount,dispatches,UINT(n->pCommandHistory[done]));
        }
    }
    D3D12_DRED_PAGE_FAULT_OUTPUT fault{};
    if(SUCCEEDED(data->GetPageFaultAllocationOutput(&fault)) && fault.PageFaultVA) {
        for(auto n=fault.pHeadExistingAllocationNode;n;n=n->pNext)
            std::fprintf(stderr,"stage GPU fault live=%ls\n",n->ObjectNameW?n->ObjectNameW:L"unnamed");
        for(auto n=fault.pHeadRecentFreedAllocationNode;n;n=n->pNext)
            std::fprintf(stderr,"stage GPU fault freed=%ls\n",n->ObjectNameW?n->ObjectNameW:L"unnamed");
    }
}
