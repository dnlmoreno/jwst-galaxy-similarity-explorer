// Un espectro rest-frame (UN bloque = un disperser) en SVG puro. La app apila uno por disperser.
// Los píxeles no medidos (flux NaN) CORTAN la línea, no se puentean.
const COLORS = {
  PRISM: '#26c2b4', G140M: '#4d7cf5', G140H: '#2fa3e8', G235M: '#6fce55',
  G235H: '#d0c33f', G395M: '#eda23c', G395H: '#e0504e',
}
const W = 580, H = 170, M = { t: 26, r: 14, b: 28, l: 46 }
// UV/óptico + near-IR (rest-frame, Å). Antes cortaba en [S III] 9069: cualquier espectro cuyo rango
// rest-frame llegara más lejos (PRISM de galaxias de bajo z, NIRSpec cubre hasta ~5.3 µm observado)
// se quedaba sin ninguna línea marcada ahí, no porque no hubiera nada, sino porque la lista no las
// tenía. Serie de Paschen, He I, [Fe II] y Brγ/H₂ son las líneas de diagnóstico NIR estándar en
// espectroscopía extragaláctica.
const LINES = [
  [1215.7, 'Lyα'], [1549, 'C IV'], [1909, 'C III]'], [2799, 'Mg II'], [3727, '[O II]'],
  [4340, 'Hγ'], [4861, 'Hβ'], [5007, '[O III]'], [6563, 'Hα'], [6724, '[S II]'], [9069, '[S III]'],
  [9531, '[S III]'], [9546, 'Paε'], [10049, 'Paδ'], [10830, 'He I'], [10938, 'Paγ'],
  [12570, '[Fe II]'], [12822, 'Paβ'], [16440, '[Fe II]'], [18751, 'Paα'], [21218, 'H₂'], [21655, 'Brγ'],
]

