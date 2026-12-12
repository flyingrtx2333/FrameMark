"""Fit the scene-linear kernel predictor on aligned Cycles EXR sequences.

Run in Blender with --python fit-stage-reconstruction.py -- 10 low/exr high/exr [...]
Supply the sample cap and two EXR directories containing manifest.json per shot.
Only print candidate coefficients. Installing a new model is a separate step.
"""
import json
from pathlib import Path
import sys

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'desktop'/'stage'))
from neural import features, read_frame
from reconstruction import read_planes


def examples(low, reference, budget, rng):
    a, b = [json.loads((root/'manifest.json').read_text('utf8')) for root in (low, reference)]
    size = a['resolution']
    if size != b['resolution'] or len(a['frames']) != len(b['frames']):
        raise ValueError('训练序列的帧数和分辨率必须一致')
    counts = 'ViewLayer.Debug Sample Count.X' in a['channels']
    old = camera = last = None
    for item, target in zip(a['frames'], b['frames']):
        index = item['index']
        if index != target['index'] or item['camera'] != target['camera']:
            raise ValueError('训练镜头未对齐')
        name = 'frame-%06d.exr' % (index+1)
        current = read_frame(low/name, size, counts)
        if old is not None and camera == item['camera'] and index == last+1:
            truth = read_planes(reference/name, size, ['Combined.'+c for c in 'RGB'])
            x, bases, scale = features(current, old, 0, budget)
            valid = np.flatnonzero(x[0] > .05)
            if valid.size:
                selected = rng.choice(valid, min(valid.size, 14336), replace=False)
                delta = ((truth-current[11:14])/scale).clip(-.25, .25)
                yield (x.reshape(len(x), -1)[:, selected], np.stack(bases).reshape(3, 3, -1)[:, :, selected],
                       delta.reshape(3, -1)[:, selected])
        old, camera, last = current, item['camera'], index


def fit(data, rng):
    # Minimize a smooth absolute RGB error with Adam. Each predicted scalar
    # combines a whole RGB candidate, not three unrelated channel estimates.
    inputs, kernels, truth = [np.ascontiguousarray(np.concatenate(v, axis=-1)) for v in zip(*data)]
    weights = [rng.normal(0, .21, (12, len(inputs))).astype('f'), np.full((12, 1), .1, 'f'),
               rng.normal(0, .21, (3, 12)).astype('f'), np.array([[-.8], [.4], [-.75]], 'f')]
    gain = np.array([[.5], [.65], [1.]], 'f')
    bias = np.array([[0.], [0.], [-.25]], 'f')
    mean, square = [0]*4, [0]*4
    step = 0
    for epoch in range(32):
        order = rng.permutation(inputs.shape[1])
        for start in range(0, len(order), 2048):
            idx = order[start:start+2048]
            x, candidates, y = inputs[:, idx], kernels[:, :, idx], truth[:, idx]
            first, b1, second, b2 = weights
            hidden = np.maximum(first @ x+b1, 0)
            g = 1/(1+np.exp(-np.clip(second @ hidden+b2, -30, 30)))
            error = ((g*gain+bias)[:, None, :]*candidates).sum(axis=0)-y
            slope = error/np.sqrt(error*error+.0004)
            dz = (slope[None, :, :]*candidates).sum(axis=1)*gain*g*(1-g)/len(idx)
            dh = (second.T @ dz)*(hidden > 0)
            step += 1
            gradients = dh @ x.T, dh.sum(axis=1, keepdims=True), dz @ hidden.T, dz.sum(axis=1, keepdims=True)
            for k, d in enumerate(gradients):
                mean[k] = .9*mean[k]+.1*d
                square[k] = .999*square[k]+.001*d*d
                rate = .008 if epoch < 20 else .002
                weights[k] -= rate*(mean[k]/(1-.9**step))/(np.sqrt(square[k]/(1-.999**step))+1.e-8)
    return weights


if __name__ == '__main__':
    args = sys.argv[sys.argv.index('--')+1:]
    if not args or len(args) % 3:
        raise ValueError('每组参数需指定低采样上限、低采样目录和高采样目录')
    random = np.random.default_rng(763)
    training = []
    for i in range(0, len(args), 3):
        budget = int(args[i])
        training.extend(examples(Path(args[i+1]), Path(args[i+2]), budget, random))
    if not training:
        raise ValueError('没有可用的相邻帧')
    for key, matrix in zip(('L1', 'B1', 'L2', 'B2'), fit(training, random)):
        print(key, '= np.array([')
        for row in matrix:
            print('    ['+', '.join('%.6f' % value for value in row)+'],')
        print('], dtype=np.float32)')
