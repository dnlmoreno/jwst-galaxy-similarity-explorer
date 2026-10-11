import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { bandUrl, loadColumn, loadManifest, loadOids, loadSpecMap, loadSpectrum, prefetchTower, rgbUrl, search } from './engine'
import Spectrum from './Spectrum'
import BrandMark from './BrandMark'
import Landing from './Landing'
import About from './About'
import { djaCutout, djaMap, djaSpectrum, PROJECT } from './credits'

// Flechita para los enlaces externos (DJA) — el mismo ícono en todos, para que "esto abre afuera"
// se reconozca de un vistazo sin tener que leer el texto.
function Arrow() {
  return (
    <svg width="11" height="11" viewBox="0 0 11 11" aria-hidden="true">
      <path d="M3 8l5-5M4 3h4v4" stroke="currentColor" strokeWidth="1.4"
            strokeLinecap="round" strokeLinejoin="round" fill="none" />
    </svg>
  )
}

// Columnas del catálogo que la app usa (filtrar + mostrar). Sus tipos salen del manifest.
const NUM = ['redshift', 'log_mstar', 'log_sfr']
const CAT = ['field', 'morphology_name']
const BOOL = ['has_spec', 'is_prism', 'has_gratings']
const ENC_LABEL = { m1: 'M1', m2: 'M2' }
const PAGE_SIZE = 100 // fijo, sin selector: 100 galaxias por página (browse) y por búsqueda de vecinos
const DIRECTIONS = [
  { v: 'image:image', label: 'Image → Image' },
  { v: 'image:spectrum', label: 'Image → Spectrum' },
  { v: 'spectrum:image', label: 'Spectrum → Image' },
  { v: 'spectrum:spectrum', label: 'Spectrum → Spectrum' },
]
const EMPTY = { zmin: '', zmax: '', mmin: '', mmax: '', smin: '', smax: '', field: '', morph: '', hasSpec: false }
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
  if (!ok) return big ? <div className="ph">Band image rendering…</div> : <div className="ph sm" />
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
      <button onClick={() => setPage((p) => Math.max(0, p - 1))} disabled={page <= 0}>‹ Prev</button>
      <span>{rangeLabel}</span>
      <button onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))} disabled={page >= totalPages - 1}>Next ›</button>
    </div>
  )
}

// Composite RGB (grilla + arriba del detalle). Con fallback si aún no está renderizada.
function RgbImg({ oid, big }) {
  const [ok, setOk] = useState(true)
  useEffect(() => setOk(true), [oid])
  if (!ok) return <div className={big ? 'ph' : 'ph sm'}>{big ? 'Image rendering…' : ''}</div>
  return <img className={`rgb ${big ? 'big' : ''}`} src={rgbUrl(oid)} alt={`RGB composite of ${oid}`} onError={() => setOk(false)} />
}

