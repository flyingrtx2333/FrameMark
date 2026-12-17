"""Flexible clumps fitted to authored hair weights, across mesh and material seams."""
import math

import numpy as np

from garment_motion import triangles
from lock_layers import LockLayers

RINGS = 13


def dot(a, b):
    return np.einsum('...i,...i->...', a, b)


def length(a):
    return np.sqrt(dot(a, a))


def unit(a):
    return a/np.maximum(length(a)[..., None], 1.e-10)


def slide(a, b, u):
    return a+(b-a)*u[..., None]


def closest_segments(a, b, c, d):
    """Closest parameters on finite segments, including parallel tips."""
    x, y, z = b-a, d-c, a-c
    xx, yy, xy = np.maximum(dot(x, x), 1.e-14), np.maximum(dot(y, y), 1.e-14), dot(x, y)
    xz, yz = dot(x, z), dot(y, z)
    u = np.clip((xy*yz-yy*xz)/np.maximum(xx*yy-xy*xy, 1.e-20), 0., 1.)
    v = np.clip((xy*u+yz)/yy, 0., 1.)
    u = np.clip((xy*v-xz)/xx, 0., 1.)
    return u, v, slide(a, b, u)-slide(c, d, v)


class Capsules:
    """Variable radius segments with a soft start for interleaved locks."""
    def __init__(self, points, radius, gap, friction):
        starts = np.arange(len(points)*RINGS).reshape(-1, RINGS)[:, :-1].ravel()
        a, b = np.triu_indices(len(starts), 1)
        mask = starts[a]//RINGS != starts[b]//RINGS
        self.a, self.b = a, b = starts[a[mask]], starts[b[mask]]
        p = points.reshape(-1, 3)
        _, _, separation = closest_segments(p[a], p[a+1], p[b], p[b+1])
        desired = radius[a]+radius[b]+gap
        self.initial = np.minimum(length(separation), desired)
        # Reserve some room for the authored layering. Open up only part of
        # an overlap and keep the maximum separation proportional to width.
        self.release = np.minimum(.66*(desired-self.initial), .6*np.minimum(radius[a], radius[b]))
        self.clearance = self.initial
        self.elapsed = 0.
        self.friction = friction
        self.mobility = np.tile(np.linspace(0., 1., RINGS)**1.4, len(points))
        self.count = 0
        self.before = self.after = 0.

    def step(self, h):
        self.elapsed += h
        u = min(1., 3.*self.elapsed)
        self.clearance = self.initial + self.release*(u*u*(3.-2.*u))

    def project(self, points, old, measure=False):
        p, previous = points.reshape(-1, 3), old.reshape(-1, 3)
        a, b = self.a, self.b
        lo, hi = np.minimum(p[:-1], p[1:]), np.maximum(p[:-1], p[1:])
        near = np.maximum(lo[a]-hi[b], lo[b]-hi[a])
        ids = np.flatnonzero((near < self.clearance[:, None]).all(axis=1))
        a, b = a[ids], b[ids]
        u, v, sep = closest_segments(p[a], p[a+1], p[b], p[b+1])
        depth = self.clearance[ids]-length(sep)
        hit = depth > 1.e-6
        if measure:
            self.after += float(depth[hit].sum())
            return
        if not hit.any():
            return
        a, b, u, v, depth = (x[hit] for x in (a, b, u, v, depth))
        prior = slide(previous[a], previous[a+1], u)-slide(previous[b], previous[b+1], v)
        axis = unit(sep[hit])
        axis = np.where((length(axis)<.5)[:, None], unit(prior), axis)
        shear = prior-dot(prior, axis)[:, None]*axis
        correction = axis*depth[:, None]+shear*np.minimum(1., self.friction*depth/np.maximum(length(shear), 1.e-10))[:, None]
        ends = np.stack([a, a+1, b, b+1], axis=1)
        weights = np.stack([1.-u, u, v-1., -v], axis=1)
        weighted = self.mobility[ends]*weights
        influence = weighted/np.maximum(.05, dot(weights, weighted))[:, None]
        offset = np.zeros_like(p)
        np.add.at(offset, ends, correction[:, None]*influence[:, :, None])
        counts = np.bincount(ends[np.abs(influence)>1.e-6], minlength=len(p))
        p += .8*offset/np.maximum(1, counts)[:, None]
        return depth


