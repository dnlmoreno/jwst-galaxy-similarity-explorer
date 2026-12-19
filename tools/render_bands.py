"""Renderiza la "tira de bandas" por galaxia para el explorer estático, leyendo cubes.h5 en
SOLO LECTURA (no lo modifica). Un puente de una sola vez, como export_static_data.py.

Cada galaxia → una tira horizontal con sus 8 filtros JWST/NIRCam por separado (F090W→F444W,
azul→rojo), en grises: cada panel es el flujo de esa banda tal cual lo trae cubes.h5 (uint8 ya
normalizado con el MISMO escalar entre bandas, así que los brillos relativos entre filtros se
preservan). Las bandas ausentes van en negro. Sin componer nada: se muestran los filtros como
un hilo, que es la idea. Los nombres de banda los pone la web encima (la imagen queda pura).

    python tools/render_bands.py                 # todas
    python tools/render_bands.py --limit 500     # un batch para medir

Salida: public/assets/bands/<sh>/<oid>.webp (shard = sum(bytes(oid))%256), 504×63 WebP lossy (solo display).
tools/pack_assets.py las junta en public/packs, que es lo que lee la web. No van a git.
"""
from __future__ import annotations

import argparse
from pathlib import Path

import h5py
import numpy as np
from PIL import Image


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--cubes", type=Path, required=True,
                    help="cubes.h5 de jwst-multimodal-galaxies/scripts/export_explorer.py")
    ap.add_argument("--out", type=Path, default=Path(__file__).resolve().parents[1] / "public/assets/bands")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--block", type=int, default=2000, help="filas de cubes.h5 por lectura")
    a = ap.parse_args()
    if not a.cubes.is_file():
        raise SystemExit(f"[FATAL] no existe {a.cubes}")
    a.out.mkdir(parents=True, exist_ok=True)

    with h5py.File(a.cubes, "r") as f:
        oids = [o.decode() if isinstance(o, (bytes, np.bytes_)) else str(o) for o in f["oids"][:]]
        bands = [b.decode() for b in f.attrs["bands"]]
        N, B, H, W = f["cubes"].shape
        n = min(a.limit, N) if a.limit else N
        print(f"cubes {N:,}×{B}×{H}×{W} · bandas {bands} · renderizando {n:,}")
        done = 0
        for start in range(0, n, a.block):
            end = min(start + a.block, n)
            cube = f["cubes"][start:end]                 # (blk, B, H, W) uint8
            mask = np.asarray(f["mask"][start:end]) > 0  # (blk, B)
            for r in range(end - start):
                oid = oids[start + r]
                strip = np.zeros((H, B * W), np.uint8)   # bandas ausentes → negro
                for b in range(B):
                    if mask[r, b]:
                        strip[:, b * W:(b + 1) * W] = cube[r, b]
                strip = strip[::-1]                       # flip vertical (origin astronómico)
                sh = f"{sum(oid.encode()) % 256:02x}"        # shard: 256 subdirs (un dir con 405k rompe el serving)
                d = a.out / sh; d.mkdir(exist_ok=True)
                Image.fromarray(strip, "L").save(d / f"{oid}.webp", "WEBP", quality=82, method=4)
            done = end
            if start % (a.block * 10) == 0:
                print(f"  {done:,}/{n:,}", flush=True)
    print(f"[ok] {done:,} tiras → {a.out}")


if __name__ == "__main__":
    main()
