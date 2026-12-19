"""Renderiza el composite RGB por galaxia (para la grilla y la parte de arriba del detalle),
leyendo cubes.h5 en SOLO LECTURA. Hermano de render_bands.py.

Las 8 bandas NIRCam se agrupan en 3 canales por longitud de onda (rojo = más rojas, azul = más
azules) y se promedian → falso color astronómico. El cubo ya viene normalizado uint8 con el MISMO
escalar entre bandas, así que el color relativo se preserva. Bandas ausentes: no aportan a su canal.

    python tools/render_rgb.py            # todas
    python tools/render_rgb.py --limit 500

Salida: public/assets/rgb/<sh>/<oid>.webp (sh = sum(bytes(oid))%256), 63×63 WebP.
tools/pack_assets.py las junta en public/packs, que es lo que lee la web.
"""
from __future__ import annotations

import argparse
from pathlib import Path

import h5py
import numpy as np
from PIL import Image

# Índices de banda por canal (R, G, B) sobre bands_all = [F090W,F115W,F150W,F200W,F277W,F356W,F410M,F444W].
GROUPS = [[5, 6, 7], [3, 4], [0, 1, 2]]   # rojo = F356W/F410M/F444W · verde = F200W/F277W · azul = F090W/F115W/F150W


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--cubes", type=Path, required=True,
                    help="cubes.h5 de jwst-multimodal-galaxies/scripts/export_explorer.py")
    ap.add_argument("--out", type=Path, default=Path(__file__).resolve().parents[1] / "public/assets/rgb")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--block", type=int, default=2000)
    a = ap.parse_args()
    if not a.cubes.is_file():
        raise SystemExit(f"[FATAL] no existe {a.cubes}")
    a.out.mkdir(parents=True, exist_ok=True)

    with h5py.File(a.cubes, "r") as f:
        oids = [o.decode() if isinstance(o, (bytes, np.bytes_)) else str(o) for o in f["oids"][:]]
        N, B, H, W = f["cubes"].shape
        n = min(a.limit, N) if a.limit else N
        print(f"cubes {N:,}×{B}×{H}×{W} · RGB {n:,}")
        done = 0
        for start in range(0, n, a.block):
            end = min(start + a.block, n)
            cube = f["cubes"][start:end].astype(np.float32)   # (blk,B,H,W)
            mask = np.asarray(f["mask"][start:end]) > 0
            for r in range(end - start):
                rgb = np.zeros((H, W, 3), np.uint8)
                for ch, grp in enumerate(GROUPS):
                    present = [b for b in grp if mask[r, b]]
                    if present:
                        rgb[:, :, ch] = cube[r, present].mean(axis=0).clip(0, 255).astype(np.uint8)
                oid = oids[start + r]
                sh = f"{sum(oid.encode()) % 256:02x}"
                d = a.out / sh
                d.mkdir(exist_ok=True)
                Image.fromarray(rgb[::-1], "RGB").save(d / f"{oid}.webp", "WEBP", quality=88, method=4)
            done = end
            if start % (a.block * 10) == 0:
                print(f"  {done:,}/{n:,}", flush=True)
    print(f"[ok] {done:,} RGB → {a.out}")


if __name__ == "__main__":
    main()
