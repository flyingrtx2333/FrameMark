// Linear HDR revision 2. Keep the arithmetic order in linear.py, including
// the two float32 rounding points in every separable double-precision box.
#pragma OPENCL EXTENSION cl_khr_fp64 : enable
#pragma OPENCL FP_CONTRACT OFF

// Guided reviews carry one denoised RGB estimate instead of four lobes.
#ifdef GUIDED
#define LOBES 1
#else
#define LOBES 4
#endif
#define STRIDE (11+3*LOBES)

inline float peak(float3 x) { return max(x.x, max(x.y, x.z)); }
inline float sat(float x) { return clamp(x, 0.f, 1.f); }
inline float square(float x) { return x*x; }
inline float3 light(__global const float *p, int lobe) {
    return lobe < LOBES ? vload3(lobe, p+11) : (float3)(0.f);
}

kernel void moments(__global const float *rays, __global float8 *out, int count) {
    int i = get_global_id(0);
    if (i >= count) return;
    __global const float *p = rays + STRIDE*i;
    float3 rgb = light(p,0) + light(p,1) + light(p,2) + light(p,3);
    float4 a = (float4)(rgb, (rgb.x+rgb.y+rgb.z)/3.f);
    out[i] = (float8)(a, a*a);
}

// One scan per row or column per component. The extra first edge pixel
// matches np.pad(r+1, r). A sliding float sum drifts across HDR highlights.
kernel void box(__global const float *src, __global float *dst,
                int lines, int length, int channels, int vertical, int radius) {
    int id = get_global_id(0);
    if (id >= lines*channels) return;
    int start = vertical ? id : (id/channels)*channels*length + id%channels;
    int stride = vertical ? lines*channels : channels;
    int n = 2*radius+1;
    double prefix[7], sum = src[start];
    prefix[0] = sum;
    int k = 1;
    for (int j = -radius; j < length+radius; ++j) {
        sum += src[start + stride*clamp(j, 0, length-1)];
        if (j >= radius)
            dst[start + stride*(j-radius)] = (float)((sum-prefix[k])/n);
        prefix[k] = sum;
        if (++k == n) k = 0;
    }
}

kernel void confidence(__global const float *rays, __global const float *image,
                       __global float8 *stats, int count) {
    int i = get_global_id(0);
    if (i >= count) return;
    __global const float *p = rays + STRIDE*i;
    float3 total = light(p,0) + light(p,1) + light(p,2) + light(p,3);
    float lum = fabs((total.x + total.y + total.z)/3.f);
    float8 s = stats[i];
    float4 var = max((float4)(0), s.hi - s.lo*s.lo);
    float3 rgb = vload3(i, image);
    float strength = peak(rgb), chroma = strength + peak(-rgb);
#ifdef GUIDED
    float scale = .004f + .35f*lum + min(.66f*sqrt(var.w), .13f*lum+.006f);
    float gate = sat((1.35f-strength)*3.f)*sat((.32f-chroma)*10.f);
    stats[i] = (float8)(scale, 0.f, gate, 0.f, 0.f, 0.f, 0.f, 0.f);
#else
    float scale = .025f + .33f*lum + min(.65f*sqrt(var.w), .14f*lum+.025f);
    float trans = sat(peak(fabs(light(p,2)))*120.f);
    float reflective = max(trans, sat((strength-.112f)*14.f));
    float gate = sat((1.35f-strength)*3.f)*sat((.32f-chroma)*10.f)*reflective;
    float shade = (1.f-reflective)*sat((.14f-strength)*36.f);
    stats[i] = (float8)(scale, trans, gate, shade, peak(var.xyz), 0.f, 0.f, 0.f);
#endif
}

typedef struct {
    float delta[3*LOBES];
    float albedo, magnitude, surface, accepted;
} Match;

