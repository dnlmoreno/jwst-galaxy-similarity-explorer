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
      u8    file_len
      utf8  file[file_len] clave de extracción msaexp (atributo `file` de spectra.h5, sin la
                            extensión .spec.fits/.fits/.npz) para enlazar al DJA — "" si no hay.

tools/pack_assets.py los junta en public/packs, que es lo que lee la web.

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
    ap.add_argument("--spectra", type=Path, required=True,
                    help="spectra.h5 de jwst-multimodal-galaxies/scripts/export_explorer.py")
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

    # Clave de búsqueda del DJA (misma convención que export_artifacts_mr.py del bundle interno):
    # el nombre de archivo msaexp menos su extensión.
    def dja_key(file_attr) -> str:
        f = str(file_attr).strip()
        if not f or f == "?":
            return ""
        for ext in (".spec.fits", ".fits", ".npz"):
            if f.endswith(ext):
                return f[: -len(ext)]
        return f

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
                file_key = dja_key(gb.attrs.get("file", "")) if k else ""
                file_b = file_key.encode("utf-8")
                if len(file_b) > 255:
                    raise SystemExit(f"[FATAL] {oid}/{k}: clave DJA de {len(file_b)} bytes no cabe en u8: {file_key!r}")
                buf += struct.pack("<BffI", code(disp), grade, sn50, wave.size)
                buf += wave.tobytes(); buf += flux.tobytes()
                buf += struct.pack("<B", len(file_b)) + file_b
            (a.out / f"{oid}.bin").write_bytes(buf)
            done += 1
            if done % 3000 == 0:
                print(f"  {done:,}/{n:,}", flush=True)

    (a.out / "index.json").write_text(json.dumps({"dispersers": disp_legend}))
    print(f"[ok] {done:,} espectros → {a.out}  · dispersores {disp_legend}")


if __name__ == "__main__":
    main()
