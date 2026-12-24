import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { loadColumn, loadImage, loadManifest, loadOids, loadPackIndex, loadSpecMap, loadSpectrum, onDownloadProgress, prefetchTower, search } from './engine'
import { useGalaxyImage } from './useGalaxyImage'
import { useHeightVar } from './useHeightVar'
import Spectrum, { SpectrumThumb, gratingCoverage as coverageOf } from './Spectrum'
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
const NUM = ['redshift', 'log_mstar', 'log_sfr', 'Av']
// Filtros de rango: columna, claves de mínimo y máximo en `flt`, y etiqueta. Una sola lista para la
// máscara, el conteo de filtros activos y el panel (Av agregado 2026-11-20: estaba exportada y no
// se usaba).
const RANGES = [
  { col: 'redshift', lo: 'zmin', hi: 'zmax', label: 'Redshift' },
  { col: 'log_mstar', lo: 'mmin', hi: 'mmax', label: 'Log M★' },
  { col: 'log_sfr', lo: 'smin', hi: 'smax', label: 'Log SFR' },
  { col: 'Av', lo: 'avmin', hi: 'avmax', label: <>Dust A<sub>V</sub></> },
]
const CAT = ['field', 'morphology_name']
const BOOL = ['has_spec', 'is_prism', 'has_gratings']
const ENC_LABEL = { m2: 'M2' }
const PAGE_SIZE = 100 // fijo, sin selector: 100 galaxias por página (browse) y por búsqueda de vecinos
const DIRECTIONS = [
  { v: 'image:image', label: 'Image → Image' },
  { v: 'image:spectrum', label: 'Image → Spectrum' },
  { v: 'spectrum:image', label: 'Spectrum → Image' },
  { v: 'spectrum:spectrum', label: 'Spectrum → Spectrum' },
  // galaxias con PRISM: promedio de imagen y espectro en el espacio compartido (engine.loadJoint)
  { v: 'joint:joint', label: 'Image + Spectrum → Image + Spectrum' },
]
// Cómo se comparan las imágenes (imagen→imagen y la conjunta). "Same information": la galería del
// conjunto de filtros de la query, codificada solo con esos filtros (engine.loadGallery), para que
// una galaxia con pocos filtros encuentre también galaxias con todos; "Same filters": todas las
// galaxias tal como fueron observadas (sus vecinos suelen tener sus mismos filtros).
const COMPARE = [
  { v: 'matched', label: 'Same information' },
  { v: 'observed', label: 'Same filters' },
]
// Con tan pocos filtros, "Same information" da vecinos menos parecidos en redshift y masa (medido
// en el repo del paper, docs/methods.md: 1 a 4 filtros).
const FEW_FILTERS = 4
// Nombre legible de cada archivo de vectores en el aviso de descarga.
const DL_LABEL = { gallery_encoder: 'vectors for this filter set', gallery_shared: 'image vectors for this filter set (PRISM galaxies)', m2: 'M2 vectors', m2_shared: 'M2 image vectors (shared space)', m2_spec: 'M2 spectrum vectors', m2_shared_prism: 'M2 image vectors (PRISM galaxies)' }
// Orden de "Browse the catalog of high-redshift galaxies" (usuario, 2026-11-20). `col` null: el orden del catálogo.
const SORTS = [
  { v: 'catalog', label: 'Catalog order', col: null },
  { v: 'z-asc', label: 'Redshift, low to high', col: 'redshift', dir: 1 },
  { v: 'z-desc', label: 'Redshift, high to low', col: 'redshift', dir: -1 },
  { v: 'm-asc', label: 'Log M★, low to high', col: 'log_mstar', dir: 1 },
  { v: 'm-desc', label: 'Log M★, high to low', col: 'log_mstar', dir: -1 },
]
const EMPTY = { zmin: '', zmax: '', mmin: '', mmax: '', smin: '', smax: '', avmin: '', avmax: '', field: '', morph: '', hasSpec: false }
const fmt = (v) => (v == null || !Number.isFinite(v) ? '—' : Number(v).toFixed(2))

