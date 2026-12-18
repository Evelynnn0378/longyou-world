"""Generate the lightweight GitHub Pages meshes and gallery from the local delivery."""

import argparse
import base64
from collections import Counter
from contextlib import contextmanager
import ctypes
import hashlib
from io import BytesIO
import json
import mmap
from pathlib import Path
import re
import shutil
import struct
import tempfile
import zlib

import numpy as np
from PIL import Image


MESH_VERTEX = np.dtype([("p", "<f4", 3), ("n", "i1", 4), ("uv", "<f4", 2)])
WEB_VERTEX = np.dtype([("p", "<u2", 3), ("n", "i1", 4), ("uv", "<u2", 2)])
IDENTITY = np.eye(4, dtype=np.float32)[None, :, :]
CHUNK_BYTES = 192 * 1024

BUDGET = {
    "hall": {"plant": 18500, "building": 102000},
    "park": {"building": 48000, "bark": 25000, "twig": 44000, "grass": 3300, "ground": 5300},
    "underwater": {"building": 57500},
}


def options():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("project", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--simplifier", required=True, type=Path)
    parser.add_argument("--canopies", required=True, type=Path)
    parser.add_argument("--worlds", nargs="+", choices=list(BUDGET), default=list(BUDGET))
    parser.add_argument("--skip-gallery", action="store_true")
    return parser.parse_args()


def compact_mesh(reduce, vertices, indices, goal, error, preserve, use_uv):
    compact = np.empty(len(vertices), MESH_VERTEX)
    reordered = np.empty(len(indices), dtype=np.uint32)
    total = ctypes.c_size_t(0)
    count = reduce(compact.ctypes.data, reordered.ctypes.data, ctypes.byref(total),
                   vertices.ctypes.data, len(vertices), indices.ctypes.data, len(indices),
                   goal, error, preserve, use_uv)
    return compact[:count], reordered[:total.value]


def read_pack(path):
    document = path.read_text(encoding="utf-8")
    packed = json.loads(document.split("=", 2)[2].strip().rstrip(";"))
    del document
    return packed


@contextmanager
def mesh_data(packed):
    with tempfile.TemporaryFile() as raw:
        decoder = zlib.decompressobj()
        for text in packed.pop("chunks"):
            raw.write(decoder.decompress(base64.b64decode(text)))
        raw.write(decoder.flush())
        if raw.tell() != packed["bytes"] or not decoder.eof:
            raise ValueError("Incomplete source geometry")
        raw.flush()
        with mmap.mmap(raw.fileno(), 0, access=mmap.ACCESS_READ) as data:
            yield data


def mesh_arrays(data, part):
    verts = np.frombuffer(data, MESH_VERTEX,
                          count=(part["index"]-part["vertex"])//MESH_VERTEX.itemsize, offset=part["vertex"])
    indices = np.frombuffer(data, "<u4", count=part["count"], offset=part["index"])
    transforms = np.frombuffer(data, "<f4", count=part["repeat"]*16, offset=part["instance"])
    return verts, indices, transforms.reshape((-1, 4, 4)).transpose((0, 2, 1))


def part_class(world, part):
    mat = part["mat"]
    if world=="park":
        role=mat.get("seasonRole")
        return role if role in {"canopy","leaf","rime","twig","bark","grass","ground"} else "building"
    if world=="hall" and (mat["pattern"]==8 or mat["name"]=="湖岸老木树皮"):
        return "plant"
    return "building"


def triangle_targets(world, parts):
    weights = Counter()
    for part in parts:
        key = part_class(world, part)
        if key in BUDGET[world]:
            weights[key] += (part["count"] * part["repeat"] / 3)**.60
    for part in parts:
        key = part_class(world, part)
        if key not in weights:
            yield 0
            continue
        count, repeat = part["count"] // 3, part["repeat"]
        share = (count * repeat)**.60 / weights[key]
        yield min(count, max(20, round(BUDGET[world][key] * share / repeat)))


def quantize(values):
    start = np.min(values, axis=0)
    span = np.max(values, axis=0) - start
    units = np.maximum(span, 1.e-9)
    coords = np.clip(np.rint((values - start) / units * 65535), 0, 65535).astype(np.uint16)
    return coords, start.tolist(), span.tolist()


def write_chunks(output, slug, content):
    stamp = hashlib.sha256(content).hexdigest()[:12]
    name = f"{slug}-{stamp}"
    folder = output/name
    folder.mkdir(parents=True, exist_ok=True)
    files = []
    for index, start in enumerate(range(0, len(content), CHUNK_BYTES)):
        chunk = content[start:start+CHUNK_BYTES]
        filename = f"{index:02}.bin"
        (folder/filename).write_bytes(chunk)
        files.append({"file":f"models/{name}/{filename}", "bytes":len(chunk)})
    for previous in output.glob(slug+"-*"):
        if previous != folder and previous.is_dir():
            shutil.rmtree(previous)
    return {"key":f"models/{name}/bundle", "bytes":len(content), "files":files}


class Bundle:
    def __init__(self, output, original=False):
        self.output = output
        self.original = original
        self.parts = []
        self.payload = bytearray()
        self.textures = {}

    def put(self, data):
        self.payload.extend(bytes((-len(self.payload)) % 4))
        start = len(self.payload)
        rows = np.ascontiguousarray(data).view(np.uint8).reshape(len(data), -1)
        delta = rows.copy()
        np.subtract(rows[1:], rows[:-1], out=delta[1:])
        self.payload.extend(delta.T.copy().tobytes())
        return start

    def add(self, verts, indices, transforms, center, material, bounds=None):
        if self.original:
            record = verts
            layout = {} if bounds is None else {"bounds": bounds}
        else:
            record = np.empty(len(verts), WEB_VERTEX)
            record["p"], origin, extent = quantize(verts["p"])
            record["n"] = verts["n"]
            record["uv"], uv_origin, uv_extent = quantize(verts["uv"])
            layout = {"positionOrigin": origin, "positionExtent": extent,
                      "uvOrigin": uv_origin, "uvExtent": uv_extent}
        index = indices.astype("<u2" if len(verts)<=65536 else "<u4")
        self.parts.append({
            "vertex": self.put(record), "vertexCount":len(record), "index": self.put(index),
            "instance": self.put(transforms.astype("<f4").transpose(0, 2, 1)),
            "count": len(indices), "repeat": len(transforms), "center": center,
            "indexBytes": index.dtype.itemsize, "mat": material, **layout,
        })

    def texture_images(self, images):
        alpha = {b["mat"]["mask"] for b in self.parts if "mask" in b["mat"]}
        keys = alpha | {b["mat"]["diff"] for b in self.parts if "diff" in b["mat"]}
        folder = self.output / "textures"
        folder.mkdir(parents=True, exist_ok=True)
        for key in sorted(keys):
            data = base64.b64decode(images[key].split(",", 1)[1])
            with Image.open(BytesIO(data)) as source:
                image = source.convert("L" if key in alpha else "RGB")
                limit = 768 if key in alpha else 512
                image.thumbnail((limit, limit), Image.Resampling.LANCZOS)
                output = BytesIO()
                image.save(output, "WEBP", quality=78 if key in alpha else 67, method=5)
                content = output.getvalue()
            filename = hashlib.sha256(content).hexdigest()[:17] + ".webp"
            (folder / filename).write_bytes(content)
            self.textures[key] = {"url": "models/textures/" + filename, "mask": key in alpha}

    def compress(self):
        info = {"parts": self.parts, "textures": self.textures, "bytes":len(self.payload)}
        if self.original:
            info["original"] = True
        header = json.dumps(info, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        compressed = zlib.compressobj(9)
        return (compressed.compress(b"LYP2" + struct.pack("<I", len(header)) + header)
                + compressed.compress(self.payload) + compressed.flush())

    def save(self, slug):
        content = self.compress()
        roles = Counter()
        for part in self.parts:
            roles[part["mat"].get("seasonRole") or "static"] += part["count"] * part["repeat"] // 3
        print(f"{slug}: {len(content):,} bytes, {len(self.parts)} draw groups, {dict(roles)}", flush=True)
        return write_chunks(self.output, slug, content)


def canopy_card(style, frozen):
    gutter = 8.5 / 640
    root_x, root_y = (.52, .936) if frozen else ((.48,.934),(.48,.943),(.55,.931),(.46,.938))[style]
    uv = np.asarray([(x, y) for y in (root_y, .505, .032) for x in (.018, .982)], dtype=np.float32)
    distance = (root_y - uv[:, 1]) / (root_y - .075)
    verts = np.zeros(len(uv), dtype=MESH_VERTEX)
    verts["p"] = np.column_stack((uv[:, 0]-root_x, distance, .055*distance**2))
    verts["n"][:, 2] = 127
    verts["n"][:, 3] = (-127, -127, 31, 31, 72, 72) if not frozen else (-127,)*6
    verts["uv"][:, 0] = (style % 2 + gutter + uv[:, 0]*(1-2*gutter))*.5
    verts["uv"][:, 1] = (1 - style // 2 + gutter + (1-uv[:, 1])*(1-2*gutter))*.5
    indices = np.asarray((0, 1, 3, 0, 3, 2, 2, 3, 5, 2, 5, 4), dtype=np.uint32)
    return verts, indices


def add_canopies(bundle, winter, source, matrices):
    palette = {b["mat"]["seasonBand"]:b["mat"] for b in source
               if b["mat"].get("seasonRole")=="canopy" and b["mat"].get("mask")}
    rime = next(b["mat"] for b in source if "沿枝银白雾凇" in b["mat"]["name"])
    for key in sorted(matrices.files):
        role, style, tone = key.split("-")
        style, tone = int(style), int(tone)
        frozen = role=="rime"
        mat = rime if frozen else palette[tone]
        verts, indices = canopy_card(style, frozen)
        frames = matrices[key]
        (winter if frozen else bundle).add(
            verts, indices, frames, frames[:, :3, 3].mean(axis=0).tolist(), mat)


def make_world(source, slug, output, reduce, canopies):
    print(f"Reading {slug}", flush=True)
    packed = read_pack(source)
    bundle = Bundle(output)
    with mesh_data(packed) as data:
        for part, goal in zip(packed["parts"], triangle_targets(slug, packed["parts"])):
            if not goal:
                continue
            verts, indices, transforms = mesh_arrays(data, part)
            key, mat = part_class(slug, part), part["mat"]
            preserve = key == "building"
            error = .18 if preserve else .084 if key in ("plant", "twig", "grass") else .047
            if (mat.get("movement") == "lift" or mat["name"].startswith("城南 · ") or mat["name"].startswith("观景") or
                    mat["alpha"] < .999 or (preserve and mat.get("diff"))):
                goal = part["count"] // 3
            # Keep narrow rails and posts under the finials, even in the light pack.
            if slug == "hall" and mat["name"].startswith(("深墨青梁柱", "紫檀色包边木", "老木露端", "旧木暖灰")):
                goal = part["count"] // 3
            if slug == "hall" and mat["name"].startswith(("青绿梁枋与格子栏芯", "青铜绿勾边与龙骨")):
                error = .038
            selected, index = compact_mesh(reduce, verts, indices, goal, error, preserve, bool(mat.get("diff")))
            bundle.add(selected, index, transforms, part["center"], part["mat"])
            del verts, indices, transforms
    if slug=="park":
        winter = Bundle(output)
        with np.load(canopies) as frames:
            add_canopies(bundle, winter, packed["parts"], frames)
        winter.texture_images(packed["textures"])
        bonus = {"winter":winter.save("winter")}
    else:
        bonus = {}
    bundle.texture_images(packed["textures"])
    return {slug:bundle.save(slug), **bonus}


def manifest(project):
    source = (project/"交互展示/scene-data.js").read_text(encoding="utf-8")
    return json.loads(source.split("=", 1)[1].strip().rstrip(";"))


def make_gallery(project, output):
    meta = manifest(project)
    gallery = project/meta["gallery"]
    views = {}
    for slug in BUDGET:
        world = meta[slug]
        for group in ("views", "sheets", "seasonalViews"):
            views.update((v["id"], v["file"]) for v in world.get(group,[]))
        views.update((v["id"],v["file"]) for v in world.get("cityRoom",{}).get("views",[]))
    for folder, size, quality in (("preview", 384, 68), ("gallery", 1200, 76)):
        (output/folder).mkdir(parents=True, exist_ok=True)
        for key, relative in views.items():
            with Image.open(gallery/relative) as original:
                image = original.convert("RGB")
                image.thumbnail((size, size), Image.Resampling.LANCZOS)
                image.save(output/folder/f"{key}.webp", "WEBP", quality=quality, method=4)
    print(f"Prepared {len(views)} preview and gallery images", flush=True)


def main():
    args = options()
    kernel = ctypes.CDLL(str(args.simplifier)).reduce_mesh
    kernel.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.POINTER(ctypes.c_size_t),
                       ctypes.c_void_p, ctypes.c_size_t, ctypes.c_void_p, ctypes.c_size_t,
                       ctypes.c_size_t, ctypes.c_float, ctypes.c_int, ctypes.c_int]
    kernel.restype = ctypes.c_size_t
    model_folder = args.output/"models"
    model_folder.mkdir(parents=True, exist_ok=True)
    scene_manifest = args.output/"assets/scene-data.js"
    spec = manifest(args.project)
    previous = (json.loads(scene_manifest.read_text(encoding="utf-8").split("=", 1)[1].strip().rstrip(";"))
                if scene_manifest.is_file() else {})
    packs = previous.get("packs", {})
    for world in args.worlds:
        packs.update(make_world(args.project/"交互展示"/f"{world}-geometry.js",world,model_folder,kernel,args.canopies))
    spec["packs"] = packs
    if "original" in previous:
        spec["original"] = previous["original"]
    scene_manifest.parent.mkdir(parents=True, exist_ok=True)
    scene_manifest.write_text("window.LONGYOU_WORLD="+json.dumps(spec,ensure_ascii=False,separators=(",",":"))+";\n",
                              encoding="utf-8")
    if not args.skip_gallery:
        make_gallery(args.project,args.output)


if __name__ == "__main__":
    main()
