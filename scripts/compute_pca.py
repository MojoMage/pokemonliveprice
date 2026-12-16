#!/usr/bin/env python3
"""One-off: computes data/visual-pca.bin, the 24 directions along which card fingerprints
differ most. The scanner uses them for its fast first pass over all ~20,000 cards.

The file only needs recomputing if the fingerprint format in js/core/visual.js changes
(new cards do not require it). Needs numpy:  python3 scripts/compute_pca.py
"""
import json
import pathlib
import numpy as np

ROOT = pathlib.Path(__file__).resolve().parent.parent / "data"
YW, YH, CW, CH = 12, 16, 6, 8
ids = json.loads((ROOT / "visual-pack.json").read_text())["ids"]
pack = np.fromfile(ROOT / "visual-pack.bin", dtype=np.uint8).reshape(len(ids), 288).astype(np.float64)


def unit(x, weight, centre):
    if centre:
        x = x - x.mean(axis=1, keepdims=True)
    return weight * x / np.maximum(np.linalg.norm(x, axis=1, keepdims=True), 1e-9)


# Same descriptor as fineDescriptor() in js/core/visual.js
grid = pack[:, :192].reshape(-1, YH, YW)
dx = (grid[:, :, 1:] - grid[:, :, :-1]).reshape(len(ids), -1)
dy = (grid[:, 1:, :] - grid[:, :-1, :]).reshape(len(ids), -1)
desc = np.concatenate([unit(np.concatenate([dx, dy], axis=1), 0.8, False), unit(pack[:, 192:240], 0.42, True), unit(pack[:, 240:], 0.42, True)], axis=1)
desc = unit(desc, 1.0, False)

mean = desc.mean(axis=0)
centred = desc - mean
values, vectors = np.linalg.eigh(centred.T @ centred / len(centred))
basis = vectors[:, np.argsort(-values)[:24]].T
np.concatenate([mean.astype("<f4"), basis.astype("<f4").ravel()]).tofile(ROOT / "visual-pca.bin")
print(f"wrote visual-pca.bin from {len(ids)} cards")
