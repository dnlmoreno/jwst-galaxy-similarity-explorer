# Architecture & developer guide — JWST Galaxy Similarity Explorer

This document is the context to hand someone so they can understand this repo and change it.
For the short pitch see `README.md`; this is the "how it actually works and where to touch things".

---

## 1. What this is

A **static, serverless, public web explorer** for the paper: it holds embeddings for **442,995
JWST galaxies** and lets anyone do **similarity retrieval** (image↔spectrum) and explore each
galaxy's **morphological, physical and spectroscopic** properties — entirely in the browser, with
**no backend**.

The whole thing is designed to be **self-contained and free to host forever**: code on GitHub,
data, images and filter-set galleries in two Hugging Face datasets, the app on GitHub Pages, and a citable snapshot on Zenodo with a DOI. Nothing runs server-side; there is no database.

Its data come from the paper's training repository, `../jwst-multimodal-galaxies`, which exports
the paper's M2 once into a bundle (v1.0.0); this repo *reads that bundle once* to generate the
static payload (see §3) and does not depend on it at runtime. (Until bundle v3.0.0 the site also
served M1; it was removed on 2026-11-20 and v1.0.0 is the bundle kept.)

---

## 2. The big picture — three decoupled layers

```
  jwst-multimodal-galaxies/results/explorer/<version>/   (the bundle: embeddings, cubes.h5, spectra.h5, catalog)
                    │   READ-ONLY, one-time "bridge"
                    ▼
  tools/*.py  ──►  public/data/ (vectors, catalog, oids)  +  public/galleries/ (one per filter set)
                   +   public/assets/ (RGB, band strips, spectra)  ──►  public/packs/ (one file per kind)
                    │                                            static files, served as-is
                    ▼
  src/engine.js   ──►  loads those files, does `X @ q` similarity + filtering IN THE BROWSER
                    │   pure JS, NO framework, NO UI
                    ▼
  src/App.jsx (+ Spectrum.jsx, styles.css)   ──►  the React UI (the only framework-specific layer)
```

**Why this matters for changing it:** the layers are independent.
- Change the **look/UX** → touch only `src/App.jsx` + `src/styles.css` (and `Spectrum.jsx`). The
  engine and data don't change. You could even swap React for another framework and keep `engine.js`.
- Change **what data/similarity is available** → touch `src/engine.js` and/or the `tools/`
  exporters, then re-run them.
- The **heavy hard part (similarity + data)** is `engine.js` + the exporters; it is framework-agnostic.

---

## 3. Where the data comes from (the one-time bridge)

