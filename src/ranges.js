// Lectura de trozos de un archivo grande por HTTP Range. Lo usa engine.js para las imágenes y los
// espectros, que van pegados en un archivo por tipo (tools/pack_assets.py). Sin React ni Vite: lo
// prueba tools/check_ranges.mjs en Node.

// Dos trozos separados por menos de MAX_GAP bytes se piden juntos (bajar el hueco cuesta menos que
// otro pedido), sin pasar de MAX_SPAN por pedido. La primera página del catálogo (100 filas
// seguidas) queda así en un solo pedido en vez de 100.
export const MAX_GAP = 32 * 1024
export const MAX_SPAN = 1024 * 1024

// Agrupa trozos [{lo, hi}] (hi exclusivo) en tramos [{lo, hi, parts}] según las dos reglas.
export function mergeRanges(parts, maxGap = MAX_GAP, maxSpan = MAX_SPAN) {
  const spans = []
  for (const p of [...parts].sort((a, b) => a.lo - b.lo)) {
    const s = spans[spans.length - 1]
    if (s && p.lo - s.hi <= maxGap && Math.max(s.hi, p.hi) - s.lo <= maxSpan) {
      s.hi = Math.max(s.hi, p.hi); s.parts.push(p)
    } else spans.push({ lo: p.lo, hi: p.hi, parts: [p] })
  }
  return spans
}

// Lector de un archivo: `read(lo, hi)` → Uint8Array con los bytes [lo, hi). Los pedidos hechos en el
// mismo instante (p.ej. las 100 tarjetas de una página) salen juntos.
//
// Hugging Face responde a la URL pública con una redirección a su CDN y cuenta esos pedidos: 3.000
// cada 5 minutos por IP sin cuenta. La URL final no pasa por ese límite y sirve para cualquier trozo
// mientras no venza (~1 h). Por eso:
// - lo normal va por la URL pública (más rápido: 100 trozos en ~0,8 s contra ~1,5 s, medido en
//   Chromium) y si falla, p.ej. por el límite, se reintenta por la última URL final conocida;
// - `background: true` (lo que no urge, como el muro de la portada) va por la URL final, y por la
//   pública si la final venció.
export function rangeReader(url, fetchFn = (...a) => fetch(...a)) {
  let final = null        // promesa de la última URL final conocida
  let queue = []

  async function request(from, lo, hi) {
    // no-store: con caché, Chrome atiende de a uno los pedidos a una misma URL.
    const res = await fetchFn(from, { headers: { Range: `bytes=${lo}-${hi - 1}` }, cache: 'no-store' })
    if (res.status !== 206) {
      res.body?.cancel().catch(() => {})   // un 200 traería el archivo completo (GB)
      throw new Error(`${url} bytes ${lo}-${hi - 1}: HTTP ${res.status}`)
    }
    const bytes = new Uint8Array(await res.arrayBuffer())
    if (bytes.length !== hi - lo) throw new Error(`${url} bytes ${lo}-${hi - 1}: got ${bytes.length}`)
    return { bytes, from: res.url || from }
  }
  async function viaPublic(lo, hi) {
    const r = await request(url, lo, hi)
    final = Promise.resolve(r.from)
    return r.bytes
  }
  async function viaFinal(lo, hi) {
    if (!final) {
      const p = request(url, 0, 1).then((r) => r.from)
      p.catch(() => { if (final === p) final = null })
      final = p
    }
    const used = final
    try { return (await request(await used, lo, hi)).bytes }
    catch (e) { if (final === used) final = null; throw e }
  }
  async function readSpan(lo, hi, background) {
    if (background) return viaFinal(lo, hi).catch(() => viaPublic(lo, hi))
    try { return await viaPublic(lo, hi) }
    catch (e) { if (!final) throw e; return viaFinal(lo, hi) }
  }
  function flush() {
    const all = queue
    queue = []
    for (const background of [false, true]) {
      for (const s of mergeRanges(all.filter((p) => p.background === background))) {
        readSpan(s.lo, s.hi, background).then(
          (bytes) => { for (const p of s.parts) p.resolve(bytes.slice(p.lo - s.lo, p.hi - s.lo)) },
          (e) => { for (const p of s.parts) p.reject(e) })
      }
    }
  }
  return {
    read(lo, hi, { background = false } = {}) {
      return new Promise((resolve, reject) => {
        if (!queue.length) setTimeout(flush, 0)
        queue.push({ lo, hi, background, resolve, reject })
      })
    },
  }
}
