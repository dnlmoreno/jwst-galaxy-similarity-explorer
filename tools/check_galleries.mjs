// Verifica la búsqueda "Same information" (engine.rankGallery) sobre las galerías reales de
// public/galleries y los datos de public/data: para consultas al azar de varios conjuntos de filtros,
// (1) la consulta está en la galería de su propio conjunto, (2) todos los resultados tienen todos los
// filtros del conjunto, (3) la página coincide con ordenar la galería completa (mismas filas, scores
// y ranks, con y sin filtro), y (4) la galería con los 8 filtros es la torre de M2 (vectors/m2.f16)
// en las mismas filas. Mismo patrón que check_search.mjs.
//
//   node tools/check_galleries.mjs            (necesita public/data y public/galleries generados)

import { readFileSync } from 'node:fs'
import { rankGallery, rowIndex } from '../src/engine.js'

const DATA = new URL('../public/data/', import.meta.url)
const GAL = new URL('../public/galleries/', import.meta.url)
const man = JSON.parse(readFileSync(new URL('manifest.json', DATA)))

const halfTable = new Float32Array(65536)
for (let h = 0; h < 65536; h++) {
  const s = (h & 0x8000) >> 15, e = (h & 0x7c00) >> 10, f = h & 0x03ff
  halfTable[h] = e === 0 ? (s ? -1 : 1) * 2 ** -14 * (f / 1024)
    : e === 0x1f ? (f ? NaN : (s ? -Infinity : Infinity)) : (s ? -1 : 1) * 2 ** (e - 15) * (1 + f / 1024)
}
const f16 = (buf) => { const u = new Uint16Array(buf.buffer, buf.byteOffset, buf.byteLength / 2); const o = new Float32Array(u.length); for (let i = 0; i < u.length; i++) o[i] = halfTable[u[i]]; return o }
const typed = (buf, type) => type === 'f16' ? f16(buf) : new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength))
function gallery(e) {
  const G = typed(readFileSync(new URL(`encoder/${e.set}.${e.encoder_type}`, GAL)), e.encoder_type)
  const b = readFileSync(new URL(`encoder/${e.set}.rows.i32`, GAL))
  return { G, rows: new Int32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)) }
}
// el ranking por fuerza bruta: ordenar todas las filas (score descendente, fila ascendente)
function brute(G, rows, d, qRow, mask, offset, k) {
  const n = rows.length, scores = new Float32Array(n)
  for (let j = 0; j < n; j++) {
    if (j === qRow) { scores[j] = -Infinity; continue }
    let dot = 0
    for (let t = 0; t < d; t++) dot += G[j * d + t] * G[qRow * d + t]
    scores[j] = dot
  }
  const order = Array.from({ length: n }, (_, j) => j).sort((a, b) => scores[b] - scores[a] || a - b)
  const out = []
  let total = 0
  order.forEach((j, p) => {
    if (mask && !mask[rows[j]]) return
    if (total >= offset && out.length < k) out.push({ row: rows[j], sim: scores[j], rank: p + 1 })
    total++
  })
  return { total, hits: out }
}

const fset = new Uint8Array(readFileSync(new URL('cols/filter_set.u8', DATA)))
const code = (s) => [...s].reduce((c, ch, i) => c | (ch === '1' ? 1 << i : 0), 0)
const codes = man.galleries.sets.map((e) => code(e.set))
const d = man.galleries.dims.encoder
let rng = 1
const rand = (n) => { rng = (rng * 1103515245 + 12345) % 2 ** 31; return rng % n }
// conjuntos: el más grande, uno chico, uno en f32 y el de 8 filtros
const bySize = [...man.galleries.sets.keys()].sort((a, b) => man.galleries.sets[b].n - man.galleries.sets[a].n)
const picks = [...new Set([bySize[0], bySize[bySize.length >> 1], man.galleries.sets.findIndex((e) => e.encoder_type === 'f32'),
  man.galleries.sets.findIndex((e) => e.set === '1'.repeat(e.set.length))])]
const redshift = new Float32Array(readFileSync(new URL('cols/redshift.f32', DATA)).buffer.slice(0))
let failures = 0
const fail = (msg) => { failures++; console.error('FAIL', msg) }
for (const s of picks) {
  const e = man.galleries.sets[s]
  const { G, rows } = gallery(e)
  const members = []
  for (let i = 0; i < fset.length; i++) if (fset[i] === s) members.push(i)
  for (let q = 0; q < 3; q++) {
    const i = members[rand(members.length)]
    const qRow = rowIndex(rows, i)
    if (qRow < 0) { fail(`${e.set}: galaxy ${i} not in its own gallery`); continue }
    const mask = new Uint8Array(fset.length)
    for (let r = 0; r < mask.length; r++) mask[r] = redshift[r] > 2 ? 1 : 0
    for (const [m, offset] of [[null, 0], [null, 100], [mask, 0]]) {
      const a = rankGallery(G, rows, d, qRow, m, offset, 100), b = brute(G, rows, d, qRow, m, offset, 100)
      const same = a.total === b.total && a.hits.length === b.hits.length &&
        a.hits.every((h, j) => h.row === b.hits[j].row && h.sim === b.hits[j].sim && h.rank === b.hits[j].rank)
      if (!same) fail(`${e.set}: query ${i}, offset ${offset}, mask ${!!m}: page differs from the full sort`)
      for (const h of a.hits) if ((codes[fset[h.row]] & codes[s]) !== codes[s]) fail(`${e.set}: hit ${h.row} lacks a filter of the set`)
    }
  }
  if (e.set === '1'.repeat(e.set.length)) {
    const T = f16(readFileSync(new URL('vectors/m2.f16', DATA)))
    // Mismos vectores antes de guardar (el bundle lo verifica: diferencia 0); al pasar a f16, una
    // normalización calculada sobre otra matriz puede redondear distinto en el último bit: se
    // admite 1 ulp de f16 (2^-11 relativo) y se cuenta cuántos valores difieren.
    let max = 0, differ = 0
    for (let r = 0; r < rows.length; r++) for (let t = 0; t < d; t++) {
      const a = G[r * d + t], b = T[rows[r] * d + t], diff = Math.abs(a - b)
      if (diff > 0) differ++
      if (diff > Math.max(Math.abs(a), Math.abs(b)) * 2 ** -10 + 2 ** -24) max = Math.max(max, diff)
    }
    if (max > 0) fail(`all-filter gallery differs from vectors/m2.f16 by more than 1 f16 ulp (${max})`)
    else console.log(`all-filter gallery (${rows.length.toLocaleString('en')} rows) = vectors/m2.f16 within 1 f16 ulp (${differ.toLocaleString('en')} of ${(rows.length * d).toLocaleString('en')} values differ)`)
  }
  console.log(`${e.set} (${e.bands.join('+')}, ${e.n.toLocaleString('en')} galaxies, ${e.encoder_type}): checked`)
}
if (failures) { console.error(`${failures} failures`); process.exit(1) }
console.log('ok')