The source of truth is the bundle written by `scripts/export_explorer.py` of the training repo
(`../jwst-multimodal-galaxies/results/explorer/<version>/`; v1.0.0 holds M2 `2d29fa74`, with its
run id and checkpoint SHA-256 in its `manifest.json`). It contains:
- `embeddings_<space>.npy` — L2-normalized float32 vectors: `m2` (the image encoder, 64-d,
  image→image) and `m2_shared` / `m2_spec` (M2's shared space, 256-d, cross-modal).
- `galleries/` — the coverage-matched galleries: for each of the 173 NIRCam filter sets present,
  every galaxy whose filters include that set, encoded by M2 with only those filters (64-d encoder
  vectors and their 256-d shared-space version for the PRISM galaxies), with their row indices.
- `cubes.h5` — per-band uint8 stamps (442995 × 8 × 63 × 63), already display-normalized.
- `spectra.h5` — rest-frame spectra, one group per oid, one subgroup per disperser block.
- `catalog.parquet`, `oids.parquet`, `spec_oids.parquet`, `manifest.json`.

The `tools/` scripts read this **read-only** and write the static payload into `public/`. This is a
**build step you run once** (like the bundle itself was generated once from the training repo). After
that, `public/` is self-contained and the app never touches the training repo again.

> Every tool requires its input path (`--bundle` / `--cubes` / `--spectra`); there are no defaults.

---

## 4. The build tools (`tools/`)

All run under a Python env with `numpy pandas pyarrow h5py pillow` (the training repo's `.venv`
has them). Each is a one-time, idempotent generator.

| Tool | Reads | Writes | Notes |
|---|---|---|---|
| `export_static_data.py` | bundle `embeddings_*.npy`, `catalog.parquet`, `oids`, `spec_oids`, `galleries/` | `public/data/`, `public/galleries/` | vectors→float16, catalog→columnar typed binaries, manifest; galleries as `.f16`/`.f32` + `.rows.i32` (`--galleries-out`, `--galleries-base`) |
| `render_rgb.py` | `cubes.h5` | `public/assets/rgb/<sh>/<oid>.webp` | false-colour RGB composite, 63×63 |
| `render_bands.py` | `cubes.h5` | `public/assets/bands/<sh>/<oid>.webp` | the 8 filters side-by-side in grayscale, 504×63 |
| `export_spectra_static.py` | `spectra.h5` | `public/assets/spectra/<oid>.bin` + `index.json` | per-oid packed spectrum (all disperser blocks) |
| `pack_assets.py` | `public/assets/`, `public/data/oids.txt` | `public/packs/` | the files above joined into one per kind; re-reads every original and compares it with its piece |

The first four are independent; `pack_assets.py` goes last. Typical:
```bash
python tools/export_static_data.py
python tools/render_rgb.py        # ~7 min, 443k images
python tools/render_bands.py      # ~1 h
python tools/export_spectra_static.py
python tools/pack_assets.py
```

**Sharding (important).** `render_rgb.py` and `render_bands.py` write into **256 sub-directories**
keyed by `sum(bytes(oid)) % 256` (2 hex). This is because a single directory with 443k files slows down
everything. The same hash is in `pack_assets.py` (`shard`), which fails if it does not find an image.

---

## 5. The static payload

### `public/data/` — vectors + catalog (small, loads on open)
- `manifest.json` — the schema: `encoders`, `default_encoder`, `cross_modal`, `n_objects`,
  `n_prism`, `spaces` (dims per space), `columns` (name→{type, legend?}), `bands_all`, `coverage`,
  `galleries` (filter sets with their bands, sizes and storage type, and `base`, the URL prefix the
  gallery files are fetched from).
- `oids.txt` — the 442,995 oids, one per line, in canonical row order (row `i` ↔ vector row `i`).
  The site loads `oids_delta.u8` instead when the manifest declares it (`oids.encoding = u8_delta`:
  first oid + N−1 u8 differences, 0.44 MB instead of 3 MB; same strings, checked).
- `vectors/m2_shared_prism.f16` — the image rows of M2's shared space for the PRISM galaxies only, in
  `m2_spec` order (5.5 MB): all the joint search needs, instead of the whole 227 MB image side.
- `vectors/<space>.f16` — raw little-endian float16, `(N × d)` row-per-oid. The similarity matrices.
- `cols/<name>.f32|.u8|.u16` — one catalog column per file as a typed array (numeric=f32,
  categorical=u8 codes with a legend in the manifest, bool=u8, `bands_mask`=u16 bitmask over `bands_all`).
- `spec_oids.txt` (10,766 PRISM oids) + `spec_row_to_pool.i32` (spectrum-matrix row → pool row).

### `public/galleries/` — filter-set galleries (loads on demand)
- `encoder/<set>.f16|f32` + `<set>.rows.i32` and `shared/<set>.f16|f32` + `<set>.rows.i32`, where
  `<set>` is the bitstring of the filters kept, in `bands_all` order. float16 unless it changes the
  10 nearest neighbours of sampled queries (38 of the 173 encoder galleries are float32: the sets
  with few filters). The column `cols/filter_set.u8` gives each galaxy's set. 10.9 GB in total; a
  search downloads only its query's set.

### `public/packs/` — images + spectra as the site reads them (heavy, loads on demand)
- `rgb.bin`, `bands.bin`, `spectra.bin` — the files of `public/assets/`, byte for byte, one after the
  other in `oids.txt` order. The site reads only the bytes of the galaxies it shows (HTTP Range).
- `<kind>.sizes.u16|u32` — the length of each piece; its position is the sum of the previous ones.
- `spectra.rows.i32` — the `oids.txt` row of each spectrum (not every galaxy has one).
- `index.json` — per kind: pieces, bytes and type of the lengths; plus the disperser legend.

### `public/assets/` — one file per galaxy (input of the packs; not served)
- `rgb/<sh>/<oid>.webp` — RGB composite (grid cards + detail top).
- `bands/<sh>/<oid>.webp` — the 8-band grayscale strip (detail: "each band separately").
- `spectra/<oid>.bin` — packed spectrum, all disperser blocks (see the format in
  `export_spectra_static.py`; parsed by `engine.loadSpectrum`). Plus `index.json` = disperser legend.

**Sizes (v1.0.0, measured 2026-11-20):** data/ (vectors + catalog) 306 MiB · RGB 612 MiB · band
strips 3,659 MiB · spectra 210 MiB → **~4.8 GB**, plus the galleries, 10.9 GB. The catalog loads on
open; each vector file loads the first time a search needs it (m2 57 MB, m2_shared 227 MB for
spectrum→image); each gallery the first time a query of its filter set is searched; assets are
per-galaxy on demand.

Everything under `public/data/vectors`, `public/data/cols`, `public/data/*.txt/.u8/.i32`,
`public/galleries/`, `public/packs/` and `public/assets/` is **gitignored** — it's generated, and too big for git.

---

## 6. The frontend (`src/`)

Plain **Vite + React 19**, no router, no state library.

### `engine.js` — the data + similarity engine (no React)
The stable API the UI (or any future UI) calls:
- `loadManifest()`, `loadOids()`, `loadColumn(name, type)` — load `public/data/`.
- `loadTower(name)` — fetch a `vectors/<name>.f16`, decode float16→`Float32Array` (65,536-entry
  table) once; the *promise* is cached, so a prefetch and the search that needs it share one download.
- `prefetchTower(name)` — start that download in the background (errors only warn; the search retries).
- `rankPage(G, nG, d, q, excludeRow, mask, offset, k)` — the core `G @ q`: one page of the ranking
  restricted to `mask`, with each row's GLOBAL rank, without sorting all N rows (a heap of the
  `offset+k` best visible rows; ranks by counting). Same rows/ranks as a full stable sort, checked by
  `node tools/check_search.mjs` against the previous algorithm on the real vectors.
