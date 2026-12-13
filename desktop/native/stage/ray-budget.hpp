#pragma once

// D3D12 scratch shares the shadow UAV. The adaptive batch has no persistent
// state. [0..2] are queue counts, [16..271] a histogram, followed by one
// word per pixel for each of the pilot residual, risk bin and compact queues.
// After refinement, retain the residual while resolving RGBA after it.
struct RayBudget {
    static constexpr UINT header=320;
    static constexpr UINT percent[3]={42,0,0};
    static constexpr const char* source=R"HLSL(
StructuredBuffer<float4> d : register(t0);
RWStructuredBuffer<float4> image : register(u0);
RWStructuredBuffer<uint> scratch : register(u1);
cbuffer Budget : register(b0) { uint base; uint3 limits; };
uint width() { return uint(d[0].y); }
uint area() { return width()*uint(d[0].z); }
float meanRGB(float3 c) { return (c.x+c.y+c.z)/3.f; }

[numthreads(64,1,1)]
void clearBins(uint i:SV_DispatchThreadID) {
    if(i<base) scratch[i]=0;
}

uint4 neighbours(uint i) {
    uint w=width(), n=area(), x=i%w;
    return uint4(x>0u?i-1u:i+1u,x+1u<w?i+1u:i-1u,i>=w?i-w:i+w,i+w<n?i+w:i-w);
}

// The four adjacent pixels supply independently scrambled observations.
// Contrast catches silhouettes and the denominator retains dark detail.
[numthreads(64,1,1)]
void classify(uint i:SV_DispatchThreadID) {
    if(i>=area()) return;
    uint4 ids=neighbours(i);
    float y=0, square=0, variance=0;
    [unroll] for(uint j=0;j<4;j++) {
        float c=meanRGB(image[ids[j]].xyz);
        float v=asfloat(scratch[base+ids[j]]);
        y+=.25f*c;
        square+=.25f*c*c;
        variance+=.25f*v*v;
    }
    float risk=sqrt(variance+.02f*square+.10f*max(0.f,square-y*y))/pow(.065f+y,.65f);
    // Isolated hot samples can be much brighter than every neighbour.
    // Reserve a few extra paths for these rare high-variance estimates.
    float peak=asfloat(scratch[base+i]);
    risk+=.035f*max(0.f,peak-4.f*y-.16f)/pow(.065f+meanRGB(image[i].rgb),.65f);
    uint bin=uint(clamp(192.f+16.f*log2(max(risk,1.e-5f)),0.f,255.f));
    scratch[base+area()+i]=bin;
    InterlockedAdd(scratch[16u+bin],1u);
}

// Inclusive count from the bright/noisy end. A threshold tie always drops
// to the cheaper tier, so scheduling order cannot change a pixel's budget.
groupshared uint prefix[256];
[numthreads(256,1,1)]
void scan(uint i:SV_GroupIndex) {
    prefix[i]=scratch[16u+i];
    GroupMemoryBarrierWithGroupSync();
    [unroll] for(uint stride=1u;stride<256u;stride*=2u) {
        uint count=prefix[min(i+stride,255u)];
        GroupMemoryBarrierWithGroupSync();
        if(i+stride<256u) prefix[i]+=count;
        GroupMemoryBarrierWithGroupSync();
    }
    scratch[16u+i]=prefix[i];
}

[numthreads(64,1,1)]
void compact(uint i:SV_DispatchThreadID) {
    uint n=area();
    if(i>=n) return;
    uint rank=scratch[16u+scratch[base+n+i]];
    if(rank>limits.x) return;
    uint tier=rank<=limits.z?2u:(rank<=limits.y?1u:0u);
    uint start=tier==2u?limits.x+limits.y:(tier==1u?limits.x:0u);
    uint slot;
    InterlockedAdd(scratch[tier],1u,slot);
    scratch[base+2u*n+start+slot]=i;
}

// Exchange light symmetrically across each edge. Equal and opposite flux
// conserves each channel over the image. Do not modify the depth estimate.
[numthreads(64,1,1)]
void resolve(uint i:SV_DispatchThreadID) {
    if(i>=area()) return;
    float4 a=image[i];
    uint4 ids=neighbours(i);
    float noise=asfloat(scratch[base+i]);
    float3 delta=0;
    [unroll] for(uint j=0;j<4;j++) {
        if((j==0u && i%width()==0u) || (j==1u && i%width()+1u==width()) ||
           (j==2u && i<width()) || (j==3u && i+width()>=area())) continue;
        float4 b=image[ids[j]];
        float change=meanRGB(abs(a.rgb-b.rgb));
        float contrast=change/(.05f+meanRGB(a.rgb+b.rgb));
        // A genuine colour step with agreeing pilots needs no diffusion.
        float residual=noise+asfloat(scratch[base+ids[j]]);
        float gate=saturate(3.f*residual/(.0005f+change));
        float depth=(a.w-b.w)/(.0001f+max(a.w,b.w));
        float w=.16f*gate/(1.f+contrast*contrast/.36f+depth*depth/.004225f);
        delta+=(b.rgb-a.rgb)*w;
    }
    uint4 bits=asuint(float4(a.rgb+delta,a.w));
    [unroll] for(uint k=0;k<4;k++) scratch[base+area()+4u*i+k]=bits[k];
}
)HLSL";

    ComPtr<ID3D12PipelineState> clearBins, classify, scan, compact, resolve, trace;

    void create(ID3D12Device* device, ID3D12RootSignature* signature, D3D12_SHADER_BYTECODE hardware) {
        auto compile=[&](ComPtr<ID3D12PipelineState>& state, const char* entry, bool rays=false) {
            D3D12_COMPUTE_PIPELINE_STATE_DESC desc{};
            desc.pRootSignature=signature;
            ComPtr<ID3DBlob> code, messages;
            if (rays && hardware.pShaderBytecode) {
                desc.CS=hardware;
            } else {
                const D3D_SHADER_MACRO macros[]={{"STAGE_BUDGET","1"},{nullptr,nullptr}};
                const char* text=rays?traceSource:source;
                HRESULT hr=D3DCompile(text,std::strlen(text),nullptr,macros,nullptr,entry,"cs_5_0",
                                      D3DCOMPILE_OPTIMIZATION_LEVEL3,0,&code,&messages);
                if (FAILED(hr) && messages)
                    std::fprintf(stderr,"%s",static_cast<const char*>(messages->GetBufferPointer()));
                check(hr);
                desc.CS={code->GetBufferPointer(),code->GetBufferSize()};
            }
            check(device->CreateComputePipelineState(&desc,IID_PPV_ARGS(&state)));
        };
        compile(clearBins,"clearBins");
        compile(classify,"classify");
        compile(scan,"scan");
        compile(compact,"compact");
        compile(resolve,"resolve");
        compile(trace,"render",true);
    }

    static bool accepts(const Scene& scene) {
        const auto& g=scene.gpu;
        return g[0][0]==1 && g[0][3]==4 && g[0][1]>=2 && g[0][2]>=2 &&
               g[1][2]>=0 && g[1][2]<(1u<<22) && std::floor(g[1][2])==g[1][2] &&
               uint32_t(g[1][2])%4==0;
    }

    void dispatch(ID3D12GraphicsCommandList* list, UINT pixels, bool raw, bool uniform) {
        auto run=[&](ID3D12PipelineState* state, UINT groups, std::array<UINT,4> args) {
            list->SetPipelineState(state);
            list->SetComputeRoot32BitConstants(3,4,args.data(),0);
            list->Dispatch(groups,1,1);
            D3D12_RESOURCE_BARRIER barrier{};
            barrier.Type=D3D12_RESOURCE_BARRIER_TYPE_UAV;
            list->ResourceBarrier(1,&barrier);
        };
        const UINT groups=(pixels+63)/64;
        const std::array<UINT,4> args={header,pixels*percent[0]/100,pixels*percent[1]/100,pixels*percent[2]/100};
        if (uniform) {
            run(trace.Get(),groups,{0,header,0,1});
            run(resolve.Get(),groups,args);
            return;
        }
        run(clearBins.Get(),header/64,args);
        run(trace.Get(),groups,{0,header,0,0});
        run(classify.Get(),groups,args);
        run(scan.Get(),1,args);
        run(compact.Get(),groups,args);
        const UINT slots=args[1]+args[2]+args[3];
        if (slots) run(trace.Get(),(slots+63)/64,{1,header,args[1],args[1]+args[2]});
        if (!raw) run(resolve.Get(),groups,args);
    }
};