def grouping(stream, materials, keys):
    faces, boundary = triangles(stream.obj, materials)
    mapping = {group.index: keys[group.name] for group in stream.obj.vertex_groups if group.name in keys}
    if not mapping:
        return []
    # Most vertices blend two neighbouring bones on just one lock.
    # Accumulate in one traversal of Blender's vertex groups.
    active = np.zeros(len(stream.obj.data.vertices), bool)
    active[faces] = True
    active[boundary] = False
    rows = []
    for i, vertex in enumerate(stream.obj.data.vertices):
        if not active[i]:
            continue
        best = None
        groups = {}
        for influence in vertex.groups:
            key = mapping.get(influence.group)
            weight = influence.weight
            if key is None or weight <= .001:
                continue
            group, depth = key
            mass, total = groups.get(group, (0., 0.))
            groups[group] = mass+weight, total+depth*weight
            if best is None or (weight, group)>best:
                best = weight, group
        if best:
            group = best[1]
            mass, total = groups[group]
            rows.append((i, group, mass, total/mass))
    return np.asarray(rows)


class Locks:
    def __init__(self, sources, chains, config, follow=False):
        self.config = config
        self.follow = follow
        self.twist = config.get('twist', 0.)*config['strength']
        self.twist_peak = 0.
        self.spring = config.get('flex', 0.)*config['strength']
        self.keys = {name: (i, j/max(1, len(chain['bones'])-1))
                     for i, chain in enumerate(chains) for j, name in enumerate(chain['bones'])}
        self.sources = sources
        self.chains = chains
        self.layers = None
        self.contacts = None
        self.peak = self.cloth_hits = self.shell_hits = 0

    def bind(self):
        rows = []
        self.parts = []
        offset = 0
        for stream, materials in self.sources:
            values = grouping(stream, materials, self.keys)
            if not len(values):
                continue
            ids = values[:, 0].astype(np.int32)
            self.parts.append((stream, ids, slice(offset, offset+len(ids))))
            offset += len(ids)
            rows.append(values)
        if not rows:
            raise ValueError('发束网格没有对应的骨链权重')
        _, group, weight, depth = np.concatenate(rows).T
        xyz = self.positions()
        self.bound = np.zeros(len(group), bool)
        self.factor = np.zeros(len(group))
        self.left = np.zeros(len(group), np.int32)
        self.alpha = np.zeros(len(group))
        radii = []
        for i, chain in enumerate(self.chains):
            ids = np.flatnonzero(group == i)
            if len(ids) < RINGS:
                continue
            cloud = xyz[ids]
            # Bone order orients a data-derived axis. A single-bone clump
            # falls back to its dominant direction, anchored at the top.
            axis = ((depth[ids]-depth[ids].mean()) @ cloud)
            if length(axis) < 1.e-8:
                axis = np.linalg.eigh(np.cov(cloud.T))[1][:, -1]
                if axis[2] > 0:
                    axis *= -1
            t = cloud @ unit(axis)
            if np.ptp(t) < .003:
                continue
            t = (t-t.min())/np.ptp(t)
            segment = np.minimum((t*(RINGS-1)).astype(int), RINGS-2)
            self.left[ids] = len(radii)*RINGS+segment
            self.alpha[ids] = t*(RINGS-1)-segment
            self.bound[ids] = True
            self.factor[ids] = weight[ids]*np.clip((t-.06)/.18, 0., 1.)
            radii.append(chain['radius'])
        if not radii:
            raise ValueError('没有长度足够的发束')
        self.size = len(radii)*RINGS
        self.indices = np.r_[self.left, self.left+1]
        self.weights = np.r_[1.-self.alpha, self.alpha]*np.tile(self.bound*weight, 2)
        self.mass = np.bincount(self.indices, self.weights, minlength=self.size)
        self.missing = np.flatnonzero(self.mass<1.e-8)
        self.target = self.current = self.centres(xyz)
        self.velocity = np.zeros_like(self.current)
        distance2 = length(xyz-self.interpolate(self.current))**2
        rms = np.sqrt(np.bincount(self.indices, self.weights*np.tile(distance2, 2),
                                  minlength=self.size)/np.maximum(self.mass, 1.e-8))
        radius = np.repeat(radii, RINGS)
        self.radius = np.clip(rms*1.2, radius*.55, radius*4.5)
        self.contacts = Capsules(self.current, self.radius,
                                 .001*self.config['gap'], self.config['friction'])
        self.clearance = np.ones(self.size)
        self.pressure = np.zeros_like(self.current)
        self.separation = np.zeros_like(self.current)
        ids = np.flatnonzero(self.factor > .01)
        self.samples = ids[::max(1, math.ceil(len(ids)/16384))]
        if self.follow:
            self.shell = xyz[self.samples]
        self.flex = np.linspace(0., 1., RINGS)[None, :, None]**1.5
        self.span = length(np.diff(self.target, axis=1)).sum(axis=1)[:, None, None]

        if self.config.get('layers'):
            self.layers = LockLayers(self, xyz, self.config['layers']*self.config['strength'])

        if self.spring:
            self.rest = self.target
            self.drive = np.zeros_like(self.target)
            self.lag = np.zeros_like(self.target)
            self.speed = np.zeros_like(self.target)

        if self.twist:
            self.spokes = (xyz-self.interpolate(self.target))[self.samples]
            self.spin = np.zeros(self.current.shape[:2])
            self.torsion = np.zeros_like(self.spin)
            self.rate = np.zeros_like(self.spin)

    def twist_sections(self, arm, tangent, dt):
        """Estimate angular motion about the guide from the moving skin itself."""
        ids = self.samples
        section = self.left[ids]+(self.alpha[ids] > .5)
        axes = tangent.reshape(-1, 3)[section]
        radial = arm[ids]
        lever = np.cross(axes, self.spokes)
        torque = np.bincount(section, dot(lever, radial), minlength=self.size)
        inertia = np.bincount(section, dot(lever, lever), minlength=self.size)
        self.spokes = radial
        spin = (torque/(inertia+self.radius**2)).reshape(self.spin.shape)/dt
        spin[:, 1:-1] = .5*spin[:, 1:-1]+.25*(spin[:, :-2]+spin[:, 2:])
        change = (spin-self.spin)*(1.-math.exp(-dt/.055))
        self.spin += change
        taper = self.flex[..., 0]
        omega = 12.+14.*(1.-taper)
        drive = -self.twist*taper*np.clip(change/dt, -65., 65.)
        steps = max(1, math.ceil(120*dt))
        h = dt/steps
        for _ in range(steps):
            force = drive-omega**2*self.torsion
            force[:, 1:-1] += 800.*np.diff(self.torsion, n=2, axis=1)
            self.rate = (self.rate+h*force)/(1.+1.3*h*omega)
            self.torsion += h*self.rate
        angle = .24*np.tanh(self.torsion/.24)
        self.twist_peak = max(self.twist_peak, float(np.max(np.abs(angle))))
        # Rotate whole cross sections before the bend and contact passes.
        turn = self.interpolate(tangent*np.sin(angle)[..., None])
        first = np.cross(turn, arm)
        return first+np.cross(turn, first)/(1.+np.sqrt(1.-dot(turn, turn)))[:, None]

    def bend(self, raw, dt):
        """Lag normal to the moving guide, then restore the lengths of its curls."""
        velocity = (raw-self.rest)/dt
        # Filter bone sampling noise before differentiating it. A steady
        # translation or a pause cannot sustain a wave.
        change = (velocity-self.drive)*(1.-math.exp(-dt/.045))
        self.drive += change
        self.rest = raw
        axis = unit(np.gradient(raw, axis=1))
        accel = (axis*dot(axis, change)[..., None]-change)/dt
        accel *= self.spring*self.flex/np.hypot(1., length(accel)[..., None]/10.)
        # Short tufts respond faster, long tips keep travelling after a turn.
        omega = np.clip(7./np.sqrt(np.maximum(self.span, .01)), 11., 30.)+17.*(1.-self.flex)
        steps = max(1, math.ceil(120*dt))
        h = dt/steps
        for _ in range(steps):
            force = accel-omega**2*self.lag
            force[:, 1:-1] += 950.*(self.lag[:, :-2]+self.lag[:, 2:]-2.*self.lag[:, 1:-1])
            self.speed = (self.speed+h*force)/(1.+1.12*h*omega)
            self.lag += h*self.speed
        limit = np.maximum(1.e-8, np.minimum(.018, self.span*.055)*self.flex)
        bend = self.lag/np.hypot(1., length(self.lag)[..., None]/limit)
        edges = unit(np.diff(raw+bend, axis=1))*length(np.diff(raw, axis=1))[..., None]
        return np.concatenate([raw[:, :1], raw[:, :1]+np.cumsum(edges, axis=1)], axis=1)

    def positions(self):
        return np.concatenate([s.world[ids] for s, ids, _ in self.parts])

    def centres(self, xyz):
        values = np.column_stack([np.bincount(self.indices, self.weights*np.tile(col, 2), minlength=self.size)
                                  for col in xyz.T])/np.maximum(self.mass, 1.e-8)[:, None]
        for idx in self.missing:
            base = idx//RINGS*RINGS
            ok = base+np.flatnonzero(self.mass[base:base+RINGS] > 1.e-8)
            values[idx] = [np.interp(idx, ok, col) for col in values[ok].T]
        return values.reshape(-1, RINGS, 3)

    def interpolate(self, field):
        flat = field.reshape(-1, 3)
        # Difference the short guide first, not two full vertex arrays.
        result = np.take(np.diff(flat, axis=0), self.left, axis=0)
        result *= self.alpha[:, None]
        result += np.take(flat, self.left, axis=0)
        return result

    def guard_shell(self, xyz, offset, layers, raw):
        # Limit motion coherently along a guide instead of pushing individual
        # vertices through their neighbours. Release gradually after a hit.
        ids = self.samples
        t = layers.tree.sweep(xyz[ids], offset[ids])
        group = self.left[ids]+(self.alpha[ids] > .5)
        counts = np.bincount(group, minlength=self.size)
        self.shell_hits += int((t<1.).sum())
        blocked = np.bincount(group, 1.-t, minlength=self.size)/np.maximum(1, counts)
        limit = np.clip(1.-5.*blocked, 0., 1.).reshape(-1, RINGS)
        for _ in range(2):
            limit[:, 1:-1] = np.minimum(limit[:, 1:-1], .2+np.minimum(limit[:, :-2], limit[:, 2:]))
        limit[:, 1:-1] = .5*limit[:, 1:-1]+.25*(limit[:, :-2]+limit[:, 2:])
        if self.follow:
            limit = np.minimum(limit.ravel(), self.clearance+3.*self.dt)
            self.clearance += self.response*(limit-self.clearance)
        else:
            self.clearance = np.minimum(limit.ravel(), self.clearance+.14)
        i = self.left
        offset *= (self.clearance[i]*(1.-self.alpha)+self.clearance[i+1]*self.alpha)[:, None]
        # A moving sleeve may already intersect the skinned target. Probe
        # outwards from the spine and let the entire section yield together.
        l, u = i[ids], self.alpha[ids]
        spine = (raw+self.clearance.reshape(-1, RINGS, 1)*(self.current-raw)).reshape(-1, 3)
        centre = slide(spine[l], spine[l+1], u)
        radial = xyz[ids]+offset[ids]-centre
        hit = layers.tree.sweep(centre, radial)
        depth = np.minimum(length(radial)*(1.-hit), self.radius[group])
        force = -unit(radial)*depth[:, None]
        count = np.bincount(group, depth>0, minlength=self.size)
        total = np.column_stack([np.bincount(group, col, minlength=self.size) for col in force.T])
        mean = total/np.maximum(1., count+.025*counts)[:, None]
        push = mean.reshape(self.current.shape)
        for _ in range(2):
            push[:, 1:-1] += .25*(push[:, :-2]+push[:, 2:]-2.*push[:, 1:-1])
        push *= np.minimum(1., self.flex*4.)*self.config['strength']
        if self.follow:
            # Resolve contact on the outer section, using the previous
            # surface after skin projection to choose the side of the cloth.
            point = xyz[ids]+offset[ids]
            radius = np.minimum(.018, .65*self.radius[group])
            reaction = layers.tree.clumps(point, self.shell, radius)
            active = length(reaction)>1.e-6
            total = np.column_stack([np.bincount(group, col, minlength=self.size) for col in reaction.T])
            load = np.bincount(group, active, minlength=self.size)+.04*counts
            field = (total/np.maximum(1., load)[:, None]).reshape(push.shape)
            field[:, 1:-1] += .25*(field[:, :-2]+field[:, 2:]-2.*field[:, 1:-1])
            push += field*np.minimum(1., self.flex*4.)*self.config['strength']
            self.pressure += self.response*(push-self.pressure)
        else:
            self.pressure = .45*self.pressure+.55*push
        offset += self.interpolate(self.pressure)*self.factor[:, None]

    def separate_shells(self, xyz, offset):
        # Estimate each section's directional support from samples of BOTH
        # render shells. A single circular capsule misses wide, flat curls.
        centres = self.centres(xyz+offset).reshape(-1, 3)
        ids = self.samples
        left, u = self.left[ids], self.alpha[ids]
        index = left+(u>.5)
        r = xyz[ids]+offset[ids]-slide(centres[left], centres[left+1], u)
        cov = np.column_stack([np.bincount(index, x*y, minlength=self.size) for x in r.T for y in r.T])
        cov = cov.reshape(-1, 3, 3)/np.maximum(1, np.bincount(index, minlength=self.size))[:, None, None]
        a, b = self.contacts.a, self.contacts.b
        d = centres[a]-centres[b]
        near = length(d)<1.65*(self.radius[a]+self.radius[b])
        a, b, d = a[near], b[near], d[near]
        axis = unit(d)

        def support(k):
            spread = np.einsum('ij,ijk,ik->i', axis, cov[k], axis)
            return np.minimum(self.radius[k]*1.65, 1.65*np.sqrt(np.maximum(0, spread)))

        depth = support(a)+support(b)+self.config['gap']*.001-length(d)
        active = depth>0.
        pairs = np.r_[a[active], b[active]]
        push = axis[active]*depth[active, None]
        sums = np.zeros_like(centres)
        np.add.at(sums, pairs, np.concatenate([push, -push]))
        bias = sums/np.maximum(1, np.bincount(pairs, minlength=self.size))[:, None]
        bias *= np.minimum(.65, .55*self.radius/np.maximum(1.e-10, length(bias)))[:, None]
        bias = bias.reshape(self.current.shape)
        bias[:, -1] = bias[:, -2]
        for _ in range(3):
            bias[:, 1:-1] += .25*(bias[:, :-2]+bias[:, 2:]-2.*bias[:, 1:-1])
        # Fade in over the first third. Long interleaved locks need room
        # above mid-length as well, while the scalp stays exactly pinned.
        bias *= np.minimum(1., 5.*self.flex)*self.config['strength']
        if self.follow:
            self.separation += self.response*(bias-self.separation)
        else:
            self.separation = .5*(self.separation+bias)
        offset += self.interpolate(self.separation)*self.factor[:, None]

    def remember_shell(self):
        if self.follow:
            for stream, ids, section in self.parts:
                keep = (self.samples>=section.start) & (self.samples<section.stop)
                index = ids[self.samples[keep]-section.start]
                self.shell[keep] = stream.world[index]+stream.shift[index]

    def advance(self, wind, dt, layers):
        if self.contacts is None:
            self.bind()
            return
        xyz = self.positions()
        raw = self.centres(xyz)
        target = self.bend(raw, dt) if self.spring else raw
        strength = self.config['strength']
        previous = self.current
        if self.follow:
            self.dt = dt
            self.response = 1.-math.exp(-dt/.105)
            # The guide bones already catch the gust. Apply residual drag
            # to the sections, with the onset travelling towards the tips.
            age = self.contacts.elapsed+dt
            onset = np.minimum(1., age/(.14+.22*self.flex))
            wind = wind*.55*onset**2*(3.-2.*onset)
        steps = max(1, math.ceil(96*dt))
        h = dt/steps
        for k in range(steps):
            self.contacts.step(h)
            goal = self.target+(target-self.target)*((k+1)/steps)
            air = wind-self.velocity
            force = air*np.minimum(6., length(air))[..., None]*.82
            force[..., 2] -= 1.4
            free = self.current+h*self.velocity*math.exp(-9.*h)+force*h*h
            drift = (free-goal)/(1.+h*h*(170.+(1.-self.flex)*620.))
            p = goal+drift*np.minimum(1., strength*(.55+.8*self.flex))
            seg = np.diff(goal, axis=1)
            extent = length(seg)
            travel = strength*self.flex*(np.minimum(.028, self.span*.085) if self.follow else np.minimum(.046, self.span*.14))
            for j in range(6):
                delta = p-goal
                delta[:, 1:-1] += (.32 if j<3 else .09)*(delta[:, :-2]+delta[:, 2:]-2.*delta[:, 1:-1])
                p = goal+delta
                edge = np.diff(p, axis=1)
                change = .48*(edge-unit(edge)*extent[..., None])
                p[:, 1:] -= change
                p[:, :-1] += change
                if layers and k == steps-1 and j in (1, 4):
                    correction = layers.tree.clumps(p.reshape(-1, 3), previous.reshape(-1, 3), self.radius)
                    self.cloth_hits += int((length(correction)>1.e-6).sum())
                    correction = correction.reshape(p.shape)
                    correction[:, 1:-1] += .2*(correction[:, :-2]+correction[:, 2:]-2.*correction[:, 1:-1])
                    p[:, 1:] += .8*correction[:, 1:]
                hit = self.contacts.project(p, self.current)
                if j == 0 and hit is not None:
                    self.contacts.count += len(hit)
                    self.contacts.before += float(hit.sum())
                delta = p-goal
                p = goal+delta*np.minimum(1., travel/np.maximum(length(delta)[..., None], 1.e-10))
            if self.follow:
                # Bound relative motion at contact, never the actor's motion.
                before = self.current-(goal-(target-self.target)/steps)
                change = p-goal-before
                budget = h*(.07+.36*self.flex)
                p = goal+before+change*budget/np.hypot(length(change)[..., None], budget)
                p[:, 0] = goal[:, 0]
            self.contacts.project(p, self.current, measure=True)
            self.velocity = (p-self.current)/h
            self.current = p
        self.target = target
        # Rotate each cross section with the bent tangent. No independent
        # motion of highlights, outer shells or individual mesh seams.
        def tangent(points):
            direction = np.gradient(points, axis=1)
            if self.follow:
                direction[:, 1:-1] += .25*(direction[:, :-2]+direction[:, 2:]-2.*direction[:, 1:-1])
            return unit(direction)
        old = tangent(raw)
        new = tangent(self.current)
        turn = self.interpolate(np.cross(old, new))
        arm = xyz-self.interpolate(raw)
        if self.twist:
            twist = self.twist_sections(arm, old, dt)
            arm += twist
        first = np.cross(turn, arm)
        # Rodrigues rotation with a bounded denominator near folded tips.
        denom = 1.+np.sqrt(np.maximum(0., 1.-dot(turn, turn)))
        offset = self.interpolate(self.current-raw)+first+np.cross(turn, first)/denom[:, None]
        if self.twist:
            offset += twist
        if self.layers:
            self.layers.apply(self, xyz, raw, old, dt, offset)
        offset *= self.factor[:, None]
        if len(self.samples) and len(self.current)>1:
            self.separate_shells(xyz, offset)
        if layers and len(self.samples):
            self.guard_shell(xyz, offset, layers, raw)
        self.peak = max(self.peak, float(length(offset).max()))
        for stream, ids, section in self.parts:
            stream.shift[ids] = offset[section]
