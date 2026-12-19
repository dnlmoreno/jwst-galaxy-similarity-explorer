"""Junta los archivos por galaxia de public/assets (RGB, tiras de bandas, espectros) en un archivo
grande por tipo, para servirlos desde un dataset de Hugging Face: ahí se recomiendan menos de
100.000 archivos por repositorio y public/assets tiene ~898.000. La web lee de cada archivo grande
solo el trozo de la galaxia que necesita (HTTP Range; engine.loadPiece).

    python tools/pack_assets.py

Salida (public/packs/), con las piezas pegadas sin separación y en el orden de public/data/oids.txt:

    <tipo>.bin                   los archivos de la galaxia, byte por byte iguales a los de assets/
    <tipo>.sizes.u16|.u32        largo de cada pieza; su posición es la suma de las anteriores
    spectra.rows.i32             fila en oids.txt de cada espectro (no todas las galaxias tienen)
    index.json                   por tipo: piezas, bytes y tipo de los largos; y los dispersores

Lee public/assets sin modificarlo. Falla si falta la imagen de una galaxia o si sobra un archivo, y
al terminar vuelve a leer todos los originales y los compara con su trozo.
"""
from __future__ import annotations

import argparse
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

PUBLIC = Path(__file__).resolve().parents[1] / "public"


def shard(oid: str) -> str:
    """El mismo reparto en 256 carpetas de render_rgb.py y render_bands.py."""
    return f"{sum(oid.encode()) % 256:02x}"


def blocks(items: list, size: int):
    for start in range(0, len(items), size):
        yield start, items[start:start + size]


def write_pack(files: list[Path], target: Path, block: int, pool: ThreadPoolExecutor) -> np.ndarray:
    """Pega `files` en `target` y devuelve el largo de cada uno."""
    sizes = np.zeros(len(files), np.int64)
    with target.open("wb") as out:
        for start, part in blocks(files, block):
            for i, data in enumerate(pool.map(Path.read_bytes, part), start):
                if not data:
                    raise SystemExit(f"[FATAL] archivo vacío: {files[i]}")
                sizes[i] = len(data)
                out.write(data)
    return sizes


def check_pack(files: list[Path], target: Path, sizes: np.ndarray, block: int, pool: ThreadPoolExecutor) -> None:
    """Cada original es igual a su trozo, leído con los largos guardados."""
    with target.open("rb") as pack:
        for start, part in blocks(files, block):
            for i, data in enumerate(pool.map(Path.read_bytes, part), start):
                if pack.read(int(sizes[i])) != data:
                    raise SystemExit(f"[FATAL] {target.name}: la pieza {i} no es igual a {files[i]}")
        if pack.read(1):
            raise SystemExit(f"[FATAL] {target.name}: sobran bytes al final")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data", type=Path, default=PUBLIC / "data")
    ap.add_argument("--assets", type=Path, default=PUBLIC / "assets")
    ap.add_argument("--out", type=Path, default=PUBLIC / "packs")
    ap.add_argument("--block", type=int, default=4096, help="archivos por lectura")
    ap.add_argument("--workers", type=int, default=8, help="lecturas en paralelo")
    a = ap.parse_args()

    oids = (a.data / "oids.txt").read_text().split()
    if not (np.diff(np.array(oids, dtype=np.int64)) > 0).all():
        raise SystemExit("[FATAL] oids.txt no es creciente: la web busca la fila de un oid por bisección")
    spectra = {p.stem for p in (a.assets / "spectra").glob("*.bin")}
    spec_rows = np.array([i for i, o in enumerate(oids) if o in spectra], dtype="<i4")
    kinds = {
        "rgb": [a.assets / "rgb" / shard(o) / f"{o}.webp" for o in oids],
        "bands": [a.assets / "bands" / shard(o) / f"{o}.webp" for o in oids],
        "spectra": [a.assets / "spectra" / f"{oids[i]}.bin" for i in spec_rows],
    }
    for kind, files in kinds.items():
        found = {p for p in (a.assets / kind).rglob("*") if p.is_file() and p.name != "index.json"}
        missing, extra = set(files) - found, found - set(files)
        if missing or extra:
            raise SystemExit(f"[FATAL] {kind}: faltan {len(missing):,} y sobran {len(extra):,} archivos, "
                             f"p.ej. {sorted(missing | extra)[0]}")

    a.out.mkdir(parents=True, exist_ok=True)
    index = {"dispersers": json.loads((a.assets / "spectra/index.json").read_text())["dispersers"], "kinds": {}}
    with ThreadPoolExecutor(a.workers) as pool:
        for kind, files in kinds.items():
            partial = a.out / f"{kind}.bin.partial"
            sizes = write_pack(files, partial, a.block, pool)
            check_pack(files, partial, sizes, a.block, pool)
            dtype = "u16" if sizes.max() < 2**16 else "u32"
            sizes.astype({"u16": "<u2", "u32": "<u4"}[dtype]).tofile(a.out / f"{kind}.sizes.{dtype}")
            partial.replace(a.out / f"{kind}.bin")
            index["kinds"][kind] = {"n": len(files), "bytes": int(sizes.sum()), "sizes": dtype}
            print(f"{kind}: {len(files):,} piezas, {sizes.sum() / 1e9:.3f} GB, iguales a los originales", flush=True)
    spec_rows.tofile(a.out / "spectra.rows.i32")
    index["kinds"]["spectra"]["rows"] = "spectra.rows.i32"
    (a.out / "index.json").write_text(json.dumps(index, indent=1) + "\n")
    print(f"[ok] {a.out}")


if __name__ == "__main__":
    main()
