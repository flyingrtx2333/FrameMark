#pragma once

// D3D12 scratch shares the shadow UAV. The adaptive batch has no persistent
// state unless DirectHistory appends its banks.
// [0..2] are queue counts, [16..271] a histogram, followed by one
// word per pixel for each of the pilot residual, risk bin and compact queues.
// After refinement, retain the residual while resolving RGBA after it.
struct RayBudget {
    static constexpr UINT header=320;
    // Serial software BVH walks underutilize the GPU in sparse long
    // queues. Use one wide refinement tier there, three tiers on DXR.
    bool hardwareRays=false;
    static constexpr const char* source=R"HLSL(
StructuredBuffer<float4> d : register(t0);
RWStructuredBuffer<float4> image : register(u0);
RWStructuredBuffer<uint> scratch : register(u1);
cbuffer Budget : register(b0) { uint base; uint3 limits; uint4 banks; float4 oldCamera[4]; };
uint width() { return uint(d[0].y); }
uint area() { return width()*uint(d[0].z); }
float meanRGB(float3 c) { return (c.x+c.y+c.z)/3.f; }

)HLSL"
#include "svgf.inc"
R"HLSL(
[numthreads(64,1,1)]
void clearBins(uint i:SV_DispatchThreadID) {
    if(i<base) scratch[i]=0;
#ifdef STAGE_GI
    // Before compaction the three queue planes are unused. Stripe the
    // 256 risk counters across lanes so dark regions cannot serialize
    // hundreds of thousands of adds on a single global address.
    if(area()>=8192u && i<8192u) scratch[base+2u*area()+i]=0u;
#endif
#ifdef STAGE_DI
    // Invalidate both the surface and its previous-pixel link, even on
    // misses. No path can consume a stale link after reallocating the UAV.
    if(i<area()) {
        scratch[banks.x+i]=0u;
        scratch[banks.x+2u*area()+i]=0u;
#ifdef STAGE_GI
        // Reserve the direct planes for reflection geometry until resolve.
        scratch[banks.x+i+3u*area()]=0u;
        // Raw diagnostics bypass both moment and colour history writes.
        scratch[bounceAddress(banks.x+i)+4u*area()]=0u;
#endif
    }
#endif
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
#ifdef STAGE_GI
    // Give isolated high-energy pixels a vote even if all neighbours
    // missed the glossy lobe. Normalise against local average energy.
    float signal=meanRGB(image[i].rgb);
    float direct=max(0.f,signal-meanRGB(readRGB(bounceAddress(banks.x+i))));
    risk+=.22f*peak*saturate(direct/(signal+.0001f))/pow(.035f+y,.55f);
#endif
    uint bin=uint(clamp(192.f+16.f*log2(max(risk,1.e-5f)),0.f,255.f));
    scratch[base+area()+i]=bin;
#ifdef STAGE_GI
    // Bin zero always has inclusive rank N and cannot enter a partial
    // budget. Its count does not contribute to any higher suffix.
    if(!bin && limits.x<area()) return;
    if(area()>=8192u) {
        InterlockedAdd(scratch[base+2u*area()+(i&31u)*256u+bin],1u);
        return;
    }
#endif
    InterlockedAdd(scratch[16u+bin],1u);
}

// Inclusive count from the bright/noisy end. A threshold tie always drops
// to the cheaper tier, so scheduling order cannot change a pixel's budget.
groupshared uint prefix[256];
[numthreads(256,1,1)]
void scan(uint i:SV_GroupIndex) {
    uint votes=scratch[16u+i];
#ifdef STAGE_GI
    if(area()>=8192u) {
        [unroll] for(uint stripe=0u;stripe<32u;stripe++)
            votes+=scratch[base+2u*area()+stripe*256u+i];
    }
#endif
    prefix[i]=votes;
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
    uint bin=min(255u,scratch[base+n+i]);
#ifdef STAGE_GI
    if(!bin && limits.x<n) return;
#endif
    uint rank=scratch[16u+bin];
    if(rank>limits.x) return;
#ifdef STAGE_GI
    // Glossy DXR refinement evaluates direct light but repeats the
    // indirect pilots. Drop weak direct-light work on stable mirrors.
    // Use radiance from the validated previous frame for this decision.
    if(limits.z && banks.y && banks.z) {
        uint link=scratch[banks.x+2u*n+i];
        if(link && link<=n) {
            uint old=banks.y+link-1u;
            uint bounce=bounceAddress(old);
            uint state=scratch[bounce+4u*n];
            uint age=state>>28u;
            uint gloss=scratch[banks.x+i+3u*n]>>24u;
            float threshold=rank>limits.z?.05f:0.f;
            if(gloss>=8u) {
                threshold=rank>limits.z && age>=2u?.75f:.2f;
            }
            float3 prior=readRGB(old+3u*n);
            float3 indirect=readPacked(bounce).rgb+readSpec(bounce).rgb;
            if(age && luminance(prior)<threshold*luminance(indirect)) return;
            // Skip refinement only when both the pilots and
            // the prior direct colour agree. Preserve isolated highlights.
            if(age>=2u && (state&15u)>=2u) {
                float3 direct=max(0.f,image[i].rgb-readRGB(bounceAddress(banks.x+i)));
                float y=luminance(direct);
                float residual=asfloat(scratch[base+i]);
                float z=asfloat(scratch[banks.x+i+n]);
                float range=rank>limits.z?1.f:.28f;
                if(abs(image[i].w-z)<.006f*z && residual<range*(.005f+.15f*y)
                   && meanRGB(abs(direct-prior))<range*(.004f+.10f*y)) return;
                // If both filtered signals have converged, no change in
                // direct illumination warrants six more primary paths.
                float variation=meanRGB(abs(direct-prior));
                if(min(age,state&15u)>=4u && abs(image[i].w-z)<.003f*z &&
                   variation<.006f+.15f*y && residual<.014f+.32f*y) return;
            }
        }
    }
#endif
    uint tier=rank<=limits.z?2u:(rank<=limits.y?1u:0u);
    uint start=tier==2u?limits.x+limits.y:(tier==1u?limits.x:0u);
    uint slot;
    InterlockedAdd(scratch[tier],1u,slot);
    if(slot<limits[tier]) scratch[base+2u*n+start+slot]=i;
}

