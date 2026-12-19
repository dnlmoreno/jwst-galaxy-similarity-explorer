// Motor de búsqueda por similitud, 100% en el navegador. Reemplaza al backend numpy: carga los
// embeddings f16 (los decodifica a Float32 una vez) y hace `X @ q` sobre los 405k vectores, con
// una máscara booleana para los filtros. Sin servidor, sin dependencias.

import { rangeReader } from './ranges.js'

// Bases de las URLs, desde .env (relativas: `npm run dev` sirve public/) o .env.production (el
// dataset de Hugging Face donde se suben public/data y public/packs). Sin valor por defecto en el
// código: si falta, loadManifest falla diciendo cuál. En Node (tools/check_*.mjs) no hay
// import.meta.env y estas funciones no se usan.
const ENV = import.meta.env ?? {}
const DATA = ENV.VITE_DATA_BASE?.replace(/\/$/, '')    // vectores + catálogo
const PACKS = ENV.VITE_PACKS_BASE?.replace(/\/$/, '')  // imágenes + espectros (tools/pack_assets.py)

// Todo lo que se descarga se cachea como PROMESA por nombre: dos pedidos simultáneos (p.ej. el
// doble efecto de React StrictMode en `npm run dev`, o una precarga y la búsqueda que la necesita)
// comparten una sola descarga. Si falla, sale del caché para que el próximo intento reintente.
const _cache = new Map()
function cached(key, make) {
  if (!_cache.has(key)) {
    const p = make()
    p.catch(() => _cache.delete(key))
    _cache.set(key, p)
  }
  return _cache.get(key)
}
async function get(url) {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
  return res
}

export function loadManifest() {
  for (const [key, v] of [['VITE_DATA_BASE', DATA], ['VITE_PACKS_BASE', PACKS]])
    if (!v) throw new Error(`${key} is not set (see .env)`)
  return cached('manifest', async () => (await get(`${DATA}/manifest.json`)).json())
}
// Los oids en binario si el manifest lo declara (`oids.encoding = u8_delta`: primer oid + N-1
// diferencias u8, 0,44 MB) y si no el texto de siempre (oids.txt, 3 MB). Mismos strings en ambos casos.
export function loadOids(man) {
  return cached('oids', async () => {
    const enc = man?.oids
    if (enc?.encoding === 'u8_delta') {
      const delta = new Uint8Array(await (await get(`${DATA}/${enc.file}`)).arrayBuffer())
      if (delta.length !== man.n_objects - 1) throw new Error(`${enc.file}: ${delta.length} deltas for ${man.n_objects} oids`)
      const out = new Array(man.n_objects)
      let v = enc.first
      out[0] = String(v)
      for (let i = 0; i < delta.length; i++) { v += delta[i]; out[i + 1] = String(v) }
      return out
    }
    return (await (await get(`${DATA}/oids.txt`)).text()).split('\n')
  })
}

// ── Imágenes y espectros ─────────────────────────────────────────────────────────────────────────
// Un archivo por tipo (`rgb`, `bands`, `spectra`) con las piezas de todas las galaxias pegadas en el
// orden de oids.txt. `index.json` describe cada tipo y trae la leyenda de dispersores.
export function loadPackIndex() {
  return cached('packs', async () => (await get(`${PACKS}/index.json`)).json())
}

// Índice de un tipo: dónde empieza cada pieza (suma de los largos) y, si no todas las galaxias tienen
// pieza, la fila de cada una.
function loadPack(kind) {
  return cached(`pack:${kind}`, async () => {
    const { n, bytes, sizes: type, rows: rowsFile } = (await loadPackIndex()).kinds[kind]
    const read = async (file) => (await get(`${PACKS}/${file}`)).arrayBuffer()
    const [sizesBuf, rowsBuf] = await Promise.all([read(`${kind}.sizes.${type}`), rowsFile ? read(rowsFile) : null])
    const sizes = type === 'u16' ? new Uint16Array(sizesBuf) : new Uint32Array(sizesBuf)
    const rows = rowsBuf && new Int32Array(rowsBuf)
    if (sizes.length !== n || (rows && rows.length !== n)) throw new Error(`packs/${kind}: ${sizes.length} sizes for ${n} pieces`)
    const start = new Float64Array(n + 1)
    for (let i = 0; i < n; i++) start[i + 1] = start[i] + sizes[i]
    if (start[n] !== bytes) throw new Error(`packs/${kind}: the sizes add up to ${start[n]} of ${bytes} bytes`)
    return { start, rows, reader: rangeReader(`${PACKS}/${kind}.bin`) }
  })
}

