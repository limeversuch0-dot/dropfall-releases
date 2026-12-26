#!/usr/bin/env python3
"""Fetch the CC0 Kenney 3D kits used by Dropfall.

Source: https://github.com/shorepine/kenney (Kenney assets, CC0 1.0).
The script sparse-clones the repository, copies the selected kits under
assets/vendor/kenney/<kit>/ (only *.glb and Textures/), validates every GLB,
and writes assets/model-index.json with semantic model names.

Usage:
  python3 tools/fetch_assets.py            # clone into /tmp and copy
  python3 tools/fetch_assets.py --src DIR  # reuse an existing sparse checkout
"""
from __future__ import annotations

import argparse
import json
import shutil
import struct
import subprocess
import sys
from pathlib import Path

REPO = "https://github.com/shorepine/kenney.git"
DEFAULT_SRC = "/tmp/kenney-src-dropfall"
ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "assets" / "vendor" / "kenney"
INDEX_PATH = ROOT / "assets" / "model-index.json"

KITS = [
    "nature",
    "weapon",
    "blaster",
    "survival",
    "city-suburban",
    "blocky-characters",
    "mini-arena",
    "modular-buildings",
]


def kit_path(rel: str) -> str:
    return f"vendor/kenney/{rel}"


WEAPONS = {
    "pickaxe": kit_path("survival/tool-pickaxe.glb"),
    "pistol": kit_path("weapon/pistol.glb"),
    "smg": kit_path("weapon/uzi.glb"),
    "rifle": kit_path("weapon/machinegun.glb"),
    "shotgun": kit_path("weapon/shotgun.glb"),
    "sniper": kit_path("weapon/sniper.glb"),
    "rocket": kit_path("weapon/rocketlauncher.glb"),
}

WEAPON_ALTERNATIVES = {
    "pistol": [kit_path("weapon/pistolSilencer.glb")],
    "smg": [kit_path("weapon/uziLong.glb"), kit_path("weapon/uzi.glb")],
    "rifle": [kit_path("weapon/machinegun.glb"), kit_path("blaster/blaster-c.glb")],
    "shotgun": [kit_path("weapon/shotgunShort.glb")],
    "sniper": [kit_path("weapon/sniperSand.glb")],
    "rocket": [kit_path("weapon/rocketlauncherModern.glb")],
    "pickaxe": [kit_path("survival/tool-pickaxe-upgraded.glb")],
    "blaster": [kit_path(f"blaster/blaster-{c}.glb") for c in "abcdefghijklmnopqr"],
    "melee": [kit_path("weapon/knife_sharp.glb"), kit_path("mini-arena/weapon-sword.glb")],
}

CHARACTERS = [kit_path(f"blocky-characters/character-{c}.glb") for c in "abcdefghijklmnopqr"] + [
    kit_path("mini-arena/character-soldier.glb"),
]

TREES = [
    "nature/tree_default.glb",
    "nature/tree_default_dark.glb",
    "nature/tree_detailed.glb",
    "nature/tree_detailed_dark.glb",
    "nature/tree_pineTallA.glb",
    "nature/tree_pineTallB.glb",
    "nature/tree_pineRoundA.glb",
    "nature/tree_cone.glb",
    "nature/tree_oak.glb",
    "nature/tree_fat.glb",
    "nature/tree_blocks.glb",
    "nature/tree_palm.glb",
    "nature/tree_plateau.glb",
    "nature/tree_small.glb",
    "nature/tree_tall.glb",
    "nature/tree_thin.glb",
    "survival/tree-autumn.glb",
    "survival/tree-tall.glb",
]
TREES = [kit_path(p) for p in TREES]