// La "tira de bandas": los 8 filtros NIRCam por separado (F090W→F444W), en grises. `big` agrega el
// nombre de cada filtro (ausentes en gris). El archivo en disco es UNA sola imagen 504×63 (8 paneles
// pegados, sin huecos: así lo escribe render_bands.py) — aquí se corta en 8 recuadros vía
// background-position (sprite) para poder meter una separación visual entre bandas SIN reprocesar
// 405k imágenes. Si no se pudo bajar → placeholder.
const N_BANDS = 8
function BandStrip({ oid, bandsAll, mask, big }) {
  const { url, failed } = useGalaxyImage('bands', oid)
  if (failed) return big ? <div className="ph">Band image unavailable</div> : <div className="ph sm" />
  // Cada celda = un recuadro (tile) + su propio nombre debajo (no una fila de tiles y luego, aparte,
  // una fila de nombres): así el nombre queda pegado a SU banda, no a la del vecino.
  return (
    <div className={`strip ${big ? 'big' : ''}`}>
      <div className="strip-grid">
        {Array.from({ length: N_BANDS }, (_, i) => (
          <div key={i} className="strip-cell">
            <div className="strip-tile" style={{
              backgroundImage: url && `url(${url})`,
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
// `anchor`: la grilla de esa lista; al cambiar de página se lleva su comienzo (la primera galaxia de
// la página nueva) a la parte de arriba de la pantalla, también desde el paginador de abajo.
function Pager({ page, setPage, totalPages, rangeLabel, bottom, anchor }) {
  const go = (next) => {
    setPage(next)
    anchor?.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }
  return (
    <div className={`pager ${bottom ? 'bottom' : ''}`}>
      <button onClick={() => go(Math.max(0, page - 1))} disabled={page <= 0} aria-label="Previous page">‹</button>
      <span>{rangeLabel}</span>
      <button onClick={() => go(Math.min(totalPages - 1, page + 1))} disabled={page >= totalPages - 1} aria-label="Next page">›</button>
    </div>
  )
}

// Descargas grandes en curso (vectores; engine.onDownloadProgress), en un panel fijo abajo al
// centro, visible desde cualquier parte de la página: qué se baja, barra de progreso, MB y %.
function DownloadPanel({ downloads }) {
  if (!downloads.length) return null
  return (
    <div className="dl-panel" role="status" aria-live="polite">
      <div className="dl-head"><span className="spinner" aria-hidden="true" />Downloading search data</div>
      {downloads.map((dl) => {
        const pct = dl.total ? Math.round(100 * dl.loaded / dl.total) : 0
        return (
          <div key={dl.name} className="dl-item">
            <div className="dl-row">
              <span>{DL_LABEL[dl.name] || dl.name}</span>
              <span className="dl-num">{(dl.loaded / 1e6).toFixed(0)} / {(dl.total / 1e6).toFixed(0)} MB · {pct}%</span>
            </div>
            <div className="dl-bar"><i style={{ width: `${pct}%` }} /></div>
          </div>
        )
      })}
      <div className="dl-note">Only the first time: later searches reuse it and are instant.</div>
    </div>
  )
}

// Encabezado de cada lista (explorar, por coordenada, vecinos): título, una línea de contexto y el
// paginador a la derecha — el mismo para las tres, para que la página se lea igual en todas.
function ListHead({ title, children, pager }) {
  return (
    <div className="list-head">
      <div className="list-title">
        <h2>{title}</h2>
        {children && <div className="list-meta">{children}</div>}
      </div>
      {pager}
    </div>
  )
}

// Espectro de una galaxia en la grilla (modo "Spectra"): se pide su .bin recién cuando la tarjeta
// entra en pantalla (una página son hasta 100 galaxias, ~18 KB cada una).
function SpecCell({ oid, hasSpec, dispersers }) {
  const ref = useRef(null)
  const [visible, setVisible] = useState(false)
  const [blocks, setBlocks] = useState(undefined)   // undefined: cargando · null: no se pudo leer
  useEffect(() => {
    if (!hasSpec || visible || !ref.current) return
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) setVisible(true) }, { rootMargin: '300px' })
    io.observe(ref.current)
    return () => io.disconnect()
  }, [hasSpec, visible])
  useEffect(() => {
    if (!hasSpec || !visible) return
    let alive = true
    setBlocks(undefined)
    loadSpectrum(oid, dispersers).then((b) => alive && setBlocks(b))
      .catch((e) => { console.error(`spectrum of ${oid}:`, e); if (alive) setBlocks(null) })
    return () => { alive = false }
  }, [oid, hasSpec, visible, dispersers])
  return (
    <div ref={ref} className="spec-cell">
      {!hasSpec ? <span>No spectrum</span>
        : blocks === undefined ? <span>Loading…</span>
        : (blocks && <SpectrumThumb blocks={blocks} />) || <span>Spectrum unavailable</span>}
    </div>
  )
}

// Images | Spectra: qué muestran las tarjetas de una lista (la misma elección para todas las listas).
function ShowToggle({ show, setShow }) {
  return (
    <div className="show-row">
      <span>Show</span>
      <div className="seg" role="radiogroup" aria-label="Show">
        {[['images', 'Images'], ['spectra', 'Spectra']].map(([v, label]) => (
          <button key={v} role="radio" aria-checked={show === v} className={show === v ? 'on' : ''} onClick={() => setShow(v)}>{label}</button>
        ))}
      </div>
    </div>
  )
}

// La galaxia elegida en compacto, en la columna izquierda, mientras su panel está fuera de pantalla
// (más abajo, entre los vecinos): imagen, datos, bandas y espectro. Clic en la imagen: volver arriba.
function QueryMini({ Q, bandsAll, mask, spectrum }) {
  return (
    <div className="query-mini">
      <div className="qm-title">Query galaxy</div>
      <button className="qm-img" onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })} title="Back to the query galaxy">
        <RgbImg oid={Q.oid} />
      </button>
      <code>RA {Q.ra.toFixed(5)} · Dec {Q.dec.toFixed(5)}</code>
      <dl className="qm-stats">
        <div><dt>Redshift</dt><dd>{fmt(Q.z)}</dd></div>
        <div><dt>Log M★</dt><dd>{fmt(Q.m)}</dd></div>
        <div><dt>Log SFR</dt><dd>{fmt(Q.sfr)}</dd></div>
        <div><dt>Dust A<sub>V</sub></dt><dd>{fmt(Q.av)}</dd></div>
        <div><dt>Field</dt><dd>{Q.field}</dd></div>
      </dl>
      {(Q.morph || Q.prism || Q.gratings) && (
        <div className="query-tags">
          {Q.morph && <span className="tag neutral">{Q.morph}</span>}
          {Q.prism && <span className="tag prism">PRISM</span>}
          {Q.gratings && <span className="tag gratings">Gratings</span>}
        </div>
      )}
      <BandStrip oid={Q.oid} bandsAll={bandsAll} mask={mask} big />
      {Q.spec && spectrum && <div className="qm-spec"><SpectrumThumb blocks={spectrum} /></div>}
    </div>
  )
}

// Botón (!) que abre una explicación al apretarlo; se cierra con otro clic, Escape, un clic fuera o
// al hacer scroll. La explicación es `position:fixed` bajo el botón y dentro de la pantalla: dentro
// de la columna izquierda (que tiene scroll propio) un tip absoluto quedaba recortado.
const TIP_W = 340
function InfoTip({ label, children }) {
  const [pos, setPos] = useState(null)   // null: cerrado
  const ref = useRef(null)
  useEffect(() => {
    if (!pos) return
    const close = () => setPos(null)
    const onDown = (e) => { if (!ref.current?.contains(e.target)) close() }
    const onKey = (e) => { if (e.key === 'Escape') close() }
    document.addEventListener('mousedown', onDown); document.addEventListener('keydown', onKey)
    window.addEventListener('scroll', close, true); window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', close, true); window.removeEventListener('resize', close)
    }
  }, [pos])
  const toggle = (e) => {
    if (pos) { setPos(null); return }
    const r = e.currentTarget.getBoundingClientRect()
    const width = Math.min(TIP_W, window.innerWidth - 24)
    const left = Math.min(Math.max(12, r.left + r.width / 2 - width / 2), window.innerWidth - width - 12)
    setPos({ top: r.bottom + 10, left, width })
  }
  return (
    <span className="infotip" ref={ref}>
      <button className={`info-btn ${pos ? 'open' : ''}`} aria-label={label} aria-expanded={!!pos} onClick={toggle}>!</button>
      {pos && <div className="tip" role="dialog" aria-label={label} style={pos}>{children}</div>}
    </span>
  )
}

