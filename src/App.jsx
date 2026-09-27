import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { bandUrl, loadColumn, loadManifest, loadOids, loadSpectrum, rgbUrl, search } from './engine'
import Spectrum from './Spectrum'

// Columnas del catálogo que la app usa (filtrar + mostrar). Sus tipos salen del manifest.
const NUM = ['redshift', 'log_mstar', 'log_sfr']
const CAT = ['field', 'morphology_name']
const BOOL = ['has_spec', 'is_prism', 'has_gratings']
const ENC_LABEL = { m1: 'M1', m2: 'M2' }
const PAGE_SIZE = 50 // fijo, sin selector: 50 galaxias por página (browse) y por búsqueda de vecinos
const DIRECTIONS = [
  { v: 'image:image', label: 'Image → Image' },
  { v: 'image:spectrum', label: 'Image → Spectrum' },
  { v: 'spectrum:image', label: 'Spectrum → Image' },
  { v: 'spectrum:spectrum', label: 'Spectrum → Spectrum' },
]
const EMPTY = { zmin: '', zmax: '', mmin: '', mmax: '', smin: '', smax: '', field: '', morph: '', hasSpec: false }
const short = (o) => o.replace(/^jwst_/, '')
const fmt = (v) => (v == null || !Number.isFinite(v) ? '—' : Number(v).toFixed(2))

// La "tira de bandas": los 8 filtros NIRCam por separado (F090W→F444W), en grises. `big` agrega el
// nombre de cada filtro (ausentes en gris). El archivo en disco es UNA sola imagen 504×63 (8 paneles
// pegados, sin huecos: así lo escribe render_bands.py) — aquí se corta en 8 recuadros vía
// background-position (sprite) para poder meter una separación visual entre bandas SIN reprocesar
// 405k imágenes. Si aún no está renderizada → placeholder.
const N_BANDS = 8
function BandStrip({ oid, bandsAll, mask, big }) {
  const [ok, setOk] = useState(true)
  useEffect(() => {
    setOk(true)
    const img = new Image()
    img.onerror = () => setOk(false)
    img.src = bandUrl(oid)
  }, [oid])
  if (!ok) return big ? <div className="ph">band image rendering…</div> : <div className="ph sm" />
  // Cada celda = un recuadro (tile) + su propio nombre debajo (no una fila de tiles y luego, aparte,
  // una fila de nombres): así el nombre queda pegado a SU banda, no a la del vecino.
  return (
    <div className={`strip ${big ? 'big' : ''}`}>
      <div className="strip-grid">
        {Array.from({ length: N_BANDS }, (_, i) => (
          <div key={i} className="strip-cell">
            <div className="strip-tile" style={{
              backgroundImage: `url(${bandUrl(oid)})`,
              backgroundSize: `${N_BANDS * 100}% 100%`,
              backgroundPosition: `${(i / (N_BANDS - 1)) * 100}% center`,
            }} />
            {big && bandsAll && <span className={(mask >> i) & 1 ? '' : 'off'}>{bandsAll[i]}</span>}
          </div>
        ))}
      </div>
    </div>
  )
}

// Controles de paginación reutilizables (exploración Y resultados de similitud) — mismo look, mismo
// comportamiento; solo cambian `page`/`setPage`/`totalPages` y la etiqueta de rango.
function Pager({ page, setPage, totalPages, rangeLabel, bottom }) {
  return (
    <div className={`pager ${bottom ? 'bottom' : ''}`}>
      <button onClick={() => setPage((p) => Math.max(0, p - 1))} disabled={page <= 0}>‹ prev</button>
      <span>{rangeLabel}</span>
      <button onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))} disabled={page >= totalPages - 1}>next ›</button>
    </div>
  )
}

// Composite RGB (grilla + arriba del detalle). Con fallback si aún no está renderizada.
function RgbImg({ oid, big }) {
  const [ok, setOk] = useState(true)
  useEffect(() => setOk(true), [oid])
  if (!ok) return <div className={big ? 'ph' : 'ph sm'}>{big ? 'image rendering…' : ''}</div>
  return <img className={`rgb ${big ? 'big' : ''}`} src={rgbUrl(oid)} alt={`RGB composite of ${oid}`} onError={() => setOk(false)} />
}

