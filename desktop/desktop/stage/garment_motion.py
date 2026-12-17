"""Full-resolution, rig-guided cloth. Work in metres and scatter back across UV splits."""
import math

import numpy as np
from mathutils.bvhtree import BVHTree


def norm(v):
    return np.sqrt(np.einsum('ij,ij->i', v, v))


def triangles(obj, materials):
    mesh = obj.data
    faces = mesh.loop_triangles
    ids = np.empty(3*len(faces), np.int32)
    faces.foreach_get('vertices', ids)
    ids = ids.reshape(-1, 3)
    if len(materials) == len(mesh.materials):
        return ids, np.empty(0, np.int32)
    slot = np.empty(len(faces), np.int32)
    faces.foreach_get('material_index', slot)
    selected = np.isin(slot, [i for i, mat in enumerate(mesh.materials) if mat in materials])
    return ids[selected], np.unique(ids[~selected])


def islands(count, a, b):
    labels = np.arange(count, dtype=np.int32)
    while True:
        u, v = labels[a], labels[b]
        different = u != v
        if not different.any():
            return labels
        u, v = u[different], v[different]
        np.minimum.at(labels, np.maximum(u, v), np.minimum(u, v))
        while not np.array_equal(labels, labels[labels]):
            labels = labels[labels]


def topology(faces):
    # One distance constraint per edge. Opposite vertices on either side
    # of an interior edge supply the bending constraint.
    sides = np.concatenate((faces, faces[:, [1, 2, 0]], faces[:, [2, 0, 1]]))
    edges = np.sort(sides[:, :2], axis=1)
    order = np.lexsort((edges[:, 1], edges[:, 0]))
    edges = edges[order]
    changed = np.any(edges[1:] != edges[:-1], axis=1)
    start = np.flatnonzero(np.r_[True, changed])
    pairs = start[np.diff(np.r_[start, len(edges)]) == 2]
    across = sides[order, 2]
    return edges[start].T, (across[pairs], across[pairs+1])


def fabric_pins(points, labels, fixed, fraction):
    # Dresses often share a material with cuffs and multiple floating flounces.
    # Pin each connected panel against its own waist or sleeve attachment.
    low, high = np.full(len(points), np.inf), np.full(len(points), -np.inf)
    height = points[:, 2]
    np.minimum.at(low, labels, height)
    np.maximum.at(high, labels, height)
    span = (high-low)[labels]
    u = (high[labels]-height)/np.maximum(span, 1.e-7)
    free = np.clip((u-fraction)/(1.-fraction), 0., 1.)
    free = free*(2.-free)
    free[fixed] = 0.
    return free, span


def anchor_tree(obj, materials, world):
    faces, _ = triangles(obj, materials)
    if not len(faces):
        raise ValueError('固定衬层缺少三角面')
    used = world[np.unique(faces)]
    tree = BVHTree.FromPolygons(world.tolist(), faces.tolist(), all_triangles=True)
    return tree, used.min(axis=0), used.max(axis=0)


def anchor_weights(points, free, anchors, travel):
    # Fixed liners stay on the rig. Feather individual panel attachments
    # once in the reference pose, avoiding animated nearest-layer switches.
    width = np.clip(travel*.0015, .012, .06)
    for tree, low, high in anchors:
        inside = np.all((points >= low-width) & (points <= high+width), axis=1)
        ids = np.flatnonzero(inside & (free > 0))
        distance = np.array([tree.find_nearest(x, width)[3] for x in points[ids].tolist()], float)
        u = np.clip((np.nan_to_num(distance, nan=width)/width-.25)/.75, 0., 1.)
        free[ids] = np.minimum(free[ids], u*u*(3.-2.*u))


def bone_freedom(obj, names):
    """Follow skinned cloth at fitted joints, tapering into free panels."""
    if not names:
        return None
    groups = {g.index for g in obj.vertex_groups if g.name in names}
    if not groups:
        return None
    vertices = obj.data.vertices
    weight = np.fromiter((sum(g.weight for g in v.groups if g.group in groups)
                          for v in vertices), float, count=len(vertices))
    # Smooth the blend over the dominant joint transition. Small residual
    # weights left by automatic skinning should not stiffen distant hems.
    u = np.clip((weight-.05)/.6, 0., 1.)
    return 1.-u*u*(3.-2.*u)