// Los bytes de la pieza de una galaxia, o null si no tiene (solo pasa con los espectros).
async function loadPiece(kind, oid, options) {
  const [pack, oids] = await Promise.all([loadPack(kind), loadManifest().then(loadOids)])
  const row = oidRow(oids, oid)
  if (row < 0) throw new Error(`unknown oid ${oid}`)
  const i = pack.rows ? rowIndex(pack.rows, row) : row
  return i < 0 ? null : pack.reader.read(pack.start[i], pack.start[i + 1], options)
}

// Fila de un oid en la lista del catálogo (oids crecientes como números; pack_assets.py lo exige).
function oidRow(oids, oid) {
  const v = Number(oid)
  let lo = 0, hi = oids.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1, m = Number(oids[mid])
    if (m === v) return mid
    if (m < v) lo = mid + 1
    else hi = mid - 1
  }
  return -1
}

// La imagen de una galaxia (`rgb` o `bands`) como URL local del navegador. Queda en memoria (2–15 kB
// cada una), así que volver a mostrarla no la baja de nuevo. `background`: ver ranges.js.
export function loadImage(kind, oid, options) {
  return cached(`image:${kind}:${oid}`, async () =>
    URL.createObjectURL(new Blob([await loadPiece(kind, oid, options)], { type: 'image/webp' })))
}

// Progreso de las descargas grandes (los vectores): la app se suscribe para mostrar
// "Downloading … MB (45%)" en vez de un "Searching…" que parece colgado.
const _progress = new Set()
export function onDownloadProgress(fn) { _progress.add(fn); return () => _progress.delete(fn) }
const _active = new Map()   // name → {loaded, total}
function report() { const list = [..._active.entries()].map(([name, p]) => ({ name, ...p })); for (const fn of _progress) fn(list) }

// Descarga con progreso: lee el cuerpo por partes (fetch streaming) y llena un buffer del tamaño
// declarado por Content-Length (si no lo hay, junta las partes).
async function download(url, name) {
  const res = await get(url)
  const total = Number(res.headers.get('content-length')) || 0
  if (!res.body || !total) return new Uint8Array(await res.arrayBuffer())
  const out = new Uint8Array(total), reader = res.body.getReader()
  let loaded = 0, last = 0
  _active.set(name, { loaded, total }); report()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (loaded + value.length > total) throw new Error(`${url}: more bytes than Content-Length ${total}`)
      out.set(value, loaded); loaded += value.length
      if (loaded - last > total / 100) { last = loaded; _active.set(name, { loaded, total }); report() }
    }
  } finally { _active.delete(name); report() }
  if (loaded !== total) throw new Error(`${url}: got ${loaded} of ${total} bytes`)
  return out
}

// half-float (IEEE 754 binary16) → Number. Se decodifica la matriz entera una vez al cargar cada
// torre; después las consultas trabajan sobre Float32Array (rápido). No hay Float16Array estable
// en los navegadores todavía, así que se convierte a mano.
function halfToFloat(h) {
  const s = (h & 0x8000) >> 15, e = (h & 0x7c00) >> 10, f = h & 0x03ff
  if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024)
  if (e === 0x1f) return f ? NaN : (s ? -Infinity : Infinity)
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024)
}
// Tabla de las 65.536 mitades posibles, calculada una vez: decodificar es un lookup. Mismos valores
// bit a bit que llamar halfToFloat por elemento, ~19× más rápido (medido en Node 20 sobre el espacio
// compartido de M2, 442.995 × 256: 7,1 s → 0,37 s).
let _halfTable = null
function f16ToF32(u16) {
  if (!_halfTable) {
    _halfTable = new Float32Array(65536)
    for (let h = 0; h < 65536; h++) _halfTable[h] = halfToFloat(h)
  }
  const out = new Float32Array(u16.length)
  for (let i = 0; i < u16.length; i++) out[i] = _halfTable[u16[i]]
  return out
}

