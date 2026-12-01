"""Ranks brand icons by how closely their shape matches a reference mark.

Usage: python3 -I compare.py <ref-png> <icons-png-dir> <out-txt> <top-n>

Each image is reduced to its silhouette, cropped to its bounding box and
fitted into a 40 px square. The score is the symmetric chamfer distance
between the two outlines: how far, on average, each pixel of
one shape is from the nearest pixel of the other. Lower is closer. The
reference is also tried mirrored and turned. Wordmark-shaped images, far
wider than the reference, are skipped.
"""
import os
import sys

import numpy as np
from PIL import Image, ImageOps

REF, ICONS, OUT, TOP = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4])
N = 40


def points(path):
    alpha = Image.open(path).convert("RGBA").getchannel("A")
    box = alpha.point(lambda v: 255 if v > 40 else 0).getbbox()
    if not box:
        return None
    w, h = box[2] - box[0], box[3] - box[1]
    if not 0.45 < w / h < 2.2:
        return None
    mask = ImageOps.contain(alpha.crop(box), (N, N))
    canvas = Image.new("L", (N, N), 0)
    canvas.paste(mask, ((N - mask.width) // 2, (N - mask.height) // 2))
    m = np.pad(np.asarray(canvas) > 90, 1)
    inner = m[1:-1, :-2] & m[1:-1, 2:] & m[:-2, 1:-1] & m[2:, 1:-1]
    return m[1:-1, 1:-1] & ~inner


def chamfer(a, b):
    d = np.sqrt(((a[:, None, :] - b[None, :, :]) ** 2).sum(-1))
    return d.min(1).mean() + d.min(0).mean()


base = points(REF)
refs = {"as drawn": base, "mirrored": base[:, ::-1],
        "turned up": np.rot90(base), "turned down": np.rot90(base, 3)}
refs = {k: np.argwhere(v).astype(float) for k, v in refs.items()}

rows = []
for f in sorted(os.listdir(ICONS)):
    grid = points(os.path.join(ICONS, f))
    if grid is None or not grid.any():
        continue
    pts = np.argwhere(grid).astype(float)
    best = min(refs, key=lambda k: chamfer(refs[k], pts))
    rows.append((chamfer(refs[best], pts), f, best))
rows.sort()

with open(OUT, "w") as out:
    for score, f, best in rows[:TOP]:
        out.write(f"{score:.2f} {f} {best.replace(' ', '-')}\n")
print(len(rows), "icons compared; closest", round(rows[0][0], 2), rows[0][1],
      "median", round(rows[len(rows) // 2][0], 2))
