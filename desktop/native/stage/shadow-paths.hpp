#pragma once

// Four primary samples share one visibility bit per lamp and a luminance
// observation. Only the shadow segment can be replayed. Both APIs recompute
// lamp energy and material response on every invocation.
struct ShadowPaths {
    static constexpr size_t groupThreshold = 8;
    using Flags = std::array<uint32_t,4>;
    Data previous;
    Flags masks{};
    unsigned guides = 0;  // previous-view phases pending first use
    unsigned pilots = 0;  // one valid luminance bit per phase

    static size_t requiredBytes(const Scene& scene) {
        const auto& g = scene.gpu;
        const float phase=g[1][2];
        if (g[0][0]!=1 || g[1][1]<1 || g[1][1]>24 ||
            phase<0 || phase>=(1u<<24) || phase!=std::floor(phase)) return 0;
        return scene.pixels*4*sizeof(uint32_t);
    }

    // Bits 0..23 are reusable lamps, 29 selects motion hints,
    // 30 marks a complete pilot and 31 enables the private buffer.
    Flags prepare(const Scene& scene, bool enabled) {
        Flags flags{};
        if (!enabled) {
            previous.clear();
            masks={};
            guides=pilots=0;
            return flags;
        }
        const auto& g = scene.gpu;
        const size_t lights = size_t(g[1][1]), prefix = 8+3*lights;
        // A geometry upload (including a refit) or changed image layout
        // invalidates every bit. A colour edit only resets the pilot.
        const bool resident = previous.size()==prefix && !scene.dynamicOffset &&
                              scene.uploadBytes<=prefix*sizeof(Vec) &&
                              previous[0][1]==g[0][1] && previous[0][2]==g[0][2];
        const bool same = resident && std::equal(g.begin()+2,g.begin()+6,previous.begin()+2);
        uint32_t stable = 0;
        if (same) {
            for (size_t i=0; i<lights; ++i) {
                const size_t k=8+3*i;
                if (g[k]==previous[k] && g[k+1][3]==previous[k+1][3] && g[k+2]==previous[k+2])
                    stable |= 1u<<i;
            }
        }
        if (!same || g[6]!=previous[6] ||
            !std::equal(g.begin()+8,g.begin()+prefix,previous.begin()+8) ||
            g[1][3]!=previous[1][3]) pilots=0;
        const uint32_t first=uint32_t(g[1][2]), count=uint32_t(g[0][3]);
        if (!same) guides=0;
        for (unsigned i=0; i<4; ++i) {
            // A moved camera invalidates all exact answers. Keep the
            // old same-phase mask only as an allocation hint.
            if (!same && resident && lights>=groupThreshold && masks[i]) guides |= 1u<<i;
            masks[i] &= stable;
            flags[i] = (guides&(1u<<i)) ? (1u<<29) : masks[i];
            if (first<=i && i-first<count) {
                masks[i] = (1u<<lights)-1u;
                pilots |= 1u<<i;
                guides &= ~(1u<<i);
            }
        }
        // Each pixel is owned by one thread. Its pilot writes precede
        // refinement even when phase four is inside the dispatch.
        flags[0] |= 1u<<31;
        if (pilots==15) flags[0] |= 1u<<30;
        previous.assign(g.begin(),g.begin()+prefix);
        return flags;
    }

#ifdef __OBJC__
    id<MTLBuffer> bits = nil;
    void bind(id<MTLDevice> device, id<MTLComputeCommandEncoder> pass, const Scene& scene) {
        const size_t bytes=requiredBytes(scene);
        if (bits.length<bytes)
            bits=[device newBufferWithLength:bytes options:MTLResourceStorageModePrivate];
        auto flags=prepare(scene,bytes && bits);
        if (flags[0]) [pass setBuffer:bits offset:0 atIndex:3];
        else [pass setBytes:flags.data() length:sizeof(flags) atIndex:3];
        [pass setBytes:flags.data() length:sizeof(flags) atIndex:4];
    }
#endif
};