// Una matriz de vectores completa (`vectors/<name>.f16`), decodificada a Float32Array una vez.
export function loadTower(name) {
  return cached(`tower:${name}`, async () => {
    const bytes = await download(`${DATA}/vectors/${name}.f16`, name)
    return f16ToF32(new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2))
  })
}

// UNA fila de una matriz de vectores, sin bajar el archivo: HTTP Range de `d` float16 (512 bytes con
// d = 256). Es lo que necesita imagen→espectro (el vector de la galaxia query en el espacio
// compartido de imágenes, 227 MB entero). Si la matriz ya está cargada se usa esa. Si el servidor
// ignora el Range (responde 200 con el archivo completo), se aprovecha esa descarga como la matriz.
export async function loadRow(name, d, i) {
  const key = `tower:${name}`
  if (_cache.has(key)) return rowOf(await _cache.get(key), d, i)
  const res = await fetch(`${DATA}/vectors/${name}.f16`, { headers: { Range: `bytes=${i * d * 2}-${(i + 1) * d * 2 - 1}` } })
  if (res.status === 206) {
    const buf = await res.arrayBuffer()
    if (buf.byteLength !== d * 2) throw new Error(`vectors/${name}.f16 row ${i}: got ${buf.byteLength} bytes`)
    return f16ToF32(new Uint16Array(buf))
  }
  if (!res.ok) throw new Error(`vectors/${name}.f16: HTTP ${res.status}`)
  console.warn(`vectors/${name}.f16: the server ignored the Range request; using the whole file`)
  const all = f16ToF32(new Uint16Array(await res.arrayBuffer()))
  _cache.set(key, Promise.resolve(all))
  return rowOf(all, d, i)
}

// Galería de un conjunto de filtros ("Same information"): los vectores de las galaxias que tienen
// todos los filtros del conjunto, codificadas por M2 SOLO con esos filtros, y su fila en el pool
// (`encoder`) o en spec_oids (`shared`). Se descarga la primera vez que se busca con ese conjunto y
// queda en caché. Vienen en f16 o f32 (f32 donde f16 cambia los vecinos; lo dice el manifest).
// Medido (docs/methods.md del repo del paper): las galaxias incompletas pasan a encontrar galaxias
// con todos los filtros en vez de solo las de su mismo programa.
export function loadGallery(man, space, setIndex) {
  const g = man.galleries, e = g.sets[setIndex]
  const type = e?.[`${space}_type`]
  if (!type) throw new Error(`no ${space} gallery for filter set ${e?.set}`)
  return cached(`gallery:${space}:${e.set}`, async () => {
    const url = `${g.base}/${space}/${e.set}`
    const [bytes, rowBytes] = await Promise.all([
      download(`${url}.${type}`, `gallery_${space}`),
      get(`${url}.rows.i32`).then((r) => r.arrayBuffer()),
    ])
    const n = e[`${space}_n`], d = g.dims[space]
    const G = type === 'f16'
      ? f16ToF32(new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2))
      : new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4)
    const rows = new Int32Array(rowBytes)
    if (G.length !== n * d || rows.length !== n) throw new Error(`${url}: ${G.length / d} vectors, ${rows.length} rows, expected ${n}`)
    return { G, rows, n, d }
  })
}

// Posición de `value` en `rows` (creciente), o -1.
export function rowIndex(rows, value) {
  let lo = 0, hi = rows.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (rows[mid] === value) return mid
    if (rows[mid] < value) lo = mid + 1
    else hi = mid - 1
  }
  return -1
}

