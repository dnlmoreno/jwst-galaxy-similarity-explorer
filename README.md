# JWST Galaxy Similarity Explorer

Static, serverless, **self-contained** public explorer for the paper: embeddings for 405,240
JWST galaxies, client-side similarity retrieval (image↔spectrum) and exploration of their
morphological, physical and spectroscopic properties. Runs entirely in the browser.

## Everything lives in THIS repo — no external service, no dependency on another folder
- **Code** → git (this repo, a few MB).
- **Heavy assets** (float16 embeddings, per-band cutout atlases, spectra) → **this repo's own
  GitHub Releases** (up to 2 GB/file, free CDN with CORS). The paper's citable release.
- **App** → GitHub Pages (this repo); it fetches the assets from this repo's Releases.

Nothing depends on the internal `galaxy-twin-finder` app at runtime. `tools/export_static_data.py`
only READS its frozen bundle ONCE to generate `public/data/` (a one-time bridge, like that bundle
was itself generated once from the training repo).

## Data payload
`python tools/export_static_data.py` → `public/data/`: vectors as float16 (99.88% top-20 retrieval
fidelity at half size — measured; int8 rejected at 90.75%), catalog as columnar typed binaries,
oids, manifest. Images are packed into atlases (few big files, servable from Releases) instead of
405k individual files.

## Layout
    tools/export_static_data.py   reads ../galaxy-twin-finder bundle (read-only) → public/data
    tools/render_atlases.py       reads cubes.h5 → per-band cutout atlases            [next]
    src/                          the browser app (client-side similarity + filters)  [next]
    public/data/                  generated payload (gitignored; published via Releases)
