#pragma once
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <cstdint>
#include <cstring>
#include <stdexcept>
#include <vector>

// All offsets are float4 indices. The child process accepts no paths or
// shaders. Only a fixed binary scene description crosses this boundary.
using Vec = std::array<float, 4>;
using Triangle = std::array<Vec, 8>;
using Data = std::vector<Vec>;

struct Scene {
    Data gpu;
#ifdef _WIN32
    bool adaptive = false, restir = false, lightTree = false, indirect = false;
#endif
    size_t uploadBytes = 0;
    size_t staticEnd = 0;
    size_t dynamicOffset = 0;
    size_t pixels = 0;
    static int integer(float n, int lo, int hi) {
        if (!(n >= lo && n <= hi && n == std::floor(n))) throw std::runtime_error("invalid dimensions");
        return int(n);
    }
    // Threaded depth-first BVH. Each node points just past its subtree,
    // so misses can skip the whole branch without a per-ray GPU stack.
    void partition(Triangle* first, Triangle* last) {
        size_t index = gpu.size();
        Vec lo{1e20f,1e20f,1e20f}, hi{-1e20f,-1e20f,-1e20f};
        for (auto t = first; t < last; ++t)
            for (int v = 0; v < 3; ++v) for (int k = 0; k < 3; ++k) {
                lo[k] = std::min(lo[k],(*t)[v][k]);
                hi[k] = std::max(hi[k],(*t)[v][k]);
            }
        gpu.push_back(lo);
        gpu.push_back(hi);
        if (last - first <= 4) {
            gpu[index+1][3] = float(last - first);
            for (auto t = first; t < last; ++t) gpu.insert(gpu.end(),t->begin(),t->end());
        } else {
            int axis = 0;
            for (int k = 1; k < 3; ++k) if (hi[k]-lo[k] > hi[axis]-lo[axis]) axis = k;
            auto middle = first + (last-first)/2;
            auto center = [axis](const Triangle& t) { return t[0][axis]+t[1][axis]+t[2][axis]; };
            std::nth_element(first,middle,last,[&](const Triangle& a, const Triangle& b){return center(a)<center(b);});
            partition(first,middle);
            partition(middle,last);
        }
        gpu[index][3] = float(gpu.size());
    }
    int lightLimit() const {
#ifdef _WIN32
        if (lightTree) return 1024;
        if (restir) return 128;
#endif
        return 24;
    }
    bool receive() {
        uint32_t bytes;
        if (!std::fread(&bytes, sizeof(bytes), 1, stdin)) return false;
        if (bytes < 128 || bytes > 16*1024*1024 || bytes % sizeof(Vec)) throw std::runtime_error("scene size");
        Data input(bytes/16);
        if (std::fread(input.data(), 1, bytes, stdin) != bytes) return false;
        for (const auto& v: input) for (float n:v)
            if (!std::isfinite(n) || std::abs(n)>1e8f) throw std::runtime_error("invalid scene value");
#ifdef _WIN32
        // Private wire modes 3 through 6 use the same scene layout as a camera still.
        // Normalize before scene caching so switching budgets can reuse geometry.
        indirect = input[0][0]==6;
        lightTree = indirect || input[0][0]==5;
        restir = lightTree || input[0][0]==4;
        adaptive = restir || input[0][0]==3;
        if (adaptive) input[0][0]=1;
#endif
        int mode = integer(input[0][0],0,1);
        int w = integer(input[0][1],1,1280), h = integer(input[0][2],1,1280);
        int spp = integer(input[0][3],1,mode ? 4 : 64);
        if ((!mode && (w!=48 || h!=64)) || w*h*spp > 2000000) throw std::runtime_error("work limit");
        pixels = size_t(w)*h;
        dynamicOffset = 0;
        // Reuse geometry for a new sample, camera, or light animation.
        if (input.size()==8 || input[1][0]==0) {
            if (gpu.empty()) throw std::runtime_error("missing scene");
            auto state = gpu[7];
            auto counts = gpu[1];
            if (counts[1]>lightLimit()) throw std::runtime_error("light budget");
            if (input.size()!=8 && (input[1][1]!=counts[1] || input.size()!=size_t(state[0])))
                throw std::runtime_error("light layout");
            std::copy(input.begin(),input.end(),gpu.begin());
            gpu[1][0]=counts[0]; gpu[1][1]=counts[1]; gpu[7]=state;
            uploadBytes=bytes;
            return true;
        }
        const int triangles=integer(input[1][0],1,120000), lights=integer(input[1][1],0,lightLimit());
        const size_t base = 8 + 3*lights;
        if (input.size()!=base+8*triangles) throw std::runtime_error("scene layout");
        // Two concatenated, independently threaded trees. Falling off the end
        // of the static tree visits the moving tree with the current hit limit.
        const bool update=integer(input[7][1],0,1)!=0;
        const int fixed=integer(input[7][0],0,update?120000-triangles:triangles);
        std::vector<Triangle> objects(triangles);
        for (int i=0; i<triangles; ++i) std::copy_n(input.begin()+base+8*i,8,objects[i].begin());
        if(update){
            if(gpu.empty() || gpu[1][0]!=fixed+triangles || gpu[1][1]!=lights || gpu[7][2]!=fixed)
                throw std::runtime_error("stale geometry");
            gpu.resize(staticEnd);
            std::copy_n(input.begin(),base,gpu.begin());
            gpu[1][0]=float(fixed+triangles);
            partition(objects.data(),objects.data()+triangles);
            dynamicOffset=staticEnd*sizeof(Vec);
            uploadBytes=base*sizeof(Vec);
        }else{
            gpu.assign(input.begin(),input.begin()+base);
            gpu.reserve(base + 10*triangles);
            if(fixed) partition(objects.data(),objects.data()+fixed);
            staticEnd=gpu.size();
            if(fixed<triangles) partition(objects.data()+fixed,objects.data()+triangles);
            uploadBytes=gpu.size()*sizeof(Vec);
        }
        gpu[7]={float(base),float(gpu.size()),float(fixed),0};
        return true;
    }
    void upload(void* destination) const {
        auto source=reinterpret_cast<const char*>(gpu.data());
        std::memcpy(destination,source,uploadBytes);
        if(dynamicOffset)
            std::memcpy(static_cast<char*>(destination)+dynamicOffset,source+dynamicOffset,
                        gpu.size()*sizeof(Vec)-dynamicOffset);
    }
    void send(const void* result) const {
        if (std::fwrite(result,16,pixels,stdout)!=pixels || std::fflush(stdout))
            throw std::runtime_error("pipe closed");
    }
};

