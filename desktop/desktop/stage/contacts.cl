// Binary heap of triangle bounds. A leaf owns four triangles in Morton order.
// The same topology serves all poses. Swept bounds include both endpoints.
typedef struct { float4 lo, hi; } Box;
__kernel void refit(__global Box *boxes, __global const int4 *faces, uint count,
                    __global const float4 *pos, __global const float4 *old, uint base, uint level) {
    uint id=get_global_id(0);
    if (id>=level) return;
    uint i=level+id;
    Box q;
    if (level==base) {
        q.lo=(float4)(INFINITY);
        q.hi=(float4)(-INFINITY);
        for (uint k=4*id; k<min(count,4*id+4); ++k) {
            int4 f=faces[k];
            for (int j=0;j<3;++j) {
                float4 a=pos[f[j]], b=old[f[j]];
                q.lo=fmin(q.lo,fmin(a,b));
                q.hi=fmax(q.hi,fmax(a,b));
            }
        }
    } else {
        q.lo=fmin(boxes[i*2].lo,boxes[i*2+1].lo);
        q.hi=fmax(boxes[i*2].hi,boxes[i*2+1].hi);
    }
    boxes[i]=q;
}

inline uint sibling(uint i) {
    while (i&1u) i>>=1;
    return i ? i+1 : 0;
}

inline float3 blend3(__global const float4 *p,int4 f,float3 w) {
    return p[f.x].xyz*w.x + p[f.y].xyz*w.y + p[f.z].xyz*w.z;
}
inline float length2(float3 d) {return dot(d,d);}
inline float3 unit(float3 v) {return v*rsqrt(fmax(1.e-24f,length2(v)));}

// Barycentric weights of the closest point, including edges and vertices.
inline float3 closest(float3 p,float3 a,float3 b,float3 c) {
    float3 ab=b-a,ac=c-a,ap=p-a,bp=p-b,cp=p-c;
    float u=dot(ap,ab),v=dot(ap,ac);
    if(u<=0 && v<=0) return (float3)(1,0,0);
    float x=dot(bp,ab),y=dot(bp,ac);
    if(x>=0 && y<=x) return (float3)(0,1,0);
    float vc=u*y-x*v;
    if(vc<=0 && u>=0 && x<=0) {float t=u/fmax(1.e-25f,u-x);return (float3)(1-t,t,0);}
    float s=dot(cp,ab),t=dot(cp,ac);
    if(t>=0 && s<=t) return (float3)(0,0,1);
    float vb=s*v-u*t;
    if(vb<=0 && v>=0 && t<=0) {float r=v/fmax(1.e-25f,v-t);return (float3)(1-r,0,r);}
    float va=x*t-s*y;
    if(va<=0 && y>=x && s>=t) {
        float r=(y-x)/fmax(1.e-25f,y-x+s-t);
        return (float3)(0,1-r,r);
    }
    return (float3)(va,vb,vc)/fmax(1.e-30f,va+vb+vc);
}

__kernel void body(__global const Box *boxes, __global const int4 *faces, uint count, uint base,
                   __global const float4 *pos, __global const float4 *normals,
                   __global float4 *points, uint n, float gap, float reach) {
    uint id=get_global_id(0);
    if(id>=n) return;
    float3 p=points[id].xyz, move=(float3)(0);
    float best=2.25f*reach*reach;
    for(uint i=1;i;) {
        Box box=boxes[i];
        float3 d=fmax(fmax(box.lo.xyz-p,p-box.hi.xyz),0.f);
        if(length2(d)<best) {
            if(i<base){i*=2;continue;}
            for(uint j=(i-base)*4;j<min(count,(i-base)*4+4);++j) {
                int4 f=faces[j];
                float3 w=closest(p,pos[f.x].xyz,pos[f.y].xyz,pos[f.z].xyz);
                float3 offset=p-blend3(pos,f,w);
                float dd=length2(offset);
                if(dd<best) {
                    best=dd;
                    float3 normal=unit(blend3(normals,f,w));
                    float dist=clamp(gap-dot(offset,normal),0.f,reach);
                    move=normal*dist*(1.f-smoothstep(reach,1.5f*reach,sqrt(dd)));
                }
            }
        }
        i=sibling(i);
    }
    points[id]=(float4)(p+move,length(move));
}

inline int adjacent(int id,int4 f,__global const int *row,__global const int *links){
    if(any(f.xyz==id)) return 1;
    for(int k=row[id];k<row[id+1];k++) if(any(f.xyz==links[k])) return 1;
    return 0;
}