- `search({ man, model, i, source, target, k, offset, poolMask, matched })` — the high-level call:
  handles the **5 directions**. img→img uses the model tower; anything with spectrum uses the shared
  space (`m2_shared` for images, `m2_spec` for spectra); returns `{total, hits: [{poolRow, sim,
  rank}]}`, translating the spectrum gallery back to pool rows. With `matched` (the "Same
  information" comparison) image→image and the joint search rank in the query's filter-set gallery
  instead (`loadGallery`, `loadJointGallery`, `rankGallery`).
- `loadSpectrum(oid, dispersers)` — parse a galaxy's spectrum into blocks `[{disperser, sn50, grade, wave, flux}]`.
- `loadImage(kind, oid, { background })` — an `rgb` or `bands` image as a local object URL, kept in
  memory. `background` is for what can wait (the landing wall). Components use it through
  `useGalaxyImage.js`.

float16 is decoded by hand (`halfToFloat`) because browsers have no stable `Float16Array` yet.

### `ranges.js` — byte ranges of a large file (no React, no Vite)
`rangeReader(url).read(lo, hi)` returns the bytes `[lo, hi)`. Reads asked for at the same moment go
out together, and nearby ones share a request (`mergeRanges`). Hugging Face redirects the public URL
to its CDN and limits those requests (3,000 per 5 minutes per IP without an account); the CDN URL is
outside that count and valid for about an hour, so background reads use it directly and the rest fall
back to it when the public URL fails. Checked by `node tools/check_ranges.mjs`.

### `App.jsx` — the whole UI
State-driven single component. Key pieces:
- On mount: the manifest, then **what the landing page needs** (oids + `morphology_name`, ~0.9 MB),
  shown as soon as it arrives; then the rest of the catalog columns **in parallel**; then the
  spectrum side (5.5 MB + spectrum map). The encoder's tower (57 MB) is fetched only for "Same
  filters"; with "Same information" each search downloads its filter set's gallery.
  Every download is cached as a promise (`cached` in engine.js), so concurrent requests — a prefetch
  and the search that needs it, or React StrictMode's double effect in `npm run dev` — share one.
- Choosing a direction prefetches only what it uses: image→image the encoder's tower (only with
  "Same filters"); image→spectrum
  the spectra (the query's image row is fetched alone with an HTTP Range request, 512 B, `loadRow`);
  spectrum→image the spectra + the whole image side of the shared space (227 MB, the gallery is
  every galaxy — the one unavoidable large download); joint the spectra + `m2_shared_prism`.
- Large downloads report progress (`onDownloadProgress`), shown in a fixed panel (`DownloadPanel`)
  with a progress bar per file.
- `buildMask()` — turns the filter state into a `Uint8Array` boolean mask over the pool (this is
  what makes filtering exact and instant).
- `run()` — calls `engine.search(...)` on any change of query/model/direction/filters/k.
- **Browse grid** when no galaxy is picked (sortable by redshift or stellar mass: `SORTS`,
  `sortedRows`); **query detail** (RGB → bands → spectra-per-disperser) + **results grid** when one
  is. Navigation has a history stack (`pick`/`back`) and Home. When the query panel scrolls away, a
  compact copy (`QueryMini`) stays in the left column.
- Every list can show images or spectra (`ShowToggle`, `SpecCell`). In the Spectra view the lists
  hold only galaxies with PRISM (`withPrism`, applied to the list mask and to the neighbours' pool;
  ranks stay global).
- `RANGES` defines the range filters (redshift, log M★, log SFR, dust A_V) once, for the mask, the
  active-filter count and the panel. `InfoTip` is the (!) button with an explanation (Compare,
  morphology).
- `BandStrip`, `RgbImg` — small image components with a placeholder for an image that could not be loaded. `Card` — the reusable result/browse card (shows RGB + props + tags).

### `Spectrum.jsx` — rest-frame spectrum plots
Pure SVG. The detail view renders one `<Spectrum>` per disperser block. Cuts the line on NaN flux
(uncovered pixels), draws strong emission lines as rest-frame guides, and shades the gratings'
coverage on the PRISM panel (`gratingCoverage`). `SpectrumThumb` is the list thumbnail: PRISM if
the galaxy has it, a rest-frame wavelength axis, the main lines named, the gratings' coverage.

### `main.jsx` / `styles.css`
Entry point; single dark stylesheet (CSS variables at `:root`, `.card`, `.filters`, `.spec`, …).

---

## 7. Models and search directions

The public site exposes **M2**: the image encoder aligned to NIRSpec **PRISM** spectra
(contrastive). (M1, the image-only model, was served until bundle v3.0.0 and removed on 2026-11-20.)

Search directions (the `search` control), only PRISM galaxies participate on the spectrum side
(the spectral encoder was trained on PRISM only):
`Image→Image` · `Image→Spectrum` · `Spectrum→Image` · `Spectrum→Spectrum`.
Plus **`Image + Spectrum → Image + Spectrum`** (M2, galaxies with PRISM only): each galaxy's joint
vector is the normalized mean of its image and spectrum vectors in the shared space, built in the
browser from `m2_shared` + `m2_spec` (`engine.loadJoint`, no extra data). An explorer feature, not a
paper result; measured on the 1,101 test galaxies with PRISM (10 neighbours among the 10,766): median
|Δz|/(1+z) 0.048 (image→image 0.086, spectrum→spectrum 0.035) and median |Δlog M★| 0.30 (0.35, 0.34).

`Image→Image` ranks in the tower; the three cross-modal ones rank in the shared projection space
where an image vector and a spectrum vector are comparable. **Never mix spaces** — ranking a tower
against a projection means nothing.

**Compare (image→image and the joint search).** Galaxies are observed with different NIRCam filter
sets, and the image encoder groups galaxies by filter set. "Same information" (default) ranks the
query against its filter set's gallery: every galaxy whose filters include the query's, encoded with
only the query's filters, so galaxies observed with more filters can be found too. "Same filters"
ranks against all galaxies as observed. Measured in the training repo (docs/methods.md,
"Coverage-matched retrieval with M2"): with 1 to 4 filters the matched neighbours are less similar
in redshift and mass, and the UI warns for those queries.

---

## 8. Key design decisions & gotchas

- **float16 vectors** — half the size of float32, measured **99.88% top-20 retrieval fidelity**
  (int8 was rejected at 90.75%). This is why quality is essentially unchanged while the payload halves.
- **Client-side brute force** — `X @ q` over 443k×64 runs in ~tens of ms (443k×256 in ~0.2 s, measured in Node 20) in the browser. No FAISS,
  no server. Filtering is a boolean mask; the ranking never reorders, filters only *remove*.
- **One file per kind instead of one per galaxy** — Hugging Face recommends fewer than 100,000 files per
  repository and the images and spectra are ~898,000. Measured on 2026-12-19 in Chromium against the
  published galleries: 100 pieces of the size of an RGB image in 0.8–1.5 s.
- **Vite dev gotcha** — `public/assets/` is excluded from Vite's file watcher (`vite.config.js` →
  `server.watch.ignored`) or chokidar/inotify chokes on 443k files. After running `pack_assets.py`
  again, reload the page: the positions of the pieces are kept in memory.