kernel void reproject(__global const float *rays, __global const float *other,
                      __global const float8 *stats, __global Match *history, __global float *change,
                      int width, int top, int otherTop, int otherEnd, int side, int count) {
    int i = get_global_id(0);
    if (i >= count) return;
    __global const float *p = rays + STRIDE*i;
    float2 flow = vload2(side, p+4);
    float u = i%width + flow.x*(1-2*side), v = (top+i/width) - flow.y*(1-2*side);
    Match m = {0};
    float3 sum = 0.f;
    if (p[0]>0 && p[0]<1e8f && u>=0 && u<width-1 && v>=otherTop && v<otherEnd-1) {
        int nearest = ((int)(v+.5f)-otherTop)*width + (int)(u+.5f);
        __global const float *q = other + STRIDE*nearest;
        float2 drift = flow - vload2(1-side, q+4);
        float3 normals = vload3(0,p+1)*vload3(0,q+1);
        m.albedo = peak(fabs(vload3(0,q+8)-vload3(0,p+8)));
        float8 s = stats[i];
        float tolerance = LOBES == 1 ? .32f : .16f+.65f*s.s1;
        if (fabs(q[0]-p[0]) < .025f*p[0]+.0002f && normals.x+normals.y+normals.z > .94f
                && drift.x*drift.x+drift.y*drift.y < 1.4f && m.albedo < tolerance) {
            int x = (int)u, y = (int)v;
            float fx = u-x, fy = v-y;
            __global const float *a = other + STRIDE*((y-otherTop)*width+x);
            __global const float *b = a + STRIDE*width;
            for (int l=0; l<LOBES; ++l) {
                float3 moved = light(a,l)*((1.f-fx)*(1.f-fy)) + light(a+STRIDE,l)*(fx*(1.f-fy))
                             + light(b,l)*((1.f-fx)*fy) + light(b+STRIDE,l)*(fx*fy);
                float3 d = moved-light(p,l);
                vstore3(d,l,m.delta);
                sum += d;
            }
            m.surface = 1.f;
            m.magnitude = peak(fabs(sum));
            m.accepted = m.magnitude < s.s0*3.6f;
        }
    }
    vstore3(sum*m.accepted, i, change);
    history[i] = m;
}

kernel void resolve(__global const float *rays, __global float *image, __global const float8 *stats,
                    __global const Match *previous, __global const Match *following,
                    __global const float *mean0, __global const float *mean1,
                    volatile __global uint *hits, int sides, int start, int stop) {
    int i = start+get_global_id(0);
    if (i >= stop) return;
    __global const float *p = rays + STRIDE*i;
    float8 s = stats[i];
    float scale = s.s0, trans = s.s1;
    float3 delta[LOBES] = {0}, shadow = 0.f;
    float4 weights = 1.f;
    const float4 gain = (float4)(1.18f,1.15f,1.f,.52f);
    float worst = 0.f;
    int smooth = sides == 3 && s.s3>0;
    for (int side=0; side<2; ++side) {
        if (!(sides & (1<<side))) continue;
        Match m = side ? following[i] : previous[i];
        smooth &= m.surface>0;
        worst = max(worst, m.magnitude);
        float3 change = 0.f;
        float mean = peak(fabs(vload3(i,side ? mean1 : mean0)));
        float trust = m.accepted/(1.f+square(mean/scale*1.2f));
        trust *= s.s2/(1.f+(LOBES == 1 ? 1.6f*m.albedo : 2.f*m.albedo*trans));
        if (m.accepted) atomic_inc(hits+side*256+(i&255));
        for (int l=0; l<LOBES; ++l) {
            float3 d = vload3(l,m.delta);
            change += d;
            float err = peak(fabs(d))/(scale+.2f*peak(fabs(light(p,l))));
            float weight = trust*gain[l]/(1.f+.09f*square(err));
            delta[l] += weight*d;
            weights[l] += weight;
        }
        shadow += change;
    }
    float3 update = 0.f;
    for (int l=0; l<LOBES; ++l) update += delta[l]/weights[l];
    float stability = .24f*s.s3*smooth/(1.f+s.s4/2.56e-6f+square(worst/.004f));
    update = update*(.72f-.19f*trans) + shadow*stability;
    vstore3(vload3(i,image)+update, i, image);
}
