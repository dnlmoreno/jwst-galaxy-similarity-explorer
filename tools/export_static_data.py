"""Exporta el payload de datos ESTÁTICO del explorer público, leyendo en SOLO LECTURA el bundle
que escribe `jwst-multimodal-galaxies` (scripts/export_explorer.py) con los modelos del paper.

El sitio corre 100% en el navegador (GitHub Pages): la similitud es `X @ q` sobre los
embeddings cargados en el cliente, y los filtros son máscaras booleanas sobre columnas
del catálogo. Este script deja todo en un formato compacto y directo de cargar como
`ArrayBuffer` (sin parsear JSON gigante):

    vectors/<space>.f16          little-endian float16, (N × d) fila por oid — se hace `@ q`
    cols/<name>.f32|.u8|.u16     una columna del catálogo por archivo (typed array)
    oids.txt                     los N oids, uno por línea (orden canónico = filas de todo)
    oids_delta.u8                los mismos oids en binario cuando son enteros crecientes con saltos
                                 ≤255: primer oid en el manifest + N-1 diferencias u8 (0,44 MB en vez
                                 de 3 MB); la web lo prefiere si el manifest lo declara (`oids`)
    vectors/<img>_prism.f16      filas del espacio compartido de imagen SOLO de las galaxias con
                                 PRISM, en el orden de *_spec: lo que necesita la búsqueda conjunta
                                 (5,5 MB en vez de los 227 MB del espacio completo)
    spec_oids.txt                los oids con PRISM (orden de las matrices *_spec)
    spec_row_to_pool.i32         fila-espectro → fila-pool, para pintar la galaxia recuperada
    manifest.json                dims, columnas + tipos + leyendas, cross_modal, conteos, galleries
    cols/filter_set.u8           el conjunto de filtros de cada galaxia: índice en manifest.galleries.sets

Galerías por conjunto de filtros (búsqueda "Same information", bundle galleries/), en --galleries-out
(se suben aparte, p.ej. a Hugging Face; el manifest guarda su URL base, --galleries-base):

    encoder/<set>.f16|.f32       vectores del encoder de M2 de las galaxias que tienen todos los filtros
                                 de <set>, codificadas solo con esos filtros (little-endian; f32 donde f16
                                 cambia los vecinos, lo decide el bundle)
    encoder/<set>.rows.i32       su fila en el pool (orden de oids)
    shared/<set>.f16|.f32        las mismas galaxias con PRISM, en el espacio compartido (búsqueda conjunta)
    shared/<set>.rows.i32        su fila en spec_oids (orden de las matrices *_spec)

f16 y no f32: mide 99.88% de coincidencia en el top-20 (medido) a la mitad de tamaño.
int8 se descartó (90.75%). Los binarios se sirven con gzip → f16 baja ~8% más en la red.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import pandas as pd

# Qué se publica: M2, el modelo del paper (M1 se publicó hasta el bundle v3.0.0). Los archivos del
# bundle ya vienen con el nombre del sitio (lo exporta jwst-multimodal-galaxies,
# scripts/export_explorer.py): m2 es el encoder (img→img), m2_shared/m2_spec el espacio compartido.
SPACE_MAP = {
    "m2": "m2",
    "m2_shared": "m2_shared",
    "m2_spec": "m2_spec",
}
ENCODERS = ["m2"]                                          # espacios img→img seleccionables
DEFAULT_ENCODER = "m2"
CROSS_MODAL = {"m2": {"image_space": "m2_shared", "spec_space": "m2_spec"}}  # dim se llena al leer

# Columnas del catálogo que el explorer usa para filtrar/mostrar. Numéricas → float32; las
# categóricas → códigos uint8 + leyenda; los bool → uint8 {0,1}. Se declaran aquí para que el
# manifest y el binario nunca se desincronicen (una sola fuente).
NUM_COLS = ("ra", "dec", "redshift", "log_mstar", "log_sfr", "log_ssfr", "Av",
            "spec_median_snr", "morphology_prob", "n_valid_bands")
CAT_COLS = ("field", "morphology_name", "redshift_source")
BOOL_COLS = ("has_spec", "morphology_amb")


def export_galleries(b: Path, out: Path, oids: list, n_prism: int, data: Path, cols_meta: dict) -> dict:
    """Las galerías del bundle (galleries/) en binario crudo, y la columna filter_set del catálogo."""
    g = b / "galleries"
    index = json.loads((g / "index.json").read_text())
    sets = index["sets"]
    if len(sets) > 255:
        raise SystemExit(f"[FATAL] {len(sets)} conjuntos no caben en una columna u8")
    fs = pd.read_parquet(g / "filter_sets.parquet")
    if fs["oid"].tolist() != oids:
        raise SystemExit("[FATAL] galleries/filter_sets.parquet y oids desalineados")
    position = {e["set"]: i for i, e in enumerate(sets)}
    unknown = set(fs["filter_set"]) - set(position)
    if unknown:
        raise SystemExit(f"[FATAL] galaxias con conjuntos sin galería: {sorted(unknown)[:3]}")
    fs["filter_set"].map(position).to_numpy(np.uint8).tofile(data / "cols" / "filter_set.u8")
    cols_meta["filter_set"] = {"type": "u8"}
    dims, listed = {}, []
    for e in sets:
        entry = {"set": e["set"], "bands": e["bands"], "n": e["galaxies"]}
        for space, limit, key in (("encoder", len(oids), "encoder"), ("shared", n_prism, "shared")):
            n = e["galaxies"] if space == "encoder" else e["shared_galaxies"]
            if n == 0:
                continue
            X = np.load(g / space / f"{e['set']}.npy")
            rows = np.load(g / space / f"{e['set']}_rows.npy")
            if len(X) != n or len(rows) != n or rows.min() < 0 or rows.max() >= limit \
                    or not (np.diff(rows) > 0).all():
                raise SystemExit(f"[FATAL] galería {space}/{e['set']}: filas inválidas")
            if not np.allclose(np.linalg.norm(X.astype(np.float32), axis=1), 1.0, atol=2e-3):
                raise SystemExit(f"[FATAL] galería {space}/{e['set']} no está L2-normalizada")
            if dims.setdefault(space, X.shape[1]) != X.shape[1]:
                raise SystemExit(f"[FATAL] galería {space}/{e['set']}: dimensión {X.shape[1]}")
            ext = {"float16": "f16", "float32": "f32"}[str(X.dtype)]
            (out / space).mkdir(parents=True, exist_ok=True)
            X.astype({"f16": "<f2", "f32": "<f4"}[ext]).tofile(out / space / f"{e['set']}.{ext}")
            rows.astype("<i4").tofile(out / space / f"{e['set']}.rows.i32")
            entry[f"{key}_n"], entry[f"{key}_type"] = int(n), ext
        listed.append(entry)
    size = sum(f.stat().st_size for f in out.rglob("*") if f.is_file())
    print(f"  galleries: {len(listed)} conjuntos, {size / 1e9:.2f} GB → {out}")
    return {"model": index["model"], "column": "filter_set", "dims": dims, "sets": listed}


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--bundle", type=Path, required=True,
                    help="carpeta escrita por jwst-multimodal-galaxies/scripts/export_explorer.py")
    ap.add_argument("--out", type=Path, default=Path(__file__).resolve().parents[1] / "public/data")
    ap.add_argument("--galleries-out", type=Path,
                    default=Path(__file__).resolve().parents[1] / "public/galleries",
                    help="dónde escribir las galerías por conjunto de filtros (se suben aparte)")
    ap.add_argument("--galleries-base", default="galleries",
                    help="URL base de las galerías en el sitio (relativa, o p.ej. la de Hugging Face)")
    a = ap.parse_args()
    b, out = a.bundle, a.out
    if not (b / "manifest.json").is_file():
        raise SystemExit(f"[FATAL] no existe el bundle {b}")
    (out / "vectors").mkdir(parents=True, exist_ok=True)
    (out / "cols").mkdir(parents=True, exist_ok=True)

    man = json.loads((b / "manifest.json").read_text())
    oids = pd.read_parquet(b / "oids.parquet")["oid"].tolist()
    cat = pd.read_parquet(b / "catalog.parquet")
    N = len(oids)
    if cat["oid"].tolist() != oids:
        raise SystemExit("[FATAL] catalog y oids desalineados en el bundle")
    print(f"bundle {man['version']} · {N:,} galaxias")

    # ── embeddings → f16 (solo los espacios de M1 y M2; M2-FUS no se publica) ────────────────
    dims: dict[str, int] = {}
    for bundle_name, site_name in SPACE_MAP.items():
        p = b / f"embeddings_{bundle_name}.npy"
        if not p.is_file():
            raise SystemExit(f"[FATAL] falta {p.name} en el bundle")
        X = np.load(p)
        n = np.linalg.norm(X, axis=1)
        if not np.allclose(n, 1.0, atol=1e-3):
            raise SystemExit(f"[FATAL] {bundle_name} no está L2-normalizado; el coseno saldría mal")
        X.astype("<f2").tofile(out / "vectors" / f"{site_name}.f16")   # little-endian float16
        dims[site_name] = int(X.shape[1])
        print(f"  vectors/{site_name}.f16  {X.shape}  {X.astype('<f2').nbytes/1e6:.0f} MB")

    # ── columnas del catálogo ────────────────────────────────────────────────────────────────
    cols_meta: dict = {}
    for c in NUM_COLS:
        v = pd.to_numeric(cat[c], errors="coerce").to_numpy(np.float32) if c in cat \
            else np.full(N, np.nan, np.float32)
        v.astype("<f4").tofile(out / "cols" / f"{c}.f32")       # NaN = sin dato (el front lo filtra)
        cols_meta[c] = {"type": "f32"}
    for c in CAT_COLS:
        s = cat[c].astype("string") if c in cat else pd.Series([pd.NA] * N, dtype="string")
        legend = sorted([x for x in s.dropna().unique().tolist()])
        code = {v: i + 1 for i, v in enumerate(legend)}          # 0 = sin dato; 1..K las clases
        codes = s.map(lambda x: code.get(x, 0)).to_numpy(np.uint8)
        codes.tofile(out / "cols" / f"{c}.u8")
        cols_meta[c] = {"type": "u8", "legend": legend}          # índice i ↔ legend[i-1]
    for c in BOOL_COLS:
        v = (cat[c].fillna(False).astype(bool).to_numpy(np.uint8) if c in cat
             else np.zeros(N, np.uint8))
        v.tofile(out / "cols" / f"{c}.u8")
        cols_meta[c] = {"type": "u8", "bool": True}

    # is_prism / has_gratings (derivan de spec_dispersers, p.ej. "G140H,G395M" o "PRISM" o
    # "G395M,PRISM" — verificado sobre el bundle real: hay galaxias con solo gratings, solo PRISM,
    # o ambos). habilitan el query de espectro por galaxia y las etiquetas del explorer.
    raw_disp = cat["spec_dispersers"]
    disp = raw_disp.astype(str)
    is_prism = disp.str.contains("PRISM").fillna(False).to_numpy(np.uint8)
    is_prism.tofile(out / "cols" / "is_prism.u8")
    cols_meta["is_prism"] = {"type": "u8", "bool": True}

    def _has_grating(v):
        if not isinstance(v, str) or not v:
            return False
        return any(t.strip() and t.strip() != "PRISM" for t in v.split(","))
    has_gratings = raw_disp.map(_has_grating).to_numpy(np.uint8)
    has_gratings.tofile(out / "cols" / "has_gratings.u8")
    cols_meta["has_gratings"] = {"type": "u8", "bool": True}

    # bands por galaxia → bitmask sobre bands_all (para la "tira" de filtros del detalle)
    bands_all = man["bands_all"]
    bidx = {band: i for i, band in enumerate(bands_all)}
    mask = np.zeros(N, np.uint16)
    for i, bl in enumerate(cat["bands"]):
        m = 0
        for band in (bl if bl is not None else []):
            if band in bidx:
                m |= (1 << bidx[band])
        mask[i] = m
    mask.astype("<u2").tofile(out / "cols" / "bands_mask.u16")
    cols_meta["bands_mask"] = {"type": "u16", "bands_all": bands_all}

    # ── spec: oids con PRISM + mapa fila-espectro → fila-pool ─────────────────────────────────
    spec_oids = pd.read_parquet(b / "spec_oids.parquet")["oid"].tolist()
    (out / "spec_oids.txt").write_text("\n".join(spec_oids))
    row = {o: i for i, o in enumerate(oids)}
    spec_rows = np.array([row[o] for o in spec_oids], np.int32)
    spec_rows.tofile(out / "spec_row_to_pool.i32")

    # filas de imagen del espacio compartido de las galaxias con PRISM (búsqueda conjunta)
    cross_modal = {}
    for enc, info in CROSS_MODAL.items():
        name = f"{info['image_space']}_prism"
        X = np.load(b / f"embeddings_{info['image_space']}.npy")[spec_rows]
        X.astype("<f2").tofile(out / "vectors" / f"{name}.f16")
        dims[name] = int(X.shape[1])
        cross_modal[enc] = {**info, "dim": dims[info["image_space"]], "image_space_prism": name}
        print(f"  vectors/{name}.f16  {X.shape}  {X.astype('<f2').nbytes/1e6:.1f} MB")

    (out / "oids.txt").write_text("\n".join(oids))
    oids_meta = {"encoding": "text", "file": "oids.txt"}
    if all(o.isdigit() for o in oids):
        ints = np.array([int(o) for o in oids], np.int64)
        delta = np.diff(ints)
        if [str(v) for v in ints] == oids and (delta > 0).all() and (delta <= 255).all():
            delta.astype(np.uint8).tofile(out / "oids_delta.u8")
            oids_meta = {"encoding": "u8_delta", "file": "oids_delta.u8", "first": int(ints[0])}
            print(f"  oids_delta.u8  {delta.size:,} B (oids.txt {(out / 'oids.txt').stat().st_size:,} B)")
    galleries = export_galleries(b, a.galleries_out, oids, len(spec_oids), out, cols_meta)
    galleries["base"] = a.galleries_base.rstrip("/")
    manifest = {
        "version": man["version"], "n_objects": N,
        "encoders": ENCODERS, "default_encoder": DEFAULT_ENCODER,
        "cross_modal": cross_modal, "n_prism": len(spec_oids),
        "spaces": dims, "columns": cols_meta,
        "coverage": man.get("coverage", {}), "bands_all": bands_all,
        "oids": oids_meta, "galleries": galleries,
    }
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2))
    print(f"\n[ok] → {out}")


if __name__ == "__main__":
    main()