ROCKS = [
    "nature/rock_largeA.glb",
    "nature/rock_largeB.glb",
    "nature/rock_largeC.glb",
    "nature/rock_largeD.glb",
    "nature/rock_largeE.glb",
    "nature/rock_largeF.glb",
    "nature/rock_tallA.glb",
    "nature/rock_tallB.glb",
    "nature/rock_tallC.glb",
    "nature/rock_tallD.glb",
    "nature/rock_smallA.glb",
    "nature/rock_smallB.glb",
    "nature/rock_smallC.glb",
    "nature/cliff_rock.glb",
    "nature/cliff_block_rock.glb",
    "nature/cliff_large_rock.glb",
]
ROCKS = [kit_path(p) for p in ROCKS]

BUSHES = [
    "nature/plant_bush.glb",
    "nature/plant_bushLarge.glb",
    "nature/plant_bushDetailed.glb",
    "nature/plant_bushSmall.glb",
    "nature/plant_bushTriangle.glb",
    "nature/grass.glb",
    "nature/grass_large.glb",
    "nature/grass_leafs.glb",
    "nature/flower_redA.glb",
    "nature/flower_yellowA.glb",
    "nature/flower_purpleA.glb",
]
BUSHES = [kit_path(p) for p in BUSHES]

PROPS = [
    "survival/barrel.glb",
    "survival/barrel-open.glb",
    "survival/campfire-pit.glb",
    "survival/campfire-stand.glb",
    "survival/resource-wood.glb",
    "survival/resource-stone.glb",
    "survival/resource-stone-large.glb",
    "survival/resource-planks.glb",
    "survival/metal-panel.glb",
    "survival/structure-metal-wall.glb",
    "nature/tent_detailedClosed.glb",
    "nature/tent_smallClosed.glb",
    "nature/log_stack.glb",
    "nature/log.glb",
    "nature/sign.glb",
    "nature/bridge_stone.glb",
    "mini-arena/column.glb",
    "mini-arena/statue.glb",
    "mini-arena/banner.glb",
    "mini-arena/weapon-rack.glb",
    "mini-arena/trophy.glb",
]
PROPS = [kit_path(p) for p in PROPS]

BUILDINGS = [kit_path(f"city-suburban/building-type-{c}.glb") for c in "abcdefghijklmnopqrst"]

CHESTS = [kit_path("survival/chest.glb"), kit_path("survival/box.glb"), kit_path("blaster/crate-medium.glb")]
CRATES = [
    kit_path("survival/box.glb"),
    kit_path("survival/box-large.glb"),
    kit_path("survival/box-open.glb"),
    kit_path("blaster/crate-small.glb"),
    kit_path("blaster/crate-wide.glb"),
]


def run(cmd: list[str], cwd: Path | None = None) -> None:
    print("+", " ".join(cmd))
    subprocess.run(cmd, cwd=cwd, check=True)


def ensure_clone(src: Path, fresh: bool) -> Path:
    if fresh and src.exists():
        shutil.rmtree(src)
    if not (src / ".git").exists():
        src.parent.mkdir(parents=True, exist_ok=True)
        run(["git", "clone", "--depth", "1", "--filter=blob:none", "--sparse", REPO, str(src)])
    # NOTE: sparse-checkout paths must be directories; root files (LICENSE.txt) are always present.
    run(["git", "sparse-checkout", "set"] + [f"3d/{k}" for k in KITS], cwd=src)
    return src


def read_glb_json(path: Path) -> dict:
    data = path.read_bytes()
    if len(data) < 20:
        raise ValueError("file too short")
    magic, version, _length = struct.unpack("<4sII", data[:12])
    if magic != b"glTF" or version != 2:
        raise ValueError(f"not binary glTF 2.0 (magic={magic!r}, version={version})")
    chunk_len, chunk_type = struct.unpack("<II", data[12:20])
    if chunk_type != 0x4E4F534A:
        raise ValueError("first chunk is not JSON")
    return json.loads(data[20 : 20 + chunk_len].decode("utf-8"))


