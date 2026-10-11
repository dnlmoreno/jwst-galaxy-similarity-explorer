# JWST Galaxy Similarity Explorer

Static, serverless, **self-contained** public explorer for the paper: embeddings for 442,995
JWST galaxies, client-side similarity retrieval (image↔spectrum) and exploration of their
morphological, physical and spectroscopic properties. Runs entirely in the browser.

## Everything lives in THIS repo — no external service, no dependency on another folder
- **Code** → git (this repo, a few MB).
- **Heavy assets** (float16 embeddings, per-band cutout atlases, spectra) → **this repo's own
  GitHub Releases** (up to 2 GB/file, free CDN with CORS). The paper's citable release.
- **App** → GitHub Pages (this repo); it fetches the assets from this repo's Releases.

Nothing depends on another folder at runtime. The tools READ ONCE the bundle that the training repo
(`jwst-multimodal-galaxies`, `scripts/export_explorer.py`) writes with the paper's M1 and M2, to
generate `public/` (a one-time bridge).

## Data payload
`python tools/export_static_data.py` → `public/data/`: vectors as float16 (99.88% top-20 retrieval
fidelity at half size — measured; int8 rejected at 90.75%), catalog as columnar typed binaries,
oids, manifest. Images are packed into atlases (few big files, servable from Releases) instead of
443k individual files.

## Layout
    tools/export_static_data.py   reads the training repo's bundle (read-only) → public/data
    tools/render_atlases.py       reads cubes.h5 → per-band cutout atlases            [next]
    src/                          the browser app (client-side similarity + filters)  [next]
    public/data/                  generated payload (gitignored; published via Releases)