// Página del ranking dentro de una galería: la query es la galería misma en la fila `qRow`, los
// resultados se traducen con `rows` y la máscara (sobre las filas que traducen `rows`) se lleva a la
// galería. Igual que la búsqueda de siempre, el rank es el de la galería completa sin filtrar.
export function rankGallery(G, rows, d, qRow, mask, offset, k) {
  let maskG = null
  if (mask) { maskG = new Uint8Array(rows.length); for (let r = 0; r < rows.length; r++) maskG[r] = mask[rows[r]] }
  const { total, hits } = rankPage(G, rows.length, d, rowOf(G, d, qRow), qRow, maskG, offset, k)
  return { total, hits: hits.map((h) => ({ row: rows[h.row], sim: h.sim, rank: h.rank })) }
}

// Precarga en segundo plano (no bloquea): la usa la app apenas carga el catálogo (la torre por
// defecto) y al elegir una dirección con espectro (el espacio compartido). Un fallo se avisa en la
// consola; la búsqueda real lo reintenta y muestra el error si persiste.
export function prefetchTower(name) {
  return loadTower(name).catch((e) => console.warn(`prefetch of ${name} failed:`, e))
}

// Página `offset…offset+k` del ranking de la galería (matriz `G`, `nG` filas × `d`) contra `q`,
// restringida a las filas de `mask` (null = todas). El rank de cada fila es GLOBAL (sin filtro): una
// galaxia mantiene su rank aunque el filtro oculte a otras. `excludeRow` (la contraparte del query)
// queda con score -Infinity. Orden = score descendente y, a igual score, fila ascendente (lo mismo que
// daba el sort estable de antes sobre todo el catálogo); rank = posición en ese orden.
//
// Sin ordenar las N filas: un heap con las `offset+k` mejores filas visibles y, para cada fila mostrada,
// su rank contando cuántas la preceden. Medido en Node 20 (442.995 × 64): 363 ms → ~115 ms por
// búsqueda, con las mismas filas y los mismos ranks (tools/check_search.mjs lo verifica).
export function rankPage(G, nG, d, q, excludeRow, mask, offset, k) {
  const scores = new Float32Array(nG)
  let total = 0
  for (let j = 0; j < nG; j++) {
    if (j === excludeRow) scores[j] = -Infinity
    else {
      let dot = 0
      const base = j * d
      for (let t = 0; t < d; t++) dot += G[base + t] * q[t]
      scores[j] = dot
    }
    if (!mask || mask[j]) total++
  }
  // `a` va antes que `b` en el ranking
  const before = (a, b) => scores[a] > scores[b] || (scores[a] === scores[b] && a < b)
  // min-heap (la PEOR de las guardadas en la raíz) con las M mejores filas visibles
  const M = Math.min(offset + k, total)
  const heap = []
  const up = (i) => { while (i > 0) { const p = (i - 1) >> 1; if (before(heap[p], heap[i])) { [heap[p], heap[i]] = [heap[i], heap[p]]; i = p } else break } }
  const down = (i) => {
    for (;;) {
      const l = 2 * i + 1, r = l + 1
      let w = i
      if (l < heap.length && before(heap[w], heap[l])) w = l
      if (r < heap.length && before(heap[w], heap[r])) w = r
      if (w === i) return
      ;[heap[w], heap[i]] = [heap[i], heap[w]]; i = w
    }
  }
  if (M > 0) {
    for (let j = 0; j < nG; j++) {
      if (mask && !mask[j]) continue
      if (heap.length < M) { heap.push(j); up(heap.length - 1) }
      else if (before(j, heap[0])) { heap[0] = j; down(0) }
    }
  }
  heap.sort((a, b) => (before(a, b) ? -1 : 1))
  const page = heap.slice(offset, offset + k)
  const hits = page.map((j) => {
    const s = scores[j]
    let r = 1
    for (let i = 0; i < nG; i++) if (scores[i] > s || (scores[i] === s && i < j)) r++
    return { row: j, sim: s, rank: r }
  })
  return { total, hits }
}

