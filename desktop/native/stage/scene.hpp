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
    // Live frames keep just the previous camera, transforms and deforming
    // meshes. Rigid vertices and the entire texture atlas stay shared.
    Data previous;
    size_t motionSlots = 0;
    size_t bufferBytes() const { return (gpu.size()+motionSlots)*sizeof(Vec); }
    void remember(const Data& input, size_t slots) {
        if (input[0][0]==2 && !gpu.empty() && gpu[0][0]==2 && slots<=motionSlots)
            previous.assign(gpu.begin(),gpu.begin()+slots);
    }
    struct Mesh {
        size_t vertices, faces, start, indices;
    };
    std::vector<Mesh> meshes;
    size_t instances = 0, moving = 0, instanceBase = 0;
    bool full = false, transform = false;
    static constexpr size_t instanceStride = 9;
    size_t atlas = 0, materialCount = 0, attributes = 0, texels = 0;
    const Vec* instance(size_t i) const { return gpu.data()+instanceBase+i*instanceStride; }
    size_t geometry(size_t i) const { return size_t(instance(i)[8][0])-(instanceBase+instances*instanceStride); }
    size_t uploadBytes = 0;
    size_t staticEnd = 0;
    size_t dynamicOffset = 0;
    size_t pixels = 0;
    static int integer(float n, int lo, int hi) {
        if (!(n >= lo && n <= hi && n == std::floor(n))) throw std::runtime_error("invalid dimensions");
        return int(n);
    }
    static void numeric(const Data& input, size_t from, size_t end) {
        if (end>input.size()) throw std::runtime_error("truncated scene");
        for(size_t i=from;i<end;i++) for(float n:input[i])
            if(!std::isfinite(n) || std::abs(n)>1e8f) throw std::runtime_error("invalid scene value");
    }
    // Atlas offsets are float4 indices relative to the end of the geometry.
    // RGBA8 words are arbitrary bits, including NaNs if read as floats.
    void materials(const Data& input, size_t start) {
        atlas=materialCount=attributes=texels=0;
        if(start==input.size()) return;
        atlas=start;
        const auto& header=input[start];
        materialCount=integer(header[0],0,16384);
        const int samplers=integer(header[1],0,16384), env=integer(header[2],0,samplers);
        integer(header[3],0,1);
        const size_t table=start+1+6*materialCount;
        attributes=table+3*samplers-start;
        texels=input.size()-start;
        numeric(input,start,start+attributes);
        for(size_t m=start+1;m<table;m+=6){
            for(int slot:{0,1,2,3,4,5,20,21,22}){
                int id=integer(input[m+slot/4][slot%4],0,samplers);
                if(id && id==env) throw std::runtime_error("unexpected HDR slot");
            }
        }
        for(int id=1;id<=samplers;id++){
            size_t at=table+(id-1)*3;
            auto desc=input[at];
            size_t offset=integer(desc[0],int(attributes),int(input.size()-start));
            texels=std::min(texels,offset);
            int w=integer(desc[1],1,2048), h=integer(desc[2],1,2048);
            int levels=integer(desc[3],id==env?0:1,id==env?0:8);
            integer(input[at+1][3],0,63);
            integer(input[at+2][3],0,2);
            size_t end=start+offset;
            if(id==env){
                // One conditional CDF per row in the HDR alpha component,
                // followed by h entries for the marginal distribution.
                numeric(input,end,end+w*h+h);
            } else {
                for(int l=0;l<levels;l++)
                    end+=(std::max(1,w>>l)*std::max(1,h>>l)+3)/4;
                if(end>input.size()) throw std::runtime_error("texture range");
            }
        }
        numeric(input,start+attributes,start+texels);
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
    // Hardware packets contain a table of instances, one descriptor for
    // each distinct mesh, then indexed object-space meshes. Deforming meshes
    // come first so an update is a contiguous prefix of a full upload.
    void indexed(Data& input) {
        full=integer(input[7][3],2,3)==2;
        transform=true;
        size_t base=8+3*integer(input[1][1],0,lightLimit());
        size_t count=integer(input[7][0],1,4096);
        size_t draws=integer(input[7][1],1,65536);
        size_t deform=integer(input[7][2],0,int(count));
        size_t table=base+draws*instanceStride;
        size_t pos=table+count;
        if(input.size()<pos) throw std::runtime_error("missing instance table");
        if(!full && (meshes.size()!=count || base!=instanceBase || instances!=draws || deform!=moving))
            throw std::runtime_error("stale instance layout");
        instanceBase=base;
        instances=draws;
        moving=deform;
        meshes.resize(count);
        size_t total=0;
        for(size_t i=0;i<count;i++){
            auto& entry=input[table+i];
            const size_t vertices=integer(entry[0],1,4000000), faces=integer(entry[1],1,4000000);
            const size_t indices=pos+vertices*2;
            const size_t end=indices+(faces*3+3)/4;
            if((total+=faces)>4000000 || end>(full?input.size():gpu.size()))
                throw std::runtime_error("mesh limit");
            auto& mesh=meshes[i];
            if(!full && (vertices!=mesh.vertices || faces!=mesh.faces))
                throw std::runtime_error("changed mesh layout");
            if(full || i<deform){
                if(end>input.size()) throw std::runtime_error("truncated mesh");
                const auto* bytes=reinterpret_cast<const char*>(input.data()+indices);
                if(!full && std::memcmp(bytes,gpu.data()+indices,faces*3*4))
                    throw std::runtime_error("refit topology changed");
                for(size_t j=0;j<faces*3;j++){
                    uint32_t index;
                    std::memcpy(&index,bytes+j*4,4);
                    if(index>=vertices) throw std::runtime_error("vertex index");
                }
            }
            mesh={vertices,faces,pos,indices};
            entry={float(pos),float(indices),float(vertices),float(faces)};
            pos=end;
        }
        const size_t expected=full || deform==count?pos:meshes[deform].start;
        if(total!=input[1][0] || (full?expected>input.size():expected!=input.size()))
            throw std::runtime_error("indexed packet length");
        numeric(input,8,expected);
        if(full) materials(input,pos);
        for(size_t i=0;i<draws;i++){
            auto& meta=input[base+i*instanceStride+8];
            const int mesh=integer(meta[0],0,int(count)-1);
            meta[0]=float(table+mesh);
            integer(meta[2],0,int(materialCount));
            if(meta[3]!=0 && integer(meta[3],int(attributes),int(texels))+meshes[mesh].vertices>texels)
                throw std::runtime_error("secondary UV range");
            if(!full && meta[0]!=instance(i)[8][0]) throw std::runtime_error("refit instance changed");
        }
        input[7]={float(base),float(count),float(draws),float(atlas)};
        uploadBytes=input.size()*sizeof(Vec);
        if(full) {
            gpu.swap(input);
            // Reserve on the full upload so starting playback never
            // reallocates and loses resident GPU data on a refit.
            const size_t prefix=deform==count?pos:meshes[deform].start;
            motionSlots=prefix*sizeof(Vec)<=16*1024*1024 ? prefix : 8;
        } else {
            remember(input,expected);
            std::copy(input.begin(),input.end(),gpu.begin());
        }
    }
    int lightLimit() const {
#ifdef _WIN32
        if (lightTree) return 1024;
        if (restir) return 128;
#endif
        return 24;
    }
    bool receive(bool hardware=false) {
        uint32_t bytes;
        if (!std::fread(&bytes, sizeof(bytes), 1, stdin)) return false;
        if (bytes < 128 || bytes > (hardware?160:16)*1024*1024 || bytes % sizeof(Vec)) throw std::runtime_error("scene size");
        Data input(bytes/16);
        if (std::fread(input.data(), 1, bytes, stdin) != bytes) return false;
        numeric(input,0,hardware?8:input.size());
        integer(input[6][3],0,5);
#ifdef _WIN32
        // Private wire modes 3 through 6 use the same scene layout as a camera still.
        // Normalize before scene caching so switching budgets can reuse geometry.
        indirect = input[0][0]==6;
        lightTree = indirect || input[0][0]==5;
        restir = lightTree || input[0][0]==4;
        adaptive = restir || input[0][0]==3;
        if (adaptive) input[0][0]=1;
#endif
        int mode = integer(input[0][0],0,hardware?2:1);
        int w = integer(input[0][1],1,1280), h = integer(input[0][2],1,1280);
        int spp = integer(input[0][3],1,mode ? 4 : 64);
        if ((!mode && (w!=48 || h!=64)) || (mode==2 && spp!=1) || w*h*spp > 2000000)
            throw std::runtime_error("work limit");
        previous.clear();
        pixels = size_t(w)*h;
        full=transform=false;
        dynamicOffset = 0;
        // Reuse geometry for a new sample, camera, or light animation.
        if (input.size()==8 || input[1][0]==0) {
            numeric(input,8,input.size());
            if (gpu.empty()) throw std::runtime_error("missing scene");
            auto state = gpu[7];
            auto counts = gpu[1];
            if (counts[1]>lightLimit()) throw std::runtime_error("light budget");
            if (input.size()!=8 && (input[1][1]!=counts[1] || input.size()!=size_t(state[0])))
                throw std::runtime_error("light layout");
            remember(input,8);
            std::copy(input.begin(),input.end(),gpu.begin());
            gpu[1][0]=counts[0]; gpu[1][1]=counts[1]; gpu[7]=state;
            uploadBytes=bytes;
            return true;
        }
        if(hardware){ indexed(input); return true; }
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
        if(gpu[0][0]==2) {
            auto target=static_cast<Vec*>(destination);
            target[7][1]=previous.empty()?0.f:float(gpu.size());
            target[7][2]=float(previous.size());
            if(!previous.empty()) std::memcpy(target+gpu.size(),previous.data(),previous.size()*sizeof(Vec));
        }
        if(dynamicOffset)
            std::memcpy(static_cast<char*>(destination)+dynamicOffset,source+dynamicOffset,
                        gpu.size()*sizeof(Vec)-dynamicOffset);
    }
    void send(const void* result) const {
        if (std::fwrite(result,16,pixels,stdout)!=pixels || std::fflush(stdout))
            throw std::runtime_error("pipe closed");
    }
};

