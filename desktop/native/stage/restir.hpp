#pragma once

// Two GPU banks, each with six guide/colour planes and sixteen pairs
// (lamp + canonical disk seed, inverse selection density). They start
// after all transient RayBudget buffers. No CPU round trip per sample.
struct DirectHistory {
    static constexpr UINT groups=16;
    static constexpr UINT planes=6+2*groups;
    struct Constants {
        UINT write=0, read=0, stable=0, frame=0;
        std::array<Vec,4> camera{};
    } args;
    static_assert(sizeof(Constants)==20*sizeof(UINT));
    // The indirect path record follows the guides and any DI pairs.
    // Changing layouts must not reinterpret another bank as a path.
    // 0..9 proposal, 10..12 full-precision indirect until reprojection,
    // then 10..11 diffuse RG/B+variance and 12 specular moments.
    // 13 diffuse moments, 14 state, 15..16 specular RG/B+variance.
    static constexpr UINT pathPlanes=17;
    UINT bankPlanes=0;
    Data previous;

    static bool supportsIndirect(const Scene& scene,bool tree) {
        // Reprojection is pinhole-only. Preserve direct-only requests,
        // sharp-light overflow and the widest, high-variance tree cut.
        const auto& g=scene.gpu;
        return scene.indirect && g[2][3]==0.f && g[6][3]!=1.f &&
               (g[1][1]<96 || (tree && g[1][1]<512));
    }

    static bool supports(const Scene& scene) {
        if (!scene.restir || scene.gpu[1][1]<112) return false;
        // A narrow cone or a sun can dominate a whole stratum. Keep
        // one direct shadow per light until delta lights have their own pass.
        for (size_t i=0;i<size_t(scene.gpu[1][1]);i++) {
            float type=scene.gpu[8+3*i][3];
            if (type<=.5f || (type>1.5f && type<=2.5f)) return false;
        }
        return true;
    }

    size_t prepare(const Scene& scene, size_t scratch, bool enabled, bool gi, bool tree) {
        const auto& g=scene.gpu;
        if (!enabled) {
            previous.clear();
            args={};
            return scratch;
        }
        const size_t prefix=8+3*size_t(g[1][1]);
        const UINT layout=gi?((tree?planes:6)+pathPlanes):planes;
        const bool resident=layout==bankPlanes && previous.size()==prefix && !scene.dynamicOffset &&
            scene.uploadBytes<=prefix*sizeof(Vec) && previous[0][1]==g[0][1] &&
            previous[0][2]==g[0][2] && previous[2][3]==g[2][3];
        // A large cut must not keep colour or selection history. Smaller
        // camera motion is checked per hit in the previous view.
        bool reuse=resident;
        if (reuse) {
            float a=0,b=0,c=0;
            for (int i=0;i<3;i++) {
                a+=g[5][i]*g[5][i];
                b+=previous[5][i]*previous[5][i];
                c+=g[5][i]*previous[5][i];
            }
            reuse=c>.94f*std::sqrt(a*b);
        }
        bankPlanes=layout;
        const UINT base=UINT(scratch/sizeof(UINT)), bank=layout*UINT(scene.pixels);
        if (!reuse) args={};
        args.read=args.write;
        args.write=args.read==base?base+bank:base;
        if (reuse) {
            std::copy_n(previous.begin()+2,4,args.camera.begin());
            // An animated lamp may still be proposed, but its old RGB
            // and shadow must never survive the edit.
            args.stable=(!gi || g[5][3]==previous[5][3]) && g[1][3]==previous[1][3] && g[6]==previous[6] &&
                g[3][3]==previous[3][3] && g[4][3]==previous[4][3] &&
                std::equal(g.begin()+8,g.begin()+prefix,previous.begin()+8);
        }
        // Common random numbers correlate adjacent relighting frames
        // without retaining their radiance. Advance on stable lighting.
        args.frame=args.stable?args.frame+1:0;
        previous.assign(g.begin(),g.begin()+prefix);
        return scratch+2*bank*sizeof(UINT);
    }
};
