"""Package all meshes and material images from the original WebGL delivery."""

import argparse
import base64
import hashlib
from io import BytesIO
import json
from pathlib import Path
import shutil
import tempfile

import numpy as np
from PIL import Image

from pack_worlds import Bundle, mesh_arrays, mesh_data, read_pack


CHUNK_SIZE = 1536 * 1024
BATCH_SIZE = 18 * 1024 * 1024
REGION_TRIANGLES = 120_000
WORLDS = ("hall", "park", "underwater", "winter")
WINTER_ROLES = {"rime", "snow"}


def asset_path(output, name):
    return {"file": f"models/original/{name}", "bytes": (output / name).stat().st_size}


def texture(output, content):
    with Image.open(BytesIO(content)) as image:
        width, height = image.size
        extension = {"PNG": "png", "JPEG": "jpg"}[image.format]
    stamp = hashlib.sha256(content).hexdigest()[:20]
    path = f"textures/{stamp}.{extension}"
    (output / path).write_bytes(content)
    return {**asset_path(output, path), "width": width, "height": height}


def regions(verts, indices, transforms):
    if len(transforms) != 1 or len(indices) <= REGION_TRIANGLES * 3:
        yield verts, indices
        return

    # Each cell keeps the input triangles and all their original vertex attributes.
    # Duplicating a shared vertex at a cell boundary allows independent visibility tests.
    tris = indices.reshape(-1, 3)
    centers = verts["p"][tris].mean(axis=1)
    cells = [np.arange(len(tris), dtype=np.int32)]
    while cells:
        ids = cells.pop()
        if len(ids) <= REGION_TRIANGLES:
            subset = tris[np.sort(ids)].ravel()
            vertices, remapped = np.unique(subset, return_inverse=True)
            yield verts[vertices], remapped
            continue

        points = centers[ids]
        axis = int(np.ptp(points, axis=0).argmax())
        half = len(ids) // 2
        order = np.argpartition(points[:, axis], half)
        cells.extend((ids[order[half:]], ids[order[:half]]))


def world_bounds(vertices, transforms):
    if len(transforms) != 1:
        return None
    lo = vertices["p"].min(axis=0)
    hi = vertices["p"].max(axis=0)
    transform = transforms[0]
    center = transform[:3, :3] @ ((lo + hi) * .5) + transform[:3, 3]
    extent = np.abs(transform[:3, :3]) @ ((hi - lo) * .5)
    return [(center - extent).tolist(), (center + extent).tolist()]


class Model:
    def __init__(self, name, output):
        self.name = name
        self.output = output
        self.batch = Bundle(output, original=True)
        self.meshes = []
        self.textures = {}
        self.triangles = 0

    def add(self, verts, indices, transforms, part):
        for vertices, local_indices in regions(verts, indices, transforms):
            raw_size = vertices.nbytes + local_indices.size * 4 + transforms.nbytes
            if self.batch.parts and len(self.batch.payload) + raw_size > BATCH_SIZE:
                self.flush()
            self.batch.add(vertices, local_indices, transforms, part["center"], part["mat"],
                           world_bounds(vertices, transforms))
        self.triangles += len(indices) * len(transforms) // 3

    def flush(self):
        if not self.batch.parts:
            return
        content = self.batch.compress()
        stamp = hashlib.sha256(content).hexdigest()[:20]
        folder = f"{self.name}-{stamp}"
        (self.output / folder).mkdir()
        files = []
        for index, start in enumerate(range(0, len(content), CHUNK_SIZE)):
            name = f"{folder}/{index:02}.bin"
            (self.output / name).write_bytes(content[start:start + CHUNK_SIZE])
            files.append(asset_path(self.output, name))
        self.meshes.append(files)
        self.batch = Bundle(self.output, original=True)

    def layout(self):
        self.flush()
        mesh_bytes = sum(asset["bytes"] for mesh in self.meshes for asset in mesh)
        print(f"{self.name}  {self.triangles:,} triangles  {len(self.meshes)} batches  {mesh_bytes:,} bytes", flush=True)
        return {"meshes": self.meshes, "textures": self.textures, "triangles": self.triangles}


def assemble(project, output):
    (output / "textures").mkdir()
    models = {name: Model(name, output) for name in WORLDS}
    for name in WORLDS[:-1]:
        print(f"Reading {name}", flush=True)
        packed = read_pack(project / "交互展示" / f"{name}-geometry.js")
        with mesh_data(packed) as data:
            for part in packed["parts"]:
                material = part["mat"]
                model = models["winter" if name == "park" and material.get("seasonRole") in WINTER_ROLES else name]
                for channel in ("diff", "mask"):
                    key = material.get(channel)
                    if key and key not in model.textures:
                        content = base64.b64decode(packed["textures"][key].split(",", 1)[1])
                        model.textures[key] = {**texture(output, content), "mask": channel == "mask"}
                model.add(*mesh_arrays(data, part), part)

    # These are the same two images used by the Blender surface shader.
    folders = sorted((project / "材质贴图").glob("[0-9][0-9]_*"))
    if len(folders) != 9:
        raise ValueError("Expected nine original surface patterns")
    patterns = [[texture(output, (folder / filename).read_bytes())
                 for filename in ("Color-Modulation-sRGB.png", "Height-linear.png")] for folder in folders]
    sky = texture(output, (project / "制作源文件" / "会馆天光.jpg").read_bytes())
    edition = {"models": {name: model.layout() for name, model in models.items()}, "patterns": patterns, "sky": sky}
    assets = {item["file"]: item["bytes"] for model in edition["models"].values()
              for item in (*[file for mesh in model["meshes"] for file in mesh], *model["textures"].values())}
    assets.update((item["file"], item["bytes"]) for pair in patterns for item in pair)
    assets[sky["file"]] = sky["bytes"]
    edition["bytes"] = sum(assets.values())
    edition["id"] = hashlib.sha256(json.dumps(edition, sort_keys=True).encode()).hexdigest()[:20]
    print(f"Original edition: {edition['bytes']:,} bytes from {len(assets)} files", flush=True)
    return edition


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("project", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    scene_data = args.output / "assets/scene-data.js"
    spec = json.loads(scene_data.read_text(encoding="utf-8").split("=", 1)[1].strip().rstrip(";"))
    models = args.output / "models"
    with tempfile.TemporaryDirectory(prefix="longyou-original-", dir=models) as temporary:
        original_dir = Path(temporary) / "original"
        original_dir.mkdir()
        spec["original"] = assemble(args.project, original_dir)
        published = models / "original"
        if published.exists():
            shutil.rmtree(published)
        original_dir.replace(published)
    scene_data.write_text("window.LONGYOU_WORLD="+json.dumps(spec, ensure_ascii=False, separators=(",", ":"))+";\n",
                          encoding="utf-8")


if __name__ == "__main__":
    main()
