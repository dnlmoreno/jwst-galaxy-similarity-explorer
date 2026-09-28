// Motor de búsqueda por similitud, 100% en el navegador. Reemplaza al backend numpy: carga los
// embeddings f16 (los decodifica a Float32 una vez) y hace `X @ q` sobre los 405k vectores, con
// una máscara booleana para los filtros. Sin servidor, sin dependencias.

const DATA = 'data'      // vectores + catálogo (rutas RELATIVAS → andan bajo cualquier base)
const DATA_A = 'assets'  // imágenes (tiras de bandas) + espectros

// Shard de la tira de bandas: sum(bytes(oid)) % 256 → 2 hex. 256 subdirs en vez de un dir con
// 405k archivos (que rompe el static-serving). Debe coincidir EXACTO con tools/render_bands.py.
export const bandShard = (oid) => {
  let s = 0
  for (let i = 0; i < oid.length; i++) s += oid.charCodeAt(i)
  return (s % 256).toString(16).padStart(2, '0')
}
export const bandUrl = (oid) => `${DATA_A}/bands/${bandShard(oid)}/${oid}.webp`
export const rgbUrl = (oid) => `${DATA_A}/rgb/${bandShard(oid)}/${oid}.webp`

export async function loadManifest() {
  return (await fetch(`${DATA}/manifest.json`)).json()
}
export async function loadOids() {
  return (await (await fetch(`${DATA}/oids.txt`)).text()).split('\n')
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
function f16ToF32(u16) {
  const out = new Float32Array(u16.length)
  for (let i = 0; i < u16.length; i++) out[i] = halfToFloat(u16[i])
  return out
}

const _towers = new Map()   // name → Float32Array (N·d), cacheado
export async function loadTower(name) {
  if (_towers.has(name)) return _towers.get(name)
  const buf = await (await fetch(`${DATA}/vectors/${name}.f16`)).arrayBuffer()
  const arr = f16ToF32(new Uint16Array(buf))
  _towers.set(name, arr)
  return arr
}

// Similitud de la galaxia query contra TODA la galería (matriz `G`, `nG` filas × `d`), sin aplicar
// ningún filtro — el rank de una galaxia es una propiedad suya respecto al query (cuántas otras la
// superan en similitud), no su posición dentro de lo que un filtro deja ver. `excludeRow` (la propia
// contraparte del query) queda con score -Infinity para que nunca aparezca y no le robe rank a nadie.
// `order[p]` = fila con el p-ésimo mayor score; `rank[j]` = 1 + cuántas filas superan a `j` (1-indexado).
export function fullRank(G, nG, d, q, excludeRow) {
  const scores = new Float32Array(nG)
  for (let j = 0; j < nG; j++) {
    if (j === excludeRow) { scores[j] = -Infinity; continue }
    let dot = 0
    const base = j * d
    for (let t = 0; t < d; t++) dot += G[base + t] * q[t]
    scores[j] = dot
  }
  // Array normal, no TypedArray: el sort con comparador de un TypedArray es notablemente más lento
  // en V8 (medido: >1s para 405k filas) que el de un Array plano (medido: decenas de ms).
  const order = new Array(nG)
  for (let j = 0; j < nG; j++) order[j] = j
  order.sort((a, b) => scores[b] - scores[a])
  const rank = new Int32Array(nG)
  for (let p = 0; p < nG; p++) rank[order[p]] = p + 1
  return { scores, order, rank }
}

// El vector fila `i` de una matriz aplanada (N·d).
export const rowOf = (arr, d, i) => arr.subarray(i * d, i * d + d)

// Espectro rest-frame de un oid: parsea el binario per-oid (ver tools/export_spectra_static.py)
// a bloques [{disperser, grade, sn50, wave, flux, file}]. `file` = clave de extracción msaexp
// (para enlazar al DJA); "" si no se registró. flux NaN = no medido (la web corta la línea).
// Se lee con DataView (getUint16 en cualquier offset) para no pelear con alineación.
const _utf8 = new TextDecoder()
export async function loadSpectrum(oid, dispersers) {
  const res = await fetch(`${DATA_A}/spectra/${oid}.bin`)
  if (!res.ok) return null
  const buf = await res.arrayBuffer()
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
export async function loadColumn(name, type) {
  const buf = await (await fetch(`${DATA}/cols/${name}.${type}`)).arrayBuffer()
  if (type === 'f32') return new Float32Array(buf)
  if (type === 'u16') return new Uint16Array(buf)
  return new Uint8Array(buf)
}

// Mapeo espectro↔pool (para el cross-modal): las matrices *_spec tienen 10.736 filas (galaxias con
// PRISM); `specToPool[s]` es la fila del pool de la s-ésima; `poolToSpec[i]` la inversa (−1 si esa
// galaxia no tiene PRISM). Se carga y cachea una vez.
let _specMap = null
export async function loadSpecMap(N) {
  if (_specMap) return _specMap
  const specToPool = new Int32Array(await (await fetch(`${DATA}/spec_row_to_pool.i32`)).arrayBuffer())
  const poolToSpec = new Int32Array(N).fill(-1)
  for (let s = 0; s < specToPool.length; s++) poolToSpec[specToPool[s]] = s
  _specMap = { specToPool, poolToSpec }
  return _specMap
}

// Búsqueda en cualquiera de las 4 direcciones. `i` = fila del pool del oid query; `source`/`target`
// ∈ {image, spectrum}. img→img usa la torre del modelo; cualquier modo con espectro usa el espacio
// COMPARTIDO (imagen=`m2_shared`, espectro=`m2_spec`). Devuelve `{hits, total}` — `hits` son
// `[{poolRow, sim, rank}]`, la galería de espectro se traduce a filas del pool para poder mostrar la
// galaxia. `poolMask` filtra CUÁLES se muestran, pero `rank` sale del ranking COMPLETO sin filtrar:
// una galaxia mantiene su rank aunque el filtro haga que otras ya no aparezcan. `offset`/`k` paginan
// sobre ese ranking ya filtrado (página siguiente = mismo ranking, más adelante), y `total` es cuántas
// galaxias pasan el filtro en total — para poder mostrar "51–100 de 12.205" y saber cuándo parar.
export async function search({ man, model, i, source = 'image', target = 'image', k = 24, offset = 0, poolMask = null }) {
  const cross = !(source === 'image' && target === 'image')
  const imgSpace = cross ? 'm2_shared' : model
  const d = man.spaces[cross ? 'm2_shared' : model]

  // vector query
  let q
  if (source === 'image') {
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
  const { scores, order, rank } = fullRank(G, nG, d, q, exclude < 0 ? -1 : exclude)
  const hits = []
  let total = 0
  for (let p = 0; p < nG; p++) {
    const j = order[p]
    if (maskG && !maskG[j]) continue
    if (total >= offset && hits.length < k) hits.push({ row: j, sim: scores[j], rank: rank[j] })
    total++
  }
  return { total, hits: hits.map((h) => ({ poolRow: toPool ? toPool[h.row] : h.row, sim: h.sim, rank: h.rank })) }
}

