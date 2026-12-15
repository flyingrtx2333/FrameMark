"""Per-filament inertial follow with fixed roots and length-preserving projections."""
import numpy as np


def magnitude(v):
    return np.sqrt(np.sum(v*v, axis=-1, keepdims=True))


class Strands:
    def __init__(self, obj, amount):
        self.amount = amount
        self.target = None
        # The stage groom uses seven control points per strand. Verify the
        # layout before reshaping so a foreign groom cannot join neighbours.
        if not len(obj.data.curves) or len(obj.data.points) != 7*len(obj.data.curves):
            raise ValueError('独立发丝控制点布局不兼容')
        t = np.linspace(0., 1., 7)[None, :, None]
        self.depth = t*t*(3.-2.*t)
        self.flex = self.depth*np.random.default_rng(721).uniform(.6, 1., (len(obj.data.curves), 1, 1))

    def solve(self, world, wind, seconds):
        goal = world.reshape(-1, 7, 3)
        if self.target is None:
            self.position = self.target = goal
            self.velocity = np.zeros_like(goal)
            return np.zeros_like(world)
        steps = max(1, int(np.ceil(seconds*72)))
        h = seconds/steps
        for i in range(steps):
            target = self.target+(goal-self.target)*((i+1)/steps)
            segments = np.diff(target, axis=1)
            lengths = magnitude(segments)
            span = np.sum(lengths, axis=1, keepdims=True)
            # Short wisps track their guides more tightly than long locks.
            freedom = self.amount*self.flex*np.clip(span/.025, .1, 1.)
            air = wind-self.velocity
            accel = air*np.minimum(magnitude(air), 7.)*1.2
            accel[:, :, 2] -= 3.
            free = self.position+self.velocity*(h*np.exp(-12.*h))+accel*h*h
            stiffness = 300.+(1.-self.depth)*1300.
            drift = (free-target)/(1.+h*h*stiffness)
            # Diffuse residual curvature along each strand, never across roots.
            drift[:, 1:-1] = .5*drift[:, 1:-1]+.25*(drift[:, :-2]+drift[:, 2:])
            drift *= np.minimum(1., .28*span/np.maximum(magnitude(drift), 1.e-10))
            p = target+drift*freedom
            # Project in order. Blending directions, not endpoints, avoids
            # stretching under a sudden turn or a fast-moving scalp.
            for j in range(1, 7):
                edge = p[:, j]-p[:, j-1]
                edge += .35*segments[:, j-1]
                distance = magnitude(edge)
                direction = np.where(distance > 1.e-10, edge/np.maximum(distance, 1.e-10), 0.)
                p[:, j] = p[:, j-1]+np.where(distance > 1.e-10, lengths[:, j-1]*direction, segments[:, j-1])
            self.velocity = (p-self.position)/h
            self.position = p
        self.target = goal
        return (self.position-goal).reshape(-1, 3)


class Attachment:
    """Move strand targets with the current deformed parent triangle, in metres."""
    def __init__(self, stream):
        self.stream = stream
        fields = stream.obj.data.attributes
        self.radius = np.empty(stream.size, np.float32)
        fields['radius'].data.foreach_get('value', self.radius)
        self.corners = np.empty((3, stream.size), np.int32)
        for j in range(3):
            fields['fm_index'+str(j)].data.foreach_get('value', self.corners[j])
        anchor = np.empty(stream.size*3, np.float32)
        fields['fm_anchor'].data.foreach_get('vector', anchor)
        self.weights = anchor.reshape(-1, 3)

    def attached(self, local):
        a, b, c = local
        n = np.cross(b-a, c-a)
        u, v, lift = self.weights.T
        return a+(b-a)*u[:, None]+(c-a)*v[:, None]+n*lift[:, None]/np.maximum(magnitude(n), 1.e-12)

    def goal(self, parent):
        if parent is None:
            return self.stream.world
        local = parent.world[self.corners] @ parent.inverse.T
        moved = local+parent.shift[self.corners] @ parent.inverse.T
        return self.stream.world+(self.attached(moved)-self.attached(local)) @ self.stream.axes.T


class FibreContacts:
    """Tapered segment contacts across all curve slots on one actor."""
    def __init__(self, spec, fibres):
        self.spec = spec
        self.guides = [Attachment(s) for s, _ in fibres]
        self.tree = self.seed = None
        self.before = self.after = self.hits = 0

    def prime(self, graph):
        # Solve only static strand contacts before the first review frame.
        # Temporary offsets are removed before the first pose is sampled again.
        for guide in self.guides:
            guide.stream.sample(graph)
        source = np.concatenate([a.stream.world for a in self.guides])
        self.seed = self.project(source)
        start = 0
        for guide in self.guides:
            s = guide.stream
            attr = s.obj.data.attributes.new('fm_fibre_delta', 'FLOAT_VECTOR', 'POINT')
            local = self.seed[start:start+s.size] @ s.inverse.T
            attr.data.foreach_set('vector', local.astype(np.float32).ravel())
            start += s.size

    def clear_prime(self):
        for guide in self.guides:
            fields = guide.stream.obj.data.attributes
            fields.remove(fields['fm_fibre_delta'])

    def apply(self, streams, fibres, wind, dt):
        first = fibres[0][1].target is None
        positions = []
        for guide, (stream, solver) in zip(self.guides, fibres):
            goal = stream.world if first else guide.goal(streams.get(stream.obj.parent))
            stream.shift = solver.solve(goal, wind, dt)
            positions.append(goal+stream.shift)
        changes = self.seed if first and self.seed is not None else self.project(np.concatenate(positions))
        self.seed = None
        start = 0
        for stream, solver in fibres:
            change = changes[start:start+stream.size]
            stream.shift += change
            solver.position = solver.position+change.reshape(-1, 7, 3)
            if not first:
                solver.velocity += change.reshape(-1, 7, 3)/dt
            start += stream.size

    def project(self, source):
        from gpu_contacts import EdgePairs
        radii = [g.radius*np.linalg.svd(g.stream.axes, compute_uv=False)[0] for g in self.guides]
        if self.tree is None:
            starts = np.arange(len(source), dtype=np.int32).reshape(-1, 7)[:, :-1].ravel()
            self.tree = EdgePairs(self.spec, source, np.stack([starts, starts+1], axis=1))
            self.free = np.tile([0., .35, .65, .85, 1., 1., 1.], len(source)//7)
            self.previous = source
        # Allow a small margin for the final attachment and body correction.
        radius = np.concatenate(radii)*1.12
        p = source.copy()
        shape = p.reshape(-1, 7, 3)
        rest = magnitude(np.diff(shape, axis=1))
        for j in range(6):
            hits, depth = self.tree.project_edges(p, self.previous, self.free, radius, True)
            if not j:
                self.hits += len(hits)
                self.before += float(depth.sum())
            if not len(hits):
                break
            if j == 5:
                self.after += float(depth.sum())
            # Project only the affected chains back onto their original
            # lengths. Roots remain at the authored attachment exactly.
            ids = np.unique(hits//6)
            active = shape[ids]
            for k in range(1, 7):
                delta = active[:, k]-active[:, k-1]
                active[:, k] = active[:, k-1]+delta*rest[ids, k-1]/np.maximum(magnitude(delta), 1.e-10)
            shape[ids] = active
        self.previous = p
        return p-source