// Exchange light symmetrically across each edge. Equal and opposite flux
// conserves each channel over the image. Do not modify the depth estimate.
[numthreads(64,1,1)]
void resolve(uint i:SV_DispatchThreadID) {
    if(i>=area()) return;
    float4 a=image[i];
    uint4 ids=neighbours(i);
    float observed=asfloat(scratch[base+i]);
    float noise=abs(observed);
#ifndef STAGE_DI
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
#endif
#ifdef STAGE_DI
    uint at=banks.x+i, n=area();
    // Symmetric eight-neighbour flux. The full stencil exchanges at
    // most 96% of a pixel, preserving constant fields and global energy.
    float3 current=a.rgb;
    float peak=0.f;
    int2 xy=int2(i%width(),i/width());
    [unroll] for(int y=-1;y<=1;y++) {
        [unroll] for(int x=-1;x<=1;x++) {
            int2 q=xy+int2(x,y);
            if((!x && !y) || any(q<0) || any(q>=int2(width(),d[0].z))) continue;
            uint j=q.x+q.y*width();
            float4 b=image[j];
            peak=max(peak,meanRGB(b.rgb));
            float dz=(a.w-b.w)/(.0001f+.055f*max(a.w,b.w));
            float diff=meanRGB(abs(a.rgb-b.rgb));
            float contrast=diff/(.035f+.49f*meanRGB(a.rgb+b.rgb));
            float other=asfloat(scratch[base+j]);
            float gate=saturate(3.f*(noise+abs(other))/(.001f+diff));
#ifdef STAGE_TREE
            // Both endpoints choose the same brighter side. A confirmed
            // highlight should not bleed into much darker neighbours.
            float bright=meanRGB(a.rgb)>meanRGB(b.rgb)?observed:other;
            if(bright<0.f) gate*=1.f-.85f*smoothstep(.8f,1.6f,contrast);
#endif
            float weight=(x*y==0?.155f:.085f)*gate/(1.f+dz*dz+contrast*contrast);
            current+=weight*(b.rgb-a.rgb);
        }
    }
    // A noisy isolated impulse is unreliable. Preserve its hue and
    // leave fine, repeatable high-contrast features untouched.
    float excess=saturate(1.f-(1.65f*peak+.045f)/max(meanRGB(current),1.e-6f));
    current*=1.f-.68f*excess*saturate(1.5f*observed/(.01f+meanRGB(a.rgb)));
    // Store only a one-based pixel index. A link cannot address
    // arbitrary scratch data, even after a resolution or mode change.
    uint pixel=scratch[at+2u*n];
    if(banks.y!=0u && banks.z!=0u && pixel>0u && pixel<=n) {
        uint addr=banks.y+min(pixel-1u,n-1u);
        float3 old=asfloat(uint3(scratch[addr+3u*n],scratch[addr+4u*n],scratch[addr+5u*n]));
        // A single guide hit cannot represent mixed foreground/background
        // coverage. Compare its depth with the final path average too.
        float z=asfloat(scratch[at+n]);
        float mismatch=abs(z-a.w)/max(z,.0001f);
        float difference=meanRGB(abs(current-old))/(.03f+meanRGB(current+old));
        float confidence=saturate(1.f-80.f*mismatch)*saturate(1.3f-2.25f*difference);
        current=lerp(current,old,.52f*confidence);
    }
    [unroll] for(uint j=0;j<3;j++) scratch[at+(3u+j)*n]=asuint(current[j]);
#ifdef STAGE_GI
    Lobes filtered=wavelet(i,false);
    current+=filtered.diffuse.rgb+filtered.spec.rgb;
#endif
    uint4 bits=asuint(float4(current,a.w));
#else
    uint4 bits=asuint(float4(a.rgb+delta,a.w));
#endif
    [unroll] for(uint k=0;k<4;k++) scratch[base+area()+4u*i+k]=bits[k];
}
)HLSL";

    ComPtr<ID3D12PipelineState> clearBins, classify, scan, compact, resolve, trace;
    ComPtr<ID3D12PipelineState> reproject, filterFine;

    bool history=false, indirect=false;
    void create(ID3D12Device* device, ID3D12RootSignature* signature, D3D12_SHADER_BYTECODE hardware, bool di, bool tree, bool gi) {
        history=di;
        indirect=gi;
        hardwareRays=hardware.pShaderBytecode!=nullptr;
        auto compile=[&](ComPtr<ID3D12PipelineState>& state, const char* entry, bool rays=false) {
            D3D12_COMPUTE_PIPELINE_STATE_DESC desc{};
            desc.pRootSignature=signature;
            ComPtr<ID3DBlob> code, messages;
            if (rays && hardware.pShaderBytecode) {
                desc.CS=hardware;
            } else {
                D3D_SHADER_MACRO macros[5]={{"STAGE_BUDGET","1"}};
                int next=1;
                if(di) macros[next++]={"STAGE_DI","1"};
                if(tree) macros[next++]={"STAGE_TREE","1"};
                if(gi) macros[next++]={"STAGE_GI","1"};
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
        if(gi) {
            compile(reproject,"reproject");
            compile(filterFine,"filterFine");
        }
        compile(resolve,"resolve");
        compile(trace,"render",true);
    }

    static bool accepts(const Scene& scene) {
        const auto& g=scene.gpu;
        return g[0][0]==1 && g[0][3]==4 && g[0][1]>=2 && g[0][2]>=2 &&
               g[1][2]>=0 && g[1][2]<(1u<<22) && std::floor(g[1][2])==g[1][2] &&
               uint32_t(g[1][2])%4==0;
    }

    void dispatch(ID3D12GraphicsCommandList* list, const Scene& scene, bool raw, bool uniform, UINT treeLights) {
        const UINT pixels=UINT(scene.pixels);
        auto run=[&](ID3D12PipelineState* state, UINT groups, std::array<UINT,4> args) {
            list->SetPipelineState(state);
            list->SetComputeRoot32BitConstants(3,4,args.data(),0);
            if (state==trace.Get()) FrameBindings::trace(list,groups);
            else if (state==reproject.Get())
                list->Dispatch((UINT(scene.gpu[0][1])+7)/8,(UINT(scene.gpu[0][2])+7)/8,1);
            else list->Dispatch(groups,1,1);
            D3D12_RESOURCE_BARRIER barrier{};
            barrier.Type=D3D12_RESOURCE_BARRIER_TYPE_UAV;
            list->ResourceBarrier(1,&barrier);
        };
        const UINT groups=(pixels+63)/64;
        // Refinement costs two paths per slot. Dense cuts bound the
        // per-hit work, so spend part of that saving on coverage and
        // highlights. Preserve the original two-million-path ceiling.
        std::array<UINT,4> args=hardwareRays
            ?std::array<UINT,4>{header,pixels*22/100,pixels*9/100,pixels*4/100}
            :std::array<UINT,4>{header,pixels*42/100,0,0};
        if (hardwareRays && history) {
            std::array<UINT,3> percent;
            if(indirect) {
                if(treeLights>=256) percent={36,22,12};
                else if(treeLights) percent={22,14,10};
                else percent={8,4,2};
            } else {
                if(treeLights>=512) percent={100,90,65};
                else if(treeLights>=256) percent={85,50,32};
                else if(treeLights) percent={80,35,18};
                else percent={30,15,8};
            }
            UINT remaining=1000000u-pixels;
            for(UINT i=0;i<3;i++) {
                args[i+1]=std::min(remaining,pixels*percent[i]/100);
                remaining-=args[i+1];
            }
        }
        if (uniform) {
            run(trace.Get(),groups,{0,header,0,1});
            run(resolve.Get(),groups,args);
            return;
        }
        run(clearBins.Get(),history?std::max(groups,header/64):header/64,args);
        run(trace.Get(),groups,{0,header,0,0});
        run(classify.Get(),groups,args);
        run(scan.Get(),1,args);
        run(compact.Get(),groups,args);
        const UINT slots=args[1]+args[2]+args[3];
        if (slots) run(trace.Get(),(slots+63)/64,{1,header,args[1],args[1]+args[2]});
        if (!raw) {
            if(indirect) {
                run(reproject.Get(),groups,args);
                run(filterFine.Get(),groups,args);
            }
            run(resolve.Get(),groups,args);
        }
    }
};