export default function App() {
  const [entered, setEntered] = useState(false)
  const [showAbout, setShowAbout] = useState(false)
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
  const [coordQuery, setCoordQuery] = useState(null) // {ra, dec} tras "Go" — lista por cercanía, no una galaxia elegida
  const [coordPage, setCoordPage] = useState(0)
  const [flt, setFlt] = useState(EMPTY)
  const [results, setResults] = useState(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)
  const [status, setStatus] = useState('Loading catalog…')
  const [dispersers, setDispersers] = useState([])
  const [spectrum, setSpectrum] = useState(null)
  const [page, setPage] = useState(0)
  const [resultsPage, setResultsPage] = useState(0)
  const set = (key, v) => setFlt((p) => ({ ...p, [key]: v }))

  useEffect(() => {
    (async () => {
      const m = await loadManifest()
      // Todo lo demás se pide A LA VEZ (antes iba columna por columna, esperando cada una): los
      // oids, las columnas del catálogo y la leyenda de dispersores.
      const names = [...NUM, ...CAT, ...BOOL, 'bands_mask', 'ra', 'dec']
      const [os, datas, spi] = await Promise.all([
        loadOids(),
        Promise.all(names.map((name) => loadColumn(name, m.columns[name].type))),
        fetch('assets/spectra/index.json').then((r) => r.ok ? r.json() : { dispersers: [] }).catch(() => ({ dispersers: [] })),
      ])
      const c = {}
      names.forEach((name, j) => { c[name] = { ...m.columns[name], data: datas[j] } })
      setMan(m); setOids(os); setCols(c); setDispersers(spi.dispersers || [])
      // La torre del encoder por defecto (la usa casi toda búsqueda) se baja en segundo plano mientras
      // la persona está en la portada o en la grilla, para que la primera búsqueda no la espere.
      prefetchTower(m.default_encoder)
      // No se auto-selecciona ninguna galaxia: el usuario elige (Random o RA/Dec).
      setStatus(`${m.n_objects.toLocaleString('en')} galaxies · ${m.version}`)
      // Precarga la página 1 del explorer (sin filtro = oids[0..PAGE_SIZE-1], lo primero que se ve
      // al entrar) mientras el usuario todavía está en la portada, para que no aparezca en blanco
      // un instante al entrar. Prioridad normal — a diferencia del muro de la portada (ver
      // Landing.jsx, fetchpriority="low"), esto SÍ es lo próximo que se va a mostrar.
      for (let i = 0; i < Math.min(PAGE_SIZE, os.length); i++) new Image().src = rgbUrl(os[i])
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
  // Precarga al ELEGIR (antes de la búsqueda): la torre del encoder elegido y, solo si la dirección
  // usa espectro, el espacio compartido (227 MB el lado imagen) — no se baja si nadie lo pide.
  useEffect(() => {
    if (!man) return
    if (direction === 'image:image') { prefetchTower(model); return }
    const cm = man.cross_modal?.[model]
    if (!cm) return
    if (source === 'image' || target === 'image') prefetchTower(cm.image_space)
    prefetchTower(cm.spec_space)
    loadSpecMap(man.n_objects).catch((e) => console.warn('prefetch of the spectrum map failed:', e))
  }, [man, model, direction, source, target])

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

  // Ranking COMPLETO por cercanía angular a `coordQuery` (plano, cos(dec); a escala de arcsec el
  // error es despreciable) — mismo patrón que el ranking de similitud: se ordena TODO el catálogo
  // una vez, y el filtro solo decide cuáles de esas posiciones se muestran, sin renumerar (una
  // galaxia cerca del punto pedido mantiene su rank real aunque el filtro dejara fuera a las que
  // estaban más cerca).
  const coordRank = useMemo(() => {
    if (!coordQuery || !cols) return null
    const RA = cols.ra.data, DE = cols.dec.data, N = RA.length
    const cosd = Math.cos(coordQuery.dec * Math.PI / 180)
    const dist2 = new Float64Array(N)
    for (let i = 0; i < N; i++) {
      const a = (RA[i] - coordQuery.ra) * cosd, b = DE[i] - coordQuery.dec
      dist2[i] = a * a + b * b
    }
    const order = new Array(N)
    for (let i = 0; i < N; i++) order[i] = i
    order.sort((a, b) => dist2[a] - dist2[b])
    const rank = new Int32Array(N)
    for (let p = 0; p < N; p++) rank[order[p]] = p + 1
    return { dist2, order, rank }
  }, [coordQuery, cols])
  const coordDisplay = useMemo(() => {
    if (!coordRank) return null
    const mask = buildMask()
    const start = coordPage * PAGE_SIZE
    const hits = []
    let total = 0
    for (let p = 0; p < coordRank.order.length; p++) {
      const j = coordRank.order[p]
      if (mask && !mask[j]) continue
      if (total >= start && hits.length < PAGE_SIZE) {
        hits.push({ row: j, rank: coordRank.rank[j], arcsec: Math.sqrt(coordRank.dist2[j]) * 3600 })
      }
      total++
    }
    return { hits, total }
  }, [coordRank, buildMask, coordPage])
  // Nuevas coordenadas o filtro → vuelve a la página 1 de la lista por cercanía (mismo patrón de
  // "ajustar durante el render" que la búsqueda de similitud, ver más abajo).
  const coordIdRef = useRef({ coordQuery, buildMask })
  if (coordIdRef.current.coordQuery !== coordQuery || coordIdRef.current.buildMask !== buildMask) {
    coordIdRef.current = { coordQuery, buildMask }
    if (coordPage !== 0) setCoordPage(0)
  }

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
      if (res == null) { setResults(null); setErr('This galaxy has no PRISM spectrum — pick another or change the direction') }
      else setResults({ ...res, ms, model, source: src, target: tgt })
    } catch (e) { setErr(e.message) } finally { setBusy(false) }
  }, [query, man, model, direction, buildMask, resultsPage])
  useEffect(() => { run() }, [run])

  // Navegación: `pick` apila la query actual (incluido `null` = "estaba en la grilla de explorar")
  // antes de saltar, para poder volver siempre; `back` la saca.
  const pick = (row) => { setHistory((h) => [...h, query]); setQuery(row) }
  const back = () => setHistory((h) => { if (!h.length) return h; setQuery(h[h.length - 1]); return h.slice(0, -1) })
  const pickFind = () => { const s = find.trim().toLowerCase(); if (!s) return; const hit = oids.findIndex((o) => o.toLowerCase().includes(s)); if (hit >= 0) pick(hit) }
  const random = () => pick(Math.floor(Math.random() * oids.length))
  // Búsqueda por coordenadas: NO elige una galaxia por sí sola — muestra la lista completa del
  // catálogo ordenada por cercanía a ese RA/Dec (más cercana primero), igual que el resto de la app
  // muestra listas para elegir. El oid es interno, así que este es el acceso real por posición.
  const goCoord = () => {
    const r0 = Number(ra), d0 = Number(dec)
    if (ra === '' || dec === '' || !Number.isFinite(r0) || !Number.isFinite(d0)) return
    setHistory((h) => [...h, query])
    setQuery(null)
    setCoordQuery({ ra: r0, dec: d0 })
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
      <input value={flt[a]} placeholder="Min" onChange={(e) => set(a, e.target.value)} />
      <input value={flt[b]} placeholder="Max" onChange={(e) => set(b, e.target.value)} /></div>
  )
  // Tarjeta reusable (grilla de exploración, resultados de similitud y resultados por coordenada).
  // `sim`/`arcsec` null cuando no aplica. `rank` viene del ranking COMPLETO (sin filtrar) respecto
  // a lo que sea que se esté ordenando (similitud o cercanía angular) — una propiedad de la galaxia,
  // no su posición en la lista filtrada. Si el filtro deja fuera al rank #1, el que aparece arriba
  // puede mostrar "#7": es su rank real, no se renumera a 1. En exploración no hay referencia, así
  // que no se pasan ni `rank` ni `sim`/`arcsec` (no se muestran).
  const Card = (poolRow, sim, rank, arcsec) => {
    const r = row(poolRow)
    return (
      <button key={poolRow} className="card" onClick={() => pick(poolRow)}>
        {rank != null && <span className="rank">#{rank}</span>}
        <RgbImg oid={r.oid} />
        {sim != null && <div className="sim">Sim {sim.toFixed(3)}{specTarget && <em> Spec</em>}</div>}
        {arcsec != null && <div className="sim">{arcsec < 10 ? arcsec.toFixed(2) : arcsec.toFixed(0)}″ away</div>}
        <div className="props-list">
          <div className="prow"><span className="pk">Field</span><span className="pv">{r.field}</span></div>
          <div className="prow"><span className="pk">Redshift</span><span className="pv">{fmt(r.z)}</span></div>
          <div className="prow"><span className="pk">Mass</span><span className="pv">{fmt(r.m)}</span></div>
          <div className="prow"><span className="pk">Class</span><span className="pv">{r.morph || '—'}</span></div>
          {(r.prism || r.gratings) && (
            <div className="prow"><span className="pk">Spectrum</span>
              <span className="pv">
                {r.prism && <span className="tag prism">PRISM</span>}
                {r.gratings && <span className="tag gratings">Gratings</span>}
              </span>
            </div>
          )}
        </div>
      </button>
    )
  }

  if (!entered) return <Landing man={man} oids={oids} cols={cols} onEnter={() => setEntered(true)} />

  return (
    <div className="app">
      <header>
        <button className="brand-btn" onClick={() => setEntered(false)}>
          <BrandMark />
          <h1>{PROJECT.title}</h1>
        </button>
        <span className="status">{status}</span>
        <button className="linkish about-btn" onClick={() => setShowAbout(true)}>About</button>
      </header>
      {showAbout && <About man={man} onClose={() => setShowAbout(false)} />}

      {man && (
        <div className="bar">
          <label>Model
            <select value={model} onChange={(e) => setModel(e.target.value)}>
              {man.encoders.map((e) => <option key={e} value={e}>{ENC_LABEL[e] || e}</option>)}
            </select>
          </label>
          <label>Search
            <select value={direction} onChange={(e) => setDirection(e.target.value)}>
              {DIRECTIONS.map((d) => <option key={d.v} value={d.v} disabled={d.v !== 'image:image' && !encCanCross}>{d.label}</option>)}
            </select>
          </label>
          <div style={{ flex: 1 }} />
          {history.length > 0 && <button onClick={back}>← Back</button>}
          <label>RA/Dec
            <input className="coord" value={ra} placeholder="RA°" onChange={(e) => setRa(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && goCoord()} />
            <input className="coord" value={dec} placeholder="Dec°" onChange={(e) => setDec(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && goCoord()} />
          </label>
          <button onClick={goCoord}>Go</button>
          <input className="find" value={find} placeholder="Oid… (internal)"
                 onChange={(e) => setFind(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && pickFind()} />
          <button onClick={random}>Random</button>
        </div>
      )}

      {man && (
        <div className="main">
          <aside className="filters">
            <div className="fhead">Filters {nActive > 0 && <span className="badge">{nActive}</span>}
              {nActive > 0 && <button className="clear" onClick={() => setFlt(EMPTY)}>Clear</button>}</div>
            {RANGE('zmin', 'zmax', 'Redshift')}
            {RANGE('mmin', 'mmax', 'Log M★')}
            {RANGE('smin', 'smax', 'Log SFR')}
            <div className="frow"><span>Field</span>
              <select value={flt.field} onChange={(e) => set('field', e.target.value)}>
                <option value="">All</option>
                {cols?.field.legend.map((f) => <option key={f} value={f}>{f}</option>)}
              </select></div>
            <div className="frow"><span>Morphology</span>
              <select value={flt.morph} onChange={(e) => set('morph', e.target.value)}>
                <option value="">All</option>
                {cols?.morphology_name.legend.map((m) => <option key={m} value={m}>{m}</option>)}
              </select></div>
            <label className="fcheck"><input type="checkbox" checked={flt.hasSpec}
              onChange={(e) => set('hasSpec', e.target.checked)} /> Has spectrum</label>
            {flt.morph && <div className="fnote">Morphology only in EGS (17,026 gal.)</div>}
          </aside>

          <section className="content">
            {Q && (
              <div className="query">
                <div className="query-row">
                  <b>Query</b> <code>RA {Q.ra.toFixed(5)} · Dec {Q.dec.toFixed(5)}</code>
                  <span>z={fmt(Q.z)}</span><span>Log M★={fmt(Q.m)}</span><span>Log SFR={fmt(Q.sfr)}</span><span>{Q.field}</span>
                  {Q.morph && <span className="tag neutral">{Q.morph}</span>}
                  {Q.prism && <span className="tag prism">PRISM</span>}
                  {Q.gratings && <span className="tag gratings">Gratings</span>}
                  {source === 'spectrum' && !Q.prism && <span className="tag warn">No PRISM</span>}
                </div>
                <div className={`detail ${Q.spec ? 'split' : ''}`}>
                  <div className="detail-left">
                    <div className="detail-col rgb-col">
                      <div className="dlabel">RGB composite</div>
                      <div className="rgb-size-ref"><RgbImg oid={Q.oid} big /></div>
                    </div>
                    <div className="detail-col">
                      <div className="dlabel">Bands (F090W → F444W)</div>
                      <BandStrip oid={Q.oid} bandsAll={man.bands_all} mask={cols.bands_mask.data[query]} big />
                    </div>
                  </div>
                  {Q.spec && (
                    <div className="detail-right">
                      <div className="dlabel">Spectra — one per disperser</div>
                      {spectrum
                        ? <div className="specs">
                            {spectrum.map((bl, i) => (
                              <Spectrum key={i} block={bl} coverage={bl.disperser === 'PRISM' ? gratingCoverage : null} />
                            ))}
                          </div>
                        : <div className="ph">Loading spectrum…</div>}
                    </div>
                  )}
                </div>

                {/* Enlaces al DJA: espectro por CLAVE (una extracción msaexp = una página; una
                    galaxia con PRISM + gratings tiene varias, se enlazan todas). Imagen por
                    COORDENADA (el DJA no tiene página por-objeto para mosaicos). Mapa solo en
                    los campos publicados como tiles (goodss/goodsn/uds). */}
                <div className="dja-block">
                  <div className="group-title">In the DAWN JWST Archive</div>
                  <div className="ext-links">
                    {(spectrum || []).filter((bl) => bl.file).map((bl, i) => (
                      <a key={i} className="ext-link" href={djaSpectrum(bl.file)} target="_blank" rel="noreferrer"
                         title={`${bl.file}\nThe DJA spectrum page can take ~30s to load`}>
                        {bl.disperser} <Arrow />
                      </a>
                    ))}
                    <a className="ext-link" href={djaCutout(Q.ra, Q.dec)} target="_blank" rel="noreferrer">
                      JWST cutout <Arrow />
                    </a>
                    {djaMap(Q.field, Q.ra, Q.dec) && (
                      <a className="ext-link" href={djaMap(Q.field, Q.ra, Q.dec)} target="_blank" rel="noreferrer">
                        Interactive map <Arrow />
                      </a>
                    )}
                  </div>
                  {spectrum && spectrum.some((bl) => bl.file) &&
                    <div className="hint">One link per msaexp extraction. The DJA page can take ~30s to load.</div>}
                </div>
              </div>
            )}

            {!Q && coordQuery && cols && (() => {
              const coordTotalPages = Math.max(1, Math.ceil(coordDisplay.total / PAGE_SIZE))
              const rangeLabel = `${(coordPage * PAGE_SIZE + 1).toLocaleString('en')}–${Math.min((coordPage + 1) * PAGE_SIZE, coordDisplay.total).toLocaleString('en')} of ${coordDisplay.total.toLocaleString('en')}`
              return (
                <>
                  <div className="status">
                    Nearest to RA {coordQuery.ra.toFixed(5)} · Dec {coordQuery.dec.toFixed(5)}, closest first.{' '}
                    <button className="linkish" onClick={() => setCoordQuery(null)}>Back to browsing</button>
                  </div>
                  <Pager page={coordPage} setPage={setCoordPage} totalPages={coordTotalPages} rangeLabel={rangeLabel} />
                  <div className="grid">{coordDisplay.hits.map((h) => Card(h.row, null, h.rank, h.arcsec))}</div>
                  <Pager page={coordPage} setPage={setCoordPage} totalPages={coordTotalPages} bottom rangeLabel={rangeLabel} />
                </>
              )
            })()}

            {!Q && !coordQuery && (
              <>
                <div className="status">Browse the catalog — click a galaxy to see its nearest neighbours,
                  or search by <b style={{ color: 'var(--accent-hi)' }}>RA/Dec</b>.{' '}
                  <button className="linkish" onClick={() => setPage(Math.floor(Math.random() * totalPages))}>Shuffle</button></div>
                <Pager page={page} setPage={setPage} totalPages={totalPages}
                       rangeLabel={`${(page * PAGE_SIZE + 1).toLocaleString('en')}–${Math.min((page + 1) * PAGE_SIZE, totalCount).toLocaleString('en')} of ${totalCount.toLocaleString('en')}`} />
                <div className="grid">{browse.map((r) => Card(r, null))}</div>
                <Pager page={page} setPage={setPage} totalPages={totalPages} bottom
                       rangeLabel={`${(page * PAGE_SIZE + 1).toLocaleString('en')}–${Math.min((page + 1) * PAGE_SIZE, totalCount).toLocaleString('en')} of ${totalCount.toLocaleString('en')}`} />
              </>
            )}
            {err && <div className="err">{err}</div>}
            {busy && <div className="status">Searching…</div>}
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
