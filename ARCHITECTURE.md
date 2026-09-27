# Architecture & developer guide — JWST Galaxy Similarity Explorer

This document is the context to hand someone so they can understand this repo and change it.
For the short pitch see `README.md`; this is the "how it actually works and where to touch things".

---

## 1. What this is

A **static, serverless, public web explorer** for the paper: it holds embeddings for **405,240
JWST galaxies** and lets anyone do **similarity retrieval** (image↔spectrum) and explore each
galaxy's **morphological, physical and spectroscopic** properties — entirely in the browser, with
**no backend**.

The whole thing is designed to be **self-contained and free to host forever**: code on GitHub,
heavy assets on this repo's own GitHub Releases (or an object store), the app on GitHub Pages, and
a citable snapshot on Zenodo with a DOI. Nothing runs server-side; there is no database.

It is a **read-only sibling** of the internal app `../galaxy-twin-finder` (a FastAPI+numpy tool
used for labelling and campaigns). This repo does **not** depend on that one at runtime — it only
*reads its frozen data bundle once* to generate the static payload (see §3).

---

## 2. The big picture — three decoupled layers

```
  galaxy-twin-finder/artifacts/v2.1.0-mr/   (the frozen bundle: embeddings, cubes.h5, spectra.h5, catalog)
                    │   READ-ONLY, one-time "bridge"
                    ▼
  tools/*.py  ──►  public/data/ (vectors, catalog, oids)   +   public/assets/ (RGB, band strips, spectra)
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

The source of truth is the internal bundle at
`../galaxy-twin-finder/artifacts/v2.1.0-mr/` (immutable). It contains, for the multi-resolution
model of the paper:
- `embeddings_<space>.npy` — L2-normalized float32 vectors (image towers + cross-modal spaces).
- `cubes.h5` — per-band uint8 stamps (405240 × 8 × 63 × 63), already display-normalized.
- `spectra.h5` — rest-frame spectra, one group per oid, one subgroup per disperser block.
- `catalog.parquet`, `oids.parquet`, `spec_oids.parquet`, `manifest.json`.

The `tools/` scripts read this **read-only** and write the static payload into `public/`. This is a
**build step you run once** (like the bundle itself was generated once from the training repo). After
that, `public/` is self-contained and the app never touches `galaxy-twin-finder` again.

> If the bundle path changes, every tool takes a `--bundle` / `--cubes` / `--spectra` flag.

---

## 4. The build tools (`tools/`)

All run under a Python env with `numpy pandas pyarrow h5py pillow` (the internal repo's
`galaxy-twin-finder` conda env has them). Each is a one-time, idempotent generator.

| Tool | Reads | Writes | Notes |
|---|---|---|---|
| `export_static_data.py` | bundle `embeddings_*.npy`, `catalog.parquet`, `oids`, `spec_oids` | `public/data/` | vectors→float16, catalog→columnar typed binaries, manifest |
| `render_rgb.py` | `cubes.h5` | `public/assets/rgb/<sh>/<oid>.webp` | false-colour RGB composite, 63×63 |
| `render_bands.py` | `cubes.h5` | `public/assets/bands/<sh>/<oid>.webp` | the 8 filters side-by-side in grayscale, 504×63 |
| `export_spectra_static.py` | `spectra.h5` | `public/assets/spectra/<oid>.bin` + `index.json` | per-oid packed spectrum (all disperser blocks) |

Run order doesn't matter (they're independent). Typical:
```bash
python tools/export_static_data.py
python tools/render_rgb.py        # ~1 h, 405k images
python tools/render_bands.py      # ~1 h
python tools/export_spectra_static.py
```

**Sharding (important).** `render_rgb.py` and `render_bands.py` write into **256 sub-directories**
keyed by `sum(bytes(oid)) % 256` (2 hex). This is because a single directory with 405k files breaks
static serving (and is slow everywhere). **The exact same hash lives in `src/engine.js`
(`bandShard`)** — if you change one you MUST change the other, or images 404.

---

## 5. The static payload

### `public/data/` — vectors + catalog (small, loads on open)
- `manifest.json` — the schema: `encoders`, `default_encoder`, `cross_modal`, `n_objects`,
  `n_prism`, `spaces` (dims per space), `columns` (name→{type, legend?}), `bands_all`, `coverage`.
- `oids.txt` — the 405,240 oids, one per line, in canonical row order (row `i` ↔ vector row `i`).
- `vectors/<space>.f16` — raw little-endian float16, `(N × d)` row-per-oid. The similarity matrices.
- `cols/<name>.f32|.u8|.u16` — one catalog column per file as a typed array (numeric=f32,
  categorical=u8 codes with a legend in the manifest, bool=u8, `bands_mask`=u16 bitmask over `bands_all`).
- `spec_oids.txt` (10,736 PRISM oids) + `spec_row_to_pool.i32` (spectrum-matrix row → pool row).

### `public/assets/` — images + spectra (heavy, loads on demand)
- `rgb/<sh>/<oid>.webp` — RGB composite (grid cards + detail top).
- `bands/<sh>/<oid>.webp` — the 8-band grayscale strip (detail: "each band separately").
- `spectra/<oid>.bin` — packed spectrum, all disperser blocks (see the format in
  `export_spectra_static.py`; parsed by `engine.loadSpectrum`). Plus `index.json` = disperser legend.

**Sizes (current):** vectors ~150 MB · catalog ~30 MB · RGB ~1.6 GB · band strips ~5.4 GB ·
spectra ~270 MB → **~7.5 GB total**, of which only ~180 MB (data/) is downloaded up-front; assets are
per-galaxy on demand.

Everything under `public/data/vectors`, `public/data/*.txt/.i32`, and `public/assets/` is
**gitignored** — it's generated, and too big for git (>100 MB files). It ships via Releases/R2.

---

## 6. The frontend (`src/`)

Plain **Vite + React 19**, no router, no state library. Five files.

### `engine.js` — the data + similarity engine (no React)
The stable API the UI (or any future UI) calls:
- `loadManifest()`, `loadOids()`, `loadColumn(name, type)` — load `public/data/`.
- `loadTower(name)` — fetch a `vectors/<name>.f16`, decode float16→`Float32Array` once, cache it.
- `topK(G, nG, d, q, k, mask, excludeRow)` — the core `G @ q` top-k with a boolean filter mask.
- `search({ man, model, i, source, target, k, poolMask })` — the high-level call: handles all **4
  directions**. img→img uses the model tower; anything with spectrum uses the shared space
  (`m2_shared` for images, `m2_spec` for spectra); returns `[{poolRow, sim}]`, translating the
  spectrum gallery back to pool rows.
- `loadSpectrum(oid, dispersers)` — parse a `spectra/<oid>.bin` into blocks `[{disperser, sn50, grade, wave, flux}]`.
- `bandShard(oid)`, `bandUrl(oid)`, `rgbUrl(oid)` — the image URL helpers (MUST match the render sharding).

float16 is decoded by hand (`halfToFloat`) because browsers have no stable `Float16Array` yet.

### `App.jsx` — the whole UI
State-driven single component. Key pieces:
- On mount: loads manifest + oids + the catalog columns it needs + the spectra disperser legend.
- `buildMask()` — turns the filter state into a `Uint8Array` boolean mask over the pool (this is
  what makes filtering exact and instant).
- `run()` — calls `engine.search(...)` on any change of query/model/direction/filters/k.
- **Browse grid** when no galaxy is picked; **query detail** (RGB → bands → spectra-per-disperser)
  + **results grid** when one is. Navigation has a history stack (`pick`/`back`).
- `BandStrip`, `RgbImg` — small image components with an onError placeholder (for not-yet-rendered
  assets during dev). `Card` — the reusable result/browse card (shows RGB + props + tags).

### `Spectrum.jsx` — one rest-frame spectrum plot (one disperser block)
Pure SVG. The detail view renders one `<Spectrum>` per disperser block. Cuts the line on NaN flux
(uncovered pixels), draws strong emission lines as rest-frame guides.

### `main.jsx` / `styles.css`
Entry point; single dark stylesheet (CSS variables at `:root`, `.card`, `.filters`, `.spec`, …).

---

## 7. Models and search directions

The public site exposes **two models** (the internal one has a third, `M2-FUS`, deliberately not
published here):
- **M1** — image-only tower (DINO on JWST). Image→image only.
- **M2** — image aligned to NIRSpec **PRISM** (contrastive). Does all four directions.

Search directions (the `search` control), only PRISM galaxies participate on the spectrum side
(the spectral encoder was trained on PRISM only):
`Image→Image` · `Image→Spectrum` · `Spectrum→Image` · `Spectrum→Spectrum`.

`Image→Image` ranks in the tower; the three cross-modal ones rank in the shared projection space
where an image vector and a spectrum vector are comparable. **Never mix spaces** — ranking a tower
against a projection means nothing.

---

## 8. Key design decisions & gotchas

- **float16 vectors** — half the size of float32, measured **99.88% top-20 retrieval fidelity**
  (int8 was rejected at 90.75%). This is why quality is essentially unchanged while the payload halves.
- **Client-side brute force** — `X @ q` over 405k×64 runs in ~tens of ms in the browser. No FAISS,
  no server. Filtering is a boolean mask; the ranking never reorders, filters only *remove*.
- **Image sharding** — 256 subdirs; the hash in `render_*.py` and `engine.bandShard` **must** agree.
- **Vite dev gotcha** — the huge asset dirs are excluded from Vite's file watcher
  (`vite.config.js` → `server.watch.ignored`) or chokidar/inotify chokes on 405k files. Consequence:
  Vite only serves asset sub-dirs that existed **when it started**, so after (re)rendering images you
  must **restart `npm run dev`** once. This does NOT apply in production (static host serves files directly).
- **Relative fetch paths + `base: './'`** — all data/asset URLs are relative (`data/…`, `assets/…`),
  so the site works unchanged under GitHub Pages' `/<repo>/` base.
- **`oid` is internal** — the UI shows RA/Dec, not the oid. Search is by RA/Dec (nearest galaxy);
  the oid text box is a secondary/internal convenience.

---

## 9. Running it locally

```bash
npm install
npm run dev        # http://localhost:5180  (host 0.0.0.0)
```
Requires `public/data/` and `public/assets/` to be generated (§4). If you re-render images, restart
`npm run dev` once (§8). `npm run build` produces the static site into `dist/`.

---

## 10. How to make common changes (recipes)

- **Add a filter** (e.g. dust `Av`): it's already exported as a column? check `manifest.columns`.
  If not, add it to `NUM_COLS`/`CAT_COLS` in `export_static_data.py` and re-run. Then load it in
  `App.jsx` (`NUM`/`CAT`/`BOOL` arrays) and add a control + a clause in `buildMask()`.
- **Change the detail layout / card look** — only `App.jsx` (the `Card`, the query `detail` block)
  and `styles.css`.
- **Change the spectrum plot** — `Spectrum.jsx` (one block per call; add/remove emission lines in `LINES`).
- **Change the RGB colour mapping** — `tools/render_rgb.py` (`GROUPS`), re-run, restart dev.
- **Re-export everything from a new bundle version** — run the four `tools/` scripts with the new
  `--bundle`/`--cubes`/`--spectra` paths.
- **Add/remove a model** — it flows from the bundle: edit `SPACE_MAP`/`ENCODERS` in
  `export_static_data.py`, re-run, and the UI picks up `manifest.encoders` automatically.

---

## 11. Deployment (planned, not yet done)

- **Code** → GitHub repo (small).
- **`public/data/` + `public/assets/`** (~7.5 GB) → this repo's **GitHub Releases** (2 GB/file, free
  CDN with CORS) or an object store (Cloudflare R2, 10 GB free, free egress). The app fetches them by
  the relative paths, so the base URL is configured once.
- **App** → GitHub Pages (build with `npm run build`, publish `dist/`).
- **Citable snapshot** → Zenodo (connect the GitHub repo; each Release gets a **DOI**), with the data
  files attached to the same record.

Because it's fully static, once deployed it stays online indefinitely at $0 with no server to maintain.
```
