"""Sube public/data y public/packs al dataset de Hugging Face que lee el sitio publicado
(.env.production), y comprueba que lo subido es igual a lo local.

    HF_TOKEN=... python tools/upload_hf.py --repo dnlmoreno/jwst-explorer-data

El token (con permiso de escritura) se lee del entorno y no se guarda. Volver a correrlo sube solo
lo que cambió. El dataset se crea privado si no existe: el sitio lo puede leer recién cuando se hace
público en su página de Hugging Face. Las galerías (public/galleries) van en otro dataset.

Necesita `huggingface_hub`.
"""
from __future__ import annotations

import argparse
import hashlib
import os
from pathlib import Path

from huggingface_hub import HfApi

PUBLIC = Path(__file__).resolve().parents[1] / "public"
FOLDERS = ("data", "packs")


def digest(path: Path, algorithm: str, prefix: bytes = b"") -> str:
    h = hashlib.new(algorithm, prefix)
    with path.open("rb") as f:
        while chunk := f.read(1 << 24):
            h.update(chunk)
    return h.hexdigest()


def same(path: Path, remote) -> bool:
    """Los archivos grandes se comparan por SHA-256; los chicos, por el hash de git."""
    if path.stat().st_size != remote.size:
        return False
    if remote.lfs:
        return digest(path, "sha256") == remote.lfs.sha256
    return digest(path, "sha1", b"blob %d\0" % path.stat().st_size) == remote.blob_id


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--repo", required=True, help="dataset de destino, usuario/nombre")
    a = ap.parse_args()
    if not os.environ.get("HF_TOKEN"):
        raise SystemExit("[FATAL] falta HF_TOKEN en el entorno")
    if not (PUBLIC / "packs/index.json").is_file() or list((PUBLIC / "packs").glob("*.partial")):
        raise SystemExit("[FATAL] public/packs no existe o está incompleto: correr tools/pack_assets.py")

    local = {p.relative_to(PUBLIC).as_posix(): p for d in FOLDERS for p in (PUBLIC / d).rglob("*") if p.is_file()}
    api = HfApi(token=os.environ["HF_TOKEN"])
    api.create_repo(a.repo, repo_type="dataset", private=True, exist_ok=True)
    print(f"{len(local)} archivos, {sum(p.stat().st_size for p in local.values()) / 1e9:.2f} GB → {a.repo}", flush=True)
    api.upload_folder(repo_id=a.repo, repo_type="dataset", folder_path=PUBLIC,
                      allow_patterns=[f"{d}/**" for d in FOLDERS], commit_message="Add the explorer's data and packs")

    remote = {f.path: f for d in FOLDERS
              for f in api.list_repo_tree(a.repo, d, repo_type="dataset", recursive=True) if hasattr(f, "size")}
    bad = [name for name, path in local.items() if name not in remote or not same(path, remote[name])]
    extra = sorted(set(remote) - set(local))
    if bad or extra:
        raise SystemExit(f"[FATAL] distintos o ausentes: {bad}; sobran en el dataset: {extra}")
    print(f"[ok] los {len(local)} archivos del dataset son iguales a los locales")


if __name__ == "__main__":
    main()