// El vector fila `i` de una matriz aplanada (N·d).
export const rowOf = (arr, d, i) => arr.subarray(i * d, i * d + d)

// Espectro rest-frame de un oid (null si no tiene): parsea su binario (ver tools/export_spectra_static.py)
// a bloques [{disperser, grade, sn50, wave, flux, file}]. `file` = clave de extracción msaexp
// (para enlazar al DJA); "" si no se registró. flux NaN = no medido (la web corta la línea).
// Se lee con DataView (getUint16 en cualquier offset) para no pelear con alineación.
const _utf8 = new TextDecoder()
export async function loadSpectrum(oid, dispersers) {
  const bytes = await loadPiece('spectra', oid)
  if (!bytes) return null
  const buf = bytes.buffer
  const dv = new DataView(buf)
  let o = 0
  const nB = dv.getUint8(o); o += 1
  const f16Arr = (off, n) => {
    const out = new Float32Array(n)
    for (let i = 0; i < n; i++) out[i] = halfToFloat(dv.getUint16(off + i * 2, true))
    return out
  }
  const blocks = []
  for (let b = 0; b < nB; b++) {
    const disp = dv.getUint8(o); o += 1
    const grade = dv.getFloat32(o, true); o += 4
    const sn50 = dv.getFloat32(o, true); o += 4
    const n = dv.getUint32(o, true); o += 4
    const wave = f16Arr(o, n); o += n * 2
    const flux = f16Arr(o, n); o += n * 2
    const fileLen = dv.getUint8(o); o += 1
    const file = fileLen ? _utf8.decode(new Uint8Array(buf, o, fileLen)) : ''
    o += fileLen
    blocks.push({ disperser: dispersers[disp], grade, sn50, wave, flux, file })
  }
  return blocks
}

// Una columna del catálogo como typed array (f32 numérica · u8 categórica/bool · u16 bitmask).
export function loadColumn(name, type) {
  return cached(`col:${name}`, async () => {
    const buf = await (await get(`${DATA}/cols/${name}.${type}`)).arrayBuffer()
    if (type === 'f32') return new Float32Array(buf)
    if (type === 'u16') return new Uint16Array(buf)
    return new Uint8Array(buf)
  })
}

// Mapeo espectro↔pool (para el cross-modal): las matrices *_spec tienen 10.736 filas (galaxias con
// PRISM); `specToPool[s]` es la fila del pool de la s-ésima; `poolToSpec[i]` la inversa (−1 si esa
// galaxia no tiene PRISM). Se carga y cachea una vez.
let _specMap = null   // Promise, como las torres: una sola descarga aunque se pida dos veces a la vez
export function loadSpecMap(N) {
  if (!_specMap) {
    _specMap = (async () => {
      const res = await fetch(`${DATA}/spec_row_to_pool.i32`)
      if (!res.ok) throw new Error(`spec_row_to_pool.i32: HTTP ${res.status}`)
      const specToPool = new Int32Array(await res.arrayBuffer())
      const poolToSpec = new Int32Array(N).fill(-1)
      for (let s = 0; s < specToPool.length; s++) poolToSpec[specToPool[s]] = s
      return { specToPool, poolToSpec }
    })()
    _specMap.catch(() => { _specMap = null })
  }
  return _specMap
}

