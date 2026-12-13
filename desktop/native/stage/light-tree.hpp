#pragma once

// Trees are appended to the GPU scene only. The scene packet and all of
// its geometry, atlas and motion offsets remain unchanged. Node 1 is the
// root. Bands start at a complete tree level (16, 32 or 64 primary,
// half that on indirect hits). Each leaf contains up to four permutation IDs.
struct LightTree {
    static constexpr unsigned limit=1024, leafSize=4, exactLimit=8;
    static constexpr unsigned idsAt=2*(2*limit/leafSize);
    static constexpr size_t maxBytes=(idsAt+limit/4)*sizeof(Vec);
    Data packed, lights;
    std::vector<unsigned> order;
    unsigned exact=0;
    bool upload=false;
    size_t sceneSize=0;

    static bool enabled(const Scene& scene) {
        if(!scene.lightTree || scene.gpu[1][1]<96) return false;
        // Small mixed rigs can afford exact primary visibility. Avoid
        // stochastic cone shadows when the dedicated list would overflow.
        if(scene.gpu[1][1]<=128) {
            unsigned sharp=0;
            for(unsigned i=0;i<unsigned(scene.gpu[1][1]);i++) {
                float type=scene.gpu[8+3*i][3];
                if((type<=.5f || (type>1.5f && type<=2.5f)) && ++sharp>exactLimit) return false;
            }
        }
        return true;
    }

    const Vec& position(unsigned id) const { return lights[3*id]; }
    const Vec& energy(unsigned id) const { return lights[3*id+1]; }
    float power(unsigned id) const {
        const auto& e=energy(id);
        return std::max({std::abs(e[0]),std::abs(e[1]),std::abs(e[2])});
    }
    unsigned priority(unsigned id) const {
        const float type=position(id)[3];
        return type<=.5f?0u:(type>1.5f && type<=2.5f?1u:2u);
    }

    void partition(unsigned node,unsigned begin,unsigned end,bool split) {
        Vec lo{1.e30f,1.e30f,1.e30f}, hi{-1.e30f,-1.e30f,-1.e30f};
        float local=0, distant=0;
        bool finite=false;
        for(unsigned k=begin;k<end;k++) {
            const auto id=order[k];
            const auto& p=position(id);
            if(p[3]<=.5f) { distant+=power(id); continue; }
            local+=power(id);
            finite=true;
            float r=p[3]>2.5f?std::abs(energy(id)[3]):0.f;
            for(int j=0;j<3;j++) {
                lo[j]=std::min(lo[j],p[j]-r);
                hi[j]=std::max(hi[j],p[j]+r);
            }
        }
        Vec bound{};
        int axis=0;
        if(finite) for(int j=0;j<3;j++) {
            bound[j]=.5f*(hi[j]+lo[j]);
            float extent=hi[j]-lo[j];
            bound[3]+=.25f*extent*extent;
            if(extent>hi[axis]-lo[axis]) axis=j;
        }
        const unsigned size=end-begin;
        bool leaf=node>=16 && size<=leafSize;
        packed[2*node]=bound;
        packed[2*node+1]={local,distant,float(begin),leaf?float(size):-float(size)};
        if(leaf) return;
        unsigned mid=begin+size/2;
        if(split) {
            std::nth_element(order.begin()+begin,order.begin()+mid,order.begin()+end,
                [&](unsigned a,unsigned b) {
                    float x=position(a)[axis], y=position(b)[axis];
                    return x==y?a<b:x<y;
                });
        }
        partition(2*node,begin,mid,split);
        partition(2*node+1,mid,end,split);
    }

    // Returns true if the proposal domain changed. Energy-only edits
    // refit the nodes in place. Camera-only updates keep the GPU copy.
    bool prepare(const Scene& scene,bool active) {
        upload=false;
        if(!active) {
            bool changed=!packed.empty();
            packed.clear(); lights.clear(); order.clear(); exact=0;
            return changed;
        }
        const auto& g=scene.gpu;
        unsigned n=unsigned(g[1][1]);
        if(n<96 || n>limit || g.size()<8+3*n) throw std::runtime_error("invalid light tree");
        bool full=scene.uploadBytes>(8+3*n)*sizeof(Vec) || scene.dynamicOffset ||
                  sceneSize!=g.size() || order.size()!=n;
        sceneSize=g.size();
        if(!full && (scene.uploadBytes<=8*sizeof(Vec) ||
                      std::equal(lights.begin(),lights.end(),g.begin()+8))) return false;
        upload=true;
        bool split=full;
        for(unsigned i=0;!split && i<n;i++)
            split=position(i)!=g[8+3*i] || energy(i)[3]!=g[9+3*i][3];
        lights.assign(g.begin()+8,g.begin()+8+3*n);
        if(split) {
            exact=0;
            order.resize(n);
            for(unsigned i=0;i<n;i++) order[i]=i;
            // Preserve sharp directional and spot shadows independently.
            // Additional lights retain support in the sampled population.
            std::partial_sort(order.begin(),order.begin()+exactLimit,order.end(),
                [&](unsigned a,unsigned b) {
                    auto x=priority(a),y=priority(b);
                    if(x!=y) return x<y;
                    if(x<2 && power(a)!=power(b)) return power(a)>power(b);
                    return a<b;
                });
            while(exact<exactLimit && priority(order[exact])<2) ++exact;
            packed.assign(idsAt+(n+3)/4,Vec{});
        }
        partition(1,exact,n,split);
        if(split) for(unsigned i=0;i<n;i++) packed[idsAt+i/4][i%4]=float(order[i]);
        return split;
    }

    std::array<unsigned,3> constants() const {
        return {unsigned(sceneSize),exact,unsigned(sceneSize)+idsAt};
    }
};