- **Configurable bases + `base: './'`** — data and asset URLs start from `VITE_DATA_BASE` and
  `VITE_PACKS_BASE`: relative in `.env` (`data`, `packs`, served from `public/` by `npm run dev`)
  and the Hugging Face dataset in `.env.production`. The app itself uses relative paths, so it works unchanged
  under GitHub Pages' `/<repo>/` base. No default in the code: an unset base fails at `loadManifest`.
- **`oid` is internal** — the UI shows RA/Dec, not the oid. Search is by RA/Dec (nearest galaxy);
  the oid text box is a secondary/internal convenience.

---

## 9. Running it locally

```bash
npm install
npm run dev        # http://localhost:5180  (host 0.0.0.0)
```
Requires `public/data/` and `public/packs/` to be generated (§4). `npm run build` produces the static
site into `dist/`; run it in a clone without the payload, because Vite copies all of `public/`.

---

## 10. How to make common changes (recipes)

- **Add a range filter**: check that the column is exported (`manifest.columns`); if not, add it to
  `NUM_COLS`/`CAT_COLS` in `export_static_data.py` and re-run. Then add it to `NUM` (so it loads)
  and to `RANGES` in `App.jsx`; the mask, the count and the panel follow. Categorical filters still
  need a control and a clause in `buildMask()`.