// A turning face sweeps a cubic signed volume. The secant estimate from
// endpoint distances alone can miss a crossing by several millimetres.
inline float impact(float t, float3 p, float3 dp, float3 u, float3 du, float3 v, float3 dv) {
    for(int k=0;k<3;++k) {
        float3 a=p+t*dp, b=u+t*du, c=v+t*dv, n=cross(b,c);
        float speed=dot(dp,n)+dot(a,cross(du,c)+cross(b,dv));
        if(fabs(speed)<1.e-16f) break;
        t=clamp(t-dot(a,n)/speed,0.f,1.f);
    }
    return t;
}

// One Jacobi projection per mobile vertex. Keep the previous side of the
// sheet even when the proposed point has already traversed the other side.
__kernel void fabric(__global const Box *boxes, __global const int4 *faces, uint count, uint base,
                     __global const float4 *pos, __global const float4 *old,
                     __global const float4 *rest, __global const int *row, __global const int *links,
                     __global float4 *result, uint n, float gap, float friction) {
    uint id=get_global_id(0);
    if(id>=n) return;
    result[id]=(float4)(0);
    if(pos[id].w<=0) return;
    float3 p=pos[id].xyz, prev=old[id].xyz;
    float3 low=fmin(p,prev)-gap, high=fmax(p,prev)+gap;
    float best=0;
    for(uint i=1;i;) {
        Box box=boxes[i];
        if(all(box.lo.xyz<=high) && all(box.hi.xyz>=low)) {
            if(i<base){i*=2;continue;}
            for(uint j=(i-base)*4;j<min(count,(i-base)*4+4);++j) {
                int4 f=faces[j];
                float3 a=pos[f.x].xyz,b=pos[f.y].xyz,c=pos[f.z].xyz;
                float3 a0=old[f.x].xyz,b0=old[f.y].xyz,c0=old[f.z].xyz;
                if(any(fmin(fmin(a,b),fmin(c,fmin(a0,fmin(b0,c0))))>high) ||
                   any(fmax(fmax(a,b),fmax(c,fmax(a0,fmax(b0,c0))))<low)) continue;
                if(adjacent(id,f,row,links)) continue;
                float3 n0=unit(cross(b0-a0,c0-a0)), normal=unit(cross(b-a,c-a));
                float prior=dot(prev-a0,n0), current=dot(p-a,normal);
                int crossing=prior*current<0.f;
                if(!crossing && fabs(current)>gap) continue;
                float t=crossing ? prior/(prior-current) : 1.f;
                if(crossing) t=impact(t, prev-a0,(p-a)-(prev-a0), b0-a0,(b-a)-(b0-a0), c0-a0,(c-a)-(c0-a0));
                float3 q=mix(prev,p,t), x=mix(a0,a,t),y=mix(b0,b,t),z=mix(c0,c,t);
                float3 w=closest(q,x,y,z);
                float3 diff=q-(x*w.x+y*w.y+z*w.z);
                if(length2(diff)>(crossing ? 1.e-12f : gap*gap)) continue;
                float clearance=fmin(gap,.95f*length(rest[id].xyz-blend3(rest,f,w)));
                if(clearance<1.e-6f) continue;
                float3 d=p-blend3(pos,f,w);
                // For close but non-crossing edges use the separation vector.
                float3 axis=crossing ? (prior<0.f ? -normal : normal) : unit(d);
                float depth=clearance-dot(d,axis);
                if(depth<=best || length2(axis)<.9f) continue;
                best=depth;
                float3 rel=d-(prev-blend3(old,f,w));
                float3 slide=rel-axis*dot(rel,axis);
                float fmaxmove=friction*depth;
                float freedom=pos[id].w;
                float other=dot(w*w,(float3)(pos[f.x].w,pos[f.y].w,pos[f.z].w));
                float share=freedom/fmax(freedom+other,1.e-8f);
                // A point/triangle hit updates only the querying point. Recover
                // some of the missing reaction, fading to zero at pinned seams.
                // Keep the original swept correction on large crossings.
                if(!crossing) share+=.45f*share*(1.f-share);
                float3 correction=axis*depth-slide*fmin(1.f,fmaxmove/fmax(length(slide),1.e-8f));
                result[id]=(float4)(correction*share,f.w==(int)rest[id].w ? -depth : depth);
            }
        }
        i=sibling(i);
    }
}