class Fabric:
    def __init__(self, obj, materials, world, config, anchors):
        self.config = config
        triangles_in, boundary = triangles(obj, materials)
        if not len(triangles_in):
            raise ValueError('衣料槽缺少三角面')
        active, local = np.unique(triangles_in.ravel(), return_inverse=True)
        # Keep original vertex order and material/UV seams on the render mesh.
        _, first, index = np.unique(np.round(world[active], 6), axis=0, return_index=True, return_inverse=True)
        self.active, self.index, self.ids = active, index.ravel(), active[first]
        self.rest = points = world[self.ids]
        self.faces = self.index[local].reshape(-1, 3)
        self.faces = self.faces[np.all(np.diff(np.sort(self.faces, axis=1), axis=1) != 0, axis=1)]
        if not len(self.faces):
            raise ValueError('衣料网格没有有效面')
        (a, b), (c, d) = topology(self.faces)
        self.pairs = np.column_stack([a, b])
        self.labels = labels = islands(len(points), a, b)
        fixed = self.index[np.isin(active, boundary)]
        free, span = fabric_pins(points, labels, fixed, config['pin'])
        mobility = bone_freedom(obj, config.get('pinBones'))
        if mobility is not None:
            # A welded point inherits the tightest binding of its UV splits.
            np.minimum.at(free, self.index, mobility[active])
        anchor_weights(points, free, anchors, config['travel'])
        self.panels = len(np.unique(labels))
        self.free = free[:, None]
        self.limit = free*np.minimum(.001*config['travel'], .068*span)
        # Thin appliqués carry less wind than a free-hanging skirt.
        self.limit *= np.clip(span/.24, .15, 1.)
        a, b = np.array([a, b])[:, (free[a]+free[b]) > 0]
        c, d = np.array([c, d])[:, (free[c]+free[d]) > 0]
        self.a, self.b = np.r_[a, c], np.r_[b, d]
        self.edges = len(a)
        self.pinned = np.flatnonzero(free == 0)
        self.neighbours = np.r_[a, b]
        self.sources = np.r_[b, a]
        self.count = np.maximum(1., np.bincount(self.neighbours, minlength=len(points)))[:, None]
        self.strength = np.ones(len(self.a))
        self.strength[len(a):] = config['bend']
        scale = 1./np.maximum(1.e-8, free[self.a]+free[self.b])
        degree = np.bincount(np.r_[self.a, self.b], np.tile(self.strength, 2), minlength=len(points))
        self.relax = (1.6*free/np.maximum(degree, 1.))[:, None]
        self.strength *= scale
        self.position = self.target = points
        self.velocity = np.zeros_like(points)
        self.first = True
        self.elastic = None

    def constrain(self, p, lengths):
        a, b = self.a, self.b
        delta = p[b]-p[a]
        adjust = (1.-lengths/np.maximum(norm(delta), 1.e-9))*self.strength
        delta *= adjust[:, None]
        for axis in range(3):
            value = delta[:, axis]
            p[:, axis] += self.relax[:, 0]*(
                np.bincount(a, value, minlength=len(p))-np.bincount(b, value, minlength=len(p)))

    def limit_strain(self, p, goal, lengths, passes=6):
        # The smooth tether can pull opposite sides of a short edge apart.
        # Project only outliers, counting active constraints, not mesh degree.
        n = self.edges
        rest = lengths[:n]
        tolerance = np.maximum(.035*rest, .00004)
        for _ in range(min(passes, self.config['quality'])):
            edge = p[self.b[:n]]-p[self.a[:n]]
            distance = norm(edge)
            error = distance-rest
            ids = np.flatnonzero(np.abs(error) > tolerance)
            if not len(ids):
                break
            a, b = self.a[ids], self.b[ids]
            adjust = (error[ids]*self.strength[ids]/np.maximum(distance[ids], 1.e-9))[:, None]
            move = edge[ids]*adjust
            degree = np.bincount(np.r_[a, b], minlength=len(p))
            weight = self.free[:, 0]/np.maximum(degree, 1)
            for axis, values in enumerate(move.T):
                p[:, axis] += weight*(np.bincount(a, values, minlength=len(p))-
                                      np.bincount(b, values, minlength=len(p)))
            offset = p-goal
            scale = np.minimum(1., self.limit/np.maximum(norm(offset), 1.e-9))
            p = goal+offset*scale[:, None]
        return p

    def solve(self, world, normals, wind, seconds):
        target = world[self.ids]
        if not self.first:
            cfg = self.config
            steps = max(1, math.ceil(seconds*48))
            h = seconds/steps
            passes = max(1, math.ceil(cfg['quality']/steps))
            damping = math.exp(-h*(3.+cfg['damping']*30))
            normal = normals[self.ids]
            speed = (target-self.target)/seconds
            for j in range(steps):
                goal = self.target+(j+1)/steps*(target-self.target)
                pressure = np.einsum('ij,ij->i', wind-self.velocity, normal)
                force = normal*(np.clip(pressure, -8, 8)*np.minimum(8., np.abs(pressure))*cfg['drag']*.46)[:, None]
                # The skinned cut already hangs under gravity. Resolve the
                # transverse load and let the animated weave support the rest.
                force -= 9.81*normal[:, 2:3]*normal*.35
                force[:, 2] -= .55
                predicted = self.position + (speed+(self.velocity-speed)*damping)*h + force*h*h
                p = goal+(predicted-goal)/(1.+h*h*(240.+cfg['bend']*400))
                p[self.pinned] = goal[self.pinned]
                if self.elastic:
                    strain = min(6, cfg['quality']) if j == steps-1 else 0
                    p = self.elastic.solve(p, goal, max(1, passes-1), strain)
                else:
                    lengths = norm(goal[self.a]-goal[self.b])
                    for _ in range(max(1, passes-1)):
                        self.constrain(p, lengths)
                    delta = p-goal
                    neighbours = delta[self.sources]
                    smooth = np.column_stack([np.bincount(self.neighbours, v, minlength=len(p)) for v in neighbours.T])/self.count
                    delta += (.3+.45*cfg['bend'])*(smooth-delta)
                    distance = norm(delta)
                    # A smooth tether keeps folds from snapping at the travel limit.
                    fade = np.maximum(1.e-9, self.limit)
                    p = goal + delta*(self.limit/np.sqrt(distance**2+fade**2))[:, None]
                    if j == steps-1:
                        p = self.limit_strain(p, goal, lengths)
                self.velocity = (p-self.position)/h
                self.position = p
        self.first = False
        self.target = target
        shift = np.zeros_like(world)
        shift[self.active] = (self.position-target)[self.index]
        return shift