- **Change the detail layout / card look** — only `App.jsx` (the `Card`, the query `detail` block)
  and `styles.css`.
- **Change the spectrum plot** — `Spectrum.jsx` (one block per call; add/remove emission lines in `LINES`).
- **Change the RGB colour mapping** — `tools/render_rgb.py` (`GROUPS`), re-run, then `tools/pack_assets.py`.
- **Re-export everything from a new bundle version** — run the four exporters in `tools/` with the new
  `--bundle`/`--cubes`/`--spectra` paths, then `pack_assets.py` and `upload_hf.py`.
- **Add/remove a model** — it flows from the bundle: edit `SPACE_MAP`/`ENCODERS` in
  `export_static_data.py`, re-run, and the UI picks up `manifest.encoders` automatically (the Model
  selector appears only with more than one).

---

## 11. Deployment

- **Code** → GitHub repo (small).
- **`public/data/` + `public/packs/`** (~5.0 GB) → the Hugging Face dataset
  `dnlmoreno/jwst-explorer-data`, uploaded and compared with the local files by `tools/upload_hf.py`
  (token from the environment, never written to a file). The site needs the dataset to be public.
  `.env.production` points `VITE_DATA_BASE` / `VITE_PACKS_BASE` at it.
- **`public/galleries/`** (10.9 GB) → the Hugging Face dataset `dnlmoreno/jwst-explorer-galleries`
  (uploaded 2026-11-20; all 692 files checked against the local ones; CORS and HTTP Range checked).
  The manifest is generated with
  `--galleries-base https://huggingface.co/datasets/dnlmoreno/jwst-explorer-galleries/resolve/main`,
  so `npm run dev` also reads the galleries from there.
- **App** → GitHub Pages, built and published by `.github/workflows/pages.yml` on every push to
  `main` (repo Settings → Pages → Source: GitHub Actions). Only the tracked files reach the build, so
  `dist/` holds the app, not the payload.
- **Citable snapshot** → Zenodo (connect the GitHub repo; each Release gets a **DOI**), with the data
  files attached to the same record.

Because it's fully static, once deployed it stays online indefinitely at $0 with no server to maintain.
```
