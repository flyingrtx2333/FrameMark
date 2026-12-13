#pragma once

// The four initial primary-ray phases can be replayed on the same camera.
// Only the visibility segment is cached. The new lamp RGB and material
// response are evaluated on every request, even for a cache hit.
struct ShadowPaths {
    static constexpr size_t groupThreshold = 8;
    id<MTLBuffer> bits = nil;
    Data previous;
    uint32_t masks[4]{};
    unsigned guides = 0;  // previous-view phases pending first use
    unsigned pilots = 0;  // one valid luminance bit per phase

    void bind(id<MTLDevice> device, id<MTLComputeCommandEncoder> pass, const Scene& scene) {
        const auto& g = scene.gpu;
        const size_t lights = size_t(g[1][1]), prefix = 8+3*lights;
        const bool enabled = g[0][0]==1 && lights && lights<=24 &&
                             g[1][2]>=0 && g[1][2]<(1u<<24) && g[1][2]==std::floor(g[1][2]);
        // Bits 0..23 are reusable lamps, 29 selects motion hints,
        // 30 marks a complete pilot and 31 enables the private buffer.
        uint32_t flags[4]{};
        if (enabled) {
            // Any geometry upload (including refits) invalidates every bit.
            // A colour-only edit preserves shadow segments but resets noise.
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
            const size_t bytes = scene.pixels*4*sizeof(uint32_t);
            if (bits.length < bytes) {
                bits = [device newBufferWithLength:bytes options:MTLResourceStorageModePrivate];
                pilots=guides=stable=0;
            }
            if (bits) {
                const uint32_t first=uint32_t(g[1][2]), count=uint32_t(g[0][3]);
                if (!same) guides=0;
                for (unsigned i=0; i<4; ++i) {
                    // A moved camera invalidates all exact answers. Keep
                    // the old same-phase mask only as an allocation hint.
                    if (!same && resident && lights>=groupThreshold && masks[i]) guides |= 1u<<i;
                    masks[i] &= stable;
                    flags[i] = (guides&(1u<<i)) ? (1u<<29) : masks[i];
                    if (first<=i && i-first<count) {
                        masks[i] = (1u<<lights)-1u;
                        pilots |= 1u<<i;
                        guides &= ~(1u<<i);
                    }
                }
                // Refinement follows all pilot writes, even in a dispatch
                // that starts before phase four and straddles the boundary.
                flags[0] |= 1u<<31;
                if (pilots==15) flags[0] |= 1u<<30;
                previous.assign(g.begin(),g.begin()+prefix);
            }
        }
        if (!flags[0]) {
            previous.clear();
            guides=0;
            pilots=0;
            for (auto& mask : masks) mask=0;
        }
        // Metal requires all declared arguments to be bound. The dummy
        // storage is never accessed when the allocation is unavailable.
        if (flags[0]) [pass setBuffer:bits offset:0 atIndex:3];
        else [pass setBytes:flags length:sizeof(flags) atIndex:3];
        [pass setBytes:flags length:sizeof(flags) atIndex:4];
    }
};
