// Verifica la lectura por trozos (src/ranges.js) contra un servidor local que imita a Hugging Face:
// la URL pública redirige a una final, con límite de pedidos, y la final vence.
//
//   node tools/check_ranges.mjs

import assert from 'node:assert/strict'
import http from 'node:http'
import { mergeRanges, rangeReader } from '../src/ranges.js'

const data = new Uint8Array(3_000_000).map((_, i) => (i * 2654435761) >>> 24)
let limit, token, count, ranged = true
const reset = () => { limit = Infinity; token = 1; count = { public: 0, final: 0 } }
const server = http.createServer((req, res) => {
  const end = (code, headers, body) => { res.writeHead(code, headers); res.end(body) }
  if (req.url === '/pack') {
    if (++count.public > limit) return end(429)
    return end(302, { location: `/cdn?t=${token}` })
  }
  count.final++
  if (req.url !== `/cdn?t=${token}`) return end(403)
  if (!ranged) return end(200, {}, data)
  const [, lo, hi] = /bytes=(\d+)-(\d+)/.exec(req.headers.range).map(Number)
  end(206, {}, data.subarray(lo, hi + 1))
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const url = `http://127.0.0.1:${server.address().port}/pack`
const same = async (p, lo, hi) => assert.deepEqual(await p, data.slice(lo, hi))

// agrupar: hueco y largo máximos, en cualquier orden, sin perder ningún trozo
assert.deepEqual(mergeRanges([{ lo: 50, hi: 60 }, { lo: 0, hi: 10 }, { lo: 15, hi: 20 }], 5, 100).map((s) => [s.lo, s.hi, s.parts.length]),
  [[0, 20, 2], [50, 60, 1]])
assert.deepEqual(mergeRanges([{ lo: 0, hi: 10 }, { lo: 10, hi: 20 }, { lo: 20, hi: 30 }], 5, 20).map((s) => [s.lo, s.hi]), [[0, 20], [20, 30]])

// 100 piezas seguidas: un pedido, cada una con sus bytes
reset()
let r = rangeReader(url)
await Promise.all(Array.from({ length: 100 }, (_, i) => same(r.read(i * 1600, (i + 1) * 1600), i * 1600, (i + 1) * 1600)))
assert.deepEqual(count, { public: 1, final: 1 })

// límite alcanzado: sigue por la URL final ya conocida
limit = 1
await same(r.read(2_000_000, 2_001_000), 2_000_000, 2_001_000)
assert.deepEqual(count, { public: 2, final: 2 })

// límite alcanzado sin URL final conocida, o final vencida: falla con el motivo; al pasar, se recupera
token = 2
await assert.rejects(r.read(0, 10), /HTTP 403/)
await assert.rejects(r.read(0, 10), /HTTP 429/)
limit = Infinity
await same(r.read(0, 10), 0, 10)

// en segundo plano: un pedido a la pública para conocer la final, el resto directo
reset()
r = rangeReader(url)
await Promise.all(Array.from({ length: 50 }, (_, i) => same(r.read(i * 50_000, i * 50_000 + 900, { background: true }), i * 50_000, i * 50_000 + 900)))
assert.deepEqual(count, { public: 1, final: 51 })
token = 2   // venció: se reintenta por la pública
await same(r.read(7, 99, { background: true }), 7, 99)

// un servidor que ignora el Range (200 con el archivo entero) es un error, no una imagen equivocada
ranged = false
await assert.rejects(rangeReader(url).read(0, 10), /HTTP 200/)

server.close()
console.log('ok')