class Trim:
    """Bind decorations once to the closest panel, transferring only simulated motion."""
    def __init__(self, obj, materials, world, panels, pin_bones=None):
        self.mobility = bone_freedom(obj, pin_bones)
        faces, shared = triangles(obj, materials)
        ids = np.setdiff1d(faces, shared)
        points = np.concatenate([p.rest for p in panels])
        offsets = np.cumsum([0]+[len(p.rest) for p in panels])
        tris = np.concatenate([p.faces+i for p, i in zip(panels, offsets)])
        tree = BVHTree.FromPolygons(points.tolist(), tris.tolist(), all_triangles=True)
        links = [(i, tree.find_nearest(world[i], .025)) for i in ids]
        links = [(i, hit) for i, hit in links if hit[0] is not None]
        self.ids = np.array([i for i, hit in links], np.int32)
        self.indices = tris[np.array([hit[2] for i, hit in links], np.int32)]
        if not len(links):
            return
        a, b, c = points[self.indices].transpose(1, 0, 2)
        x = np.array([hit[0][:] for i, hit in links])
        w = np.column_stack([norm(np.cross(b-x, c-x)), norm(np.cross(c-x, a-x)), norm(np.cross(a-x, b-x))])
        self.weights = w/np.maximum(w.sum(axis=1, keepdims=True), 1.e-12)
        # Small badges should translate as a unit. A continuous braid can
        # flex, but must not tear where the nearest underlying panel changes.
        edges, _ = topology(faces)
        self.labels = islands(len(world), *edges)
        self.counts = np.maximum(1, np.bincount(self.labels[self.ids], minlength=len(world)))
        extent = np.zeros((len(world), 3))
        for axis in range(3):
            low, high = np.full(len(world), np.inf), np.full(len(world), -np.inf)
            np.minimum.at(low, self.labels, world[:, axis])
            np.maximum.at(high, self.labels, world[:, axis])
            valid = np.isfinite(low)
            extent[valid, axis] = (high-low)[valid]
        rigid = norm(extent)[self.labels] < .075
        vertices = np.setdiff1d(np.unique(faces), shared)
        self.rigid = vertices[rigid[vertices]]
        if self.mobility is not None:
            # A clasp remains rigid even if only one end meets the pin band.
            limit = np.ones(len(world))
            np.minimum.at(limit, self.labels[self.rigid], self.mobility[self.rigid])
            self.mobility[self.rigid] = limit[self.labels[self.rigid]]
            self.pins = vertices[self.mobility[vertices] < 1.]
        self.soft = np.flatnonzero(~rigid)
        local = np.empty(len(world), np.int32)
        local[self.soft] = np.arange(len(self.soft))
        long_edges = local[edges[:, ~rigid[edges[0]]]]
        self.to, self.source = np.concatenate((long_edges, long_edges[::-1]), axis=1)
        self.degree = np.maximum(1, np.bincount(self.to, minlength=len(self.soft)))[:, None]
        self.boundary = local[shared[~rigid[shared]]]

    def apply(self, shift, movement):
        if len(self.ids):
            values = np.einsum('ij,ijk->ik', self.weights, movement[self.indices])
            mean = np.column_stack([np.bincount(self.labels[self.ids], v, minlength=len(shift))
                                    for v in values.T])/self.counts[:, None]
            shift[self.ids] = values
            shift[self.rigid] = mean[self.labels[self.rigid]]
            if len(self.soft):
                field = shift[self.soft]
                for _ in range(10):
                    adjacent = field[self.source]
                    field = .25*field+.75*np.column_stack([np.bincount(self.to, v, minlength=len(field))
                                                           for v in adjacent.T])/self.degree
                    field[self.boundary] = 0.
                shift[self.soft] = field
            if self.mobility is not None:
                shift[self.pins] *= self.mobility[self.pins, None]