// Galería CONJUNTA (imagen + espectro) de M2, una fila por galaxia con PRISM, en el orden de `m2_spec`:
// el promedio normalizado de su vector de imagen y su vector de espectro en el espacio compartido
// (|u_i + u_s|⁻¹ (u_i + u_s)). Se arma en el navegador a partir de los archivos que ya existen (no hay
// datos nuevos) y se cachea. Función del explorer, no un resultado del paper: medido sobre las 1.101
// galaxias de test con PRISM, sus 10 vecinos tienen |Δz|/(1+z) mediano 0,048 (imagen→imagen 0,086,
// espectro→espectro 0,035) y |Δlog M★| mediano 0,30 (0,35 y 0,34) — docs/methods.md del repo del paper.
let _joint = null
export function loadJoint(man) {
  if (!_joint) {
    _joint = (async () => {
      const cm = man.cross_modal.m2
      // Solo las filas de imagen de las galaxias con PRISM (`<image_space>_prism`, 5,5 MB, en el
      // orden de `m2_spec`), no el espacio de imagen completo (227 MB).
      const [I, S] = await Promise.all([loadTower(cm.image_space_prism), loadTower(cm.spec_space)])
      const d = man.spaces[cm.spec_space], n = man.n_prism
      if (man.spaces[cm.image_space_prism] !== d) throw new Error('image and spectrum spaces differ in dimension')
      if (I.length !== n * d || S.length !== n * d) throw new Error('joint gallery: rows differ from n_prism')
      const J = new Float32Array(n * d)
      for (let s = 0; s < n; s++) {
        const a = s * d, b = s * d
        let norm = 0
        for (let t = 0; t < d; t++) { const v = I[a + t] + S[b + t]; J[b + t] = v; norm += v * v }
        norm = Math.sqrt(norm)
        if (!(norm > 0)) throw new Error(`joint vector of spectrum row ${s} has zero norm`)
        for (let t = 0; t < d; t++) J[b + t] /= norm
      }
      return J
    })()
    _joint.catch(() => { _joint = null })
  }
  return _joint
}

// Galería CONJUNTA de un conjunto de filtros: como loadJoint, con el lado de imagen de la galería
// `shared` del conjunto (sus galaxias con PRISM, codificadas solo con esos filtros) y el espectro de
// siempre. Filas = filas de spec_oids.
export function loadJointGallery(man, setIndex) {
  return cached(`joint:${man.galleries.sets[setIndex].set}`, async () => {
    const cm = man.cross_modal.m2
    const [{ G: I, rows, d }, S] = await Promise.all([loadGallery(man, 'shared', setIndex), loadTower(cm.spec_space)])
    if (man.spaces[cm.spec_space] !== d) throw new Error('image and spectrum spaces differ in dimension')
    const J = new Float32Array(rows.length * d)
    for (let r = 0; r < rows.length; r++) {
      const a = r * d, b = rows[r] * d
      let norm = 0
      for (let t = 0; t < d; t++) { const v = I[a + t] + S[b + t]; J[a + t] = v; norm += v * v }
      norm = Math.sqrt(norm)
      if (!(norm > 0)) throw new Error(`joint vector of spectrum row ${rows[r]} has zero norm`)
      for (let t = 0; t < d; t++) J[a + t] /= norm
    }
    return { J, rows, d }
  })
}

