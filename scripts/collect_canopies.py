"""Export a stratified sample of placed leaf and frost attachment frames from Blender."""

from pathlib import Path
import sys
import zlib

import bpy
import numpy as np

args = sys.argv[sys.argv.index("--") + 1:]
destination = Path(args[0])


def normalize(vectors):
    return vectors / np.maximum(1.e-7, np.linalg.norm(vectors, axis=1, keepdims=True))


def cards(obj, winter):
    vertices = np.empty((len(obj.data.vertices), 3), np.float32)
    obj.data.vertices.foreach_get("co", vertices.ravel())
    matrix = np.asarray(obj.matrix_world, dtype=np.float32)
    vertices = vertices @ matrix[:3, :3].T + matrix[:3, 3]
    tags = np.empty(len(vertices), np.int32)
    obj.data.attributes["park_component"].data.foreach_get("value", tags)
    _, counts = np.unique(tags, return_counts=True)
    stride = int(counts[0])
    assert np.all(counts == stride) and np.all(tags[1:] >= tags[:-1])
    assert stride in ((18,) if winter else (24, 36)), (obj.name, stride)
    points = vertices.reshape(len(counts), 2, stride // 2, 3).mean(axis=1)
    middle = 1 if winter else 4
    origin = points[:, middle]
    axial = points[:, -2] - origin
    side = points[:, middle + 1] - points[:, middle - 1]

    rng = np.random.default_rng(zlib.crc32(obj.name.encode("utf-8")))
    # Even spacing keeps both the high crown and the little low lateral boughs.
    spacing = 1.36 if obj.get("tree_detail") == "background" else 1.63
    cells = np.floor(origin / spacing).astype(np.int32)
    order = rng.permutation(len(origin))
    _, first = np.unique(cells[order], axis=0, return_index=True)
    outer = order[first]
    target = max(10, round(len(origin) * (.136 if winter else .148)))
    if len(outer) >= target:
        take = rng.choice(outer, target, replace=False)
    else:
        remaining = np.setdiff1d(order, outer)
        take = np.r_[outer, rng.choice(remaining, min(target - len(outer), len(remaining)), replace=False)]

    origin, axial, side = origin[take], axial[take], side[take]
    tangent = normalize(axial)
    lateral = normalize(side - tangent * np.sum(side * tangent, axis=1, keepdims=True))
    lift = np.cross(lateral, tangent)
    wider = rng.uniform(1.62, 2.04, (len(take), 1))
    lateral *= np.clip(np.linalg.norm(side, axis=1, keepdims=True) / .95 * wider, .29, 4.8)
    axial *= rng.uniform(1.50, 1.95, (len(take), 1))
    transforms = np.tile(np.eye(4, dtype=np.float32), (len(take), 1, 1))
    transforms[:, :3, 0] = lateral
    transforms[:, :3, 1] = axial
    transforms[:, :3, 2] = lift
    transforms[:, :3, 3] = origin
    styles = rng.integers(0, 4, len(take))
    bands = rng.choice((0, 1, 2, 3), len(take), p=(.18, .3, .36, .16))
    return transforms, styles, bands


groups = {}
for winter, scene_name in ((False, "风息公园"), (True, "风息公园 · 冬")):
    scene = bpy.data.scenes[scene_name]
    bpy.context.window.scene = scene
    bpy.context.view_layer.update()
    for obj in scene.objects:
        if obj.type != "MESH" or obj.hide_render:
            continue
        if winter and not obj.get("附枝雾凇"):
            continue
        if not winter and not (obj.get("tree_part") in ("veil", "upper_veil") and
                               any(slot.material.get("attached_crown_mask") for slot in obj.material_slots)):
            continue
        transforms, styles, bands = cards(obj, winter)
        if winter:
            bands[:] = 2
        for style, band in set(zip(styles, bands)):
            key = f"{'rime' if winter else 'canopy'}-{style}-{band}"
            groups.setdefault(key, []).append(transforms[(styles == style) & (bands == band)])
result = {key: np.concatenate(rows) for key, rows in groups.items()}
assert sum(len(v) for k, v in result.items() if k.startswith("rime")) > 10000
assert sum(len(v) for k, v in result.items() if k.startswith("canopy")) > 10000
np.savez_compressed(destination, **result)
print("Canopy instances", {role: sum(len(v) for k, v in result.items() if k.startswith(role))
                           for role in ("canopy", "rime")}, flush=True)
