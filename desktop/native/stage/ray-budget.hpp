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
cbuffer Budget : register(b0) { uint base; uint3 limits; uint4 banks; };
uint width() { return uint(d[0].y); }
uint area() { return width()*uint(d[0].z); }
float meanRGB(float3 c) { return (c.x+c.y+c.z)/3.f; }

[numthreads(64,1,1)]
void clearBins(uint i:SV_DispatchThreadID) {
    if(i<base) scratch[i]=0;
#ifdef STAGE_DI
    // Invalidate both the surface and its previous-pixel link, even on
    // misses. No path can consume a stale link after reallocating the UAV.
    if(i<area()) {
        scratch[banks.x+i]=0u;
        scratch[banks.x+2u*area()+i]=0u;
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
    uint rank=scratch[16u+min(255u,scratch[base+n+i])];
    if(rank>limits.x) return;
    uint tier=rank<=limits.z?2u:(rank<=limits.y?1u:0u);
    uint start=tier==2u?limits.x+limits.y:(tier==1u?limits.x:0u);
    uint slot;
    InterlockedAdd(scratch[tier],1u,slot);
    if(slot<limits[tier]) scratch[base+2u*n+start+slot]=i;
}

#ifdef STAGE_GI
float3 bounceAt(uint i) {
#ifdef STAGE_TREE
    uint first=48u;
#else
    uint first=16u;
#endif
    uint n=area(), at=banks.x+i+first*n;
    return asfloat(uint3(scratch[at],scratch[at+n],scratch[at+2u*n]));
}
// Reconstruct indirect light only on the same visible receiver. Preserve
// direct illumination and silhouettes, even across a sharp light boundary.
float3 filterBounce(uint i,float depth,float3 center) {
    uint at=banks.x+i, key=scratch[at];
    if(!key || depth<=0.f) return center;
    int2 p=int2(i%width(),i/width());
    float3 total=0.f;
    float mass=0.f;
    [loop] for(int y=-2;y<=2;y++) {
        [loop] for(int x=-2;x<=2;x++) {
            if(!x && !y) continue;
            int2 q=p+int2(x,y);
            if(any(q<0) || any(q>=int2(width(),d[0].z))) continue;
            uint j=q.x+q.y*width(), other=scratch[banks.x+j];
            if(((key^other)&0xfffffu)!=0u) continue;
            int3 shift=int3(20,24,28);
            float3 dn=float3(int3((key>>shift)&15u)-int3((other>>shift)&15u));
            float dz=(image[j].w-depth)/(.025f*depth+.0001f);
            float w=1.f/(1.f+dot(dn,dn)+dz*dz+.25f*float(x*x+y*y));
            // Downweight isolated bright paths before they can spread
            // to several neighbours. Keep the correction bounded for HDR.
            float3 sampleRGB=bounceAt(j);
            w/=1.f+min(1.f,meanRGB(sampleRGB));
            total+=w*sampleRGB;
            mass+=w;
        }
    }
    float3 mean=total/max(mass,.001f);
    float support=saturate(.24f*mass);
    float excess=saturate(1.f-(.06f+3.f*meanRGB(mean))/max(meanRGB(center),.0001f));
    return lerp(center,mean,support*(.88f+.11f*excess));
}
#endif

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
#ifdef STAGE_GI
    float3 bounce=bounceAt(i);
    a.rgb=max(0.f,a.rgb-bounce);
#endif
    float3 current=a.rgb;
    float peak=0.f;
    int2 xy=int2(i%width(),i/width());
    [unroll] for(int y=-1;y<=1;y++) {
        [unroll] for(int x=-1;x<=1;x++) {
            int2 q=xy+int2(x,y);
            if((!x && !y) || any(q<0) || any(q>=int2(width(),d[0].z))) continue;
            uint j=q.x+q.y*width();
            float4 b=image[j];
#ifdef STAGE_GI
            b.rgb=max(0.f,b.rgb-bounceAt(j));
#endif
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
#ifdef STAGE_GI
    current+=filterBounce(i,a.w,bounce);
#endif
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
    uint4 bits=asuint(float4(current,a.w));
#else
    uint4 bits=asuint(float4(a.rgb+delta,a.w));
#endif
    [unroll] for(uint k=0;k<4;k++) scratch[base+area()+4u*i+k]=bits[k];
}
)HLSL";

    ComPtr<ID3D12PipelineState> clearBins, classify, scan, compact, resolve, trace;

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
        compile(resolve,"resolve");
        compile(trace,"render",true);
    }

    static bool accepts(const Scene& scene) {
        const auto& g=scene.gpu;
        return g[0][0]==1 && g[0][3]==4 && g[0][1]>=2 && g[0][2]>=2 &&
               g[1][2]>=0 && g[1][2]<(1u<<22) && std::floor(g[1][2])==g[1][2] &&
               uint32_t(g[1][2])%4==0;
    }

    void dispatch(ID3D12GraphicsCommandList* list, UINT pixels, bool raw, bool uniform, UINT treeLights) {
        auto run=[&](ID3D12PipelineState* state, UINT groups, std::array<UINT,4> args) {
            list->SetPipelineState(state);
            list->SetComputeRoot32BitConstants(3,4,args.data(),0);
            if (state==trace.Get()) FrameBindings::trace(list,groups);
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
                if(treeLights>=256) percent={65,36,22};
                else if(treeLights) percent={40,28,18};
                else percent={12,5,2};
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
        if (!raw) run(resolve.Get(),groups,args);
    }
};
