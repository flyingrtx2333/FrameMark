"""Measure motion-compensated residuals in the 48-frame FrameMark red-light scene.

Run with Blender's Python and -- shot.json samples metrics.json. The sample
folder holds matched spatial, temporal and reference PNG sequences, numbered
from 1. RGB codes refer to the AgX previews before H.264 compression.
"""
from pathlib import Path
import hashlib
import json
import math
import sys
import numpy as np
import OpenImageIO as oiio


def read(path):
    image=oiio.ImageInput.open(str(path))
    if not image: raise ValueError(path)
    try:
        a=image.read_image(0,0,0,3,oiio.UINT8)
        assert a.shape==(height,width,3)
        return a.astype(np.float32)
    finally:
        image.close()


def pose(cam):
    x,y,z,w=cam['q']
    rot=np.array([[1-2*(y*y+z*z),2*(x*y-w*z),2*(x*z+w*y)],
                  [2*(x*y+w*z),1-2*(x*x+z*z),2*(y*z-w*x)],
                  [2*(x*z-w*y),2*(y*z+w*x),1-2*(x*x+y*y)]])
    return np.array(cam['p']),rot,width*cam['lens']/nodes['cam']['sensor']


def project(points,cam):
    eye,rot,focus=cam
    p=(points-eye)@rot
    u=width/2-.5-focus*p[...,0]/p[...,2]
    v=height/2-.5+focus*p[...,1]/p[...,2]
    return u,v


def warp(previous,u,v):
    x=u.astype(np.int32)
    y=v.astype(np.int32)
    a=(u-x)[:,None]
    b=(v-y)[:,None]
    return ((1-a)*previous[y,x]+a*previous[y,x+1])*(1-b)+((1-a)*previous[y+1,x]+a*previous[y+1,x+1])*b


def region(name,cam,prev,ref,prev_ref):
    eye,rot,focus=cam
    if name=='dark':
        # Upper background, not the floor or spheres. Reject bright strips
        # at both shutter times by testing against the independent render.
        rows,cols=np.mgrid[50:218,20:width-20]
        ok=((cols<350)|(cols>=930))
        y,x=rows[ok],cols[ok]
    else:
        n=nodes[name]
        center=np.asarray(n['p'])
        r=n['s'][0]/2
        u,v=project(center,cam)
        margin=math.ceil(focus*r/(np.linalg.norm(center-eye)-r)*1.15)
        rows,cols=np.mgrid[int(v)-margin:int(v)+margin+1,int(u)-margin:int(u)+margin+1]
        ok=(cols>=0)&(cols<width)&(rows>=0)&(rows<height)
        y,x=rows[ok],cols[ok]
    dirs=np.stack(((x+.5-width/2)/focus,(height/2-y-.5)/focus,-np.ones_like(x)),axis=1)@rot.T
    dirs/=np.linalg.norm(dirs,axis=1)[:,None]
    if name=='dark':
        t=(-2.98-eye[2])/dirs[:,2]
        points=eye+t[:,None]*dirs
    else:
        # Intersect camera rays with the exact smooth sphere, keep the band
        # between 90 and 99 percent of its tangent radius. Exclude silhouette
        # pixels where coverage/occlusion can dominate temporal error.
        axis=center-eye
        t=dirs@axis
        r2=(axis@axis-t*t)/r**2
        ok=(r2>=.90**2)&(r2<=.99**2)
        y,x=y[ok],x[ok]
        points=eye+(t[ok]-r*np.sqrt(1-r2[ok]))[:,None]*dirs[ok]
        visible=np.sum((points-center)*(prev[0]-points),axis=1)>0
        y,x,points=y[visible],x[visible],points[visible]
    u,v=project(points,prev)
    ok=(u>=0)&(u<width-1)&(v>=0)&(v<height-1)
    y,x,u,v=y[ok],x[ok],u[ok],v[ok]
    if name=='dark':
        rgb=ref[y,x]
        old=warp(prev_ref,u,v)
        luma=[.2126,.7152,.0722]
        ok=(rgb@luma>=6)&(rgb@luma<=48)&(old@luma>=6)&(old@luma<=48)&(rgb.max(1)<80)&(old.max(1)<80)
        y,x,u,v=y[ok],x[ok],u[ok],v[ok]
    if len(y)<2000: raise ValueError((name,len(y)))
    return y,x,u,v


def norm(a):
    return float(np.sqrt(np.mean(a*a,dtype=np.float64)))