export default function App() {
  const [man, setMan] = useState(null)
  const [oids, setOids] = useState(null)
  const [cols, setCols] = useState(null)
  const [model, setModel] = useState('m2')
  const [direction, setDirection] = useState('image:image')
  const [query, setQuery] = useState(null)
  const [history, setHistory] = useState([])
  const [find, setFind] = useState('')
  const [ra, setRa] = useState('')
  const [dec, setDec] = useState('')
  const [coordNote, setCoordNote] = useState('')
  const [flt, setFlt] = useState(EMPTY)
  const [results, setResults] = useState(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)
  const [status, setStatus] = useState('loading catalog…')
  const [dispersers, setDispersers] = useState([])
  const [spectrum, setSpectrum] = useState(null)
  const [page, setPage] = useState(0)
  const [resultsPage, setResultsPage] = useState(0)
  const idx = useRef({})
  const set = (key, v) => setFlt((p) => ({ ...p, [key]: v }))

  useEffect(() => {
    (async () => {
      const m = await loadManifest()
      const os = await loadOids()
      idx.current = Object.fromEntries(os.map((o, i) => [o, i]))
      const c = {}
      for (const name of [...NUM, ...CAT, ...BOOL, 'bands_mask', 'ra', 'dec']) {
        const meta = m.columns[name]
        c[name] = { ...meta, data: await loadColumn(name, meta.type) }
      }
      const spi = await fetch('assets/spectra/index.json').then((r) => r.ok ? r.json() : { dispersers: [] }).catch(() => ({ dispersers: [] }))
      setMan(m); setOids(os); setCols(c); setDispersers(spi.dispersers || [])
      // No se auto-selecciona ninguna galaxia: el usuario elige (Random o RA/Dec).
      setStatus(`${m.n_objects.toLocaleString('en')} galaxies · ${m.version}`)
    })().catch((e) => setStatus('error: ' + e.message))
  }, [])

  // Espectro rest-frame de la query (si tiene): se pide su .bin al cambiar de query.
  useEffect(() => {
    if (query == null || !cols) return
    if (!cols.has_spec.data[query]) { setSpectrum(null); return }
    let alive = true
    loadSpectrum(oids[query], dispersers).then((b) => alive && setSpectrum(b)).catch(() => alive && setSpectrum(null))
    return () => { alive = false }
  }, [query, cols, oids, dispersers])

  // Cobertura λ (rango real, sin padding) de cada grating de la galaxia — se sombrea sobre el
  // panel de PRISM para mostrar dónde cae cada zoom de alta resolución dentro del overview.
  const gratingCoverage = useMemo(() => {
    if (!spectrum) return []
    return spectrum.filter((bl) => bl.disperser !== 'PRISM' && bl.wave.length).map((bl) => {
      let xmin = Infinity, xmax = -Infinity
      for (const w of bl.wave) { if (w < xmin) xmin = w; if (w > xmax) xmax = w }
      return { disperser: bl.disperser, xmin, xmax }
    })
  }, [spectrum])

  const [source, target] = direction.split(':')
  const encCanCross = !!man?.cross_modal?.[model]
  useEffect(() => { if (!encCanCross && direction !== 'image:image') setDirection('image:image') }, [encCanCross, direction])

  const catVal = (name, r) => { const c = cols[name]; const code = c.data[r]; return code ? c.legend[code - 1] : null }

  // Máscara booleana de TODOS los filtros sobre el pool (o null si no hay ninguno).
  const buildMask = useCallback(() => {
    if (!cols) return null
    const nums = [['redshift', flt.zmin, flt.zmax], ['log_mstar', flt.mmin, flt.mmax], ['log_sfr', flt.smin, flt.smax]]
    const anyNum = nums.some(([, lo, hi]) => lo !== '' || hi !== '')
    const active = anyNum || flt.field || flt.morph || flt.hasSpec
    if (!active) return null
    const N = cols.redshift.data.length
    const mask = new Uint8Array(N).fill(1)
    for (const [col, loS, hiS] of nums) {
      if (loS === '' && hiS === '') continue
      const lo = loS === '' ? null : Number(loS), hi = hiS === '' ? null : Number(hiS)
      const v = cols[col].data
      for (let i = 0; i < N; i++) if (mask[i] && !(Number.isFinite(v[i]) && (lo == null || v[i] >= lo) && (hi == null || v[i] <= hi))) mask[i] = 0
    }
    if (flt.field) { const code = cols.field.legend.indexOf(flt.field) + 1; const v = cols.field.data; for (let i = 0; i < N; i++) if (mask[i] && v[i] !== code) mask[i] = 0 }
    if (flt.morph) { const code = cols.morphology_name.legend.indexOf(flt.morph) + 1; const v = cols.morphology_name.data; for (let i = 0; i < N; i++) if (mask[i] && v[i] !== code) mask[i] = 0 }
    if (flt.hasSpec) { const v = cols.has_spec.data; for (let i = 0; i < N; i++) if (mask[i] && !v[i]) mask[i] = 0 }
    return mask
  }, [cols, flt])

  // Grilla para EXPLORAR sin haber elegido query: pagina el catálogo COMPLETO (o el subconjunto que
  // pasa los filtros), en orden — no solo una muestra aleatoria, para poder recorrerlo entero.
  // Sin filtro activo, `filteredIdx` es null (evita construir un array de 405k en cada render).
  const filteredIdx = useMemo(() => {
    if (!cols) return null
    const mask = buildMask()
    if (!mask) return null
    const N = cols.redshift.data.length, out = []
    for (let i = 0; i < N; i++) if (mask[i]) out.push(i)
    return out
  }, [cols, buildMask])
  const totalCount = filteredIdx ? filteredIdx.length : (cols ? cols.redshift.data.length : 0)
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE))
  useEffect(() => { setPage(0) }, [filteredIdx])
  const browse = useMemo(() => {
    if (!cols) return []
    const start = page * PAGE_SIZE
    if (filteredIdx) return filteredIdx.slice(start, start + PAGE_SIZE)
    const out = []
    for (let i = start; i < Math.min(start + PAGE_SIZE, totalCount); i++) out.push(i)
    return out
  }, [cols, filteredIdx, page, totalCount])

  // Nueva galaxia, modelo, dirección o filtro → es una búsqueda distinta, vuelve a la página 1 de
  // resultados. Se ajusta DURANTE el render (no en un efecto aparte) para que no haya un frame con
  // la página vieja y el contexto nuevo a la vez (ver "adjusting state during render" de React).
  const searchIdRef = useRef({ query, model, direction, buildMask })
  if (searchIdRef.current.query !== query || searchIdRef.current.model !== model ||
      searchIdRef.current.direction !== direction || searchIdRef.current.buildMask !== buildMask) {
    searchIdRef.current = { query, model, direction, buildMask }
    if (resultsPage !== 0) setResultsPage(0)
  }

  const run = useCallback(async () => {
    if (!man) return
    if (query == null) { setResults(null); setErr(null); return } // volver a explorar limpia la última búsqueda
    setBusy(true); setErr(null)
    try {
      const [src, tgt] = direction.split(':')
      const t0 = performance.now()
      const res = await search({
        man, model, i: query, source: src, target: tgt,
        k: PAGE_SIZE, offset: resultsPage * PAGE_SIZE, poolMask: buildMask(),
      })
      const ms = Math.round(performance.now() - t0)
      if (res == null) { setResults(null); setErr('this galaxy has no PRISM spectrum — pick another or change the direction') }
      else setResults({ ...res, ms, model, source: src, target: tgt })
    } catch (e) { setErr(e.message) } finally { setBusy(false) }
  }, [query, man, model, direction, buildMask, resultsPage])
  useEffect(() => { run() }, [run])

  // Navegación: `pick` apila la query actual (incluido `null` = "estaba en la grilla de explorar")
  // antes de saltar, para poder volver siempre; `back` la saca.
  const pick = (row) => { setHistory((h) => [...h, query]); setQuery(row) }
  const back = () => setHistory((h) => { if (!h.length) return h; setQuery(h[h.length - 1]); return h.slice(0, -1) })
  const pickFind = () => { const s = find.trim().toLowerCase(); if (!s) return; const hit = oids.find((o) => o.toLowerCase().includes(s)); if (hit) pick(idx.current[hit]) }
  const random = () => pick(Math.floor(Math.random() * oids.length))
  // Búsqueda por coordenadas: la galaxia más cercana en RA/Dec (aprox. plana con cos(dec); a
  // escalas de arcsec el error es despreciable). El oid es interno, así que este es el acceso real.
  const goCoord = () => {
    const r0 = Number(ra), d0 = Number(dec)
    if (ra === '' || dec === '' || !Number.isFinite(r0) || !Number.isFinite(d0)) return
    const RA = cols.ra.data, DE = cols.dec.data, N = RA.length, cosd = Math.cos(d0 * Math.PI / 180)
    let best = -1, bd = Infinity
    for (let i = 0; i < N; i++) { const a = (RA[i] - r0) * cosd, b = DE[i] - d0, s = a * a + b * b; if (s < bd) { bd = s; best = i } }
    if (best >= 0) { setCoordNote(`nearest ${Math.round(Math.sqrt(bd) * 3600)}″ away`); pick(best) }
  }
  const nActive = ['zmin', 'zmax', 'mmin', 'mmax', 'smin', 'smax'].filter((k) => flt[k] !== '').length + (flt.field ? 1 : 0) + (flt.morph ? 1 : 0) + (flt.hasSpec ? 1 : 0)

  const row = (r) => ({
    oid: oids[r], z: cols.redshift.data[r], m: cols.log_mstar.data[r], sfr: cols.log_sfr.data[r],
    field: catVal('field', r), morph: catVal('morphology_name', r),
    spec: !!cols.has_spec.data[r], prism: !!cols.is_prism.data[r], gratings: !!cols.has_gratings.data[r],
    ra: cols.ra.data[r], dec: cols.dec.data[r],
  })
  const Q = query != null && cols ? row(query) : null
  const specTarget = results?.target === 'spectrum'
  const RANGE = (a, b, lbl) => (
    <div className="frow"><span>{lbl}</span>
      <input value={flt[a]} placeholder="min" onChange={(e) => set(a, e.target.value)} />
      <input value={flt[b]} placeholder="max" onChange={(e) => set(b, e.target.value)} /></div>
  )
  // Tarjeta reusable (grilla de exploración y de resultados). `sim` null en exploración. `rank`
  // solo tiene sentido en resultados: viene de `engine.search` y es la posición de la galaxia en el
  // ranking de similitud COMPLETO (sin filtrar) respecto a la elegida — una propiedad suya, no su
  // posición en la lista filtrada. Si el filtro deja fuera al rank #1, el que aparece arriba puede
  // mostrar "#7" o lo que sea: es su rank real, no se renumera a 1. En exploración no hay ninguna
  // galaxia de referencia, así que no se pasa `rank` (no se muestra).
  const Card = (poolRow, sim, rank) => {
    const r = row(poolRow)
    return (
      <button key={poolRow} className="card" onClick={() => pick(poolRow)}>
        {rank != null && <span className="rank">#{rank}</span>}
        <RgbImg oid={r.oid} />
        {sim != null && <div className="sim">sim {sim.toFixed(3)}{specTarget && <em> spec</em>}</div>}
        <div className="props"><span>z {fmt(r.z)}</span><span>M★ {fmt(r.m)}</span><span>{r.field}</span></div>
        {r.morph && <span className="morph">{r.morph}</span>}
        {r.prism && <span className="spec">PRISM</span>}
        {r.gratings && <span className="spec grating">Gratings</span>}
      </button>
    )
  }

  return (
    <div className="app">
      <header>
        <h1>JWST Galaxy Similarity Explorer</h1>
        <span className="status">{status}</span>
      </header>

      {man && (
        <div className="bar">
          <label>model
            <select value={model} onChange={(e) => setModel(e.target.value)}>
              {man.encoders.map((e) => <option key={e} value={e}>{ENC_LABEL[e] || e}</option>)}
            </select>
          </label>
          <label>search
            <select value={direction} onChange={(e) => setDirection(e.target.value)}>
              {DIRECTIONS.map((d) => <option key={d.v} value={d.v} disabled={d.v !== 'image:image' && !encCanCross}>{d.label}</option>)}
            </select>
          </label>
          <div style={{ flex: 1 }} />
          {history.length > 0 && <button onClick={back}>← back</button>}
          <label>RA/Dec
            <input className="coord" value={ra} placeholder="RA°" onChange={(e) => setRa(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && goCoord()} />
            <input className="coord" value={dec} placeholder="Dec°" onChange={(e) => setDec(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && goCoord()} />
          </label>
          <button onClick={goCoord}>go</button>
          <input className="find" value={find} placeholder="oid… (internal)"
                 onChange={(e) => setFind(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && pickFind()} />
          <button onClick={random}>random</button>
        </div>
      )}

      {man && (
        <div className="main">
          <aside className="filters">
            <div className="fhead">filters {nActive > 0 && <span className="badge">{nActive}</span>}
              {nActive > 0 && <button className="clear" onClick={() => setFlt(EMPTY)}>clear</button>}</div>
            {RANGE('zmin', 'zmax', 'redshift')}
            {RANGE('mmin', 'mmax', 'log M★')}
            {RANGE('smin', 'smax', 'log SFR')}
            <div className="frow"><span>field</span>
              <select value={flt.field} onChange={(e) => set('field', e.target.value)}>
                <option value="">all</option>
                {cols?.field.legend.map((f) => <option key={f} value={f}>{f}</option>)}
              </select></div>
            <div className="frow"><span>morphology</span>
              <select value={flt.morph} onChange={(e) => set('morph', e.target.value)}>
                <option value="">all</option>
                {cols?.morphology_name.legend.map((m) => <option key={m} value={m}>{m}</option>)}
              </select></div>
            <label className="fcheck"><input type="checkbox" checked={flt.hasSpec}
              onChange={(e) => set('hasSpec', e.target.checked)} /> has spectrum</label>
            {flt.morph && <div className="fnote">morphology only in EGS (17,026 gal.)</div>}
          </aside>

          <section className="content">
            {Q && (
              <div className="query">
                <div className="query-row">
                  <b>query</b> <code>RA {Q.ra.toFixed(5)} · Dec {Q.dec.toFixed(5)}</code>
                  <span>z={fmt(Q.z)}</span><span>log M★={fmt(Q.m)}</span><span>log SFR={fmt(Q.sfr)}</span><span>{Q.field}</span>
                  {Q.morph && <span className="morph">{Q.morph}</span>}
                  {Q.prism && <span className="spec">PRISM</span>}
                  {Q.gratings && <span className="spec grating">Gratings</span>}
                  {coordNote && <span className="cnote">{coordNote}</span>}
                  {source === 'spectrum' && !Q.prism && <span className="warn">no PRISM</span>}
                </div>
                <div className={`detail ${Q.spec ? 'split' : ''}`}>
                  <div className="detail-left">
                    <div className="detail-col rgb-col">
                      <div className="dlabel">RGB composite</div>
                      <div className="rgb-size-ref"><RgbImg oid={Q.oid} big /></div>
                    </div>
                    <div className="detail-col">
                      <div className="dlabel">bands (F090W → F444W)</div>
                      <BandStrip oid={Q.oid} bandsAll={man.bands_all} mask={cols.bands_mask.data[query]} big />
                    </div>
                  </div>
                  {Q.spec && (
                    <div className="detail-right">
                      <div className="dlabel">spectra — one per disperser</div>
                      {spectrum
                        ? <div className="specs">
                            {spectrum.map((bl, i) => (
                              <Spectrum key={i} block={bl} coverage={bl.disperser === 'PRISM' ? gratingCoverage : null} />
                            ))}
                          </div>
                        : <div className="ph">loading spectrum…</div>}
                    </div>
                  )}
                </div>
              </div>
            )}

            {!Q && (
              <>
                <div className="status">Browse the catalog — click a galaxy to see its nearest neighbours,
                  or search by <b style={{ color: 'var(--gold-hi)' }}>RA/Dec</b>.{' '}
                  <button className="linkish" onClick={() => setPage(Math.floor(Math.random() * totalPages))}>shuffle</button></div>
                <Pager page={page} setPage={setPage} totalPages={totalPages}
                       rangeLabel={`${(page * PAGE_SIZE + 1).toLocaleString('en')}–${Math.min((page + 1) * PAGE_SIZE, totalCount).toLocaleString('en')} of ${totalCount.toLocaleString('en')}`} />
                <div className="grid">{browse.map((r) => Card(r, null))}</div>
                <Pager page={page} setPage={setPage} totalPages={totalPages} bottom
                       rangeLabel={`${(page * PAGE_SIZE + 1).toLocaleString('en')}–${Math.min((page + 1) * PAGE_SIZE, totalCount).toLocaleString('en')} of ${totalCount.toLocaleString('en')}`} />
              </>
            )}
            {err && <div className="err">{err}</div>}
            {busy && <div className="status">searching…</div>}
            {results && cols && !err && (() => {
              const resultsTotalPages = Math.max(1, Math.ceil(results.total / PAGE_SIZE))
              const rangeLabel = `${(resultsPage * PAGE_SIZE + 1).toLocaleString('en')}–${Math.min((resultsPage + 1) * PAGE_SIZE, results.total).toLocaleString('en')} of ${results.total.toLocaleString('en')}`
              return (
                <>
                  <div className="status">
                    {rangeLabel} nearest {specTarget ? 'spectra' : 'images'} · {ENC_LABEL[results.model]} ·{' '}
                    {results.source[0]}→{results.target[0]} · {results.ms} ms (in your browser)
                  </div>
                  <Pager page={resultsPage} setPage={setResultsPage} totalPages={resultsTotalPages} rangeLabel={rangeLabel} />
                  <div className="grid">{results.hits.map((h) => Card(h.poolRow, h.sim, h.rank))}</div>
                  <Pager page={resultsPage} setPage={setResultsPage} totalPages={resultsTotalPages} bottom rangeLabel={rangeLabel} />
                </>
              )
            })()}
          </section>
        </div>
      )}
    </div>
  )
}