// Cada bloque (disperser) usa SU PROPIO rango de longitud de onda — no uno compartido entre
// dispersers de la misma galaxia. PRISM cubre ~0.6–5.3 µm y los gratings solo una ventana angosta
// dentro de eso; forzarlos al mismo eje dejaba a los gratings como un fragmento perdido en medio de
// espacio vacío. Cada panel se zoomea a su propia cobertura real, con un pequeño margen (2.5%) solo
// visual — las marcas del eje siguen mostrando el rango real de datos, no el margen.
// `coverage` (solo se pasa al bloque PRISM): [{disperser, xmin, xmax}, ...] de los gratings de la
// misma galaxia — se sombrea sobre el overview de PRISM para mostrar dónde cae cada zoom.
export default function Spectrum({ block, coverage }) {
  const bl = block
  if (!bl || !bl.wave.length) return null
  let dataXmin = Infinity, dataXmax = -Infinity
  const fs = []
  for (let i = 0; i < bl.wave.length; i++) {
    const w = bl.wave[i]; if (w < dataXmin) dataXmin = w; if (w > dataXmax) dataXmax = w
    const f = bl.flux[i]; if (Number.isFinite(f)) fs.push(f)
  }
  if (!fs.length) return null
  fs.sort((a, b) => a - b)
  // Percentil 1–99 (robusto a un pico raro dominando la escala) — probamos la versión sin recorte
  // (mín/máx real) y un solo pixel extremo aplastaba el resto del espectro contra el piso del
  // gráfico, así que se vuelve a esta.
  const lo = fs[Math.floor(fs.length * 0.01)], hi = fs[Math.floor(fs.length * 0.99)]
  const pad = (hi - lo) * 0.12 || 1, ymin = lo - pad, ymax = hi + pad
  const xpad = (dataXmax - dataXmin) * 0.025 || 1
  const xmin = dataXmin - xpad, xmax = dataXmax + xpad
  const xs = (w) => M.l + ((w - xmin) / (xmax - xmin || 1)) * (W - M.l - M.r)
  // El percentil deja hasta un 1% de puntos por lado fuera de [ymin,ymax] — sin este clamp, un solo
  // rayo cósmico podía mandar un punto a y=-1888 (medido) y el SVG lo recorta en el borde sin
  // avisar: se veía como si la línea "se cortara". Clampeado, ese punto queda pegado al borde del
  // panel — se lee como "esto se fue de escala", no como un corte arbitrario.
  const ys = (f) => {
    const raw = H - M.b - ((f - ymin) / (ymax - ymin || 1)) * (H - M.t - M.b)
    return Math.min(H - M.b, Math.max(M.t, raw))
  }
  const segs = []; let cur = []
  for (let i = 0; i < bl.wave.length; i++) {
    const f = bl.flux[i]
    if (Number.isFinite(f)) cur.push(`${xs(bl.wave[i]).toFixed(1)},${ys(f).toFixed(1)}`)
    else { if (cur.length > 1) segs.push(cur); cur = [] }
  }
  if (cur.length > 1) segs.push(cur)
  const ticks = [dataXmin, (dataXmin + dataXmax) / 2, dataXmax]
  const lines = LINES.filter(([w]) => w >= dataXmin && w <= dataXmax).map(([w, name], i) => ({ x: xs(w), name, ly: 8 + (i % 2) * 11 }))
  const color = COLORS[bl.disperser] || '#9a92ad'
  // Ordenadas por posición y separadas horizontalmente (nunca en altura): dos ventanas de grating
  // vecinas suelen solaparse en λ, y si se sube una etiqueta para no chocar con la otra, sube justo
  // hasta la zona de las líneas de emisión y las tapa. Todas quedan a la misma altura; la que
  // colisionaría con la anterior se empuja a la derecha lo mínimo necesario.
  const covBands = (coverage || [])
    .map((c) => ({ ...c, lo: Math.max(c.xmin, dataXmin), hi: Math.min(c.xmax, dataXmax) }))
    .filter((c) => c.hi > c.lo)
    .map((c) => ({ ...c, x1: xs(c.lo), x2: xs(c.hi), color: COLORS[c.disperser] || '#9a92ad' }))
    .sort((a, b) => a.x1 - b.x1)
    .reduce((acc, c) => {
      const natural = (c.x1 + c.x2) / 2
      const prev = acc[acc.length - 1]
      const cx = prev ? Math.max(natural, prev.cx + 32) : natural
      acc.push({ ...c, cx })
      return acc
    }, [])

  return (
    <div className="spec">
      <div className="spec-head">
        <b style={{ color }}>{bl.disperser}</b>
        {Number.isFinite(bl.sn50) && <span>S/N {bl.sn50.toFixed(1)}</span>}
        {Number.isFinite(bl.grade) && bl.grade > 0 && <span>grade {bl.grade.toFixed(0)}</span>}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ display: 'block' }}>
        {/* Rects primero, TODAS las etiquetas después, en dos pasadas separadas — si se intercala
            rect+texto por banda (como antes), la ventana de un grating que se dibuja después tapa
            la ETIQUETA de uno anterior con el que se superpone en λ (rangos de grating se pisan
            seguido). Así ninguna etiqueta queda nunca debajo de una ventana. */}
        {covBands.map((c) => (
          <rect key={`${c.disperser}-band`} x={c.x1} y={M.t} width={c.x2 - c.x1}
                height={H - M.t - M.b} fill={c.color} opacity="0.16" />
        ))}
        {lines.map((L) => (
          <g key={L.name + L.x}>
            <line x1={L.x} y1={M.t} x2={L.x} y2={H - M.b} stroke="var(--accent)" strokeWidth="1" strokeDasharray="2 3" opacity="0.4" />
            <text x={L.x} y={L.ly} fill="var(--accent-hi)" fontSize="9" textAnchor="middle" fontFamily="ui-monospace,monospace">{L.name}</text>
          </g>
        ))}
        <line x1={M.l} y1={H - M.b} x2={W - M.r} y2={H - M.b} stroke="var(--border)" />
        <line x1={M.l} y1={M.t} x2={M.l} y2={H - M.b} stroke="var(--border)" />
        {ticks.map((t) => (
          <text key={t} x={xs(t)} y={H - M.b + 14} fill="var(--ink3)" fontSize="11" textAnchor="middle" fontFamily="ui-monospace,monospace">{Math.round(t)}</text>
        ))}
        {[ymin, ymax].map((t, i) => (
          <text key={i} x={M.l - 5} y={ys(t) + (i ? 8 : 2)} fill="var(--ink3)" fontSize="11" textAnchor="end" fontFamily="ui-monospace,monospace">{t.toFixed(2)}</text>
        ))}
        <text x={(W + M.l) / 2} y={H - 2} fill="var(--ink3)" fontSize="11" textAnchor="middle">rest-frame λ (Å)</text>
        {segs.map((s, si) => (
          <polyline key={si} points={s.join(' ')} fill="none" stroke={color} strokeWidth="1.2" strokeLinejoin="round" strokeLinecap="round" />
        ))}
        {/* Las etiquetas de cobertura van AL FINAL (después de la curva): antes se dibujaban antes
            que el polyline, así que la línea del espectro — pintada última — las tapaba donde
            pasaba por encima. Con un fondito además, quedan legibles pase lo que pase debajo. */}
        {covBands.map((c) => (
          <g key={`${c.disperser}-label`}>
            <rect x={c.cx - 15} y={H - M.b - 4 - 7.5} width="30" height="9"
                  fill="var(--s1)" opacity="0.82" rx="2" />
            <text x={c.cx} y={H - M.b - 4} fill={c.color} fontSize="8"
                  textAnchor="middle" fontFamily="ui-monospace,monospace">
              {c.disperser}
            </text>
          </g>
        ))}
      </svg>
    </div>
  )
}