def hotspot(cam,lamp,images,prev):
    eye=cam[0]
    center=np.array(nodes['glass']['p'])
    radius=nodes['glass']['s'][0]/2
    normalize=lambda v:v/np.linalg.norm(v)
    point=center.copy()
    for i in range(18):
        n=normalize(normalize(eye-point)+normalize(lamp-point))
        point=center+radius*n
    u,v=project(point,cam)
    y,x=np.mgrid[int(v)-24:int(v)+25,int(u)-24:int(u)+25]
    region=(x-u)**2+(y-v)**2<22**2
    y,x=y[region],x[region]
    result={'projected':[round(u,2),round(v,2)]}
    for k,img in images.items():
        r,g,b=img[y,x].T
        selected=(r>175)&(r-np.maximum(g,b)>55)
        if k=='reference':
            active=(y[selected],x[selected])
        if np.count_nonzero(selected)>=6:
            result[k]=[float(np.mean(x[selected])),float(np.mean(y[selected]))]
    if prev is not None:
        yy,xx=prev
        r,g,b=images['reference'][yy,xx].T
        # Last-frame highlight pixels where the reference red spot has departed.
        clear=(r-np.maximum(g,b)<30)&(r<150)
        if clear.any():
            yy,xx=yy[clear],xx[clear]
            delta=images['temporal'][yy,xx,0]-images['spatial'][yy,xx,0]
            result['vacated_pixels']=int(len(delta))
            result['added_red_max']=float(np.max(delta.clip(0)))
            result['added_red_mean']=float(np.mean(delta.clip(0)))
    return result,active




def measure(limit):
    hot=None
    previous={}
    variants=['spatial','temporal']
    rows=[]
    for i in range(limit):
        filename='frame-%06d.png'%(i+1)
        paths={k:samples/k/filename for k in [*variants,'reference']}
        if not all(p.is_file() for p in paths.values()): raise ValueError(filename)
        images={k:read(p) for k,p in paths.items()}
        ref=images['reference']
        errors={k:images[k]-ref for k in variants}
        cam=pose(spec['motion']['cam'][i])
        row={'frame':i+1,'regions':{},'sha256':{k:hashlib.sha256(p.read_bytes()).hexdigest() for k,p in paths.items()}}
        row['hotspot'],hot=hotspot(cam,np.array(spec['motion']['sweep'][i]['p']),images,hot)
        if i==0:
            pass
        else:
            for name in ('dark','glass','coat'):
                y,x,u,v=region(name,cam,prev,ref,prev_ref)
                info={'pixels':len(y)}
                for k in variants:
                    e=errors[k][y,x]
                    delta=e-warp(previous[k],u,v)
                    info[k]={'error':norm(e),'temporal_error':norm(delta),'p95':float(np.percentile(abs(delta),95))}
                info['filter_delta']=norm(images['temporal'][y,x]-images['spatial'][y,x])
                row['regions'][name]=info
        rows.append(row)
        previous,prev,prev_ref=errors,cam,ref
    summary={}
    for name in rows[-1]['regions']:
        frames=[row['regions'][name] for row in rows[1:]]
        weights=np.array([f['pixels'] for f in frames])
        def pooled(values): return math.sqrt(np.average(np.square(values),weights=weights))
        summary[name]={k:{m:pooled([f[k][m] for f in frames]) for m in ['error','temporal_error']} for k in variants}
        summary[name]['filter_delta']=pooled([f['filter_delta'] for f in frames])
        summary[name]['transitions_improved']=sum(f['temporal']['temporal_error']<f['spatial']['temporal_error'] for f in frames)
        summary[name]['peak_transition']=int(np.argmax([f['temporal']['temporal_error'] for f in frames]))+2
    shifts = []
    for row in rows:
        hot = row['hotspot']
        if 'spatial' in hot and 'temporal' in hot:
            shifts.append(float(np.linalg.norm(np.subtract(hot['temporal'], hot['spatial']))))
    targets = {'dark': .572, 'glass': 11.08, 'coat': 6.48}
    passed = (len(rows) == len(shifts) == 48 and max(shifts) <= .5
              and all(summary[name]['temporal']['temporal_error'] <= target
                      for name, target in targets.items()))
    return {'summary': summary, 'frames': rows, 'targets': targets, 'tracked': len(shifts),
            'maxShift': max(shifts, default=None), 'passed': passed}


if __name__=='__main__':
    args=sys.argv[sys.argv.index('--')+1:]
    spec=json.loads(Path(args[0]).read_text())
    nodes={n['id']:n for n in spec['shot']['nodes']}
    width,height=spec['resolution']
    samples=Path(args[1])
    result=measure(int(args[3]) if len(args)>3 else 48)
    Path(args[2]).write_text(json.dumps(result,indent=2))
    print(json.dumps({k:v for k,v in result.items() if k != 'frames'},indent=2))
