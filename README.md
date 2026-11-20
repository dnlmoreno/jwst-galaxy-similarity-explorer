# JWST Galaxy Similarity Explorer

Static public explorer for the paper's M2 model: 442,995 JWST galaxies placed in a learned
representation space, with similarity search by image, by spectrum, across modalities
(image→spectrum, spectrum→image) and by both combined, plus filters, sorting and per-galaxy
images and spectra. The search runs in the browser on precomputed vectors; there is no server.

## Where things live
- **Code** → this git repo.
- **Generated payload** (gitignored, ~4.8 GB): `public/data/` (vectors and catalog columns, 306 MiB)
  and `public/assets/` (RGB composites 612 MiB, band strips 3.66 GiB, spectra 210 MiB).
- **Filter-set galleries** (gitignored, 10.9 GB): `public/galleries/`, one gallery per NIRCam
  filter combination (173), for the "Same information" comparison; meant to be served from a
  Hugging Face dataset.
- **App** → a static build (`npm run build` → `dist/`).

The tools read once the bundle that the training repo writes
(`jwst-multimodal-galaxies`, `scripts/export_explorer.py`, bundle v1.0.0) and generate `public/`;
the site does not depend on that repo at runtime.

## Layout
    tools/export_static_data.py   bundle → public/data (vectors float16, catalog columns, manifest) and public/galleries
    tools/render_rgb.py           cubes.h5 → public/assets/rgb (RGB composite per galaxy)
    tools/render_bands.py         cubes.h5 → public/assets/bands (8-band strip per galaxy)
    tools/export_spectra_static.py  spectra.h5 → public/assets/spectra (packed spectrum per galaxy)
    tools/check_search.mjs        checks the ranking against a full sort on the real vectors
    tools/check_galleries.mjs     checks the filter-set galleries (membership, ranking, full-set match)
    src/                          the browser app (engine.js: data + search; App.jsx: the UI)

See `ARCHITECTURE.md` for how it works and where to change things.