// Filas de `values` (Float32Array) ordenadas por valor (`dir` 1 ascendente, −1 descendente), con los
// no finitos al final. Cada fila se empaqueta en un BigUint64 = (clave ordenable del float32 << 32) |
// fila y se usa el sort numérico nativo: un comparador en JS tardaba ~1.5 s con 443 mil filas.
// Clave ordenable: los bits del float32 con el signo invertido (positivos) o todos invertidos
// (negativos) ordenan como enteros sin signo igual que los floats; descendente = clave invertida.
function sortedRows(values, dir) {
  const bits = new Uint32Array(values.buffer, values.byteOffset, values.length)
  const keys = new BigUint64Array(values.length)
  let n = 0
  const tail = []
  for (let i = 0; i < values.length; i++) {
    if (!Number.isFinite(values[i])) { tail.push(i); continue }
    const b = bits[i]
    let k = (b & 0x80000000) ? (~b >>> 0) : ((b | 0x80000000) >>> 0)
    if (dir < 0) k = (~k) >>> 0
    keys[n++] = (BigInt(k) << 32n) | BigInt(i)
  }
  const sorted = keys.subarray(0, n).sort()
  const out = new Int32Array(values.length)
  for (let j = 0; j < n; j++) out[j] = Number(sorted[j] & 0xffffffffn)
  out.set(tail, n)
  return out
}

// Composite RGB (grilla + arriba del detalle). Mientras baja se ve el recuadro negro de `.rgb`.
function RgbImg({ oid, big }) {
  const { url, failed } = useGalaxyImage('rgb', oid)
  if (failed) return <div className={big ? 'ph' : 'ph sm'}>{big ? 'Image unavailable' : ''}</div>
  const cls = `rgb ${big ? 'big' : ''}`
  return url ? <img className={cls} src={url} alt={`RGB composite of ${oid}`} /> : <div className={cls} />
}

