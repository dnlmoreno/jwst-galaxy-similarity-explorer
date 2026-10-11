// Verifica que `rankPage` (engine.js) da EXACTAMENTE la misma página que el algoritmo anterior
// (ordenar las N filas con un sort estable y recorrer el orden), sobre los vectores reales de
// public/data y sobre datos con empates forzados: mismas filas, mismos scores, mismos ranks y mismo
// total, con y sin filtro, en varias páginas y con la fila excluida. También mide los tiempos.
//
//   node tools/check_search.mjs            (necesita public/data generado)

import { readFileSync } from 'node:fs'
import { rankPage } from '../src/engine.js'

const DATA = new URL('../public/data/', import.meta.url)

// El algoritmo anterior, copiado tal cual (fullRank + el recorrido de search).
function previous(G, nG, d, q, excludeRow, mask, offset, k) {
  const scores = new Float32Array(nG)
  for (let j = 0; j < nG; j++) {
    if (j === excludeRow) { scores[j] = -Infinity; continue }
    let dot = 0
    const base = j * d
    for (let t = 0; t < d; t++) dot += G[base + t] * q[t]
    scores[j] = dot
  }
  const order = new Array(nG)
  for (let j = 0; j < nG; j++) order[j] = j
  order.sort((a, b) => scores[b] - scores[a])
  const rank = new Int32Array(nG)
  for (let p = 0; p < nG; p++) rank[order[p]] = p + 1
  const hits = []
  let total = 0
  for (let p = 0; p < nG; p++) {
    const j = order[p]
    if (mask && !mask[j]) continue
    if (total >= offset && hits.length < k) hits.push({ row: j, sim: scores[j], rank: rank[j] })
    total++
  }
  return { total, hits }
}

function halfTable() {
  const t = new Float32Array(65536)
  for (let h = 0; h < 65536; h++) {
    const s = (h & 0x8000) >> 15, e = (h & 0x7c00) >> 10, f = h & 0x03ff
    t[h] = e === 0 ? (s ? -1 : 1) * 2 ** -14 * (f / 1024)
      : e === 0x1f ? (f ? NaN : (s ? -Infinity : Infinity))
      : (s ? -1 : 1) * 2 ** (e - 15) * (1 + f / 1024)
  }
  return t
}
function loadVectors(name, d) {
  const buf = readFileSync(new URL(`vectors/${name}.f16`, DATA))
  const u16 = new Uint16Array(buf.buffer, buf.byteOffset, buf.byteLength / 2)
  const table = halfTable(), out = new Float32Array(u16.length)
  for (let i = 0; i < u16.length; i++) out[i] = table[u16[i]]
  return { G: out, nG: out.length / d }
}

let rng = 12345
const rand = () => ((rng = (rng * 1103515245 + 12345) % 2147483648) / 2147483648)
const same = (a, b) => a.total === b.total && a.hits.length === b.hits.length &&
  a.hits.every((h, i) => h.row === b.hits[i].row && Object.is(h.sim, b.hits[i].sim) && h.rank === b.hits[i].rank)

const man = JSON.parse(readFileSync(new URL('manifest.json', DATA)))
let checks = 0, failures = 0
const timing = { previous: 0, rankPage: 0, n: 0 }
function compare(label, G, nG, d, q, exclude, mask, offset, k) {
  let t = performance.now(); const a = previous(G, nG, d, q, exclude, mask, offset, k); timing.previous += performance.now() - t
  t = performance.now(); const b = rankPage(G, nG, d, q, exclude, mask, offset, k); timing.rankPage += performance.now() - t
  timing.n++; checks++
  if (!same(a, b)) { failures++; console.error(`MISMATCH ${label}`, a.total, b.total, a.hits.slice(0, 3), b.hits.slice(0, 3)) }
}

for (const space of ['m2', 'm1', 'm2_spec']) {
  const d = man.spaces[space]
  const { G, nG } = loadVectors(space, d)
  for (let trial = 0; trial < 4; trial++) {
    const i = Math.floor(rand() * nG), q = G.subarray(i * d, i * d + d)
    const mask = new Uint8Array(nG); for (let j = 0; j < nG; j++) mask[j] = rand() < 0.3 ? 1 : 0
    for (const [m, offset] of [[null, 0], [null, 24 * 7], [mask, 0], [mask, 24 * 3]]) {
      compare(`${space} q=${i} mask=${!!m} offset=${offset}`, G, nG, d, q, i, m, offset, 24)
    }
  }
}
// empates forzados: scores con pocos valores distintos
{
  const d = 4, nG = 20000, G = new Float32Array(nG * d)
  for (let j = 0; j < G.length; j++) G[j] = Math.floor(rand() * 3)
  const q = new Float32Array([1, 1, 1, 1])
  const mask = new Uint8Array(nG); for (let j = 0; j < nG; j++) mask[j] = rand() < 0.5 ? 1 : 0
  for (const [m, offset] of [[null, 0], [null, 500], [mask, 0], [mask, 1000], [mask, 9990]]) {
    compare(`ties mask=${!!m} offset=${offset}`, G, nG, d, q, 7, m, offset, 24)
  }
  compare('ties no exclusion, past the end', G, nG, d, q, -1, mask, 20000, 24)
}
console.log(`${checks} comparisons, ${failures} mismatches`)
console.log(`mean per search: previous ${(timing.previous / timing.n).toFixed(0)} ms, rankPage ${(timing.rankPage / timing.n).toFixed(0)} ms`)
if (failures) process.exit(1)