// Búsqueda en cualquiera de las 4 direcciones (más la conjunta, `joint`→`joint`). `i` = fila del pool del oid query; `source`/`target`
// ∈ {image, spectrum}. img→img usa la torre del modelo; cualquier modo con espectro usa el espacio
// COMPARTIDO (imagen=`m2_shared`, espectro=`m2_spec`). Devuelve `{hits, total}` — `hits` son
// `[{poolRow, sim, rank}]`, la galería de espectro se traduce a filas del pool para poder mostrar la
// galaxia. `poolMask` filtra CUÁLES se muestran, pero `rank` sale del ranking COMPLETO sin filtrar:
// una galaxia mantiene su rank aunque el filtro haga que otras ya no aparezcan. `offset`/`k` paginan
// sobre ese ranking ya filtrado (página siguiente = mismo ranking, más adelante), y `total` es cuántas
// galaxias pasan el filtro en total — para poder mostrar "51–100 de 12.205" y saber cuándo parar.
//
// `matched` ("Same information"): imagen→imagen y la conjunta buscan en la galería del conjunto de
// filtros de la query (loadGallery) en vez de en la de todas las galaxias tal como fueron observadas.
// Las direcciones con espectro como query o como galería no cambian: no tienen conjunto de filtros
// que igualar.
export async function search({ man, model, i, source = 'image', target = 'image', k = 24, offset = 0, poolMask = null, matched = false }) {
  if ((source === 'joint') !== (target === 'joint')) throw new Error('joint search is joint → joint only')
  if (matched && (source === 'joint' || (source === 'image' && target === 'image'))) {
    const setIndex = (await loadColumn(man.galleries.column, 'u8'))[i]
    if (source === 'image') {
      const { G, rows, d } = await loadGallery(man, 'encoder', setIndex)
      const qRow = rowIndex(rows, i)
      if (qRow < 0) throw new Error(`galaxy row ${i} is missing from its own filter-set gallery`)
      const { total, hits } = rankGallery(G, rows, d, qRow, poolMask, offset, k)
      return { total, hits: hits.map((h) => ({ poolRow: h.row, sim: h.sim, rank: h.rank })) }
    }
    const { specToPool, poolToSpec } = await loadSpecMap(man.n_objects)
    const s = poolToSpec[i]
    if (s < 0) return null                       // la query no tiene espectro PRISM
    const { J, rows, d } = await loadJointGallery(man, setIndex)
    const qRow = rowIndex(rows, s)
    if (qRow < 0) throw new Error(`spectrum row ${s} is missing from its own filter-set gallery`)
    let specMask = null
    if (poolMask) { specMask = new Uint8Array(man.n_prism); for (let r = 0; r < man.n_prism; r++) specMask[r] = poolMask[specToPool[r]] }
    const { total, hits } = rankGallery(J, rows, d, qRow, specMask, offset, k)
    return { total, hits: hits.map((h) => ({ poolRow: specToPool[h.row], sim: h.sim, rank: h.rank })) }
  }
  if (source === 'joint') {
    const { specToPool, poolToSpec } = await loadSpecMap(man.n_objects)
    const s = poolToSpec[i]
    if (s < 0) return null                       // la query no tiene espectro PRISM
    const J = await loadJoint(man), d = man.spaces[man.cross_modal.m2.spec_space], nG = man.n_prism
    let maskG = null
    if (poolMask) { maskG = new Uint8Array(nG); for (let r = 0; r < nG; r++) maskG[r] = poolMask[specToPool[r]] }
    const { total, hits } = rankPage(J, nG, d, rowOf(J, d, s), s, maskG, offset, k)
    return { total, hits: hits.map((h) => ({ poolRow: specToPool[h.row], sim: h.sim, rank: h.rank })) }
  }
  const cross = !(source === 'image' && target === 'image')
  const imgSpace = cross ? 'm2_shared' : model
  const d = man.spaces[cross ? 'm2_shared' : model]

  // vector query (imagen→espectro: solo la fila de la query, sin bajar el espacio de imagen entero)
  let q
  if (source === 'image' && target === 'spectrum') {
    q = await loadRow(imgSpace, d, i)
  } else if (source === 'image') {
    q = rowOf(await loadTower(imgSpace), d, i)
  } else {
    const { poolToSpec } = await loadSpecMap(man.n_objects)
    const s = poolToSpec[i]
    if (s < 0) return null                       // la query no tiene espectro PRISM
    q = rowOf(await loadTower('m2_spec'), d, s)
  }

  // galería (matriz destino) + traducción fila-galería → fila-pool + máscara + exclusión
  let G, nG, toPool, maskG, exclude
  if (target === 'image') {
    G = await loadTower(imgSpace); nG = man.n_objects; toPool = null; maskG = poolMask; exclude = i
  } else {
    const { specToPool, poolToSpec } = await loadSpecMap(man.n_objects)
    G = await loadTower('m2_spec'); nG = man.n_prism; toPool = specToPool; exclude = poolToSpec[i]
    if (poolMask) { maskG = new Uint8Array(nG); for (let s = 0; s < nG; s++) maskG[s] = poolMask[specToPool[s]] }
    else maskG = null
  }
  const { total, hits } = rankPage(G, nG, d, q, exclude < 0 ? -1 : exclude, maskG, offset, k)
  return { total, hits: hits.map((h) => ({ poolRow: toPool ? toPool[h.row] : h.row, sim: h.sim, rank: h.rank })) }
}