// Probe the solved cloth with whole lock sections instead of denting a
// single hair card. The previous separation disambiguates two-sided sleeves.
__kernel void clumps(__global const Box *boxes, __global const int4 *faces, uint count, uint base,
                     __global const float4 *pos, __global const float4 *old,
                     __global float4 *points, __global const float4 *previous, uint n) {
    uint id=get_global_id(0);
    if(id>=n) return;
    float3 p=points[id].xyz, move=(float3)(0);
    float radius=points[id].w, best=radius*radius;
    for(uint i=1;i;) {
        Box box=boxes[i];
        float3 d=fmax(fmax(box.lo.xyz-p,p-box.hi.xyz),0.f);
        if(length2(d)<best) {
            if(i<base){i*=2;continue;}
            for(uint j=(i-base)*4;j<min(count,(i-base)*4+4);++j) {
                int4 f=faces[j];
                float3 w=closest(p,pos[f.x].xyz,pos[f.y].xyz,pos[f.z].xyz);
                float3 offset=p-blend3(pos,f,w);
                float dd=length2(offset);
                if(dd<best) {
                    best=dd;
                    float3 prior=previous[id].xyz-blend3(old,f,w);
                    float3 axis=unit(offset);
                    if(dot(prior,offset)<0.f) axis=unit(prior);
                    move=axis*fmin(radius,radius-dot(offset,axis));
                }
            }
        }
        i=sibling(i);
    }
    points[id]=(float4)(move,0);
}

// Test actual shell points against the final garment. Capsule centres can
// clear a sleeve even though the outer edge of a wide curl crosses it.
__kernel void sweep(__global const Box *boxes, __global const int4 *faces, uint count, uint base,
                    __global const float4 *pos, __global float4 *start, __global const float4 *change, uint n) {
    uint id=get_global_id(0);
    if(id>=n) return;
    float3 a=start[id].xyz, d=change[id].xyz;
    float3 lo=fmin(a,a+d), hi=fmax(a,a+d);
    float fraction=1.f;
    for(uint i=1;i;) {
        Box box=boxes[i];
        if(all(box.lo.xyz<=hi) && all(box.hi.xyz>=lo)) {
            if(i<base){i*=2;continue;}
            for(uint j=(i-base)*4;j<min(count,(i-base)*4+4);++j) {
                int4 f=faces[j];
                float3 x=pos[f.x].xyz, u=pos[f.y].xyz-x, v=pos[f.z].xyz-x;
                float3 h=cross(d,v), s=a-x;
                float det=dot(u,h);
                if(fabs(det)<1.e-14f) continue;
                float w=dot(s,h)/det;
                if(w<0.f || w>1.f) continue;
                float3 q=cross(s,u);
                float y=dot(d,q)/det;
                if(y<0.f || y+w>1.f) continue;
                float travel=dot(v,q)/det;
                if(travel>=0.f) fraction=fmin(travel,fraction);
            }
        }
        i=sibling(i);
    }
    start[id].w=fraction;
}

// Parameters on finite line segments. Reproject after clamping the far
// endpoint, including for nearly parallel strands and zero-length tips.
inline float2 segmentUV(float3 a,float3 b,float3 c,float3 d) {
    float3 x=b-a,y=d-c,z=a-c;
    float xx=fmax(length2(x),1.e-18f),yy=fmax(length2(y),1.e-18f);
    float xy=dot(x,y),xz=dot(x,z),yz=dot(y,z);
    float det=xx*yy-xy*xy;
    float u=det>1.e-6f*xx*yy ? clamp((xy*yz-yy*xz)/det,0.f,1.f) : 0.f;
    float v=clamp((xy*u+yz)/yy,0.f,1.f);
    return (float2)(clamp((xy*v-xz)/xx,0.f,1.f),v);
}