export default function App() {
  const [entered, setEntered] = useState(false)
  const topbarRef = useRef(null)
  const barRef = useRef(null)
  const [showAbout, setShowAbout] = useState(false)
  // En el teléfono los filtros empiezan plegados, para que la galaxia y la lista queden a la vista;
  // en pantallas anchas el botón no se muestra y los filtros siempre están abiertos (styles.css).
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [man, setMan] = useState(null)
  const [oids, setOids] = useState(null)
  const [cols, setCols] = useState(null)
  const [wallCols, setWallCols] = useState(null)   // lo único que necesita la portada, antes que el resto
  const [downloads, setDownloads] = useState([])  // descargas grandes en curso [{name, loaded, total}]
  const [model, setModel] = useState('m2')
  const [direction, setDirection] = useState('image:image')
  const [compare, setCompare] = useState('matched')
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
  // Qué muestran las tarjetas (images | spectra): una elección para las listas del catálogo (Browse
  // y por coordenadas) y otra para los vecinos, cada una con su valor según la dirección de búsqueda.
  const [listShow, setListShow] = useState('images')
  const [sortBy, setSortBy] = useState('catalog')
  const [resultsShow, setResultsShow] = useState('images')
  // El panel de la galaxia elegida quedó arriba, fuera de pantalla: se muestra en compacto a la izquierda.
  const queryRef = useRef(null)
  const browseGridRef = useRef(null), coordGridRef = useRef(null), resultsGridRef = useRef(null)
  const [queryOut, setQueryOut] = useState(false)
  const set = (key, v) => setFlt((p) => ({ ...p, [key]: v }))

  useEffect(() => {
    (async () => {
      const m = await loadManifest()
      // 1) Lo que necesita la PORTADA (los oids y la morfología, para el muro): 0,9 MB. Se muestra
      //    apenas llega, sin esperar el resto del catálogo.
      const morph = 'morphology_name'
      const [os, morphData] = await Promise.all([loadOids(m), loadColumn(morph, m.columns[morph].type)])
      setMan(m); setOids(os); setWallCols({ [morph]: { ...m.columns[morph], data: morphData } })
      // 2) El resto del catálogo, todo A LA VEZ, mientras la persona ve la portada.
      const names = [...NUM, ...CAT, ...BOOL, 'bands_mask', 'ra', 'dec', m.galleries.column]
      const [datas, spi] = await Promise.all([
        Promise.all(names.map((name) => loadColumn(name, m.columns[name].type))),
        // sin la leyenda de dispersores los espectros no se etiquetan, pero el resto del sitio sirve:
        // se avisa en la consola y se sigue (antes ya era así)
        loadPackIndex().catch((e) => { console.error('packs/index.json:', e); return { dispersers: [] } }),
      ])
      const c = {}
      names.forEach((name, j) => { c[name] = { ...m.columns[name], data: datas[j] } })
      setCols(c); setDispersers(spi.dispersers || [])
      // 3) Precargas: lo chico de las búsquedas con espectro (5,5 MB + el mapa espectro↔pool). La
      //    torre del encoder (57 MB) solo la usa "Same filters" (ver el efecto de la dirección); con
      //    "Same information" cada búsqueda baja la galería de su conjunto de filtros.
      ;(async () => {
        const cm = m.cross_modal?.[m.default_encoder]
        if (cm) {
          prefetchTower(cm.spec_space)
          loadSpecMap(m.n_objects).catch((e) => console.warn('prefetch of the spectrum map failed:', e))
        }
      })()
      // No se auto-selecciona ninguna galaxia: el usuario elige (Random o RA/Dec).
      setStatus(`${m.n_objects.toLocaleString('en')} galaxies · ${m.version}`)
      // Precarga la página 1 del explorer (sin filtro = oids[0..PAGE_SIZE-1], lo primero que se ve
      // al entrar) mientras el usuario todavía está en la portada, para que no aparezca en blanco
      // un instante al entrar. A diferencia del muro de la portada (Landing.jsx, `background`),
      // esto SÍ es lo próximo que se va a mostrar.
      for (const oid of os.slice(0, PAGE_SIZE)) loadImage('rgb', oid).catch((e) => console.warn(`prefetch of the image of ${oid} failed:`, e))
    })().catch((e) => setStatus('error: ' + e.message))
    return onDownloadProgress(setDownloads)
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
  const gratingCoverage = useMemo(() => coverageOf(spectrum), [spectrum])

  const [source, target] = direction.split(':')
  // Solo imagen→imagen y la conjunta comparan imágenes entre sí: ahí aplica "Same information".
  const imagesCompared = direction === 'image:image' || direction === 'joint:joint'
  // Filtros de la query (los del conjunto de su galería) cuando son pocos para "Same information".
  const queryBands = man && cols && query != null ? man.galleries.sets[cols[man.galleries.column].data[query]].bands : null
  const fewFilters = compare === 'matched' && imagesCompared && queryBands && queryBands.length <= FEW_FILTERS
  const encCanCross = !!man?.cross_modal?.[model]
  useEffect(() => { if (!encCanCross && direction !== 'image:image') setDirection('image:image') }, [encCanCross, direction])
  // Una búsqueda que parte de un espectro (espectro→…, conjunta) muestra el catálogo como espectros
  // (la galaxia a elegir debe tener PRISM); una que llega a espectros muestra los vecinos como
  // espectros, de nuevo con cada galaxia elegida. "Show" cambia ambas después.
  useEffect(() => { setListShow(source === 'image' ? 'images' : 'spectra') }, [source])
  useEffect(() => { setResultsShow(target === 'spectrum' ? 'spectra' : 'images') }, [target, query])
  // Precarga al ELEGIR (antes de la búsqueda) solo lo que esa dirección va a usar:
  //   imagen→imagen      la torre del encoder (57 MB)
  //   imagen→espectro    los espectros (5,5 MB); de la imagen basta la fila de la query (Range, 512 B)
  //   espectro→espectro  los espectros
  //   espectro→imagen    los espectros + el espacio de imagen COMPLETO (227 MB: la galería son todas)
  //   conjunta           los espectros + las filas de imagen de las galaxias con PRISM (5,5 MB)
  useEffect(() => {
    if (!man) return
    if (direction === 'image:image') { if (compare === 'observed') prefetchTower(model); return }
    const cm = man.cross_modal?.[model]
    if (!cm) return
    prefetchTower(cm.spec_space)
    loadSpecMap(man.n_objects).catch((e) => console.warn('prefetch of the spectrum map failed:', e))
    if (direction === 'spectrum:image') prefetchTower(cm.image_space)
    if (direction === 'joint:joint' && compare === 'observed') prefetchTower(cm.image_space_prism)
  }, [man, model, direction, compare])

  const catVal = (name, r) => { const c = cols[name]; const code = c.data[r]; return code ? c.legend[code - 1] : null }

  // Máscara booleana de TODOS los filtros sobre el pool (o null si no hay ninguno).
  const buildMask = useCallback(() => {
    if (!cols) return null
    const nums = RANGES.map((r) => [r.col, flt[r.lo], flt[r.hi]])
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

  // Mostrando espectros, solo galaxias con PRISM: el modelo se entrenó y trabaja solo con PRISM
  // (usuario, 2026-11-20; antes las listas aceptaban también las que solo tienen gratings). Se
  // aplica a las listas del catálogo y al pool de vecinos sin tocar `buildMask` (los filtros); el
  // rank de los vecinos sigue siendo el del ranking completo sin filtrar (engine.rankPage).
  const withPrism = useCallback((mask) => {
    const need = cols.is_prism.data, N = need.length
    const out = mask || new Uint8Array(N).fill(1)
    for (let i = 0; i < N; i++) if (!need[i]) out[i] = 0
    return out
  }, [cols])
  const listMask = useCallback(() => {
    const mask = buildMask()
    return listShow === 'spectra' && cols ? withPrism(mask) : mask
  }, [buildMask, listShow, cols, withPrism])
  // Las búsquedas hacia espectros o la conjunta ya devuelven solo galaxias con PRISM.
  const resultsMask = useCallback(() => {
    const mask = buildMask()
    return resultsShow === 'spectra' && target === 'image' && cols ? withPrism(mask) : mask
  }, [buildMask, resultsShow, target, cols, withPrism])

  // Grilla para EXPLORAR sin haber elegido query: pagina el catálogo COMPLETO (o el subconjunto que
  // pasa los filtros), en orden — no solo una muestra aleatoria, para poder recorrerlo entero.
  // Sin filtro activo, `filteredIdx` es null (evita construir un array de 405k en cada render).
  // Orden elegido: el catálogo completo ordenado por esa columna, una vez por orden; los filtros solo
  // recorren ese orden. Las filas sin valor (masa ausente en 1,704 galaxias) van al final, en el
  // orden del catálogo; los empates, también en el orden del catálogo.
  const sortOrder = useMemo(() => {
    const sort = SORTS.find((s) => s.v === sortBy)
    return cols && sort.col ? sortedRows(cols[sort.col].data, sort.dir) : null
  }, [cols, sortBy])
  const filteredIdx = useMemo(() => {
    if (!cols) return null
    const mask = listMask()
    if (!mask && !sortOrder) return null
    const N = cols.redshift.data.length, out = []
    if (sortOrder) { for (const i of sortOrder) if (!mask || mask[i]) out.push(i) }
    else for (let i = 0; i < N; i++) if (mask[i]) out.push(i)
    return out
  }, [cols, listMask, sortOrder])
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
    const mask = listMask()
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
  }, [coordRank, listMask, coordPage])
  // Nuevas coordenadas o filtro → vuelve a la página 1 de la lista por cercanía (mismo patrón de
  // "ajustar durante el render" que la búsqueda de similitud, ver más abajo).
  const coordIdRef = useRef({ coordQuery, listMask })
  if (coordIdRef.current.coordQuery !== coordQuery || coordIdRef.current.listMask !== listMask) {
    coordIdRef.current = { coordQuery, listMask }
    if (coordPage !== 0) setCoordPage(0)
  }

  // Nueva galaxia, modelo, dirección o filtro → es una búsqueda distinta, vuelve a la página 1 de
  // resultados. Se ajusta DURANTE el render (no en un efecto aparte) para que no haya un frame con
  // la página vieja y el contexto nuevo a la vez (ver "adjusting state during render" de React).
  const searchIdRef = useRef({ query, model, direction, compare, resultsMask })
  if (searchIdRef.current.query !== query || searchIdRef.current.model !== model ||
      searchIdRef.current.direction !== direction || searchIdRef.current.compare !== compare ||
      searchIdRef.current.resultsMask !== resultsMask) {
    searchIdRef.current = { query, model, direction, compare, resultsMask }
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
        k: PAGE_SIZE, offset: resultsPage * PAGE_SIZE, poolMask: resultsMask(),
        matched: compare === 'matched',
      })
      const ms = Math.round(performance.now() - t0)
      if (res == null) { setResults(null); setErr('This galaxy has no PRISM spectrum — pick another or change the direction') }
      else setResults({ ...res, ms, model, source: src, target: tgt, matched: compare === 'matched' && imagesCompared })
    } catch (e) { setErr(e.message) } finally { setBusy(false) }
  }, [query, man, model, direction, compare, imagesCompared, resultsMask, resultsPage])
  useEffect(() => { run() }, [run])

  // Navegación: `pick` apila la query actual (incluido `null` = "estaba en la grilla de explorar")
  // antes de saltar, para poder volver siempre; `back` la saca.
  const pick = (row) => { setHistory((h) => [...h, query]); setQuery(row) }
  const back = () => setHistory((h) => { if (!h.length) return h; setQuery(h[h.length - 1]); return h.slice(0, -1) })
  // Volver al INICIO del explorador de una vez (la grilla sin galaxia elegida), sin importar cuántas
  // galaxias se recorrieron: vacía la historia, suelta la galaxia y la búsqueda por coordenadas, y
  // vuelve a la página 1 de la grilla.
  // Mantiene modelo, dirección y filtros (son preferencias, no parte del recorrido).
  const home = () => { setHistory([]); setQuery(null); setCoordQuery(null); setPage(0) }
  // Al cambiar de galaxia (elegir otra desde los resultados, Back o Home), volver arriba: la vista de la
  // galaxia está al principio de la página y los resultados debajo, así que sin esto la nueva galaxia
  // quedaba fuera de la pantalla.
  useEffect(() => { window.scrollTo({ top: 0, behavior: 'smooth' }) }, [query])
  useEffect(() => {
    const el = queryRef.current
    if (!el) { setQueryOut(false); return }
    // fuera de pantalla POR ARRIBA (ya se bajó más allá de él); 70 px = la barra superior fija
    const io = new IntersectionObserver(([e]) => setQueryOut(!e.isIntersecting && e.boundingClientRect.bottom < 70),
      { rootMargin: '-70px 0px 0px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [query, cols])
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
  // Galaxias con clase morfológica (todas en EGS; 16,667 en el bundle v1.0.0): se cuenta de la
  // columna en vez de escribirlo (antes la nota decía 17,026, de un bundle anterior).
  const nMorph = useMemo(() => { if (!cols) return 0; let n = 0; for (const v of cols.morphology_name.data) n += v ? 1 : 0; return n }, [cols])
  const nActive = RANGES.flatMap((r) => [r.lo, r.hi]).filter((k) => flt[k] !== '').length + (flt.field ? 1 : 0) + (flt.morph ? 1 : 0) + (flt.hasSpec ? 1 : 0)

  const row = (r) => ({
    oid: oids[r], z: cols.redshift.data[r], m: cols.log_mstar.data[r], sfr: cols.log_sfr.data[r], av: cols.Av.data[r],
    field: catVal('field', r), morph: catVal('morphology_name', r),
    spec: !!cols.has_spec.data[r], prism: !!cols.is_prism.data[r], gratings: !!cols.has_gratings.data[r],
    ra: cols.ra.data[r], dec: cols.dec.data[r],
  })
  const Q = query != null && cols ? row(query) : null

  const specTarget = results?.target === 'spectrum'
  const jointTarget = results?.target === 'joint'
  // Una casilla se marca si lo escrito no es un número (el filtro dejaría la lista vacía sin avisar).
  // Sin límites de los datos: un valor fuera del rango filtra igual (usuario, 2026-11-20).
  const RANGE = ({ col, lo, hi, label }) => {
    const bad = (v) => v !== '' && !Number.isFinite(Number(v))
    const box = (k, word) => (
      <input value={flt[k]} placeholder={word} inputMode="decimal" className={bad(flt[k]) ? 'bad' : ''}
             aria-invalid={bad(flt[k])} title={bad(flt[k]) ? 'Enter a number' : undefined}
             onChange={(e) => set(k, e.target.value)} />
    )
    return <div className="frow" key={col}><span>{label}</span>{box(lo, 'Min')}{box(hi, 'Max')}</div>
  }
  // Tarjeta reusable (grilla de exploración, resultados de similitud y resultados por coordenada).
  // `sim`/`arcsec` null cuando no aplica. `rank` viene del ranking COMPLETO (sin filtrar) respecto
  // a lo que sea que se esté ordenando (similitud o cercanía angular) — una propiedad de la galaxia,
  // no su posición en la lista filtrada. Si el filtro deja fuera al rank #1, el que aparece arriba
  // puede mostrar "#7": es su rank real, no se renumera a 1. En exploración no hay referencia, así
  // que no se pasan ni `rank` ni `sim`/`arcsec` (no se muestran).
  const Card = (poolRow, sim, rank, arcsec, asSpectrum) => {
    const r = row(poolRow)
    return (
      <button key={poolRow} className="card" onClick={() => pick(poolRow)}>
        {rank != null && <span className="rank">#{rank}</span>}
        {asSpectrum ? <SpecCell oid={r.oid} hasSpec={r.spec} dispersers={dispersers} /> : <RgbImg oid={r.oid} />}
        {sim != null && <div className="sim"><small>Sim</small> {sim.toFixed(3)}{specTarget && <em> Spec</em>}{jointTarget && <em> Img+Spec</em>}</div>}
        {arcsec != null && <div className="sim">{arcsec < 10 ? arcsec.toFixed(2) : arcsec.toFixed(0)}″ away</div>}
        <div className="props-list">
          <div className="prow"><span className="pk">Field</span><span className="pv">{r.field}</span></div>
          <div className="prow"><span className="pk">Redshift</span><span className="pv">{fmt(r.z)}</span></div>
          <div className="prow"><span className="pk">Mass</span><span className="pv">{fmt(r.m)}</span></div>
          <div className="prow"><span className="pk">Class</span><span className="pv">{r.morph || '—'}</span></div>
          {/* las etiquetas de espectro ocupan la fila entera (sin la etiqueta "Spectrum"): en una tarjeta
              de ~150 px, PRISM y Gratings no caben al lado de esa etiqueta y Gratings quedaba cortado */}
          {(r.prism || r.gratings) && (
            <div className="prow spec-tags" title="Spectra available">
              {r.prism && <span className="tag prism">PRISM</span>}
              {r.gratings && <span className="tag gratings">Gratings</span>}
            </div>
          )}
        </div>
      </button>
    )
  }

  // La barra de búsqueda acompaña el scroll bajo la barra superior (usuario, 2026-12-23: Compare a
  // mano al recorrer los vecinos); los filtros y la grilla se ubican debajo de las dos con sus alturas.
  useHeightVar(topbarRef, '--topbar-h', [entered, !!man])
  useHeightVar(barRef, '--bar-h', [entered, !!man])

  if (!entered) return <Landing man={man} oids={oids} cols={cols ?? wallCols} onEnter={() => setEntered(true)} />

  return (
    <div className="app">
      <header className="topbar" ref={topbarRef}>
        <button className="brand-btn" onClick={() => setEntered(false)}>
          <BrandMark />
          <h1>{PROJECT.title}</h1>
        </button>
        <span className="status-pill">{status}</span>
        <button className="ghost about-btn" onClick={() => setShowAbout(true)}>About</button>
      </header>
      {showAbout && <About man={man} onClose={() => setShowAbout(false)} />}
      <DownloadPanel downloads={downloads} />

      {/* Dos grupos: CÓMO se busca (dirección y comparación) y CÓMO se llega a una galaxia
          (coordenadas, oid, al azar). Back/Home van sobre el contenido, que es lo que navegan. */}
      {man && (
        <div className="bar" ref={barRef}>
          <div className="bar-group">
            {man.encoders.length > 1 && <label className="ctl"><span>Model</span>
              <select value={model} onChange={(e) => setModel(e.target.value)}>
                {man.encoders.map((e) => <option key={e} value={e}>{ENC_LABEL[e] || e}</option>)}
              </select>
            </label>}
            <label className="ctl"><span>Search</span>
              <select value={direction} onChange={(e) => setDirection(e.target.value)}>
                {DIRECTIONS.map((d) => <option key={d.v} value={d.v} disabled={d.v !== 'image:image' && !encCanCross}>{d.label}</option>)}
              </select>
            </label>
            <div className="ctl">
              <span>Compare</span>
              <div className={`seg ${imagesCompared ? '' : 'off'}`} role="radiogroup" aria-label="Compare">
                {COMPARE.map((c) => (
                  <button key={c.v} role="radio" aria-checked={compare === c.v} className={compare === c.v ? 'on' : ''}
                          disabled={!imagesCompared} onClick={() => setCompare(c.v)}>{c.label}</button>
                ))}
              </div>
              {/* Botones apagados sin explicación parecían rotos (usuario, 2026-11-20): el (!) explica
                  las dos opciones y, cuando no aplican, por qué. */}
              <InfoTip label="About Compare">
                {!imagesCompared && <p className="tip-warn">Not used in this search. Compare applies only to Image → Image and Image + Spectrum, the searches that compare images with each other.</p>}
                <p><b>Same information:</b> every galaxy is compared using only the NIRCam filters the query has, so galaxies observed with more filters can be found too.</p>
                <p><b>Same filters:</b> galaxies are compared as observed; neighbours tend to share the query's filters.</p>
              </InfoTip>
            </div>
          </div>
          <div className="bar-group locate">
            <div className="ctl"><span>RA / Dec</span>
              <div className="joined">
                <input className="coord" value={ra} placeholder="RA°" aria-label="RA in degrees" onChange={(e) => setRa(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && goCoord()} />
                <input className="coord" value={dec} placeholder="Dec°" aria-label="Dec in degrees" onChange={(e) => setDec(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && goCoord()} />
                <button onClick={goCoord}>Go</button>
              </div>
            </div>
            <input className="find" value={find} placeholder="Oid… (internal)" aria-label="Oid"
                   onChange={(e) => setFind(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && pickFind()} />
            <button className="primary" onClick={random}>Random galaxy</button>
          </div>
        </div>
      )}

      {man && (
        <div className="main">
          <div className="side">
          {Q && queryOut && <QueryMini Q={Q} bandsAll={man.bands_all} mask={cols.bands_mask.data[query]} spectrum={spectrum} />}
          <aside className={`filters ${filtersOpen ? '' : 'folded'}`}>
            <div className="fhead">
              <svg className="fhead-icon" width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="M2.5 3.5h13l-5 6v4.5l-3 1.5v-6z" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinejoin="round" /></svg>
              <span className="fhead-title">Filters</span>
              {nActive > 0 && <span className="badge">{nActive}</span>}
              {nActive > 0 && <button className="clear" onClick={() => setFlt(EMPTY)}>Clear</button>}
              <button className="fhead-toggle" aria-expanded={filtersOpen} onClick={() => setFiltersOpen((o) => !o)}>
                {filtersOpen ? 'Hide' : 'Show'}
              </button>
            </div>
            <div className="fsub">Narrow the catalog and the neighbours.</div>
            <div className="fgroup">Physical properties</div>
            {RANGES.map(RANGE)}
            <div className="fgroup">Catalog</div>
            <div className="frow"><span>Field</span>
              <select value={flt.field} onChange={(e) => set('field', e.target.value)}>
                <option value="">All</option>
                {cols?.field.legend.map((f) => <option key={f} value={f}>{f}</option>)}
              </select></div>
            <div className="frow"><span className="flabel-tip">Morphology
              <InfoTip label="About morphology">
                <p>Classes from <a href="https://doi.org/10.1051/0004-6361/202346800" target="_blank" rel="noreferrer">Huertas-Company et al. (2024), A&amp;A 685, A48</a>: a convolutional network that classifies CEERS galaxies into spheroid, disk, irregular and bulge+disk. We use the F200W class.</p>
                <p>Only in EGS (the CEERS field): {nMorph.toLocaleString('en')} galaxies, each matched to its mutual nearest catalogue source within 0.1″.</p>
                <p>These classes are the output of another model, not visual classifications.</p>
              </InfoTip></span>
              <select value={flt.morph} onChange={(e) => set('morph', e.target.value)}>
                <option value="">All</option>
                {cols?.morphology_name.legend.map((m) => <option key={m} value={m}>{m}</option>)}
              </select></div>
            <label className="fcheck"><input type="checkbox" checked={flt.hasSpec}
              onChange={(e) => set('hasSpec', e.target.checked)} /> Has spectrum</label>
            {flt.morph && <div className="fnote">Morphology only in EGS ({nMorph.toLocaleString('en')} galaxies)</div>}
          </aside>
          </div>

          <section className="content">
            {(history.length > 0 || query != null || coordQuery) && (
              <div className="nav-row">
                {history.length > 0 && <button className="nav-btn" onClick={back} title="Previous galaxy">
                  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3L5 8l5 5" stroke="currentColor" strokeWidth="1.8" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
                  Back</button>}
                {(query != null || coordQuery) && <button className="nav-btn" onClick={home} title="Back to browsing, with no galaxy selected">
                  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 7.5L8 3l5.5 4.5M4 6.5V13h3v-3.5h2V13h3V6.5" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
                  Home</button>}
              </div>
            )}
            {Q && (
              <div className="query" ref={queryRef}>
                <div className="query-head">
                  <div className="query-title">
                    <span className="eyebrow">Query galaxy</span>
                    <code>RA {Q.ra.toFixed(5)} · Dec {Q.dec.toFixed(5)}</code>
                  </div>
                  <div className="query-tags">
                    {Q.morph && <span className="tag neutral">{Q.morph}</span>}
                    {Q.prism && <span className="tag prism">PRISM</span>}
                    {Q.gratings && <span className="tag gratings">Gratings</span>}
                    {source !== 'image' && !Q.prism && <span className="tag warn">No PRISM</span>}
                  </div>
                </div>
                <dl className="qstats">
                  <div><dt>Redshift</dt><dd>{fmt(Q.z)}</dd></div>
                  <div><dt>Log M★</dt><dd>{fmt(Q.m)}</dd></div>
                  <div><dt>Log SFR</dt><dd>{fmt(Q.sfr)}</dd></div>
        <div><dt>Dust A<sub>V</sub></dt><dd>{fmt(Q.av)}</dd></div>
                  <div><dt>Field</dt><dd>{Q.field}</dd></div>                </dl>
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
                  <ListHead title="Nearest by position"
                            pager={<Pager page={coordPage} setPage={setCoordPage} totalPages={coordTotalPages} rangeLabel={rangeLabel} anchor={coordGridRef} />}>
                    RA {coordQuery.ra.toFixed(5)} · Dec {coordQuery.dec.toFixed(5)}, closest first ·{' '}
                    <button className="linkish" onClick={() => setCoordQuery(null)}>Back to browsing</button>
                  </ListHead>
                  <ShowToggle show={listShow} setShow={setListShow} />
                  <div ref={coordGridRef} className={`grid ${listShow}`}>{coordDisplay.hits.map((h) => Card(h.row, null, h.rank, h.arcsec, listShow === 'spectra'))}</div>
                  <Pager page={coordPage} setPage={setCoordPage} totalPages={coordTotalPages} bottom rangeLabel={rangeLabel} anchor={coordGridRef} />
                </>
              )
            })()}

            {!Q && !coordQuery && (
              <>
                <ListHead title="Browse the catalog of high-redshift galaxies"
                          pager={<Pager page={page} setPage={setPage} totalPages={totalPages} anchor={browseGridRef}
                                        rangeLabel={`${(page * PAGE_SIZE + 1).toLocaleString('en')}–${Math.min((page + 1) * PAGE_SIZE, totalCount).toLocaleString('en')} of ${totalCount.toLocaleString('en')}`} />}>
                  Click a galaxy to see its nearest neighbours, or search by RA/Dec.
                </ListHead>
                <div className="list-tools">
                  <ShowToggle show={listShow} setShow={setListShow} />
                  <label className="sort-ctl"><span>Sort</span>
                    <select value={sortBy} onChange={(e) => setSortBy(e.target.value)}>
                      {SORTS.map((o) => <option key={o.v} value={o.v}>{o.label}</option>)}
                    </select>
                  </label>
                  {/* Shuffle como botón con ícono (antes un enlace pequeño en la línea de contexto;
                      usuario, 2026-11-20: "debería verse más claro"). */}
                  <button className="tool-btn" onClick={() => setPage(Math.floor(Math.random() * totalPages))}
                          title="Jump to a random page of this list">
                    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 4.5h2.5c1.6 0 2.6.8 3.5 2.2l1 1.6c.9 1.4 1.9 2.2 3.5 2.2H14M2 11.5h2.5c1.2 0 2-.4 2.7-1.2M9.3 5.7c.7-.8 1.5-1.2 2.7-1.2H14M12 2.5l2 2-2 2M12 9.5l2 2-2 2" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
                    Shuffle
                  </button>
                </div>
                {listShow === 'spectra' && <div className="list-note">Showing only galaxies with a NIRSpec PRISM spectrum, the spectra the model was trained on.</div>}
                <div ref={browseGridRef} className={`grid ${listShow}`}>{browse.map((r) => Card(r, null, null, null, listShow === 'spectra'))}</div>
                <Pager page={page} setPage={setPage} totalPages={totalPages} bottom anchor={browseGridRef}
                       rangeLabel={`${(page * PAGE_SIZE + 1).toLocaleString('en')}–${Math.min((page + 1) * PAGE_SIZE, totalCount).toLocaleString('en')} of ${totalCount.toLocaleString('en')}`} />
              </>
            )}
            {err && <div className="err">{err}</div>}
            {busy && <div className="callout info searching"><span className="spinner" aria-hidden="true" />
              {downloads.length ? 'Preparing the search: downloading its data (progress below)…' : 'Searching…'}</div>}
            {results && cols && !err && (() => {
              const resultsTotalPages = Math.max(1, Math.ceil(results.total / PAGE_SIZE))
              const rangeLabel = `${(resultsPage * PAGE_SIZE + 1).toLocaleString('en')}–${Math.min((resultsPage + 1) * PAGE_SIZE, results.total).toLocaleString('en')} of ${results.total.toLocaleString('en')}`
              return (
                <>
                  <ListHead title={`Nearest ${specTarget ? 'spectra' : jointTarget ? 'galaxies by image + spectrum' : 'images'}`}
                            pager={<Pager page={resultsPage} setPage={setResultsPage} totalPages={resultsTotalPages} rangeLabel={rangeLabel} anchor={resultsGridRef} />}>
                    {jointTarget && 'PRISM galaxies; mean of both in the shared space · '}
                    {ENC_LABEL[results.model]} · {DIRECTIONS.find((d) => d.v === `${results.source}:${results.target}`)?.label}
                    {results.matched ? ` · compared with ${queryBands?.length ?? '?'} filter${queryBands?.length === 1 ? '' : 's'}` : ''} · {results.ms} ms in your browser
                  </ListHead>
                  {fewFilters && results.matched && <div className="callout warn">This galaxy has only {queryBands.length} NIRCam filter{queryBands.length === 1 ? '' : 's'} ({queryBands.join(', ')}): with so little information its neighbours are less similar in redshift and mass.</div>}
                  <ShowToggle show={resultsShow} setShow={setResultsShow} />
                  <div ref={resultsGridRef} className={`grid ${resultsShow}`}>{results.hits.map((h) => Card(h.poolRow, h.sim, h.rank, null, resultsShow === 'spectra'))}</div>
                  <Pager page={resultsPage} setPage={setResultsPage} totalPages={resultsTotalPages} bottom rangeLabel={rangeLabel} anchor={resultsGridRef} />
                </>
              )
            })()}
          </section>
        </div>
      )}
    </div>
  )
}
