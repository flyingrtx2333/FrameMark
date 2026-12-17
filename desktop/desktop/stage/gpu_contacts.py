"""Per-actor swept cloth and skin queries on the verified Windows render device."""
import ctypes as ct
from pathlib import Path

import numpy as np

from garment_motion import triangles, norm, seams
from reconstruct_gpu import Program, UInt, checked, gpu_device


def packed(xyz, w=0.):
    out = np.empty((len(xyz), 4), np.float32)
    out[:, :3], out[:, 3] = xyz, w
    return out


def morton(centres):
    raw = centres-centres.min(axis=0)
    raw = np.asarray(raw*(1023/np.maximum(raw.max(axis=0), 1.e-9)), np.uint32)
    raw = (raw | raw << 16) & 0x030000ff
    raw = (raw | raw << 8) & 0x0300f00f
    raw = (raw | raw << 4) & 0x030c30c3
    raw = (raw | raw << 2) & 0x09249249
    return raw[:, 0] | raw[:, 1] << 1 | raw[:, 2] << 2


class Tree(Program):
    def __init__(self, spec, points, faces, capacity, labels=None, segments=False, panels=()):
        self.count = len(faces)
        if not self.count:
            raise ValueError('碰撞面为空')
        self.base = 1 << ((self.count-1)//4).bit_length()
        self.capacity = capacity
        order = np.argsort(morton(points[faces].mean(axis=1)), kind='stable')
        indices = np.zeros((self.count, 4), np.int32)
        indices[:, :3] = faces[order]
        if segments:
            indices[:, 3] = order
        elif labels is not None:
            indices[:, 3] = labels[indices[:, 0]]
        with self.build(Path(__file__).with_name('contacts.cl').read_bytes()) as (create, ctx, program):
            label = ct.create_string_buffer(256)
            checked(self.cl.clGetDeviceInfo(gpu_device(self.cl), 0x102b, len(label), label, None))
            required = (spec.get('delivery') or {}).get('requiredGpu')
            if spec['device'] != 'OPTIX' or not required or label.value.decode() != required:
                raise OSError('表面碰撞设备不匹配')
            self.refit = create('Kernel', program, b'refit')
            self.query = create('Kernel', program, b'edgePairs' if segments else b'body' if labels is None else b'fabric')
            self.pos, self.aux = [create('Buffer', ctx, 4, len(points)*16, None) for _ in range(2)]
            self.result = create('Buffer', ctx, 1, capacity*16, None)
            boxes = create('Buffer', ctx, 1, self.base*64, None)

            def constant(data):
                data = np.ascontiguousarray(data)
                return create('Buffer', ctx, 4 | 32, data.nbytes, data.ctypes.data)

            for panel in panels:
                if len(panel.a):
                    panel.elastic = Elasticity(self, panel, create, ctx, program, constant)
            self.head = [boxes, constant(indices), UInt(self.count), UInt(self.base)]
            if segments:
                self.reference = constant(packed(points))
            if labels is not None:
                # CSR one-ring exclusion, including vertices across welded UV seams.
                edges = np.concatenate([faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]])
                edges = np.concatenate([edges, edges[:, ::-1]])
                row = np.zeros(len(points)+1, np.int32)
                row[1:] = np.cumsum(np.bincount(edges[:, 0], minlength=len(points)))
                links = edges[np.argsort(edges[:, 0]), 1]
                self.topology = [constant(packed(points, labels)), constant(row), constant(links)]
                self.locks = create('Kernel', program, b'clumps')
                self.shell = create('Kernel', program, b'sweep')
                self.guides = [create('Buffer', ctx, 1, 16384*16, None) for _ in range(2)]

    def update(self, coords, auxiliary, swept):
        self.transfer(self.pos, coords)
        if auxiliary is not None:
            self.transfer(self.aux, auxiliary)
        level = self.base
        while level:
            args = self.head[:3]+[self.pos, self.aux if swept else self.pos, UInt(self.base), UInt(level)]
            self.dispatch(self.refit, (level,), (128,), args)
            level //= 2

    def sweep(self, xyz, change):
        points = packed(xyz)
        self.transfer(self.guides[0], points)
        self.transfer(self.guides[1], packed(change))
        self.dispatch(self.shell, (len(xyz),), (64,), self.head+[self.pos]+self.guides+[UInt(len(xyz))])
        self.transfer(self.guides[0], points, read=True, wait=True)
        return points[:, 3]

    def clumps(self, xyz, old, radius):
        if len(xyz)>16384:
            raise ValueError('发束控制点过多')
        points = packed(xyz, radius)
        self.transfer(self.guides[0], points)
        self.transfer(self.guides[1], packed(old))
        self.dispatch(self.locks, (len(xyz),), (64,),
                      self.head+[self.pos, self.aux]+self.guides+[UInt(len(xyz))])
        self.transfer(self.guides[0], points, read=True, wait=True)
        return points[:, :3]

    def project(self, output, gap, factor, cloth):
        n = len(output)
        if n > self.capacity:
            raise ValueError('碰撞网格拓扑发生变化')
        if not cloth:
            self.transfer(self.result, output)
        args = self.head+[self.pos, self.aux]+(self.topology if cloth else [])
        self.dispatch(self.query, (n,), (128,), args+[self.result, UInt(n), ct.c_float(gap), ct.c_float(factor)])
        self.transfer(self.result, output, read=True, wait=True)


