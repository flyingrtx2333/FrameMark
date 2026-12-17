"""Two compliant side guides per lock, driven by sampled surface motion."""
import math

import numpy as np


class LockLayers:
    def __init__(self, guide, xyz, amount):
        # Fit a continuous transverse coordinate once. Coincident meshes
        # and UV seams follow the same side of the same guide.
        self.peak = 0.
        self.amount = amount
        self.fast = np.zeros_like(guide.current)
        self.offset = np.zeros((2,)+guide.current.shape)
        self.speed = np.zeros_like(self.offset)
        self.drive = np.zeros_like(self.offset)
        radial = xyz-guide.interpolate(guide.current)
        groups = guide.left//guide.current.shape[1]
        centre = guide.current[:, 0].mean(axis=0)
        side = np.zeros(len(xyz))
        for i, path in enumerate(guide.current):
            ids = np.flatnonzero((groups == i) & guide.bound)
            axis = path[-1]-path[0]
            axis /= max(np.linalg.norm(axis), 1.e-9)
            r = radial[ids] @ (np.eye(3)-np.outer(axis, axis))
            _, vectors = np.linalg.eigh(r.T @ r)
            width = vectors[:, -1]
            sign = (path.mean(axis=0)-centre) @ width
            if abs(sign) < 1.e-6:
                sign = width[np.argmax(np.abs(width))]
            span = r @ width*np.sign(sign)
            side[ids] = np.tanh(span/max(.004, np.sqrt(np.mean(span**2))))

        # The main guide carries overall contact. Sample both flanks from
        # the same bounded shell used for cloth, never the whole mesh again.
        self.left = guide.left+(side>0).astype(np.int32)*guide.size
        self.blend = np.abs(side[:, None])
        ids = guide.samples
        self.index = self.left[ids]+(guide.alpha[ids]>.5)
        self.weights = side[ids]**2
        self.mass = self.reduce(np.ones((len(ids), 1)))
        self.rest = self.flanks(radial[ids])
        radius = guide.radius.reshape(guide.current.shape[:2]+(1,))
        self.limit = np.minimum(.008, .32*radius)
        self.omega = np.array([22., 13.])[:, None, None, None]+15.*(1.-guide.flex)

    def reduce(self, values):
        rows = [np.bincount(self.index, self.weights*v, minlength=self.offset.size//3) for v in values.T]
        return np.stack(rows, axis=-1).reshape(self.offset.shape[:-1]+(values.shape[1],))

    def flanks(self, radial):
        # Regularize sparsely sampled rings towards the centre line.
        return self.reduce(radial)/(self.mass+1.)

    def apply(self, guide, xyz, raw, tangent, dt, offset):
        ids = guide.samples
        left = guide.left[ids]
        flat = raw.reshape(-1, 3)
        spine = flat[left]+(flat[left+1]-flat[left])*guide.alpha[ids, None]
        # Measure independent angular acceleration relative to the spine.
        # Pure translation and a stationary bend cannot sustain extra shear.
        current = self.flanks(xyz[ids]-spine)
        change = ((current-self.rest)/dt-self.drive)*(1.-math.exp(-dt/.05))
        self.drive += change
        self.rest = current
        drift = guide.current-raw
        self.fast += (drift-self.fast)*(1.-math.exp(-dt/.075))
        sign = np.array([1., -1.])[:, None, None, None]
        drive = 1.6*sign*(drift-self.fast)*self.omega**2-change/dt
        drive -= tangent*np.sum(drive*tangent, axis=-1, keepdims=True)
        drive *= self.amount*np.minimum(1., 2.*guide.flex)
        steps = max(1, math.ceil(dt*120))
        h = dt/steps
        for _ in range(steps):
            force = drive-self.omega**2*self.offset
            force[:, :, 1:-1] += 600.*np.diff(self.offset, n=2, axis=2)
            self.speed = (self.speed+h*force)/(1.+1.36*h*self.omega)
            self.offset += h*self.speed
        delta = self.offset/np.hypot(1., np.linalg.norm(self.offset, axis=-1, keepdims=True)/self.limit)
        flat = delta.reshape(-1, 3)
        move = np.take(np.diff(flat, axis=0), self.left, axis=0)
        move *= guide.alpha[:, None]
        move += np.take(flat, self.left, axis=0)
        move *= self.blend
        offset += move
        if len(ids):
            sample = move[ids]*guide.factor[ids, None]
            self.peak = max(self.peak, float(np.linalg.norm(sample, axis=1).max()))