def copy_kits(src: Path) -> list[Path]:
    copied: list[Path] = []
    if OUT.exists():
        shutil.rmtree(OUT)
    for kit in KITS:
        kit_src = src / "3d" / kit
        if not kit_src.is_dir():
            raise SystemExit(f"missing kit in sparse checkout: {kit_src}")
        kit_out = OUT / kit
        kit_out.mkdir(parents=True, exist_ok=True)
        for glb in sorted(kit_src.glob("*.glb")):
            shutil.copy2(glb, kit_out / glb.name)
            copied.append(kit_out / glb.name)
        tex = kit_src / "Textures"
        if tex.is_dir():
            shutil.copytree(tex, kit_out / "Textures", dirs_exist_ok=True)
            copied.extend(sorted(p for p in (kit_out / "Textures").rglob("*") if p.is_file()))
    return copied


def validate(copied: list[Path]) -> tuple[int, int]:
    glbs = [p for p in copied if p.suffix == ".glb"]
    problems: list[str] = []
    for glb in glbs:
        try:
            doc = read_glb_json(glb)
        except Exception as exc:  # noqa: BLE001
            problems.append(f"{glb.relative_to(OUT)}: {exc}")
            continue
        for image in doc.get("images", []):
            uri = image.get("uri")
            if uri and not uri.startswith("data:"):
                target = glb.parent / uri
                if not target.is_file():
                    problems.append(f"{glb.relative_to(OUT)}: missing texture {uri}")
        for buffer in doc.get("buffers", []):
            uri = buffer.get("uri")
            if uri and not uri.startswith("data:") and not (glb.parent / uri).is_file():
                problems.append(f"{glb.relative_to(OUT)}: missing buffer {uri}")
    if problems:
        print("Validation problems:", file=sys.stderr)
        for line in problems[:40]:
            print("  " + line, file=sys.stderr)
    return len(glbs), len(problems)


def write_index(copied: list[Path]) -> dict:
    present = {str(p.relative_to(ROOT / "assets")).replace("\\", "/") for p in copied}

    def existing(paths: list[str], label: str) -> list[str]:
        good = [p for p in paths if p in present]
        for p in paths:
            if p not in present:
                print(f"warning: {label} path missing: {p}", file=sys.stderr)
        return good

    guns = {k: p for k, p in WEAPONS.items() if p in present}
    index = {
        "license": "CC0-1.0",
        "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
        "credit": "Kenney (www.kenney.nl)",
        "source": REPO,
        "note": "All models are Kenney CC0 assets. No Epic/Fortnite content is used.",
        "characters": existing(CHARACTERS, "characters"),
        "trees": existing(TREES, "trees"),
        "rocks": existing(ROCKS, "rocks"),
        "bushes": existing(BUSHES, "bushes"),
        "props": existing(PROPS, "props"),
        "buildings": existing(BUILDINGS, "buildings"),
        "chests": existing(CHESTS, "chests"),
        "crates": existing(CRATES, "crates"),
        "weapons": guns,
        "weaponAlternatives": {
            k: existing(v, f"weaponAlternatives.{k}") for k, v in WEAPON_ALTERNATIVES.items()
        },
    }
    INDEX_PATH.write_text(json.dumps(index, indent=2) + "\n", encoding="utf-8")
    return index


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--src", default=DEFAULT_SRC, help="sparse checkout directory")
    parser.add_argument("--fresh", action="store_true", help="delete and re-clone the source checkout")
    args = parser.parse_args()

    src = ensure_clone(Path(args.src), args.fresh)
    OUT.mkdir(parents=True, exist_ok=True)
    copied = copy_kits(src)
    glb_count, problems = validate(copied)
    index = write_index(copied)
    total_bytes = sum(p.stat().st_size for p in copied)
    print(f"Copied {len(copied)} files ({total_bytes / (1024 * 1024):.2f} MiB), {glb_count} GLB models.")
    for key in ("characters", "trees", "rocks", "bushes", "props", "buildings", "chests", "crates", "weapons"):
        value = index[key]
        print(f"  {key}: {len(value) if isinstance(value, (list, dict)) else value}")
    print("Validation problems:", problems)
    if problems:
        sys.exit(1)


if __name__ == "__main__":
    main()