// pos.w holds inverse mass, prev.w the local tube radius. Segments share
// the refit kernel by using a repeated third vertex. No floating atomics.
__kernel void edgePairs(__global const Box *boxes,__global const int4 *edges,uint count,uint base,
                        __global const float4 *pos,__global const float4 *prev,__global const float4 *rest,
                        __global float4 *result,float radius,uint hair) {
    uint id=get_global_id(0);
    if(id>=count) return;
    int4 e=edges[id];
    float3 a=pos[e.x].xyz,b=pos[e.y].xyz;
    float3 lo=fmin(a,b)-2.f*radius,hi=fmax(a,b)+2.f*radius;
    float best=0.f;
    float3 ma=(float3)(0),mb=(float3)(0);
    if(pos[e.x].w+pos[e.y].w>0.f) for(uint i=1;i;) {
        Box box=boxes[i];
        if(all(box.lo.xyz<=hi) && all(box.hi.xyz>=lo)) {
            if(i<base){i*=2;continue;}
            for(uint j=(i-base)*4;j<min(count,(i-base)*4+4);++j) {
                int4 f=edges[j];
                if(hair ? (e.x/7==f.x/7) : (any(e.xy==f.x)||any(e.xy==f.y))) continue;
                float3 c=pos[f.x].xyz,d=pos[f.y].xyz;
                if(any(fmin(c,d)>hi)||any(fmax(c,d)<lo)) continue;
                float2 uv=segmentUV(a,b,c,d);
                float u=uv.x,v=uv.y;
                // Vertex/triangle projection already covers fabric endpoints.
                if(!hair && (any(uv<.015f)||any(uv>.985f))) continue;
                float3 r=mix(a,b,u)-mix(c,d,v);
                float gap=mix(prev[e.x].w,prev[e.y].w,u)+mix(prev[f.x].w,prev[f.y].w,v);
                if(length2(r)>=gap*gap) continue;
                if(!hair) {
                    float3 r0=mix(rest[e.x].xyz,rest[e.y].xyz,u)-mix(rest[f.x].xyz,rest[f.y].xyz,v);
                    gap=fmin(gap,.92f*length(r0));
                }
                float3 last=mix(prev[e.x].xyz,prev[e.y].xyz,u)-mix(prev[f.x].xyz,prev[f.y].xyz,v);
                float3 axis=unit(r);
                if(length2(r)<1.e-16f) {
                    axis=unit(cross(b-a,d-c));
                    if(length2(axis)<.5f) axis=unit(last);
                    if(length2(axis)<.5f) {
                        float3 t=unit(b-a);
                        axis=unit(cross(t,fabs(t.x)<.8f ? (float3)(1,0,0):(float3)(0,1,0)));
                        if(e.w<f.w) axis=-axis;
                    }
                    if(dot(axis,last)<0) axis=-axis;
                }
                float depth=gap-dot(r,axis);
                if(depth<=best || depth<1.e-7f) continue;
                float4 w=(float4)(1.f-u,u,1.f-v,v);
                float4 inv=(float4)(pos[e.x].w,pos[e.y].w,pos[f.x].w,pos[f.y].w);
                float mass=dot(w*w,inv);
                if(mass<1.e-5f) continue;
                float2 scale=fmin((float2)(1.25f),w.xy*inv.xy/mass);
                best=depth;
                ma=axis*(depth*scale.x);
                mb=axis*(depth*scale.y);
            }
        }
        i=sibling(i);
    }
    result[2*e.w]=(float4)(ma,best);
    result[2*e.w+1]=(float4)(mb,best);
}

// Double precision matches the host integrator for short seams. Each
// vertex gathers both ends of its edges in a stable order, without atomics.
#pragma OPENCL EXTENSION cl_khr_fp64 : enable
__kernel void elasticity(__global const double *src,__global double *dst,__global const double *goal,
                         __global const int *rows,__global const int2 *links,__global const double *strength,
                         __global const double4 *settings,uint n,uint mode) {
    uint i=get_global_id(0);
    if(i>=n) return;
    double3 p=vload3(i,src),g=vload3(i,goal),delta=(double3)(0.);
    double4 k=settings[i]; // relaxation, mobility, travel, smoothing
    if(k.y==0.) { vstore3(g,i,dst); return; }
    int active=0;
    for(int j=rows[i];j<rows[i+1];++j) {
        int2 link=links[j];
        if(mode!=0 && !link.y) continue;
        double3 q=vload3(link.x,src),r=vload3(link.x,goal);
        if(mode==1) {
            delta+=q-r;
        } else {
            double3 edge=q-p;
            double rest=length(r-g),len=length(edge);
            if(mode==2 && fabs(len-rest)<=fmax(.035*rest,.00004)) continue;
            delta+=edge*((1.-rest/fmax(1.e-9,len))*strength[j]);
        }
        ++active;
    }
    if(mode==0) p+=k.x*delta;
    if(mode==1) {
        double3 d=mix(p-g,delta/(double)max(1,active),k.w);
        p=g+d*(k.z/sqrt(dot(d,d)+fmax(1.e-18,k.z*k.z)));
    }
    if(mode==2) {
        double3 d=p-g+(k.y/(double)max(1,active))*delta;
        p=g+d*fmin(1.,k.z/fmax(1.e-9,length(d)));
    }
    vstore3(p,i,dst);
}