def seams(panels):
    """Preserve intersecting seams in the authored pose instead of inflating them."""
    pieces = []
    fixed = {p: np.zeros(len(p.rest), bool) for p in panels}
    for p in panels:
        labels = p.labels[p.faces[:, 0]]
        order = np.argsort(labels)
        for group in np.split(order, np.flatnonzero(np.diff(labels[order]))+1):
            faces = p.faces[group]
            ids, local = np.unique(faces.ravel(), return_inverse=True)
            points = p.rest[ids]
            low, high = points.min(axis=0), points.max(axis=0)
            pieces.append((low, high, p, faces, points, local))
    active = []
    for low, high, p, faces, points, local in sorted(pieces, key=lambda item: item[0][0]):
        tree = BVHTree.FromPolygons(points.tolist(), local.reshape(-1, 3).tolist(), all_triangles=True)
        active = [item for item in active if item[1][0]>=low[0]]
        for lo, hi, other, other_faces, before in active:
            if np.any(low > hi) or np.any(high < lo):
                continue
            pairs = tree.overlap(before)
            if len(pairs) < 12:
                continue
            # Two coextensive, heavily interleaved shells form a laminate.
            # Leaving isolated mobile vertices inside this patch puckers it.
            if (4*len(pairs) >= max(len(faces), len(other_faces))
                    and np.all(np.minimum(high, hi)-np.maximum(low, lo) >= .75*np.maximum(high-low, hi-lo))):
                fixed[p][faces] = True
                fixed[other][other_faces] = True
                continue
            a, b = np.asarray(pairs).T
            fixed[p][faces[a]] = True
            fixed[other][other_faces[b]] = True
        active.append((low, high, p, faces, tree))
    # If the entire garment is double-sided, no independent anchor is
    # available. Keep the authored pins instead of freezing all dynamics.
    if not any(p.free[~mask].any() for p, mask in fixed.items()):
        return 0
    total = 0
    for p, mask in fixed.items():
        total += int(mask.sum())
        if not mask.any():
            continue
        weight = mask.astype(float)
        for _ in range(4):
            adjacent = np.bincount(p.neighbours, weight[p.sources], minlength=len(weight))
            weight = np.maximum(weight, adjacent/p.count[:, 0])
        p.limit *= 1.-weight
        p.free[mask] = 0.
        p.pinned = np.flatnonzero(p.free[:, 0] == 0)
        p.relax[mask] = 0.
    return total


def fold_mask(obj, materials):
    """Localize existing self intersections in bind space, before bone motion.
    A shared vertex, a UV split or an overlap between separate trims is not a fold.
    """
    faces, boundary = triangles(obj, materials)
    if not len(faces):
        return None
    raw = np.empty(3*len(obj.data.vertices), np.float32)
    obj.data.vertices.foreach_get('co', raw)
    points, index = np.unique(raw.reshape(-1, 3), axis=0, return_inverse=True)
    index = index.ravel()
    top = index[faces]
    tree = BVHTree.FromPolygons(points.tolist(), top.tolist(), all_triangles=True)
    pairs = np.asarray(tree.overlap(tree), np.int32).reshape(-1, 2)
    a, b = pairs[pairs[:, 0]<pairs[:, 1]].T
    nonlocal_pair = ~np.any(top[a, :, None] == top[b, None, :], axis=(1, 2))
    if not nonlocal_pair.any():
        return None
    edges, _ = topology(top)
    labels = islands(len(points), *edges)[top[:, 0]]
    keep = nonlocal_pair & (labels[a] == labels[b])
    if not keep.any():
        return None
    weight = np.zeros(len(points))
    weight[top[np.r_[a[keep], b[keep]]]] = 1.
    i, j = np.hstack([edges, edges[::-1]])
    degree = np.maximum(1, np.bincount(i, minlength=len(points)))
    for _ in range(3):
        average = np.bincount(i, weight[j], minlength=len(points))/degree
        weight = np.maximum(weight, np.minimum(1., 1.5*average))
    values = weight[index].astype(np.float32)
    values[boundary] = 0.
    attr = obj.data.attributes.new('fm_fold_relief', 'FLOAT', 'POINT')
    attr.data.foreach_set('value', values)
    return attr.name