class Layers:
    """Swept vertex/face tests across material slots and within a folded sheet."""
    def __init__(self, spec, panels, config):
        self.panels, self.config = panels, config
        self.previous = np.concatenate([p.rest for p in panels])
        offsets = np.cumsum([0]+[len(p.rest) for p in panels])
        self.slices = [slice(i, j) for i, j in zip(offsets, offsets[1:])]
        faces = np.concatenate([p.faces+i for p, i in zip(panels, offsets)]).astype(np.int32)
        labels = np.concatenate([p.labels+i for p, i in zip(panels, offsets)])
        self.pins = seams(panels)
        self.limit = np.concatenate([p.limit for p in panels])
        self.free = np.concatenate([p.free[:, 0] for p in panels])
        self.tree = Tree(spec, self.previous, faces, len(self.previous), labels, panels=panels)
        self.same = self.cross = self.before = self.after = self.edges = 0
        # Each physical edge appears once, including the fixed side of a fold.
        edges = np.concatenate([panel.pairs+i for panel, i in zip(panels, offsets)])
        self.edge_tree = EdgePairs(spec, self.previous, edges)

    def apply(self, dt):
        old = packed(self.previous)
        p = np.concatenate([panel.position for panel in self.panels])
        target = np.concatenate([panel.target for panel in self.panels])
        original = p.copy()
        gap = .001*self.config['thickness']
        result = np.empty_like(old)
        iterations = min(5, 1+self.config['quality']//2)
        # Edge separation and strain limiting can reopen a nearby fold.
        # Leave one face correction after them at normal and high quality.
        edge_step = max(0, iterations-2)
        for step in range(iterations+1):
            # Previous-frame positions are immutable on this queue.
            self.tree.update(packed(p, self.free), old if step == 0 else None, True)
            self.tree.project(result, gap, self.config['friction'], True)
            depth = result[:, 3]
            if step == 0:
                self.same += int((depth < -1.e-6).sum())
                self.cross += int((depth > 1.e-6).sum())
                self.before += float(np.abs(depth).sum())
            if step == iterations:
                self.after += float(np.abs(depth).sum())
                break
            active = np.flatnonzero(np.abs(depth) > 1.e-6)
            if not len(active) and step > edge_step:
                self.after += float(np.abs(depth).sum())
                break
            offset = p[active]+result[active, :3]-target[active]
            scale = np.minimum(1., self.limit[active]/np.maximum(norm(offset), 1.e-9))
            p[active] = target[active]+offset*scale[:, None]
            # A point correction can stretch an adjacent stitch. Share the
            # load before measuring the remaining gap on the final surface.
            if step == edge_step:
                hits, _ = self.edge_tree.project_edges(p, self.previous, self.free, gap*.5, False)
                self.edges += len(hits)
                for panel, part in zip(self.panels, self.slices):
                    if panel.elastic:
                        p[part] = panel.elastic.solve(p[part], panel.target, 0, min(3, self.config['quality']))
        self.previous = p
        for panel, part in zip(self.panels, self.slices):
            panel.position = p[part]
            panel.velocity += (panel.position-original[part])/dt


class Skin:
    """Replace dense mesh proximity only. Curves still use their chord tests."""
    def __init__(self, spec, parts, targets, config):
        self.spec, self.config = spec, config
        self.targets = targets
        self.parts = parts
        self.tree = None
        self.corrected = 0

    def apply(self, graph):
        for s, _ in self.parts:
            s.sample(graph)
        points = np.concatenate([s.world for s, _ in self.parts])
        normals = np.concatenate([s.normals(graph) for s, _ in self.parts])
        if self.tree is None:
            offsets = np.cumsum([0]+[s.size for s, _ in self.parts])
            faces = np.concatenate([triangles(s.obj, mats)[0]+i for (s, mats), i in zip(self.parts, offsets)])
            self.tree = Tree(self.spec, points, faces, max(s.size for s in self.targets))
        self.tree.update(packed(points), packed(normals), False)
        for s in self.targets:
            local = packed(s.world+s.shift)
            self.tree.project(local, .001*self.config['gap'], .001*self.config['reach'], False)
            hit = local[:, 3] > 0.
            self.corrected += int(hit.sum())
            s.shift[hit] = local[hit, :3]-s.world[hit]


class EdgePairs(Tree):
    """Two private endpoint corrections per edge, reduced in stable topology order."""
    def __init__(self, spec, points, edges):
        self.edges = np.asarray(edges, np.int32)
        super().__init__(spec, points, self.edges[:, [0, 1, 1]], 2*len(edges), segments=True)
        self.output = np.empty((2*len(edges), 4), np.float32)

    def project_edges(self, p, prev, free, radius, fibres):
        self.update(packed(p, free), packed(prev, radius), False)
        args = self.head+[self.pos, self.aux, self.reference, self.result,
                          ct.c_float(float(np.max(radius))), UInt(int(fibres))]
        self.dispatch(self.query, (self.count,), (128,), args)
        self.transfer(self.result, self.output, read=True, wait=True)
        hits = np.flatnonzero(self.output[::2, 3]>0.)
        ids = self.edges[hits].ravel()
        depth = self.output[2*hits, 3]
        delta = self.output.reshape(-1, 2, 4)[hits, :, :3].reshape(-1, 3)
        if len(ids):
            degree = np.bincount(ids, minlength=len(p))
            np.add.at(p, ids, delta/degree[ids, None])
        return hits, depth


class Elasticity:
    """Stretch, bending, tether and strain passes on the collision queue."""
    def __init__(self, tree, panel, create, ctx, program, constant):
        self.tree = tree
        self.n = len(panel.rest)
        self.kernel = create('Kernel', program, b'elasticity')
        self.src, self.dst, self.goal = [create('Buffer', ctx, 1, 24*self.n, None) for _ in range(3)]
        a, b = np.r_[panel.a, panel.b], np.r_[panel.b, panel.a]
        order = np.argsort(a, kind='stable')
        row = np.r_[0, np.cumsum(np.bincount(a, minlength=self.n))].astype(np.int32)
        edge = np.tile(np.arange(len(panel.a)) < panel.edges, 2)
        links = np.column_stack([b, edge]).astype(np.int32)
        props = np.column_stack([panel.relax, panel.free, panel.limit,
                                 np.full(self.n, .3+.45*panel.config['bend'])])
        self.params = [self.goal, constant(row), constant(links[order]),
                       constant(np.tile(panel.strength, 2)[order]), constant(props), UInt(self.n)]

    def solve(self, p, goal, relax, strain):
        t = self.tree
        p = np.ascontiguousarray(p, np.float64)
        t.transfer(self.src, p)
        t.transfer(self.goal, np.ascontiguousarray(goal, np.float64))
        modes = ([0]*relax+[1] if relax else [])+[2]*strain
        for mode in modes:
            t.dispatch(self.kernel, (self.n,), (128,), [self.src, self.dst]+self.params+[UInt(mode)])
            self.src, self.dst = self.dst, self.src
        t.transfer(self.src, p, read=True, wait=True)
        return p
