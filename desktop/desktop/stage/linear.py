"""Finite, non-recursive linear HDR history. No display transforms or clipping."""
from concurrent.futures import ThreadPoolExecutor
import os

import numpy as np


def box(x, r):
    for axis in (0, 1):
        pads = [(0, 0)] * x.ndim
        pads[axis] = (r + 1, r)
        s = np.pad(x, pads, mode='edge').cumsum(axis, dtype=np.float64)
        n = 2 * r + 1
        s = s.swapaxes(0, axis)
        x = ((s[n:] - s[:-n]) / n).swapaxes(0, axis).astype(np.float32)
    return x


def reconstruct(current, neighbours, revision=2):
    if revision not in (1, 2):
        raise ValueError('未知的时域重建版本')
    guarded = revision == 2
    if guarded:
        gain = np.array([1.18, 1.15, 1., .52], dtype=np.float32)
        rejection, coherence, penalty = 3.6, 1.2, .09
    else:
        # The original weights are part of a published take's image identity.
        gain = np.array([.93, .82, .51, .45], dtype=np.float32)
        rejection, coherence, penalty = 3, 3, 1
    # planes: z, normal xyz, motion xyzw, material rgb, diffuse/residual,
    # glossy, transmission, volume. Neighbours always contain spatial data.
    ray, spatial = current
    guided = ray.shape[2] == 14
    lobes = 1 if guided else 4
    if guided:
        if not guarded:
            raise ValueError('轻量 HDR 需要第二版线性重建')
        gain = gain[:1]
    h, w = spatial.shape[:2]
    result = spatial.copy()
    x = np.arange(w, dtype=np.float32)

    def stripe(y):
        coverage = [0, 0]
        end = min(h, y+96)
        lo, hi = max(0, y-4), min(h, end+4)
        core = slice(y-lo, end-lo)
        here = ray[lo:hi]
        z = here[:, :, 0]
        light = here[:, :, 11:].reshape(hi-lo, w, lobes, 3)
        total = light.sum(2)
        lum = total.mean(2)
        sigma = np.sqrt(np.maximum(0, box(lum**2, 2)-box(lum, 2)**2))
        strength = spatial[lo:hi].max(2)
        if guided:
            # One lobe has no transmission mask. Admit low-light history
            # with a tighter absolute bound and a continuous albedo penalty.
            scale = .004 + .35*np.abs(lum) + np.minimum(.66*sigma, .13*np.abs(lum)+.006)
            chroma = strength-spatial[lo:hi].min(2)
            gate = np.clip((1.35-strength)*3, 0, 1) * np.clip((.32-chroma)*10, 0, 1)
        elif guarded:
            scale = .025 + .33*np.abs(lum) + np.minimum(.65*sigma, .14*np.abs(lum)+.025)
            chroma = strength-spatial[lo:hi].min(2)
            trans = np.clip(np.abs(light[:, :, 2]).max(2)*120, 0, 1)
            # First-surface vectors cannot describe all refracted paths.
            confidence = .72-.19*trans
            gate = np.clip((1.35-strength)*3, 0, 1) * np.clip((.32-chroma)*10, 0, 1)
            reflective = np.maximum(trans, np.clip((strength-.112)*14, 0, 1))
            gate *= reflective
            # Admit only symmetric, low-variance changes in flat shadows.
            shade = (1-reflective) * np.clip((.14-strength)*36, 0, 1)
            shadow = np.zeros_like(total)
            worst = np.zeros_like(lum)
            smooth = shade > 0
            variance = np.maximum(0, box(total**2, 2)-box(total, 2)**2).max(2)
        else:
            scale = .008 + .19*np.abs(lum) + np.minimum(.5*sigma, .12*np.abs(lum)+.02)
            gate = np.clip((1.8-strength)*2, 0, 1)
        delta = np.zeros_like(light)
        weights = np.ones_like(light[:, :, :, :1])
        for side, other in enumerate(neighbours):
            if other is None:
                if guarded and not guided:
                    smooth[:] = False
                continue
            offset = 4 + 2*side
            dx, dy = here[:, :, offset:offset+2].transpose(2, 0, 1)
            u = x + dx * (1-2*side)
            v = np.arange(lo, hi, dtype=np.float32)[:, None] - dy * (1-2*side)
            valid = (z > 0) & (z < 1e8) & (u >= 0) & (v >= 0) & (u < w-1) & (v < h-1)
            u, v = np.where(valid, u, 0), np.where(valid, v, 0)
            ref = other[(v+.5).astype(np.int32), (u+.5).astype(np.int32), :11]
            vx, vy = ref[:, :, 10-offset:12-offset].transpose(2, 0, 1)
            # The albedo guide can describe a different object behind the glass.
            # Keep depth, normal and flow rejection on the visible surface.
            albedo = np.abs(ref[:, :, 8:11]-here[:, :, 8:11]).max(2)
            tolerance = .32 if guided else (.16 + .65*trans if guarded else .16)
            valid &= ((np.abs(ref[:, :, 0]-z) < .025*z + .0002)
                      & ((ref[:, :, 1:4]*here[:, :, 1:4]).sum(2) > .94)
                      & ((dx-vx)**2 + (dy-vy)**2 < 1.4)
                      & (albedo < tolerance))
            ix, iy = u.astype(np.int32), v.astype(np.int32)
            fx, fy = u-ix.astype(np.float32), v-iy.astype(np.float32)
            moved = np.zeros_like(here[:, :, 11:])
            for oy, wy in ((0, 1-fy), (1, fy)):
                for ox, wx in ((0, 1-fx), (1, fx)):
                    moved += other[iy+oy, ix+ox, 11:] * (wx*wy)[:, :, None]
            diff = moved.reshape(light.shape) - light
            change = diff.sum(2)
            magnitude = np.abs(change).max(2)
            if guarded and not guided:
                smooth &= valid
                worst = np.maximum(worst, magnitude)
                shadow += change
            valid &= magnitude < scale*rejection
            # Reject coherent changes in illumination and rapid specular motion.
            mean = box(change * valid[:, :, None], 3)
            trust = valid / (1 + (np.abs(mean).max(2) / scale * coherence)**2)
            # Never move a saturated red, blue or neutral specular core.
            if guided:
                trust *= gate / (1+1.6*albedo)
            else:
                trust *= (gate / (1+2*albedo*trans)) if guarded else gate
            err = np.abs(diff).max(3) / (scale[:, :, None] + .2*np.abs(light).max(3))
            weight = (trust[:, :, None] * gain / (1 + penalty*err**2))[:, :, :, None]
            delta += weight * diff
            weights += weight
            coverage[side] = int(valid[core].sum())
        update = (delta[core] / weights[core]).sum(2)
        if guided:
            update *= .72
        elif guarded:
            stability = .24 * shade * smooth / (1+variance/.0016**2+(worst/.004)**2)
            update = update * confidence[core, :, None] + shadow[core]*stability[core, :, None]
        result[y:end] += update
        return coverage

    # Each stripe reads its own halo and writes disjoint core rows. Preserve
    # the summation order inside the filters, even at stripe boundaries.
    offsets = range(0, h, 96)
    workers = min(len(offsets), max(1, (os.cpu_count() or 1)//2), max(1, 4096//w), 4)
    with ThreadPoolExecutor(max_workers=workers) as pool:
        counts = list(pool.map(stripe, offsets))
    return result, [sum(side)/(h*w) for side in zip(*counts)]
