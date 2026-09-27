"""Exporta los espectros rest-frame a binarios per-oid para el explorer estático, leyendo
spectra.h5 en SOLO LECTURA. Un puente de una sola vez (como los otros export).

Por oid (galaxia con espectro) → `public/assets/spectra/<oid>.bin`, con TODOS sus bloques
(un bloque = un dispersor: PRISM R≈139, G395M R≈1037, …). Ver PRISM y gratings juntos sobre el
mismo eje rest-frame es parte de la gracia. Se descarta `err` (no se dibuja) y se baja a f16.

Formato (little-endian), pensado para leerse de un `ArrayBuffer` sin parsear:
    u8   n_blocks
    por bloque:
      u8    disp_code      índice en la leyenda de dispersores (assets/spectra/index.json)
      f32   grade, sn50    metadatos para etiquetar el bloque
      u32   n_px
      f16   wave[n_px]     Angstrom rest-frame (monótono)
      f16   flux[n_px]     normalizado; NaN = no medido (la web corta la línea ahí)

Solo display: la ciencia (retrieval) va en los embeddings. f16 sobra para dibujar.
"""
from __future__ import annotations

import argparse
import json
import struct
from pathlib import Path

import h5py
import numpy as np


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--spectra", type=Path,
                    default=Path("/home/dmoreno/MINGAL/galaxy-twin-finder/artifacts/v2.1.0-mr/spectra.h5"))
    ap.add_argument("--out", type=Path, default=Path(__file__).resolve().parents[1] / "public/assets/spectra")
    ap.add_argument("--limit", type=int, default=0)
    a = ap.parse_args()
    if not a.spectra.is_file():
        raise SystemExit(f"[FATAL] no existe {a.spectra}")
    a.out.mkdir(parents=True, exist_ok=True)

    disp_legend: list[str] = []                    # dispersor → código (índice)
    def code(d):
        d = str(d)
        if d not in disp_legend:
            disp_legend.append(d)
        return disp_legend.index(d)

    with h5py.File(a.spectra, "r") as f:
        oids = list(f.keys())
        n = min(a.limit, len(oids)) if a.limit else len(oids)
        print(f"{len(oids):,} galaxias con espectro · exportando {n:,}")
        done = 0
        for oid in oids[:n]:
            g = f[oid]
            blocks = sorted((k for k in g if k.startswith("b")), key=lambda k: int(k[1:]))
            if not blocks:                          # formato viejo (serie suelta) — no en MR
                blocks = [None]
            buf = bytearray()
            buf += struct.pack("<B", len(blocks))
            for k in blocks:
                gb = g[k] if k else g
                wave = np.asarray(gb["wave"]).astype("<f2")
                flux = np.asarray(gb["flux"]).astype("<f2")   # NaN se preserva en f16
                disp = gb.attrs.get("disperser", "?") if k else "?"
                grade = float(gb.attrs.get("grade", 0.0)) if k else 0.0
                sn50 = float(gb.attrs.get("sn50", 0.0)) if k else 0.0
                buf += struct.pack("<BffI", code(disp), grade, sn50, wave.size)
                buf += wave.tobytes(); buf += flux.tobytes()
            (a.out / f"{oid}.bin").write_bytes(buf)
            done += 1
            if done % 3000 == 0:
                print(f"  {done:,}/{n:,}", flush=True)

    (a.out / "index.json").write_text(json.dumps({"dispersers": disp_legend}))
    print(f"[ok] {done:,} espectros → {a.out}  · dispersores {disp_legend}")


if __name__ == "__main__":
    main()
